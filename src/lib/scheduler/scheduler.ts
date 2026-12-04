// The in-process scheduler's mechanics (SHA-5898 / GH #52 § 3). PURE of the
// jobs it runs — no Prisma, no email, no `process.env` except the one switch.
//
// WHY THIS EXISTS AT ALL. Nothing in this repo ran the `/api/cron/*` routes.
// `docker-compose.yml` has no scheduler, `docs/RAILWAY-TEMPLATE.md` has no
// cron service and the image just runs `node server.js`, so on a one-click
// install the email retry queue, the webhook deliveries and the liveness
// check never fired unless the operator wired an external cron by hand.
// Reminders on top of that would have been a feature that silently never
// works, which is the exact failure #52 says to design against.
//
// The jobs arrive as an argument so this file can be tested without a
// database, and so the three real ones live in ./jobs.ts next to the modules
// they call. Everything here is about the two properties that make an
// in-process timer safe on SQLite:
//
//   - **One tick at a time.** SQLite has a single writer. A tick that is
//     still running when the next interval elapses must not get a second
//     one on top of it, so `startScheduler` drops the overlapping tick
//     rather than queueing it: these are sweeps that pick up whatever is due,
//     and a dropped tick loses nothing a later one will not find.
//   - **A throwing job cannot kill the timer.** Each job is awaited inside
//     its own try/catch and the tick reports it as a failure. A rejection
//     that escaped would take out the interval — and on Node, an unhandled
//     rejection takes out the PROCESS, so one bad webhook URL would stop the
//     whole install.
//
// Safe because `railway.json` pins `"numReplicas": 1`. Two replicas would
// each run their own timer; the reminder ledger's unique index would still
// refuse a second email per step, but the liveness monitor would double its
// probes. The pin is confirmed, not assumed.

/** The tick interval (#52 § 3: "a timer every 5 minutes"). */
export const SCHEDULER_INTERVAL_MS = 5 * 60 * 1000;

/** The env var that turns the in-process timer off for external-cron installs. */
export const SCHEDULER_DISABLE_ENV = "DISABLE_INTERNAL_SCHEDULER";

export type SchedulerJob = {
  /** Stable identifier; appears in the operator's "Last ran" readout. */
  readonly name: string;
  readonly run: () => Promise<unknown>;
};

export type JobOutcome = {
  readonly name: string;
  readonly ok: boolean;
  readonly ms: number;
  /**
   * A short, operator-readable summary. For a failure this is the error's
   * MESSAGE only — never a stack, never a provider payload. Provider error
   * strings are redacted where they are stored (`queue.ts` recordFailure);
   * this readout is a one-line status, so it carries counts and class names.
   */
  readonly detail: string;
};

export type TickOutcome = {
  readonly startedAt: Date;
  readonly ms: number;
  readonly jobs: readonly JobOutcome[];
  /** `ok` = every job ran; `partial` = some failed; `failed` = all failed. */
  readonly outcome: "ok" | "partial" | "failed";
};

/**
 * Is the in-process timer switched off?
 *
 * `=== "1"` and nothing else, matching how the rest of the repo reads a
 * boolean env var. `DISABLE_INTERNAL_SCHEDULER=0` and
 * `DISABLE_INTERNAL_SCHEDULER=false` therefore leave the scheduler ON, which
 * is the reading an operator who wrote `0` meant.
 */
export function schedulerDisabled(env: Record<string, string | undefined>): boolean {
  return env[SCHEDULER_DISABLE_ENV] === "1";
}

/** A one-line summary of what a job returned, for the operator's readout. */
function describe(value: unknown): string {
  if (value === null || value === undefined) return "ok";
  if (typeof value !== "object") return String(value);
  const parts = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => typeof v === "number" || typeof v === "boolean" || typeof v === "string")
    .map(([k, v]) => `${k}=${String(v)}`);
  return parts.length === 0 ? "ok" : parts.join(" ");
}

/**
 * Run every job once, in order, isolating each.
 *
 * SEQUENTIAL and not `Promise.all`: one SQLite writer. Running the email
 * queue and the reminder sweep concurrently would have them contending for
 * it, and the reminder sweep writes a claim row per reminder.
 *
 * Never throws. The outcome object IS the error channel (architecture
 * principle 5: failures are data), because the caller is a timer.
 */
export async function runTick(
  jobs: readonly SchedulerJob[],
  now: () => Date = () => new Date(),
): Promise<TickOutcome> {
  const startedAt = now();
  const outcomes: JobOutcome[] = [];

  for (const job of jobs) {
    const began = now();
    try {
      const value = await job.run();
      outcomes.push({
        name: job.name,
        ok: true,
        ms: now().getTime() - began.getTime(),
        detail: describe(value),
      });
    } catch (error) {
      outcomes.push({
        name: job.name,
        ok: false,
        ms: now().getTime() - began.getTime(),
        detail: error instanceof Error ? error.message.slice(0, 200) : "failed",
      });
    }
  }

  const failures = outcomes.filter((job) => !job.ok).length;
  return {
    startedAt,
    ms: now().getTime() - startedAt.getTime(),
    jobs: outcomes,
    // An empty job list is `ok`: nothing was asked for and nothing failed.
    outcome: failures === 0 ? "ok" : failures === outcomes.length ? "failed" : "partial",
  };
}

export type SchedulerHandle = {
  /** Clear the timer. Idempotent. */
  stop: () => void;
  /** Run one tick now, respecting the overlap guard. Returns null if one was in flight. */
  tickNow: () => Promise<TickOutcome | null>;
  /** True while a tick is running — the overlap guard, readable for tests. */
  readonly running: () => boolean;
};

export type StartSchedulerOptions = {
  readonly jobs: readonly SchedulerJob[];
  readonly intervalMs?: number;
  /** Called with every tick's outcome. Its own failures are swallowed. */
  readonly onTick?: (outcome: TickOutcome) => Promise<void> | void;
  readonly now?: () => Date;
  /** Injected for tests; defaults to the global timer. */
  readonly setIntervalImpl?: typeof setInterval;
  readonly clearIntervalImpl?: typeof clearInterval;
};

/**
 * Start the timer and return a handle.
 *
 * The timer is `unref`ed when the runtime offers it, so a scheduler alive in
 * a test process or a CLI invocation cannot be the reason the process
 * refuses to exit.
 */
export function startScheduler(options: StartSchedulerOptions): SchedulerHandle {
  const {
    jobs,
    intervalMs = SCHEDULER_INTERVAL_MS,
    onTick,
    now = () => new Date(),
    setIntervalImpl = setInterval,
    clearIntervalImpl = clearInterval,
  } = options;

  let inFlight = false;

  const tickNow = async (): Promise<TickOutcome | null> => {
    // THE OVERLAP GUARD. A tick that outlasts the interval drops the next
    // one instead of running two sweeps against one writer.
    if (inFlight) return null;
    inFlight = true;
    try {
      const outcome = await runTick(jobs, now);
      if (onTick) {
        try {
          await onTick(outcome);
        } catch {
          // The readout failing must not be what stops the work from
          // running next time.
        }
      }
      return outcome;
    } finally {
      inFlight = false;
    }
  };

  const timer = setIntervalImpl(() => {
    // `void` deliberately: `tickNow` never rejects, and awaiting it here is
    // not possible inside a timer callback.
    void tickNow();
  }, intervalMs);

  if (typeof (timer as { unref?: () => void }).unref === "function") {
    (timer as { unref: () => void }).unref();
  }

  return {
    stop: () => clearIntervalImpl(timer as Parameters<typeof clearInterval>[0]),
    tickNow,
    running: () => inFlight,
  };
}
