// "Last ran" — the scheduler's one visible sign of life (SHA-5898 / GH #52 § 3).
//
// #52 asks for this by name, and the reason is the failure mode it is
// designing against: a reminder feature that silently never fires. An
// operator who cannot see a timestamp cannot tell a live scheduler from a
// dead one, and the first thing they would learn about a dead one is a
// client asking why they were never reminded.
//
// Singleton row, same convention as src/lib/legal/settings.ts and
// src/lib/sends/reminders/policy.ts: `findFirst({ orderBy: { id: "asc" } })`,
// create-on-first-write, and a MISSING row resolves to "never ran" rather
// than throwing. An install that has not ticked yet is a real state — the
// one every install is in for the first five minutes — not an error.
//
// `recordSchedulerTick` is exported for Part C, which owns the Reminders
// panel and will show the same readout there. The accessor is the shared
// thing so the two screens cannot disagree about whether the scheduler is
// alive.

import "server-only";

import type { SchedulerState } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { TickOutcome } from "./scheduler";

/** Where a recorded tick came from. */
export type TickSource = "internal" | "cron";

export type ResolvedSchedulerState = {
  /** Null = no tick has ever been recorded on this install. */
  lastTickAt: Date | null;
  lastTickMs: number | null;
  lastOutcome: "ok" | "partial" | "failed" | null;
  /** One line, per job: `email attempted=0 sent=0 · reminders sent=2`. */
  lastDetail: string | null;
  lastSource: TickSource | null;
  tickCount: number;
};

export const SCHEDULER_STATE_DEFAULTS: ResolvedSchedulerState = {
  lastTickAt: null,
  lastTickMs: null,
  lastOutcome: null,
  lastDetail: null,
  lastSource: null,
  tickCount: 0,
};

const OUTCOMES = ["ok", "partial", "failed"] as const;
const SOURCES = ["internal", "cron"] as const;

function resolve(row: SchedulerState | null): ResolvedSchedulerState {
  if (!row) return SCHEDULER_STATE_DEFAULTS;
  // Out-of-vocabulary stored values resolve to null rather than being passed
  // through to a screen that would print them as a status word. Same
  // treatment `policy.ts` gives a stored `stopMode` it does not recognise.
  const outcome = (OUTCOMES as readonly string[]).includes(row.lastOutcome ?? "")
    ? (row.lastOutcome as ResolvedSchedulerState["lastOutcome"])
    : null;
  const source = (SOURCES as readonly string[]).includes(row.lastSource ?? "")
    ? (row.lastSource as TickSource)
    : null;
  return {
    lastTickAt: row.lastTickAt,
    lastTickMs: row.lastTickMs,
    lastOutcome: outcome,
    lastDetail: row.lastDetail,
    lastSource: source,
    tickCount: row.tickCount,
  };
}

export async function schedulerState(): Promise<ResolvedSchedulerState> {
  const row = await prisma.schedulerState.findFirst({ orderBy: { id: "asc" } });
  return resolve(row);
}

/** The per-job summary line. Truncated, because it lands in a String column. */
export function tickDetail(outcome: TickOutcome): string {
  return outcome.jobs
    .map((job) => `${job.name} ${job.ok ? job.detail : `FAILED: ${job.detail}`}`)
    .join(" · ")
    .slice(0, 500);
}

/**
 * Record one tick, overwriting the singleton.
 *
 * Never throws: the caller is a timer callback or a cron route, and a
 * failure to write the READOUT must not be what makes the work itself look
 * failed. A swallowed error here costs a stale timestamp, which is visible;
 * a thrown one would propagate into the tick that just succeeded.
 */
export async function recordSchedulerTick(
  outcome: TickOutcome,
  source: TickSource,
): Promise<void> {
  const data = {
    lastTickAt: outcome.startedAt,
    lastTickMs: outcome.ms,
    lastOutcome: outcome.outcome,
    lastDetail: tickDetail(outcome),
    lastSource: source,
  };
  try {
    const row = await prisma.schedulerState.findFirst({ orderBy: { id: "asc" } });
    if (row) {
      await prisma.schedulerState.update({
        where: { id: row.id },
        data: { ...data, tickCount: { increment: 1 } },
      });
      return;
    }
    await prisma.schedulerState.create({ data: { ...data, tickCount: 1 } });
  } catch {
    // Intentionally silent; see above.
  }
}
