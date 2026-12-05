// SHA-5945 / GH #51 §1: bulk "Send now", against a real database and through
// the real paths.
//
// EXECUTING, not absence checks. Every arm below drives the real thing — the
// real `/sends/send-now` confirm page as a server component, the real
// `sendNowAction` as a form post drives it (redirect and all), and the real
// `dispatchSend` through `sendEmail` — and then asserts the real outcome in
// the database: how many EmailOutbound rows exist, for which sends.
//
// DELIVERY DELIBERATELY FAILS: SMTP points at a port with nothing listening,
// so every attempt is refused. That is the harder case and not a weaker one.
// A refused attempt still INSERTS the outbound row and leaves it `queued` for
// the queue to retry, which is exactly the claim this card's idempotency
// guard relies on — so "a second immediate run sends nothing further" is
// tested against the state a real failure leaves, not against a state only a
// happy path would produce. `tests/sends/notices-db.test.ts` takes the same
// stance for the same reason.
//
// The one state that failure cannot produce is a DELIVERED outbound row, and
// SHA-5956's defect lives in it — so `deliveredUnprojectedSend` writes that
// row by hand, in the shape `attemptDelivery`'s atomic commit leaves when the
// projection that follows it never lands. It is a fixture rather than a drive
// because no provider can be asked to accept a message and then have the
// process die; what the arms drive is still the real page and the real
// action.
//
// Every refusal arm is asserted TWICE over: the message the operator is
// given, AND that no outbound row was written. A suite where every assertion
// is "it did not happen" passes just as well against a product that does
// nothing at all, so each refusal has a positive control in the same file —
// the arms that DO send.
//
// Needs `--conditions=react-server` (set in the `test` script).

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5945-send-now-"));
const OPERATOR_PASSWORD = "not-a-real-operator-password-0000";
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = "https://msa.example.com";
process.env.OPERATOR_PASSWORD = OPERATOR_PASSWORD;
// A configured provider that cannot deliver: port 1 is refused immediately,
// so no attempt ever dials out and none hangs. `getEmailConfig()` reads the
// environment on every call, so the unconfigured arm below removes
// EMAIL_PROVIDER for the length of one test and puts it back.
process.env.EMAIL_PROVIDER = "smtp";
process.env.EMAIL_FROM = "msa@mail.example.test";
process.env.SMTP_HOST = "127.0.0.1";
process.env.SMTP_PORT = "1";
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

// The same three aliases tests/sends/selection-db.test.ts uses, for the same
// reasons: next/navigation resolved to its react-server build, so `redirect`
// is Next's real one; the cookie transport a test process has no request
// scope for; and a next/link stand-in that is never invoked. Every decision
// requireOperator() makes still runs for real.
const navigation = req(req.resolve("next/dist/client/components/navigation.react-server"));
aliasModule("next/navigation", navigation);
const unstableRethrow = navigation.unstable_rethrow as (error: unknown) => void;

let sessionCookie = "";
aliasModule("next/headers", {
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === "msa_operator_session" && sessionCookie ? { name, value: sessionCookie } : undefined,
    }),
});

aliasModule("next/link", {
  __esModule: true,
  default: function Link(props: Record<string, unknown>) {
    return { type: "a", props };
  },
});

let prisma: typeof import("../../src/lib/db").prisma;
let sends: typeof import("../../src/lib/sends/sends");
let sendNow: typeof import("../../src/lib/sends/sendNow");
let selection: typeof import("../../src/lib/sends/selection");
let filters: typeof import("../../src/lib/sends/filters");
let selectionForm: typeof import("../../src/lib/sends/selectionForm");
let sendsActions: typeof import("../../src/app/sends/actions");
let sendNowPage: typeof import("../../src/app/sends/send-now/page");
let sendsPage: typeof import("../../src/app/sends/page");

let msaVersionId = 0;
let retiredVersionId = 0;

/**
 * Walk a server component's returned tree.
 *
 * Function components are NOT invoked — the same stance as
 * tests/sends/selection-db.test.ts: what matters is whether the page PUT a
 * thing in the tree, and `props` are read off the element itself. `type` is
 * collected as well as `title` here, because "there is no submit button" is
 * one of this card's gates and a button is identified by its type.
 */
function walkTree(node: unknown): {
  text: string;
  hrefs: string[];
  titles: string[];
  buttonTypes: string[];
  formActions: unknown[];
} {
  const texts: string[] = [];
  const hrefs: string[] = [];
  const titles: string[] = [];
  const buttonTypes: string[] = [];
  const formActions: unknown[] = [];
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
    const el = n as { type?: unknown; props?: Record<string, unknown> };
    const props = el.props ?? {};
    if (typeof props.href === "string") hrefs.push(props.href);
    if (typeof props.title === "string") titles.push(props.title);
    if (el.type === "button" && typeof props.type === "string") buttonTypes.push(props.type);
    if (el.type === "form" && props.action !== undefined) formActions.push(props.action);
    walk(props.children);
  };
  walk(node);
  return { text: texts.join(" ").replace(/\s+/g, " "), hrefs, titles, buttonTypes, formActions };
}

/** Hidden input name/value pairs a tree carries — the selection a form re-emits. */
function hiddenFields(node: unknown): [string, string][] {
  const fields: [string, string][] = [];
  const seen = new Set<unknown>();
  const walk = (n: unknown): void => {
    if (n === null || typeof n !== "object") return;
    if (Array.isArray(n)) {
      n.forEach(walk);
      return;
    }
    if (seen.has(n)) return;
    seen.add(n);
    const el = n as { type?: unknown; props?: Record<string, unknown> };
    const props = el.props ?? {};
    if (el.type === "input" && props.type === "hidden") {
      fields.push([String(props.name), String(props.value)]);
    }
    walk(props.children);
  };
  walk(node);
  return fields;
}

/** The destination of a thrown Next redirect, cross-checked against Next itself. */
function redirectTarget(thrown: unknown): string {
  const digest = (thrown as { digest?: unknown } | null)?.digest;
  assert.equal(typeof digest, "string", `not a redirect: ${String(thrown)}`);
  const parts = String(digest).split(";");
  assert.equal(parts[0], "NEXT_REDIRECT");
  assert.throws(() => unstableRethrow(thrown), "Next must recognise its own redirect");
  return parts[2] ?? "";
}

/** Run a server action the way a form post does, and return where it redirected. */
async function post(fields: [string, string][]): Promise<string> {
  const form = new FormData();
  for (const [name, value] of fields) form.append(name, value);
  try {
    await sendsActions.sendNowAction(form);
  } catch (thrown) {
    return redirectTarget(thrown);
  }
  assert.fail("the action returned without redirecting");
}

/** The ?msg= a redirect carried, decoded. */
function message(target: string): string {
  return new URL(target, "https://msa.example.com").searchParams.get("msg") ?? "";
}

/** The confirm screen, rendered for a selection. */
async function confirmScreen(fields: [string, string][]) {
  const searchParams: Record<string, string | string[]> = {};
  for (const [name, value] of fields) {
    const held = searchParams[name];
    if (held === undefined) searchParams[name] = value;
    else if (Array.isArray(held)) held.push(value);
    else searchParams[name] = [held, value];
  }
  return walkTree(await sendNowPage.default({ searchParams: Promise.resolve(searchParams) }));
}

/** `?id=1&id=2` as action/search fields. */
function ids(...values: number[]): [string, string][] {
  return values.map((id) => [selectionForm.SELECTED_ID_PARAM, String(id)]);
}

// ── Outbound ledger helpers: the only evidence that matters here ───────────

/** MSA send emails per send id — "did this recipient get mailed, and how often". */
async function outboundCount(sendId: number): Promise<number> {
  const rows = await prisma.emailOutbound.findMany({
    where: { kind: "send" },
    select: { refJson: true },
  });
  return rows.filter((row) => JSON.parse(row.refJson).sendId === sendId).length;
}

async function totalOutbound(): Promise<number> {
  return prisma.emailOutbound.count();
}

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  sends = await import("../../src/lib/sends/sends");
  sendNow = await import("../../src/lib/sends/sendNow");
  selection = await import("../../src/lib/sends/selection");
  filters = await import("../../src/lib/sends/filters");
  selectionForm = await import("../../src/lib/sends/selectionForm");
  sendsActions = await import("../../src/app/sends/actions");
  sendNowPage = await import("../../src/app/sends/send-now/page");
  sendsPage = await import("../../src/app/sends/page");

  await prisma.mspIdentity.create({ data: { name: "Northwind Managed IT" } });
  const msa = await prisma.legalDocument.create({
    data: { slug: "msa", title: "Master Services Agreement", kind: "msa" },
  });
  msaVersionId = (
    await prisma.legalDocumentVersion.create({
      data: {
        documentId: msa.id,
        version: 1,
        bodyMarkdown: "## 1. Term\n\nOne year.",
        publishedAt: new Date("2026-10-01T00:00:00Z"),
      },
    })
  ).id;
  // A superseded document, for the skip rule the SELECTION owns.
  const old = await prisma.legalDocument.create({
    data: {
      slug: "msa-2025",
      title: "Master Services Agreement (2025)",
      kind: "msa",
      retiredAt: new Date("2026-09-01T00:00:00Z"),
    },
  });
  retiredVersionId = (
    await prisma.legalDocumentVersion.create({
      data: {
        documentId: old.id,
        version: 1,
        bodyMarkdown: "## 1. Term\n\nOne year.",
        publishedAt: new Date("2025-10-01T00:00:00Z"),
      },
    })
  ).id;

  const { mintSession } = await import("../../src/lib/auth/session");
  sessionCookie = await mintSession(OPERATOR_PASSWORD);
});

beforeEach(async () => {
  await prisma.emailDeliveryEvent.deleteMany();
  await prisma.emailOutbound.deleteMany();
  await prisma.webhookDelivery.deleteMany();
  await prisma.acceptanceRecord.deleteMany();
  await prisma.sendEvent.deleteMany();
  await prisma.send.deleteMany();
  await prisma.recipient.deleteMany();
});

after(async () => {
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

// ── Fixtures, built through the real create path ───────────────────────────

/** A live, unsigned, never-mailed send — the eligible shape. */
async function liveSend(email: string, versionId = msaVersionId): Promise<number> {
  const { send } = await sends.createSend(versionId, { email }, "operator");
  return send.id;
}

/** A send that has already gone out (rule 2). */
async function sentSend(email: string): Promise<number> {
  const id = await liveSend(email);
  await sends.appendSendEvent(id, { type: "sent" });
  return id;
}

/** A send with a delivery attempt still pending (rule 3). */
async function queuedSend(email: string): Promise<number> {
  const id = await liveSend(email);
  await prisma.emailOutbound.create({
    data: {
      toAddress: email,
      subject: "Master Services Agreement from Northwind Managed IT",
      bodyText: "fixture",
      kind: "send",
      refJson: JSON.stringify({ sendId: id }),
      status: "queued",
    },
  });
  return id;
}

/**
 * A send whose only attempt FAILED and which was never sent — the row this
 * card exists to mail, and the one the Delivery column calls "Delivery
 * failed" rather than "Not sent".
 */
async function failedSend(email: string): Promise<number> {
  const id = await liveSend(email);
  await prisma.emailOutbound.create({
    data: {
      toAddress: email,
      subject: "Master Services Agreement from Northwind Managed IT",
      bodyText: "fixture",
      kind: "send",
      refJson: JSON.stringify({ sendId: id }),
      status: "failed",
      attempts: 5,
      lastError: "550 mailbox unavailable",
    },
  });
  return id;
}

/**
 * A send whose email WAS DELIVERED and whose projection never landed — the
 * SHA-5956 defect's state, built the way `attemptDelivery` leaves it.
 *
 * That function commits `status: "sent"` plus the outbound row's own
 * EmailDeliveryEvent in ONE atomic update, and only then calls
 * `projectSignalsForOutbound`, which never throws and swallows every error.
 * So this fixture writes both halves of the atomic commit and NOTHING onto
 * the send's trail: process death or a swallowed projection failure between
 * the two leaves exactly this row behind, indefinitely.
 */
async function deliveredUnprojectedSend(email: string, status = "sent"): Promise<number> {
  const id = await liveSend(email);
  const outbound = await prisma.emailOutbound.create({
    data: {
      toAddress: email,
      subject: "Master Services Agreement from Northwind Managed IT",
      bodyText: "fixture",
      kind: "send",
      refJson: JSON.stringify({ sendId: id }),
      status,
      provider: "smtp",
      providerMessageId: `fixture-${id}`,
      attempts: 1,
    },
  });
  await prisma.emailDeliveryEvent.create({
    data: { outboundId: outbound.id, type: "sent", source: "app", occurredAt: new Date() },
  });
  // The state is only the defect's state if the trail is genuinely empty of
  // it — otherwise rule 2a would catch the row and the arm would pass for the
  // wrong reason.
  assert.equal(
    await prisma.sendEvent.count({ where: { sendId: id, type: "sent" } }),
    0,
    "the fixture must leave NO `sent` event on the send's trail",
  );
  return id;
}

/** An accepted send (the selection's `signed` skip). */
async function signedSend(email: string): Promise<number> {
  const id = await liveSend(email);
  await prisma.acceptanceRecord.create({
    data: { sendId: id, acceptedAt: new Date("2026-11-20T00:00:00Z"), acceptorName: "Dana Fixture" },
  });
  return id;
}

// ── The confirm screen ─────────────────────────────────────────────────────

test("the confirm screen counts what will be sent and what is skipped, and why", async () => {
  const eligible = await liveSend("eligible@mail.example.test");
  const failed = await failedSend("failed@mail.example.test");
  const already = await sentSend("already@mail.example.test");
  const signed = await signedSend("signed@mail.example.test");
  const superseded = await liveSend("old@mail.example.test", retiredVersionId);

  const screen = await confirmScreen(ids(eligible, failed, already, signed, superseded));

  // #51's sentence, with its breakdown. Two will be sent (including the
  // FAILED one), three skipped for three different reasons. Asserted in
  // pieces because `walkTree` joins sibling text nodes with a space, so the
  // interpolated plural reads "5 recipient s" in the walked text and not in
  // the browser.
  assert.match(screen.text, /Send to 5 recipient/);
  assert.match(screen.text, /2 will be sent/);
  assert.match(screen.text, /3 skipped \(/);
  assert.match(screen.text, /already sent: 1/);
  assert.match(screen.text, /already signed: 1/);
  assert.match(screen.text, /superseded: 1/);

  // The skipped rows, listed with their reasons and linked to their sends.
  assert.match(screen.text, /already@mail\.example\.test — Skipped: already sent/);
  assert.match(screen.text, /signed@mail\.example\.test — Skipped: already signed/);
  assert.match(screen.text, /old@mail\.example\.test — Skipped: superseded/);
  for (const id of [already, signed, superseded]) {
    assert.ok(screen.hrefs.includes(`/sends/${id}`), `send ${id} must be linked`);
  }

  // And the eligible ones are NOT in the skipped list.
  assert.doesNotMatch(screen.text, /eligible@mail\.example\.test —/);
  assert.doesNotMatch(screen.text, /failed@mail\.example\.test —/);

  // One submit button, which is the only thing that sends.
  assert.deepEqual(screen.buttonTypes, ["submit"]);
  assert.match(screen.text, /Send to 2 recipient s? now/);
  assert.equal(screen.formActions.length, 1);
});

test("the confirm screen renders NOTHING on its own — no event, no outbound row", async () => {
  const id = await liveSend("quiet@mail.example.test");
  const before = await prisma.sendEvent.count();
  await confirmScreen(ids(id));
  assert.equal(await prisma.sendEvent.count(), before, "the confirm screen appended an event");
  assert.equal(await totalOutbound(), 0, "the confirm screen sent something");
});

test("the confirm screen re-emits the selection it was given, and nothing else", async () => {
  const a = await liveSend("a@mail.example.test");
  const b = await liveSend("b@mail.example.test");
  const tree = await sendNowPage.default({
    searchParams: Promise.resolve({
      [selectionForm.SELECTED_ID_PARAM]: [String(a), String(b)],
      // A filter parameter the selection was made under, and a page that must
      // be dropped: a selection spans every page of its filter.
      notSent: "true",
      page: "3",
    }),
  });
  const fields = hiddenFields(tree);
  assert.deepEqual(
    fields,
    [
      [selectionForm.SELECTED_ID_PARAM, String(a)],
      [selectionForm.SELECTED_ID_PARAM, String(b)],
    ],
    "an ids selection carries exactly its ids",
  );
});

test("an all-that-match selection re-emits the FILTER and the count, never the ids", async () => {
  await liveSend("m1@mail.example.test");
  await liveSend("m2@mail.example.test");
  const tree = await sendNowPage.default({
    searchParams: Promise.resolve({
      [selectionForm.SELECT_ALL_MATCHING_PARAM]: "2",
      notSent: "true",
      page: "2",
    }),
  });
  const fields = hiddenFields(tree);
  assert.deepEqual(fields, [
    [selectionForm.SELECT_ALL_MATCHING_PARAM, "2"],
    ["notSent", "true"],
  ]);
});

test("with email UNCONFIGURED the screen shows the reason and has NO submit button", async () => {
  const id = await liveSend("nowhere@mail.example.test");
  const provider = process.env.EMAIL_PROVIDER;
  delete process.env.EMAIL_PROVIDER;
  try {
    const screen = await confirmScreen(ids(id));
    assert.match(screen.text, /Email is not configured, so nothing can be sent/);
    assert.match(screen.text, /No email provider configured/);
    assert.deepEqual(screen.buttonTypes, [], "a disabled instance must offer nothing to press");
    assert.equal(screen.formActions.length, 0);
  } finally {
    process.env.EMAIL_PROVIDER = provider;
  }
  assert.equal(await totalOutbound(), 0);
});

test("a selection where nothing is eligible offers no button either", async () => {
  const already = await sentSend("done@mail.example.test");
  const screen = await confirmScreen(ids(already));
  assert.match(screen.text, /0 will be sent/);
  assert.match(screen.text, /1 skipped \(already sent: 1\)/);
  assert.match(screen.text, /None of the selected sends can be mailed/);
  assert.deepEqual(screen.buttonTypes, []);
});

test("the confirm screen refuses an empty, an oversized and a moved selection", async () => {
  const empty = await confirmScreen([]);
  assert.match(empty.text, /Nothing was selected/);
  assert.deepEqual(empty.buttonTypes, []);

  const tooMany = await confirmScreen(
    Array.from({ length: 51 }, (_, i) => [selectionForm.SELECTED_ID_PARAM, String(i + 1)]),
  );
  assert.match(tooMany.text, /51 sends were listed individually/);
  assert.deepEqual(tooMany.buttonTypes, []);

  await liveSend("moved@mail.example.test");
  const moved = await confirmScreen([[selectionForm.SELECT_ALL_MATCHING_PARAM, "9"]]);
  assert.match(moved.text, /You selected all 9 sends matching this filter, and 1 match now/);
  assert.match(moved.text, /Nothing has been done/);
  assert.deepEqual(moved.buttonTypes, []);
});

test("/sends offers Send now on the same form as Copy emails, with no JavaScript", async () => {
  await liveSend("listed@mail.example.test");
  const tree = await sendsPage.default({ searchParams: Promise.resolve({}) });
  const walked = walkTreeWithFormActions(tree);
  // One GET form with TWO destinations: the default is the harmless read, and
  // Send now overrides it with `formAction`.
  assert.ok(
    walked.formActions.includes(selectionForm.COPY_EMAILS_PATH),
    "the selection form still submits to Copy emails by default",
  );
  assert.ok(
    walked.buttonFormActions.includes(selectionForm.SEND_NOW_PATH),
    "a submit button must carry formAction=/sends/send-now",
  );
  // A THIRD destination on the same form (SHA-5959 / GH #51 §2): the route
  // into the preview and its test-send form. Asserted here beside Send now
  // because the thing worth pinning is that all three read ONE selection
  // through one parser — a destination reached by its own form would be a
  // second wire contract to keep in step.
  assert.ok(
    walked.buttonFormActions.includes(selectionForm.PREVIEW_ONE_PATH),
    "a submit button must carry formAction=/sends/preview",
  );
  // And it is no longer the disabled placeholder it shipped as in #50.
  assert.ok(
    !walked.disabledLabels.some((label) => label.includes("Send now")),
    "Send now must not still be rendered disabled",
  );
  // A FOURTH destination on the same form (SHA-5999 / GH #52 §4), and the
  // reminders placeholder this test used to pin is gone with it — the action
  // is real now. Pinned here beside the other three for the same reason: all
  // four read ONE selection through one parser, and a destination reached by
  // its own form would be a second wire contract to keep in step.
  assert.ok(
    walked.buttonFormActions.includes(selectionForm.REMINDERS_ENABLE_PATH),
    "a submit button must carry formAction=/sends/reminders/enable",
  );
  assert.ok(
    !walked.disabledLabels.some((label) => label.includes("GH #52")),
    "Enable reminders must not still be rendered disabled",
  );
  // SHA-6073: the GH #54 placeholder became the real Snail Mail action. On
  // this fixture Stannp is unconfigured, so it renders DISABLED with the
  // reason in the markup — visible, disabled, says why.
  assert.ok(
    !walked.disabledLabels.some((label) => label.includes("GH #54")),
    "the Snail Mail placeholder must be gone",
  );
  assert.ok(
    walked.disabledLabels.some((label) => label.includes("Snail Mail")),
    "unconfigured Snail Mail is rendered disabled, not left out",
  );
});

/** The list page's form wiring: actions, per-button formActions, disabled buttons. */
function walkTreeWithFormActions(node: unknown): {
  formActions: unknown[];
  buttonFormActions: unknown[];
  disabledLabels: string[];
} {
  const formActions: unknown[] = [];
  const buttonFormActions: unknown[] = [];
  const disabledLabels: string[] = [];
  const seen = new Set<unknown>();
  const textOf = (n: unknown): string => {
    if (n === null || n === undefined || typeof n === "boolean") return "";
    if (typeof n === "string" || typeof n === "number") return String(n);
    if (Array.isArray(n)) return n.map(textOf).join(" ");
    if (typeof n !== "object") return "";
    return textOf((n as { props?: Record<string, unknown> }).props?.children);
  };
  const walk = (n: unknown): void => {
    if (n === null || typeof n !== "object") return;
    if (Array.isArray(n)) {
      n.forEach(walk);
      return;
    }
    if (seen.has(n)) return;
    seen.add(n);
    const el = n as { type?: unknown; props?: Record<string, unknown> };
    const props = el.props ?? {};
    if (el.type === "form" && props.action !== undefined) formActions.push(props.action);
    if (el.type === "button") {
      if (props.formAction !== undefined) buttonFormActions.push(props.formAction);
      if (props.disabled === true) disabledLabels.push(textOf(props.children));
    }
    walk(props.children);
  };
  walk(node);
  return { formActions, buttonFormActions, disabledLabels };
}

// ── The action: what actually gets mailed ──────────────────────────────────

test("one outbound row per eligible send, ZERO for every skipped one", async () => {
  const eligible = await liveSend("send-me@mail.example.test");
  const failed = await failedSend("retry-me@mail.example.test");
  const already = await sentSend("has-it@mail.example.test");
  const signed = await signedSend("signed-it@mail.example.test");
  const superseded = await liveSend("stale@mail.example.test", retiredVersionId);
  const queued = await queuedSend("in-flight@mail.example.test");

  const target = await post(ids(eligible, failed, already, signed, superseded, queued));
  assert.equal(new URL(target, "https://msa.example.com").pathname, "/sends");
  // Delivery is refused by the fixture, so both eligible rows report failed —
  // which is the point: the ROW still exists, and the queue owns the retry.
  assert.equal(message(target), "Sent 0 · skipped 4 · 2 failed.");

  assert.equal(await outboundCount(eligible), 1, "the live send was mailed exactly once");
  assert.equal(await outboundCount(failed), 2, "the failed-never-sent send got a NEW attempt");
  assert.equal(await outboundCount(already), 0, "an already-sent send must not be re-mailed");
  assert.equal(await outboundCount(signed), 0, "a signed send must not be mailed");
  assert.equal(await outboundCount(superseded), 0, "a superseded send must not be mailed");
  assert.equal(await outboundCount(queued), 1, "the in-flight send kept its one pending row");
});

test("a DELIVERED-but-unprojected send is not re-mailed, and is not healed either", async () => {
  // SHA-5956, the blocking finding on this PR's first round. The row below
  // was delivered to the customer; only the projection onto the send's trail
  // is missing. Before the rule-2b fix the action re-mailed it, because rule
  // 2a read the empty trail and rule 3 read only `queued`/`sending`.
  const delivered = await deliveredUnprojectedSend("got-it-already@mail.example.test");
  const eligible = await liveSend("needs-it@mail.example.test");

  // First, that this really is the "Not sent" chip's own workflow — GH #51's
  // Acceptance is "selecting the 'Not sent' filter, selecting all, and
  // choosing Send now", and the chip is purely trail-backed.
  const notSent = await prisma.send.findMany({
    where: filters.SEND_FILTER_BY_KEY.notSent.where({ deliveryFailedIds: new Set<number>() }),
    select: { id: true },
  });
  assert.ok(
    notSent.some((row) => row.id === delivered),
    "the defect's premise: the delivered row sits in the filter Send now is driven from",
  );

  const screen = await confirmScreen(ids(delivered, eligible));
  assert.match(screen.text, /1 will be sent/);
  assert.match(screen.text, /1 skipped \(already sent: 1\)/);
  assert.match(screen.text, /got-it-already@mail\.example\.test — Skipped: already sent/);

  const target = await post(ids(delivered, eligible));
  assert.equal(message(target), "Sent 0 · skipped 1 · 1 failed.");
  assert.equal(
    await outboundCount(delivered),
    1,
    "the delivered send was MAILED A SECOND TIME — rule 2b is not biting",
  );
  assert.equal(await outboundCount(eligible), 1, "the eligible send still went");

  // And the row is left exactly as it was found: closing this hole is a read,
  // so nothing here writes the missing `sent` event. Healing the trail is
  // projection.ts's job and is not a thing an action about to mail somebody
  // should be inventing.
  assert.equal(await prisma.sendEvent.count({ where: { sendId: delivered, type: "sent" } }), 0);
});

test("a COMPLAINED-but-unprojected send is not re-mailed either", async () => {
  // Same state, reached through a complaint webhook: `recordEvent` stamps
  // `complained` over `sent`, so a row whose projection was lost reads
  // `complained` with an empty trail. The message still arrived — the
  // recipient marked it spam — so re-mailing it is worse than the `sent`
  // case, not better.
  const complained = await deliveredUnprojectedSend("marked-spam@mail.example.test", "complained");
  const target = await post(ids(complained));
  assert.equal(
    message(target),
    "Sent 0 · skipped 1 — every selected send was skipped, so no email went out.",
  );
  assert.equal(await outboundCount(complained), 1, "a complaint is not an invitation to re-send");
});

test("the per-send re-read catches a delivery that lands MID-BATCH", async () => {
  // The guard has to see a delivered row that appears after the confirm
  // screen, not just one that was already there — a concurrent single-send,
  // or the queue's own retry succeeding, does exactly this. Same shape as the
  // `sending` claim arm below, but through rule 2b's fact.
  const a = await liveSend("batch-a@mail.example.test");
  const b = await liveSend("batch-b@mail.example.test");
  const resolved = await selection.resolveSendSelection(
    { mode: "ids", ids: [a, b] },
    selectionForm.SEND_NOW_LIMIT,
  );
  assert.ok(resolved.ok);
  const plan = await sendNow.planSendNow(resolved.sends);
  assert.deepEqual(plan.map((row) => row.skip), [null, null], "both were eligible at confirm time");

  const mailed: number[] = [];
  const outcome = await sendNow.runSendNow(plan, async (send) => {
    mailed.push(send.id);
    if (mailed.length === 1) {
      const other = send.id === a ? b : a;
      // Delivered, unprojected — and no `sent` event, so only rule 2b can
      // see it.
      await prisma.emailOutbound.create({
        data: {
          toAddress: other === a ? "batch-a@mail.example.test" : "batch-b@mail.example.test",
          subject: "concurrent delivery",
          bodyText: "fixture",
          kind: "send",
          refJson: JSON.stringify({ sendId: other }),
          status: "sent",
        },
      });
    }
    return { ok: true, send, outboundId: "fake-outbound-id" };
  });

  assert.equal(mailed.length, 1, "the send delivered mid-batch must not be dispatched");
  assert.deepEqual(outcome, { sent: 1, failed: 0, skipped: 1 });
});

test("a second immediate run sends nothing further — the idempotency guard", async () => {
  const a = await liveSend("first@mail.example.test");
  const b = await liveSend("second@mail.example.test");

  const first = await post(ids(a, b));
  assert.equal(message(first), "Sent 0 · 2 failed.");
  assert.equal(await outboundCount(a), 1);
  assert.equal(await outboundCount(b), 1);
  // The refused attempt left each row `queued` for the queue's retry — a
  // pending outbound, which is the claim.
  const statuses = await prisma.emailOutbound.findMany({ select: { status: true } });
  assert.deepEqual(
    statuses.map((row) => row.status).sort(),
    ["queued", "queued"],
    "a retryable failure must leave the row pending",
  );

  const second = await post(ids(a, b));
  assert.equal(
    message(second),
    "Sent 0 · skipped 2 — every selected send was skipped, so no email went out.",
  );
  assert.equal(await outboundCount(a), 1, "the second run re-mailed a send");
  assert.equal(await outboundCount(b), 1, "the second run re-mailed a send");
  assert.equal(await totalOutbound(), 2);
});

test("the guard is re-read PER SEND, not once at confirm time", async () => {
  // The mutant this kills: moving the re-check out of the loop. The plan is
  // built while both sends are eligible, and the claim on `b` lands after
  // that — exactly what a concurrent action or a second tab does.
  const a = await liveSend("loop-a@mail.example.test");
  const b = await liveSend("loop-b@mail.example.test");
  const resolved = await selection.resolveSendSelection(
    { mode: "ids", ids: [a, b] },
    selectionForm.SEND_NOW_LIMIT,
  );
  assert.ok(resolved.ok);
  const plan = await sendNow.planSendNow(resolved.sends);
  assert.deepEqual(
    plan.map((row) => row.skip),
    [null, null],
    "both sends were eligible when the operator confirmed",
  );

  const mailed: number[] = [];
  const outcome = await sendNow.runSendNow(plan, async (send) => {
    mailed.push(send.id);
    // The other send's claim appears mid-batch.
    if (mailed.length === 1) {
      const other = send.id === a ? b : a;
      await prisma.emailOutbound.create({
        data: {
          toAddress: other === a ? "loop-a@mail.example.test" : "loop-b@mail.example.test",
          subject: "concurrent",
          bodyText: "fixture",
          kind: "send",
          refJson: JSON.stringify({ sendId: other }),
          status: "sending",
        },
      });
    }
    return { ok: true, send, outboundId: "fake-outbound-id" };
  });

  assert.equal(mailed.length, 1, "the send claimed mid-batch must not be dispatched");
  assert.deepEqual(outcome, { sent: 1, failed: 0, skipped: 1 });
});

test("a recipient whose dispatch THROWS does not stop the rest", async () => {
  // `dispatchSend` returns delivery failure as DATA, but it also calls
  // `projectDeliverySignals` and `sendById`, either of which can throw. The
  // dispatch is a parameter of `runSendNow` precisely so that case is
  // reachable: no provider can be asked to throw on demand.
  const a = await liveSend("one@mail.example.test");
  const b = await liveSend("two@mail.example.test");
  const c = await liveSend("three@mail.example.test");
  const d = await liveSend("four@mail.example.test");
  const resolved = await selection.resolveSendSelection(
    { mode: "ids", ids: [a, b, c, d] },
    selectionForm.SEND_NOW_LIMIT,
  );
  assert.ok(resolved.ok);
  const plan = await sendNow.planSendNow(resolved.sends);

  const attempted: number[] = [];
  const outcome = await sendNow.runSendNow(plan, async (send) => {
    attempted.push(send.id);
    if (send.id === b) throw new Error("projection exploded");
    if (send.id === c) return { ok: false, error: "provider refused" };
    return { ok: true, send, outboundId: "fake-outbound-id" };
  });

  assert.deepEqual(
    [...attempted].sort((x, y) => x - y),
    [a, b, c, d].sort((x, y) => x - y),
    "every eligible recipient was attempted",
  );
  assert.deepEqual(outcome, { sent: 2, failed: 2, skipped: 0 });
});

test("with email UNCONFIGURED the action sends nothing and says why", async () => {
  const id = await liveSend("blocked@mail.example.test");
  const provider = process.env.EMAIL_PROVIDER;
  delete process.env.EMAIL_PROVIDER;
  try {
    const target = await post(ids(id));
    assert.match(message(target), /^Nothing was sent\. No email provider configured/);
  } finally {
    process.env.EMAIL_PROVIDER = provider;
  }
  assert.equal(await totalOutbound(), 0, "an unconfigured instance created a delivery row");
  assert.equal(await prisma.sendEvent.count({ where: { type: "sent" } }), 0);
});

test("the OVER-CAP refusal does nothing at all, and names both numbers", async () => {
  // One real send, and an all-that-match selection whose cap is lowered to
  // zero rows' worth by asking for more than the action takes. The cap is 200
  // and a page holds 50, so the only way to express an over-cap selection is
  // the matching form — which is also the only form that can exceed it.
  const id = await liveSend("capped@mail.example.test");
  const target = await post([
    [selectionForm.SELECT_ALL_MATCHING_PARAM, String(selectionForm.SEND_NOW_LIMIT + 1)],
  ]);
  assert.match(message(target), /You selected all 201 sends matching this filter, and 1 match now/);
  assert.equal(await outboundCount(id), 0, "a refused selection mailed somebody");
  assert.equal(await totalOutbound(), 0);
});

test("the COUNT-MISMATCH refusal does nothing at all", async () => {
  const a = await liveSend("one-of-two@mail.example.test");
  await liveSend("two-of-two@mail.example.test");
  const target = await post([[selectionForm.SELECT_ALL_MATCHING_PARAM, "3"]]);
  assert.match(message(target), /You selected all 3 sends matching this filter, and 2 match now/);
  assert.match(message(target), /Nothing has been done/);
  assert.equal(await outboundCount(a), 0);
  assert.equal(await totalOutbound(), 0, "a refused selection mailed somebody");
});

test("an EMPTY selection is refused rather than read as 'everything'", async () => {
  await liveSend("everyone@mail.example.test");
  const target = await post([]);
  assert.match(message(target), /Nothing was selected/);
  assert.equal(await totalOutbound(), 0);
});

test("without an operator session the action mails nobody", async () => {
  // A server action is a POST endpoint on its page's path, so the gate has to
  // be IN the action: a confirm screen that renders no button protects
  // nothing against a post that never loaded it.
  const id = await liveSend("unauth@mail.example.test");
  const held = sessionCookie;
  sessionCookie = "";
  try {
    const target = await post(ids(id));
    assert.match(target, /^\/login/, "an unauthenticated post must land on the login screen");
  } finally {
    sessionCookie = held;
  }
  assert.equal(await outboundCount(id), 0, "an unauthenticated post mailed a customer");
  assert.equal(await totalOutbound(), 0);
});

test("a send with an unusable address is skipped, and the rest still go", async () => {
  const bad = await liveSend("not-an-address");
  const good = await liveSend("fine@mail.example.test");
  const target = await post(ids(bad, good));
  assert.equal(message(target), "Sent 0 · skipped 1 · 1 failed.");
  assert.equal(await outboundCount(bad), 0, "there was nowhere to mail this");
  assert.equal(await outboundCount(good), 1);
});

test("a bulk send writes no `sent` event of its own — projection owns that", async () => {
  // GH #51: "no new `sent` writer". Delivery is refused here, so nothing
  // should reach the trail at all: a `sent` event appearing after a failed
  // attempt would mean this lane had written one directly.
  const id = await liveSend("trail@mail.example.test");
  await post(ids(id));
  const events = await prisma.sendEvent.findMany({ where: { sendId: id }, select: { type: true } });
  assert.deepEqual(
    events.map((event) => event.type),
    ["created"],
    "a refused bulk send must leave the trail at `created`",
  );
});
