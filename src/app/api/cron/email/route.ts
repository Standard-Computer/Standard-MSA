// Email queue sweep (SHA-2958): GET /api/cron/email, guarded by CRON_SECRET
// like every /api/cron/* route (architecture § Request surfaces).
//
// The guard is `cronGuard()` (SHA-5898 / GH #52 § 3) — one implementation
// for all four routes instead of the copy that used to live here.

import { cronGuard } from "@/lib/cron/guard";
import { processEmailQueue } from "@/lib/email/queue";

export async function GET(req: Request) {
  const refusal = cronGuard(req);
  if (refusal) return refusal;
  const result = await processEmailQueue();
  return Response.json(result);
}
