// The scheduler against a real database and the real `register()` hook
// (SHA-5898 / GH #52 § 3).
//
// What the pure tests next door cannot reach:
//
//   1. **`register()` is a no-op under `DISABLE_INTERNAL_SCHEDULER=1`** and
//      a no-op off the Node runtime — asserted by the absence of a handle,
//      which is the thing that would otherwise be ticking.
//   2. **`register()` is idempotent.** Next can call it more than once in a
//      process (a dev-server reload is the everyday case) and two timers on
//      top of each other would double every sweep against SQLite's one
//      writer.
//   3. **A real tick runs all three real jobs** — `processEmailQueue`,
//      `deliverPendingWebhooks` and `sweepReminders` — against a real
//      database, and persists "last ran" where the operator reads it.
//   4. **The readout survives a corrupt row**, because a stored value the
//      screens would print as a status word has to resolve rather than
//      reach the page.
//
// Nothing here waits five minutes: the handle's `tickNow()` drives a tick,
// and the interval itself is tested purely.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5987-scheduler-db-"));
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = "https://msa.example.test";
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

let prisma: typeof import("../../src/lib/db").prisma;
let start: typeof import("../../src/lib/scheduler/start");
let stateMod: typeof import("../../src/lib/scheduler/state");
let jobsMod: typeof import("../../src/lib/scheduler/jobs");
let instrumentation: typeof import("../../src/instrumentation");

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  start = await import("../../src/lib/scheduler/start");
  stateMod = await import("../../src/lib/scheduler/state");
  jobsMod = await import("../../src/lib/scheduler/jobs");
  instrumentation = await import("../../src/instrumentation");
});

beforeEach(() => {
  start.stopInternalScheduler();
  delete process.env.DISABLE_INTERNAL_SCHEDULER;
  process.env.NEXT_RUNTIME = "nodejs";
});

after(async () => {
  start.stopInternalScheduler();
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

// ── register() ─────────────────────────────────────────────────────────────

test("register() starts NO timer under DISABLE_INTERNAL_SCHEDULER=1", async () => {
  process.env.DISABLE_INTERNAL_SCHEDULER = "1";
  await instrumentation.register();
  assert.equal(
    start.internalSchedulerHandle(),
    null,
    "there must be no handle: a handle is a thing that ticks",
  );
  assert.equal(start.startInternalScheduler(), "disabled");
});

// `edge` and an UNSET runtime, which are the two values that are not
// `nodejs`. Deliberately not claiming anything about `next build`: measured
// on this version, a full production build never invokes `register()` at all
// (no `[scheduler]` line in its output), so the build is not what this guard
// protects against — see the note in src/instrumentation.ts.
test("register() starts no timer off the NODE runtime", async () => {
  for (const runtime of ["edge", undefined]) {
    start.stopInternalScheduler();
    if (runtime === undefined) delete process.env.NEXT_RUNTIME;
    else process.env.NEXT_RUNTIME = runtime;
    await instrumentation.register();
    assert.equal(
      start.internalSchedulerHandle(),
      null,
      `NEXT_RUNTIME=${String(runtime)} must not start a timer`,
    );
  }
  process.env.NEXT_RUNTIME = "nodejs";
});

test("register() starts one timer, and a SECOND call does not start another", async () => {
  await instrumentation.register();
  const first = start.internalSchedulerHandle();
  assert.ok(first, "the timer is running");

  await instrumentation.register();
  assert.equal(start.startInternalScheduler(), "already-running");
  assert.equal(
    start.internalSchedulerHandle(),
    first,
    "the same handle: two timers would double every sweep against one writer",
  );
  start.stopInternalScheduler();
});

// ── A real tick ────────────────────────────────────────────────────────────

test("the scheduler's jobs are the ones the cron routes call, by name", () => {
  // "snail-mail" joined in SHA-6061 / GH #54 Part B: the letter status
  // sweep, with GET /api/cron/snail-mail as its external door.
  assert.deepEqual([...jobsMod.JOB_NAMES], ["email", "webhooks", "reminders", "snail-mail"]);
  assert.deepEqual(
    jobsMod.schedulerJobs().map((job) => job.name),
    ["email", "webhooks", "reminders", "snail-mail"],
  );
});

test("a real tick runs every job and PERSISTS last-ran where the operator reads it", async () => {
  assert.deepEqual(
    await stateMod.schedulerState(),
    stateMod.SCHEDULER_STATE_DEFAULTS,
    "a missing row reads as 'never ran' rather than throwing",
  );

  await instrumentation.register();
  const handle = start.internalSchedulerHandle();
  assert.ok(handle);

  const outcome = await handle.tickNow();
  assert.ok(outcome);
  assert.equal(outcome.outcome, "ok", `jobs: ${JSON.stringify(outcome.jobs)}`);
  assert.deepEqual(
    outcome.jobs.map((job) => job.name),
    ["email", "webhooks", "reminders", "snail-mail"],
  );

  const persisted = await stateMod.schedulerState();
  assert.ok(persisted.lastTickAt, "the timestamp an operator looks for");
  assert.equal(persisted.lastOutcome, "ok");
  assert.equal(persisted.lastSource, "internal");
  assert.equal(persisted.tickCount, 1);
  // The per-job line carries each job's counts, which is what makes the
  // readout answer "and what did it do?".
  assert.match(persisted.lastDetail ?? "", /email /);
  assert.match(persisted.lastDetail ?? "", /webhooks /);
  assert.match(persisted.lastDetail ?? "", /reminders /);
  assert.match(persisted.lastDetail ?? "", /snail-mail /);
  // The reminder sweep ran with the policy OFF (nothing has enabled it), so
  // it halted having written nothing — the safe default this whole lane
  // depends on.
  assert.match(persisted.lastDetail ?? "", /halted/);
  assert.equal(await prisma.sendReminder.count(), 0);

  const second = await handle.tickNow();
  assert.ok(second);
  assert.equal((await stateMod.schedulerState()).tickCount, 2, "ticks accumulate");
  start.stopInternalScheduler();
});

// ── A corrupt readout row ──────────────────────────────────────────────────

test("an out-of-vocabulary stored outcome or source resolves to null, not onto the screen", async () => {
  const row = await prisma.schedulerState.findFirstOrThrow({ orderBy: { id: "asc" } });
  await prisma.schedulerState.update({
    where: { id: row.id },
    data: { lastOutcome: "WAT", lastSource: "somewhere" },
  });

  const resolved = await stateMod.schedulerState();
  assert.equal(resolved.lastOutcome, null);
  assert.equal(resolved.lastSource, null);
  assert.ok(resolved.lastTickAt, "the timestamp is still read");
});

test("recordSchedulerTick NEVER throws — a failed readout write must not fail the work", async () => {
  await prisma.$disconnect();
  // The client is disconnected, so the write cannot succeed. The contract is
  // that this is silent: the caller is a timer callback, and a throw here
  // would propagate out of a tick that had just done its job correctly.
  await stateMod.recordSchedulerTick(
    {
      startedAt: new Date("2026-12-04T12:00:00Z"),
      ms: 1,
      jobs: [{ name: "email", ok: true, ms: 1, detail: "attempted=0" }],
      outcome: "ok",
    },
    "cron",
  );
});
