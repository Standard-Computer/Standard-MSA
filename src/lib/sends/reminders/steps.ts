// The reminder schedule's vocabulary and its validator (SHA-5898 / GH #52). PURE.
//
// Separated from ./policy.ts, which is `server-only` because it reads Prisma.
// Part C renders the action list and validates the step editor's input in the
// browser, and a `server-only` import reaching a client component is a build
// break — so the data and the rules live here, where both halves can have
// them, and the database accessors live there.
//
// Nothing in this file is a price, a rate or a credential.

/** When reminders stop. `on_click` is Sean's default. */
export const STOP_MODES = ["on_click", "until_signed"] as const;

export type StopMode = (typeof STOP_MODES)[number];

export function isStopMode(raw: unknown): raw is StopMode {
  return typeof raw === "string" && (STOP_MODES as readonly string[]).includes(raw);
}

/**
 * How each stop mode is WRITTEN for an operator, in Sean's plain wording.
 *
 * "clicks or opens" is deliberate in the LABEL and deliberately not what the
 * engine does: the radio has to read the way a person thinks about it, while
 * `decideReminders` stops on `clicked` or `viewed` and NOT on `opened`,
 * because some mail clients pre-fetch the tracking pixel and an `opened` from
 * one of those is not a human. The honest half of that is in the help text
 * below rather than in a label nobody would understand.
 */
export const STOP_MODE_LABEL: Record<StopMode, string> = {
  on_click: "the recipient clicks or opens the agreement",
  until_signed: "only when they sign",
};

export const STOP_MODE_HELP: Record<StopMode, string> = {
  on_click:
    "“Clicks” includes loading their copy of the agreement in a browser. An email " +
    "client that pre-loads images on its own does not count.",
  until_signed: "Reminders keep going until they accept, decline, or the agreement is replaced.",
};

/**
 * The actions a step may take, with whether each can be CHOSEN today.
 *
 * Data-driven, with a reason per disabled entry, because #52 § 4 asks for the
 * `+` menu to SHOW the snail-mail option disabled rather than hide it: an
 * operator who has not configured Stannp should learn that posting a letter
 * is a thing this tool will do, not be left wondering whether it exists.
 * Hiding it teaches nothing and invites the question again next month.
 *
 * `reason` is null exactly when `enabled` is true — the rule the validator
 * and Part C's menu both lean on, asserted in tests.
 */
export type ReminderAction = {
  readonly value: string;
  readonly label: string;
  readonly enabled: boolean;
  /** Why it cannot be chosen yet. Null when it can. */
  readonly reason: string | null;
};

export const REMINDER_ACTIONS: readonly ReminderAction[] = [
  { value: "email", label: "Email reminder", enabled: true, reason: null },
  {
    value: "letter",
    label: "Snail-mail letter",
    enabled: false,
    reason:
      "Available once Snail Mail is configured in Settings → Snail mail and letter sending " +
      "has landed.",
  },
] as const;

/** The default action, and the only enabled one today. */
export const DEFAULT_REMINDER_ACTION = "email";

export function reminderAction(value: string): ReminderAction | null {
  return REMINDER_ACTIONS.find((a) => a.value === value) ?? null;
}

/**
 * At most this many rungs (#52 § 4).
 *
 * A cap rather than a taste: every extra step is another email to somebody
 * who has already not replied, and the whole feature is "gently nag".
 */
export const MAX_REMINDER_STEPS = 10;

/** Sean's defaults: the first reminder on day 3, the second on day 7. */
export const DEFAULT_REMINDER_DAY_OFFSETS = [3, 7] as const;

/** One proposed rung, as the step editor holds it before it is saved. */
export type ProposedStep = { dayOffset: number; action: string };

export type StepListError =
  | { code: "too_many"; message: string }
  | { code: "not_integer"; index: number; message: string }
  | { code: "too_soon"; index: number; message: string }
  | { code: "not_increasing"; index: number; message: string }
  | { code: "unknown_action"; index: number; message: string }
  | { code: "disabled_action"; index: number; message: string };

/**
 * Is this proposed schedule legal?
 *
 * PURE and total: it returns every problem it found rather than throwing on
 * the first, so the editor can mark each offending row at once instead of
 * making the operator discover them one save at a time.
 *
 * STRICTLY INCREASING, not merely sorted. Two steps on the same day are two
 * emails in one minute to a person who is being asked for patience, and
 * `decideReminders`' "never two reminders in one decision" would quietly turn
 * one of them into a `missed` skip — a schedule that silently does not mean
 * what it says. Refusing it here is the honest answer.
 *
 * `dayOffset >= 1`: day 0 is the send itself, which already got an email.
 */
export function validateStepList(steps: readonly ProposedStep[]): StepListError[] {
  const errors: StepListError[] = [];

  if (steps.length > MAX_REMINDER_STEPS) {
    errors.push({
      code: "too_many",
      message: `At most ${MAX_REMINDER_STEPS} reminders. Remove ${steps.length - MAX_REMINDER_STEPS}.`,
    });
  }

  let previous: number | null = null;
  steps.forEach((step, index) => {
    const position = index + 1;
    if (!Number.isInteger(step.dayOffset)) {
      errors.push({
        code: "not_integer",
        index,
        message: `Reminder ${position}: the day must be a whole number of days.`,
      });
    } else if (step.dayOffset < 1) {
      errors.push({
        code: "too_soon",
        index,
        message: `Reminder ${position}: the earliest reminder is day 1 — day 0 is the send itself.`,
      });
    } else if (previous !== null && step.dayOffset <= previous) {
      errors.push({
        code: "not_increasing",
        index,
        message: `Reminder ${position}: day ${step.dayOffset} must come after day ${previous}.`,
      });
    }
    // Only a usable offset becomes the baseline for the next comparison, so
    // one bad row reports once instead of cascading onto every row after it.
    if (Number.isInteger(step.dayOffset) && step.dayOffset >= 1) previous = step.dayOffset;

    const action = reminderAction(step.action);
    if (!action) {
      errors.push({
        code: "unknown_action",
        index,
        message: `Reminder ${position}: “${step.action}” is not a reminder action.`,
      });
    } else if (!action.enabled) {
      errors.push({
        code: "disabled_action",
        index,
        message: `Reminder ${position}: ${action.label} cannot be used yet. ${action.reason}`,
      });
    }
  });

  return errors;
}
