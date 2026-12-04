// Reminder sweep (SHA-5898 / GH #52 § 3): GET /api/cron/reminders, guarded
// by the SHARED `cronGuard()` like every /api/cron/* route.
//
// Kept for operators who prefer an external scheduler, exactly as #52 asks.
// The in-process timer (src/instrumentation.ts) calls the SAME
// `sweepReminders()` this route does, so the two ways of running it cannot
// diverge — there is one sweep, with two doors.
//
// The tick is RECORDED, with `source: "cron"`, so the "Last ran" readout on
// Settings → Email is truthful on an install running
// `DISABLE_INTERNAL_SCHEDULER=1`. Without that, an operator who wired their
// own cron correctly would read "never ran" and go looking for a bug that is
// not there.

import { cronGuard } from "@/lib/cron/guard";
import { recordSchedulerTick } from "@/lib/scheduler/state";
import { sweepReminders } from "@/lib/sends/reminders/sweep";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const refusal = cronGuard(req);
  if (refusal) return refusal;

  const startedAt = new Date();
  const result = await sweepReminders(startedAt);
  await recordSchedulerTick(
    {
      startedAt,
      ms: Date.now() - startedAt.getTime(),
      jobs: [
        {
          name: "reminders",
          ok: true,
          ms: Date.now() - startedAt.getTime(),
          detail: `sent=${result.sent} skipped=${result.skipped} errors=${result.errors}${
            result.haltedBecause ? ` halted=${result.haltedBecause}` : ""
          }`,
        },
      ],
      outcome: "ok",
    },
    "cron",
  );

  return Response.json(result);
}
