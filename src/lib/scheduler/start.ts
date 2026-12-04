// Starting the in-process scheduler, once (SHA-5898 / GH #52 § 3).
//
// Separate from ./scheduler.ts (pure mechanics) and ./jobs.ts (the three
// real jobs) because this is the only piece with module-level state: the
// single handle that makes `register()` idempotent. Next can call
// `register()` more than once in a process — a dev-server reload is the
// everyday case — and a second timer on top of the first would double every
// sweep against SQLite's one writer.

import { schedulerJobs } from "./jobs";
import {
  SCHEDULER_INTERVAL_MS,
  type SchedulerHandle,
  schedulerDisabled,
  startScheduler,
} from "./scheduler";
import { recordSchedulerTick } from "./state";

let handle: SchedulerHandle | null = null;

export type StartOutcome = "started" | "already-running" | "disabled";

/**
 * Start the timer unless it is switched off or already running.
 *
 * Returns WHAT HAPPENED rather than nothing, so `instrumentation.ts` can log
 * one honest line at boot. An operator reading their Railway logs for "why
 * are reminders not going out" should find either "scheduler started" or
 * "scheduler disabled by DISABLE_INTERNAL_SCHEDULER" — never silence.
 *
 * The env var is read ONCE, here at register time (#52 § 3). Re-reading it
 * per tick would let a half-applied config change produce a scheduler that
 * is on for some ticks and off for others.
 */
export function startInternalScheduler(): StartOutcome {
  if (schedulerDisabled(process.env)) return "disabled";
  if (handle) return "already-running";
  handle = startScheduler({
    jobs: schedulerJobs(),
    intervalMs: SCHEDULER_INTERVAL_MS,
    onTick: (outcome) => recordSchedulerTick(outcome, "internal"),
  });
  return "started";
}

/** Stop and forget the timer. For tests and for a clean shutdown. */
export function stopInternalScheduler(): void {
  handle?.stop();
  handle = null;
}

/** The live handle, or null. Lets a test drive one tick without waiting 5 minutes. */
export function internalSchedulerHandle(): SchedulerHandle | null {
  return handle;
}
