// Lifecycle status roll-up and the funnel (SHA-2959).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  FUNNEL_STAGES,
  RECIPIENT_COLUMNS,
  REMINDED_LABEL,
  SEND_EVENT_TYPES,
  SEND_STATUSES,
  advanceStatus,
  firstEventTimes,
  funnelFor,
  isSendEventType,
  readSeconds,
  reminderCountFor,
  remindedSendCount,
  rollUpStatus,
  statusForEvent,
  statusRank,
} from "../../src/lib/sends/lifecycle";

const trail = (...types: string[]) => types.map((type) => ({ type }));

test("status only ever moves forward", () => {
  assert.equal(advanceStatus("created", "sent"), "sent");
  assert.equal(advanceStatus("opened", "delivered"), "opened", "a late delivered must not regress");
  assert.equal(advanceStatus("accepted", "sent"), "accepted");
  assert.equal(advanceStatus("accepted", "opened"), "accepted");
});

test("a late bounce webhook cannot un-accept a signed agreement", () => {
  // The exact data-loss bug monotonic ranks exist to prevent: the recipient
  // signs, then a provider retries a bounce signal for the same message.
  assert.equal(rollUpStatus(trail("created", "sent", "opened", "accepted", "bounced")), "accepted");
  assert.equal(advanceStatus("accepted", "bounced"), "accepted");
});

test("accepting after a decline wins; declining does not outrank a bounce backwards", () => {
  assert.equal(rollUpStatus(trail("created", "sent", "declined", "accepted")), "accepted");
  assert.equal(rollUpStatus(trail("created", "sent", "bounced")), "bounced");
  assert.equal(advanceStatus("bounced", "declined"), "declined");
});

test("clicked and viewed fold onto opened — the status column has no rung for them", () => {
  assert.equal(statusForEvent("clicked"), "opened");
  assert.equal(statusForEvent("viewed"), "opened");
  assert.equal(rollUpStatus(trail("created", "sent", "viewed")), "opened");
});

// ── `reminder_sent` has NO status effect (SHA-5898 / GH #52) ───────────────
//
// The delicate half of the reminder lane. `Send.status` is a monotonic cache
// of an append-only evidence log, and `rollUpStatus` is the REBUILD path the
// acceptance snapshot uses — so a reminder landing in a trail must change
// neither, or the same agreement rebuilds to a different status than it was
// accepted at.

test("reminder_sent declares no status, and advanceStatus returns the current one unchanged", () => {
  assert.equal(statusForEvent("reminder_sent"), null);
  // From every status in the vocabulary, including the terminal ones.
  for (const status of SEND_STATUSES) {
    assert.equal(
      advanceStatus(status, "reminder_sent"),
      status,
      `a reminder must not move a send at ${status}`,
    );
  }
  // And it does not heal or overwrite an unrecognised stored value either:
  // identity means identity.
  assert.equal(advanceStatus("nonsense", "reminder_sent"), "nonsense");
});

test("a trail with reminders rolls up IDENTICALLY to the same trail without them", () => {
  // The evidence-rebuild property, stated as an equality rather than as a
  // list of expected statuses: whatever the roll-up produces, reminders are
  // invisible to it. Reminders are interleaved everywhere that matters —
  // between sent and accepted, before sent, and after the terminal event.
  const cases: string[][] = [
    ["created", "sent", "accepted"],
    ["created", "sent", "delivered", "opened", "accepted"],
    ["created", "sent", "declined"],
    ["created", "sent", "bounced"],
    ["created", "sent"],
    ["created"],
  ];
  for (const types of cases) {
    const clean = rollUpStatus(trail(...types));
    const nagged = rollUpStatus(
      trail("reminder_sent", ...types.flatMap((t) => [t, "reminder_sent"])),
    );
    assert.equal(nagged, clean, `[${types.join(", ")}] must roll up the same with reminders in it`);
  }
  // Spelled out once for the case #52 names: a reminder between sent and
  // accepted leaves the send accepted, not sent.
  assert.equal(rollUpStatus(trail("created", "sent", "reminder_sent", "accepted")), "accepted");
});

test("reminder_sent is NOT a funnel rung and does not inflate the Sent count", () => {
  // #52: a reminder is not a rung the recipient reached, and Part C adds a
  // separate "Reminded" figure. It must also never be counted as a `sent`.
  assert.equal(
    (FUNNEL_STAGES as readonly string[]).includes("reminder_sent"),
    false,
    "reminder_sent must not be a funnel stage",
  );
  const funnel = funnelFor([
    { events: trail("created", "sent", "reminder_sent", "reminder_sent", "delivered") },
    // Reminded but, impossibly, never sent: still not counted as sent.
    { events: trail("created", "reminder_sent") },
  ]);
  assert.equal(funnel.total, 2);
  assert.equal(funnel.sent, 1, "two reminders on one send are not two sends, and not a send");
  assert.equal(funnel.delivered, 1);
  assert.equal(funnel.accepted, 0);
});

// The other half of #52's sentence, and the IOU the test above wrote: "counts
// in the funnel as a SEPARATE 'Reminded' figure, not as `Sent`". The assertion
// above is the negative half and it passes whether or not the figure exists,
// so on its own it let an absent feature read as a satisfied requirement.
// These are the positive half.
test("remindedSendCount is the separate Reminded figure, counted per SEND", () => {
  assert.equal(
    remindedSendCount([
      { events: trail("created", "sent", "reminder_sent", "reminder_sent", "delivered") },
      { events: trail("created", "sent", "reminder_sent") },
      { events: trail("created", "sent", "delivered", "accepted") },
    ]),
    2,
    "two of the three sends were nagged; the third never was",
  );
  // Each send at most once, which is the rule the rungs use. Were this a
  // tally of emails it could exceed the page size and read as a bug.
  assert.equal(
    remindedSendCount([
      { events: trail("created", "sent", ...Array(5).fill("reminder_sent")) },
    ]),
    1,
    "five reminders to one recipient are one reminded send",
  );
  assert.equal(remindedSendCount([]), 0);
  assert.equal(
    remindedSendCount([{ events: trail("created", "sent") }]),
    0,
    "a send nobody chased must read 0, not blank",
  );
});

test("reminderCountFor counts the reminders on ONE send, for its own screen", () => {
  // The per-send screen shows the count rather than yes/no: a stage either
  // happened or did not, but "how many times have we chased this person" is
  // the question asked before chasing them again.
  assert.equal(reminderCountFor({ events: trail("created", "sent") }), 0);
  assert.equal(reminderCountFor({ events: trail("created", "sent", "reminder_sent") }), 1);
  assert.equal(
    reminderCountFor({
      events: trail("created", "sent", "reminder_sent", "delivered", "reminder_sent"),
    }),
    2,
    "reminders are counted wherever they sit in the trail",
  );
  // `reminder_stopped` is the recipient asking for fewer emails. It is not a
  // reminder we sent, and must not be counted as one.
  assert.equal(
    reminderCountFor({ events: trail("created", "sent", "reminder_sent", "reminder_stopped") }),
    1,
    "reminder_stopped is not a reminder sent",
  );
});

test("the Reminded figure is independent of every funnel rung", () => {
  // The guard against the two ways this could regress into the funnel: a
  // reminder must not add to any rung, and a rung must not add to Reminded.
  const nagged = [{ events: trail("created", "sent", "reminder_sent") }];
  const funnel = funnelFor(nagged);
  for (const stage of FUNNEL_STAGES) {
    if (stage === "sent") continue;
    assert.equal(funnel[stage], 0, `reminder_sent leaked into the ${stage} rung`);
  }
  assert.equal(remindedSendCount([{ events: trail("created", "sent", "delivered") }]), 0);
  assert.equal(REMINDED_LABEL, "Reminded");
});

// ── The letter events have NO status effect (SHA-5899 / GH #54) ────────────
//
// Same delicate property as the reminder events above, and the same reason:
// `rollUpStatus` is the REBUILD path the acceptance snapshot uses, so an
// event landing in a trail must leave it byte-identical or the same agreement
// rebuilds to a different status than it was accepted at.
//
// The specific lies these guard against are named per assertion: a letter is
// not a second `sent`, and Stannp's "delivered" is not this install's.

test("letter_created and letter_status declare no status, from every status", () => {
  for (const type of ["letter_created", "letter_status"] as const) {
    assert.equal(statusForEvent(type), null, `${type} must declare no status`);
    for (const status of SEND_STATUSES) {
      assert.equal(
        advanceStatus(status, type),
        status,
        `${type} must not move a send at ${status}`,
      );
    }
    // Identity means identity: it does not heal an unrecognised value either.
    assert.equal(advanceStatus("nonsense", type), "nonsense");
  }
});

test("a mailed send rolls up IDENTICALLY to the same trail without the letter", () => {
  // Stated as an equality rather than as expected statuses: whatever the
  // roll-up produces, letters are invisible to it. Interleaved everywhere
  // that matters, including after the terminal event.
  const cases: string[][] = [
    ["created", "sent", "accepted"],
    ["created", "sent", "delivered", "opened", "accepted"],
    ["created", "sent", "declined"],
    ["created", "sent", "bounced"],
    ["created", "sent"],
    ["created"],
  ];
  for (const types of cases) {
    const clean = rollUpStatus(trail(...types));
    const mailed = rollUpStatus(
      trail(
        "letter_created",
        ...types.flatMap((t) => [t, "letter_created", "letter_status"]),
      ),
    );
    assert.equal(mailed, clean, `[${types.join(", ")}] must roll up the same with a letter in it`);
  }
  // Spelled out for the two tempting mistakes. A letter about an accepted
  // agreement leaves it accepted...
  assert.equal(
    rollUpStatus(trail("created", "sent", "accepted", "letter_created", "letter_status")),
    "accepted",
  );
  // ...and a letter about a send whose EMAIL bounced leaves it bounced. Were
  // `letter_created` a `sent`, our own action would hide the bounce.
  assert.equal(
    rollUpStatus(trail("created", "sent", "bounced", "letter_created")),
    "bounced",
    "posting a letter must not paper over a bounced email",
  );
  // And `letter_status` is not `delivered`: Stannp's delivered is an envelope
  // at an address, this column's is an email at a mail server. A send only
  // ever mailed on paper has not been delivered by email.
  assert.equal(rollUpStatus(trail("created", "letter_created", "letter_status")), "created");
});

test("the letter events are NOT funnel rungs and inflate no figure", () => {
  for (const type of ["letter_created", "letter_status"]) {
    assert.equal(
      (FUNNEL_STAGES as readonly string[]).includes(type),
      false,
      `${type} must not be a funnel stage`,
    );
  }
  const funnel = funnelFor([
    { events: trail("created", "letter_created", "letter_status", "letter_status") },
    { events: trail("created", "sent", "letter_created") },
  ]);
  assert.equal(funnel.total, 2);
  assert.equal(funnel.sent, 1, "a letter is not a send");
  assert.equal(funnel.delivered, 0, "a letter's status is not an email delivery");
  assert.equal(funnel.accepted, 0);

  // Nor are they reminders — `reminderCountFor` counts `reminder_sent` and
  // nothing else, so a mailed send does not read as a chased one.
  assert.equal(
    reminderCountFor({ events: trail("created", "sent", "letter_created", "letter_status") }),
    0,
  );
  assert.equal(
    remindedSendCount([{ events: trail("created", "sent", "letter_created") }]),
    0,
  );
});

test("the SendEvent vocabulary matches prisma/schema.prisma's documented comment", () => {
  // The two lists are mirrors of each other and nothing but a reader's
  // discipline kept them in step before this (SHA-5898 found them already
  // unasserted). The schema comment is what a person reads to learn what may
  // be in the column; a type that exists in code and not there is a type
  // nobody knows about.
  const schema = readFileSync(
    path.join(import.meta.dirname, "..", "..", "prisma", "schema.prisma"),
    "utf8",
  );
  const model = /model SendEvent \{[\s\S]*?\n\}/.exec(schema);
  assert.ok(model, "could not find model SendEvent in prisma/schema.prisma");
  const documented = /type\s+String \/\/ ([a-z_|]+)/.exec(model[0]);
  assert.ok(documented, "SendEvent.type must carry its vocabulary as a trailing comment");
  assert.deepEqual(
    documented[1].split("|"),
    [...SEND_EVENT_TYPES],
    "prisma/schema.prisma's SendEvent.type comment and SEND_EVENT_TYPES have drifted",
  );

  // The same mirror for the status column.
  const send = /model Send \{[\s\S]*?\n\}/.exec(schema);
  assert.ok(send, "could not find model Send in prisma/schema.prisma");
  const statuses = /status\s+String\s+@default\("created"\) \/\/ ([a-z|]+)/.exec(send[0]);
  assert.ok(statuses, "Send.status must carry its vocabulary as a trailing comment");
  // Order differs between the two (the schema comment predates the rank
  // order), so this is a set comparison — what matters is that neither list
  // holds a value the other does not.
  assert.deepEqual(
    statuses[1].split("|").sort(),
    [...SEND_STATUSES].sort(),
    "prisma/schema.prisma's Send.status comment and SEND_STATUSES have drifted",
  );
});

test("an unrecognised stored status heals on the next event instead of freezing", () => {
  assert.equal(statusRank("nonsense"), -1);
  assert.equal(advanceStatus("nonsense", "sent"), "sent");
});

test("unknown event types are ignored by the roll-up, never crash it", () => {
  assert.equal(isSendEventType("teleported"), false);
  assert.equal(rollUpStatus(trail("created", "teleported", "sent")), "sent");
});

test("the funnel counts each stage once per send, from the trail not the status", () => {
  const sends = [
    // Opened three times then accepted: counts once for opened AND for accepted,
    // which a status tally could not express since a row holds one status.
    { events: trail("created", "sent", "delivered", "opened", "opened", "opened", "accepted") },
    { events: trail("created", "sent", "bounced") },
    { events: trail("created") },
  ];
  const funnel = funnelFor(sends);
  assert.equal(funnel.total, 3);
  assert.equal(funnel.sent, 2);
  assert.equal(funnel.delivered, 1);
  assert.equal(funnel.opened, 1, "three opens of one send is one opened send");
  assert.equal(funnel.accepted, 1);
  assert.equal(funnel.bounced, 1);
  assert.equal(funnel.declined, 0);
  assert.equal(funnel.clicked, 0);

  const empty = funnelFor([]);
  assert.equal(empty.total, 0);
  for (const stage of FUNNEL_STAGES) assert.equal(empty[stage], 0);
});

// ── Per-recipient trail columns (SHA-4504 / GH #21) ─────────────────────────

const at = (iso: string) => new Date(iso);
const timed = (...pairs: [string, string][]) =>
  pairs.map(([type, iso]) => ({ type, occurredAt: at(iso) }));

test("a delivered+opened+clicked+accepted trail shows all four columns with first-event times", () => {
  // AC 6's first fixture: the row Sean asked for — received, opened, clicked
  // and signed all visible per recipient, each with its first-event time.
  const first = firstEventTimes(
    timed(
      ["created", "2026-11-27T10:00:00Z"],
      ["sent", "2026-11-27T10:01:00Z"],
      ["delivered", "2026-11-27T10:02:00Z"],
      ["opened", "2026-11-27T10:05:00Z"],
      ["clicked", "2026-11-27T10:06:00Z"],
      ["accepted", "2026-11-27T10:10:00Z"],
    ),
  );
  assert.deepEqual(first.delivered, at("2026-11-27T10:02:00Z"));
  assert.deepEqual(first.opened, at("2026-11-27T10:05:00Z"));
  assert.deepEqual(first.clicked, at("2026-11-27T10:06:00Z"));
  assert.deepEqual(first.accepted, at("2026-11-27T10:10:00Z"));
  assert.equal(first.declined, null);
  assert.equal(first.bounced, null);
});

test("a send with only `sent` shows every other column empty", () => {
  const first = firstEventTimes(timed(["sent", "2026-11-27T10:01:00Z"]));
  assert.deepEqual(first.sent, at("2026-11-27T10:01:00Z"));
  for (const type of SEND_EVENT_TYPES) {
    if (type !== "sent") assert.equal(first[type], null, `${type} must be empty`);
  }
});

test("clicked is visible per recipient even though the status stays opened", () => {
  // The whole point of the column: status folds clicked onto opened, so only
  // the trail can show it.
  const trail = timed(
    ["created", "2026-11-27T10:00:00Z"],
    ["sent", "2026-11-27T10:01:00Z"],
    ["opened", "2026-11-27T10:05:00Z"],
    ["clicked", "2026-11-27T10:06:00Z"],
  );
  assert.equal(rollUpStatus(trail), "opened");
  assert.deepEqual(firstEventTimes(trail).clicked, at("2026-11-27T10:06:00Z"));
});

test("the FIRST occurrence wins, even when a late projection lands out of order", () => {
  // Array order deliberately disagrees with timestamp order for BOTH types:
  // the earliest occurrence sits later in the trail array, as a provider
  // webhook projected after the fact leaves it. Taking first-in-array-order
  // instead of the minimum fails here.
  const first = firstEventTimes(
    timed(
      ["opened", "2026-11-27T11:00:00Z"],
      ["opened", "2026-11-27T10:05:00Z"],
      ["delivered", "2026-11-27T10:30:00Z"],
      ["delivered", "2026-11-27T10:02:00Z"],
    ),
  );
  assert.deepEqual(first.opened, at("2026-11-27T10:05:00Z"));
  assert.deepEqual(first.delivered, at("2026-11-27T10:02:00Z"));
});

test("unknown event types are skipped entirely, never crash, never become keys", () => {
  const first = firstEventTimes(
    timed(["teleported", "2026-11-27T10:00:00Z"], ["sent", "2026-11-27T10:01:00Z"]),
  );
  assert.deepEqual(first.sent, at("2026-11-27T10:01:00Z"));
  for (const type of SEND_EVENT_TYPES) {
    if (type !== "sent") assert.equal(first[type], null);
  }
  // The guard, held: a foreign type must not be accumulated under its own key.
  assert.equal("teleported" in first, false, "foreign event type leaked into the result");
});

test("the column labels carry Sean's vocabulary onto the schema's events", () => {
  // "Received" is the UI word for the `delivered` event and "Signed" for
  // `accepted` — renaming either column or remapping its event is a spec
  // break (GH #21 AC 2), so the mapping is pinned exactly.
  const byLabel = Object.fromEntries(RECIPIENT_COLUMNS.map((c) => [c.label, c.event]));
  assert.deepEqual(byLabel, {
    Sent: "sent",
    Received: "delivered",
    Opened: "opened",
    Clicked: "clicked",
    Viewed: "viewed",
    Signed: "accepted",
  });
  // Opened and Clicked are distinct columns, in funnel order.
  assert.deepEqual(
    RECIPIENT_COLUMNS.map((c) => c.event),
    ["sent", "delivered", "opened", "clicked", "viewed", "accepted"],
  );
});

test("read seconds sum across viewed pings and ignore junk meta", () => {
  const events = [
    { type: "viewed", metaJson: '{"seconds":15}' },
    { type: "viewed", metaJson: '{"seconds":12}' },
    { type: "viewed", metaJson: "not json" },
    { type: "viewed", metaJson: '{"seconds":-5}' },
    { type: "viewed", metaJson: '{"seconds":"ten"}' },
    { type: "opened", metaJson: '{"seconds":999}' },
  ];
  assert.equal(readSeconds(events), 27, "only well-formed positive viewed pings count");
});
