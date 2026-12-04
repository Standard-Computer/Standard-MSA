// Next's `register()` hook — where the in-process scheduler starts
// (SHA-5898 / GH #52 § 3). There was no instrumentation.ts before this lane.
//
// THE WHOLE POINT. Nothing in this repo ran the `/api/cron/*` routes:
// `docker-compose.yml` has no scheduler, `docs/RAILWAY-TEMPLATE.md` has no
// cron service, and the image just runs `node server.js`. So on a one-click
// Railway install the email retry queue, the webhook deliveries and (now)
// the reminder sweep never fired unless the operator wired an external cron
// by hand. #52 says reminders cannot work on that install without a
// scheduler, so this delivers one — and it starts the other two sweeps on
// those installs for the first time as a side effect, which the PR says out
// loud because operators will start receiving retries and webhooks they have
// been silently missing.
//
// TWO GUARDS, both load-bearing:
//
//   1. **`NEXT_RUNTIME === "nodejs"` only.** `register()` also runs in the
//      edge runtime, where `setInterval`-driven Prisma work has no business
//      existing, and during the build. A timer started at build time would
//      run sweeps against whatever DATABASE_URL the builder happened to
//      have.
//   2. **The import is DYNAMIC and inside the guard.** A static import would
//      pull Prisma, the email stack and the reminder sweep into every
//      runtime that merely loads this module, including edge — which is a
//      build break, not a runtime one. Nothing is imported at all unless we
//      are about to use it.
//
// Safe as an in-process timer because `railway.json` pins
// `"numReplicas": 1`. Two replicas would each run their own, and while the
// reminder ledger's unique index would still refuse a second email per step,
// the sweeps would contend for SQLite's single writer.

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { startInternalScheduler } = await import("@/lib/scheduler/start");
  const { SCHEDULER_DISABLE_ENV, SCHEDULER_INTERVAL_MS } = await import(
    "@/lib/scheduler/scheduler"
  );

  const outcome = startInternalScheduler();
  // One honest line at boot, because the failure this feature has to avoid
  // is being invisibly dead. An operator grepping their logs for why
  // reminders are not going out finds an answer either way.
  if (outcome === "disabled") {
    console.info(`[scheduler] off: ${SCHEDULER_DISABLE_ENV}=1 (external cron expected)`);
    return;
  }
  if (outcome === "started") {
    console.info(
      `[scheduler] on: email queue, webhook deliveries and reminder sweep every ${
        SCHEDULER_INTERVAL_MS / 60000
      } minutes`,
    );
  }
}
