// "Also turn reminders on for sends created from now on" (SHA-5999 / GH #52 §4).
//
// #52's card names the failure mode this file exists to rule out: "A checkbox
// that stores a value nothing reads is the failure mode." So the arms below do
// not read the policy — they CREATE SENDS through the real `createSend` and
// then ask whether `reminderEnabledAt` landed.
//
// Two further things get pinned here:
//
//   1. BOTH DOORS. `createSend` is the single waist both creation paths come
//      through — the /sends/new action and `POST /api/v1/sends` — so the
//      setting is read once, there, rather than in two callers that each have
//      to remember. The arm below drives it twice with different `origin`
//      values, which is as close as this suite gets to the two doors without
//      standing up an HTTP server (tests/api/ has that).
//   2. THE ONE DELIBERATE DUPLICATION. `sends.ts` reads the column with its
//      own narrow query instead of calling `reminderPolicy()`, because that
//      module carries `import "server-only"` and `sends.ts` must not (it is
//      acceptance evidence, imported by every DB-backed test). The last arm
//      asserts the two agree in all three states, so they cannot drift.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5999-autoenable-"));
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = "https://msa.example.com";
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

let prisma: typeof import("../../src/lib/db").prisma;
let sends: typeof import("../../src/lib/sends/sends");
let policyMod: typeof import("../../src/lib/sends/reminders/policy");

let versionId = 0;
let seq = 0;

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  sends = await import("../../src/lib/sends/sends");
  policyMod = await import("../../src/lib/sends/reminders/policy");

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
});

beforeEach(async () => {
  await prisma.sendReminder.deleteMany();
  await prisma.reminderStep.deleteMany();
  await prisma.reminderPolicy.deleteMany();
  await prisma.sendEvent.deleteMany();
  await prisma.send.deleteMany();
  await prisma.recipient.deleteMany();
});

after(async () => {
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

async function create(origin: "operator" | "api" = "operator") {
  seq += 1;
  const { send } = await sends.createSend(
    versionId,
    { email: `dana${seq}@example.test` },
    origin,
  );
  return prisma.send.findUniqueOrThrow({
    where: { id: send.id },
    select: { id: true, reminderEnabledAt: true },
  });
}

test("with no policy row, a new send starts with reminders OFF", async () => {
  // The state every install is in before anybody opens the panel, and the
  // acceptance criterion it answers: no surprise emails after a deploy.
  assert.equal(await prisma.reminderPolicy.count(), 0);
  assert.equal((await create()).reminderEnabledAt, null);
});

test("with the checkbox unticked, a new send starts with reminders OFF", async () => {
  // A policy row that EXISTS and says no — distinct from the arm above, which
  // is about a missing row resolving to the safe default.
  await policyMod.updateReminderPolicy({ autoEnableNewSends: false });
  assert.equal(await prisma.reminderPolicy.count(), 1);
  assert.equal((await create()).reminderEnabledAt, null);
});

test("with the checkbox ticked, a new send starts with reminders ON — both doors", async () => {
  await policyMod.updateReminderPolicy({ autoEnableNewSends: true });
  const fromApp = await create("operator");
  const fromApi = await create("api");
  assert.notEqual(fromApp.reminderEnabledAt, null, "the /sends/new door");
  assert.notEqual(fromApi.reminderEnabledAt, null, "the POST /api/v1/sends door");
  // Stamped at creation, which is what the sweep's oldest-first ordering
  // reads. The day offsets are still measured from the first `sent` event, so
  // a send enabled here and mailed a week later gets day 3 three days after
  // the EMAIL — the two timestamps answer different questions.
  const send = await prisma.send.findUniqueOrThrow({
    where: { id: fromApp.id },
    select: { reminderEnabledAt: true, createdAt: true, sentAt: true },
  });
  assert.equal(send.sentAt, null, "nothing has been mailed, so no offset has started");
  assert.ok(
    Math.abs(send.reminderEnabledAt!.getTime() - send.createdAt.getTime()) < 5_000,
    "the stamp is the creation moment",
  );
});

test("the setting does not reach back: sends that already exist are unchanged", async () => {
  // #52 keeps those on the bulk action, where the operator sees the count and
  // the skips first. A setting that retroactively enabled a back catalogue
  // would mail every one of them on the next tick with no confirm step.
  const before = await create();
  assert.equal(before.reminderEnabledAt, null);
  await policyMod.updateReminderPolicy({ autoEnableNewSends: true });
  const after_ = await prisma.send.findUniqueOrThrow({
    where: { id: before.id },
    select: { reminderEnabledAt: true },
  });
  assert.equal(after_.reminderEnabledAt, null);
  // ...while the NEXT send does get it. Without this control the arm above
  // would pass against a feature that never works at all.
  assert.notEqual((await create()).reminderEnabledAt, null);
});

test("turning it back off stops new sends from getting it", async () => {
  await policyMod.updateReminderPolicy({ autoEnableNewSends: true });
  assert.notEqual((await create()).reminderEnabledAt, null);
  await policyMod.updateReminderPolicy({ autoEnableNewSends: false });
  assert.equal((await create()).reminderEnabledAt, null);
});

test("the master switch does NOT gate it — off keeps every setting", async () => {
  // #52: "off means nothing is sent but every setting is kept". Auto-enable
  // records which sends are in scope; the master switch decides whether
  // anything goes out. Reading the switch here would silently drop the
  // setting for every send created while reminders were off, and the operator
  // would find a back catalogue that never got enabled.
  await policyMod.updateReminderPolicy({ autoEnableNewSends: true, enabled: false });
  assert.notEqual((await create()).reminderEnabledAt, null);
});

test("auto-enable creates no ledger row — the schedule is unspent", async () => {
  await policyMod.updateReminderPolicy({ autoEnableNewSends: true });
  await create();
  assert.equal(await prisma.sendReminder.count(), 0);
});

test("the narrow read in sends.ts and reminderPolicy() agree in all three states", async () => {
  // The one deliberate duplication in this lane — see the header, and the
  // comment on `autoEnableNewSends` in src/lib/sends/sends.ts. This is the
  // gate that stops the two from drifting, rather than a hope that nobody
  // edits one of them.
  assert.equal(await prisma.reminderPolicy.count(), 0);
  assert.equal(await sends.autoEnableNewSends(), false, "missing row");
  assert.equal((await policyMod.reminderPolicy()).autoEnableNewSends, false, "missing row");

  await policyMod.updateReminderPolicy({ autoEnableNewSends: false });
  assert.equal(await sends.autoEnableNewSends(), false, "stored false");
  assert.equal((await policyMod.reminderPolicy()).autoEnableNewSends, false, "stored false");

  await policyMod.updateReminderPolicy({ autoEnableNewSends: true });
  assert.equal(await sends.autoEnableNewSends(), true, "stored true");
  assert.equal((await policyMod.reminderPolicy()).autoEnableNewSends, true, "stored true");
});
