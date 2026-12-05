// Letter status sweep (SHA-6061 / GH #54 § 3): GET /api/cron/snail-mail,
// guarded by the SHARED `cronGuard()` like every /api/cron/* route.
//
// Kept for operators who prefer an external scheduler, exactly as the
// reminders route is. The in-process timer (the "snail-mail" job in
// src/lib/scheduler/jobs.ts) calls the SAME `sweepSnailMailLetters()` this
// route does, so the two ways of running it cannot diverge — there is one
// sweep, with two doors.
//
// The tick is RECORDED, with `source: "cron"`, so the "Last ran" readout is
// truthful on an install running `DISABLE_INTERNAL_SCHEDULER=1`.

import { cronGuard } from "@/lib/cron/guard";
import { recordSchedulerTick } from "@/lib/scheduler/state";
import { sweepSnailMailLetters } from "@/lib/snailmail/sweepLetters";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const refusal = cronGuard(req);
  if (refusal) return refusal;

  const startedAt = new Date();
  const result = await sweepSnailMailLetters();
  await recordSchedulerTick(
    {
      startedAt,
      ms: Date.now() - startedAt.getTime(),
      jobs: [
        {
          name: "snail-mail",
          ok: true,
          ms: Date.now() - startedAt.getTime(),
          detail: `polled=${result.polled} updated=${result.updated} errors=${result.errors}${
            result.capHit ? " capHit=true" : ""
          }`,
        },
      ],
      outcome: "ok",
    },
    "cron",
  );

  return Response.json(result);
}
