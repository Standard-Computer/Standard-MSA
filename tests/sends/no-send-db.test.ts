// SHA-5933 / GH #50 §6: contacts with no send, against a real database.
//
// Sean: "On the API, I was able to add some 'MSA Sends' that had not sent yet
// and they were not visable in the application." #50 gives three candidate
// explanations and this file is about the most concrete of them:
// `POST /api/v1/contacts` calls `upsertRecipient` and creates NO SEND, so a
// contact added that way appeared on no operator screen at all — not
// mislabelled, not on page 4, absent.
//
// THE POINT OF THIS FILE is that the two halves of that cannot drift:
//
//   - the SUBJECT is the right set. A contact created exactly the way the API
//     route creates one is listed; a contact who HAS a send is not. Both
//     polarities, because `{ sends: { none: {} } }` reduced to `{}` would list
//     everybody and still look like a working screen.
//   - the GATE refuses a moved count, in BOTH directions, having done nothing.
//     #51 hangs bulk "Send now" over this selection — it creates an agreement
//     on the in-force MSA — so the refusal has to exist before the action, and
//     an email to a customer is not recoverable.
//
// The acceptance-line cases drive `POST /api/v1/contacts` FOR REAL, because
// that endpoint is the claim and a fixture that called `upsertRecipient`
// itself would not notice it changing. The bulk fixtures call that one write
// path directly — see `seedContact` for why, which is the API key's rate
// limit rather than convenience.
//
// The screen assertions walk the element tree a server component returns, the
// same stance (and the same aliases) as tests/sends/list-filters-db.test.ts —
// and the same reason the "No send yet" markup is written inline in the page
// rather than extracted into components.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5933-no-send-"));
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
let fields: typeof import("../../src/lib/sends/fields");
let list: typeof import("../../src/lib/sends/list");
let noSend: typeof import("../../src/lib/sends/noSend");
let selection: typeof import("../../src/lib/sends/selection");
let selectionForm: typeof import("../../src/lib/sends/selectionForm");
let sendsPage: typeof import("../../src/app/sends/page");
let contactsRoute: typeof import("../../src/app/api/v1/contacts/route");
let contactEmailsPage: typeof import("../../src/app/sends/contacts/emails/page");

let apiKey = "";
let msaVersionId = 0;

const API_BASE = "https://msa.example.com/api/v1";

function apiRequest(method: string, path: string, body?: unknown): Request {
  return new Request(`${API_BASE}${path}`, {
    method,
    headers: { authorization: `Bearer ${apiKey}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

/**
 * Walk a server component's returned tree, collecting text, hrefs and the
 * aria-labels the selection column depends on.
 *
 * Function components are not invoked — the same stance, and the same
 * reasons, as tests/sends/list-filters-db.test.ts.
 */
function walkTree(node: unknown): {
  text: string;
  hrefs: string[];
  labels: string[];
  values: string[];
  textareas: string[];
} {
  const texts: string[] = [];
  const hrefs: string[] = [];
  const labels: string[] = [];
  const values: string[] = [];
  const textareas: string[] = [];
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
    if (typeof props["aria-label"] === "string") labels.push(props["aria-label"]);
    if (props.type === "checkbox" || props.type === "hidden") {
      values.push(`${String(props.name ?? "")}=${String(props.value ?? "")}`);
    }
    // The copy screen's addresses live in a read-only `<textarea value={…}>`,
    // which is a PROP and not a child, so a walker that only followed
    // `children` would see an empty screen and pass.
    if ((el as { type?: unknown }).type === "textarea") {
      textareas.push(String(props.value ?? ""));
    }
    walk(props.children);
  };
  walk(node);
  return { text: texts.join(" ").replace(/\s+/g, " "), hrefs, labels, values, textareas };
}

const render = async (query: Record<string, string | string[] | undefined> = {}) =>
  walkTree(await sendsPage.default({ searchParams: Promise.resolve(query) }));

/** The "No send yet" subject, with whatever scope the case needs. */
const renderNoSend = async (query: Record<string, string | string[] | undefined> = {}) =>
  render({ subject: "no-send", ...query });

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  keys = await import("../../src/lib/api/keys");
  sends = await import("../../src/lib/sends/sends");
  fields = await import("../../src/lib/sends/fields");
  list = await import("../../src/lib/sends/list");
  noSend = await import("../../src/lib/sends/noSend");
  selection = await import("../../src/lib/sends/selection");
  selectionForm = await import("../../src/lib/sends/selectionForm");
  sendsPage = await import("../../src/app/sends/page");
  contactsRoute = await import("../../src/app/api/v1/contacts/route");
  contactEmailsPage = await import("../../src/app/sends/contacts/emails/page");

  apiKey = (await keys.createApiKey("sha5933 no-send e2e", [])).plaintext;
  const { mintSession } = await import("../../src/lib/auth/session");
  sessionCookie = await mintSession(OPERATOR_PASSWORD);
});

beforeEach(async () => {
  await prisma.emailDeliveryEvent.deleteMany();
  await prisma.emailOutbound.deleteMany();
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
});

after(async () => {
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

// ── Fixtures ────────────────────────────────────────────────────────────────

/**
 * A contact created THE WAY THE API CREATES ONE: through the real route.
 *
 * Used where the claim is about that endpoint — #50's acceptance line is
 * about `POST /api/v1/contacts` specifically, and a fixture that called
 * `upsertRecipient` itself would not notice the route changing. It is NOT
 * used for bulk fixtures: the key is rate-limited at 120 requests a minute
 * (src/lib/api/ratelimit.ts), which a 57-row pagination fixture exhausts, and
 * a test that 429s is testing the limiter rather than the list.
 */
async function postContact(body: Record<string, unknown>): Promise<number> {
  const res = await contactsRoute.POST(apiRequest("POST", "/contacts", body));
  assert.equal(res.status, 201, `POST /contacts returned ${res.status}`);
  const json = (await res.json()) as { id: number };
  return json.id;
}

/**
 * The same contact, through the one write path the route calls.
 *
 * `POST /api/v1/contacts` is a schema parse, a `normalizeEmail` and then
 * exactly this (src/app/api/v1/contacts/route.ts), and `upsertRecipient` is
 * documented as the ONE write path for `Recipient` — so a row made this way
 * is the row that endpoint makes. For the cases where the endpoint itself is
 * the claim, use `postContact` above.
 */
async function seedContact(input: {
  email: string;
  name?: string;
  company?: string;
}): Promise<number> {
  const row = await sends.upsertRecipient({
    // Spread the empty input rather than listing every column: SHA-5899 added
    // six, and a fixture that lists them is one more place to forget one.
    ...fields.EMPTY_RECIPIENT_INPUT,
    email: input.email,
    fullName: input.name ?? "",
    companyName: input.company ?? "",
  });
  return row.id;
}

/** A contact who DOES have a send — the row this subject must exclude. */
async function contactWithSend(email: string): Promise<{ recipientId: number; sendId: number }> {
  const { send } = await sends.createSend(msaVersionId, { email }, "operator");
  const row = await prisma.recipient.findFirstOrThrow({ where: { email } });
  return { recipientId: row.id, sendId: send.id };
}

// ── The subject: the right set, both polarities ─────────────────────────────

test("a contact created through POST /api/v1/contacts appears under “No send yet”", async () => {
  // #50's acceptance line, verbatim. The endpoint creates a Recipient and no
  // Send, which is why this contact was invisible on every operator screen.
  const id = await postContact({
    email: "api-contact@example.test",
    name: "Dana Reyes",
    company: "Northwind Metalworks",
  });

  const sendList = await render();
  assert.ok(
    !sendList.text.includes("api-contact@example.test"),
    "the SEND list must not list a contact with no send — there is no send to list",
  );

  const page = await renderNoSend();
  assert.ok(
    page.text.includes("api-contact@example.test"),
    `the "No send yet" list does not show the API-created contact: ${page.text.slice(0, 400)}`,
  );
  assert.ok(page.text.includes("Dana Reyes"), "the row must show the contact's name");
  assert.ok(
    page.text.includes("Northwind Metalworks"),
    "the row must show the contact's company",
  );
  // The status cell is a CONSTANT and not a blank — the lesson Part A's "Not
  // sent" chip encodes, and §6's "shown as rows with status 'No send yet'".
  assert.ok(
    page.text.includes(noSend.NO_SEND_STATUS_LABEL),
    `the row must read "${noSend.NO_SEND_STATUS_LABEL}"`,
  );

  // And the loader agrees with the screen, down to the id.
  const loaded = await list.loadNoSendList(noSend.parseNoSendListQuery(new URLSearchParams()));
  assert.deepEqual(
    loaded.rows.map((r) => r.id),
    [id],
  );
  assert.equal(loaded.total, 1);
});

test("a contact who HAS a send is excluded — the polarity that proves the filter bites", async () => {
  await postContact({ email: "no-send@example.test" });
  const { recipientId } = await contactWithSend("has-send@example.test");

  const page = await renderNoSend();
  assert.ok(page.text.includes("no-send@example.test"), "the contact with no send is missing");
  assert.ok(
    !page.text.includes("has-send@example.test"),
    `a contact WITH a send is on the "No send yet" list: ${page.text.slice(0, 400)}`,
  );

  const loaded = await list.loadNoSendList(noSend.parseNoSendListQuery(new URLSearchParams()));
  assert.equal(loaded.total, 1);
  assert.ok(!loaded.rows.some((r) => r.id === recipientId));
});

test("a contact leaves the subject the moment a send is created for them", async () => {
  // The same fact as the test above, driven forwards in time rather than set
  // up in two states: this is the transition #51's "Send now" will cause, and
  // the one the selection gate below has to notice mid-flight.
  const id = await postContact({ email: "about-to-be-sent@example.test" });
  const empty = new URLSearchParams();
  assert.equal((await list.loadNoSendList(noSend.parseNoSendListQuery(empty))).total, 1);

  await sends.createSend(msaVersionId, { email: "about-to-be-sent@example.test" }, "operator");

  assert.equal(
    (await list.loadNoSendList(noSend.parseNoSendListQuery(empty))).total,
    0,
    "the contact still counts as having no send after one was created for them",
  );
  const after = await prisma.recipient.findUniqueOrThrow({ where: { id } });
  assert.equal(after.email, "about-to-be-sent@example.test", "the contact row itself survives");
});

// ── The screen: tabs, counts, labels, selection controls ────────────────────

test("the subject tabs carry their own counts, so the list announces itself", async () => {
  await seedContact({ email: "one@example.test" });
  await seedContact({ email: "two@example.test" });
  await contactWithSend("sent@example.test");

  const page = await render();
  // The tab is how an operator learns the list exists at all, which is the
  // half of Sean's complaint a silent tab would not fix.
  assert.ok(
    page.text.includes(noSend.NO_SEND_SUBJECT_LABEL),
    "the send list does not offer the “No send yet” subject",
  );
  assert.ok(
    page.hrefs.some((href) => href.includes(`subject=${noSend.NO_SEND_SUBJECT}`)),
    `no tab links to the other subject: ${page.hrefs.join(" ")}`,
  );
  assert.equal(await list.countNoSendRecipients(noSend.parseNoSendListQuery(new URLSearchParams())), 2);
  assert.equal(
    await list.countSendsForScope(noSend.parseNoSendListQuery(new URLSearchParams())),
    1,
    "the Sends tab's count is the chip-free total under the shared scope",
  );
});

test("every row carries a selection checkbox, labelled for a screen reader", async () => {
  await seedContact({ email: "labelled@example.test" });
  await seedContact({ email: "also-labelled@example.test" });

  const page = await renderNoSend();
  // The same `aria-label` SHAPE as the send rows' "Select the send to …", so a
  // screen-reader operator hears what the box takes rather than "checkbox"
  // twice. Asserted per row, not "at least one".
  for (const email of ["labelled@example.test", "also-labelled@example.test"]) {
    assert.ok(
      page.labels.includes(`Select the contact ${email}`),
      `no checkbox is labelled for ${email}: ${page.labels.join(" | ")}`,
    );
  }
  assert.ok(
    page.labels.some((label) => /^Select all 2 contacts on this page$/.test(label)),
    `the header select-all is unlabelled or miscounted: ${page.labels.join(" | ")}`,
  );
  // The row boxes submit the RECIPIENT ids, under the shared wire name.
  const ids = (await prisma.recipient.findMany({ select: { id: true } })).map((r) => r.id);
  for (const id of ids) {
    assert.ok(
      page.values.includes(`${selectionForm.SELECTED_ID_PARAM}=${id}`),
      `recipient ${id} has no submittable checkbox: ${page.values.join(" | ")}`,
    );
  }
});

test("the selection form carries the search and the count, not the page", async () => {
  for (let i = 0; i < 60; i += 1) {
    await seedContact({ email: `bulk-${String(i).padStart(2, "0")}@example.test` });
  }

  const page = await renderNoSend({ q: "bulk-0", page: "2" });
  // 10 match "bulk-0" (bulk-00..bulk-09), one page — so `page=2` clamps to 1.
  assert.ok(
    page.values.includes("q=bulk-0"),
    `the form does not carry the search: ${page.values.join(" | ")}`,
  );
  assert.ok(
    page.values.includes(`${noSend.SEND_SUBJECT_PARAM}=${noSend.NO_SEND_SUBJECT}`),
    "the form does not carry the subject — submitting it would land on the send list",
  );
  assert.ok(
    !page.values.some((v) => v.startsWith("page=")),
    `the form carries a page, which a selection spanning every page must not: ${page.values.join(" | ")}`,
  );

  // With 60 contacts and no search, the all-that-match box carries the TOTAL.
  const all = await renderNoSend();
  assert.ok(
    all.values.includes(`${selectionForm.SELECT_ALL_MATCHING_PARAM}=60`),
    `the all-that-match box does not carry the count the operator was shown: ${all.values.join(" | ")}`,
  );
  assert.ok(
    all.text.includes("Select all 60 contacts with no send that match this search"),
    "the all-that-match box is unlabelled",
  );
});

// ── Pagination ──────────────────────────────────────────────────────────────

test("the list pages on the documented page size, stably, and clamps out of range", async () => {
  const size = (await import("../../src/lib/sends/filters")).SEND_PAGE_SIZE;
  const created: number[] = [];
  for (let i = 0; i < size + 7; i += 1) {
    created.push(await seedContact({ email: `page-${String(i).padStart(3, "0")}@example.test` }));
  }

  const empty = new URLSearchParams();
  const first = await list.loadNoSendList(noSend.parseNoSendListQuery(empty));
  assert.equal(first.total, size + 7);
  assert.equal(first.pageCount, 2);
  assert.equal(first.rows.length, size);

  const second = await list.loadNoSendList(
    noSend.parseNoSendListQuery(new URLSearchParams("page=2")),
  );
  assert.equal(second.rows.length, 7);

  // No row is repeated across the boundary and none is skipped — the reason
  // NO_SEND_LIST_ORDER breaks ties on `id` (every row here shares a
  // `createdAt` to the second, and SQLite is free to reorder otherwise).
  const seen = [...first.rows, ...second.rows].map((r) => r.id);
  assert.equal(new Set(seen).size, created.length, "a row was repeated or skipped across pages");
  assert.deepEqual([...seen].sort((a, b) => a - b), [...created].sort((a, b) => a - b));

  // Out of range CLAMPS rather than serving a blank screen whose only way out
  // is editing the URL.
  const far = await list.loadNoSendList(
    noSend.parseNoSendListQuery(new URLSearchParams("page=99")),
  );
  assert.equal(far.query.page, 2);
  assert.equal(far.rows.length, 7);

  const page = await renderNoSend({ page: "2" });
  assert.ok(page.text.includes("Page 2 of 2"), "the pager does not report where it is");
  assert.ok(
    page.hrefs.some(
      (href) => href.includes(`subject=${noSend.NO_SEND_SUBJECT}`) && !href.includes("page="),
    ),
    `the pager's “Newer” link drops the subject: ${page.hrefs.join(" ")}`,
  );
});

test("the shared search and date range survive a subject switch", async () => {
  await seedContact({ email: "keep@northwind.example.test", company: "Northwind" });
  await seedContact({ email: "drop@other.example.test", company: "Other" });

  const page = await renderNoSend({ q: "northwind" });
  assert.ok(page.text.includes("keep@northwind.example.test"));
  assert.ok(!page.text.includes("drop@other.example.test"));
  // Both tabs keep the search: an operator who has typed a company name has
  // not stopped meaning it.
  assert.ok(
    page.hrefs.filter((href) => href.includes("q=northwind")).length >= 2,
    `the subject tabs drop the search: ${page.hrefs.join(" ")}`,
  );
});

// ── The gate: re-evaluation, both directions ────────────────────────────────

test("select-all-matching resolves every contact when nothing has moved", async () => {
  await seedContact({ email: "a@example.test" });
  await seedContact({ email: "b@example.test" });
  await seedContact({ email: "c@example.test" });

  const parsed = selection.parseNoSendSelection(
    new URLSearchParams(`${selectionForm.SELECT_ALL_MATCHING_PARAM}=3`),
  );
  assert.ok(parsed.ok);
  const resolved = await selection.resolveNoSendSelection(parsed.selection, 100);
  assert.ok(resolved.ok, resolved.ok ? "" : resolved.error);
  assert.equal(resolved.mode, "matching");
  assert.deepEqual(
    resolved.recipients.map((r) => r.email).sort(),
    ["a@example.test", "b@example.test", "c@example.test"],
  );
  assert.ok(resolved.recipients.every((r) => r.skip === null), "nothing should be skipped");
});

test("select-all-matching REFUSES when a contact has been ADDED since it was confirmed", async () => {
  await seedContact({ email: "a@example.test" });
  await seedContact({ email: "b@example.test" });

  const parsed = selection.parseNoSendSelection(
    new URLSearchParams(`${selectionForm.SELECT_ALL_MATCHING_PARAM}=2`),
  );
  assert.ok(parsed.ok);
  // The race this exists for: another operator, or a `POST /contacts` caller,
  // between the render and the submit.
  await seedContact({ email: "arrived-late@example.test" });

  const resolved = await selection.resolveNoSendSelection(parsed.selection, 100);
  assert.ok(!resolved.ok, "a moved count must refuse, not act on 3 rows the operator never saw");
  assert.match(resolved.error, /You selected all 2 contacts with no send, and 3 match now/);
  assert.match(resolved.error, /Nothing has been done/);
});

test("select-all-matching REFUSES when a contact has been REMOVED since it was confirmed", async () => {
  await seedContact({ email: "a@example.test" });
  await seedContact({ email: "b@example.test" });
  await seedContact({ email: "c@example.test" });

  const parsed = selection.parseNoSendSelection(
    new URLSearchParams(`${selectionForm.SELECT_ALL_MATCHING_PARAM}=3`),
  );
  assert.ok(parsed.ok);
  // The removal that matters most on THIS subject: somebody sent them an
  // agreement, so they are no longer a contact with no send.
  await sends.createSend(msaVersionId, { email: "c@example.test" }, "operator");

  const resolved = await selection.resolveNoSendSelection(parsed.selection, 100);
  assert.ok(!resolved.ok, "a shrunken set must refuse, not silently act on the remaining 2");
  assert.match(resolved.error, /You selected all 3 contacts with no send, and 2 match now/);
  assert.match(resolved.error, /Nothing has been done/);
});

test("a selection larger than the action's own limit is refused with both numbers", async () => {
  for (let i = 0; i < 4; i += 1) await seedContact({ email: `over-${i}@example.test` });

  const parsed = selection.parseNoSendSelection(
    new URLSearchParams(`${selectionForm.SELECT_ALL_MATCHING_PARAM}=4`),
  );
  assert.ok(parsed.ok);
  const resolved = await selection.resolveNoSendSelection(parsed.selection, 3);
  assert.ok(!resolved.ok);
  assert.match(resolved.error, /4 contacts with no send match this search/);
  assert.match(resolved.error, /at most 3 at a time/);
  assert.match(resolved.error, /Nothing has been done/);
});

test("the gate reads ONE capped page, so a huge filter cannot be loaded into memory", async () => {
  // `resolveNoSendSelection` asks both of its questions — "too big?" and "has
  // it moved?" — of a single `findMany` capped at `limit + 1`. That cap is a
  // real claim and not a detail: without it the resolver materialises every
  // matching row before deciding to refuse, so "this action takes at most 3
  // at a time" would be enforced only AFTER paying for 5000 rows. A
  // behaviour-only test cannot see the difference (`rows.length > limit` is
  // still correct uncapped), so the bound is asserted directly.
  for (let i = 0; i < 5; i += 1) await seedContact({ email: `cap-${i}@example.test` });

  const delegate = prisma.recipient as unknown as {
    findMany: (args: { take?: number }) => Promise<unknown>;
  };
  const original = delegate.findMany.bind(prisma.recipient);
  const takes: (number | undefined)[] = [];
  delegate.findMany = (args) => {
    takes.push(args.take);
    return original(args);
  };
  try {
    const parsed = selection.parseNoSendSelection(
      new URLSearchParams(`${selectionForm.SELECT_ALL_MATCHING_PARAM}=5`),
    );
    assert.ok(parsed.ok);
    const resolved = await selection.resolveNoSendSelection(parsed.selection, 2);

    // The refusal still names the REAL number, not the cap — that is what the
    // one extra count query on this branch is for.
    assert.ok(!resolved.ok);
    assert.match(resolved.error, /5 contacts with no send match this search/);
    assert.match(resolved.error, /at most 2 at a time/);

    assert.deepEqual(
      takes,
      [3],
      `the gate read with take=${JSON.stringify(takes)}; it must read exactly one page of ` +
        "limit + 1 = 3 rows, so an unbounded filter is refused rather than loaded",
    );
  } finally {
    delegate.findMany = original;
  }

  // And the happy path reads the same single capped page.
  const takesOk: (number | undefined)[] = [];
  delegate.findMany = (args) => {
    takesOk.push(args.take);
    return original(args);
  };
  try {
    const parsed = selection.parseNoSendSelection(
      new URLSearchParams(`${selectionForm.SELECT_ALL_MATCHING_PARAM}=5`),
    );
    assert.ok(parsed.ok);
    const resolved = await selection.resolveNoSendSelection(parsed.selection, 100);
    assert.ok(resolved.ok, resolved.ok ? "" : resolved.error);
    assert.equal(resolved.recipients.length, 5);
    assert.deepEqual(takesOk, [101]);
  } finally {
    delegate.findMany = original;
  }
});

test("the ids form resolves exactly the rows that were ticked", async () => {
  const a = await seedContact({ email: "ticked-a@example.test" });
  await seedContact({ email: "not-ticked@example.test" });
  const c = await seedContact({ email: "ticked-c@example.test" });

  const parsed = selection.parseNoSendSelection(
    new URLSearchParams(
      [
        `${selectionForm.SELECTED_ID_PARAM}=${a}`,
        `${selectionForm.SELECTED_ID_PARAM}=${c}`,
      ].join("&"),
    ),
  );
  assert.ok(parsed.ok);
  const resolved = await selection.resolveNoSendSelection(parsed.selection, 100);
  assert.ok(resolved.ok, resolved.ok ? "" : resolved.error);
  assert.equal(resolved.mode, "ids");
  assert.deepEqual(resolved.recipients.map((r) => r.email).sort(), [
    "ticked-a@example.test",
    "ticked-c@example.test",
  ]);
});

test("a ticked contact who gained a send is REPORTED with a skip reason, never dropped", async () => {
  // `bulkSkipReason`'s equivalent for this subject (#50 §6). The ids form is
  // taken as given — the operator pointed at rows the list rendered — so the
  // row cannot be filtered out silently: #51's "Send now" acting on 1 of 2
  // ticked rows would report success for a contact it never touched, and
  // acting on BOTH would leave one customer holding two agreements.
  const a = await seedContact({ email: "still-no-send@example.test" });
  const b = await seedContact({ email: "sent-meanwhile@example.test" });
  await sends.createSend(msaVersionId, { email: "sent-meanwhile@example.test" }, "operator");

  const parsed = selection.parseNoSendSelection(
    new URLSearchParams(
      [
        `${selectionForm.SELECTED_ID_PARAM}=${a}`,
        `${selectionForm.SELECTED_ID_PARAM}=${b}`,
      ].join("&"),
    ),
  );
  assert.ok(parsed.ok);
  const resolved = await selection.resolveNoSendSelection(parsed.selection, 100);
  assert.ok(resolved.ok, resolved.ok ? "" : resolved.error);
  assert.equal(resolved.recipients.length, 2, "the stale row was dropped instead of reported");

  const stale = resolved.recipients.find((r) => r.email === "sent-meanwhile@example.test");
  assert.ok(stale !== undefined);
  assert.equal(stale.skip?.code, "hasSend");
  assert.match(stale.skip!.label, /already have a send|now has a send/);
  const fresh = resolved.recipients.find((r) => r.email === "still-no-send@example.test");
  assert.equal(fresh?.skip, null, "a contact who still has no send must not be skipped");

  // And the pure predicate is the same answer, both polarities.
  assert.equal(noSendSkip({ sends: [] }), null);
  assert.equal(noSendSkip({ sends: [{}] })?.code, "hasSend");
});

/** `noSendSkipReason`, read through a local alias so the assertion is short. */
function noSendSkip(row: { sends: readonly object[] }) {
  return selection.noSendSkipReason(row);
}

test("an unreadable or empty selection is refused in this subject's own words", async () => {
  await seedContact({ email: "a@example.test" });

  const nothing = selection.parseNoSendSelection(new URLSearchParams());
  assert.ok(!nothing.ok);
  assert.match(nothing.error, /Tick the contacts you want/);

  const unreadable = selection.parseNoSendSelection(
    new URLSearchParams(`${selectionForm.SELECT_ALL_MATCHING_PARAM}=lots`),
  );
  assert.ok(!unreadable.ok);
  assert.match(unreadable.error, /does not say how many contacts were selected/);

  // More ids than a page can hold cannot have come from one page's boxes.
  const size = (await import("../../src/lib/sends/filters")).SEND_PAGE_SIZE;
  const tooMany = selection.parseNoSendSelection(
    new URLSearchParams(
      Array.from({ length: size + 1 }, (_, i) => `${selectionForm.SELECTED_ID_PARAM}=${i + 1}`).join("&"),
    ),
  );
  assert.ok(!tooMany.ok);
  assert.match(tooMany.error, /Select all contacts with no send that match this search/);
});

// ── The action that stands on the gate ──────────────────────────────────────

test("Copy emails lists the ticked contacts' addresses, one per line", async () => {
  const a = await seedContact({ email: "copy-a@example.test" });
  const b = await seedContact({ email: "copy-b@example.test" });
  await seedContact({ email: "copy-c@example.test" });

  const page = walkTree(
    await contactEmailsPage.default({
      searchParams: Promise.resolve({ [selectionForm.SELECTED_ID_PARAM]: [String(a), String(b)] }),
    }),
  );
  // `walkTree` joins text NODES with a space, and the plural "s" is its own
  // node (`{n === 1 ? "" : "s"}`), so the rendered sentence reaches here as
  // "2 selected contact s with no send". Matched loosely over that gap rather
  // than asserting the broken spelling, which would pin the walker's quirk
  // instead of the screen's words.
  assert.match(page.text, /2 selected contact ?s? ?with no send/);
  assert.equal(
    page.textareas.length,
    1,
    "the addresses belong in one read-only textarea, selectable without JavaScript",
  );
  assert.deepEqual(page.textareas[0].split("\n").sort(), [
    "copy-a@example.test",
    "copy-b@example.test",
  ]);
  assert.ok(
    !page.textareas[0].includes("copy-c@example.test"),
    "an unticked contact's address is on the copy screen",
  );
  assert.ok(
    page.hrefs.some((href) => href.includes(`subject=${noSend.NO_SEND_SUBJECT}`)),
    `“Back to the list” drops the subject: ${page.hrefs.join(" ")}`,
  );
});

test("Copy emails refuses ON THE SCREEN when the count moved under the operator", async () => {
  await seedContact({ email: "a@example.test" });
  await seedContact({ email: "b@example.test" });

  // The link an operator's browser would send after ticking "all 2 that
  // match", submitted once a third contact exists.
  await seedContact({ email: "c@example.test" });
  const page = walkTree(
    await contactEmailsPage.default({
      searchParams: Promise.resolve({ [selectionForm.SELECT_ALL_MATCHING_PARAM]: "2" }),
    }),
  );
  assert.match(page.text, /You selected all 2 contacts with no send, and 3 match now/);
  assert.equal(
    page.textareas.length,
    0,
    "the refusal still rendered the textarea of addresses it refused to resolve",
  );
  assert.ok(
    !page.text.includes("a@example.test"),
    "the refusal still leaked the addresses it refused to resolve",
  );
});
