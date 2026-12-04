// "Is the scheduler alive?", in words an operator can act on
// (SHA-5898 / GH #52 § 3). PURE — no Prisma, no env, no clock of its own.
//
// #52's § 3 requirement is "a visible Last ran status … so an operator can
// see the scheduler is alive", and the failure it is guarding against is a
// reminder feature that silently never fires. A bare timestamp does not do
// that job: an operator has to know whether a timestamp from 40 minutes ago
// is normal. So this derives the VERDICT — alive, stale, never ran, switched
// off — and the screens print it.
//
// Pure and in src/lib so Part C's Reminders panel renders the same sentences
// as Settings → Email. Two screens computing "is it alive" from the same row
// in two different ways is how they come to disagree.

import type { ResolvedSchedulerState } from "./state";

/**
 * How many intervals may pass before a tick is overdue.
 *
 * Three, not one: a tick runs the email queue, the webhook deliveries and
 * the reminder sweep sequentially, and a slow provider can legitimately make
 * one tick outlast its own interval. Warning at the first late tick would
 * teach an operator to ignore this line, which is worse than not having it.
 */
export const STALE_AFTER_INTERVALS = 3;

export type SchedulerHealth = "off" | "never" | "alive" | "stale";

export type SchedulerReadout = {
  health: SchedulerHealth;
  /** One sentence. The thing to show in bold. */
  headline: string;
  /** What to do about it, or null when there is nothing to do. */
  advice: string | null;
  /** The last tick's per-job line, as stored. Null when there has been none. */
  detail: string | null;
  /** `2026-12-04 13:20:00 UTC`, or null. The repo's UTC convention. */
  lastRanUtc: string | null;
};

/** The repo's timestamp convention: UTC, to the second, no locale. */
function utc(at: Date): string {
  return `${at.toISOString().replace("T", " ").slice(0, 19)} UTC`;
}

export type SchedulerReadoutInput = {
  state: ResolvedSchedulerState;
  /** `DISABLE_INTERNAL_SCHEDULER=1` — the in-process timer is off. */
  internalDisabled: boolean;
  intervalMs: number;
  now: Date;
};

/**
 * The operator-facing verdict for one scheduler state.
 *
 * The `off` + `never` combination is the one that needs the sharpest
 * wording, because it is both the correct state for a fresh external-cron
 * install AND what a misconfigured one looks like. It gets advice naming the
 * route to point cron at; every other state says what it is.
 */
export function describeScheduler(input: SchedulerReadoutInput): SchedulerReadout {
  const { state, internalDisabled, intervalMs, now } = input;
  const minutes = Math.round(intervalMs / 60000);
  const lastRanUtc = state.lastTickAt ? utc(state.lastTickAt) : null;
  const detail = state.lastDetail;

  if (state.lastTickAt === null) {
    if (internalDisabled) {
      return {
        health: "off",
        headline: "The built-in scheduler is switched off and no external run has been seen.",
        advice:
          "DISABLE_INTERNAL_SCHEDULER=1 is set, so nothing runs in-process. Point your own " +
          "cron at GET /api/cron/email, /api/cron/webhooks and /api/cron/reminders with the " +
          "CRON_SECRET bearer token — or unset the variable and restart to use the built-in " +
          "timer.",
        detail: null,
        lastRanUtc: null,
      };
    }
    return {
      health: "never",
      headline: "The built-in scheduler is on and has not completed its first run yet.",
      advice: `The first run happens within ${minutes} minutes of start-up. Reload this page then.`,
      detail: null,
      lastRanUtc: null,
    };
  }

  const ageMs = now.getTime() - state.lastTickAt.getTime();
  const source = state.lastSource === "cron" ? "external cron" : "the built-in scheduler";

  if (ageMs > intervalMs * STALE_AFTER_INTERVALS) {
    return {
      health: "stale",
      headline: `Last run was ${lastRanUtc} — longer ago than expected.`,
      advice: internalDisabled
        ? "DISABLE_INTERNAL_SCHEDULER=1 is set, so this install depends on your own cron. " +
          "Check that it is still running and that CRON_SECRET still matches."
        : `Runs are due every ${minutes} minutes. Check the application logs for a line ` +
          "beginning [scheduler]; a restart starts a fresh timer.",
      detail,
      lastRanUtc,
    };
  }

  return {
    health: "alive",
    headline: `Last run ${lastRanUtc} via ${source}${
      state.lastOutcome === "ok" ? "" : ` — outcome: ${state.lastOutcome}`
    }.`,
    advice:
      state.lastOutcome === "ok"
        ? null
        : "One or more jobs failed on that run. The per-job line below names which.",
    detail,
    lastRanUtc,
  };
}
