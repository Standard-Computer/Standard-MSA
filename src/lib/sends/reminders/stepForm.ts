// The step editor's wire contract and its one parser (SHA-5999 / GH #52 § 4). PURE.
//
// Three things have to agree about the Reminder schedule form: the page that
// renders the rows, the server action that receives them, and the tests that
// drive it. The names live here for the reason src/lib/sends/selectionForm.ts
// exists — ./policy.ts is `server-only`, so the names cannot live beside
// `saveReminderSteps`.
//
// NO VALIDATION HAPPENS HERE. `validateStepList` in ./steps.ts owns every
// rule about a schedule (increasing, >= 1, max 10, action enabled) and the
// action renders what it returns. What this file does is the one thing that
// function cannot: turn two parallel arrays of form strings into the
// `ProposedStep[]` it takes, without inventing a verdict on the way.
//
// The two decisions it does make, and why each is not a validation:
//
//   - A BLANK day is DROPPED, row and all. A form field an operator never
//     filled is not a schedule they proposed; refusing it would make the
//     screen unusable the moment a blank row appears for any reason.
//   - A NON-NUMERIC day becomes `NaN`, which is deliberate rather than
//     dropped: `validateStepList` answers `not_integer` for it, in the
//     operator's own words, and silently discarding "tjree" would save a
//     schedule that was not the one typed. `Number("")` is 0 and would be
//     reported as `too_soon` ("day 0 is the send itself"), which is a
//     confusing thing to say about an empty box — hence the explicit regex
//     rather than a bare `Number()`.

import {
  DEFAULT_REMINDER_ACTION,
  DEFAULT_REMINDER_DAY_OFFSETS,
  type ProposedStep,
} from "./steps";

/** The day input's name, one per row. */
export const STEP_DAY_PARAM = "day";

/** The action select's name, one per row, index-aligned with the days. */
export const STEP_ACTION_PARAM = "action";

/**
 * Which operation the submit button asked for.
 *
 * One form, three buttons, the same shape `/sends`' selection form uses for
 * its two destinations: every button posts the WHOLE row set, so an operator's
 * in-progress edits are saved by "+ Add reminder" and by "Remove" rather than
 * thrown away. That is also what makes the editor work with JavaScript off —
 * there is no client-side row state to lose.
 */
export const STEP_INTENT_PARAM = "intent";

export const STEP_INTENTS = ["save", "add"] as const;

export type StepIntent = (typeof STEP_INTENTS)[number];

export function isStepIntent(raw: unknown): raw is StepIntent {
  return typeof raw === "string" && (STEP_INTENTS as readonly string[]).includes(raw);
}

/**
 * The Remove button's name; its value is the 0-based row index.
 *
 * "Remove" is NOT a third `STEP_INTENTS` value, and that is forced rather than
 * chosen: a submit button carries exactly ONE name/value pair, and for this
 * button the pair that has to travel is WHICH ROW. So the presence of this
 * field is the intent, and the action reads it before it looks at
 * `STEP_INTENT_PARAM` at all.
 */
export const STEP_REMOVE_PARAM = "removeIndex";

/**
 * The gap a new rung is placed after the last one, in days.
 *
 * Sean's own interval — his defaults are day 3 and day 7 — chosen because the
 * `+` button has to produce a schedule that VALIDATES: `validateStepList`
 * requires strictly increasing offsets, so a new rung on the same day as the
 * last would be refused and the button would appear broken. The operator then
 * edits the day to whatever they meant and saves; the button's job is to give
 * them a row to edit, not to guess the answer.
 */
export const REMINDER_STEP_GAP_DAYS = 4;

/**
 * Where `+ Add reminder` puts the first rung of an empty schedule.
 *
 * Sean's own first default, READ OUT of it rather than retyped, so an
 * operator who cleared the list and pressed `+` lands back on day 3 — and a
 * change to his defaults moves this with them.
 */
export const FIRST_ADDED_DAY = DEFAULT_REMINDER_DAY_OFFSETS[0];

/**
 * Rows as the form submitted them. Pairs by INDEX, which is what the two
 * same-named input sets guarantee: a browser submits them in document order.
 *
 * An action missing for a day (a hand-made post, or a row whose select was
 * removed) falls back to the default action rather than to the empty string,
 * because `""` is not in `REMINDER_ACTIONS` and would be reported as
 * `unknown_action: “”` — a refusal about a field the operator never saw.
 */
export function parseProposedSteps(
  days: readonly string[],
  actions: readonly string[],
): ProposedStep[] {
  const steps: ProposedStep[] = [];
  days.forEach((raw, index) => {
    const day = raw.trim();
    if (day === "") return;
    steps.push({
      dayOffset: /^-?\d+$/.test(day) ? Number(day) : Number.NaN,
      action: (actions[index] ?? "").trim() || DEFAULT_REMINDER_ACTION,
    });
  });
  return steps;
}

/**
 * The same rows with one index removed. Out-of-range is a NO-OP, not a throw:
 * the index comes off a button in a page that may have been rendered before
 * another tab removed a rung, and the honest answer to "remove row 4 of 3" is
 * to save the three that are there.
 */
export function withStepRemoved(
  steps: readonly ProposedStep[],
  index: number,
): ProposedStep[] {
  if (!Number.isInteger(index) || index < 0 || index >= steps.length) return [...steps];
  return steps.filter((_, at) => at !== index);
}

/**
 * The same rows with one more rung appended, `REMINDER_STEP_GAP_DAYS` after
 * the latest valid offset — or at the first default when there is none.
 *
 * Reads the LARGEST usable offset rather than the last row's, so pressing `+`
 * on a list whose rows are out of order still produces an increasing
 * schedule; if nothing in the list is usable, the new rung does not try to
 * repair it and `validateStepList` reports the real problem.
 */
export function withStepAdded(steps: readonly ProposedStep[]): ProposedStep[] {
  const usable = steps
    .map((step) => step.dayOffset)
    .filter((day) => Number.isInteger(day) && day >= 1);
  const dayOffset =
    usable.length === 0
      ? FIRST_ADDED_DAY
      : Math.max(...usable) + REMINDER_STEP_GAP_DAYS;
  return [...steps, { dayOffset, action: DEFAULT_REMINDER_ACTION }];
}
