// Reminders against a real database (SHA-5898 / GH #52 Part A).
//
// Three things pure tests cannot reach:
//
//   1. The projection accepting the reminder kind — and still scoring the
//      first email's kind exactly as it did, which is the regression that
//      matters most, because the first email's trail is acceptance evidence.
//   2. The policy accessors: a missing row resolving to "off", the day 3 /
//      day 7 seed appearing on first WRITE and not before, and a removed
//      step being archived rather than deleted.
//   3. The ledger's unique (sendId, stepId), which is the whole idempotency
//      story for Part B's sweep.
//
// Runs against a freshly migrated throwaway SQLite file, like the other *-db
// tests here; node's test runner gives each file its own process, so the env
// set here never leaks.
//
// The policy tests below run in DECLARATION ORDER against one singleton row,
// deliberately: "a missing row reads as off" is only a fact before anything
// has written one, so it has to come first and the later cases build on it.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5898-reminders-db-"));
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
// A configured provider whose host is never dialled: nothing in Part A mails
// anything, and every outbound row below is written directly.
process.env.EMAIL_PROVIDER = "smtp";
process.env.EMAIL_FROM = "msa@mail.example.test";
process.env.SMTP_HOST = "localhost";
process.env.APP_BASE_URL = "https://msa.example.test";
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

// Imported dynamically so the modules initialise after DATABASE_URL is set.
let prisma: typeof import("../../src/lib/db").prisma;
let sends: typeof import("../../src/lib/sends/sends");
let projection: typeof import("../../src/lib/sends/projection");
let policy: typeof import("../../src/lib/sends/reminders/policy");

let versionId = 0;
let seq = 0;

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  sends = await import("../../src/lib/sends/sends");
  projection = await import("../../src/lib/sends/projection");
  policy = await import("../../src/lib/sends/reminders/policy");

  const doc = await prisma.legalDocument.create({
    data: { slug: "msa", title: "Master Service Agreement", kind: "msa" },
  });
  const version = await prisma.legalDocumentVersion.create({
    data: {
      documentId: doc.id,
      version: 1,
      bodyMarkdown: "## 1. Parties\n\nBetween {{msp_name}} and {{client_name}}.",
      variablesJson: "{}",
      publishedAt: new Date("2026-11-01T00:00:00Z"),
    },
  });
  versionId = version.id;
});

after(async () => {
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

/** A fresh send to its own address, so the projection's toAddress join is unambiguous. */
async function newSend() {
  seq += 1;
  const created = await sends.createSend(
    versionId,
    { email: `dana${seq}@example.test`, fullName: "Dana Reyes" },
    "operator",
  );
  return created.send;
}

/** An outbound row of `kind` for `sendId`, carrying the given delivery signals. */
async function outbound(
  sendId: number,
  to: string,
  kind: string,
  events: readonly { type: string; source: string; at: Date }[],
) {
  return prisma.emailOutbound.create({
    data: {
      toAddress: to,
      subject: kind === "reminder" ? "Reminder: your updated agreement" : "Your agreement",
      bodyText: "body",
      kind,
      refJson: JSON.stringify({ sendId }),
      linksJson: "[]",
      status: "sent",
      events: { create: events.map((e) => ({ type: e.type, source: e.source, occurredAt: e.at })) },
    },
  });
}

const at = (iso: string) => new Date(iso);

// ── The projection accepts the reminder kind ───────────────────────────────

test("a reminder's delivery signals reach the send's trail, tagged as the reminder's", async () => {
  // The failure #52 calls out: a reminder under a kind the projection ignored
  // would produce no delivered/opened/clicked events at all, so "stop once
  // the recipient clicks" would never fire and the nag would keep going.
  const send = await newSend();
  await outbound(send.id, send.recipient.email, "reminder", [
    { type: "sent", source: "app", at: at("2026-12-04T10:00:00Z") },
    { type: "delivered", source: "webhook", at: at("2026-12-04T10:01:00Z") },
    { type: "clicked", source: "click", at: at("2026-12-04T10:05:00Z") },
  ]);

  assert.equal(await projection.projectDeliverySignals(send), 3, "all three must project");

  const trail = await prisma.sendEvent.findMany({
    where: { sendId: send.id },
    orderBy: { occurredAt: "asc" },
  });
  const projected = trail.filter((e) => e.type !== "created");
  assert.deepEqual(
    projected.map((e) => e.type),
    ["sent", "delivered", "clicked"],
  );
  for (const event of projected) {
    const meta = JSON.parse(event.metaJson) as Record<string, unknown>;
    assert.equal(meta.emailKind, "reminder", "a reminder-derived event must say so");
    assert.ok(typeof meta.deliveryEventId === "number");
  }
  // And a reminder click really is a `clicked` event — which is what the
  // engine's `on_click` stop reads.
  assert.ok(projected.some((e) => e.type === "clicked"));
});

test("the first email's kind still scores exactly as before — the regression", async () => {
  const send = await newSend();
  await outbound(send.id, send.recipient.email, "send", [
    { type: "sent", source: "app", at: at("2026-12-01T09:00:00Z") },
    { type: "delivered", source: "webhook", at: at("2026-12-01T09:02:00Z") },
    { type: "opened", source: "pixel", at: at("2026-12-01T09:30:00Z") },
    // Channel facts that were never send events and still are not.
    { type: "queued", source: "app", at: at("2026-12-01T08:59:00Z") },
    { type: "complained", source: "webhook", at: at("2026-12-01T10:00:00Z") },
  ]);

  assert.equal(await projection.projectDeliverySignals(send), 3);
  const trail = await prisma.sendEvent.findMany({ where: { sendId: send.id } });
  assert.deepEqual(
    trail.map((e) => e.type).sort(),
    ["created", "delivered", "opened", "sent"],
    "queued and complained must still be absent from the send vocabulary",
  );
  const refreshed = await prisma.send.findUniqueOrThrow({ where: { id: send.id } });
  assert.equal(refreshed.status, "opened");
  for (const event of trail.filter((e) => e.type !== "created")) {
    assert.equal(JSON.parse(event.metaJson).emailKind, "send");
  }
});

test("both kinds project onto ONE trail and stay distinguishable", async () => {
  const send = await newSend();
  await outbound(send.id, send.recipient.email, "send", [
    { type: "sent", source: "app", at: at("2026-12-01T09:00:00Z") },
    { type: "opened", source: "pixel", at: at("2026-12-01T09:05:00Z") },
  ]);
  await outbound(send.id, send.recipient.email, "reminder", [
    { type: "sent", source: "app", at: at("2026-12-04T09:00:00Z") },
    { type: "clicked", source: "click", at: at("2026-12-04T09:10:00Z") },
  ]);

  assert.equal(await projection.projectDeliverySignals(send), 4);
  const trail = await prisma.sendEvent.findMany({
    where: { sendId: send.id },
    orderBy: { occurredAt: "asc" },
  });
  assert.deepEqual(
    trail
      .filter((e) => e.type !== "created")
      .map((e) => [e.type, JSON.parse(e.metaJson).emailKind as string]),
    [
      ["sent", "send"],
      ["opened", "send"],
      ["sent", "reminder"],
      ["clicked", "reminder"],
    ],
  );
  // Idempotent across the two kinds, not just within one.
  assert.equal(await projection.projectDeliverySignals(send), 0);
});

test("a foreign kind is still ignored by the at-birth scorer", async () => {
  const send = await newSend();
  const notice = await outbound(send.id, send.recipient.email, "notice", [
    { type: "clicked", source: "click", at: at("2026-12-04T10:00:00Z") },
  ]);
  assert.equal(
    await projection.projectSignalsForOutbound({ refJson: notice.refJson, kind: notice.kind }),
    0,
    "an update notice is not about this send's signature link",
  );
  // And the reminder kind IS scored by the same door.
  const reminder = await outbound(send.id, send.recipient.email, "reminder", [
    { type: "sent", source: "app", at: at("2026-12-04T11:00:00Z") },
  ]);
  assert.equal(
    await projection.projectSignalsForOutbound({ refJson: reminder.refJson, kind: reminder.kind }),
    1,
  );
});

test("the list-screen pre-check finds a send whose ONLY email is a reminder", async () => {
  // The third kind filter. A send whose only outbound row is a reminder must
  // still get a projection pass, or the list shows it as never clicked while
  // the click sits unprojected in the delivery log.
  const send = await newSend();
  await outbound(send.id, send.recipient.email, "reminder", [
    { type: "viewed", source: "app", at: at("2026-12-04T12:00:00Z") },
    { type: "clicked", source: "click", at: at("2026-12-04T12:01:00Z") },
  ]);
  // `viewed` is not a projected delivery type (it is the recipient page's own
  // beacon), so exactly one event projects — but the pass must happen at all.
  assert.equal(await projection.projectDeliverySignalsForSends([send]), 1);
  const trail = await prisma.sendEvent.findMany({ where: { sendId: send.id } });
  assert.ok(trail.some((e) => e.type === "clicked"));
});

// ── reminder_sent on a real send ───────────────────────────────────────────

test("appending reminder_sent leaves Send.status and both stamps untouched", async () => {
  const send = await newSend();
  await sends.appendSendEvent(send.id, { type: "sent", occurredAt: at("2026-12-01T09:00:00Z") });
  await sends.appendSendEvent(send.id, {
    type: "accepted",
    occurredAt: at("2026-12-02T09:00:00Z"),
  });
  const before = await prisma.send.findUniqueOrThrow({ where: { id: send.id } });

  await sends.appendSendEvent(send.id, {
    type: "reminder_sent",
    occurredAt: at("2026-12-04T09:00:00Z"),
    meta: { step: 3, action: "email", outboundId: "00000000-0000-4000-8000-000000000000" },
  });

  const after = await prisma.send.findUniqueOrThrow({ where: { id: send.id } });
  assert.equal(after.status, before.status, "a reminder must not move the status column");
  assert.deepEqual(after.sentAt, before.sentAt);
  assert.deepEqual(after.acceptedAt, before.acceptedAt);
  // The event itself IS on the trail, with its meta.
  const event = await prisma.sendEvent.findFirstOrThrow({
    where: { sendId: send.id, type: "reminder_sent" },
  });
  assert.equal(JSON.parse(event.metaJson).step, 3);
});

// ── The policy singleton ───────────────────────────────────────────────────

test("a missing policy row reads as OFF, and reading it does not create one", async () => {
  // #52's acceptance: no surprise emails on an existing install after a
  // deploy. A read that created the row with its day 3 / day 7 seed would
  // mean a `migrate deploy` plus one page load had armed the schedule.
  assert.equal(await prisma.reminderPolicy.count(), 0);
  assert.deepEqual(await policy.reminderPolicy(), {
    enabled: false,
    stopMode: "on_click",
    autoEnableNewSends: false,
  });
  assert.equal(await prisma.reminderPolicy.count(), 0, "a read must not write");
  assert.equal(await prisma.reminderStep.count(), 0, "a read must not seed");
  assert.deepEqual(await policy.liveReminderSteps(), []);
});

test("the first WRITE creates the row and seeds Sean's day 3 / day 7 schedule", async () => {
  await policy.updateReminderPolicy({ enabled: true });
  const resolved = await policy.reminderPolicy();
  assert.equal(resolved.enabled, true);
  assert.equal(resolved.stopMode, "on_click", "the other settings keep their defaults");
  assert.deepEqual(
    (await policy.liveReminderSteps()).map((s) => [s.dayOffset, s.action]),
    [
      [3, "email"],
      [7, "email"],
    ],
  );
  assert.equal(await prisma.reminderPolicy.count(), 1);

  // A second write updates the one row and does not re-seed.
  await policy.updateReminderPolicy({ stopMode: "until_signed" });
  assert.equal(await prisma.reminderPolicy.count(), 1);
  assert.equal(await prisma.reminderStep.count(), 2);
  const after = await policy.reminderPolicy();
  assert.equal(after.stopMode, "until_signed");
  assert.equal(after.enabled, true, "changing the stop mode must not disturb the master switch");
});

test("switching the master switch OFF keeps every other setting", async () => {
  await policy.updateReminderPolicy({ enabled: false });
  const off = await policy.reminderPolicy();
  assert.equal(off.enabled, false);
  assert.equal(off.stopMode, "until_signed", "the stop mode survives a switch-off");
  assert.equal((await policy.liveReminderSteps()).length, 2, "the schedule survives it too");
  // And back on, unchanged — #52: "flipping On resumes with all settings kept".
  await policy.updateReminderPolicy({ enabled: true });
  const on = await policy.reminderPolicy();
  assert.equal(on.enabled, true);
  assert.equal(on.stopMode, "until_signed");
});

test("an out-of-vocabulary stored stopMode falls back to the GENTLER default", async () => {
  const row = await prisma.reminderPolicy.findFirstOrThrow({ orderBy: { id: "asc" } });
  await prisma.reminderPolicy.update({ where: { id: row.id }, data: { stopMode: "forever" } });
  assert.equal(
    (await policy.reminderPolicy()).stopMode,
    "on_click",
    "a hand-edited value must not land on nag-until-signed",
  );
  await prisma.reminderPolicy.update({ where: { id: row.id }, data: { stopMode: "until_signed" } });
});

// ── Steps: removing one archives it ────────────────────────────────────────

test("saving a schedule keeps unchanged rungs' ids and ARCHIVES the removed one", async () => {
  const before = await policy.liveReminderSteps();
  const day3 = before.find((s) => s.dayOffset === 3);
  const day7 = before.find((s) => s.dayOffset === 7);
  assert.ok(day3 && day7, "the seeded schedule should still be in place here");

  // Keep day 3, drop day 7, add day 10.
  const saved = await policy.saveReminderSteps([
    { dayOffset: 3, action: "email" },
    { dayOffset: 10, action: "email" },
  ]);
  assert.ok(saved.ok);
  assert.deepEqual(
    saved.steps.map((s) => s.dayOffset),
    [3, 10],
  );
  assert.equal(saved.steps[0].id, day3.id, "an unchanged rung must keep its id");

  // Day 7 is archived, not deleted: its row is still readable, which is what
  // keeps a SendReminder pointing at it meaningful.
  const archived = await prisma.reminderStep.findUniqueOrThrow({ where: { id: day7.id } });
  assert.ok(archived.archivedAt !== null, "a removed step must be archived, never deleted");
  assert.deepEqual(
    (await policy.liveReminderSteps()).map((s) => s.dayOffset),
    [3, 10],
    "an archived step is no longer scheduled",
  );
});

test("an illegal schedule is refused as data, and changes nothing", async () => {
  const before = await policy.liveReminderSteps();
  const result = await policy.saveReminderSteps([
    { dayOffset: 10, action: "email" },
    { dayOffset: 3, action: "email" },
  ]);
  assert.ok(!result.ok);
  assert.deepEqual(
    result.errors.map((e) => e.code),
    ["not_increasing"],
  );
  assert.deepEqual(await policy.liveReminderSteps(), before, "a refused save must not write");
});

test("the seed does not come back underneath an operator who archived everything", async () => {
  const emptied = await policy.saveReminderSteps([]);
  assert.ok(emptied.ok);
  assert.deepEqual(await policy.liveReminderSteps(), []);
  // The combined accessor must respect that rather than re-seeding: an empty
  // schedule is a legitimate "send nothing", and arguing with it would mail
  // two reminders the operator deliberately removed.
  const { steps } = await policy.reminderPolicyWithSteps();
  assert.deepEqual(steps, [], "an archived-empty schedule must stay empty");
  assert.deepEqual(await policy.seedDefaultStepsIfEmpty(), []);
});

// ── The ledger's idempotency ───────────────────────────────────────────────

test("a step is recordable at most ONCE per send — the unique that makes the sweep safe", async () => {
  const send = await newSend();
  const step = await prisma.reminderStep.create({ data: { dayOffset: 3, action: "email" } });
  const row = {
    sendId: send.id,
    stepId: step.id,
    dueAt: at("2026-12-04T09:00:00Z"),
    status: "sent",
  };
  await prisma.sendReminder.create({ data: row });

  // What two overlapping sweep ticks would attempt.
  await assert.rejects(
    () => prisma.sendReminder.create({ data: { ...row, status: "skipped", reason: "missed" } }),
    /Unique constraint/i,
    "a second row for the same (send, step) must be refused by the database",
  );
  assert.equal(await prisma.sendReminder.count({ where: { sendId: send.id } }), 1);

  // A different send may use the same step, and the same send a different step.
  const other = await newSend();
  await prisma.sendReminder.create({ data: { ...row, sendId: other.id } });
  const step7 = await prisma.reminderStep.create({ data: { dayOffset: 7, action: "email" } });
  await prisma.sendReminder.create({ data: { ...row, stepId: step7.id } });
  assert.equal(await prisma.sendReminder.count({ where: { sendId: send.id } }), 2);
});

test("per-send reminder columns default to NULL — reminders off, nothing recorded", async () => {
  const send = await newSend();
  const row = await prisma.send.findUniqueOrThrow({ where: { id: send.id } });
  assert.equal(row.reminderEnabledAt, null, "a new send must not be opted in by the column");
  assert.equal(row.reminderStopMode, null, "null means use the policy's mode");
});
