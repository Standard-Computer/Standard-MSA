// The /sends row indicator (SHA-5999 / GH #52 §4). PURE — no database, no clock.
//
// #52 asks the list for four readings, and this file drives every one of them
// plus the three "reminders on but nothing is due" cases the four do not
// cover. The subject is pure and takes `now` as an argument, so "next: day 7
// (Dec 10)" is an assertion about arithmetic rather than about December.
//
// What is worth testing here, as opposed to re-testing `decideReminders`:
//
//   1. THE LABELS. They are what an operator reads, #52 names them
//      literally, and they are composed out of `SKIP_REASON_LABEL` /
//      `NONE_REASON_LABEL` rather than written out — so the arms below assert
//      the composed sentence AND that it still contains the shared label, which
//      is what stops a later edit from forking the vocabulary.
//   2. THE ONE DELIBERATE DIVERGENCE from the engine's gate order: the
//      indicator asks `blockingSkipReason` BEFORE the next-due lookup, because
//      it writes nothing and an operator wants "Stopped: clicked" rather than
//      a promise of a reminder that will certainly be skipped. The engine
//      cannot do that — a skip is a permanent ledger row. The pair of arms
//      under "the divergence" is the whole reason this module is not just a
//      call into `decideReminders`.
//   3. THAT NOTHING IS CACHED. `superseded` arrives as a field the caller
//      fills at render time, so the same send reads differently when its
//      document is published again. That is #52's own rule.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

import {
  reminderDueDay,
  reminderIndicator,
  type ReminderIndicatorInput,
} from "../../src/lib/sends/reminders/indicator";
import {
  NONE_REASON_LABEL,
  SKIP_REASON_LABEL,
  type DecidableSend,
} from "../../src/lib/sends/reminders/decide";

const NOW = new Date("2026-12-04T10:00:00.000Z");
/** Day 3 lands 2026-12-06, day 7 lands 2026-12-10 — #52's own example. */
const SENT_AT = new Date("2026-12-03T08:00:00.000Z");

const STEPS = [
  { id: 1, dayOffset: 3, action: "email" },
  { id: 2, dayOffset: 7, action: "email" },
];

function send(overrides: Partial<DecidableSend> = {}): DecidableSend {
  return {
    sentAt: SENT_AT,
    eventTypes: ["created", "sent"],
    reminderEnabledAt: new Date("2026-12-03T08:00:00.000Z"),
    reminderStopMode: null,
    recipientEmail: "dana@example.test",
    superseded: false,
    deliveryFailed: false,
    ...overrides,
  };
}

function read(overrides: Partial<ReminderIndicatorInput> = {}) {
  return reminderIndicator({
    now: NOW,
    policy: { enabled: true, stopMode: "on_click" },
    steps: STEPS,
    send: send(),
    ledgerStepIds: [],
    ...overrides,
  });
}

// ── #52's four readings ─────────────────────────────────────────────────────

test("“Reminders on, next: day 7 (Dec 10)” — #52's example, to the day", () => {
  // Day 3 is already spent (the sweep sent it), so day 7 is next. 7 × 24h
  // after 2026-12-03T08:00Z is 2026-12-10T08:00Z.
  const on = read({ ledgerStepIds: [1] });
  assert.equal(on.label, "Reminders on, next: day 7 (Dec 10)");
  assert.equal(on.tone, "on");
  // The title carries the precise moment, in the repo's UTC convention —
  // the page's own grammar for a date cell.
  assert.match(on.title, /2026-12-10 08:00:00 UTC/);
  assert.match(on.title, /24 hours/);
});

test("the first unspent rung is the one named, not the first rung", () => {
  // Nothing spent: day 3 is next, and it is in the FUTURE relative to a
  // `now` that has not reached it — the indicator is a forecast, not a
  // report of what is due.
  assert.equal(read().label, "Reminders on, next: day 3 (Dec 6)");
  // Out-of-order steps do not change the answer: the smallest unspent
  // offset is next whatever order the caller hands them over in.
  assert.equal(
    read({
      steps: [
        { id: 2, dayOffset: 7, action: "email" },
        { id: 1, dayOffset: 3, action: "email" },
      ],
    }).label,
    "Reminders on, next: day 3 (Dec 6)",
  );
});

test("a ledger row of ANY status spends its rung", () => {
  // The caller hands over every `SendReminder` row's `stepId` — `sent`,
  // `skipped` and the sweep's `pending` claim alike — because all three mean
  // "this rung is accounted for". Reading only the `sent` ones would promise
  // a reminder for a rung already skipped. The indicator cannot see the
  // status at all, which is the structural form of that rule, and this arm
  // is what would fail if the list loader started filtering them.
  assert.equal(read({ ledgerStepIds: [1, 2] }).label, "Reminders on");
  assert.match(read({ ledgerStepIds: [1, 2] }).title, /every scheduled reminder/i);
});

test("“Reminders off” — the master switch, and the per-send switch, read apart", () => {
  const policyOff = read({ policy: { enabled: false, stopMode: "on_click" } });
  assert.equal(policyOff.label, "Reminders off");
  assert.equal(policyOff.tone, "off");
  assert.ok(
    policyOff.title.includes(NONE_REASON_LABEL.policy_off),
    "the shared label is the words the title uses",
  );
  assert.match(policyOff.title, /any send/, "the install-wide reading says so");

  const sendOff = read({ send: send({ reminderEnabledAt: null }) });
  assert.equal(sendOff.label, "Reminders off", "#52's label is the same for both");
  assert.ok(
    sendOff.title.includes(NONE_REASON_LABEL.send_off),
    "the shared label is the words the title uses",
  );
  assert.match(sendOff.title, /Enable reminders/, "and it says where to turn it on");

  // Same label, DIFFERENT title: an operator has to be able to tell which
  // switch is the one that is off, and the page's convention is detail on
  // hover.
  assert.notEqual(policyOff.title, sendOff.title);
});

test("the master switch wins over the per-send one", () => {
  // Precedence matters for the sentence: an install with reminders off has
  // nothing to say about a particular send's setting, and `decideReminders`
  // answers `policy_off` first for the same reason.
  const both = read({
    policy: { enabled: false, stopMode: "on_click" },
    send: send({ reminderEnabledAt: null }),
  });
  assert.ok(
    both.title.includes(NONE_REASON_LABEL.policy_off),
    "the shared label is the words the title uses",
  );
});

test("“Stopped: …” — clicked, viewed, signed, declined, bounced, superseded", () => {
  const cases: [Partial<DecidableSend>, keyof typeof SKIP_REASON_LABEL][] = [
    [{ eventTypes: ["sent", "clicked"] }, "clicked"],
    [{ eventTypes: ["sent", "viewed"] }, "clicked"],
    [{ eventTypes: ["sent", "accepted"] }, "accepted"],
    [{ eventTypes: ["sent", "declined"] }, "declined"],
    [{ eventTypes: ["sent", "bounced"] }, "bounced"],
    [{ superseded: true }, "superseded"],
    [{ deliveryFailed: true }, "delivery_failed"],
    [{ recipientEmail: "not-an-address" }, "no_email"],
  ];
  for (const [overrides, reason] of cases) {
    const reading = read({ send: send(overrides) });
    assert.equal(
      reading.label,
      `Stopped: ${SKIP_REASON_LABEL[reason]}`,
      `${reason} must read with the shared label, not a second wording`,
    );
    assert.equal(reading.tone, "stopped");
  }
  // #52's two literal examples, spelled out, so the shared labels cannot be
  // reworded into something that no longer answers the spec.
  assert.equal(read({ send: send({ eventTypes: ["sent", "clicked"] }) }).label, "Stopped: Opened their copy");
  assert.equal(read({ send: send({ superseded: true }) }).label, "Stopped: Agreement replaced");
});

test("an `opened` event does NOT stop it — only a click or a page load does", () => {
  // Sean's own rule, and the reason it is a rule: some mail clients pre-fetch
  // the tracking pixel, so an `opened` can have no human behind it. A
  // regression here would silently cancel the nag for every recipient on such
  // a client — the one failure that is invisible from the outside.
  assert.equal(
    read({ send: send({ eventTypes: ["sent", "opened"] }) }).label,
    "Reminders on, next: day 3 (Dec 6)",
  );
});

test("until_signed keeps going after a click; the send's own override wins", () => {
  const clicked = { eventTypes: ["sent", "clicked"] };
  assert.equal(
    read({ policy: { enabled: true, stopMode: "until_signed" }, send: send(clicked) }).label,
    "Reminders on, next: day 3 (Dec 6)",
  );
  // The per-send override beats the policy, in both directions.
  assert.equal(
    read({
      policy: { enabled: true, stopMode: "on_click" },
      send: send({ ...clicked, reminderStopMode: "until_signed" }),
    }).label,
    "Reminders on, next: day 3 (Dec 6)",
  );
  assert.equal(
    read({
      policy: { enabled: true, stopMode: "until_signed" },
      send: send({ ...clicked, reminderStopMode: "on_click" }),
    }).label,
    "Stopped: Opened their copy",
  );
  // ...and `until_signed` still stops on an acceptance.
  assert.equal(
    read({
      policy: { enabled: true, stopMode: "until_signed" },
      send: send({ eventTypes: ["sent", "accepted"] }),
    }).label,
    "Stopped: Signed",
  );
});

// ── The deliberate divergence from the engine's gate order ─────────────────

test("the divergence: a stop reason is reported before any step is due", () => {
  // `now` is one hour after the send, so NO step is due — `decideReminders`
  // would answer `not_due` here and never evaluate the stop rule, because
  // recording a skip for a rung that is not due would SPEND it permanently.
  //
  // The indicator writes nothing, so it looks ahead, and the operator gets
  // the answer they need: this person read their agreement, nothing more is
  // going out. That is #52's "Stopped: clicked" for a send whose first
  // reminder day has not arrived.
  const early = reminderIndicator({
    now: new Date("2026-12-03T09:00:00.000Z"),
    policy: { enabled: true, stopMode: "on_click" },
    steps: STEPS,
    send: send({ eventTypes: ["sent", "clicked"] }),
    ledgerStepIds: [],
  });
  assert.equal(early.label, "Stopped: Opened their copy");
  // The positive control for the same clock: without the click, the same
  // send reads as a forecast rather than as stopped. Without this, the arm
  // above would pass against a function that said "Stopped" at every early
  // moment.
  const earlyNoClick = reminderIndicator({
    now: new Date("2026-12-03T09:00:00.000Z"),
    policy: { enabled: true, stopMode: "on_click" },
    steps: STEPS,
    send: send(),
    ledgerStepIds: [],
  });
  assert.equal(earlyNoClick.label, "Reminders on, next: day 3 (Dec 6)");
});

test("the engine's own precedence is kept where it is not about writing", () => {
  // No `sent` event outranks the stop rule, exactly as in `decideReminders`:
  // the offsets are measured from that event, so there is no schedule to
  // describe and "Stopped: Agreement replaced" would be answering a question
  // nobody asked. This is the arm that stops the divergence above from being
  // applied everywhere.
  const neverSent = read({
    send: send({ sentAt: null, eventTypes: ["created"], superseded: true }),
  });
  assert.equal(neverSent.label, "Reminders on");
  assert.ok(
    neverSent.title.includes(NONE_REASON_LABEL.no_sent_event),
    "the shared label is the words the title uses",
  );
  assert.equal(neverSent.tone, "on");
});

test("an empty schedule says so, and says it before any stop reason", () => {
  const noSteps = read({ steps: [] });
  assert.equal(noSteps.label, "Reminders on");
  assert.ok(
    noSteps.title.includes(NONE_REASON_LABEL.no_steps),
    "the shared label is the words the title uses",
  );
});

// ── Nothing is cached ───────────────────────────────────────────────────────

test("superseded is a render-time fact, so a re-published agreement resumes", () => {
  // #52: re-publishing a retired document clears `retiredAt` and the links
  // come back. `superseded` is therefore a field the caller fills on every
  // load, and the SAME send reads both ways depending on it alone — which is
  // the structural form of "never cache this verdict".
  const retired = send({ superseded: true });
  assert.equal(read({ send: retired }).label, "Stopped: Agreement replaced");
  assert.equal(
    read({ send: { ...retired, superseded: false } }).label,
    "Reminders on, next: day 3 (Dec 6)",
  );
  assert.match(read({ send: retired }).title, /published again can resume/);
});

// ── The date formatter ──────────────────────────────────────────────────────

test("the due day is UTC, and does not move with the host's timezone", () => {
  // 23:30 UTC on the 10th is the 11th in Tokyo and the 10th in London. A cell
  // that said "Dec 11" to one operator and "Dec 10" to another would make
  // two people reading one screen disagree about when a customer gets mailed.
  assert.equal(reminderDueDay(new Date("2026-12-10T23:30:00.000Z")), "Dec 10");
  assert.equal(reminderDueDay(new Date("2026-01-01T00:00:00.000Z")), "Jan 1");
  assert.equal(reminderDueDay(new Date("2026-12-31T23:59:59.000Z")), "Dec 31");
});

test("...and that is proved in a process whose timezone is NOT UTC", () => {
  // Measured, because the arm above cannot prove it. CI and this box both run
  // on UTC, where `getMonth()`/`getDate()` are byte-identical to
  // `getUTCMonth()`/`getUTCDate()` — so swapping the four accessors is an
  // EQUIVALENT MUTANT under that clock and every assertion above stays green.
  // The only way to tell them apart is a process with a different TZ, and
  // Node reads TZ once at start-up. Hence a child.
  const script =
    'import("./src/lib/sends/reminders/indicator.ts").then((m) => {' +
    'process.stdout.write(Intl.DateTimeFormat().resolvedOptions().timeZone + "|" + ' +
    'm.reminderDueDay(new Date("2026-12-10T23:30:00.000Z")));});';
  const out = execFileSync(process.execPath, ["--import", "tsx", "-e", script], {
    cwd: process.cwd(),
    env: { ...process.env, TZ: "Asia/Tokyo" },
    encoding: "utf8",
  });
  const [zone, day] = out.split("|");
  // Without this the arm would be vacuous on a host whose ICU data cannot
  // resolve the zone: it would silently fall back to UTC and pass for the
  // wrong reason.
  assert.equal(zone, "Asia/Tokyo", `the child did not take the timezone: ${out}`);
  assert.equal(day, "Dec 10", "23:30 UTC on the 10th is the 11th in Tokyo");
});

test("day offsets are 24-hour multiples, not calendar days", () => {
  // #52 says so explicitly. A send mailed at 20:00 on the 3rd is due at 20:00
  // on the 6th for day 3 — which is the 6th, not the 7th, and would be the
  // 7th under any "add N calendar days then snap to midnight" reading.
  const late = reminderIndicator({
    now: NOW,
    policy: { enabled: true, stopMode: "on_click" },
    steps: STEPS,
    send: send({ sentAt: new Date("2026-12-03T20:00:00.000Z") }),
    ledgerStepIds: [],
  });
  assert.equal(late.label, "Reminders on, next: day 3 (Dec 6)");
  assert.match(late.title, /2026-12-06 20:00:00 UTC/);
});
