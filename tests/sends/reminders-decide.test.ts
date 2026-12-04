// The pure due/skip matrix (SHA-5898 / GH #52 Part A).
//
// Every rule #52 states about WHEN a reminder goes out is decided by
// `decideReminders`, so every rule is tested here — with no database, no
// clock and no email provider. Part B's sweep is a thin wrapper over this
// function and gets to add no rule of its own.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DAY_MS,
  MIN_REMINDER_GAP_MS,
  NONE_REASONS,
  NONE_REASON_LABEL,
  SKIP_REASONS,
  SKIP_REASON_LABEL,
  type DecidableSend,
  type DecidableStep,
  type DecideInput,
  blockingSkipReason,
  decideReminders,
  dueAtFor,
  effectiveStopMode,
  isSkipReason,
} from "../../src/lib/sends/reminders/decide";
import { STOP_MODES } from "../../src/lib/sends/reminders/steps";

const SENT_AT = new Date("2026-12-01T09:00:00Z");

/** Sean's default schedule: day 3 and day 7, both email. */
const STEP_3: DecidableStep = { id: 31, dayOffset: 3, action: "email" };
const STEP_7: DecidableStep = { id: 71, dayOffset: 7, action: "email" };
const STEPS = [STEP_3, STEP_7];

/** `SENT_AT` plus N days (plus an optional nudge), which is where every `now` comes from. */
const day = (n: number, plusMs = 0): Date => new Date(SENT_AT.getTime() + n * DAY_MS + plusMs);

/** A healthy send: delivered, not opened, reminders on, nothing wrong with it. */
const BASE_SEND: DecidableSend = {
  sentAt: SENT_AT,
  eventTypes: ["created", "sent", "delivered"],
  reminderEnabledAt: new Date("2026-12-01T09:05:00Z"),
  reminderStopMode: null,
  recipientEmail: "dana@example.test",
  superseded: false,
  deliveryFailed: false,
};

type Override = Partial<Omit<DecideInput, "send">> & { send?: Partial<DecidableSend> };

/** The happy case, with `send` merged field-by-field so a partial override is safe. */
function input(over: Override = {}): DecideInput {
  const { send, ...rest } = over;
  return {
    now: day(3),
    policy: { enabled: true, stopMode: "on_click" },
    steps: STEPS,
    ledgerStepIds: [],
    lastReminderAt: null,
    ...rest,
    send: { ...BASE_SEND, ...send },
  };
}

// ── The vocabularies ────────────────────────────────────────────────────────

test("every skip reason and none reason has exactly one label", () => {
  assert.deepEqual(Object.keys(SKIP_REASON_LABEL).sort(), [...SKIP_REASONS].sort());
  assert.deepEqual(Object.keys(NONE_REASON_LABEL).sort(), [...NONE_REASONS].sort());
  for (const reason of SKIP_REASONS) assert.ok(SKIP_REASON_LABEL[reason].length > 0);
  for (const reason of NONE_REASONS) assert.ok(NONE_REASON_LABEL[reason].length > 0);
});

test("`throttled` is a none reason and NOT a skip reason — a ledger row would spend the step", () => {
  // The whole reason it was moved out of the skip union. A permanent ledger
  // row for "too soon" means that step never fires at all.
  assert.equal(isSkipReason("throttled"), false);
  assert.ok((NONE_REASONS as readonly string[]).includes("throttled"));
});

test("a day offset is a 24-hour multiple, not a calendar day", () => {
  // Across a DST boundary a calendar-day implementation drifts an hour; this
  // one cannot, because it is arithmetic on epoch milliseconds.
  assert.deepEqual(dueAtFor(new Date("2026-03-07T12:00:00Z"), 3), new Date("2026-03-10T12:00:00Z"));
  assert.equal(dueAtFor(SENT_AT, 7).getTime() - SENT_AT.getTime(), 7 * DAY_MS);
});

// ── Due ─────────────────────────────────────────────────────────────────────

test("the day 3 step is due exactly 3×24h after the first `sent` event", () => {
  const justBefore = decideReminders(input({ now: day(3, -1) }));
  assert.equal(justBefore.send, null);
  assert.equal(justBefore.reason, "not_due");
  assert.deepEqual(justBefore.skips, []);

  const exactly = decideReminders(input({ now: day(3) }));
  assert.equal(exactly.send?.id, STEP_3.id);
  assert.deepEqual(exactly.send?.dueAt, day(3));
  assert.deepEqual(exactly.skips, []);
  assert.equal(exactly.reason, undefined);
});

test("day 7 fires after day 3 has its ledger row, and the result carries its due time", () => {
  const result = decideReminders(input({ now: day(7), ledgerStepIds: [STEP_3.id] }));
  assert.equal(result.send?.id, STEP_7.id);
  assert.equal(result.send?.action, "email");
  assert.deepEqual(result.send?.dueAt, day(7));
});

test("offsets are measured from the `sent` EVENT, so a later-sent send is not yet due", () => {
  // Same `now`; this send went out two days later, so day 3 has not arrived.
  const result = decideReminders(input({ now: day(3), send: { sentAt: day(2) } }));
  assert.equal(result.reason, "not_due");
});

test("a send with no `sent` event is never reminded, and spends nothing", () => {
  const result = decideReminders(
    input({ now: day(30), send: { sentAt: null, eventTypes: ["created"] } }),
  );
  assert.equal(result.send, null);
  assert.deepEqual(result.skips, [], "a never-sent send must not burn its steps");
  assert.equal(result.reason, "no_sent_event");
});

test("once every step has a ledger row the outcome says so, distinctly from not-due", () => {
  const result = decideReminders(input({ now: day(30), ledgerStepIds: [STEP_3.id, STEP_7.id] }));
  assert.equal(result.reason, "all_steps_spent");
  assert.deepEqual(result.skips, []);
});

test("an empty schedule is its own outcome", () => {
  assert.equal(decideReminders(input({ steps: [] })).reason, "no_steps");
});

// ── The two switches ────────────────────────────────────────────────────────

test("policy off: nothing sent AND no ledger row, so flipping On resumes intact", () => {
  // #52's acceptance line. A skip row here would spend day 3 and day 7, and
  // turning the master switch back on would find the schedule already used up.
  const result = decideReminders(
    input({ now: day(30), policy: { enabled: false, stopMode: "on_click" } }),
  );
  assert.equal(result.send, null);
  assert.deepEqual(result.skips, [], "a disabled policy must not write ledger rows");
  assert.equal(result.reason, "policy_off");
});

test("reminders off for this one send: nothing sent, nothing spent", () => {
  const result = decideReminders(input({ now: day(30), send: { reminderEnabledAt: null } }));
  assert.equal(result.send, null);
  assert.deepEqual(result.skips, []);
  assert.equal(result.reason, "send_off");
});

// ── Skips, each with its recorded reason ────────────────────────────────────

const skipCases: readonly {
  name: string;
  send: Partial<DecidableSend>;
  reason: string;
}[] = [
  { name: "signed", send: { eventTypes: ["sent", "accepted"] }, reason: "accepted" },
  {
    name: "declined — stop nagging someone who said no",
    send: { eventTypes: ["sent", "declined"] },
    reason: "declined",
  },
  { name: "bounced", send: { eventTypes: ["sent", "bounced"] }, reason: "bounced" },
  { name: "delivery failed", send: { deliveryFailed: true }, reason: "delivery_failed" },
  { name: "the agreement was replaced", send: { superseded: true }, reason: "superseded" },
  { name: "no recipient address at all", send: { recipientEmail: null }, reason: "no_email" },
  {
    name: "an unusable recipient address",
    send: { recipientEmail: "not-an-address" },
    reason: "no_email",
  },
  { name: "they clicked their copy", send: { eventTypes: ["sent", "clicked"] }, reason: "clicked" },
  {
    name: "they loaded the page (viewed)",
    send: { eventTypes: ["sent", "viewed"] },
    reason: "clicked",
  },
];

for (const kase of skipCases) {
  test(`skip, recorded as \`${kase.reason}\`: ${kase.name}`, () => {
    const result = decideReminders(input({ now: day(3), send: kase.send }));
    assert.equal(result.send, null, "nothing may be mailed");
    assert.deepEqual(
      result.skips.map((s) => [s.step.id, s.reason]),
      [[STEP_3.id, kase.reason]],
      "the due step is recorded resolved, with its reason",
    );
    assert.equal(result.reason, undefined, "a recorded skip is not a `none` outcome");
  });
}

test("`opened` alone does NOT stop reminders, even in on_click mode", () => {
  // Sean's rule, and the reason the engine reads clicked/viewed instead:
  // some mail clients pre-fetch the tracking pixel, so an `opened` from one
  // of those has no human behind it. Stopping on it would silently cancel
  // the nag for every recipient on such a client.
  const result = decideReminders(
    input({ now: day(3), send: { eventTypes: ["sent", "delivered", "opened"] } }),
  );
  assert.equal(result.send?.id, STEP_3.id, "an opened-but-unclicked send still gets reminded");
  assert.deepEqual(result.skips, []);
});

test("until_signed: a click does not stop it, acceptance does", () => {
  const untilSigned = { enabled: true, stopMode: "until_signed" } as const;
  assert.equal(
    decideReminders(
      input({
        now: day(3),
        policy: untilSigned,
        send: { eventTypes: ["sent", "clicked", "viewed", "opened"] },
      }),
    ).send?.id,
    STEP_3.id,
  );
  const stopped = decideReminders(
    input({ now: day(3), policy: untilSigned, send: { eventTypes: ["sent", "clicked", "accepted"] } }),
  );
  assert.equal(stopped.send, null);
  assert.deepEqual(
    stopped.skips.map((s) => s.reason),
    ["accepted"],
  );
});

test("the per-send stop mode overrides the policy's, and null means the policy's", () => {
  // Policy says stop on click; this send says keep going until signed.
  assert.equal(
    decideReminders(
      input({
        now: day(3),
        policy: { enabled: true, stopMode: "on_click" },
        send: { eventTypes: ["sent", "clicked"], reminderStopMode: "until_signed" },
      }),
    ).send?.id,
    STEP_3.id,
  );
  // Policy says until signed; this send says stop on click.
  assert.deepEqual(
    decideReminders(
      input({
        now: day(3),
        policy: { enabled: true, stopMode: "until_signed" },
        send: { eventTypes: ["sent", "clicked"], reminderStopMode: "on_click" },
      }),
    ).skips.map((s) => s.reason),
    ["clicked"],
  );
  assert.equal(
    effectiveStopMode({ reminderStopMode: null }, { stopMode: "until_signed" }),
    "until_signed",
  );
  assert.equal(
    effectiveStopMode({ reminderStopMode: "on_click" }, { stopMode: "until_signed" }),
    "on_click",
  );
});

test("skip precedence names the fact an operator needs: signed outranks replaced", () => {
  assert.equal(
    blockingSkipReason({ ...BASE_SEND, eventTypes: ["sent", "accepted"], superseded: true }, "on_click"),
    "accepted",
  );
  // And a replaced agreement outranks a mere click.
  assert.equal(
    blockingSkipReason({ ...BASE_SEND, eventTypes: ["sent", "clicked"], superseded: true }, "on_click"),
    "superseded",
  );
});

test("a blank or whitespace-only address is no address", () => {
  for (const email of ["", "   ", "dana@", "@example.test"]) {
    assert.equal(
      blockingSkipReason({ ...BASE_SEND, recipientEmail: email }, "on_click"),
      "no_email",
      `"${email}" must not be mailed`,
    );
  }
});

// ── Catch-up and the throttle ───────────────────────────────────────────────

test("scheduler down for 10 days: exactly ONE reminder, the latest, earlier ones `missed`", () => {
  // #52's acceptance, verbatim. Both steps are due at once; the recipient
  // gets one email, and the rung that was skipped is on the record rather
  // than silently gone.
  const result = decideReminders(input({ now: day(10) }));
  assert.equal(result.send?.id, STEP_7.id, "the LATEST due step is the one that goes");
  assert.deepEqual(
    result.skips.map((s) => [s.step.id, s.reason]),
    [[STEP_3.id, "missed"]],
  );
});

test("catch-up over five rungs still sends exactly one", () => {
  const steps: DecidableStep[] = [1, 2, 3, 4, 5].map((n) => ({
    id: n * 10,
    dayOffset: n,
    action: "email",
  }));
  const result = decideReminders(input({ now: day(99), steps }));
  assert.equal(result.send?.dayOffset, 5);
  assert.deepEqual(
    result.skips.map((s) => s.step.dayOffset),
    [1, 2, 3, 4],
  );
  assert.equal(
    result.skips.every((s) => s.reason === "missed"),
    true,
  );
});

test("catch-up picks the latest by DAY, not by the caller's array order", () => {
  const result = decideReminders(input({ now: day(10), steps: [STEP_7, STEP_3] }));
  assert.equal(result.send?.id, STEP_7.id);
  assert.deepEqual(
    result.skips.map((s) => s.step.id),
    [STEP_3.id],
  );
});

test("a reminder inside the last 24h holds the step rather than spending it", () => {
  const over = { now: day(7), ledgerStepIds: [STEP_3.id] };

  const tooSoon = decideReminders(
    input({ ...over, lastReminderAt: day(7, -MIN_REMINDER_GAP_MS + 1000) }),
  );
  assert.equal(tooSoon.send, null);
  assert.equal(tooSoon.reason, "throttled");
  assert.deepEqual(tooSoon.skips, [], "throttling must not spend the step — it fires later");

  // Exactly 24 hours is enough.
  const ready = decideReminders(input({ ...over, lastReminderAt: day(7, -MIN_REMINDER_GAP_MS) }));
  assert.equal(ready.send?.id, STEP_7.id);
});

test("the throttle is checked BEFORE catch-up, so a held tick burns no rung as missed", () => {
  const result = decideReminders(input({ now: day(10), lastReminderAt: day(10, -1000) }));
  assert.equal(result.reason, "throttled");
  assert.deepEqual(
    result.skips,
    [],
    "day 3 must not be recorded `missed` on a tick that sent nothing",
  );
});

test("a blocked send still records its skips while throttled — no email is involved", () => {
  // Skips mail nothing, so the 24-hour gap has no bearing on them, and
  // recording them is what keeps the trail honest.
  const result = decideReminders(
    input({ now: day(3), lastReminderAt: day(3, -1000), send: { eventTypes: ["sent", "accepted"] } }),
  );
  assert.deepEqual(
    result.skips.map((s) => s.reason),
    ["accepted"],
  );
});

// ── Nothing is cached: a re-published agreement resumes ─────────────────────

test("superseded then re-published: day 3 is recorded skipped, and day 7 still fires", () => {
  // The property #52 insists on. `isSupersededSend` derives from `retiredAt`,
  // and publishing a retired document again clears it — so the links come
  // back. The engine is given the verdict AS OF NOW and keeps no sticky
  // "cancelled" state, so the later rung is free to fire.
  const whileRetired = decideReminders(input({ now: day(3), send: { superseded: true } }));
  assert.deepEqual(
    whileRetired.skips.map((s) => [s.step.id, s.reason]),
    [[STEP_3.id, "superseded"]],
  );
  assert.equal(whileRetired.send, null);

  // Re-published before day 7. Same inputs but `superseded: false`, and the
  // only trace of the past is day 3's ledger row.
  const afterRepublish = decideReminders(
    input({ now: day(7), ledgerStepIds: [STEP_3.id], send: { superseded: false } }),
  );
  assert.equal(
    afterRepublish.send?.id,
    STEP_7.id,
    "a later step must be able to fire after a re-publish",
  );
  assert.deepEqual(afterRepublish.skips, []);
});

test("the three outcomes stay mutually exclusive across the whole matrix", () => {
  // A structural invariant, so Part B's sweep can switch on them with no
  // tiebreak: a `none` never carries work, and a decision never sends twice.
  const cases: DecideInput[] = [
    input(),
    input({ policy: { enabled: false, stopMode: "on_click" } }),
    input({ now: day(1) }),
    input({ now: day(10) }),
    input({ now: day(7), lastReminderAt: day(7, -1000), ledgerStepIds: [STEP_3.id] }),
    input({ send: { eventTypes: ["sent", "accepted"] } }),
    input({ send: { reminderEnabledAt: null } }),
    input({ steps: [] }),
    input({ now: day(30), ledgerStepIds: [STEP_3.id, STEP_7.id] }),
  ];
  for (const kase of cases) {
    const result = decideReminders(kase);
    if (result.reason !== undefined) {
      assert.equal(result.send, null, "a none-outcome cannot also send");
      assert.deepEqual(result.skips, [], "a none-outcome writes no ledger row");
    }
    if (result.send !== null) assert.equal(result.reason, undefined);
    // The step it chose is never also in the skips, so no step is both.
    const sentId = result.send?.id;
    assert.equal(
      result.skips.some((s) => s.step.id === sentId),
      false,
    );
  }
});

test("both stop modes are exercised above", () => {
  // A floor on the matrix: a third mode added to STOP_MODES without a case
  // here fails rather than shipping untested.
  assert.deepEqual([...STOP_MODES], ["on_click", "until_signed"]);
});
