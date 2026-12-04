// "Has this actually gone out?" — the derived delivery column (SHA-5893 / GH #50). PURE.
//
// The bug Sean hit: an unsent send reads Status "Created" with a dash under
// every stage, and so does a send whose email failed five attempts ago, and
// so does one sitting in the queue. One appearance, three completely
// different things to do about it — which is the most likely reason his API
// sends looked hidden.
//
// This is a DISPLAY derivation and nothing else. `Send.status`,
// `advanceStatus`, `EVENT_STATUS` and the SendEvent vocabulary are untouched:
// that column is a monotonic cache of the append-only trail with no rung for
// a channel state, and projection.ts explains at length why `queued` and
// `failed` deliberately never became send events. So the facts are read
// where they live — the trail for "did it go", the EmailOutbound row for
// "what did the channel do" — and combined here, on render.
//
// There is no FK from Send to EmailOutbound (the join is `toAddress` plus
// `refJson` as a string, see `outboundsForSend`), which is why the outbound
// rows arrive as an argument rather than being read off the send.

/** The EmailOutbound facts this derivation reads. */
export type OutboundSummary = {
  /** queued|sending|sent|failed|bounced|complained */
  status: string;
  /** Always redacted before storage (see queue.ts recordFailure). */
  lastError: string | null;
};

/**
 * Outbound statuses that mean the email did not arrive.
 *
 * The ONE list behind both this column and the "Delivery failed" filter, so
 * a row cannot read "Delivery failed" and then be absent from the chip that
 * claims to collect exactly those rows.
 *
 * `complained` is absent on purpose: a spam complaint means the message DID
 * arrive and the recipient disliked it, which is not a delivery problem to
 * retry.
 */
export const FAILED_OUTBOUND_STATUSES = ["failed", "bounced"] as const;

/** Outbound statuses that mean the email is still on its way out. */
export const PENDING_OUTBOUND_STATUSES = ["queued", "sending"] as const;

/**
 * Outbound statuses that mean the provider ACCEPTED the message — it went to
 * the recipient, whatever happened after that.
 *
 * `complained` belongs here for the same reason it is absent from
 * FAILED_OUTBOUND_STATUSES above: a spam complaint means the message DID
 * arrive. So these three lists partition the status vocabulary at the top of
 * this file — pending, failed, delivered — with no status in two of them and
 * none in none of them (asserted in tests/sends/send-now.test.ts).
 *
 * `deliveryStateFor` below does NOT read this list, and that is deliberate:
 * its `sent` rung is the TRAIL, because the column has to agree with the
 * "Sent" / "Not sent" chips, which filter the trail in SQL. This list answers
 * the other question — "has an email for this send already gone out,
 * whatever the trail says" — which is the one an action about to mail
 * somebody has to ask, because the trail is a PROJECTION of these rows and
 * can lag them or lose a write (see sendNow.ts).
 */
export const DELIVERED_OUTBOUND_STATUSES = ["sent", "complained"] as const;

export function isFailedOutboundStatus(status: string): boolean {
  return (FAILED_OUTBOUND_STATUSES as readonly string[]).includes(status);
}

export function isPendingOutboundStatus(status: string): boolean {
  return (PENDING_OUTBOUND_STATUSES as readonly string[]).includes(status);
}

export function isDeliveredOutboundStatus(status: string): boolean {
  return (DELIVERED_OUTBOUND_STATUSES as readonly string[]).includes(status);
}

export type DeliveryState = "failed" | "sent" | "queued" | "notSent";

export type DeliveryDisplay = {
  state: DeliveryState;
  label: string;
  /** The redacted provider reason, for a failure only. Never un-redacted. */
  detail: string | null;
};

export const DELIVERY_STATE_LABEL: Record<DeliveryState, string> = {
  failed: "Delivery failed",
  sent: "Sent",
  queued: "Queued",
  notSent: "Not sent",
};

/**
 * What this send's email actually did, from the trail and its outbound rows.
 *
 * Precedence, and each rung is a decision rather than a fallthrough:
 *
 * 1. **failed/bounced wins over everything**, including a `sent` event. A
 *    send whose first attempt went out and whose re-send bounced is a send
 *    an operator has to act on, and burying that under "Sent" is the exact
 *    class of bug this column exists to remove.
 * 2. **a `sent` event** is the positive answer. Read from the trail and not
 *    from `Send.status`, which folds clicked/viewed onto opened and would
 *    answer a different question.
 * 3. **queued/sending** — the mail exists and has not gone yet. Distinct
 *    from "Not sent" because the operator's next move is "wait", not "send".
 * 4. **Not sent** — no `sent` event and no outbound row at all. The state
 *    `POST /api/v1/sends` with `"deliver": false` lands in, and the one the
 *    list could not previously express.
 *
 * `detail` carries `lastError` verbatim, which queue.ts has ALREADY redacted
 * against the resolved provider secrets before storing. Nothing here
 * un-redacts it and nothing here re-redacts it: a second redaction pass over
 * a stored string without the secrets in hand cannot improve on the first and
 * would only make the UI's wording diverge from Settings → Email, which
 * renders the same column.
 */
export function deliveryStateFor(
  send: { events: readonly { type: string }[] },
  outbounds: readonly OutboundSummary[],
): DeliveryDisplay {
  const failure = outbounds.find((o) => isFailedOutboundStatus(o.status));
  if (failure) {
    return { state: "failed", label: DELIVERY_STATE_LABEL.failed, detail: failure.lastError };
  }
  if (send.events.some((e) => e.type === "sent")) {
    return { state: "sent", label: DELIVERY_STATE_LABEL.sent, detail: null };
  }
  if (outbounds.some((o) => isPendingOutboundStatus(o.status))) {
    return { state: "queued", label: DELIVERY_STATE_LABEL.queued, detail: null };
  }
  return { state: "notSent", label: DELIVERY_STATE_LABEL.notSent, detail: null };
}
