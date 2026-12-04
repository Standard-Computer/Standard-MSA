// Email signals -> send lifecycle (SHA-2959).
//
// SHA-2958 already landed the whole outbound tracking channel: the open
// pixel, the click wrapper, provider webhooks, and `EmailDeliveryEvent` as
// an append-only log with replay dedup. This lane does NOT rebuild any of
// that. It projects those signals onto the send they belong to, so the
// operator funnel and the acceptance evidence read from one trail.
//
// The join is `EmailOutbound.refJson.sendId`, which `sendEmail()` already
// persists for us — no schema change, and the link survives a send whose
// first delivery attempt failed and was retried by the queue hours later.
//
// WHICH KINDS project (SHA-5898 / GH #52). Every email that is ABOUT a send
// projects onto it: the first email and now a reminder — `PROJECTED_SEND_KINDS`
// in ./constants, shared by all three kind filters below. A reminder sent
// under a kind this module ignored would produce no `delivered` / `opened` /
// `clicked` events at all, which would silently break "stop reminding once
// the recipient clicks" — the reminder that worked would look unread. The
// projected event's meta carries `emailKind`, so the two are still told apart
// on the trail rather than merged into one indistinguishable stream.

import { prisma } from "@/lib/db";
import { refNumber } from "@/lib/email/ref";
import { serializeByKey } from "@/lib/serialize";
import { PROJECTED_SEND_KINDS, isProjectedSendKind } from "./constants";
import type { SendEventType } from "./lifecycle";
import { appendSendEvent, sendById, type SendWithTrail } from "./sends";

/**
 * Delivery-event types that mean something in the SEND vocabulary.
 *
 * `queued`, `failed` and `complained` are deliberately absent. They are
 * facts about the email CHANNEL, not about the agreement's life, and the
 * send status column has no rung for them — inventing one would put values
 * in that column no other reader of this schema expects. They stay visible:
 * the send detail screen renders the outbound row's own status and last
 * error next to the trail, so nothing is hidden, only kept in its own log.
 */
const PROJECTED_TYPES: Record<string, SendEventType> = {
  sent: "sent",
  delivered: "delivered",
  opened: "opened",
  clicked: "clicked",
  bounced: "bounced",
};

/** `{"sendId":12}` -> 12. Anything else -> null. */
export function refSendId(refJson: string): number | null {
  return refNumber(refJson, "sendId");
}

/** The EmailDeliveryEvent id a projected SendEvent came from, if it was one. */
export function projectedFrom(metaJson: string): number | null {
  return refNumber(metaJson, "deliveryEventId");
}

function metaRecord(json: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * Project every not-yet-projected delivery signal for one send.
 *
 * IDEMPOTENT, which is the whole design constraint: this runs on every
 * operator page load, so it must be safe to call a hundred times. Each
 * projected SendEvent carries its source `deliveryEventId` in meta, and that
 * is the dedup key — not a timestamp or a type, both of which legitimately
 * repeat (a recipient opening the same email three times is three opens).
 *
 * Idempotent across CONCURRENT calls too, which "check the trail, then
 * insert" is not on its own: two operator tabs loading the same send at once
 * both see an empty projection and both write it. There is no DB constraint
 * to lean on (an append-only event log has no natural unique key) and adding
 * one is a schema change, so the check and the writes share one critical
 * section per send — and the dedup set is read from the database inside it
 * rather than from the caller's snapshot.
 *
 * Returns how many events it appended, so a caller can decide to re-read.
 */
export async function projectDeliverySignals(send: SendWithTrail): Promise<number> {
  return serializeByKey(`send-projection:${send.id}`, () => projectUnguarded(send));
}

/**
 * Project for a whole list of sends — the operator list screen (SHA-4500),
 * which shows Received / Opened / Clicked per recipient and so needs the
 * same trail the detail screen needs.
 *
 * One query decides which of these sends have any outbound email at all, and
 * only those pay for a projection pass. That matters because the alternative
 * is three queries per row on a screen that renders every send: a fresh
 * install with twenty sends and no mail configured would do sixty pointless
 * round trips per page load, and here it does one.
 *
 * Sequential, not `Promise.all`: these are independent sends, so there is no
 * correctness reason to serialise them, but a list of a thousand sends
 * firing a thousand concurrent projections at once would exhaust the
 * connection pool — and the page is `force-dynamic`, so that is per request.
 *
 * Returns how many events were appended across all of them.
 */
export async function projectDeliverySignalsForSends(
  sends: readonly SendWithTrail[],
): Promise<number> {
  if (sends.length === 0) return 0;

  const outbounds = await prisma.emailOutbound.findMany({
    where: {
      toAddress: { in: sends.map((s) => s.recipient.email) },
      kind: { in: [...PROJECTED_SEND_KINDS] },
    },
    select: { refJson: true },
  });
  const withMail = new Set<number>();
  for (const outbound of outbounds) {
    const id = refSendId(outbound.refJson);
    if (id !== null) withMail.add(id);
  }

  let projected = 0;
  for (const send of sends) {
    if (!withMail.has(send.id)) continue;
    projected += await projectDeliverySignals(send);
  }
  return projected;
}

async function projectUnguarded(send: SendWithTrail): Promise<number> {
  const outbounds = await prisma.emailOutbound.findMany({
    where: { toAddress: send.recipient.email, kind: { in: [...PROJECTED_SEND_KINDS] } },
    include: { events: { orderBy: { occurredAt: "asc" } } },
  });
  const mine = outbounds.filter((o) => refSendId(o.refJson) === send.id);
  if (mine.length === 0) return 0;

  // Re-read rather than trusting `send.events`: the operator screens hand us
  // a send they loaded earlier in the request, and a snapshot taken before
  // another request's projection committed would re-project all of it.
  const trail = await prisma.sendEvent.findMany({
    where: { sendId: send.id },
    select: { metaJson: true },
  });
  const alreadyProjected = new Set<number>();
  for (const event of trail) {
    const id = projectedFrom(event.metaJson);
    if (id !== null) alreadyProjected.add(id);
  }

  let projected = 0;
  for (const outbound of mine) {
    for (const event of outbound.events) {
      const type = PROJECTED_TYPES[event.type];
      if (!type || alreadyProjected.has(event.id)) continue;
      const meta = metaRecord(event.metaJson);
      const userAgent = typeof meta.userAgent === "string" ? meta.userAgent : null;
      await appendSendEvent(send.id, {
        type,
        occurredAt: event.occurredAt,
        userAgent,
        meta: {
          ...meta,
          deliveryEventId: event.id,
          outboundId: outbound.id,
          deliverySource: event.source,
          // WHICH email produced this signal (SHA-5898 / GH #52). Both the
          // first email and a reminder project into the same trail, and the
          // events are indistinguishable without it — an operator reading
          // "clicked" needs to know whether the nag worked or the original
          // did.
          //
          // Written for EVERY kind, not only reminders, so the tag is never
          // the absence of itself: "no emailKind" has to keep meaning "an
          // event projected before this key existed", not "the first email".
          //
          // Named `emailKind` rather than `source` because `deliverySource`
          // on the line above already answers a different question (app |
          // webhook | pixel | click), and two keys a reader has to tell apart
          // by memory is how one of them gets read as the other.
          emailKind: outbound.kind,
        },
      });
      alreadyProjected.add(event.id);
      projected += 1;
    }
  }
  return projected;
}

/**
 * Project onto the send behind ONE outbound row — called where delivery
 * signals are BORN (SHA-5893 / GH #50).
 *
 * Why this exists. Until now the only projectors were two operator screens,
 * so a delivery signal reached a send's trail when somebody happened to look
 * at it. The send list now filters and counts IN SQL, and those filters read
 * the trail — so a signal that is still sitting unprojected in
 * `EmailDeliveryEvent` would put its send in the "Not opened" bucket while
 * the open sits in the log. Projecting at creation closes that at the source:
 * by the time any query can ask, the fact is on the trail.
 *
 * Every creator of an `EmailDeliveryEvent` calls this: `ingestWebhook`, the
 * queue's `attemptDelivery`, the open pixel and the click redirect.
 * `projectDeliverySignals` is idempotent and serialised per send, so calling
 * it from four places — plus the list's backstop — is safe by construction.
 *
 * NEVER THROWS, and that is load-bearing rather than defensive habit. Two of
 * the four callers are recipient-facing (the pixel, which must return the
 * gif, and the click redirect, which must reach the recipient's destination),
 * and in every caller the delivery event is ALREADY COMMITTED before this
 * runs — this only derives from it. So a failure here costs a derived row
 * that the next list render projects anyway, while letting it escape would
 * cost a recipient their redirect. The signal is never lost; only its
 * projection is delayed to the next reader.
 */
export async function projectSignalsForOutbound(outbound: {
  refJson: string;
  kind: string;
}): Promise<number> {
  if (!isProjectedSendKind(outbound.kind)) return 0;
  const sendId = refSendId(outbound.refJson);
  if (sendId === null) return 0;
  try {
    const send = await sendById(sendId);
    return send === null ? 0 : await projectDeliverySignals(send);
  } catch {
    return 0;
  }
}

/** The outbound rows behind one send — the delivery log the detail screen shows. */
export async function outboundsForSend(send: SendWithTrail) {
  const outbounds = await prisma.emailOutbound.findMany({
    where: { toAddress: send.recipient.email },
    orderBy: { createdAt: "desc" },
  });
  return outbounds.filter((o) => refSendId(o.refJson) === send.id);
}
