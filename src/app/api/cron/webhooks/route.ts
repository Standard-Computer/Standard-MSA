// Webhook delivery sweep (SHA-2960): GET /api/cron/webhooks, guarded by
// CRON_SECRET like every /api/cron/* route. Attempts due deliveries with
// signed POSTs and schedules retries; see src/lib/api/webhooks.ts.
//
// The guard is `cronGuard()` (SHA-5898 / GH #52 § 3) — one implementation
// for all four routes instead of the copy that used to live here.

import { cronGuard } from "@/lib/cron/guard";
import { deliverPendingWebhooks } from "@/lib/api/webhooks";

export async function GET(req: Request) {
  const refusal = cronGuard(req);
  if (refusal) return refusal;
  const result = await deliverPendingWebhooks();
  return Response.json(result);
}
