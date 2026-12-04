// The in-process scheduler's mechanics and its operator readout
// (SHA-5898 / GH #52 § 3). PURE — no database, no timers that actually wait.
//
// The four properties #52 asks for are all here, and three of them are
// properties of a FAILURE: a tick runs all three jobs, a throwing job does
// not kill the tick, ticks do not overlap, and the disable switch is honest.
// The first is the easy one; the other three are the ones that decide whether
// a one-click install quietly stops doing its work.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  SCHEDULER_DISABLE_ENV,
  SCHEDULER_INTERVAL_MS,
  type SchedulerJob,
  runTick,
  schedulerDisabled,
  startScheduler,
} from "../../src/lib/scheduler/scheduler";
import { STALE_AFTER_INTERVALS, describeScheduler } from "../../src/lib/scheduler/readout";
import { SCHEDULER_STATE_DEFAULTS } from "../../src/lib/scheduler/state";

const NOW = new Date("2026-12-04T12:00:00Z");

/** A job that records that it ran and returns a count object. */
function spy(name: string, result: unknown = { attempted: 0 }) {
  const calls: number[] = [];
  const job: SchedulerJob = {
    name,
    run: async () => {
      calls.push(calls.length);
      return result;
    },
  };
  return { job, count: () => calls.length };
}

// ── The interval ───────────────────────────────────────────────────────────

test("the interval is five minutes — the figure #52 states", () => {
  assert.equal(SCHEDULER_INTERVAL_MS, 5 * 60 * 1000);
});

// ── A tick runs every job ──────────────────────────────────────────────────

test("one tick runs ALL the jobs, in order, and reports each", async () => {
  const order: string[] = [];
  const jobs: SchedulerJob[] = ["email", "webhooks", "reminders"].map((name) => ({
    name,
    run: async () => {
      order.push(name);
      return { did: name };
    },
  }));

  const outcome = await runTick(jobs, () => NOW);

  assert.deepEqual(order, ["email", "webhooks", "reminders"], "sequential: SQLite has one writer");
  assert.equal(outcome.outcome, "ok");
  assert.deepEqual(
    outcome.jobs.map((job) => [job.name, job.ok]),
    [
      ["email", true],
      ["webhooks", true],
      ["reminders", true],
    ],
  );
  // The per-job detail is the operator's readout, so it has to carry what
  // the job returned rather than just "ok".
  assert.equal(outcome.jobs[0].detail, "did=email");
});

// ── A throwing job must not kill the tick ──────────────────────────────────

test("a THROWING job does not kill the tick: the others still run", async () => {
  const before = spy("email");
  const after = spy("reminders");
  const outcome = await runTick(
    [
      before.job,
      { name: "webhooks", run: () => Promise.reject(new Error("one bad webhook URL")) },
      after.job,
    ],
    () => NOW,
  );

  assert.equal(before.count(), 1);
  assert.equal(after.count(), 1, "the job AFTER the failure is the whole point");
  assert.equal(outcome.outcome, "partial");
  const failed = outcome.jobs.find((job) => job.name === "webhooks");
  assert.equal(failed?.ok, false);
  assert.equal(failed?.detail, "one bad webhook URL", "the message, for the readout");
});

test("runTick NEVER rejects — its caller is a timer, and an escaped rejection kills the process", async () => {
  const outcome = await runTick(
    [
      { name: "a", run: () => Promise.reject(new Error("boom")) },
      // Not an Error: a rejected string still must not escape.
      { name: "b", run: () => Promise.reject("a string") },
    ],
    () => NOW,
  );
  assert.equal(outcome.outcome, "failed");
  assert.deepEqual(
    outcome.jobs.map((job) => job.ok),
    [false, false],
  );
  assert.equal(outcome.jobs[1].detail, "failed", "a non-Error rejection still reports");
});

test("an empty job list is `ok`, not `failed` — nothing was asked for and nothing broke", async () => {
  const outcome = await runTick([], () => NOW);
  assert.equal(outcome.outcome, "ok");
  assert.deepEqual(outcome.jobs, []);
});

// ── Ticks must not overlap ─────────────────────────────────────────────────

test("TICKS DO NOT OVERLAP: a tick that is still running drops the next one", async () => {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let runs = 0;
  const handle = startScheduler({
    jobs: [
      {
        name: "slow",
        run: async () => {
          runs += 1;
          await gate;
          return { ok: true };
        },
      },
    ],
    // A timer that never fires on its own, so this test drives the ticks.
    intervalMs: 60 * 60 * 1000,
  });

  const first = handle.tickNow();
  // The slow job is in flight. A second tick must be REFUSED, not queued.
  assert.equal(handle.running(), true);

  // Raced against a short timer rather than simply awaited. Without the
  // overlap guard this call BLOCKS on the same gate as the first tick, and a
  // bare `await` would hang the suite instead of failing it — a deadlock in
  // CI reads as an infrastructure problem, not as this assertion. The race
  // turns the regression into a clean red on the next line.
  const second = await Promise.race([
    handle.tickNow(),
    new Promise((resolve) => setTimeout(() => resolve("BLOCKED"), 50)),
  ]);
  assert.equal(second, null, "the overlapping tick is dropped, neither queued nor run");
  assert.equal(runs, 1, "and its jobs never ran");

  release();
  assert.ok(await first);
  assert.equal(handle.running(), false);

  // Once the first finishes, a tick is accepted again.
  const third = await handle.tickNow();
  assert.ok(third);
  assert.equal(runs, 2);
  handle.stop();
});

test("the timer fires ticks, and stop() stops them", async () => {
  const email = spy("email");
  let fire = (): void => {};
  const handle = startScheduler({
    jobs: [email.job],
    intervalMs: 1,
    // A fake timer, so this test is deterministic rather than a sleep.
    setIntervalImpl: ((callback: () => void) => {
      fire = callback;
      return 1 as unknown as NodeJS.Timeout;
    }) as unknown as typeof setInterval,
    clearIntervalImpl: (() => {
      fire = () => {};
    }) as unknown as typeof clearInterval,
  });

  fire();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(email.count(), 1);

  handle.stop();
  fire();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(email.count(), 1, "nothing runs after stop()");
});

test("an onTick that throws does not break the tick — the readout is not the work", async () => {
  const email = spy("email");
  const handle = startScheduler({
    jobs: [email.job],
    intervalMs: 60 * 60 * 1000,
    onTick: () => {
      throw new Error("the SchedulerState write failed");
    },
  });
  const outcome = await handle.tickNow();
  assert.ok(outcome, "the tick still reports its outcome");
  assert.equal(outcome.outcome, "ok");
  assert.equal(email.count(), 1);
  handle.stop();
});

// ── The disable switch ─────────────────────────────────────────────────────

test("only the exact value \"1\" disables the scheduler", () => {
  assert.equal(SCHEDULER_DISABLE_ENV, "DISABLE_INTERNAL_SCHEDULER");
  assert.equal(schedulerDisabled({ DISABLE_INTERNAL_SCHEDULER: "1" }), true);
  // An operator who wrote 0 or false meant "leave it on", and a truthiness
  // check would have switched off the only thing running their queue sweeps.
  for (const value of ["0", "false", "", "no", "true", undefined]) {
    assert.equal(
      schedulerDisabled({ DISABLE_INTERNAL_SCHEDULER: value }),
      false,
      `${String(value)} must leave the scheduler ON`,
    );
  }
  assert.equal(schedulerDisabled({}), false);
});

// ── "Last ran": the operator's only sign of life ───────────────────────────

const readout = (over: Partial<Parameters<typeof describeScheduler>[0]> = {}) =>
  describeScheduler({
    state: SCHEDULER_STATE_DEFAULTS,
    internalDisabled: false,
    intervalMs: SCHEDULER_INTERVAL_MS,
    now: NOW,
    ...over,
  });

test("never ran, timer on: says so and says when to look again", () => {
  const r = readout();
  assert.equal(r.health, "never");
  assert.match(r.headline, /has not completed its first run/);
  assert.match(r.advice ?? "", /within 5 minutes/);
  assert.equal(r.lastRanUtc, null);
});

test("never ran, timer OFF: names the routes to point cron at", () => {
  // The state a correctly configured external-cron install starts in AND
  // what a misconfigured one looks like forever, so the advice has to be
  // actionable rather than just descriptive.
  const r = readout({ internalDisabled: true });
  assert.equal(r.health, "off");
  assert.match(r.advice ?? "", /\/api\/cron\/reminders/);
  assert.match(r.advice ?? "", /DISABLE_INTERNAL_SCHEDULER=1/);
});

test("a recent tick reads ALIVE, with the UTC timestamp and the source", () => {
  const r = readout({
    state: {
      ...SCHEDULER_STATE_DEFAULTS,
      lastTickAt: new Date(NOW.getTime() - 60_000),
      lastOutcome: "ok",
      lastSource: "internal",
      lastDetail: "email attempted=0 · reminders sent=2",
      tickCount: 7,
    },
  });
  assert.equal(r.health, "alive");
  assert.equal(r.lastRanUtc, "2026-12-04 11:59:00 UTC");
  assert.match(r.headline, /via the built-in scheduler/);
  assert.equal(r.advice, null, "nothing to do");
  assert.equal(r.detail, "email attempted=0 · reminders sent=2");
});

test("an external-cron tick is reported as such", () => {
  const r = readout({
    internalDisabled: true,
    state: {
      ...SCHEDULER_STATE_DEFAULTS,
      lastTickAt: new Date(NOW.getTime() - 60_000),
      lastOutcome: "ok",
      lastSource: "cron",
    },
  });
  assert.equal(r.health, "alive");
  assert.match(r.headline, /via external cron/);
});

test("a tick older than three intervals reads STALE — the dead-scheduler case", () => {
  const justInside = readout({
    state: {
      ...SCHEDULER_STATE_DEFAULTS,
      lastTickAt: new Date(NOW.getTime() - SCHEDULER_INTERVAL_MS * STALE_AFTER_INTERVALS),
      lastOutcome: "ok",
      lastSource: "internal",
    },
  });
  assert.equal(justInside.health, "alive", "exactly three intervals is still fine");

  const overdue = readout({
    state: {
      ...SCHEDULER_STATE_DEFAULTS,
      lastTickAt: new Date(NOW.getTime() - SCHEDULER_INTERVAL_MS * STALE_AFTER_INTERVALS - 1000),
      lastOutcome: "ok",
      lastSource: "internal",
    },
  });
  assert.equal(overdue.health, "stale");
  assert.match(overdue.advice ?? "", /\[scheduler\]/, "names the log line to grep for");
});

test("a partial outcome is surfaced rather than reading as a clean run", () => {
  const r = readout({
    state: {
      ...SCHEDULER_STATE_DEFAULTS,
      lastTickAt: new Date(NOW.getTime() - 60_000),
      lastOutcome: "partial",
      lastSource: "internal",
      lastDetail: "email attempted=1 · webhooks FAILED: connect ECONNREFUSED",
    },
  });
  assert.equal(r.health, "alive");
  assert.match(r.headline, /outcome: partial/);
  assert.match(r.advice ?? "", /One or more jobs failed/);
});
