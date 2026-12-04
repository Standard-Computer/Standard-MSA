// SHA-5945 / GH #51 §1: who a bulk "Send now" mails, without a database.
//
// The eligibility rules are the whole risk in this card. A rule that is too
// loose mails a customer an agreement twice; a rule that is too tight leaves
// the row an operator is actually trying to fix sitting unsent, which is the
// bug Sean reported in the first place. So they are a PURE function over the
// four facts they read, and this file is the matrix.
//
// THE CASE TO LOOK FOR is "failed, never sent is ELIGIBLE". `deliveryStateFor`
// tests the failure branch first, so a send whose only attempt was rejected
// renders as "Delivery failed" and NEVER as "Not sent" — keying eligibility
// off that column would have silently skipped exactly the row a bulk send
// exists to mail. It is asserted below both directly and against its own
// Delivery column, so the two can never drift back together.
//
// The rule-2-vs-rule-3 distinction is tested as a distinction and not just as
// two skips: "already sent" and "already queued" are different sentences for
// an operator ("use Resend" vs "wait"), and rule 3 is the double-click guard,
// which is why it is not folded into rule 2.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DELIVERED_OUTBOUND_STATUSES,
  FAILED_OUTBOUND_STATUSES,
  PENDING_OUTBOUND_STATUSES,
  deliveryStateFor,
} from "../../src/lib/sends/deliveryState";
import {
  sendNowSkipReason,
  sendNowSummary,
  summariseSendNowSkips,
  type SendNowRow,
} from "../../src/lib/sends/sendNow";
import { BULK_SKIP_CODE_NAME, bulkSkipReason } from "../../src/lib/sends/selection";

const SENT = [{ type: "sent" }];
const CREATED = [{ type: "created" }];

/** The selection's own verdict for a live, unsigned, in-force send. */
const LIVE = bulkSkipReason({ acceptance: null, documentVersion: { document: { retiredAt: null } } });

/** A candidate with everything mailable, overridden per case. */
function candidate(over: Partial<Parameters<typeof sendNowSkipReason>[0]> = {}) {
  return {
    skip: LIVE,
    email: "dana@mail.example.test",
    events: CREATED as readonly { type: string }[],
    outbounds: [] as readonly { status: string }[],
    ...over,
  };
}

test("the live, unsigned, never-mailed send is ELIGIBLE", () => {
  assert.equal(LIVE, null, "the fixture must be a send the selection does not skip");
  assert.equal(sendNowSkipReason(candidate()), null);
});

test("FAILED, NEVER SENT is eligible — the row a bulk send exists to mail", () => {
  // The case a reviewer comes looking for. One rejected attempt, no `sent`
  // event, nothing pending.
  const failed = candidate({ outbounds: [{ status: "failed" }] });
  assert.equal(sendNowSkipReason(failed), null, "a failed attempt is a reason to send, not to skip");
  assert.equal(sendNowSkipReason(candidate({ outbounds: [{ status: "bounced" }] })), null);

  // And the reason this cannot be read off the display column: that column
  // says "failed", never "notSent", for the very same row.
  assert.equal(
    deliveryStateFor({ events: failed.events }, [{ status: "failed", lastError: "refused" }]).state,
    "failed",
    "eligibility must not be `deliveryStateFor(...) === \"notSent\"`",
  );
});

test("a `sent` event skips as alreadySent, pointing at Resend", () => {
  const skip = sendNowSkipReason(candidate({ events: SENT }));
  assert.equal(skip?.code, "alreadySent");
  assert.match(skip?.title ?? "", /Resend/);
});

test("a DELIVERED outbound row with NO `sent` event skips as alreadySent", () => {
  // SHA-5956, found in review of this PR. `attemptDelivery` commits the
  // outbound row's `sent` status atomically and only THEN projects onto the
  // trail, through a function that swallows every error — so "delivered, but
  // the trail never heard" is a durable resting state. Reading only the trail
  // here mails the customer a second copy, and the row is sitting in the "Not
  // sent" chip that bulk Send now is driven from while it happens.
  for (const status of DELIVERED_OUTBOUND_STATUSES) {
    const skip = sendNowSkipReason(candidate({ events: CREATED, outbounds: [{ status }] }));
    assert.equal(skip?.code, "alreadySent", `${status} means the recipient already has it`);
    assert.match(skip?.title ?? "", /Resend/);
  }

  // The Delivery column already reads this row as "Sent" off the outbound
  // row, so the two halves of the product now agree about it.
  assert.equal(
    deliveryStateFor({ events: CREATED }, [{ status: "sent", lastError: null }]).state,
    "notSent",
    "the COLUMN still reads the trail — which is exactly why eligibility cannot",
  );

  // And the widening stopped where it had to: a delivered row claims the
  // send, a failed one does not.
  for (const status of FAILED_OUTBOUND_STATUSES) {
    assert.equal(
      sendNowSkipReason(candidate({ events: CREATED, outbounds: [{ status }] })),
      null,
      `${status} must stay ELIGIBLE — it is the reason to send, not a claim`,
    );
  }
  // A delivered row wins over a pending one: "they have it" outranks "a copy
  // is on its way".
  assert.equal(
    sendNowSkipReason(candidate({ outbounds: [{ status: "queued" }, { status: "sent" }] }))?.code,
    "alreadySent",
  );
});

test("the three outbound status lists partition the vocabulary", () => {
  // The claim `CLAIMING_OUTBOUND_STATUSES` rests on: every status an
  // EmailOutbound row can hold is classified exactly once, so a seventh
  // status cannot quietly land in none of them and read as "no claim, send
  // it". The vocabulary is `prisma/schema.prisma`'s, documented on
  // `OutboundSummary.status`.
  const vocabulary = ["queued", "sending", "sent", "failed", "bounced", "complained"];
  const classified = [
    ...PENDING_OUTBOUND_STATUSES,
    ...FAILED_OUTBOUND_STATUSES,
    ...DELIVERED_OUTBOUND_STATUSES,
  ];
  assert.equal(new Set(classified).size, classified.length, "a status is in two lists");
  assert.deepEqual([...classified].sort(), [...vocabulary].sort());
});

test("a PENDING outbound skips as inFlight — the double-click guard", () => {
  // Both pending statuses, because `sendEmail` inserts at "sending" and a
  // retryable failure leaves "queued": the guard has to catch either.
  for (const status of ["queued", "sending"]) {
    const skip = sendNowSkipReason(candidate({ outbounds: [{ status }] }));
    assert.equal(skip?.code, "inFlight", `${status} must be treated as in flight`);
  }
});

test("alreadySent and inFlight stay DIFFERENT reasons, and sent wins", () => {
  const sent = sendNowSkipReason(candidate({ events: SENT }));
  const queued = sendNowSkipReason(candidate({ outbounds: [{ status: "queued" }] }));
  assert.notEqual(sent?.code, queued?.code);
  assert.notEqual(sent?.label, queued?.label);
  // Rule 2 before rule 3: a send that has gone out AND has a retry queued is
  // "already sent" — the operator's next move is Resend, not "wait".
  assert.equal(
    sendNowSkipReason(candidate({ events: SENT, outbounds: [{ status: "queued" }] }))?.code,
    "alreadySent",
  );
});

test("an unusable address skips as noAddress", () => {
  for (const email of ["", "not-an-address", "two words@example.test", "dana@localhost"]) {
    assert.equal(sendNowSkipReason(candidate({ email }))?.code, "noAddress", email);
  }
});

test("the SELECTION's skip is returned unchanged, and is tested FIRST", () => {
  // Same order as the row chip, so this function and the chip cannot
  // disagree about a row both of them describe.
  const signed = bulkSkipReason({
    acceptance: { sendId: 1 },
    documentVersion: { document: { retiredAt: null } },
  });
  const superseded = bulkSkipReason({
    acceptance: null,
    documentVersion: { document: { retiredAt: new Date("2026-11-01T00:00:00Z") } },
  });
  assert.equal(signed?.code, "signed");
  assert.equal(superseded?.code, "superseded");

  // Identity, not a copy: "return it unchanged" is the rule.
  assert.equal(sendNowSkipReason(candidate({ skip: signed })), signed);
  assert.equal(sendNowSkipReason(candidate({ skip: superseded })), superseded);
  // And first: a signed send that is ALSO unmailable for every other reason
  // still reads as signed.
  assert.equal(
    sendNowSkipReason({
      skip: signed,
      email: "nonsense",
      events: SENT,
      outbounds: [{ status: "queued" }],
    }),
    signed,
  );
});

test("every skip reason reads as a skip and names itself for the breakdown", () => {
  const reasons = [
    sendNowSkipReason(candidate({ events: SENT })),
    sendNowSkipReason(candidate({ outbounds: [{ status: "queued" }] })),
    sendNowSkipReason(candidate({ email: "nope" })),
  ];
  for (const reason of reasons) {
    assert.ok(reason, "a skip was expected");
    assert.match(reason.label, /^Skipped: /);
    assert.ok(BULK_SKIP_CODE_NAME[reason.code], `${reason.code} needs a breakdown name`);
    assert.doesNotMatch(
      BULK_SKIP_CODE_NAME[reason.code],
      /Skipped/,
      "the breakdown name is a noun phrase, not the chip's sentence",
    );
  }
});

// ── The confirm sentence's breakdown ───────────────────────────────────────

function row(skipCode: string | null, id: number): SendNowRow {
  const send = { id, email: `r${id}@mail.example.test`, fullName: null, companyName: null, skip: null };
  if (skipCode === null) return { send, skip: null };
  return { send, skip: { code: skipCode as "signed", label: `Skipped: ${skipCode}`, title: "" } };
}

test("the breakdown counts each reason once, in the rows' own order", () => {
  const rows = [row(null, 1), row("alreadySent", 2), row("superseded", 3), row("alreadySent", 4)];
  assert.deepEqual(summariseSendNowSkips(rows), [
    { code: "alreadySent", count: 2 },
    { code: "superseded", count: 1 },
  ]);
  assert.deepEqual(summariseSendNowSkips([row(null, 1)]), [], "nothing skipped, nothing to break down");
});

// ── The result line ────────────────────────────────────────────────────────

test("the result line is short, counts only, and ok tracks FAILURES", () => {
  assert.deepEqual(sendNowSummary({ sent: 37, failed: 0, skipped: 0 }), {
    ok: true,
    message: "Sent 37.",
  });
  // GH #51's own example shape.
  assert.deepEqual(sendNowSummary({ sent: 37, failed: 1, skipped: 2 }), {
    ok: false,
    message: "Sent 37 · skipped 2 · 1 failed.",
  });
  // Nothing eligible is not a failure: every row was refused per row, with
  // its reason on the confirm screen the operator just read.
  assert.deepEqual(sendNowSummary({ sent: 0, failed: 0, skipped: 5 }), {
    ok: true,
    message: "Sent 0 · skipped 5 — every selected send was skipped, so no email went out.",
  });
  assert.equal(sendNowSummary({ sent: 0, failed: 3, skipped: 0 }).ok, false);
});

// The LOOP — `runSendNow` — is not tested here on purpose: it re-reads each
// send from the database immediately before mailing it, which is the whole
// point of it, so a version of it with that read stubbed out would be testing
// a different function. It is driven against a real database, with only the
// dispatch faked, in tests/sends/send-now-db.test.ts.
