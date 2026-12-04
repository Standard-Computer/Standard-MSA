import type { NextRequest } from "next/server";
import { cronGuard } from "@/lib/cron/guard";
import { prisma } from "@/lib/db";
import { legalSettings } from "@/lib/legal/settings";
import { getAlertSender } from "@/lib/liveness/delivery";
import { runLivenessTick, type MonitorSnapshot } from "@/lib/liveness/liveness";
import { purgeCutoff } from "@/lib/visits/visits";

// The liveness cron tick (SHA-2957). Architecture § Operations: scheduled
// work is `GET /api/cron/*` guarded by CRON_SECRET — the operator points
// their own cron/systemd timer/Docker sidecar at it (README § Liveness
// monitor documents the one-liner). Each tick also runs the visitor-log
// retention purge, so an install with the monitor off still honours its
// configured retention as long as any cron is wired.
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  // The guard is `cronGuard()` (SHA-5898 / GH #52 § 3), shared with the other
  // three cron routes. Two things about this route changed in that
  // extraction, both deliberate:
  //
  //   - An unset CRON_SECRET now answers 503 "cron routes are disabled"
  //     rather than 401. It is the same mistake the other routes already
  //     reported that way, and 401 had this route's own cron retrying
  //     forever against a door that was never going to open.
  //   - The comparison is constant-time. It used to be `===`.
  //
  // `?secret=` survives, because README § Liveness monitor documents the
  // one-liner that way and crontabs are already written against it — now
  // compared in constant time like the header form.
  const refusal = cronGuard(req, { allowQueryParamSecret: true });
  if (refusal) return refusal;

  const settings = await legalSettings();

  // Retention purge first: it must run whether or not the monitor is on.
  const cutoff = purgeCutoff(settings.visitRetentionDays, new Date());
  const purged = await prisma.legalVisit.deleteMany({
    where: { occurredAt: { lt: cutoff } },
  });

  if (!settings.monitorEnabled || !settings.monitorUrl) {
    return Response.json({ monitor: "disabled", purgedVisits: purged.count });
  }

  const prevRow = await prisma.monitorState.findFirst({ orderBy: { id: "asc" } });
  const prev: MonitorSnapshot = {
    status: prevRow?.status ?? "unknown",
    consecutiveFailures: prevRow?.consecutiveFailures ?? 0,
    downSince: prevRow?.downSince ?? null,
    lastAlertAt: prevRow?.lastAlertAt ?? null,
    lastRecoveryAt: prevRow?.lastRecoveryAt ?? null,
  };

  const identity = await prisma.mspIdentity.findFirst({ orderBy: { id: "asc" } });
  const run = await runLivenessTick(settings.monitorUrl, req.nextUrl.origin, prev, {
    fetchImpl: fetch,
    sender: await getAlertSender(),
    alertTo: identity?.email ?? null,
    now: () => new Date(),
  });

  const now = new Date();
  const stateData = {
    status: run.state.status,
    consecutiveFailures: run.state.consecutiveFailures,
    downSince: run.state.downSince,
    lastAlertAt: run.state.lastAlertAt,
    lastRecoveryAt: run.state.lastRecoveryAt,
    lastCheckedAt: now,
    lastDetail: run.probe.detail.slice(0, 500),
  };
  if (prevRow) {
    await prisma.monitorState.update({ where: { id: prevRow.id }, data: stateData });
  } else {
    await prisma.monitorState.create({ data: stateData });
  }

  await prisma.siteCheck.create({
    data: {
      targetUrl: settings.monitorUrl,
      ok: run.probe.ok,
      statusCode: run.probe.statusCode,
      detail:
        run.action === null
          ? run.probe.detail.slice(0, 500)
          : `${run.probe.detail.slice(0, 400)} [${run.action}${run.emailed ? ", emailed" : run.emailError ? `, ${run.emailError}` : ""}]`,
      alerted: run.action !== null && run.emailed,
    },
  });

  return Response.json({
    monitor: run.state.status,
    detail: run.probe.detail,
    action: run.action,
    emailed: run.emailed,
    emailError: run.emailError,
    purgedVisits: purged.count,
  });
}
