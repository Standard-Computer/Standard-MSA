// Provider webhook ingestion (SHA-2958): normalise provider signals into the
// append-only EmailDeliveryEvent log and roll terminal states (bounce,
// complaint) onto the outbound row so other modules can read them.

import { timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/db";
import { projectSignalsForOutbound } from "@/lib/sends/projection";
import { getProvider } from "./registry";
import type { DeliveryEvent, ResolvedEmailConfig } from "./types";

export type WebhookIngestResult =
  | { ok: true; ingested: number }
  | { ok: false; status: number; error: string };

/**
 * Authenticity gate. At least one mechanism must be configured — an
 * unverifiable webhook endpoint is rejected loudly, never silently ingested:
 * - EMAIL_WEBHOOK_SECRET: shared secret the provider is given in the webhook
 *   URL (?key=...); compared constant-time. Works for every provider.
 * - SendGrid signed webhook: ECDSA signature verified in the adapter when
 *   SENDGRID_WEBHOOK_PUBLIC_KEY is set.
 */
export function isWebhookAuthorized(
  providerSlug: string,
  suppliedKey: string | null,
  config: ResolvedEmailConfig,
): boolean {
  const secret = config.secrets.webhookSecret;
  if (secret) {
    if (!suppliedKey) return false;
    const a = Buffer.from(suppliedKey);
    const b = Buffer.from(secret);
    return a.length === b.length && timingSafeEqual(a, b);
  }
  // No shared secret: only a provider that verifies its own signature may pass.
  return providerSlug === "sendgrid" && Boolean(config.secrets.sendgridWebhookPublicKey);
}

export async function ingestWebhook(
  providerSlug: string,
  body: string,
  headers: Record<string, string>,
  config: ResolvedEmailConfig,
): Promise<WebhookIngestResult> {
  const provider = getProvider(providerSlug);
  if (!provider?.parseWebhook) {
    return { ok: false, status: 404, error: `No webhook support for provider "${providerSlug}".` };
  }
  const events = provider.parseWebhook(body, headers, config);
  if (events === null) {
    return { ok: false, status: 403, error: "Webhook payload failed verification or parsing." };
  }
  let ingested = 0;
  for (const event of events) {
    if (await recordEvent(event)) ingested += 1;
  }
  return { ok: true, ingested };
}

const TERMINAL_STATUS: Partial<Record<DeliveryEvent["type"], string>> = {
  bounced: "bounced",
  complained: "complained",
};

async function recordEvent(event: DeliveryEvent): Promise<boolean> {
  const outbound = event.outboundId
    ? await prisma.emailOutbound.findUnique({ where: { id: event.outboundId } })
    : event.providerMessageId
      ? await prisma.emailOutbound.findFirst({ where: { providerMessageId: event.providerMessageId } })
      : null;
  if (!outbound) return false; // signal for a message we did not send — drop

  // Replay dedup: providers retry webhooks on timeout, so an exact duplicate
  // (same outbound, type and provider-supplied occurredAt) is acknowledged
  // but not re-recorded — it would inflate open/click counts and re-stamp a
  // terminal status onto a row that was legitimately re-sent since.
  if (event.occurredAt) {
    const duplicate = await prisma.emailDeliveryEvent.findFirst({
      where: {
        outboundId: outbound.id,
        type: event.type,
        source: "webhook",
        occurredAt: event.occurredAt,
      },
    });
    if (duplicate) return false;
  }

  await prisma.emailDeliveryEvent.create({
    data: {
      outboundId: outbound.id,
      type: event.type,
      source: "webhook",
      occurredAt: event.occurredAt ?? new Date(),
      metaJson: JSON.stringify(event.meta ?? {}),
    },
  });
  const status = TERMINAL_STATUS[event.type];
  if (status) {
    await prisma.emailOutbound.update({ where: { id: outbound.id }, data: { status } });
  }
  // Onto the send's trail now, not when an operator next opens a screen
  // (SHA-5893 / GH #50). The send list filters and counts IN SQL over that
  // trail, so a delivered / opened / clicked / bounced signal left
  // unprojected is a send sitting in the wrong bucket. Idempotent,
  // serialised per send, and a no-op for mail that is not an MSA send.
  await projectSignalsForOutbound(outbound);
  return true;
}
