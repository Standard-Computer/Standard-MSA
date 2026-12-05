// SHA-5999 / GH #52 §4: the /sends list's reminder column, control and
// filter, rendered against a real database.
//
// tests/sends/reminders-indicator.test.ts proves the INDICATOR is right.
// This file proves it reaches the screen, over real rows, with the real
// loader — which is a separate claim and the one that was most at risk,
// because the indicator needs four things the list did not previously load:
// the policy, the live steps, each row's ledger rows, and the first `sent`
// EVENT (not `Send.sentAt`, which is null on API-created rows).
//
// That last one has its own arm — "an API-created send with a NULL sentAt
// column still gets a due date". Part B "learned this the hard way" per the
// card, so that test nulls the column while leaving the `sent` event on the
// trail, asserts the fixture really is in that state, and then asserts the
// indicator still names a due day. A loader that read the column would show
// "Reminders on" with no date for exactly the rows an API-driven install is
// made of.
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

const dbDir = mkdtempSync(join(tmpdir(), "sha5999-reminders-list-"));
const OPERATOR_PASSWORD = "not-a-real-operator-password-0000";
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = "https://msa.example.com";
process.env.OPERATOR_PASSWORD = OPERATOR_PASSWORD;
process.env.EMAIL_PROVIDER = "smtp";
process.env.EMAIL_FROM = "msa@mail.example.test";
process.env.SMTP_HOST = "127.0.0.1";
process.env.SMTP_PORT = "1";
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

const req = createRequire(join(process.cwd(), "package.json"));

function aliasModule(specifier: string, exports: unknown): void {
  const resolved = req.resolve(specifier);
  const alias = new Module(resolved, undefined);
  alias.filename = resolved;
  alias.loaded = true;
  alias.exports = exports;
  req.cache[resolved] = alias;
}

aliasModule("next/navigation", req(req.resolve("next/dist/client/components/navigation.react-server")));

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
let list: typeof import("../../src/lib/sends/list");
let policyMod: typeof import("../../src/lib/sends/reminders/policy");
let selectionForm: typeof import("../../src/lib/sends/selectionForm");
let sendsPage: typeof import("../../src/app/sends/page");

let versionId = 0;

/**
 * Walk a server component's returned tree. Function components are NOT
 * invoked — the same stance the other screen tests take, and the reason the
 * /sends row markup is written inline rather than extracted into a `<SendRow>`
 * (see the note above that page's component).
 */
function walkTree(node: unknown): {
  text: string;
  hrefs: string[];
  titles: string[];
  buttonFormActions: unknown[];
  buttonNames: [string, string][];
  disabledLabels: string[];
} {
  const texts: string[] = [];
  const hrefs: string[] = [];
  const titles: string[] = [];
  const buttonFormActions: unknown[] = [];
  const buttonNames: [string, string][] = [];
  const disabledLabels: string[] = [];
  const seen = new Set<unknown>();
  const textOf = (n: unknown): string => {
    if (typeof n === "string" || typeof n === "number") return String(n);
    if (Array.isArray(n)) return n.map(textOf).join(" ");
    if (n !== null && typeof n === "object") {
      return textOf((n as { props?: Record<string, unknown> }).props?.children);
    }
    return "";
  };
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
    if (el.type === "button") {
      if (props.formAction !== undefined) buttonFormActions.push(props.formAction);
      if (typeof props.name === "string") {
        buttonNames.push([props.name, String(props.value ?? "")]);
      }
      if (props.disabled === true) disabledLabels.push(textOf(props.children));
    }
    walk(props.children);
  };
  walk(node);
  return {
    text: tidy(texts.join(" ").replace(/\s+/g, " ")),
    hrefs,
    titles,
    buttonFormActions,
    buttonNames,
    disabledLabels,
  };
}

/**
 * The rendered text with the WALKER's artefacts squeezed out.
 *
 * JSX splits one sentence into several text nodes — `{n} send{n === 1 ? "" :
 * "s"} match…` is three of them — and the walker joins with a space, so the
 * tree reads "3 send s match". Those spaces are the join, not the copy.
 */
function tidy(text: string): string {
  return text.replace(/\s+([,.;:)])/g, "$1").replace(/\b(send|contact)\s+s\b/g, "$1s");
}

async function screen(searchParams: Record<string, string | string[]> = {}) {
  return walkTree(await sendsPage.default({ searchParams: Promise.resolve(searchParams) }));
}

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  sends = await import("../../src/lib/sends/sends");
  list = await import("../../src/lib/sends/list");
  policyMod = await import("../../src/lib/sends/reminders/policy");
  selectionForm = await import("../../src/lib/sends/selectionForm");
  sendsPage = await import("../../src/app/sends/page");

  await prisma.mspIdentity.create({ data: { name: "Northwind Managed IT" } });
  const doc = await prisma.legalDocument.create({
    data: { slug: "msa", title: "Master Services Agreement", kind: "msa" },
  });
  versionId = (
    await prisma.legalDocumentVersion.create({
      data: {
        documentId: doc.id,
        version: 1,
        bodyMarkdown: "## 1. Term\n\nOne year.",
        publishedAt: new Date("2026-10-01T00:00:00Z"),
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

/** Sean's schedule, written without going through the panel's seed. */
async function schedule(...days: number[]): Promise<number[]> {
  const ids: number[] = [];
  for (const dayOffset of days) {
    const row = await prisma.reminderStep.create({ data: { dayOffset, action: "email" } });
    ids.push(row.id);
  }
  return ids;
}

/** A send mailed at `sentAt`, with reminders on or off. */
async function sentSend(
  email: string,
  sentAt: Date,
  options: { remindersOn?: boolean } = {},
): Promise<number> {
  const { send } = await sends.createSend(versionId, { email }, "operator");
  await sends.appendSendEvent(send.id, { type: "sent", occurredAt: sentAt });
  if (options.remindersOn) {
    await prisma.send.update({
      where: { id: send.id },
      data: { reminderEnabledAt: new Date(sentAt.getTime() + 1000) },
    });
  }
  return send.id;
}

/** The one row of a single-send list, with the clock pinned. */
async function rowAt(now: Date) {
  const result = await list.loadSendList(
    { search: "", createdFrom: null, createdTo: null, page: 1, filters: [], documentSlug: null },
    now,
  );
  assert.equal(result.rows.length, 1, "this helper is for a one-send fixture");
  return result.rows[0].reminder;
}

// ── The indicator reaches the loader, over real rows ───────────────────────

test("the loader names the next due day, from the first `sent` EVENT", async () => {
  await schedule(3, 7);
  await policyMod.updateReminderPolicy({ enabled: true });
  await sentSend("dana@example.test", new Date("2026-12-03T08:00:00Z"), { remindersOn: true });
  const reminder = await rowAt(new Date("2026-12-04T10:00:00Z"));
  assert.equal(reminder.label, "Reminders on, next: day 3 (Dec 6)");
  assert.match(reminder.title, /2026-12-06 08:00:00 UTC/);
});

test("an API-created send with a NULL sentAt column still gets a due date", async () => {
  // The trap the card names: `Send.sentAt` is null on API-created and
  // pre-column rows, while the trail carries the `sent` event the offsets are
  // measured from. A loader that read the column would show every such row as
  // "Reminders on" with no date, which is the shape an API-driven install is
  // entirely made of.
  await schedule(3);
  await policyMod.updateReminderPolicy({ enabled: true });
  const id = await sentSend("api@example.test", new Date("2026-12-01T06:00:00Z"), {
    remindersOn: true,
  });
  await prisma.send.update({ where: { id }, data: { sentAt: null } });
  const row = await prisma.send.findUniqueOrThrow({
    where: { id },
    select: { sentAt: true },
  });
  assert.equal(row.sentAt, null, "the fixture really is in the trap's state");

  const reminder = await rowAt(new Date("2026-12-02T06:00:00Z"));
  assert.equal(reminder.label, "Reminders on, next: day 3 (Dec 4)");
  assert.match(reminder.title, /2026-12-04 06:00:00 UTC/);
});

test("a ledger row spends its rung, so the loader moves to the next one", async () => {
  const [day3] = await schedule(3, 7);
  await policyMod.updateReminderPolicy({ enabled: true });
  const id = await sentSend("dana@example.test", new Date("2026-12-03T08:00:00Z"), {
    remindersOn: true,
  });
  assert.equal(
    (await rowAt(new Date("2026-12-04T10:00:00Z"))).label,
    "Reminders on, next: day 3 (Dec 6)",
  );
  // The sweep sent day 3. The loader has to read `SendReminder` to know —
  // which is one extra query per page, and this is what proves it runs.
  await prisma.sendReminder.create({
    data: {
      sendId: id,
      stepId: day3,
      dueAt: new Date("2026-12-06T08:00:00Z"),
      status: "sent",
      createdAt: new Date("2026-12-06T08:05:00Z"),
    },
  });
  assert.equal(
    (await rowAt(new Date("2026-12-07T10:00:00Z"))).label,
    "Reminders on, next: day 7 (Dec 10)",
  );
});

test("a SKIPPED or PENDING ledger row spends its rung too, not only a `sent` one", async () => {
  // `nextUnspent` claims that a row of ANY status spends its rung, and the
  // test above only proves it for `sent` — so the claim about the LOADER's
  // query is what needs measuring here: `reminderLedgerForSends` selects
  // `stepId` with no `status` filter, and narrowing it to `sent` is the
  // obvious "optimisation" that would promise an operator a reminder for a
  // rung the sweep has already resolved.
  const [day3, day7] = await schedule(3, 7);
  await policyMod.updateReminderPolicy({ enabled: true });
  const id = await sentSend("dana@example.test", new Date("2026-12-03T08:00:00Z"), {
    remindersOn: true,
  });

  // `skipped` — the sweep decided day 3 would not go out, and recorded why.
  await prisma.sendReminder.create({
    data: {
      sendId: id,
      stepId: day3,
      dueAt: new Date("2026-12-06T08:00:00Z"),
      status: "skipped",
      reason: "missed",
      createdAt: new Date("2026-12-06T08:05:00Z"),
    },
  });
  assert.equal(
    (await rowAt(new Date("2026-12-07T10:00:00Z"))).label,
    "Reminders on, next: day 7 (Dec 10)",
    "a skipped rung is resolved, so the next one is day 7",
  );

  // `pending` — a claim a tick took and has not finalised. Also spent: it is
  // the row the unique index uses to stop a second email for that step.
  await prisma.sendReminder.create({
    data: {
      sendId: id,
      stepId: day7,
      dueAt: new Date("2026-12-10T08:00:00Z"),
      status: "pending",
      createdAt: new Date("2026-12-10T08:00:30Z"),
    },
  });
  assert.equal(
    (await rowAt(new Date("2026-12-11T10:00:00Z"))).label,
    "Reminders on",
    "every rung is now accounted for",
  );
  assert.match((await rowAt(new Date("2026-12-11T10:00:00Z"))).title, /already been resolved/);
});

test("the loader re-derives superseded on every call, never caching it", async () => {
  await schedule(3);
  await policyMod.updateReminderPolicy({ enabled: true });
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
  const { send } = await sends.createSend(version.id, { email: "x@example.test" }, "operator");
  await sends.appendSendEvent(send.id, {
    type: "sent",
    occurredAt: new Date("2026-12-01T00:00:00Z"),
  });
  await prisma.send.update({
    where: { id: send.id },
    data: { reminderEnabledAt: new Date("2026-12-01T00:00:01Z") },
  });
  const now = new Date("2026-12-02T00:00:00Z");

  assert.equal((await rowAt(now)).label, "Reminders on, next: day 3 (Dec 4)");
  await prisma.legalDocument.update({
    where: { id: live.id },
    data: { retiredAt: new Date("2026-12-02T00:00:00Z") },
  });
  assert.equal((await rowAt(now)).label, "Stopped: Agreement replaced");
  // ...and back, which is the half a cache would get wrong.
  await prisma.legalDocument.update({ where: { id: live.id }, data: { retiredAt: null } });
  assert.equal((await rowAt(now)).label, "Reminders on, next: day 3 (Dec 4)");
});

test("the loader does not seed a schedule by being called", async () => {
  // `reminderPolicyWithSteps()` seeds day 3 / day 7 on first use, and the
  // list loader deliberately uses the non-seeding pair: a screen that created
  // rows by being looked at would put a schedule on an install whose operator
  // has never opened the panel.
  await sentSend("dana@example.test", new Date("2026-12-03T08:00:00Z"));
  await rowAt(new Date("2026-12-04T10:00:00Z"));
  assert.equal(await prisma.reminderStep.count(), 0);
  assert.equal(await prisma.reminderPolicy.count(), 0);
});

// ── What the screen renders ────────────────────────────────────────────────

test("the column, the cell and its title are all on the rendered page", async () => {
  await schedule(3, 7);
  await policyMod.updateReminderPolicy({ enabled: true });
  await sentSend("nagged@example.test", new Date("2026-12-03T08:00:00Z"), { remindersOn: true });
  await sentSend("quiet@example.test", new Date("2026-12-03T08:00:00Z"));

  const view = await screen();
  assert.match(view.text, /Reminders on, next: day 3/, "the on row's cell");
  assert.match(view.text, /Reminders off/, "the off row's cell");
  // The title attribute carries the detail, which is this page's own grammar
  // for a date cell — and it is where the two "Reminders off" readings are
  // told apart.
  assert.ok(
    view.titles.some((t) => /day 3 is 3 × 24 hours/.test(t)),
    "the due cell's title explains the offset",
  );
  assert.ok(
    view.titles.some((t) => /Reminders are off for this send/.test(t)),
    "the off cell's title says WHICH switch is off",
  );
});

test("the toolbar control shows the master switch and offers to flip it", async () => {
  const off = await screen();
  assert.match(off.text, /Reminders off/);
  assert.match(off.text, /Turn on/);
  assert.match(off.text, /Off means nothing is sent for any send/);
  assert.ok(
    off.hrefs.includes(selectionForm.REMINDERS_PANEL_PATH),
    "the panel is linked from the toolbar",
  );

  await policyMod.updateReminderPolicy({ enabled: true });
  const on = await screen();
  assert.match(on.text, /Turn off/);
  assert.match(on.text, /Only sends with reminders turned on are nagged/);
});

test("the Actions menu carries both directions and the all-eligible link", async () => {
  await sentSend("a@example.test", new Date("2026-12-01T00:00:00Z"));
  await sentSend("b@example.test", new Date("2026-12-01T00:00:00Z"));
  const view = await screen();

  // Both directions, as submit buttons on the SAME selection form, so they
  // read the same checkboxes through the same parser.
  const toConfirm = view.buttonFormActions.filter(
    (action) => action === selectionForm.REMINDERS_ENABLE_PATH,
  );
  assert.equal(toConfirm.length, 2, "Enable and Disable both post to the confirm screen");
  const modes = view.buttonNames.filter(
    ([name]) => name === selectionForm.REMINDER_MODE_PARAM,
  );
  assert.deepEqual(modes.map(([, value]) => value).sort(), ["disable", "enable"]);

  // The third scope is a LINK, because the form carries the operator's filter
  // and "all eligible" is deliberately the whole install. Its query string IS
  // an all-that-match selection over the eligible filter.
  const eligibleLink = view.hrefs.find((href) =>
    href.startsWith(`${selectionForm.REMINDERS_ENABLE_PATH}?`),
  );
  assert.ok(eligibleLink, `no all-eligible link: ${view.hrefs.join(" ")}`);
  const params = new URLSearchParams(eligibleLink.split("?")[1]);
  assert.equal(params.get(selectionForm.REMINDER_MODE_PARAM), "enable");
  assert.equal(params.get(selectionForm.SELECT_ALL_MATCHING_PARAM), "2");
  assert.equal(params.get("sent"), "true");
  assert.equal(params.get("notSigned"), "true");
  // The count it carries is the one the confirm screen will re-count.
  assert.equal(await list.countEligibleForReminders(), 2);

  // The #52 placeholder is gone, and since SHA-6073 so is #54's: the Snail
  // Mail action is real, rendered disabled with its reason while Stannp is
  // unconfigured (this fixture has no key).
  assert.ok(!view.disabledLabels.some((label) => label.includes("GH #52")));
  assert.ok(!view.disabledLabels.some((label) => label.includes("GH #54")));
  assert.ok(view.disabledLabels.some((label) => label.includes("Snail Mail")));
});

test("all eligible ignores the filter the operator is looking at", async () => {
  // THE difference between scope 2 and scope 3. The link is rendered on a
  // filtered page and still carries the whole install's count.
  await sentSend("reyes@dental.example.test", new Date("2026-12-01T00:00:00Z"));
  await sentSend("someone@elsewhere.example.test", new Date("2026-12-01T00:00:00Z"));
  const view = await screen({ q: "dental" });
  assert.match(view.text, /1 send match these filters/);
  const eligibleLink = view.hrefs.find((href) =>
    href.startsWith(`${selectionForm.REMINDERS_ENABLE_PATH}?`),
  );
  assert.ok(eligibleLink);
  const params = new URLSearchParams(eligibleLink.split("?")[1]);
  assert.equal(params.get(selectionForm.SELECT_ALL_MATCHING_PARAM), "2", "both, not one");
  assert.equal(params.get("q"), null, "and it does not carry the operator's search");
});

// ── The filter ─────────────────────────────────────────────────────────────

test("the reminder chips render with counts and narrow the list", async () => {
  await sentSend("nagged@example.test", new Date("2026-12-01T00:00:00Z"), { remindersOn: true });
  await sentSend("quiet1@example.test", new Date("2026-12-01T00:00:00Z"));
  await sentSend("quiet2@example.test", new Date("2026-12-01T00:00:00Z"));

  const all = await screen();
  assert.match(all.text, /3 sends/);
  // Both chips are rendered, with the count each would give.
  assert.ok(all.hrefs.includes("/sends?remindersOn=true"), "the on chip links to its filter");
  assert.ok(all.hrefs.includes("/sends?remindersOff=true"), "the off chip links to its filter");

  const on = await screen({ remindersOn: "true" });
  assert.match(on.text, /1 send match these filters/);
  assert.match(on.text, /nagged@example.test/);
  assert.ok(!on.text.includes("quiet1@example.test"));

  const off = await screen({ remindersOff: "true" });
  assert.match(off.text, /2 sends match these filters/);
  assert.match(off.text, /quiet1@example.test/);
  assert.ok(!off.text.includes("nagged@example.test"));
});

test("a reminder chip combines with a status chip, narrowing both ways", async () => {
  await sentSend("nagged@example.test", new Date("2026-12-01T00:00:00Z"), { remindersOn: true });
  const { send } = await sends.createSend(versionId, { email: "unsent@example.test" }, "operator");
  await prisma.send.update({
    where: { id: send.id },
    data: { reminderEnabledAt: new Date("2026-12-01T00:00:00Z") },
  });

  // Reminders on AND not sent — the odd pair worth being able to find, since
  // a send with no `sent` event has no offset to count from.
  const both = await screen({ remindersOn: "true", notSent: "true" });
  assert.match(both.text, /1 send match these filters/);
  assert.match(both.text, /unsent@example.test/);
  // ...and its cell says why nothing is due, rather than promising a day.
  await policyMod.updateReminderPolicy({ enabled: true });
  const again = await screen({ remindersOn: "true", notSent: "true" });
  assert.ok(
    again.titles.some((t) => /has not been sent yet/.test(t)),
    "the cell explains that the offsets have no origin yet",
  );
});
