// The step editor's form parsing (SHA-5999 / GH #52 §4). PURE.
//
// What this covers is the ONE thing `validateStepList` cannot: turning two
// parallel arrays of browser strings into the `ProposedStep[]` it takes. The
// rules themselves — increasing, >= 1, max 10, action enabled — are
// `validateStepList`'s and are tested in tests/sends/reminders-steps.test.ts,
// so every arm below ends by handing its output to that function and asserting
// WHICH ERROR CODE the parse produces. That pairing is the point: a parser
// that quietly repaired bad input would make the validator unreachable, and a
// parser that mangled good input would make it fire on a schedule the operator
// really did type.

import test from "node:test";
import assert from "node:assert/strict";

import {
  FIRST_ADDED_DAY,
  REMINDER_STEP_GAP_DAYS,
  isStepIntent,
  parseProposedSteps,
  withStepAdded,
  withStepRemoved,
} from "../../src/lib/sends/reminders/stepForm";
import {
  DEFAULT_REMINDER_ACTION,
  DEFAULT_REMINDER_DAY_OFFSETS,
  MAX_REMINDER_STEPS,
  validateStepList,
} from "../../src/lib/sends/reminders/steps";

const codes = (steps: readonly { dayOffset: number; action: string }[]) =>
  validateStepList(steps).map((error) => error.code);

test("the ordinary case: Sean's defaults round-trip through the form", () => {
  const parsed = parseProposedSteps(["3", "7"], ["email", "email"]);
  assert.deepEqual(parsed, [
    { dayOffset: 3, action: "email" },
    { dayOffset: 7, action: "email" },
  ]);
  assert.deepEqual(codes(parsed), [], "the defaults must validate");
});

test("rows pair by INDEX — a browser submits both input sets in document order", () => {
  // The day/action pairing is the whole wire contract, and getting it wrong
  // would silently save somebody's day-7 letter choice onto their day-3 row.
  const parsed = parseProposedSteps(["3", "7"], ["letter", "email"]);
  assert.deepEqual(parsed, [
    { dayOffset: 3, action: "letter" },
    { dayOffset: 7, action: "email" },
  ]);
  // ...and the validator then refuses the disabled action on row 1, not row 2.
  const errors = validateStepList(parsed);
  assert.deepEqual(errors.map((e) => e.code), ["disabled_action"]);
  assert.equal(errors[0].code === "disabled_action" ? errors[0].index : -1, 0);
});

test("a blank day DROPS its row — an unfilled box is not a schedule", () => {
  assert.deepEqual(parseProposedSteps(["3", "", "  "], ["email", "email", "email"]), [
    { dayOffset: 3, action: "email" },
  ]);
  // And a form of nothing but blanks is an EMPTY schedule, which is legal:
  // `validateStepList` has no "at least one" rule, and an operator who
  // deliberately cleared every rung has an empty schedule on purpose.
  assert.deepEqual(parseProposedSteps(["", ""], ["email", "email"]), []);
  assert.deepEqual(codes(parseProposedSteps(["", ""], ["email", "email"])), []);
});

test("a non-numeric day becomes NaN so the validator can say “whole number”", () => {
  // The alternative implementations both fail in the APPROVE direction:
  // dropping it saves a schedule that is not the one typed, and a bare
  // `Number("tjree")` is also NaN but `Number("")` is 0 — which the validator
  // reports as "day 0 is the send itself", a confusing thing to say about an
  // empty box. Hence the explicit regex, and hence this pair of arms.
  const typo = parseProposedSteps(["tjree"], ["email"]);
  assert.equal(typo.length, 1, "the row survives so its error can be shown");
  assert.ok(Number.isNaN(typo[0].dayOffset));
  assert.deepEqual(codes(typo), ["not_integer"]);

  // A fraction is also not a whole number of days, and reaches the same code.
  assert.deepEqual(codes(parseProposedSteps(["3.5"], ["email"])), ["not_integer"]);

  // The forms only the REGEX catches — measured, because a bare `Number()`
  // produces the same NaN for "tjree" and "3.5" above, so without these the
  // regex is an untested branch. `<input type="number">` really does accept
  // exponent notation, so "3e2" is a shape a browser can submit, and
  // `Number("0x10")` is 16. Both are refused rather than read as day 300 and
  // day 16: a schedule the operator did not type is worse than one they have
  // to retype, because every rung is an email to somebody.
  assert.deepEqual(codes(parseProposedSteps(["3e2"], ["email"])), ["not_integer"]);
  assert.deepEqual(codes(parseProposedSteps(["0x10"], ["email"])), ["not_integer"]);
  assert.deepEqual(codes(parseProposedSteps(["1e1"], ["email"])), ["not_integer"]);
  // And `Infinity`, which `Number()` also accepts and which would otherwise
  // be a day that never comes.
  assert.deepEqual(codes(parseProposedSteps(["Infinity"], ["email"])), ["not_integer"]);
  // A NEGATIVE day parses as a number and is refused as too soon, not as a
  // typo: "-3" is a thing somebody meant, and `too_soon` is the honest answer.
  assert.deepEqual(codes(parseProposedSteps(["-3"], ["email"])), ["too_soon"]);
  assert.deepEqual(codes(parseProposedSteps(["0"], ["email"])), ["too_soon"]);
});

test("a missing action falls back to the default, not to the empty string", () => {
  // `""` is not in `REMINDER_ACTIONS`, so passing it through would produce
  // `unknown_action: “”` — a refusal about a field the operator never saw.
  const parsed = parseProposedSteps(["3", "7"], ["email"]);
  assert.equal(parsed[1].action, DEFAULT_REMINDER_ACTION);
  assert.deepEqual(codes(parsed), []);
  assert.deepEqual(codes(parseProposedSteps(["3"], ["   "])), []);
  // An action that is a real string but not an action IS refused — the
  // fallback is for absence only.
  assert.deepEqual(codes(parseProposedSteps(["3"], ["carrier-pigeon"])), ["unknown_action"]);
});

test("the non-increasing refusal survives the parse, which is #52's own case", () => {
  assert.deepEqual(codes(parseProposedSteps(["7", "3"], ["email", "email"])), [
    "not_increasing",
  ]);
  // Two rungs on one day are refused too: `decideReminders` sends at most one
  // reminder per decision, so the second would quietly become a `missed` skip
  // — a schedule that does not mean what it says.
  assert.deepEqual(codes(parseProposedSteps(["3", "3"], ["email", "email"])), [
    "not_increasing",
  ]);
});

// ── + Add reminder ──────────────────────────────────────────────────────────

test("+ Add puts the new rung after the latest one, and it validates", () => {
  const added = withStepAdded([
    { dayOffset: 3, action: "email" },
    { dayOffset: 7, action: "email" },
  ]);
  assert.deepEqual(added[2], {
    dayOffset: 7 + REMINDER_STEP_GAP_DAYS,
    action: DEFAULT_REMINDER_ACTION,
  });
  // THE property that matters: whatever it chooses, the result must pass
  // `validateStepList`, or the button would appear broken. A rung on the same
  // day as the last would be `not_increasing`.
  assert.deepEqual(codes(added), []);
});

test("+ Add on an empty list lands on Sean's first default", () => {
  const added = withStepAdded([]);
  assert.deepEqual(added, [{ dayOffset: FIRST_ADDED_DAY, action: DEFAULT_REMINDER_ACTION }]);
  assert.equal(FIRST_ADDED_DAY, DEFAULT_REMINDER_DAY_OFFSETS[0], "read out of his defaults");
  assert.deepEqual(codes(added), []);
});

test("+ Add reads the LARGEST offset, not the last row", () => {
  // An out-of-order list is a state the form can really be in — the operator
  // typed 9 into row 1 and has not fixed row 2 yet. Appending after the last
  // ROW would give 3+4=7, which is below 9 and `not_increasing`; appending
  // after the largest gives 13, so the new rung is not a second error on top
  // of the one the operator already has to fix.
  const added = withStepAdded([
    { dayOffset: 9, action: "email" },
    { dayOffset: 3, action: "email" },
  ]);
  assert.equal(added[2].dayOffset, 13);
  assert.deepEqual(codes(added), ["not_increasing"], "only the pre-existing problem");
});

test("+ Add does not try to repair an unusable list", () => {
  // Nothing in the list is a valid offset, so there is no "after the last
  // one" to compute. It falls back to the first default and the validator
  // reports the real problem rather than this function inventing a verdict.
  const added = withStepAdded([{ dayOffset: Number.NaN, action: "email" }]);
  assert.equal(added[1].dayOffset, FIRST_ADDED_DAY);
  assert.deepEqual(codes(added), ["not_integer"]);
});

test("+ Add past the cap is REFUSED, with the count to remove", () => {
  const ten = Array.from({ length: MAX_REMINDER_STEPS }, (_, i) => ({
    dayOffset: (i + 1) * 3,
    action: "email",
  }));
  assert.deepEqual(codes(ten), [], "ten is the cap, not over it");
  const eleven = withStepAdded(ten);
  assert.equal(eleven.length, MAX_REMINDER_STEPS + 1);
  const errors = validateStepList(eleven);
  assert.deepEqual(errors.map((e) => e.code), ["too_many"]);
  assert.match(errors[0].message, /Remove 1/);
});

// ── Remove ─────────────────────────────────────────────────────────────────

test("Remove drops exactly one row, by index", () => {
  const three = [
    { dayOffset: 3, action: "email" },
    { dayOffset: 7, action: "email" },
    { dayOffset: 14, action: "email" },
  ];
  assert.deepEqual(withStepRemoved(three, 1), [three[0], three[2]]);
  assert.deepEqual(withStepRemoved(three, 0), [three[1], three[2]]);
  assert.deepEqual(withStepRemoved(three, 2), [three[0], three[1]]);
  // Removing the only row leaves an empty, legal schedule.
  assert.deepEqual(withStepRemoved([three[0]], 0), []);
});

test("Remove with an index that is not there saves the rows that ARE", () => {
  // The index comes off a button in a page that may have been rendered before
  // another tab removed a rung. A throw would turn a stale click into an error
  // screen; the honest answer is to save the three rows that exist.
  const two = [
    { dayOffset: 3, action: "email" },
    { dayOffset: 7, action: "email" },
  ];
  for (const index of [2, -1, 99, Number.NaN, 1.5]) {
    assert.deepEqual(withStepRemoved(two, index), two, `index ${index} must be a no-op`);
  }
  // And it is a COPY, not the same array — the caller goes on to mutate
  // nothing, but a shared reference here would be a trap for the next change.
  assert.notEqual(withStepRemoved(two, 99), two);
});

test("the intent vocabulary is closed, and “remove” is deliberately not in it", () => {
  assert.ok(isStepIntent("save"));
  assert.ok(isStepIntent("add"));
  // A submit button carries ONE name/value pair, and for the Remove button
  // the pair that has to travel is which row — so the action keys off
  // `STEP_REMOVE_PARAM`'s presence instead. If "remove" were ever added here
  // it would be an intent nothing reads.
  assert.ok(!isStepIntent("remove"));
  assert.ok(!isStepIntent(""));
  assert.ok(!isStepIntent(undefined));
  assert.ok(!isStepIntent("SAVE"));
});
