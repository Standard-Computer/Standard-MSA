// "What do reminders do for this send?", in one cell (SHA-5999 / GH #52 § 4). PURE.
//
// #52 asks the /sends list for four readings: "Reminders on, next: day 7
// (Dec 10)" / "Reminders off" / "Stopped: clicked" / "Stopped: superseded".
// Every fact behind them already exists — `blockingSkipReason`,
// `SKIP_REASON_LABEL`, `NONE_REASON_LABEL`, `effectiveStopMode` and `dueAtFor`
// in ./decide.ts — so this module composes them and adds no rule of its own.
// If a day offset, a precedence order or a stop-mode test appears below that
// is not a call into that file, it is a bug.
//
// PURE and clock-injected for the reason the engine is: a row that reads
// "next: day 7 (Dec 10)" has to be assertable without waiting for December.
//
// ── Why this does NOT follow `decideReminders`' gate order exactly ─────────
//
// The engine evaluates `blockingSkipReason` LAST, after "is any step due",
// and that ordering is load-bearing there: a skip is a permanent ledger row
// (`@@unique([sendId, stepId])`), so the engine must not look at a step that
// is not due yet — recording it would SPEND it, and a re-published agreement
// could never resume.
//
// This function writes nothing. It is answering an operator's question, and
// the useful answer for a recipient who clicked on day 2 is "Stopped: opened
// their copy", not "next: day 3" followed by silence on day 3. So blocking is
// asked BEFORE the next-due lookup here, and that is the one place the two
// orders differ. Both are the same predicate on the same facts; only the
// moment of asking differs, and only one of them can spend anything.
//
// Superseded is therefore also evaluated AT RENDER TIME, never stored — #52's
// own rule, and the reason `DecidableSend.superseded` is a field the caller
// fills from `isSupersededSend(send)` rather than a column.

import {
  NONE_REASON_LABEL,
  SKIP_REASON_LABEL,
  blockingSkipReason,
  dueAtFor,
  effectiveStopMode,
  type DecidableSend,
  type DecidableStep,
} from "./decide";
import type { StopMode } from "./steps";

/**
 * Which of the three shapes a row is in, for the cell's ink.
 *
 * Not a colour: this module is pure and has no business knowing about
 * Tailwind. The screen maps these three to its own palette, the way
 * `DELIVERY_CLASS` maps `DeliveryState`.
 */
export type ReminderTone = "on" | "off" | "stopped";

export type ReminderIndicator = {
  /** The cell's text — one of #52's four readings. */
  label: string;
  /** The `title` attribute: why, and the full UTC timestamp where there is one. */
  title: string;
  tone: ReminderTone;
};

export type ReminderIndicatorInput = {
  readonly now: Date;
  readonly policy: { readonly enabled: boolean; readonly stopMode: StopMode };
  /** Live steps, ascending by `dayOffset`, archived ones already filtered out. */
  readonly steps: readonly DecidableStep[];
  readonly send: DecidableSend;
  /** Steps already resolved for this send — sent, skipped or claimed. */
  readonly ledgerStepIds: readonly number[];
};

/** Month names, fixed, so a cell does not change wording with the host's ICU data. */
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/**
 * `Dec 10` — #52's own form for the next-due date, in UTC.
 *
 * Deliberately short, and deliberately paired with the full ISO timestamp in
 * the cell's `title`: this sits in a table where seven other columns already
 * carry a timestamp, and the page's convention (see `utcShort` in
 * src/app/sends/page.tsx) is a short reading with the precise one on hover.
 */
export function reminderDueDay(at: Date): string {
  return `${MONTHS[at.getUTCMonth()]} ${at.getUTCDate()}`;
}

/** The repo's full timestamp convention: UTC, to the second, no locale. */
function utc(at: Date): string {
  return `${at.toISOString().replace("T", " ").slice(0, 19)} UTC`;
}

const OFF: ReminderTone = "off";

/**
 * The next rung this send has not resolved yet, or null.
 *
 * `steps` arrives ascending, and a step with a ledger row is spent whatever
 * its status — `sent`, `skipped` and the sweep's `pending` claim are all "this
 * rung is accounted for", which is exactly the set `decideReminders` treats as
 * spent. Reading only `sent` rows here would promise an operator a reminder
 * for a rung that has already been skipped.
 */
function nextUnspent(
  steps: readonly DecidableStep[],
  ledgerStepIds: readonly number[],
): DecidableStep | null {
  const spent = new Set(ledgerStepIds);
  const unspent = steps.filter((step) => !spent.has(step.id));
  if (unspent.length === 0) return null;
  return unspent.reduce((earliest, step) =>
    step.dayOffset < earliest.dayOffset ? step : earliest,
  );
}

/**
 * One send's reminder reading. See the header for the gate order and why it
 * is not quite the engine's.
 */
export function reminderIndicator(input: ReminderIndicatorInput): ReminderIndicator {
  const { policy, steps, send, ledgerStepIds } = input;

  if (!policy.enabled) {
    return {
      label: "Reminders off",
      title:
        `${NONE_REASON_LABEL.policy_off} on this install, so nothing is sent for any send. ` +
        "This send's own setting is kept — turn the master switch on under Reminders and it " +
        "resumes.",
      tone: OFF,
    };
  }

  if (send.reminderEnabledAt === null) {
    return {
      label: "Reminders off",
      title:
        `${NONE_REASON_LABEL.send_off}. Reminders are on for this install; select the row and ` +
        "use Actions → Enable reminders to turn them on here.",
      tone: OFF,
    };
  }

  if (send.sentAt === null) {
    return {
      label: "Reminders on",
      title:
        `${NONE_REASON_LABEL.no_sent_event}, and the day offsets are counted from the first ` +
        "“sent” event — so nothing is due until an email goes out.",
      tone: "on",
    };
  }

  if (steps.length === 0) {
    return {
      label: "Reminders on",
      title: `${NONE_REASON_LABEL.no_steps}. Add one under Reminders.`,
      tone: "on",
    };
  }

  // Asked here rather than after the due lookup — see the header. This is the
  // only reading that can say "Stopped: …", which is two of #52's four.
  const blocking = blockingSkipReason(send, effectiveStopMode(send, policy));
  if (blocking !== null) {
    return {
      label: `Stopped: ${SKIP_REASON_LABEL[blocking]}`,
      title:
        `No further reminder will be sent for this send: ${SKIP_REASON_LABEL[blocking]}. ` +
        "This is re-decided every time the list is loaded, so a replaced agreement that is " +
        "published again can resume on its later reminders.",
      tone: "stopped",
    };
  }

  const next = nextUnspent(steps, ledgerStepIds);
  if (next === null) {
    return {
      label: "Reminders on",
      title: `${NONE_REASON_LABEL.all_steps_spent} for this send.`,
      tone: "on",
    };
  }

  const dueAt = dueAtFor(send.sentAt, next.dayOffset);
  return {
    label: `Reminders on, next: day ${next.dayOffset} (${reminderDueDay(dueAt)})`,
    title:
      `Due ${utc(dueAt)} — day ${next.dayOffset} is ${next.dayOffset} × 24 hours after the ` +
      `first “sent” event at ${utc(send.sentAt)}. The scheduler picks it up on its next run ` +
      "after that, and the rules are re-checked then.",
    tone: "on",
  };
}
