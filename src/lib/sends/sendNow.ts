// Bulk "Send now": who gets mailed, and the loop that mails them
// (SHA-5945 / GH #51 §1).
//
// Sean: "give the option to click multiple or all then perform a bulk action
// such as 'Send Now'". The selection half of that is SHA-5908's
// `resolveSendSelection`, which every bulk action comes through. This module
// is the other half: the four extra rules that decide whether a SELECTED send
// is actually mailable, and the sequential loop that mails the ones that are.
//
// ── Eligibility is NOT the Delivery column ─────────────────────────────────
//
// The obvious implementation is `deliveryStateFor(send, outbounds).state ===
// "notSent"`, and it is wrong. That derivation tests the FAILURE branch first
// (deliveryState.ts, rung 1: "failed/bounced wins over everything"), so a
// send whose only delivery attempt was rejected reads `"failed"` and never
// `"notSent"` — and that send is exactly the one a bulk Send now exists to
// mail. Keying eligibility off the display column would silently skip every
// failed-never-sent row, which is the most useful row in the set.
//
// The `notSent` FILTER is the right semantic, and its published tooltip
// (filters.ts, read by integrators through the OpenAPI document) already says
// what it hands over: "a row here may have an attempt already in flight:
// anything acting over this set must re-check that before sending." The rules
// below are that re-check, so they ask the underlying facts directly — "is
// there a `sent` event", "is an outbound row delivered", "is an outbound row
// pending" — rather than the one combined answer the column renders. There
// are THREE of those facts and not two, which is the next section.
//
// ── Idempotency without a column ───────────────────────────────────────────
//
// GH #51 offers a `sendNowClaimedAt` column "or rely on an outbound row
// existing". This takes the second, so the lane touches no schema:
// `sendEmail()` INSERTS the EmailOutbound row before it dials anything (at
// `status: "sending"`, with a `queued` event — both `"sending"` and the
// `"queued"` a retryable failure leaves behind are `isPendingOutboundStatus`),
// so rule 3 below is a claim that already exists. What makes it a claim and
// not a stale page render is WHERE it is read: `recheckSendNow` runs
// immediately before each dispatch, inside the loop, not once up front.
//
// ── Why rule 2 reads the outbound row AS WELL AS the trail ─────────────────
//
// Because an email that HAS gone out can leave no trace on the trail, and
// durably (SHA-5956, found in review of SHA-5945). `attemptDelivery`
// (email/queue.ts) commits `status: "sent"` and its EmailDeliveryEvent in one
// atomic update, and only THEN calls `projectSignalsForOutbound` — which is
// documented never to throw and swallows every error (`catch { return 0 }`,
// projection.ts). So `status: "sent"` with no `sent` SendEvent is a reachable
// resting state, not a race:
//
//   * the process dies between the provider's ack and the projection (this
//     app's own deploy target restarts containers), or
//   * the projection write fails and is swallowed.
//
// Nothing heals it until some reader happens to project, and neither the
// confirm screen nor the list does. Worse, the row then sits in the "Not
// sent" chip — `{ events: { none: { type: "sent" } } }`, purely trail-backed
// — which is the exact filter GH #51's Acceptance drives Send now from, while
// the Delivery column reads "Sent" off the outbound row. Reading only the
// trail there means re-mailing a customer. So rule 2 asks BOTH facts, and the
// two outbound reads below are widened to carry the delivered statuses up to
// it (`CLAIMING_OUTBOUND_STATUSES`); `failed`/`bounced` stay excluded, which
// is what keeps the failed-never-sent row — the one this card exists to mail
// — eligible.
//
// ── The residual window that is left ───────────────────────────────────────
//
// What remains is the gap between the per-send re-read and `sendEmail`'s
// insert, which SQLite's single writer bounds to one statement pair; two
// concurrent actions can still both pass the re-read inside it. That window
// is one statement pair wide and a column would narrow it rather than close
// it (the claim write and the insert are still two statements), so it is
// documented rather than paid for — see the PR body. It is NOT the state
// above, which was not a race at all: that one persisted indefinitely and is
// now closed.

import { isEmailShape } from "@/lib/email/address";
import { prisma } from "@/lib/db";
import { SEND_EMAIL_KIND } from "./constants";
import {
  DELIVERED_OUTBOUND_STATUSES,
  PENDING_OUTBOUND_STATUSES,
  isDeliveredOutboundStatus,
  isPendingOutboundStatus,
} from "./deliveryState";
import type { DispatchResult } from "./msaEmail";
import { refSendId } from "./projection";
import { bulkSkipReason, type BulkSkipReason, type SelectedSend } from "./selection";
import { sendById, type SendWithTrail } from "./sends";

/**
 * The outbound statuses that make an existing row a CLAIM on a send, and so
 * the ones the two queries below read: `sent`/`complained` for rule 2 (it has
 * already gone out) and `queued`/`sending` for rule 3 (a copy is on its way).
 *
 * The statuses that are MISSING are the point — `failed` and `bounced` are
 * not claims, they are the reason to send. Narrowing in SQL rather than
 * loading every row and filtering in memory keeps the cost of the confirm
 * screen flat in the size of the selection.
 */
const CLAIMING_OUTBOUND_STATUSES = [
  ...DELIVERED_OUTBOUND_STATUSES,
  ...PENDING_OUTBOUND_STATUSES,
] as const;

/** Rule 2: the recipient has already been told. */
const ALREADY_SENT: BulkSkipReason = {
  code: "alreadySent",
  label: "Skipped: already sent",
  title:
    "An email for this send has already gone out, so bulk Send now skips it — use Resend " +
    "on the send's own page to mail it again.",
};

/** Rule 3: an attempt is in flight. The double-click / second-tab guard. */
const IN_FLIGHT: BulkSkipReason = {
  code: "inFlight",
  label: "Skipped: already queued",
  title:
    "Skipped: an email for this send is already queued. It has not gone out yet, so bulk " +
    "Send now leaves it alone rather than mailing a second copy — this is what stops a " +
    "double click, or the same action in a second tab, from double-sending. The delivery " +
    "log is on the send's own page.",
};

/** Rule 4: there is nowhere to send it. */
const NO_ADDRESS: BulkSkipReason = {
  code: "noAddress",
  label: "Skipped: no usable address",
  title:
    "This recipient's email address is not a usable address, so there is nothing for bulk " +
    "Send now to mail. Fix the address on the send's own page.",
};

/**
 * Would bulk "Send now" skip this send, and why? PURE — GH #51's eligibility,
 * in one place, in rule order.
 *
 * 1. the SELECTION's own skip (`signed`, `superseded`) — returned UNCHANGED,
 *    and tested first so this function and the row chip can never disagree
 *    about a row both of them describe. `retiredAt` and `acceptance` are
 *    deliberately not re-derived here; `bulkSkipReason` owns them.
 * 2. it has already gone out — asked of BOTH facts behind that sentence,
 *    because either one can be the only surviving record of it:
 *    a. a `sent` event on the TRAIL, which is where every email-derived
 *       event lands (projection.ts owns the only writer), and not
 *       `Send.status`, which folds clicked/viewed onto opened and would
 *       answer a different question; or
 *    b. a DELIVERED outbound row (`sent`/`complained`) whose projection
 *       never reached the trail. See the header: that state is durable, it
 *       lands squarely in the "Not sent" chip this action is driven from,
 *       and reading only (a) there re-mails a customer.
 * 3. an outbound row is PENDING. Not merged into rule 2 on purpose: rule 2 is
 *    "the recipient has it" and rule 3 is "a copy is on its way", which are
 *    different sentences to show an operator and different next actions
 *    ("use Resend" vs "wait").
 * 4. the address is not an address.
 *
 * Otherwise ELIGIBLE — including FAILED, NEVER SENT: a send with a failed or
 * bounced outbound row, no `sent` event and nothing pending is mailable, and
 * is the single most useful row a bulk Send now acts on. See the header for
 * why reading the Delivery column instead would have dropped it.
 *
 * Typed on the four things it reads so it costs no query of its own.
 */
export function sendNowSkipReason(send: {
  /** `bulkSkipReason`'s verdict for this row, already computed. */
  skip: BulkSkipReason | null;
  email: string;
  /** The send's event trail. Rule 2a asks it for a `sent`. */
  events: readonly { type: string }[];
  /**
   * This send's outbound email rows, narrowed to `CLAIMING_OUTBOUND_STATUSES`
   * by the reads that produce them. Rule 2b asks them for a delivered one and
   * rule 3 for a pending one.
   */
  outbounds: readonly { status: string }[];
}): BulkSkipReason | null {
  if (send.skip !== null) return send.skip;
  if (send.events.some((event) => event.type === "sent")) return ALREADY_SENT;
  if (send.outbounds.some((outbound) => isDeliveredOutboundStatus(outbound.status))) {
    // Delivered, but the trail never heard about it. Rule 2b — the state
    // the header describes. Ahead of rule 3 because "the recipient has it"
    // outranks "a copy is on its way" when a row is somehow both.
    return ALREADY_SENT;
  }
  if (send.outbounds.some((outbound) => isPendingOutboundStatus(outbound.status))) {
    return IN_FLIGHT;
  }
  if (!isEmailShape(send.email)) return NO_ADDRESS;
  return null;
}

/** One selected send with the bulk "Send now" verdict resolved. */
export type SendNowRow = {
  send: SelectedSend;
  /** Null to mail it. */
  skip: BulkSkipReason | null;
};

/**
 * The counts behind GH #51's confirm sentence — "2 skipped (already sent: 1,
 * superseded: 1)". PURE.
 *
 * In the order the rows were given, which is the list's own order, so the
 * breakdown reads in the order the reasons appear in the list beneath it.
 */
export function summariseSendNowSkips(
  rows: readonly SendNowRow[],
): { code: BulkSkipReason["code"]; count: number }[] {
  const counts = new Map<BulkSkipReason["code"], number>();
  for (const row of rows) {
    if (row.skip === null) continue;
    counts.set(row.skip.code, (counts.get(row.skip.code) ?? 0) + 1);
  }
  return [...counts.entries()].map(([code, count]) => ({ code, count }));
}

/** What one bulk "Send now" did. */
export type SendNowOutcome = {
  /** Mailed, as far as the provider was concerned. */
  sent: number;
  /** Not mailed: the provider refused, or the dispatch threw. */
  failed: number;
  /** Skipped by a rule above — at confirm time or at the re-read. */
  skipped: number;
};

/**
 * The operator's one-line result. PURE, so the wording is a unit test rather
 * than something only a provider can produce.
 *
 * SHORT on purpose: this travels in `?msg=`, and GH #51's per-recipient
 * detail is already a first-class column — a failed recipient reads "Delivery
 * failed" with the redacted provider reason on the list it redirects to. 200
 * lines stuffed into a query string would be both unreadable and, past a few
 * kilobytes, unroutable.
 *
 * NO SECRET can reach here: the only numbers are counts, and no provider
 * string is interpolated at all. The redacted reasons stay in `lastError`,
 * where queue.ts already redacted them against the resolved secrets.
 *
 * `ok` is "did everything the operator asked for work", so it is keyed on
 * FAILURES only. A selection whose every row was skipped did not fail — it
 * was refused per row, with each reason on the confirm screen the operator
 * just came through — so it redirects as a success carrying the sentence that
 * says nothing went out.
 */
export function sendNowSummary(outcome: SendNowOutcome): { ok: boolean; message: string } {
  const parts = [`Sent ${outcome.sent}`];
  if (outcome.skipped > 0) parts.push(`skipped ${outcome.skipped}`);
  if (outcome.failed > 0) parts.push(`${outcome.failed} failed`);
  const tail =
    outcome.sent === 0 && outcome.skipped > 0 && outcome.failed === 0
      ? " — every selected send was skipped, so no email went out."
      : ".";
  return { ok: outcome.failed === 0, message: `${parts.join(" · ")}${tail}` };
}

/**
 * The outbound rows that CLAIM one send — delivered or pending.
 *
 * `Send` has no relation to `EmailOutbound` — the join is `toAddress` plus
 * `refJson` as a JSON string (see `outboundsForSend`) — so the address
 * narrows it in SQL and `refSendId` finishes the join in memory. Narrowed to
 * `CLAIMING_OUTBOUND_STATUSES` because that is the whole set of rows rules 2b
 * and 3 can answer yes to: a failed row is not a reason to skip, it is the
 * reason to send.
 */
async function claimingOutboundsFor(send: SendWithTrail): Promise<{ status: string }[]> {
  const rows = await prisma.emailOutbound.findMany({
    where: {
      kind: SEND_EMAIL_KIND,
      toAddress: send.recipient.email,
      status: { in: [...CLAIMING_OUTBOUND_STATUSES] },
    },
    select: { refJson: true, status: true },
  });
  return rows.filter((row) => refSendId(row.refJson) === send.id).map((row) => ({ status: row.status }));
}

/**
 * Resolve a selection into "these will be sent, these are skipped and why"
 * — what the confirm screen shows, server-computed.
 *
 * TWO queries for the whole set, not two per row: the `sent` events and the
 * claiming outbound rows are each read in one go and matched back by id. Both
 * are narrowed to the facts their rules ask (see `claimingOutboundsFor`), so
 * this costs no event trail — a selection can span every page of a filter,
 * and loading each row's whole trail to answer three booleans would make the
 * confirm screen cost more memory the more rows the operator selected.
 *
 * The verdict this produces is a PREVIEW, deliberately: it is what the
 * operator is asked to confirm, and the action re-reads rules 2 and 3 per
 * send before mailing it (`recheckSendNow`). Nothing here is trusted at send
 * time.
 */
export async function planSendNow(sends: readonly SelectedSend[]): Promise<SendNowRow[]> {
  if (sends.length === 0) return [];
  const ids = sends.map((send) => send.id);
  const sentEvents = await prisma.sendEvent.findMany({
    where: { sendId: { in: ids }, type: "sent" },
    select: { sendId: true, type: true },
  });
  const claiming = await prisma.emailOutbound.findMany({
    where: {
      kind: SEND_EMAIL_KIND,
      toAddress: { in: sends.map((send) => send.email) },
      status: { in: [...CLAIMING_OUTBOUND_STATUSES] },
    },
    select: { refJson: true, status: true },
  });

  const eventsById = new Map<number, { type: string }[]>();
  for (const event of sentEvents) {
    const held = eventsById.get(event.sendId);
    if (held) held.push({ type: event.type });
    else eventsById.set(event.sendId, [{ type: event.type }]);
  }
  const outboundsById = new Map<number, { status: string }[]>();
  for (const row of claiming) {
    const id = refSendId(row.refJson);
    if (id === null) continue;
    const held = outboundsById.get(id);
    if (held) held.push({ status: row.status });
    else outboundsById.set(id, [{ status: row.status }]);
  }

  return sends.map((send) => ({
    send,
    skip: sendNowSkipReason({
      skip: send.skip,
      email: send.email,
      events: eventsById.get(send.id) ?? [],
      outbounds: outboundsById.get(send.id) ?? [],
    }),
  }));
}

/**
 * The same four rules, re-asked of one send at the moment before it is
 * mailed. The idempotency guard — see the header.
 *
 * Reads the row's CURRENT trail and CURRENT claiming outbound rows, so a send
 * mailed by another operator, another tab, or an earlier row of this very
 * batch (the same recipient can hold two sends) is skipped rather than
 * double-mailed. Running this once up front instead would make the guard only
 * as fresh as the page render, which is the thing it exists to improve on.
 */
export async function recheckSendNow(send: SendWithTrail): Promise<BulkSkipReason | null> {
  return sendNowSkipReason({
    skip: bulkSkipReason(send),
    email: send.recipient.email,
    events: send.events,
    outbounds: await claimingOutboundsFor(send),
  });
}

/**
 * Mail one send. `dispatchSend(send, mspName)` bound to the MSP's name is the
 * only implementation; the loop takes it as a parameter so a test can produce
 * the one outcome a real provider cannot be asked for on demand — a dispatch
 * that THROWS — and assert that the batch survives it.
 */
export type SendNowDispatch = (send: SendWithTrail) => Promise<DispatchResult>;

/**
 * Mail every eligible send in a plan, one at a time.
 *
 * SEQUENTIAL, never `Promise.all`: a provider rate-limits, and SQLite takes
 * one writer, so 200 concurrent dispatches would convert a slow action into a
 * failed one. There is no artificial sleep between sends — each iteration
 * already awaits a real provider round-trip, which paces the loop at the
 * provider's own latency rather than at a number picked here.
 *
 * TRY/CATCH PER RECIPIENT, which is not redundant with `dispatchSend`
 * returning failure as data: that function also calls `projectDeliverySignals`
 * and `sendById`, and a throw from either would otherwise abandon every
 * remaining recipient in the batch halfway through — the worst outcome
 * available, because the operator cannot tell which half went.
 *
 * A row skipped at confirm time is NOT re-read: it was skipped for a reason
 * that only goes one way (signed, superseded, already sent, no address) or
 * for one whose re-read can only still be true. Re-reading it could only
 * un-skip a row the operator was shown as skipped.
 */
export async function runSendNow(
  rows: readonly SendNowRow[],
  dispatch: SendNowDispatch,
): Promise<SendNowOutcome> {
  const outcome: SendNowOutcome = { sent: 0, failed: 0, skipped: 0 };
  for (const row of rows) {
    if (row.skip !== null) {
      outcome.skipped += 1;
      continue;
    }
    try {
      // Re-read, not the confirm screen's row: `dispatchSend` needs the whole
      // trail anyway, and reading it HERE is what makes the guard below a
      // claim rather than a memory of the page render.
      const send = await sendById(row.send.id);
      if (send === null) {
        // Deleted since the confirm screen. Nothing to mail and nothing to
        // report beyond the count.
        outcome.skipped += 1;
        continue;
      }
      if ((await recheckSendNow(send)) !== null) {
        outcome.skipped += 1;
        continue;
      }
      const result = await dispatch(send);
      if (result.ok) outcome.sent += 1;
      else outcome.failed += 1;
    } catch {
      // The reason is deliberately not surfaced: an exception message is the
      // one string in this lane that has never been redacted against the
      // provider secrets, and the operator's actionable copy is already the
      // list's Delivery column. The send stays unsent and the batch continues.
      outcome.failed += 1;
    }
  }
  return outcome;
}
