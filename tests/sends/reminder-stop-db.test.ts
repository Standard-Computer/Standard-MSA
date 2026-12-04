// "Stop these reminders" against a real database (SHA-5898 / GH #52 Part B).
//
// THE SCANNER CASE IS THE REASON THIS FILE EXISTS. The opt-out URL is in
// composed email by the time Part B ships, and mail scanners, link
// previewers and corporate security gateways fetch every URL in a message.
// A GET that wrote would turn reminders off for recipients who never clicked
// anything, and the operator would see an opt-out that never happened. So
// the first test renders the page the way a scanner would reach it and
// asserts that NOTHING changed — not the column, not the trail.
//
// The other property is SCOPE. A recipient's click may change one send and
// nothing else: not the install-wide `ReminderPolicy`, not another
// recipient's send. That is asserted in both directions, because "it only
// changed one row" is only meaningful next to a row it could have changed
// and did not.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5987-stop-"));
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = "https://msa.example.test";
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

// The same two aliases tests/sends/superseded-links-db.test.ts uses, for the
// same reasons: `notFound()` is Next's real react-server one, and next/link
// reaches for the client router context, which cannot initialise under
// --conditions=react-server. The stand-in is never invoked — `walkTree`
// reads `props.href` off the element.
aliasModule("next/navigation", req(req.resolve("next/dist/client/components/navigation.react-server")));
aliasModule("next/link", {
  __esModule: true,
  default: function Link(props: Record<string, unknown>) {
    return { type: "a", props };
  },
});

/** Walk a server component's returned tree, collecting text and form actions. */
function walkTree(node: unknown): { text: string; hrefs: string[]; actions: unknown[] } {
  const texts: string[] = [];
  const hrefs: string[] = [];
  const actions: unknown[] = [];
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
    if (el.type === "form" && props.action !== undefined) actions.push(props.action);
    walk(props.children);
  };
  walk(node);
  return { text: texts.join(" ").replace(/\s+/g, " "), hrefs, actions };
}

let prisma: typeof import("../../src/lib/db").prisma;
let sends: typeof import("../../src/lib/sends/sends");
let stop: typeof import("../../src/lib/sends/reminders/stop");
let policyMod: typeof import("../../src/lib/sends/reminders/policy");
let page: typeof import("../../src/app/msa/[token]/stop-reminders/page");
let tokens: typeof import("../../src/lib/sends/tokens");

let versionId = 0;
let seq = 0;
const ENABLED_AT = new Date("2026-11-01T09:00:00Z");

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  sends = await import("../../src/lib/sends/sends");
  stop = await import("../../src/lib/sends/reminders/stop");
  policyMod = await import("../../src/lib/sends/reminders/policy");
  page = await import("../../src/app/msa/[token]/stop-reminders/page");
  tokens = await import("../../src/lib/sends/tokens");

  const doc = await prisma.legalDocument.create({
    data: { slug: "msa", title: "Master Service Agreement", kind: "msa" },
  });
  const version = await prisma.legalDocumentVersion.create({
    data: {
      documentId: doc.id,
      version: 1,
      bodyMarkdown: "## 1. Parties\n\nBetween {{msp_name}} and {{client_name}}.",
      variablesJson: "{}",
      publishedAt: new Date("2026-10-01T00:00:00Z"),
    },
  });
  versionId = version.id;

  // A real policy, ON, with Sean's schedule: the thing a recipient's click
  // must not be able to touch.
  await policyMod.updateReminderPolicy({ enabled: true, stopMode: "on_click" });
});

after(async () => {
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

async function enabledSend() {
  seq += 1;
  const created = await sends.createSend(
    versionId,
    { email: `dana${seq}@example.test`, fullName: "Dana Reyes" },
    "operator",
  );
  await sends.appendSendEvent(created.send.id, { type: "sent" });
  await prisma.send.update({
    where: { id: created.send.id },
    data: { reminderEnabledAt: ENABLED_AT },
  });
  return (await prisma.send.findUniqueOrThrow({ where: { id: created.send.id } }));
}

async function eventTypes(sendId: number): Promise<string[]> {
  const rows = await prisma.sendEvent.findMany({
    where: { sendId },
    orderBy: { id: "asc" },
    select: { type: true },
  });
  return rows.map((row) => row.type);
}

// ── The GET writes NOTHING ─────────────────────────────────────────────────

test("THE SCANNER CASE: rendering the page writes nothing at all", async () => {
  const send = await enabledSend();

  // Exactly what a link previewer does: fetch the URL. No form, no POST.
  const tree = walkTree(
    await page.default({
      params: Promise.resolve({ token: send.token }),
      searchParams: Promise.resolve({}),
    }),
  );

  // It rendered a CONFIRMATION, with the write behind a form — which is the
  // structural reason the GET is safe, not just an observation about it.
  assert.match(tree.text, /Stop sending me reminders about this/);
  assert.equal(tree.actions.length, 1, "exactly one form, carrying the POST");
  assert.equal(typeof tree.actions[0], "function", "the Server Action is the write path");
  assert.ok(
    tree.hrefs.includes(`/msa/${send.token}`),
    "and a way back to the agreement itself",
  );

  const after = await prisma.send.findUniqueOrThrow({ where: { id: send.id } });
  assert.equal(
    after.reminderEnabledAt?.toISOString(),
    ENABLED_AT.toISOString(),
    "a GET that turned reminders off would do it for people who never clicked",
  );
  assert.deepEqual(await eventTypes(send.id), ["created", "sent"], "no event either");

  // Render it a hundred-and-one times if a gateway retries; still nothing.
  for (let i = 0; i < 3; i += 1) {
    await page.default({
      params: Promise.resolve({ token: send.token }),
      searchParams: Promise.resolve({ stopped: "1" }),
    });
  }
  const still = await prisma.send.findUniqueOrThrow({ where: { id: send.id } });
  assert.ok(still.reminderEnabledAt, "not even with ?stopped=1 in the URL");
});

test("the URL the email carries is the one this route serves", () => {
  // The route lives under Part A's `stopRemindersUrl()`, which is already in
  // composed email — so the path is not ours to move.
  assert.equal(tokens.STOP_REMINDERS_PATH_SEGMENT, "stop-reminders");
  assert.equal(
    tokens.stopRemindersUrl("https://msa.example.test", "tok"),
    "https://msa.example.test/msa/tok/stop-reminders",
  );
});

// ── The POST clears ONE send ───────────────────────────────────────────────

test("the write clears reminders for THAT SEND and records the opt-out", async () => {
  const send = await enabledSend();

  const result = await stop.stopRemindersForSend(send.token, {
    ip: "203.0.113.7",
    userAgent: "Mozilla/5.0 (test)",
  });

  assert.deepEqual(result, {
    ok: true,
    alreadyOff: false,
    documentTitle: "Master Service Agreement",
  });
  const after = await prisma.send.findUniqueOrThrow({ where: { id: send.id } });
  assert.equal(after.reminderEnabledAt, null);
  assert.equal(after.status, "sent", "an opt-out is NOT a decline and moves no status");

  const event = await prisma.sendEvent.findFirstOrThrow({
    where: { sendId: send.id, type: "reminder_stopped" },
  });
  assert.equal(event.ip, "203.0.113.7", "read from the request, not posted by the client");
  assert.equal(event.userAgent, "Mozilla/5.0 (test)");
  assert.deepEqual(JSON.parse(event.metaJson), { source: "recipient" });
});

test("SCOPE: the policy and every other send are untouched", async () => {
  const mine = await enabledSend();
  const somebodyElse = await enabledSend();
  const policyBefore = await policyMod.reminderPolicy();
  const stepsBefore = await policyMod.liveReminderSteps();

  await stop.stopRemindersForSend(mine.token);

  // The install-wide master switch is the OPERATOR's. Nothing a recipient
  // clicks may change it on behalf of everybody else.
  assert.deepEqual(await policyMod.reminderPolicy(), policyBefore);
  assert.equal(policyBefore.enabled, true, "the fixture must have had it ON");
  assert.deepEqual(await policyMod.liveReminderSteps(), stepsBefore);

  const other = await prisma.send.findUniqueOrThrow({ where: { id: somebodyElse.id } });
  assert.equal(
    other.reminderEnabledAt?.toISOString(),
    ENABLED_AT.toISOString(),
    "another recipient's reminders stay on",
  );
  assert.deepEqual(await eventTypes(somebodyElse.id), ["created", "sent"]);
});

test("it is IDEMPOTENT and records the opt-out once", async () => {
  const send = await enabledSend();

  const first = await stop.stopRemindersForSend(send.token);
  assert.equal(first.ok && first.alreadyOff, false);

  // A second reminder email's link, or a browser re-post. One decision.
  const second = await stop.stopRemindersForSend(send.token);
  assert.equal(second.ok && second.alreadyOff, true);

  assert.equal(
    await prisma.sendEvent.count({ where: { sendId: send.id, type: "reminder_stopped" } }),
    1,
    "a second event would read as a second decision in the table that is evidence",
  );
});

test("an unknown or malformed token is refused as DATA, with the same answer either way", async () => {
  for (const token of ["", "nope", "!!!!", "a".repeat(40)]) {
    const result = await stop.stopRemindersForSend(token);
    assert.deepEqual(
      result,
      { ok: false, error: "unknown_token" },
      `"${token}" must be refused`,
    );
  }
});

// ── The event type is wired through the vocabulary ──────────────────────────

test("reminder_stopped is in the closed vocabulary, with NO status effect and a webhook", async () => {
  const lifecycle = await import("../../src/lib/sends/lifecycle");
  const webhooks = await import("../../src/lib/api/webhooks");

  assert.ok(lifecycle.isSendEventType("reminder_stopped"));
  assert.equal(lifecycle.statusForEvent("reminder_stopped"), null);
  // It must not be a `declined`: they asked for fewer emails, not to refuse
  // the agreement — and status only ever moves forward, so a wrong terminal
  // status here would be unrecoverable.
  for (const status of lifecycle.SEND_STATUSES) {
    assert.equal(lifecycle.advanceStatus(status, "reminder_stopped"), status);
  }
  assert.equal(
    (lifecycle.FUNNEL_STAGES as readonly string[]).includes("reminder_stopped"),
    false,
  );
  assert.ok(webhooks.isWebhookEventType("send.reminder_stopped"));
});
