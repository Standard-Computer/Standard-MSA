// The jobs the in-process scheduler runs (SHA-5898 / GH #52 § 3).
//
// EXACTLY the functions the cron routes call, by design: an install on the
// internal timer and an install on external cron must do the same work, or
// the one nobody tests is the one that silently diverges.
//
//   processEmailQueue      <- GET /api/cron/email
//   deliverPendingWebhooks <- GET /api/cron/webhooks
//   sweepReminders         <- GET /api/cron/reminders (new in Part B)
//   sweepSnailMailLetters  <- GET /api/cron/snail-mail (SHA-6061 / GH #54)
//
// `/api/cron/liveness` is deliberately NOT here. It needs the request's own
// origin (`req.nextUrl.origin`) to build the probe target and to decide what
// "this install" means, which a timer with no request does not have — and
// its tick also writes a SiteCheck row and may email an alert, so guessing
// an origin would put a wrong URL in an operator's alert. Liveness stays an
// external-cron job and the docs say so.
//
// SEPARATE FILE from scheduler.ts so that file stays pure and testable: this
// one is where Prisma, email and the sweep get imported.

import { deliverPendingWebhooks } from "@/lib/api/webhooks";
import { processEmailQueue } from "@/lib/email/queue";
import { sweepReminders } from "@/lib/sends/reminders/sweep";
import { sweepSnailMailLetters } from "@/lib/snailmail/sweepLetters";
import type { SchedulerJob } from "./scheduler";

/** Stable job names; they appear verbatim in the operator's "Last ran" line. */
export const JOB_NAMES = ["email", "webhooks", "reminders", "snail-mail"] as const;

export function schedulerJobs(): SchedulerJob[] {
  return [
    { name: "email", run: () => processEmailQueue() },
    { name: "webhooks", run: () => deliverPendingWebhooks() },
    { name: "reminders", run: () => sweepReminders() },
    { name: "snail-mail", run: () => sweepSnailMailLetters() },
  ];
}
