// "Should this send get a reminder right now?" (SHA-5898 / GH #52). PURE.
//
// No Prisma import, no clock of its own, no I/O: `now` is an argument. Part
// B's sweep is a thin database wrapper over this function — it loads the
// policy, the live steps, the send's trail and its ledger rows, calls
// `decideReminders`, and writes what comes back. Every rule #52 states about
// WHEN a reminder goes out is therefore testable without a database, and the
// sweep has no rule of its own to disagree with.
//
// Two properties are structural rather than tested-for:
//
//   - **Nothing is cached.** Every fact about voiding arrives as of `now`:
//     `superseded` is `isSupersededSend()` evaluated AT FIRE TIME by the
//     caller. `isSupersededSend` derives from `retiredAt`, and
//     `publishWithExclusivity` clears `retiredAt` when a retired document is
//     published again — so a dead link COMES BACK. This function therefore
//     has no "cancelled" state to get stuck in: a later step can legitimately
//     fire after an agreement is re-published, and it does, because the only
//     thing the past leaves behind is a per-step ledger row.
//
//   - **A disabled policy writes nothing.** Policy-off, send-off, no-`sent`
//     event, not-due and throttled come back as the `none` outcome, never as
//     ledger skips. Ledger rows are permanent (`@@unique([sendId, stepId])`),
//     so a skip row SPENDS that step forever. Writing them while the master
//     switch is off would mean flipping it back On found every step already
//     spent, and #52's acceptance is "flipping On resumes with all settings
//     kept".

import { isEmailShape } from "@/lib/email/address";
import type { StopMode } from "./steps";

/** Hours are the unit: #52's day offsets are 24-hour multiples, not calendar days. */
export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The minimum gap between two reminders to one person, whatever the schedule
 * says. #52: "never more than one per 24 hours".
 */
export const MIN_REMINDER_GAP_MS = DAY_MS;

/** The steps this engine reasons about: archived ones are filtered by the caller. */
export type DecidableStep = {
  readonly id: number;
  readonly dayOffset: number;
  readonly action: string;
};

/**
 * Why a due step was RESOLVED WITHOUT SENDING — a ledger row, permanent.
 *
 * A closed union with one display map below, the way SEND_STATUS_LABEL is
 * done, so the operator screens and the API cannot disagree about what a
 * stored reason means.
 *
 * `throttled` is deliberately NOT in this union; see `NoneReason`.
 */
export const SKIP_REASONS = [
  "accepted",
  "declined",
  "bounced",
  "delivery_failed",
  "superseded",
  "no_email",
  "clicked",
  "missed",
] as const;

export type SkipReason = (typeof SKIP_REASONS)[number];

export function isSkipReason(raw: unknown): raw is SkipReason {
  return typeof raw === "string" && (SKIP_REASONS as readonly string[]).includes(raw);
}

export const SKIP_REASON_LABEL: Record<SkipReason, string> = {
  accepted: "Signed",
  declined: "Declined",
  bounced: "Email bounced",
  delivery_failed: "Email could not be delivered",
  superseded: "Agreement replaced",
  no_email: "No usable email address",
  clicked: "Opened their copy",
  missed: "Missed — a later reminder went instead",
};

/**
 * Why NOTHING happens on this tick. Not a ledger row, not a decision about a
 * step: just "no reminder now", re-evaluated on the next tick.
 *
 * `throttled` lives HERE and not in `SkipReason`, and that placement is the
 * one place this module departs from the shape the card sketched — for the
 * card's own stated reason. A ledger row is permanent, so recording a due
 * step as `throttled` would SPEND it: a step that is merely too soon after
 * the last reminder would never fire at all, which is the same bug as writing
 * ledger rows while the policy is off. Throttling delays a step; it does not
 * resolve it. The label is kept so Part C can say why a due step is waiting.
 */
export const NONE_REASONS = [
  "policy_off",
  "send_off",
  "no_sent_event",
  "no_steps",
  "not_due",
  "all_steps_spent",
  "throttled",
] as const;

export type NoneReason = (typeof NONE_REASONS)[number];

export const NONE_REASON_LABEL: Record<NoneReason, string> = {
  policy_off: "Reminders are off",
  send_off: "Reminders are off for this send",
  no_sent_event: "This agreement has not been sent yet",
  no_steps: "No reminders are scheduled",
  not_due: "The next reminder is not due yet",
  all_steps_spent: "Every scheduled reminder has already been resolved",
  throttled: "A reminder went out less than 24 hours ago",
};

/** What the sweep knows about one send at fire time. */
export type DecidableSend = {
  /**
   * The first `sent` EVENT's `occurredAt` — not `Send.sentAt`.
   *
   * They normally agree (`appendSendEvent` stamps the column from the first
   * such event), but the trail is the evidence and the column is a cache, and
   * the offsets a recipient experiences have to be measured from the thing
   * that actually happened. Null means no `sent` event: nothing to remind
   * about yet.
   */
  readonly sentAt: Date | null;
  /** Every event type on the trail. Order is irrelevant here. */
  readonly eventTypes: readonly string[];
  /** Null = reminders off for this send. */
  readonly reminderEnabledAt: Date | null;
  /** This send's override; null = use the policy's. */
  readonly reminderStopMode: StopMode | null;
  readonly recipientEmail: string | null;
  /** `isSupersededSend(send)` AS OF NOW. Never a stored or cached verdict. */
  readonly superseded: boolean;
  /** An outbound row for this send is `failed` or `bounced` (see deliveryState.ts). */
  readonly deliveryFailed: boolean;
};

export type DecideInput = {
  readonly now: Date;
  readonly policy: { readonly enabled: boolean; readonly stopMode: StopMode };
  /** Live steps, archived already filtered out, ascending by dayOffset. */
  readonly steps: readonly DecidableStep[];
  readonly send: DecidableSend;
  /** Steps already resolved for this send — sent OR skipped. */
  readonly ledgerStepIds: readonly number[];
  /** When the last reminder for this send actually went out. */
  readonly lastReminderAt: Date | null;
};

export type ReminderSkip = { readonly step: DecidableStep; readonly reason: SkipReason };

export type DecideResult = {
  /** The one step to send now, or null. NEVER more than one per decision. */
  readonly send: (DecidableStep & { readonly dueAt: Date }) | null;
  /** Due steps to record as resolved-without-sending. Ledger rows. */
  readonly skips: readonly ReminderSkip[];
  /** Present only when nothing at all happens. */
  readonly reason?: NoneReason;
};

const none = (reason: NoneReason): DecideResult => ({ send: null, skips: [], reason });

/** When a step becomes due for a send first sent at `sentAt`. */
export function dueAtFor(sentAt: Date, dayOffset: number): Date {
  return new Date(sentAt.getTime() + dayOffset * DAY_MS);
}

/**
 * The stop mode in force for one send: its own override, else the policy's.
 *
 * Null on the send means "not recorded", which here resolves to the policy —
 * the same reading `origin` and the other nullable Send columns get, and the
 * reason an operator can change the install-wide rule and have it apply to
 * sends that never stated one.
 */
export function effectiveStopMode(
  send: Pick<DecidableSend, "reminderStopMode">,
  policy: { stopMode: StopMode },
): StopMode {
  return send.reminderStopMode ?? policy.stopMode;
}

/**
 * Why this send must not be reminded at all right now, or null.
 *
 * Order is precedence, and it is #52's own order: how the agreement ENDED
 * first (signed, declined), then whether the channel is broken (bounced,
 * undeliverable), then whether the link is dead (replaced), then whether
 * there is anywhere to send it, and last the stop-on-click rule. A send that
 * is both accepted and superseded records `accepted`, because that is the
 * fact an operator asking "why no reminder" needs to read.
 *
 * `opened` is NOT in the click test, deliberately and in Sean's own terms: a
 * mail client that pre-fetches the tracking pixel produces an `opened` with
 * no human behind it, so stopping on it would silently cancel the nag for
 * every recipient on such a client. `clicked` (the tracked link) and `viewed`
 * (the recipient page's own beacon) both take a person.
 */
export function blockingSkipReason(
  send: DecidableSend,
  stopMode: StopMode,
): SkipReason | null {
  const has = (type: string): boolean => send.eventTypes.includes(type);

  if (has("accepted")) return "accepted";
  if (has("declined")) return "declined";
  if (has("bounced")) return "bounced";
  if (send.deliveryFailed) return "delivery_failed";
  if (send.superseded) return "superseded";
  if (send.recipientEmail === null || !isEmailShape(send.recipientEmail.trim())) return "no_email";
  if (stopMode === "on_click" && (has("clicked") || has("viewed"))) return "clicked";
  return null;
}

/**
 * The whole decision for one send at one moment.
 *
 * The order of the gates is the specification, so it is worth reading as one:
 *
 *  1. **Master switch, then per-send switch, then "was it even sent".** All
 *     three are `none` — no ledger row, nothing spent.
 *  2. **Which steps are DUE and unspent.** Due is `now >= sentAt +
 *     dayOffset * 24h` and no ledger row for that step. Nothing due is
 *     `none`, distinguishing "not yet" from "all of them already happened"
 *     so an operator screen can say which.
 *  3. **Should this send be reminded at all?** If not, every due step is
 *     recorded skipped with that one reason. Future steps are left alone:
 *     they are re-decided when they come due, which is what lets a
 *     re-published agreement resume.
 *  4. **Throttle.** A reminder inside the last 24 hours means nothing goes
 *     out now, and — critically — nothing is spent either.
 *  5. **Catch-up.** Of the due steps, exactly the LATEST is sent and the
 *     earlier ones are recorded `missed`. A scheduler that was down for ten
 *     days therefore produces one email, not one per missed rung, and the
 *     rungs it skipped are on the record instead of silently vanishing.
 */
export function decideReminders(input: DecideInput): DecideResult {
  const { now, policy, steps, send, ledgerStepIds, lastReminderAt } = input;

  if (!policy.enabled) return none("policy_off");
  if (send.reminderEnabledAt === null) return none("send_off");
  if (send.sentAt === null) return none("no_sent_event");
  if (steps.length === 0) return none("no_steps");

  const spent = new Set(ledgerStepIds);
  const unspent = steps.filter((step) => !spent.has(step.id));
  if (unspent.length === 0) return none("all_steps_spent");

  const sentAt = send.sentAt;
  const due = unspent
    .filter((step) => now.getTime() >= dueAtFor(sentAt, step.dayOffset).getTime())
    // Ascending by due time rather than trusting the caller's order: the
    // catch-up rule picks "the latest due", and getting that wrong sends an
    // older reminder and burns the newer one as `missed`.
    .sort((a, b) => a.dayOffset - b.dayOffset);
  if (due.length === 0) return none("not_due");

  const blocking = blockingSkipReason(send, effectiveStopMode(send, policy));
  if (blocking !== null) {
    return { send: null, skips: due.map((step) => ({ step, reason: blocking })) };
  }

  if (lastReminderAt !== null && now.getTime() - lastReminderAt.getTime() < MIN_REMINDER_GAP_MS) {
    return none("throttled");
  }

  const latest = due[due.length - 1];
  return {
    send: { ...latest, dueAt: dueAtFor(sentAt, latest.dayOffset) },
    skips: due.slice(0, -1).map((step) => ({ step, reason: "missed" as const })),
  };
}
