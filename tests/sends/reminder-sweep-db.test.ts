// The reminder sweep against a real database (SHA-5898 / GH #52 Part B).
//
// Part A's `decideReminders` matrices are pure and already exist, and this
// file deliberately does NOT re-test its rules. What is tested here is
// everything the pure engine cannot reach: the candidate query, the ledger's
// unique index doing the mutual exclusion, the email actually going out, the
// projection closing the loop from a reminder's own click back onto the
// decision, and the two "write nothing" guarantees that an operator's
// settings depend on.
//
// MAIL GOES TO AN IN-PROCESS SMTP SINK ON LOOPBACK — the same one
// tests/sends/test-send-db.test.ts uses, for the same reason: the success
// path then produces a genuine `EmailOutbound` row with `status: "sent"` and
// a real `sent` delivery event, which is what lets the projection tests
// below run the REAL projection over a REAL signal. Nothing can leave the
// box; the only listener is 127.0.0.1, and every address is a `.test` fake.
//
// TIME IS AN ARGUMENT. `sweepReminders(now)` takes its clock, so "the
// scheduler was down for ten days" is a Date and not a wait. The ledger's
// `createdAt` is stamped from that same `now`, which is why the 24-hour
// throttle can be tested at all.
//
// Tests run in DECLARATION ORDER and each uses its OWN send, so a failure
// names one case rather than cascading. The policy singleton is shared and
// is switched on once in `before`; the two tests that need it off turn it
// off and back on themselves.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { createServer, type Server, type Socket } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5987-sweep-"));
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = "https://msa.example.test";
process.env.EMAIL_PROVIDER = "smtp";
process.env.EMAIL_FROM = "msa@mail.example.test";
process.env.SMTP_HOST = "127.0.0.1";
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

/**
 * Enough RFC 5321 to accept one message, on a loopback port.
 *
 * `reject5xx` makes it answer `550` to RCPT TO, which is how the PERMANENT
 * delivery failure below is produced: the adapter reads the response code,
 * reports `permanent: true`, and the outbound row ends `failed` with no
 * retry. A closed port produces the RETRYABLE shape instead, and the two are
 * genuinely different outcomes for the ledger.
 */
let reject5xx = false;

function startSmtpSink(): Promise<{ port: number; received: () => number; close: () => Promise<void> }> {
  let count = 0;
  const server: Server = createServer((socket: Socket) => {
    let inData = false;
    let buffer = "";
    socket.write("220 sink.local ESMTP test\r\n");
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let idx: number;
      while ((idx = buffer.indexOf("\r\n")) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            count += 1;
            socket.write("250 OK queued\r\n");
          }
          continue;
        }
        const verb = line.split(" ")[0].toUpperCase();
        if (verb === "EHLO" || verb === "HELO") socket.write("250-sink.local\r\n250 8BITMIME\r\n");
        else if (verb === "RCPT" && reject5xx) socket.write("550 5.1.1 no such mailbox\r\n");
        else if (verb === "DATA") {
          inData = true;
          socket.write("354 go ahead\r\n");
        } else if (verb === "QUIT") {
          socket.write("221 bye\r\n");
          socket.end();
        } else socket.write("250 OK\r\n");
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        port: typeof address === "object" && address ? address.port : 0,
        received: () => count,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

let sink: { port: number; received: () => number; close: () => Promise<void> };

let prisma: typeof import("../../src/lib/db").prisma;
let sends: typeof import("../../src/lib/sends/sends");
let sweep: typeof import("../../src/lib/sends/reminders/sweep");
let policyMod: typeof import("../../src/lib/sends/reminders/policy");
let projection: typeof import("../../src/lib/sends/projection");

let docId = 0;
let versionId = 0;
let seq = 0;
/** The live schedule every test decides against: Sean's defaults. */
let day3 = 0;
let day7 = 0;

const T0 = new Date("2026-11-01T09:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
/** `T0` plus n days — the clock a sweep is run at. */
const at = (days: number, hours = 0): Date =>
  new Date(T0.getTime() + days * DAY + hours * 60 * 60 * 1000);

before(async () => {
  sink = await startSmtpSink();
  process.env.SMTP_PORT = String(sink.port);

  prisma = (await import("../../src/lib/db")).prisma;
  sends = await import("../../src/lib/sends/sends");
  sweep = await import("../../src/lib/sends/reminders/sweep");
  policyMod = await import("../../src/lib/sends/reminders/policy");
  projection = await import("../../src/lib/sends/projection");

  await prisma.mspIdentity.create({ data: { name: "Example MSP" } });
  const doc = await prisma.legalDocument.create({
    data: { slug: "msa", title: "Master Service Agreement", kind: "msa" },
  });
  docId = doc.id;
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

  // The first WRITE creates the policy row and seeds day 3 / day 7.
  await policyMod.updateReminderPolicy({ enabled: true });
  const steps = await policyMod.liveReminderSteps();
  assert.deepEqual(
    steps.map((s) => s.dayOffset),
    [3, 7],
    "the fixture must be Sean's default schedule",
  );
  day3 = steps[0].id;
  day7 = steps[1].id;
});

/**
 * Every test owns the whole candidate set.
 *
 * The sweep is install-wide by design, so its result counts are global — and
 * a send left enabled by an earlier test is still due in a later one, which
 * made `sent: 1` read as `sent: 4`. Turning reminders OFF for every existing
 * send is the honest reset: it uses the per-send switch the feature already
 * has, leaves the ledger rows an earlier test wrote exactly where they are,
 * and does not pretend the sweep is scoped when it is not.
 */
beforeEach(async () => {
  await prisma.send.updateMany({ data: { reminderEnabledAt: null } });
});

after(async () => {
  await prisma.$disconnect();
  await sink.close();
  rmSync(dbDir, { recursive: true, force: true });
});

/**
 * A send with reminders on and a `sent` EVENT at T0.
 *
 * The event is what the day offsets count from — not `Send.sentAt` — so it
 * is written through `appendSendEvent` with an explicit `occurredAt`, which
 * is also how a real send that went out ten days ago looks.
 */
async function enabledSend(over: { reminderStopMode?: string } = {}) {
  seq += 1;
  const created = await sends.createSend(
    versionId,
    { email: `dana${seq}@example.test`, fullName: "Dana Reyes" },
    "operator",
  );
  await sends.appendSendEvent(created.send.id, { type: "sent", occurredAt: T0 });
  await prisma.send.update({
    where: { id: created.send.id },
    data: { reminderEnabledAt: T0, reminderStopMode: over.reminderStopMode ?? null },
  });
  return created.send.id;
}

/** The ledger rows for one send, oldest first. */
async function ledger(sendId: number) {
  return prisma.sendReminder.findMany({ where: { sendId }, orderBy: { id: "asc" } });
}

/** Reminder-kind outbound rows for one send. */
async function reminderOutbounds(sendId: number) {
  const rows = await prisma.emailOutbound.findMany({ where: { kind: "reminder" } });
  return rows.filter((row) => projection.refSendId(row.refJson) === sendId);
}

async function eventTypes(sendId: number): Promise<string[]> {
  const rows = await prisma.sendEvent.findMany({
    where: { sendId },
    orderBy: { id: "asc" },
    select: { type: true },
  });
  return rows.map((row) => row.type);
}

// ── The two "writes NOTHING" guarantees ────────────────────────────────────
//
// #52's acceptance: "Master switch Off: the sweep sends nothing; flipping On
// resumes with all settings kept." Asserted as ZERO LEDGER ROWS and not just
// zero emails, because a ledger row is permanent — skips written while the
// switch was off would mean flipping it back On found every step already
// spent, and the operator's schedule would be silently dead.

test("POLICY OFF writes nothing at all — no ledger rows, not just no email", async () => {
  const sendId = await enabledSend();
  await policyMod.updateReminderPolicy({ enabled: false });

  const before = sink.received();
  const rowsBefore = await prisma.sendReminder.count();
  const result = await sweep.sweepReminders(at(10));

  assert.equal(result.haltedBecause, "policy_off");
  assert.equal(result.sent, 0);
  assert.equal(result.skipped, 0);
  assert.equal(
    await prisma.sendReminder.count(),
    rowsBefore,
    "not one ledger row anywhere — a skip row would SPEND the step",
  );
  assert.equal(sink.received(), before, "nothing may be mailed");

  // ...and flipping it back On resumes with the schedule intact.
  await policyMod.updateReminderPolicy({ enabled: true });
  const resumed = await sweep.sweepReminders(at(10));
  assert.equal(resumed.sent, 1, "the day 7 step must still be available to fire");
  assert.equal(
    (await policyMod.liveReminderSteps()).map((s) => s.dayOffset).join(","),
    "3,7",
    "every setting is kept",
  );
  // Leave the fixture clean for the tests below.
  assert.equal((await ledger(sendId)).length, 2);
});

test("SEND OFF writes nothing for that send", async () => {
  seq += 1;
  const created = await sends.createSend(
    versionId,
    { email: `off${seq}@example.test`, fullName: "No Reminders" },
    "operator",
  );
  await sends.appendSendEvent(created.send.id, { type: "sent", occurredAt: T0 });
  // reminderEnabledAt stays NULL — the state every pre-existing row is in.

  const before = sink.received();
  await sweep.sweepReminders(at(10));

  assert.equal((await ledger(created.send.id)).length, 0);
  assert.equal(sink.received(), before);
  assert.deepEqual(await eventTypes(created.send.id), ["created", "sent"]);
});

// ── The happy path ─────────────────────────────────────────────────────────

test("a due step mails ONE reminder, records it, and appends reminder_sent", async () => {
  const sendId = await enabledSend();
  const before = sink.received();

  const result = await sweep.sweepReminders(at(3, 1));

  assert.equal(result.sent, 1);
  assert.equal(sink.received(), before + 1, "exactly one message reached the sink");

  const rows = await ledger(sendId);
  assert.equal(rows.length, 1, "only the due step is resolved; day 7 is left alone");
  assert.equal(rows[0].stepId, day3);
  assert.equal(rows[0].status, "sent");
  assert.equal(rows[0].reason, null);
  assert.ok(rows[0].outboundId, "the outbound id is recorded");
  assert.equal(rows[0].dueAt.toISOString(), at(3).toISOString(), "dueAt is sentAt + 3 * 24h");

  // The trail carries it, with the step's day in the meta, and the status is
  // untouched: `reminder_sent` has no status effect.
  const event = await prisma.sendEvent.findFirst({
    where: { sendId, type: "reminder_sent" },
  });
  assert.ok(event);
  const meta = JSON.parse(event.metaJson) as Record<string, unknown>;
  assert.equal(meta.day, 3);
  assert.equal(meta.action, "email");
  assert.equal(meta.outboundId, rows[0].outboundId);
  const send = await prisma.send.findUniqueOrThrow({ where: { id: sendId } });
  assert.equal(send.status, "sent", "a reminder must not move the status");

  // The email is the reminder kind with ref.sendId, which is what makes the
  // projection attribute its delivery signals to this send.
  const outbounds = await reminderOutbounds(sendId);
  assert.equal(outbounds.length, 1);
  assert.equal(outbounds[0].status, "sent");
  assert.match(outbounds[0].subject, /^Reminder: your updated Master Service Agreement/);
  // The recipient's own link is click-wrapped; the opt-out link is NOT.
  const links = JSON.parse(outbounds[0].linksJson) as string[];
  assert.equal(links.length, 1, "only the agreement link is tracked");
  assert.ok(links[0].endsWith(`/msa/${send.token}`));
  assert.match(
    outbounds[0].bodyText ?? "",
    /Stop these reminders/,
    "the opt-out link is in the body",
  );
});

test("the step does not fire again on the next sweep", async () => {
  const sendId = await enabledSend();
  await sweep.sweepReminders(at(3, 1));
  const before = sink.received();

  // Six hours later: day 3 is spent, day 7 is not due.
  const again = await sweep.sweepReminders(at(3, 7));
  assert.equal(again.sent, 0);
  assert.equal(sink.received(), before);
  assert.equal((await ledger(sendId)).length, 1);
});

// ── Idempotency: the unique index, not a lock ──────────────────────────────

test("TWO OVERLAPPING SWEEPS, one due step: exactly one email and one ledger row", async () => {
  const sendId = await enabledSend();
  const before = sink.received();

  // Both ticks decide day 3 is due against the same state. This is the case
  // the claim-before-send ordering exists for: with send-then-record both
  // would mail the recipient and only the second INSERT would fail.
  const [a, b] = await Promise.all([
    sweep.sweepReminders(at(3, 1)),
    sweep.sweepReminders(at(3, 1)),
  ]);

  assert.equal(a.sent + b.sent, 1, "one of the two ticks sent; the other was refused");
  assert.equal(sink.received(), before + 1, "EXACTLY ONE email");
  const rows = await ledger(sendId);
  assert.equal(rows.length, 1, "one ledger row for the step");
  assert.equal(rows[0].status, "sent");
  assert.equal(
    (await prisma.sendEvent.count({ where: { sendId, type: "reminder_sent" } })),
    1,
    "one reminder_sent event",
  );
});

// ── Catch-up: the scheduler was down ──────────────────────────────────────

test("down for 10 days with day 3 AND day 7 due: ONE email (day 7), day 3 recorded missed", async () => {
  const sendId = await enabledSend();
  const before = sink.received();

  const result = await sweep.sweepReminders(at(10));

  assert.equal(result.sent, 1, "one email, not one per missed rung");
  assert.equal(sink.received(), before + 1);
  assert.equal(result.skipped, 1);
  assert.deepEqual(result.skippedByReason, { missed: 1 });

  const rows = await ledger(sendId);
  assert.equal(rows.length, 2, "both rungs are on the record");
  const byStep = new Map(rows.map((row) => [row.stepId, row]));
  assert.equal(byStep.get(day3)?.status, "skipped");
  assert.equal(byStep.get(day3)?.reason, "missed", "the earlier rung is not silently dropped");
  assert.equal(byStep.get(day7)?.status, "sent");

  // The email that went out is the LATEST due rung's.
  const event = await prisma.sendEvent.findFirstOrThrow({
    where: { sendId, type: "reminder_sent" },
  });
  assert.equal((JSON.parse(event.metaJson) as { day: number }).day, 7);
});

// ── The 24-hour throttle, across sweeps ────────────────────────────────────

test("a second rung due within 24h of the last reminder is NOT sent and NOT spent", async () => {
  // A schedule with consecutive days is what makes the throttle observable:
  // day 3 fires, and day 4 comes due only 24h later.
  const saved = await policyMod.saveReminderSteps([
    { dayOffset: 3, action: "email" },
    { dayOffset: 4, action: "email" },
  ]);
  assert.ok(saved.ok);
  const [stepA, stepB] = saved.steps;

  const sendId = await enabledSend();
  await sweep.sweepReminders(at(3));
  assert.equal((await ledger(sendId)).length, 1);

  // Twenty-three hours after the day 3 reminder went out, day 4 is due.
  const before = sink.received();
  const throttled = await sweep.sweepReminders(at(3, 23));
  assert.equal(throttled.sent, 0, "never more than one reminder per 24 hours");
  assert.equal(sink.received(), before);
  assert.equal(
    (await ledger(sendId)).length,
    1,
    "and the throttled rung is NOT spent — a permanent row would lose it",
  );

  // An hour later the gap is satisfied and it goes.
  const released = await sweep.sweepReminders(at(4, 1));
  assert.equal(released.sent, 1);
  const rows = await ledger(sendId);
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows.map((row) => [row.stepId, row.status]),
    [
      [stepA.id, "sent"],
      [stepB.id, "sent"],
    ],
  );

  // Restore Sean's defaults for the tests below.
  const restored = await policyMod.saveReminderSteps([
    { dayOffset: 3, action: "email" },
    { dayOffset: 7, action: "email" },
  ]);
  assert.ok(restored.ok);
  day3 = restored.steps[0].id;
  day7 = restored.steps[1].id;
});

// ── Superseded, and then re-published ──────────────────────────────────────
//
// #52, from Sean's #45 ruling: a reminder must never nag someone to sign a
// link that no longer works — AND, because `retiredAt` can be cleared by
// re-publishing, a later step must be able to fire again. That is why
// `superseded` is evaluated at FIRE TIME and never stored.

test("a superseded send is skipped with the reason recorded, and re-publishing lets a LATER step fire", async () => {
  const sendId = await enabledSend();
  await prisma.legalDocument.update({
    where: { id: docId },
    data: { retiredAt: new Date("2026-11-02T00:00:00Z") },
  });

  const before = sink.received();
  const skipped = await sweep.sweepReminders(at(3, 1));
  assert.equal(skipped.sent, 0);
  assert.equal(sink.received(), before, "a dead link is never mailed");
  assert.deepEqual(skipped.skippedByReason, { superseded: 1 });

  let rows = await ledger(sendId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].stepId, day3);
  assert.equal(rows[0].status, "skipped");
  assert.equal(rows[0].reason, "superseded");

  // The agreement comes back in force (this is what `publishWithExclusivity`
  // does to `retiredAt` when a retired document is published again).
  await prisma.legalDocument.update({ where: { id: docId }, data: { retiredAt: null } });

  const resumed = await sweep.sweepReminders(at(7, 1));
  assert.equal(resumed.sent, 1, "day 7 fires: the verdict was never sticky");
  rows = await ledger(sendId);
  assert.equal(rows.length, 2);
  assert.equal(rows.find((row) => row.stepId === day7)?.status, "sent");
  assert.equal(
    rows.find((row) => row.stepId === day3)?.reason,
    "superseded",
    "and the earlier skip stays on the record",
  );
});

// ── Stopping conditions ────────────────────────────────────────────────────

test("on_click: a viewed event stops further reminders, with the reason recorded", async () => {
  const sendId = await enabledSend();
  await sends.appendSendEvent(sendId, { type: "viewed", occurredAt: at(1) });

  const before = sink.received();
  const result = await sweep.sweepReminders(at(3, 1));

  assert.equal(result.sent, 0);
  assert.equal(sink.received(), before);
  const rows = await ledger(sendId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "skipped");
  assert.equal(rows[0].reason, "clicked");
});

test("until_signed: a click does NOT stop it, but acceptance does", async () => {
  const sendId = await enabledSend({ reminderStopMode: "until_signed" });
  await sends.appendSendEvent(sendId, { type: "clicked", occurredAt: at(1) });

  const kept = await sweep.sweepReminders(at(3, 1));
  assert.equal(kept.sent, 1, "until_signed keeps going after a click");

  await sends.appendSendEvent(sendId, { type: "accepted", occurredAt: at(4) });
  const before = sink.received();
  const stopped = await sweep.sweepReminders(at(7, 1));
  assert.equal(stopped.sent, 0);
  assert.equal(sink.received(), before);
  assert.equal(
    (await ledger(sendId)).find((row) => row.stepId === day7)?.reason,
    "accepted",
    "signing stops it in every mode",
  );
});

test("a declined send is skipped — stop nagging somebody who said no", async () => {
  const sendId = await enabledSend();
  await sends.appendSendEvent(sendId, { type: "declined", occurredAt: at(1) });

  const result = await sweep.sweepReminders(at(3, 1));
  assert.equal(result.sent, 0);
  assert.equal((await ledger(sendId))[0].reason, "declined");
});

// ── The projection closes the loop ─────────────────────────────────────────
//
// #52's acceptance: "Reminder emails produce delivered / opened / clicked
// events through the projection; a click on a reminder stops further
// reminders in on_click mode." This is the one test that proves the whole
// chain, end to end and through real rows: send a reminder, record a click
// on THAT reminder's outbound, let the projection carry it onto the trail,
// and watch the next rung refuse to fire.

test("a click on a REMINDER stops the next reminder in on_click mode", async () => {
  const sendId = await enabledSend();
  await sweep.sweepReminders(at(3, 1));
  const outbounds = await reminderOutbounds(sendId);
  assert.equal(outbounds.length, 1, "the day 3 reminder went out");

  // The provider (or our own click wrapper) reports a click on the reminder.
  await prisma.emailDeliveryEvent.create({
    data: { outboundId: outbounds[0].id, type: "clicked", source: "app", occurredAt: at(4) },
  });

  const before = sink.received();
  const result = await sweep.sweepReminders(at(7, 1));

  assert.equal(result.sent, 0, "the click on the reminder stopped the next one");
  assert.equal(sink.received(), before);
  assert.ok(
    (await eventTypes(sendId)).includes("clicked"),
    "the sweep projected the reminder's click onto the send's trail before deciding",
  );
  assert.equal(
    (await ledger(sendId)).find((row) => row.stepId === day7)?.reason,
    "clicked",
  );
});

// ── Failure isolation and the cap ──────────────────────────────────────────

// The two failure shapes are DIFFERENT outcomes, and conflating them is a
// duplicate-email bug. `sendEmail` answers ok:false for both a retryable
// failure (the row stays queued and `processEmailQueue` will retry it) and a
// permanent one (the row is `failed` and nothing more will happen). Only the
// second means nobody will ever receive this reminder.

test("a RETRYABLE failure keeps the step spent — the queue still owns that email", async () => {
  const first = await enabledSend();
  const second = await enabledSend();

  // A closed loopback port: connection refused, which the adapter reports as
  // retryable, so the outbound row goes back to `queued` for the retry sweep.
  // TWO sends, because the second one is the isolation claim — a sweep that
  // aborted on the first failure would leave it untouched (#52 § 2: "each
  // recipient isolated … so one bad row cannot abort the rest").
  const port = process.env.SMTP_PORT;
  process.env.SMTP_PORT = "1";
  const result = await sweep.sweepReminders(at(3, 1));
  process.env.SMTP_PORT = port;

  assert.equal(result.sent, 2, "both sends were reached in one pass");
  assert.deepEqual(result.skippedByReason, {});

  for (const sendId of [first, second]) {
    const rows = await ledger(sendId);
    assert.equal(rows.length, 1, `send ${sendId} was reached`);
    assert.equal(
      rows[0].status,
      "sent",
      "the step stays spent: releasing it would mail a SECOND reminder while the first sat in the queue",
    );
    assert.notEqual(rows[0].status, "pending", "the claim is always finalised");
    const outbound = await prisma.emailOutbound.findUniqueOrThrow({
      where: { id: rows[0].outboundId ?? "" },
    });
    assert.equal(outbound.status, "queued", "the email queue owns the retry");
    // The trail says so too, rather than claiming the provider took it.
    const event = await prisma.sendEvent.findFirstOrThrow({
      where: { sendId, type: "reminder_sent" },
    });
    assert.equal((JSON.parse(event.metaJson) as { queued?: boolean }).queued, true);
  }

  // And the step does not fire again on the next sweep.
  const before = sink.received();
  const next = await sweep.sweepReminders(at(3, 2));
  assert.equal(next.sent, 0);
  assert.equal(sink.received(), before);
});

test("a PERMANENT failure records delivery_failed, and the next rung is skipped for the same reason", async () => {
  const sendId = await enabledSend();

  // A 550 from the server: `permanent: true`, so the outbound row ends
  // `failed` and no retry will ever carry it. (Clearing SMTP_HOST instead
  // would not test this — it makes the whole install unconfigured, which the
  // sweep answers with `email_not_configured` before claiming anything.)
  reject5xx = true;
  const result = await sweep.sweepReminders(at(3, 1));
  reject5xx = false;

  assert.equal(result.sent, 0);
  assert.deepEqual(result.skippedByReason, { delivery_failed: 1 });
  const rows = await ledger(sendId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "skipped");
  assert.equal(rows[0].reason, "delivery_failed");
  assert.equal(
    (await prisma.sendEvent.count({ where: { sendId, type: "reminder_sent" } })),
    0,
    "nothing went out, so nothing claims it did",
  );

  // The failed outbound row is what makes `deliveryFailed` true from here
  // on, which is why spending the step the same way is consistent.
  const next = await sweep.sweepReminders(at(7, 1));
  assert.equal(next.sent, 0);
  assert.equal(
    (await ledger(sendId)).find((row) => row.stepId === day7)?.reason,
    "delivery_failed",
  );
});

test("the cap bounds one sweep's reminders and says so", async () => {
  const a = await enabledSend();
  const b = await enabledSend();
  const c = await enabledSend();

  const result = await sweep.sweepReminders(at(3, 1), { cap: 2 });
  assert.equal(result.sent, 2);
  assert.equal(result.capHit, true, "the result object reports the cap, never silently truncates");

  // The one left over is NOT spent: it is simply due again next tick.
  const ledgers = await Promise.all([ledger(a), ledger(b), ledger(c)]);
  const resolved = ledgers.filter((rows) => rows.length > 0).length;
  assert.equal(resolved, 2);

  const next = await sweep.sweepReminders(at(3, 2));
  assert.equal(next.sent, 1, "the capped send is picked up by the following sweep");
  assert.equal(next.capHit, false);
});

// ── The candidate query ────────────────────────────────────────────────────

test("a send with no `sent` event is never a candidate, however long ago it was created", async () => {
  seq += 1;
  const created = await sends.createSend(
    versionId,
    { email: `unsent${seq}@example.test`, fullName: "Never Mailed" },
    "operator",
  );
  await prisma.send.update({
    where: { id: created.send.id },
    data: { reminderEnabledAt: T0 },
  });

  await sweep.sweepReminders(at(30));
  assert.equal((await ledger(created.send.id)).length, 0);
  assert.deepEqual(await eventTypes(created.send.id), ["created"]);
});

test("the offsets count from the `sent` EVENT, not from Send.sentAt", async () => {
  const sendId = await enabledSend();
  // A row whose cached column disagrees with its trail — what an
  // API-created or pre-column send can look like. The trail is the evidence.
  await prisma.send.update({
    where: { id: sendId },
    data: { sentAt: new Date("2026-12-20T00:00:00Z") },
  });

  const result = await sweep.sweepReminders(at(3, 1));
  assert.equal(result.sent, 1, "the event says day 3 is due; the stale column says it is not");
  assert.equal((await ledger(sendId))[0].dueAt.toISOString(), at(3).toISOString());
});
