// SHA-5893 / GH #50: the send list's filters, counts and paging, against a
// real database.
//
// THE POINT OF THIS FILE is the cross-check. Each filter in
// src/lib/sends/filters.ts carries two halves — a pure predicate over a
// loaded send, and a `Prisma.SendWhereInput` fragment — because three
// consumers ask the same question (the page query, the chip counts, and the
// bulk actions Part B adds). Two tests that each pass separately would not
// prove the halves agree; one test that compares THE SAME SET OF IDS from
// both, over a fixture covering every state, does.
//
// Every single-filter cross-check below also asserts that the fixture puts at
// least one send inside the filter AND at least one outside it. Two empty
// sets are equal, so a cross-check that never saw a match would be a green
// test proving nothing.
//
// The rest is the behaviour Sean asked for and the hazards it created:
//   - a `deliver:false` API send is LISTED, marked "Not sent", Source "API"
//   - each chip's count respects the other active chips
//   - paging is stable when every row shares a createdAt
//   - the page projects for the VISIBLE PAGE only, and delivery signals now
//     project where they are BORN, which is what keeps the SQL filters from
//     bucketing a send by a trail that has not caught up yet
//   - a superseded send stays visible and is kept by "Not signed" (#45)

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5893-send-filters-"));
const OPERATOR_PASSWORD = "not-a-real-operator-password-0000";
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = "https://msa.example.com";
process.env.OPERATOR_PASSWORD = OPERATOR_PASSWORD;
delete process.env.EMAIL_PROVIDER;
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

const req = createRequire(join(process.cwd(), "package.json"));

/** Replace a module in the require cache with `exports`. */
function aliasModule(specifier: string, exports: unknown): void {
  const resolved = req.resolve(specifier);
  const alias = new Module(resolved, undefined);
  alias.filename = resolved;
  alias.loaded = true;
  alias.exports = exports;
  req.cache[resolved] = alias;
}

// The aliases tests/sends/superseded-links-db.test.ts uses, for the same
// reasons: next/navigation resolved to its react-server build, the cookie
// transport a test process has no request scope for, and a next/link
// stand-in that is never invoked (walkTree reads `props.href` off the
// element). Every decision requireOperator() makes still runs for real.
const navigation = req(req.resolve("next/dist/client/components/navigation.react-server"));
aliasModule("next/navigation", navigation);

let sessionCookie = "";
aliasModule("next/headers", {
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === "msa_operator_session" && sessionCookie
          ? { name, value: sessionCookie }
          : undefined,
    }),
});

aliasModule("next/link", {
  __esModule: true,
  default: function Link(props: Record<string, unknown>) {
    return { type: "a", props };
  },
});

let prisma: typeof import("../../src/lib/db").prisma;
let keys: typeof import("../../src/lib/api/keys");
let sends: typeof import("../../src/lib/sends/sends");
let filters: typeof import("../../src/lib/sends/filters");
let list: typeof import("../../src/lib/sends/list");
let sendsPage: typeof import("../../src/app/sends/page");
let sendsListRoute: typeof import("../../src/app/api/v1/sends/route");
let openRoute: typeof import("../../src/app/api/email/open/[id]/route");

let apiKey = "";
let msaVersionId = 0;
let msaDocId = 0;
let addendumVersionId = 0;
let addendumDocId = 0;

const API_BASE = "https://msa.example.com/api/v1";

function apiRequest(method: string, path: string, body?: unknown): Request {
  return new Request(`${API_BASE}${path}`, {
    method,
    headers: { authorization: `Bearer ${apiKey}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

/**
 * Walk a server component's returned tree, collecting text and hrefs.
 *
 * Function components are not invoked — the same stance (and the same
 * reasons) as tests/sends/superseded-links-db.test.ts, which is also why the
 * /sends row markup is written inline in the page rather than extracted.
 */
function walkTree(node: unknown): { text: string; hrefs: string[] } {
  const texts: string[] = [];
  const hrefs: string[] = [];
  const seen = new Set<unknown>();
  const walk = (n: unknown): void => {
    if (n === null || n === undefined || typeof n === "boolean") return;
    if (typeof n === "string" || typeof n === "number") {
      texts.push(String(n));
      return;
    }
    if (Array.isArray(n)) {
      n.forEach(walk);
      return;
    }
    if (typeof n !== "object") return;
    if (seen.has(n)) return;
    seen.add(n);
    const el = n as { props?: Record<string, unknown> };
    const props = el.props ?? {};
    if (typeof props.href === "string") hrefs.push(props.href);
    walk(props.children);
  };
  walk(node);
  return { text: texts.join(" ").replace(/\s+/g, " "), hrefs };
}

const render = async (query: Record<string, string | string[] | undefined> = {}) =>
  walkTree(await sendsPage.default({ searchParams: Promise.resolve(query) }));

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  keys = await import("../../src/lib/api/keys");
  sends = await import("../../src/lib/sends/sends");
  filters = await import("../../src/lib/sends/filters");
  list = await import("../../src/lib/sends/list");
  sendsPage = await import("../../src/app/sends/page");
  sendsListRoute = await import("../../src/app/api/v1/sends/route");
  openRoute = await import("../../src/app/api/email/open/[id]/route");

  apiKey = (await keys.createApiKey("sha5893 filters e2e", [])).plaintext;
  const { mintSession } = await import("../../src/lib/auth/session");
  sessionCookie = await mintSession(OPERATOR_PASSWORD);
});

beforeEach(async () => {
  // Sends first: a send references a document version, so deleting versions
  // first would hit the FK and leave the previous test's documents behind.
  await prisma.emailDeliveryEvent.deleteMany();
  await prisma.emailOutbound.deleteMany();
  await prisma.snailMailLetter.deleteMany();
  await prisma.acceptanceRecord.deleteMany();
  await prisma.sendEvent.deleteMany();
  await prisma.send.deleteMany();
  await prisma.recipient.deleteMany();
  await prisma.legalDocumentVersion.deleteMany();
  await prisma.legalDocument.deleteMany();
  await prisma.apiIdempotencyKey.deleteMany();

  const msa = await prisma.legalDocument.create({
    data: {
      slug: "msa",
      title: "Master Service Agreement",
      kind: "msa",
      versions: {
        create: {
          version: 1,
          bodyMarkdown: "## 1. Parties\n\nBetween {{msp_name}} and {{client_name}}.",
          publishedAt: new Date("2026-11-01T00:00:00Z"),
          publicId: "msa-v1-20261101",
        },
      },
    },
    include: { versions: true },
  });
  msaVersionId = msa.versions[0].id;
  msaDocId = msa.id;

  const addendum = await prisma.legalDocument.create({
    data: {
      slug: "security-addendum",
      title: "Security Addendum",
      kind: "addendum",
      versions: {
        create: {
          version: 1,
          bodyMarkdown: "## 1. Scope\n\nSecurity obligations.",
          publishedAt: new Date("2026-11-02T00:00:00Z"),
          publicId: "security-addendum-v1-20261102",
        },
      },
    },
    include: { versions: true },
  });
  addendumDocId = addendum.id;
  addendumVersionId = addendum.versions[0].id;
});

after(async () => {
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

// ── Fixture construction ────────────────────────────────────────────────────

type Fixture = {
  email: string;
  versionId?: number;
  origin?: "operator" | "api";
  /** Lifecycle events appended after `created`, in order. */
  events?: string[];
  /** Record an acceptance (the evidence row the `signed` filter reads). */
  accepted?: boolean;
  /** An EmailOutbound for this send, with the channel state it ended in. */
  outbound?: { status: string; lastError?: string | null };
  /**
   * Turn reminders on for this send — the `remindersOn` chip's one fact
   * (SHA-5999 / GH #52 §4).
   *
   * Written as the COLUMN rather than through `applyReminderToggle`, like
   * `accepted` above writes the acceptance row directly: this fixture is about
   * what the filters select, and routing it through the bulk action would make
   * the cross-check depend on that action's eligibility rules as well.
   */
  remindersOn?: boolean;
  /**
   * A SnailMailLetter row for this send (SHA-6061 / GH #54 §B7), written as
   * a row for the same reason `accepted` and `remindersOn` are: the chips
   * read records, and only a "live" (confirmed, Stannp id present) letter
   * may count as mailed — "test" and "unknown" are the two states the
   * letterMailed predicate must NOT match.
   */
  letter?: "live" | "test" | "unknown";
};

async function seed(fixture: Fixture): Promise<number> {
  const { send } = await sends.createSend(
    fixture.versionId ?? msaVersionId,
    { email: fixture.email },
    fixture.origin ?? "operator",
  );
  for (const type of fixture.events ?? []) {
    await sends.appendSendEvent(send.id, { type: type as "sent" });
  }
  if (fixture.accepted) {
    await prisma.acceptanceRecord.create({
      data: {
        sendId: send.id,
        acceptedAt: new Date("2026-11-20T12:00:00Z"),
        acceptorName: "Dana Reyes",
      },
    });
  }
  if (fixture.remindersOn) {
    await prisma.send.update({
      where: { id: send.id },
      data: { reminderEnabledAt: new Date("2026-11-21T09:00:00Z") },
    });
  }
  if (fixture.letter) {
    await prisma.snailMailLetter.create({
      data: {
        sendId: send.id,
        documentId: msaDocId,
        stannpTemplateId: 4242,
        // A TEST letter carries a Stannp id too — createLetter returns one
        // for a sample run — so the id alone must never read as "mailed".
        // Only the unknown-outcome claim has none.
        stannpLetterId:
          fixture.letter === "live" ? "987654" : fixture.letter === "test" ? "555555" : null,
        status: fixture.letter === "live" ? "received" : fixture.letter === "test" ? "test" : "unknown",
        testMode: fixture.letter === "test",
        liveMailRound: fixture.letter === "test" ? null : 1,
      },
    });
  }
  if (fixture.outbound) {
    await prisma.emailOutbound.create({
      data: {
        toAddress: fixture.email,
        subject: "Please sign your MSA",
        bodyText: "Your agreement is ready.",
        kind: "send",
        refJson: JSON.stringify({ sendId: send.id }),
        status: fixture.outbound.status,
        lastError: fixture.outbound.lastError ?? null,
      },
    });
  }
  return send.id;
}

/**
 * One send in every state the filters distinguish, keyed by what it is.
 *
 * Deliberately includes the pairs that are easy to get wrong: a decline
 * followed by an acceptance (signed, NOT declined), a superseded send that
 * was already signed (signed, NOT superseded — the recipient keeps a working
 * link to their own copy), and a send whose `viewed` event must count as a
 * click even though nothing was clicked.
 */
async function seedEveryState(): Promise<Record<string, number>> {
  const ids = {
    untouched: await seed({ email: "untouched@example.test", origin: "api" }),
    sentOnly: await seed({ email: "sent-only@example.test", events: ["sent"] }),
    opened: await seed({ email: "opened@example.test", events: ["sent", "opened"] }),
    clicked: await seed({ email: "clicked@example.test", events: ["sent", "clicked"] }),
    viewedOnly: await seed({ email: "viewed@example.test", events: ["sent", "viewed"] }),
    signed: await seed({
      email: "signed@example.test",
      events: ["sent", "opened", "viewed", "accepted"],
      accepted: true,
    }),
    declined: await seed({ email: "declined@example.test", events: ["sent", "declined"] }),
    declinedThenSigned: await seed({
      email: "changed-mind@example.test",
      events: ["sent", "declined", "accepted"],
      accepted: true,
    }),
    failed: await seed({
      email: "failed@example.test",
      events: ["sent"],
      outbound: { status: "failed", lastError: "550 mailbox unavailable" },
    }),
    // Rejected on its FIRST attempt, so there is no `sent` event at all —
    // `recordFailure` sets `status: "failed"` on a permanent rejection, and
    // `attemptDelivery` projects `sent` only on its success branch. This is
    // the one row that is in BOTH "Not sent" and "Delivery failed", which is
    // the overlap the chip's published description now names. Without it the
    // fixture's "every state the filters distinguish" claim was false and no
    // filter was ever cross-checked against the plain 550-on-first-attempt
    // case.
    failedNeverSent: await seed({
      email: "rejected-outright@example.test",
      outbound: { status: "failed", lastError: "550 no such user here" },
    }),
    bounced: await seed({
      email: "bounced@example.test",
      events: ["sent", "bounced"],
      outbound: { status: "bounced" },
    }),
    queued: await seed({ email: "queued@example.test", outbound: { status: "queued" } }),
    // Reminders ON, and otherwise an ordinary sent-and-unsigned row — which
    // is the state the whole reminder feature is about. It is the only send
    // in the fixture with the column set, so `remindersOn` selects exactly
    // one and `remindersOff` selects everything else: both chips are
    // non-vacuous and neither matches the whole table, which is what the
    // cross-check below requires of every filter.
    remindersOn: await seed({
      email: "being-nagged@example.test",
      events: ["sent"],
      remindersOn: true,
    }),
    // The three letter states (SHA-6061 / GH #54 §B7). None has a `sent`
    // event, so they also exercise the Not sent / Sent flip: only the
    // CONFIRMED live letter moves a send from Not sent to Sent.
    letterMailed: await seed({ email: "letter-mailed@example.test", letter: "live" }),
    letterTestOnly: await seed({ email: "letter-test@example.test", letter: "test" }),
    letterUnknown: await seed({ email: "letter-unknown@example.test", letter: "unknown" }),
    onAddendum: await seed({
      email: "addendum@example.test",
      versionId: addendumVersionId,
      events: ["sent"],
    }),
    // Retired below, after both of its sends exist.
    voided: await seed({ email: "voided@example.test", versionId: addendumVersionId }),
    signedThenSuperseded: await seed({
      email: "signed-then-superseded@example.test",
      versionId: addendumVersionId,
      events: ["sent", "accepted"],
      accepted: true,
    }),
  };
  await prisma.legalDocument.update({
    where: { id: addendumDocId },
    data: { retiredAt: new Date("2026-11-25T00:00:00Z") },
  });
  return ids;
}

async function context(): Promise<{ deliveryFailedIds: ReadonlySet<number> }> {
  return { deliveryFailedIds: await list.resolveDeliveryFailedIds() };
}

async function sqlIds(
  keys_: readonly import("../../src/lib/sends/filters").SendFilterKey[],
  ctx: { deliveryFailedIds: ReadonlySet<number> },
): Promise<Set<number>> {
  const rows = await prisma.send.findMany({
    where: filters.sendListWhere(
      { ...filters.EMPTY_SEND_LIST_QUERY, filters: [...keys_] },
      ctx,
    ),
    select: { id: true },
  });
  return new Set(rows.map((r) => r.id));
}

function predicateIds(
  loaded: Awaited<ReturnType<typeof sends.allSends>>,
  keys_: readonly import("../../src/lib/sends/filters").SendFilterKey[],
  ctx: { deliveryFailedIds: ReadonlySet<number> },
): Set<number> {
  return new Set(
    loaded.filter((send) => filters.matchesSendFilters(send, keys_, ctx)).map((s) => s.id),
  );
}

const sorted = (ids: Set<number>) => [...ids].sort((a, b) => a - b);

// ── The cross-check ─────────────────────────────────────────────────────────

test("every filter selects the SAME SET OF IDS in SQL and through its predicate", async () => {
  const ids = await seedEveryState();
  const all = await sends.allSends();
  const ctx = await context();
  assert.equal(all.length, Object.keys(ids).length, "the fixture lost a send");

  for (const filter of filters.SEND_FILTERS) {
    const fromSql = await sqlIds([filter.key], ctx);
    const fromPredicate = predicateIds(all, [filter.key], ctx);
    assert.deepEqual(
      sorted(fromSql),
      sorted(fromPredicate),
      `${filter.key}: the SQL fragment and the predicate disagree`,
    );
    // Non-vacuous, both ways. Two empty sets are equal, and so are two
    // everything sets — either would be a green cross-check proving nothing.
    assert.ok(fromSql.size > 0, `${filter.key} matched nothing in the fixture`);
    assert.ok(
      fromSql.size < all.length,
      `${filter.key} matched every send in the fixture, so it discriminates nothing`,
    );
  }
});

test("the fixture really is in the states the cross-check depends on", async () => {
  // The cross-check proves the two halves agree. This proves they agree about
  // the RIGHT answer — otherwise one shared misreading would satisfy both.
  const ids = await seedEveryState();
  const ctx = await context();
  const has = async (key: Parameters<typeof sqlIds>[0][number], id: number) =>
    (await sqlIds([key], ctx)).has(id);

  // "Not sent" is "no `sent` event", which is WIDER than "nothing has been
  // tried": mail queued for its first attempt is in it, and so is mail
  // rejected outright on that attempt. The chip's published description says
  // so, and the Delivery column is what tells the three apart — which is why
  // `tests/sends/filters.test.ts` asserting "queued mail is Queued, which is
  // not Not sent" is not a contradiction of the line below. That test is
  // about the COLUMN's state; this one is about the CHIP's set.
  assert.ok(await has("notSent", ids.untouched), "a send with no sent event is Not sent");
  assert.ok(await has("notSent", ids.queued), "queued mail has no sent event yet");
  assert.ok(!(await has("notSent", ids.sentOnly)));
  assert.ok(await has("sent", ids.sentOnly));

  // The letter states (SHA-6061 / GH #54 §B7). A CONFIRMED live letter is
  // the one thing besides a `sent` event that counts as sent; a test run
  // and an unknown-outcome claim both leave the send in Not sent, and
  // neither is "Letter mailed".
  assert.ok(await has("letterMailed", ids.letterMailed));
  assert.ok(await has("sent", ids.letterMailed), "a mailed letter counts as sent");
  assert.ok(!(await has("notSent", ids.letterMailed)));
  assert.ok(!(await has("letterMailed", ids.letterTestOnly)), "a test letter dispatches nothing");
  assert.ok(await has("notSent", ids.letterTestOnly));
  assert.ok(!(await has("letterMailed", ids.letterUnknown)), "unknown outcome is not an assertion");
  assert.ok(await has("notSent", ids.letterUnknown));
  assert.ok(!(await has("letterMailed", ids.sentOnly)), "email alone is not a letter");

  // Delivery failure is read off EmailOutbound, which has no FK to Send.
  assert.ok(await has("deliveryFailed", ids.failed));
  assert.ok(await has("deliveryFailed", ids.bounced));
  assert.ok(!(await has("deliveryFailed", ids.queued)), "queued is not failed");
  assert.ok(!(await has("deliveryFailed", ids.sentOnly)));

  // The overlap, in both directions: a send whose only attempt was rejected
  // has no `sent` event, so it is in "Not sent" AND in "Delivery failed".
  // Both halves of the cross-check above now evaluate against this state;
  // before it existed, every `failed`/`bounced` row in the fixture also
  // carried a `sent` event and the pair was never exercised.
  assert.ok(
    await has("notSent", ids.failedNeverSent),
    "a send rejected on its first attempt has no sent event, so it is Not sent",
  );
  assert.ok(
    await has("deliveryFailed", ids.failedNeverSent),
    "...and the same send is Delivery failed — the one row in both chips",
  );

  // Not opened / not clicked are derived from the trail, never from
  // Send.status — which folds clicked and viewed onto `opened` and so cannot
  // answer either question.
  assert.ok(await has("notOpened", ids.sentOnly));
  assert.ok(!(await has("notOpened", ids.opened)));
  assert.ok(!(await has("notOpened", ids.clicked)), "a click implies it was opened");
  assert.ok(!(await has("notOpened", ids.viewedOnly)), "a page load implies it was opened");
  assert.ok(await has("notClicked", ids.opened), "an open is not a click");
  assert.ok(!(await has("notClicked", ids.clicked)));
  // The deliberate one: `viewed` counts as a click, because the pixel is
  // unreliable and the agreement page loading is not.
  assert.ok(!(await has("notClicked", ids.viewedOnly)), "a page load counts as a click");
  // And "not opened"/"not clicked" require a SENT send: an unsent one is not
  // somebody who ignored you.
  assert.ok(!(await has("notOpened", ids.untouched)));
  assert.ok(!(await has("notClicked", ids.untouched)));

  assert.ok(await has("signed", ids.signed));
  assert.ok(await has("signed", ids.declinedThenSigned));
  assert.ok(!(await has("notSigned", ids.signed)));
  assert.ok(await has("notSigned", ids.declined));

  // A decline followed by an acceptance is SIGNED, not declined — and the
  // decline is still in the trail, which is what the Outcome column shows.
  assert.ok(!(await has("declined", ids.declinedThenSigned)));
  assert.ok(await has("declined", ids.declined));

  // Superseded is the VOIDED link, so a recipient who already signed the
  // retired agreement is not in it: that copy is the thing they would cite.
  assert.ok(await has("superseded", ids.voided));
  assert.ok(!(await has("superseded", ids.signedThenSuperseded)));
  assert.ok(!(await has("superseded", ids.sentOnly)), "the MSA is not retired");

  // The reminder chips (SHA-5999 / GH #52 §4) are the only two in this table
  // read off a COLUMN rather than the trail, so the fact worth pinning is
  // which column: a send that has been SENT is not thereby being reminded
  // about, and a send with reminders on is in exactly one of the two chips.
  assert.ok(await has("remindersOn", ids.remindersOn));
  assert.ok(!(await has("remindersOff", ids.remindersOn)), "the two chips are exclusive");
  assert.ok(
    await has("remindersOff", ids.sentOnly),
    "a sent send is not being reminded about unless somebody turned reminders on",
  );
  assert.ok(!(await has("remindersOn", ids.sentOnly)));
  // And no reminder chip is a question about the trail at all: the row with
  // reminders on has exactly one `sent` event and nothing else, so neither
  // chip can be an alias for a lifecycle state.
  assert.ok(await has("sent", ids.remindersOn));
  assert.ok(await has("notClicked", ids.remindersOn));
});

test("chips combine with AND, and both halves still agree on every pair", async () => {
  await seedEveryState();
  const all = await sends.allSends();
  const ctx = await context();

  let nonEmpty = 0;
  for (const a of filters.SEND_FILTER_KEYS) {
    for (const b of filters.SEND_FILTER_KEYS) {
      if (a >= b) continue;
      const pair = [a, b] as const;
      const fromSql = await sqlIds(pair, ctx);
      assert.deepEqual(
        sorted(fromSql),
        sorted(predicateIds(all, pair, ctx)),
        `${a} + ${b}: the SQL fragments and the predicates disagree`,
      );
      // AND narrows: a combination can never exceed either half.
      assert.ok(fromSql.size <= (await sqlIds([a], ctx)).size, `${a} + ${b} widened ${a}`);
      if (fromSql.size > 0) nonEmpty += 1;
    }
  }
  assert.ok(nonEmpty >= 10, `only ${nonEmpty} filter pairs matched anything — fixture too thin`);
});

test("the combinations an operator actually asks for are not empty", async () => {
  // Named explicitly, because "all pairs agree" is satisfied by all pairs
  // being empty. These are the questions GH #50 is about.
  const ids = await seedEveryState();
  const ctx = await context();
  const combos: [Parameters<typeof sqlIds>[0], number][] = [
    [["notSent", "notSigned"], ids.untouched],
    [["sent", "notOpened"], ids.sentOnly],
    [["sent", "notClicked"], ids.opened],
    [["deliveryFailed", "notSigned"], ids.failed],
    [["superseded", "notSigned"], ids.voided],
    [["declined", "notSigned"], ids.declined],
  ];
  for (const [keys_, expected] of combos) {
    const got = await sqlIds(keys_, ctx);
    assert.ok(got.has(expected), `${keys_.join(" + ")} lost send ${expected}`);
  }
});

// ── Sean's acceptance criterion ─────────────────────────────────────────────

test("a deliver:false API send appears at once, marked Not sent, Source API", async () => {
  // The literal report: "I was able to add some MSA Sends that had not sent
  // yet and they were not visable in the application."
  const response = await sendsListRoute.POST(
    apiRequest("POST", "/sends", { email: "sean-api@example.test", deliver: false }),
  );
  assert.equal(response.status, 201);
  const created = (await response.json()) as { id: number; origin: string | null };
  assert.equal(created.origin, "api", "the REST response says which door created it");

  const page = await render();
  assert.ok(page.hrefs.includes(`/sends/${created.id}`), "the API send is not on the list");
  assert.match(page.text, /sean-api@example\.test/);
  assert.match(page.text, /Not sent/, "an unsent send must say so, not show a row of dashes");
  assert.match(page.text, /API/, "Source must name the API");

  // And it is reachable by the chip, with a count beside it.
  const loaded = await list.loadSendList({ ...filters.EMPTY_SEND_LIST_QUERY, filters: ["notSent"] });
  assert.deepEqual(loaded.rows.map((r) => r.send.id), [created.id]);
  assert.equal(loaded.rows[0].delivery.label, "Not sent");
  assert.equal(loaded.counts.notSent, 1);

  // The operator door records itself as the operator, so the column really
  // discriminates rather than labelling everything "API".
  const operatorId = await seed({ email: "by-hand@example.test" });
  const both = await prisma.send.findMany({ select: { id: true, origin: true } });
  assert.equal(both.find((s) => s.id === created.id)?.origin, "api");
  assert.equal(both.find((s) => s.id === operatorId)?.origin, "operator");
});

test("a superseded send stays visible, labelled, and is kept by Not signed", async () => {
  // #45: hiding a voided send would make the outstanding-signature list
  // silently wrong, so no filter may drop it — least of all "Not signed".
  const ids = await seedEveryState();
  const unsigned = await list.loadSendList({
    ...filters.EMPTY_SEND_LIST_QUERY,
    filters: ["notSigned"],
  });
  assert.ok(
    unsigned.rows.some((r) => r.send.id === ids.voided),
    "Not signed dropped a superseded send",
  );

  const page = await render({ notSigned: "true" });
  assert.ok(page.hrefs.includes(`/sends/${ids.voided}`));
  assert.match(page.text, /Superseded/);
});

// ── Counts ──────────────────────────────────────────────────────────────────

test("each chip's count is what you would get by ADDING it to the active filters", async () => {
  const ids = await seedEveryState();
  const unfiltered = await list.loadSendList(filters.EMPTY_SEND_LIST_QUERY);
  const ctx = await context();

  // Unfiltered, every count is the filter's whole set.
  for (const filter of filters.SEND_FILTERS) {
    assert.equal(
      unfiltered.counts[filter.key],
      (await sqlIds([filter.key], ctx)).size,
      `${filter.key}'s unfiltered count is not its own set size`,
    );
  }

  // With "Not signed" on, every count narrows to the intersection. A count
  // that ignored the active chips would still read as the whole set here,
  // which is what makes this assertion bite.
  const withNotSigned = await list.loadSendList({
    ...filters.EMPTY_SEND_LIST_QUERY,
    filters: ["notSigned"],
  });
  for (const filter of filters.SEND_FILTERS) {
    const expected = (await sqlIds(["notSigned", filter.key], ctx)).size;
    assert.equal(
      withNotSigned.counts[filter.key],
      expected,
      `${filter.key}'s count ignored the active Not signed filter`,
    );
  }
  // Concretely: Signed is 0 once Not signed is on, and it was not 0 before.
  assert.ok(unfiltered.counts.signed > 0);
  assert.equal(withNotSigned.counts.signed, 0);
  // An active chip's own count is the current result size, so clicking an
  // already-active chip cannot appear to change the answer.
  assert.equal(withNotSigned.counts.notSigned, withNotSigned.total);

  // The search box narrows the counts too — a count computed without it
  // would tell an operator who had typed one company's name that 11 sends
  // are unsigned when 1 of their rows is.
  const searched = await list.loadSendList({
    ...filters.EMPTY_SEND_LIST_QUERY,
    search: "declined@example.test",
  });
  assert.equal(searched.total, 1);
  assert.equal(searched.counts.declined, 1);
  assert.equal(searched.counts.signed, 0);
  assert.equal(searched.rows[0].send.id, ids.declined);
});

test("the document picker and the created-date range narrow the same query", async () => {
  const ids = await seedEveryState();
  const onAddendum = await list.loadSendList({
    ...filters.EMPTY_SEND_LIST_QUERY,
    documentSlug: "security-addendum",
  });
  assert.deepEqual(
    sorted(new Set(onAddendum.rows.map((r) => r.send.id))),
    sorted(new Set([ids.onAddendum, ids.voided, ids.signedThenSuperseded])),
  );

  // Dates are inclusive at both ends: the same day in both boxes means that
  // day, not its first instant.
  await prisma.send.update({
    where: { id: ids.untouched },
    data: { createdAt: new Date("2026-11-10T18:30:00Z") },
  });
  const onDay = await list.loadSendList({
    ...filters.EMPTY_SEND_LIST_QUERY,
    createdFrom: "2026-11-10",
    createdTo: "2026-11-10",
  });
  assert.deepEqual(onDay.rows.map((r) => r.send.id), [ids.untouched]);
});

// ── Paging ──────────────────────────────────────────────────────────────────

test("paging is stable even when every send shares one createdAt", async () => {
  // `createdAt desc` alone is not a total order, and two sends created in the
  // same millisecond are ordinary. Under OFFSET paging an unstable sort
  // repeats one row on page 2 and skips another — so every row here is given
  // the SAME createdAt, which is the worst case rather than an unlikely one.
  const total = 2 * filters.SEND_PAGE_SIZE + 7;
  for (let i = 0; i < total; i += 1) {
    await seed({ email: `bulk-${String(i).padStart(3, "0")}@example.test` });
  }
  await prisma.send.updateMany({ data: { createdAt: new Date("2026-11-15T09:00:00Z") } });

  const seen: number[] = [];
  const pageCount = Math.ceil(total / filters.SEND_PAGE_SIZE);
  for (let page = 1; page <= pageCount; page += 1) {
    const result = await list.loadSendList({ ...filters.EMPTY_SEND_LIST_QUERY, page });
    assert.equal(result.total, total);
    assert.equal(result.pageCount, pageCount);
    assert.equal(
      result.rows.length,
      page < pageCount ? filters.SEND_PAGE_SIZE : total - (pageCount - 1) * filters.SEND_PAGE_SIZE,
    );
    seen.push(...result.rows.map((r) => r.send.id));
  }
  assert.equal(new Set(seen).size, total, "a row was repeated or skipped across pages");
  assert.deepEqual(seen, [...seen].sort((a, b) => b - a), "the order is not newest-first");

  // Asking for a page past the end clamps rather than showing a blank screen
  // with no way out but the address bar.
  const clamped = await list.loadSendList({ ...filters.EMPTY_SEND_LIST_QUERY, page: 99 });
  assert.equal(clamped.query.page, pageCount);
  assert.ok(clamped.rows.length > 0);
});

// ── The projection hazard ───────────────────────────────────────────────────

test("the list projects for the visible page only, not for every send in the database", async () => {
  // The old screen loaded every send with its whole trail and projected
  // across all of them, on every request. Proven behaviourally: give every
  // send an unprojected delivery signal, render page 1, and the sends that
  // are NOT on it must still be unprojected.
  const total = filters.SEND_PAGE_SIZE + 10;
  const ids: number[] = [];
  for (let i = 0; i < total; i += 1) {
    const email = `page-${String(i).padStart(3, "0")}@example.test`;
    const id = await seed({ email, outbound: { status: "sent" } });
    const outbound = await prisma.emailOutbound.findFirstOrThrow({ where: { toAddress: email } });
    await prisma.emailDeliveryEvent.create({
      data: { outboundId: outbound.id, type: "opened", source: "pixel" },
    });
    ids.push(id);
  }
  const unprojected = async (id: number) =>
    (await prisma.sendEvent.count({ where: { sendId: id, type: "opened" } })) === 0;
  assert.ok(await unprojected(ids[0]), "the fixture must start unprojected");

  const first = await list.loadSendList(filters.EMPTY_SEND_LIST_QUERY);
  const onPage = new Set(first.rows.map((r) => r.send.id));
  assert.equal(onPage.size, filters.SEND_PAGE_SIZE);

  for (const id of ids) {
    if (onPage.has(id)) {
      assert.ok(!(await unprojected(id)), `send ${id} is on the page and was not projected`);
    } else {
      assert.ok(
        await unprojected(id),
        `send ${id} is NOT on the page and was projected anyway — the whole table paid`,
      );
    }
  }

  // The backstop still reaches them: they project when their page is asked
  // for, which is what makes the residue bounded rather than permanent.
  const second = await list.loadSendList({ ...filters.EMPTY_SEND_LIST_QUERY, page: 2 });
  for (const id of second.rows.map((r) => r.send.id)) {
    assert.ok(!(await unprojected(id)), `send ${id} did not project when its page was asked for`);
  }
});

test("a delivery signal reaches the send's trail when it is CREATED, with no page render", async () => {
  // The hazard paginating created: these filters read the trail, and email
  // signals only reach the trail by projection. Before this lane the open
  // pixel wrote to EmailDeliveryEvent and nothing else, so a send stayed in
  // the "Not opened" bucket until somebody happened to look at it. Here the
  // pixel is driven for real and NOTHING renders.
  const email = "pixel@example.test";
  const sendId = await seed({ email, events: ["sent"], outbound: { status: "sent" } });
  const outbound = await prisma.emailOutbound.findFirstOrThrow({ where: { toAddress: email } });

  const ctx = await context();
  assert.ok(
    (await sqlIds(["notOpened"], ctx)).has(sendId),
    "nothing has opened it yet, so it is Not opened",
  );

  const gif = await openRoute.GET(
    new Request(`https://msa.example.com/api/email/open/${outbound.id}`),
    { params: Promise.resolve({ id: outbound.id }) },
  );
  assert.equal(gif.status, 200);
  assert.equal(gif.headers.get("content-type"), "image/gif");

  assert.equal(
    await prisma.sendEvent.count({ where: { sendId, type: "opened" } }),
    1,
    "the open did not reach the send's trail at creation time",
  );
  // Which is what makes the SQL filter right without a render first.
  assert.ok(!(await sqlIds(["notOpened"], ctx)).has(sendId), "the filter still says Not opened");

  // Idempotent: the same pixel fetched again is a second genuine open event
  // on the channel log and must not double-project the first one.
  await openRoute.GET(new Request(`https://msa.example.com/api/email/open/${outbound.id}`), {
    params: Promise.resolve({ id: outbound.id }),
  });
  assert.equal(await prisma.sendEvent.count({ where: { sendId, type: "opened" } }), 2);
  const projectedFrom = await prisma.sendEvent.findMany({
    where: { sendId, type: "opened" },
    select: { metaJson: true },
  });
  const sources = projectedFrom.map((e) => JSON.parse(e.metaJson).deliveryEventId as number);
  assert.equal(new Set(sources).size, 2, "two opens projected from one delivery event");
});

test("a pixel for mail that is not an MSA send touches no trail", async () => {
  // `projectSignalsForOutbound` keys off EmailOutbound.kind, so a notice or
  // a test email cannot append events to somebody's agreement.
  const sendId = await seed({ email: "notice@example.test", events: ["sent"] });
  const outbound = await prisma.emailOutbound.create({
    data: {
      toAddress: "notice@example.test",
      subject: "We updated our MSA",
      bodyText: "An update.",
      kind: "notice",
      refJson: JSON.stringify({ sendId }),
      status: "sent",
    },
  });
  const before = await prisma.sendEvent.count({ where: { sendId } });
  await openRoute.GET(new Request(`https://msa.example.com/api/email/open/${outbound.id}`), {
    params: Promise.resolve({ id: outbound.id }),
  });
  assert.equal(await prisma.sendEvent.count({ where: { sendId } }), before);
});

// ── The REST surface ────────────────────────────────────────────────────────

test("GET /api/v1/sends filters through the same module, and adds origin", async () => {
  const ids = await seedEveryState();
  const listed = async (query: string) => {
    const response = await sendsListRoute.GET(apiRequest("GET", `/sends${query}`));
    assert.equal(response.status, 200, `GET /sends${query} was ${response.status}`);
    const body = (await response.json()) as { sends: { id: number; origin: string | null }[] };
    return body.sends;
  };
  const ctx = await context();

  for (const filter of filters.SEND_FILTERS) {
    const rows = await listed(`?${filter.key}=true&limit=200`);
    assert.deepEqual(
      sorted(new Set(rows.map((s) => s.id))),
      sorted(await sqlIds([filter.key], ctx)),
      `${filter.key} over REST is not the filter the screen applies`,
    );
  }

  // GH #50's own spelling of the API form, and the chip key, agree.
  assert.deepEqual(
    sorted(new Set((await listed("?clicked=false&limit=200")).map((s) => s.id))),
    sorted(await sqlIds(["notClicked"], ctx)),
  );
  // Combining is AND here too.
  assert.deepEqual(
    sorted(new Set((await listed("?notSigned=true&superseded=true&limit=200")).map((s) => s.id))),
    sorted(await sqlIds(["notSigned", "superseded"], ctx)),
  );
  // origin is on the wire, and null for a row that predates the column.
  await prisma.send.update({ where: { id: ids.sentOnly }, data: { origin: null } });
  const all = await listed("?limit=200");
  assert.equal(all.find((s) => s.id === ids.sentOnly)?.origin, null);
  assert.equal(all.find((s) => s.id === ids.untouched)?.origin, "api");
});

test("GET /api/v1/sends REFUSES a filter polarity it cannot answer", async () => {
  // Where the API deliberately differs from the screen: an integration that
  // asked for a filter and silently got an unfiltered page would act on the
  // wrong set of agreements.
  await seedEveryState();
  const response = await sendsListRoute.GET(apiRequest("GET", "/sends?deliveryFailed=false"));
  assert.equal(response.status, 422);
  const body = (await response.json()) as {
    error: { code: string; message: string; details?: { path: string }[] };
  };
  assert.equal(body.error.code, "validation_failed");
  assert.match(body.error.message, /deliveryFailed=false/);
  assert.deepEqual(body.error.details?.map((d) => d.path), ["deliveryFailed"]);

  // A supported polarity of the same parameter is fine, so the refusal is
  // about the polarity and not about the name.
  assert.equal((await sendsListRoute.GET(apiRequest("GET", "/sends?deliveryFailed=true"))).status, 200);
});

// ── The screen under bad input ──────────────────────────────────────────────

test("the screen renders a mangled query instead of erroring on it", async () => {
  const ids = await seedEveryState();
  const page = await render({
    page: "banana",
    notSent: "yes",
    from: "2026-13-45",
    wat: ["a", "b"],
  });
  // Every send is still listed: nothing was quietly filtered by junk.
  for (const id of Object.values(ids)) {
    assert.ok(page.hrefs.includes(`/sends/${id}`), `send ${id} vanished on a mangled query`);
  }
  assert.match(page.text, /Stages reached/);
});

test("the page summary carries #52's separate Reminded figure, page-scoped", async () => {
  // The rendered LABEL is deliberately not asserted here: walkTree does not
  // invoke function components (see its comment), so `Reminded` sits inside
  // <FunnelRow> where no page.text assertion can reach it — exactly as every
  // FUNNEL_LABEL rung already does. What IS assertable, and is the half that
  // could silently go wrong, is the number the screen is handed.
  await seedEveryState();
  const nagged = await seed({
    email: "nagged@example.test",
    events: ["sent", "reminder_sent", "reminder_sent"],
  });
  const naggedOnce = await seed({
    email: "nagged-once@example.test",
    events: ["sent", "reminder_sent"],
  });

  const all = await list.loadSendList(filters.EMPTY_SEND_LIST_QUERY);
  // Two sends were chased, not three emails' worth: the figure counts sends,
  // so it stays comparable with the Sent rung beside it.
  assert.equal(all.pageReminded, 2, "both nagged sends must count, each once");
  assert.ok(
    all.pageReminded < all.pageFunnel.sent,
    "a reminder must never inflate Sent; the nagged sends were sent too",
  );

  // Page-scoped like pageFunnel, and the screen says "on this page" next to
  // it. A figure computed over the whole table under that wording would lie.
  const narrow = await list.loadSendList({
    ...filters.EMPTY_SEND_LIST_QUERY,
    search: "nagged-once@example.test",
  });
  assert.equal(narrow.rows.length, 1);
  assert.equal(narrow.rows[0].send.id, naggedOnce);
  assert.equal(narrow.pageReminded, 1);

  const none = await list.loadSendList({
    ...filters.EMPTY_SEND_LIST_QUERY,
    search: "untouched@example.test",
  });
  assert.equal(none.rows.length, 1);
  assert.equal(none.pageReminded, 0, "a page with no reminders reads 0");

  // And the ledger/indicator half is untouched by it: being reminded is not
  // the same as having reminders turned ON, which is the chip's question.
  assert.equal(
    (await list.loadSendList({ ...filters.EMPTY_SEND_LIST_QUERY, filters: ["remindersOn"] }))
      .rows.some((r) => r.send.id === nagged),
    false,
    "nobody turned reminders on for the nagged fixture; the two reads are distinct",
  );
});

test("the screen's chips, counts and pager are links an operator can share", async () => {
  await seedEveryState();
  const page = await render({ notSigned: "true" });
  // The active chip's link turns it OFF; the others ADD to it. Both carry
  // the state in the URL, which is what makes the view shareable.
  assert.ok(page.hrefs.includes("/sends"), "the active chip must offer a way to clear it");
  assert.ok(page.hrefs.includes("/sends?notOpened=true&notSigned=true"));
  assert.ok(page.hrefs.includes("/sends?notSigned=true&signed=true"));
});
