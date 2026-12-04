// The reminder schedule's vocabulary and validator (SHA-5898 / GH #52 § 4, § 6). PURE.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_REMINDER_ACTION,
  DEFAULT_REMINDER_DAY_OFFSETS,
  MAX_REMINDER_STEPS,
  REMINDER_ACTIONS,
  STOP_MODES,
  STOP_MODE_HELP,
  STOP_MODE_LABEL,
  isStopMode,
  reminderAction,
  validateStepList,
} from "../../src/lib/sends/reminders/steps";

const email = (dayOffset: number) => ({ dayOffset, action: "email" });
const codes = (steps: Parameters<typeof validateStepList>[0]) =>
  validateStepList(steps).map((e) => e.code);

// ── Sean's defaults ─────────────────────────────────────────────────────────

test("the default schedule is day 3 then day 7, both email, and it validates", () => {
  assert.deepEqual([...DEFAULT_REMINDER_DAY_OFFSETS], [3, 7]);
  assert.equal(DEFAULT_REMINDER_ACTION, "email");
  const defaults = DEFAULT_REMINDER_DAY_OFFSETS.map((d) => ({
    dayOffset: d,
    action: DEFAULT_REMINDER_ACTION,
  }));
  assert.deepEqual(validateStepList(defaults), [], "the shipped defaults must be legal");
});

test("stop modes: two of them, each with a label and plain-wording help", () => {
  assert.deepEqual([...STOP_MODES], ["on_click", "until_signed"]);
  for (const mode of STOP_MODES) {
    assert.ok(STOP_MODE_LABEL[mode].length > 0);
    assert.ok(STOP_MODE_HELP[mode].length > 0);
  }
  // #52 asks the UI to explain that "clicks" includes loading the page, and
  // to say an auto-loading mail client does not count — the honest half of
  // why the engine reads `clicked`/`viewed` and not `opened`.
  assert.match(STOP_MODE_HELP.on_click, /loading their copy/i);
  assert.match(STOP_MODE_HELP.on_click, /pre-loads images/i);
  assert.equal(isStopMode("on_click"), true);
  assert.equal(isStopMode("whenever"), false);
  assert.equal(isStopMode(null), false);
});

// ── The action list ─────────────────────────────────────────────────────────

test("email is choosable; the snail-mail letter is DECLARED and disabled with a reason", () => {
  // #52 § 4 wants the `+` menu to SHOW the letter option disabled, not hide
  // it: an operator who has not configured Stannp should learn the tool will
  // post a letter, not wonder whether it exists.
  const byValue = Object.fromEntries(REMINDER_ACTIONS.map((a) => [a.value, a]));
  assert.equal(byValue.email.enabled, true);
  assert.ok(byValue.letter, "the snail-mail action must be declared, not omitted");
  assert.equal(byValue.letter.enabled, false);
  assert.ok((byValue.letter.reason ?? "").length > 0, "a disabled action must say why");
});

test("`reason` is non-null exactly when the action is disabled", () => {
  // The rule Part C's menu and the validator both lean on.
  for (const action of REMINDER_ACTIONS) {
    assert.equal(
      action.reason === null,
      action.enabled,
      `${action.value}: enabled and reason must be opposites`,
    );
    assert.ok(action.label.length > 0);
  }
});

test("the action lookup is total — an unknown value is null, never a guess", () => {
  assert.equal(reminderAction("email")?.value, "email");
  assert.equal(reminderAction("carrier-pigeon"), null);
});

// ── The validator ───────────────────────────────────────────────────────────

test("a legal schedule returns no errors", () => {
  assert.deepEqual(validateStepList([email(1), email(2), email(30)]), []);
  assert.deepEqual(validateStepList([]), [], "an empty schedule is legal — it just sends nothing");
});

test("non-increasing is refused — both equal and decreasing", () => {
  assert.deepEqual(codes([email(3), email(3)]), ["not_increasing"]);
  assert.deepEqual(codes([email(7), email(3)]), ["not_increasing"]);
  // Two steps on the same day would be two emails in one minute to somebody
  // being asked for patience, and the engine's "never two in one decision"
  // would quietly turn one into a `missed` skip.
  assert.match(validateStepList([email(3), email(3)])[0].message, /must come after day 3/);
});

test("day 0 and negative days are refused — day 0 is the send itself", () => {
  assert.deepEqual(codes([email(0)]), ["too_soon"]);
  assert.deepEqual(codes([email(-5)]), ["too_soon"]);
});

test("a fractional day is refused as not a whole number", () => {
  assert.deepEqual(codes([email(2.5)]), ["not_integer"]);
  assert.deepEqual(codes([email(Number.NaN)]), ["not_integer"]);
});

test("11 steps are refused and 10 are allowed", () => {
  const ten = Array.from({ length: MAX_REMINDER_STEPS }, (_, i) => email(i + 1));
  assert.deepEqual(validateStepList(ten), []);
  assert.deepEqual(codes([...ten, email(MAX_REMINDER_STEPS + 1)]), ["too_many"]);
});

test("an unknown action is refused, and a declared-but-disabled one is refused separately", () => {
  assert.deepEqual(codes([{ dayOffset: 3, action: "telepathy" }]), ["unknown_action"]);
  // Distinct codes, because they are distinct operator situations: one is a
  // malformed submission, the other is "that will work, once it's set up".
  assert.deepEqual(codes([{ dayOffset: 3, action: "letter" }]), ["disabled_action"]);
  assert.match(validateStepList([{ dayOffset: 3, action: "letter" }])[0].message, /Snail-mail/);
});

test("every problem is reported at once, so the editor can mark each row", () => {
  const errors = validateStepList([email(0), { dayOffset: 2, action: "telepathy" }, email(2)]);
  assert.deepEqual(errors.map((e) => e.code), ["too_soon", "unknown_action", "not_increasing"]);
  // Each row-level error names its own row.
  assert.deepEqual(
    errors.map((e) => ("index" in e ? e.index : null)),
    [0, 1, 2],
  );
});

test("one bad offset does not cascade onto every row after it", () => {
  // Day 0 is rejected and then IGNORED as a baseline, so day 1 and day 2
  // are compared against each other and report nothing. A naive
  // implementation that kept 0 as `previous` would still pass here; one that
  // kept NaN would mark both following rows.
  assert.deepEqual(codes([email(Number.NaN), email(1), email(2)]), ["not_integer"]);
  assert.deepEqual(codes([email(0), email(1), email(2)]), ["too_soon"]);
});
