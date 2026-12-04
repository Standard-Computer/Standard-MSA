// SHA-5999 / GH #52 §4: "Enable reminders" for a selection, a filter, or all
// eligible — against a real database and through the real paths.
//
// EXECUTING, not absence checks. Every arm drives the real
// `/sends/reminders/enable` confirm page as a server component and the real
// `toggleRemindersAction` as a form post (redirect and all), then asserts the
// real outcome in the database: which `Send.reminderEnabledAt` values moved.
//
// Three claims are the point of the file, and each has a positive control in
// it so that no arm could pass against a product that does nothing:
//
//   1. THE THREE SCOPES. #52 asks for the selected rows, everything matching
//      the current filter, and all eligible. The third is expressed as a
//      FILTER (`ELIGIBLE_REMINDER_FILTERS`) so all three come through
//      `resolveSendSelection` — and the arms below assert that the eligible
//      scope reaches rows the operator's own filter excluded, which is the
//      only way to tell "all eligible" from "the current filter".
//   2. THE COUNT-MOVED REFUSAL, in both directions, with NOTHING WRITTEN.
//      #52 calls that refusal a feature and this card was told to keep it.
//   3. NO LEDGER ROW, EVER. The UI must not write `SendReminder`: those rows
//      are permanent and would spend a step, so disabling would stop being
//      undoable. Asserted after the writes, not just after the refusals.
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

const dbDir = mkdtempSync(join(tmpdir(), "sha5999-reminders-enable-"));
const OPERATOR_PASSWORD = "not-a-real-operator-password-0000";
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = "https://msa.example.com";
process.env.OPERATOR_PASSWORD = OPERATOR_PASSWORD;
// A configured provider that cannot deliver: port 1 is refused immediately.
// Nothing in this card mails anything — which is itself one of the claims —
// so this exists only so `getEmailConfig()` is configured on the screens that
// read it.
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

// The same three aliases tests/sends/send-now-db.test.ts uses, for the same
// reasons: next/navigation resolved to its react-server build, so `redirect`
// is Next's real one; the cookie transport a test process has no request scope
// for; and a next/link stand-in that is never invoked. Every decision
// requireOperator() makes still runs for real.
const navigation = req(req.resolve("next/dist/client/components/navigation.react-server"));
aliasModule("next/navigation", navigation);
const unstableRethrow = navigation.unstable_rethrow as (error: unknown) => void;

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
let sends: typeof import("../../src/lib/sends/sends");
let enableFor: typeof import("../../src/lib/sends/reminders/enableFor");
let policyMod: typeof import("../../src/lib/sends/reminders/policy");
let selectionForm: typeof import("../../src/lib/sends/selectionForm");
let sendsActions: typeof import("../../src/app/sends/actions");
let confirmPage: typeof import("../../src/app/sends/reminders/enable/page");

let msaVersionId = 0;
let retiredVersionId = 0;

/** Walk a server component's returned tree. Function components are NOT invoked. */
function walkTree(node: unknown): {
  text: string;
  hrefs: string[];
  titles: string[];
  buttonTypes: string[];
  hidden: [string, string][];
} {
  const texts: string[] = [];
  const hrefs: string[] = [];
  const titles: string[] = [];
  const buttonTypes: string[] = [];
  const hidden: [string, string][] = [];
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
    if (el.type === "input" && props.type === "hidden") {
      hidden.push([String(props.name), String(props.value)]);
    }
    walk(props.children);
  };
  walk(node);
  return {
    text: tidy(texts.join(" ").replace(/\s+/g, " ")),
    hrefs,
    titles,
    buttonTypes,
    hidden,
  };
}

/**
 * The rendered text with the WALKER's artefacts squeezed out.
 *
 * JSX splits one sentence into several text nodes — `{n} send{n === 1 ? "" :
 * "s"}, {m} skipped` is five of them — and `walkTree` joins with a space, so
 * the tree reads "3 send s , 2 skipped". Those spaces are the join, not the
 * copy. Normalising them here keeps the arms below reading like the sentence
 * an operator sees, rather than like the walker's output.
 */
function tidy(text: string): string {
  return text.replace(/\s+([,.;:)])/g, "$1").replace(/\b(send|recipient)\s+s\b/g, "$1s");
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

/** Run the toggle action the way a form post does, and return where it went. */
async function postTo(fields: [string, string][]): Promise<URL> {
  const form = new FormData();
  for (const [name, value] of fields) form.append(name, value);
  try {
    await sendsActions.toggleRemindersAction(form);
  } catch (thrown) {
    return new URL(redirectTarget(thrown), "https://msa.example.com");
  }
  assert.fail("the action returned without redirecting");
}

/**
 * A REFUSAL's message, asserting the `?ok=` flag is 0 on the way past.
 *
 * Not a convenience: the lane's screens colour the banner off that flag —
 * green border for `ok=1`, red for `ok=0` — so a refusal that redirected with
 * `ok=1` would render "Nothing has been done" in a success box. The message
 * would still be right and the operator would read it as confirmation.
 * Asserting the text alone is what let that mutant survive.
 */
async function refusal(fields: [string, string][]): Promise<string> {
  const target = await postTo(fields);
  assert.equal(
    target.searchParams.get("ok"),
    "0",
    `a refusal must redirect with ok=0, not a green banner: ${target.search}`,
  );
  return target.searchParams.get("msg") ?? "";
}

/** A SUCCESS's message, asserting `ok=1`. Its twin, for the same reason. */
async function success(fields: [string, string][]): Promise<string> {
  const target = await postTo(fields);
  assert.equal(target.searchParams.get("ok"), "1", `expected ok=1: ${target.search}`);
  return target.searchParams.get("msg") ?? "";
}

/** The confirm screen, rendered for a selection. */
async function confirm(fields: [string, string][]) {
  const searchParams: Record<string, string | string[]> = {};
  for (const [name, value] of fields) {
    const held = searchParams[name];
    if (held === undefined) searchParams[name] = value;
    else if (Array.isArray(held)) held.push(value);
    else searchParams[name] = [held, value];
  }
  return walkTree(await confirmPage.default({ searchParams: Promise.resolve(searchParams) }));
}

function mode(which: "enable" | "disable"): [string, string] {
  return [selectionForm.REMINDER_MODE_PARAM, which];
}

/** `?id=1&id=2` as action/search fields. */
function ids(...values: number[]): [string, string][] {
  return values.map((id) => [selectionForm.SELECTED_ID_PARAM, String(id)]);
}

/** Is this send's reminder switch on? The only state these actions may move. */
async function isOn(sendId: number): Promise<boolean> {
  const row = await prisma.send.findUniqueOrThrow({
    where: { id: sendId },
    select: { reminderEnabledAt: true },
  });
  return row.reminderEnabledAt !== null;
}

/** Ledger rows across the whole install. This card must never create one. */
async function ledgerRows(): Promise<number> {
  return prisma.sendReminder.count();
}

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  sends = await import("../../src/lib/sends/sends");
  enableFor = await import("../../src/lib/sends/reminders/enableFor");
  policyMod = await import("../../src/lib/sends/reminders/policy");
  selectionForm = await import("../../src/lib/sends/selectionForm");
  sendsActions = await import("../../src/app/sends/actions");
  confirmPage = await import("../../src/app/sends/reminders/enable/page");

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
  await prisma.sendReminder.deleteMany();
  await prisma.reminderStep.deleteMany();
  await prisma.reminderPolicy.deleteMany();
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

/** Sent and unsigned — the eligible shape. */
async function sentSend(email: string, versionId = msaVersionId): Promise<number> {
  const { send } = await sends.createSend(versionId, { email }, "operator");
  await sends.appendSendEvent(send.id, { type: "sent" });
  return send.id;
}

/** Created but never mailed — not eligible, because the offsets have no origin. */
async function unsentSend(email: string): Promise<number> {
  const { send } = await sends.createSend(msaVersionId, { email }, "operator");
  return send.id;
}

async function signedSend(email: string): Promise<number> {
  const id = await sentSend(email);
  await sends.appendSendEvent(id, { type: "accepted" });
  await prisma.acceptanceRecord.create({
    data: { sendId: id, acceptedAt: new Date("2026-11-20T12:00:00Z"), acceptorName: "Dana" },
  });
  return id;
}

async function declinedSend(email: string): Promise<number> {
  const id = await sentSend(email);
  await sends.appendSendEvent(id, { type: "declined" });
  return id;
}

/** Sent on a retired document — `bulkSkipReason`'s own skip. */
async function supersededSend(email: string): Promise<number> {
  return sentSend(email, retiredVersionId);
}

// ── Scope 1: the ticked rows ───────────────────────────────────────────────

test("the selected rows: eligible ones are enabled, the rest are reported", async () => {
  const eligible = await sentSend("eligible@example.test");
  const second = await sentSend("second@example.test");
  const unsent = await unsentSend("unsent@example.test");
  const signed = await signedSend("signed@example.test");
  const declined = await declinedSend("declined@example.test");
  const superseded = await supersededSend("superseded@example.test");
  const selection = ids(eligible, second, unsent, signed, declined, superseded);

  // The confirm screen first: #52 asks for "the count and the skipped
  // reasons" BEFORE anything is applied, so the screen has to say both and
  // the database has to be untouched by rendering it.
  const screen = await confirm([mode("enable"), ...selection]);
  assert.match(screen.text, /6 sends selected: 2 will have reminders turned on/);
  assert.match(screen.text, /4 skipped \(/);
  assert.match(screen.text, /not sent yet: 1/);
  assert.match(screen.text, /already signed: 1/);
  assert.match(screen.text, /declined: 1/);
  assert.match(screen.text, /superseded: 1/);
  // Each skipped row named, with its address, so the operator can go and look.
  assert.match(screen.text, /unsent@example.test/);
  assert.match(screen.text, /declined@example.test/);
  assert.ok(screen.buttonTypes.includes("submit"), "there is something to confirm");
  assert.equal(await isOn(eligible), false, "rendering the confirm screen writes nothing");

  const message = await success([mode("enable"), ...selection]);
  assert.match(message, /Reminders on for 2 sends/);
  assert.match(message, /skipped 4/);
  assert.equal(await isOn(eligible), true);
  assert.equal(await isOn(second), true);
  // The four skipped rows are UNCHANGED — the positive controls above make
  // these four meaningful rather than "the action did nothing at all".
  for (const id of [unsent, signed, declined, superseded]) {
    assert.equal(await isOn(id), false, `send ${id} must not have been enabled`);
  }
  assert.equal(await ledgerRows(), 0, "the UI must never write a SendReminder row");
});

test("disabling skips nothing, and leaves every unsent step unspent", async () => {
  // #52: "Nulling is not 'stopped' — it is 'off for this send'." So a signed
  // or superseded send CAN be disabled: refusing would leave an operator
  // unable to undo their own enable, and there is no reminder to protect.
  const signed = await signedSend("signed@example.test");
  const superseded = await supersededSend("superseded@example.test");
  const plain = await sentSend("plain@example.test");
  const selection = ids(signed, superseded, plain);

  await prisma.send.updateMany({
    where: { id: { in: [signed, superseded, plain] } },
    data: { reminderEnabledAt: new Date("2026-12-01T00:00:00Z") },
  });

  const screen = await confirm([mode("disable"), ...selection]);
  assert.match(screen.text, /3 sends selected: 3 will have reminders turned off/);
  // The COUNT clause, not the word: the submit button's footnote always says
  // "…is skipped rather than enabled", so `includes("skipped")` would be an
  // assertion about boilerplate.
  assert.ok(!/\d+ skipped \(/.test(screen.text), "nothing is skipped when turning off");
  assert.match(screen.text, /not the same as stopping them/);

  const message = await success([mode("disable"), ...selection]);
  assert.match(message, /Reminders off for 3 sends/);
  for (const id of [signed, superseded, plain]) {
    assert.equal(await isOn(id), false);
  }
  // THE claim that makes it undoable: no step was spent, so re-enabling
  // resumes the schedule rather than finding every rung already resolved.
  assert.equal(await ledgerRows(), 0);
  assert.match(message, /resumes the schedule/);
});

test("a row already in the requested state is “already”, not “skipped”", async () => {
  const already = await sentSend("already@example.test");
  const fresh = await sentSend("fresh@example.test");
  const stamped = new Date("2026-11-01T00:00:00.000Z");
  await prisma.send.update({
    where: { id: already },
    data: { reminderEnabledAt: stamped },
  });

  const screen = await confirm([mode("enable"), ...ids(already, fresh)]);
  assert.match(screen.text, /2 sends selected: 1 will have reminders turned on, 1 already on/);
  assert.ok(!/\d+ skipped \(/.test(screen.text), "already-on is agreement, not refusal");

  const message = await success([mode("enable"), ...ids(already, fresh)]);
  assert.match(message, /Reminders on for 1 send · 1 already on/);
  assert.equal(await isOn(fresh), true);
  // And the already-on row's TIMESTAMP did not move. The sweep orders its
  // per-tick cap by `reminderEnabledAt` ascending so the longest-waiting sends
  // cannot be starved; re-stamping would push this one to the back of that
  // queue for no reason.
  const row = await prisma.send.findUniqueOrThrow({
    where: { id: already },
    select: { reminderEnabledAt: true },
  });
  assert.equal(row.reminderEnabledAt?.toISOString(), stamped.toISOString());
});

test("an already-on row reads “already on”, not “skipped”, whatever its state", async () => {
  // A correction measured in the running app. A send created while
  // `autoEnableNewSends` was on already has reminders on AND has no `sent`
  // event, so the eligibility rules answer `notSent` — and the confirm screen
  // used to tell the operator it was "skipped: not sent yet" about a row whose
  // reminders were on. Both halves were true; together they read as the
  // opposite of the truth.
  const unsentButOn = await unsentSend("auto-enabled@example.test");
  const signedButOn = await signedSend("signed-but-on@example.test");
  await prisma.send.updateMany({
    where: { id: { in: [unsentButOn, signedButOn] } },
    data: { reminderEnabledAt: new Date("2026-12-01T00:00:00Z") },
  });

  const screen = await confirm([mode("enable"), ...ids(unsentButOn, signedButOn)]);
  assert.match(screen.text, /2 sends selected: 0 will have reminders turned on, 2 already on/);
  assert.ok(!/\d+ skipped \(/.test(screen.text), screen.text.slice(0, 400));
  assert.ok(!screen.text.includes("not sent yet"));
  assert.ok(!screen.text.includes("already signed"));

  // The positive control: the SAME two rows, with reminders off, really are
  // skipped for those two reasons — so the arm above is about the ordering
  // and not about the rules having been deleted.
  await prisma.send.updateMany({
    where: { id: { in: [unsentButOn, signedButOn] } },
    data: { reminderEnabledAt: null },
  });
  const off = await confirm([mode("enable"), ...ids(unsentButOn, signedButOn)]);
  assert.match(off.text, /2 skipped \(/);
  assert.match(off.text, /not sent yet: 1/);
  assert.match(off.text, /already signed: 1/);
});

test("“already” is read in the direction being asked for, not just “is it on”", async () => {
  // The two directions mean opposite things by "already", and a row that is
  // OFF is already-off for a disable and a candidate for an enable. Driving
  // one mixed selection both ways is what makes that a tested fact rather
  // than a sign nobody checked.
  const on = await sentSend("on@example.test");
  const off = await sentSend("off@example.test");
  await prisma.send.update({
    where: { id: on },
    data: { reminderEnabledAt: new Date("2026-12-01T00:00:00Z") },
  });
  const selection = ids(on, off);

  const disabling = await confirm([mode("disable"), ...selection]);
  assert.match(disabling.text, /2 sends selected: 1 will have reminders turned off, 1 already off/);

  const enabling = await confirm([mode("enable"), ...selection]);
  assert.match(enabling.text, /2 sends selected: 1 will have reminders turned on, 1 already on/);

  // And the write agrees with the screen in each direction.
  assert.match(await success([mode("disable"), ...selection]), /off for 1 send · 1 already off/);
  assert.equal(await isOn(on), false);
  assert.match(await success([mode("enable"), ...selection]), /on for 2 sends/);
  assert.equal(await isOn(on), true);
  assert.equal(await isOn(off), true);
});

test("a selection of nothing but ineligible rows offers no button at all", async () => {
  const signed = await signedSend("signed@example.test");
  const screen = await confirm([mode("enable"), ...ids(signed)]);
  assert.match(screen.text, /nothing to confirm/);
  assert.ok(!screen.buttonTypes.includes("submit"), "there must be no submit button");
  // A missing button is not a gate, so the action is driven anyway and has to
  // refuse by itself — it is a POST endpoint on its page's path.
  await success([mode("enable"), ...ids(signed)]);
  assert.equal(await isOn(signed), false);
});

// ── Scope 2: everything matching the current filter ────────────────────────

test("the filter scope enables every matching send across every page", async () => {
  const sent = [
    await sentSend("a@example.test"),
    await sentSend("b@example.test"),
    await sentSend("c@example.test"),
  ];
  const unsent = await unsentSend("d@example.test");
  // `?all=3&sent=true` — the count the operator was shown, plus the filter.
  const selection: [string, string][] = [
    [selectionForm.SELECT_ALL_MATCHING_PARAM, "3"],
    ["sent", "true"],
  ];

  const screen = await confirm([mode("enable"), ...selection]);
  assert.match(screen.text, /3 sends selected: 3 will have reminders turned on/);
  assert.match(screen.text, /re-counted just now and unchanged/);
  // The form re-emits the selection as the ACTION's own fields, through the
  // list's own serialiser — so what the action parses is what this screen
  // resolved, not an echo of the incoming query string.
  assert.deepEqual(
    screen.hidden.filter(([name]) => name !== selectionForm.REMINDER_MODE_PARAM),
    [[selectionForm.SELECT_ALL_MATCHING_PARAM, "3"], ["sent", "true"]],
  );

  const message = await success([mode("enable"), ...selection]);
  assert.match(message, /Reminders on for 3 sends/);
  for (const id of sent) assert.equal(await isOn(id), true);
  assert.equal(await isOn(unsent), false, "the filter did not match it");
});

test("the count-moved refusal: in both directions, with nothing written", async () => {
  const first = await sentSend("a@example.test");
  const second = await sentSend("b@example.test");
  const selection: [string, string][] = [
    [selectionForm.SELECT_ALL_MATCHING_PARAM, "2"],
    ["sent", "true"],
  ];
  // Positive control, in this very test: the selection as given DOES work.
  // Without it, both refusals below would pass against an action that refused
  // everything.
  assert.match(await confirm([mode("enable"), ...selection]).then((s) => s.text), /2 will have/);

  // UP: a third matching send appears between the render and the submit.
  const third = await sentSend("c@example.test");
  const up = await refusal([mode("enable"), ...selection]);
  assert.match(up, /The list changed while this was open/);
  assert.match(up, /you selected all 2 sends matching this filter, and 3 match now/i);
  assert.match(up, /Nothing has been done/);
  for (const id of [first, second, third]) assert.equal(await isOn(id), false);

  // DOWN: now claim four. Same refusal, naming the real number — and the
  // screen refuses too, so an operator never reaches a button.
  const four: [string, string][] = [
    [selectionForm.SELECT_ALL_MATCHING_PARAM, "4"],
    ["sent", "true"],
  ];
  const screen = await confirm([mode("enable"), ...four]);
  assert.match(screen.text, /you selected all 4 sends matching this filter, and 3 match now/i);
  assert.ok(!screen.buttonTypes.includes("submit"));
  const down = await refusal([mode("enable"), ...four]);
  assert.match(down, /and 3 match now/);
  for (const id of [first, second, third]) assert.equal(await isOn(id), false);
  assert.equal(await ledgerRows(), 0);
});

// ── Scope 3: all eligible ──────────────────────────────────────────────────

test("all eligible reaches rows the operator's own filter excluded", async () => {
  // THE arm that tells scope 3 from scope 2. The operator is looking at a
  // narrowed list; "all eligible" deliberately ignores that and takes the
  // whole install, which is what #52 asks for — otherwise it is the filter
  // scope wearing a different label.
  const dental = await sentSend("reyes@dental.example.test");
  const other = await sentSend("someone@elsewhere.example.test");
  const signed = await signedSend("signed@example.test");

  const list = await import("../../src/lib/sends/list");
  const eligible = await list.countEligibleForReminders();
  assert.equal(eligible, 2, "sent and not signed, across the whole install");

  // The link the Actions menu renders: the eligible filter plus that count.
  const selection: [string, string][] = [
    [selectionForm.SELECT_ALL_MATCHING_PARAM, String(eligible)],
    ...enableFor.ELIGIBLE_REMINDER_FILTERS.map((key) => [key, "true"] as [string, string]),
  ];
  const message = await success([mode("enable"), ...selection]);
  assert.match(message, /Reminders on for 2 sends/);
  assert.equal(await isOn(dental), true);
  assert.equal(await isOn(other), true, "a send outside any filter the operator typed");
  assert.equal(await isOn(signed), false);
});

test("all eligible still SHOWS the declined and superseded rows it skips", async () => {
  // The two eligibility rules that are not chips. They are inside the
  // `sent` + `notSigned` set, so the confirm screen is where they are
  // accounted for — which is #52's "show the count and the skipped reasons"
  // rather than a silent drop.
  const plain = await sentSend("plain@example.test");
  const declined = await declinedSend("declined@example.test");
  const superseded = await supersededSend("superseded@example.test");

  const list = await import("../../src/lib/sends/list");
  const eligible = await list.countEligibleForReminders();
  assert.equal(eligible, 3, "all three are sent and unsigned");
  const selection: [string, string][] = [
    [selectionForm.SELECT_ALL_MATCHING_PARAM, String(eligible)],
    ...enableFor.ELIGIBLE_REMINDER_FILTERS.map((key) => [key, "true"] as [string, string]),
  ];

  const screen = await confirm([mode("enable"), ...selection]);
  assert.match(screen.text, /3 sends selected: 1 will have reminders turned on, 2 skipped/);
  assert.match(screen.text, /declined: 1/);
  assert.match(screen.text, /superseded: 1/);

  await success([mode("enable"), ...selection]);
  assert.equal(await isOn(plain), true);
  assert.equal(await isOn(declined), false);
  assert.equal(await isOn(superseded), false);
});

// ── The re-read at apply time ──────────────────────────────────────────────

test("a send signed between the confirm screen and the button is skipped", async () => {
  const first = await sentSend("first@example.test");
  const later = await sentSend("later@example.test");
  const selection = ids(first, later);

  const screen = await confirm([mode("enable"), ...selection]);
  assert.match(screen.text, /2 will have reminders turned on/);

  // The operator went for coffee; the customer signed.
  await prisma.acceptanceRecord.create({
    data: { sendId: later, acceptedAt: new Date("2026-12-02T09:00:00Z"), acceptorName: "Dana" },
  });

  const message = await success([mode("enable"), ...selection]);
  assert.match(message, /Reminders on for 1 send · skipped 1/);
  assert.equal(await isOn(first), true);
  assert.equal(await isOn(later), false, "re-read at apply time, not trusted from the screen");
});

test("a document retired between the screen and the button is skipped", async () => {
  // Superseded is evaluated at apply time for the same reason #52 insists the
  // sweep evaluates it at fire time: it is derived from `retiredAt` and it can
  // go both ways.
  const live = await prisma.legalDocument.create({
    data: { slug: "msa-2027", title: "MSA 2027", kind: "msa" },
  });
  const version = await prisma.legalDocumentVersion.create({
    data: {
      documentId: live.id,
      version: 1,
      bodyMarkdown: "## 1. Term",
      publishedAt: new Date("2026-11-01T00:00:00Z"),
    },
  });
  const send = await sentSend("live@example.test", version.id);
  assert.match(
    await confirm([mode("enable"), ...ids(send)]).then((s) => s.text),
    /1 will have reminders turned on/,
  );

  await prisma.legalDocument.update({
    where: { id: live.id },
    data: { retiredAt: new Date("2026-12-03T00:00:00Z") },
  });
  const message = await success([mode("enable"), ...ids(send)]);
  assert.match(message, /skipped 1/);
  assert.equal(await isOn(send), false);

  // ...and back. Re-publishing clears `retiredAt`, and the same selection now
  // goes through — the structural proof that nothing cached the verdict.
  await prisma.legalDocument.update({ where: { id: live.id }, data: { retiredAt: null } });
  assert.match(await success([mode("enable"), ...ids(send)]), /Reminders on for 1 send/);
  assert.equal(await isOn(send), true);
});

// ── Refusals that are about the request itself ─────────────────────────────

test("a link that does not say which direction is refused, not defaulted", async () => {
  const send = await sentSend("a@example.test");
  const screen = await confirm(ids(send));
  assert.match(screen.text, /does not say whether to turn reminders on or off/);
  assert.ok(!screen.buttonTypes.includes("submit"));
  // Neither does the action default it. "Enable" would be the obvious guess
  // and it is the one that mails people.
  assert.match(await refusal(ids(send)), /does not say whether to turn reminders on or off/);
  assert.equal(await isOn(send), false);
  // An unrecognised direction is refused too, rather than falling through.
  assert.match(
    await refusal([[selectionForm.REMINDER_MODE_PARAM, "ENABLE"], ...ids(send)]),
    /does not say whether/,
  );
  assert.equal(await isOn(send), false);
});

test("an empty selection is refused by the shared gate", async () => {
  await sentSend("a@example.test");
  const message = await refusal([mode("enable")]);
  assert.match(message, /Nothing was selected/);
});

test("more ids than a page can hold is refused, not truncated", async () => {
  const many = Array.from({ length: 51 }, (_, i) => i + 1);
  const message = await refusal([mode("enable"), ...ids(...many)]);
  assert.match(message, /51 sends were listed individually/);
  assert.match(message, /Select all sends that match this filter/);
});

test("without an operator session the action writes nothing", async () => {
  const send = await sentSend("a@example.test");
  const held = sessionCookie;
  sessionCookie = "";
  try {
    const target = await (async () => {
      const form = new FormData();
      form.append(selectionForm.REMINDER_MODE_PARAM, "enable");
      form.append(selectionForm.SELECTED_ID_PARAM, String(send.toString()));
      try {
        await sendsActions.toggleRemindersAction(form);
      } catch (thrown) {
        return redirectTarget(thrown);
      }
      assert.fail("the action returned without redirecting");
    })();
    assert.match(target, /^\/login/, "an unauthenticated post goes to the login screen");
  } finally {
    sessionCookie = held;
  }
  assert.equal(await isOn(send), false);
});

// ── The master switch is shown, not required ───────────────────────────────

test("the confirm screen says whether the master switch will actually send", async () => {
  const send = await sentSend("a@example.test");

  // Off: enabling is a scope decision and nothing goes out. The screen has to
  // say so, or an operator concludes the feature is broken.
  const off = await confirm([mode("enable"), ...ids(send)]);
  assert.match(off.text, /Reminders are off install-wide, so this sends nothing yet/);

  await policyMod.updateReminderPolicy({ enabled: true });
  const on_ = await confirm([mode("enable"), ...ids(send)]);
  assert.match(on_.text, /takes effect on the next scheduler run/);
  assert.match(on_.text, /emailed within minutes/);

  // ...and the write goes through either way. #52's "off keeps every setting"
  // means an operator can legitimately choose the scope before flipping the
  // switch, and blocking on it would force the one order that risks a
  // surprise email.
  await policyMod.updateReminderPolicy({ enabled: false });
  assert.match(await success([mode("enable"), ...ids(send)]), /Reminders on for 1 send/);
  assert.equal(await isOn(send), true);
});

// ── The plan function's own shape ──────────────────────────────────────────

test("the skip breakdown counts in the list's order, and names every code", async () => {
  const rows = [
    { send: { id: 1, email: "a", fullName: null, companyName: null, skip: null }, skip: null, already: false },
    {
      send: { id: 2, email: "b", fullName: null, companyName: null, skip: null },
      skip: { code: "declined" as const, label: "Skipped: declined", title: "t" },
      already: false,
    },
    {
      send: { id: 3, email: "c", fullName: null, companyName: null, skip: null },
      skip: { code: "declined" as const, label: "Skipped: declined", title: "t" },
      already: false,
    },
    {
      send: { id: 4, email: "d", fullName: null, companyName: null, skip: null },
      skip: { code: "notSent" as const, label: "Skipped: not sent yet", title: "t" },
      already: false,
    },
  ];
  assert.deepEqual(enableFor.summariseReminderSkips(rows), [
    { code: "declined", count: 2 },
    { code: "notSent", count: 1 },
  ]);
  // Both new codes have a noun phrase for the breakdown, or the operator
  // reads "undefined: 1".
  const { BULK_SKIP_CODE_NAME } = await import("../../src/lib/sends/selection");
  assert.equal(BULK_SKIP_CODE_NAME.notSent, "not sent yet");
  assert.equal(BULK_SKIP_CODE_NAME.declined, "declined");
});

test("a decline followed by an acceptance reports as signed, not declined", async () => {
  // The precedence `bulkSkipReason` owns, re-asserted through the reminder
  // rules: the selection's own skip is returned UNCHANGED and tested first, so
  // this function and the row chip cannot disagree about a row both describe.
  const id = await sentSend("changed-mind@example.test");
  await sends.appendSendEvent(id, { type: "declined" });
  await sends.appendSendEvent(id, { type: "accepted" });
  await prisma.acceptanceRecord.create({
    data: { sendId: id, acceptedAt: new Date("2026-11-21T12:00:00Z"), acceptorName: "Dana" },
  });
  const screen = await confirm([mode("enable"), ...ids(id)]);
  assert.match(screen.text, /already signed: 1/);
  assert.ok(!screen.text.includes("declined: 1"));
});

test("a bounced send is still eligible — that is a fire-time fact, and fixable", async () => {
  // Deliberately NOT a rule here: a bounce can be fixed by correcting an
  // address, and `blockingSkipReason` re-asks it when a step comes due.
  // Refusing it at enable time would make a one-off decision outlive the
  // problem.
  const id = await sentSend("bounced@example.test");
  await sends.appendSendEvent(id, { type: "bounced" });
  const message = await success([mode("enable"), ...ids(id)]);
  assert.match(message, /Reminders on for 1 send/);
  assert.equal(await isOn(id), true);
});
