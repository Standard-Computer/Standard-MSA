// SHA-5823 / GH #39, the pure half: the display contract that makes a decline
// unmistakable, the install time zone, and the evidence document's blocks.
//
// No database and no PDF bytes here — tests/sends/evidence-pdf-db.test.ts
// does both against a real send. What is held here is every decision that
// does not need either, which is most of them.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  FUNNEL_LABEL,
  FUNNEL_STAGES,
  OUTCOME_EVENTS,
  SEND_STATUSES,
  SEND_STATUS_LABEL,
  firstEventTimes,
  funnelFor,
  outcomeEntries,
  sendStatusLabel,
  summarizeEventMeta,
} from "../../src/lib/sends/lifecycle";
import {
  evidenceBlocks,
  evidenceFilename,
  bothStamps,
  orUnknown,
  UNKNOWN,
  type EvidenceDocument,
} from "../../src/lib/sends/evidenceDoc";
import { blocksPlainText } from "../../src/lib/legal/pdfBlocks";
import { formatInZone, formatUtc, installTimeZone, resolveTimeZone, stamps, UTC } from "../../src/lib/time/zone";

const at = (iso: string) => new Date(iso);

// ── The display contract (GH #39 part 1) ────────────────────────────────────

test("every status and every funnel rung has a written label", () => {
  // The whole defect was a raw lower-case value in a column a human reads.
  // A map with a hole in it is how one rung quietly goes back to raw.
  for (const status of SEND_STATUSES) {
    const label = SEND_STATUS_LABEL[status];
    assert.ok(label, `no label for status ${status}`);
    assert.notEqual(label, status, `${status} must not render as the raw stored value`);
    assert.match(label, /^[A-Z]/);
  }
  for (const stage of FUNNEL_STAGES) {
    assert.ok(FUNNEL_LABEL[stage], `no label for funnel rung ${stage}`);
    assert.match(FUNNEL_LABEL[stage], /^[A-Z]/);
  }
  // Sean's two words, by name.
  assert.equal(SEND_STATUS_LABEL.declined, "Declined");
  assert.equal(FUNNEL_LABEL.declined, "Declined");
  assert.equal(SEND_STATUS_LABEL.accepted, "Accepted");
});

test("a stored status nobody recognises is still readable, never blank", () => {
  // advanceStatus treats an unknown stored status as behind everything and
  // heals it on the next event, so the column must show what the row says
  // while it waits rather than swallowing it.
  assert.equal(sendStatusLabel("declined"), "Declined");
  assert.equal(sendStatusLabel("quarantined"), "Quarantined");
  assert.equal(sendStatusLabel(""), UNKNOWN);
});

test("Outcome names a decline with its time, and is empty only in flight", () => {
  const inFlight = firstEventTimes([
    { type: "created", occurredAt: at("2026-12-03T16:00:00Z") },
    { type: "sent", occurredAt: at("2026-12-03T16:01:00Z") },
    { type: "opened", occurredAt: at("2026-12-03T16:05:00Z") },
  ]);
  assert.deepEqual(outcomeEntries(inFlight), [], "no ending yet is the only em-dash case");

  const declined = outcomeEntries(
    firstEventTimes([
      { type: "sent", occurredAt: at("2026-12-03T16:01:00Z") },
      { type: "declined", occurredAt: at("2026-12-03T16:14:00Z") },
    ]),
  );
  assert.equal(declined.length, 1);
  assert.equal(declined[0].label, "Declined");
  assert.equal(declined[0].at.toISOString(), "2026-12-03T16:14:00.000Z");
});

test("Outcome answers for an acceptance too, so an empty cell never means 'ignore me'", () => {
  // The row in Sean's screenshot: accepted, and Outcome said nothing.
  const accepted = outcomeEntries(
    firstEventTimes([
      { type: "sent", occurredAt: at("2026-12-03T16:01:00Z") },
      { type: "accepted", occurredAt: at("2026-12-03T16:14:00Z") },
    ]),
  );
  assert.deepEqual(
    accepted.map((o) => o.label),
    ["Accepted"],
  );
});

test("an accept after a decline keeps BOTH, oldest first — the decline is not erased", () => {
  // The status column legitimately reads Accepted here, because `accepted`
  // outranks `declined`. Outcome is where the refusal has to survive.
  const entries = outcomeEntries(
    firstEventTimes([
      { type: "declined", occurredAt: at("2026-12-03T16:14:00Z") },
      { type: "accepted", occurredAt: at("2026-12-03T17:02:00Z") },
    ]),
  );
  assert.deepEqual(
    entries.map((o) => `${o.label} ${o.at.toISOString()}`),
    ["Declined 2026-12-03T16:14:00.000Z", "Accepted 2026-12-03T17:02:00.000Z"],
  );

  // And the reverse order of the same two events reports the same two facts
  // — the list is sorted by when they happened, not by trail order.
  const reversed = outcomeEntries(
    firstEventTimes([
      { type: "accepted", occurredAt: at("2026-12-03T17:02:00Z") },
      { type: "declined", occurredAt: at("2026-12-03T16:14:00Z") },
    ]),
  );
  assert.deepEqual(reversed.map((o) => o.label), ["Declined", "Accepted"]);
});

test("a bounce is an outcome, and OUTCOME_EVENTS is exactly the terminal three", () => {
  assert.deepEqual([...OUTCOME_EVENTS], ["declined", "accepted", "bounced"]);
  const bounced = outcomeEntries(
    firstEventTimes([{ type: "bounced", occurredAt: at("2026-12-03T16:02:00Z") }]),
  );
  assert.deepEqual(bounced.map((o) => o.label), ["Bounced"]);
});

test("the declined funnel counter counts a declined send, once", () => {
  // GH #39: "the declined counter includes it", held by a test. Counted from
  // the trail, so a send that declined and then accepted counts in both.
  const funnel = funnelFor([
    { events: [{ type: "sent" }, { type: "opened" }, { type: "declined" }] },
    { events: [{ type: "sent" }, { type: "declined" }, { type: "declined" }, { type: "accepted" }] },
    { events: [{ type: "sent" }, { type: "accepted" }] },
  ]);
  assert.equal(funnel.declined, 2, "two of the three sends reached declined");
  assert.equal(funnel.accepted, 2);
  assert.equal(funnel.total, 3);
});

// ── The Detail cell (a frozen body must not land in a table cell) ───────────

test("the Detail summary elides a frozen body by length and keeps the rest", () => {
  const meta = JSON.stringify({
    reason: "Not proceeding",
    country: "US",
    bodyMarkdown: "x".repeat(40_000),
    bodyHash: "a".repeat(64),
  });
  const summary = summarizeEventMeta(meta);
  assert.ok(summary.length < 200, `summary is ${summary.length} chars, not a contract`);
  assert.doesNotMatch(summary, /xxxx/, "the body itself must never reach the cell");
  assert.match(summary, /bodyMarkdown: 40000 chars/, "but it must say the body was frozen");
  assert.match(summary, /reason: Not proceeding/);
  assert.match(summary, /country: US/);
});

test("the Detail summary shows an empty or malformed blob as itself", () => {
  assert.equal(summarizeEventMeta("{}"), UNKNOWN);
  assert.equal(summarizeEventMeta(""), UNKNOWN);
  assert.equal(summarizeEventMeta("not json at all"), "not json at all");
  assert.equal(summarizeEventMeta("[1,2]"), "[1,2]");
  assert.equal(summarizeEventMeta(JSON.stringify({ seconds: 42 })), "seconds: 42");
});

// ── The install time zone (GH #39 part 2, "do not silently assume CST") ─────

test("an unset, blank or unusable zone resolves to UTC and never to a guess", () => {
  assert.equal(resolveTimeZone(undefined), UTC);
  assert.equal(resolveTimeZone(null), UTC);
  assert.equal(resolveTimeZone(""), UTC);
  assert.equal(resolveTimeZone("   "), UTC);
  assert.equal(resolveTimeZone("Mars/Olympus_Mons"), UTC);
  assert.equal(resolveTimeZone("America/Chicago"), "America/Chicago");
  assert.equal(resolveTimeZone("  America/Chicago  "), "America/Chicago");
});

test("the install zone is read from MSP_TIME_ZONE, and the default is UTC", () => {
  const held = process.env.MSP_TIME_ZONE;
  try {
    delete process.env.MSP_TIME_ZONE;
    assert.equal(installTimeZone(), UTC, "an install that said nothing is UTC, not CST");
    process.env.MSP_TIME_ZONE = "America/Chicago";
    assert.equal(installTimeZone(), "America/Chicago");
    process.env.MSP_TIME_ZONE = "Not/AZone";
    assert.equal(installTimeZone(), UTC, "a typo falls back rather than throwing on a download");
  } finally {
    if (held === undefined) delete process.env.MSP_TIME_ZONE;
    else process.env.MSP_TIME_ZONE = held;
  }
});

test("a stamp is ISO-ordered, ASCII, and labelled with the zone at that instant", () => {
  const winter = at("2026-12-03T16:14:02Z");
  const summer = at("2026-07-03T16:14:02Z");

  assert.equal(formatUtc(winter), "2026-12-03 16:14:02 UTC");
  assert.equal(formatInZone(winter, "America/Chicago"), "2026-12-03 10:14:02 CST");
  // The same wall-clock input in July is CDT, an hour nearer UTC. A fixed
  // offset baked in anywhere would get exactly one of these two wrong.
  assert.equal(formatInZone(summer, "America/Chicago"), "2026-07-03 11:14:02 CDT");
  // Midnight is 00, not 24 — some ICU builds render hour12:false as 24.
  assert.match(formatInZone(at("2026-12-03T00:00:00Z"), UTC), /^2026-12-03 00:00:00/);

  // Drawable by the base-14 PDF fonts: printable ASCII only, so no narrow
  // no-break space from a locale-formatted time can reach pdf-lib.
  for (const zone of [UTC, "America/Chicago", "Asia/Kolkata", "Europe/Paris"]) {
    const text = formatInZone(winter, zone);
    assert.match(text, /^[\x20-\x7e]+$/, `${zone} rendered a character pdf-lib cannot draw: ${text}`);
  }
});

test("a UTC install prints one stamp, not the same clock time twice", () => {
  const when = at("2026-12-03T16:14:02Z");
  assert.deepEqual(stamps(when, UTC), { utc: "2026-12-03 16:14:02 UTC", local: null });
  assert.equal(bothStamps("2026-12-03 16:14:02 UTC", null), "2026-12-03 16:14:02 UTC");

  const local = stamps(when, "America/Chicago");
  assert.equal(local.local, "2026-12-03 10:14:02 CST");
  assert.equal(
    bothStamps(local.utc, local.local),
    "2026-12-03 16:14:02 UTC / 2026-12-03 10:14:02 CST",
  );
});

// ── The evidence document (GH #39 part 2) ───────────────────────────────────

const SIGNED_BODY = [
  "## 1. Parties",
  "",
  "This agreement is between Northwind IT and Acme Co, signed by Dana Rivers.",
  "",
  "| Service | Rate |",
  "| --- | --- |",
  "| Monitoring | per device |",
].join("\n");

function doc(overrides: Partial<EvidenceDocument> = {}): EvidenceDocument {
  return {
    header: {
      documentTitle: "Master Services Agreement",
      version: 2,
      publicId: "msa-v2-20261101",
      sendId: 12,
      linkId: "tok_abcdefghijklmnopqrstuvwxyz0123456789",
      mspName: "Northwind IT",
      recipientEmail: "dana@acme.test",
      recipientName: "Dana Rivers",
      outcome: "accepted",
      localZone: "America/Chicago",
      ...overrides.header,
    },
    agreementMarkdown: SIGNED_BODY,
    agreementNote: "The full text as signed.",
    events: [
      {
        event: "sent",
        utc: "2026-12-03 16:00:00 UTC",
        local: "2026-12-03 10:00:00 CST",
        ip: UNKNOWN,
        userAgent: UNKNOWN,
        geo: UNKNOWN,
        detail: UNKNOWN,
      },
      {
        event: "accepted",
        utc: "2026-12-03 16:14:02 UTC",
        local: "2026-12-03 10:14:02 CST",
        ip: "203.0.113.7",
        userAgent: "Mozilla/5.0 (Macintosh)",
        geo: "US / AR",
        detail: "acceptorName: Dana Rivers",
      },
    ],
    signature: {
      typedName: "Dana Rivers",
      email: "dana@acme.test",
      ip: "203.0.113.7",
      utc: "2026-12-03 16:14:02 UTC",
      local: "2026-12-03 10:14:02 CST",
      outcome: "accepted",
      bodySha256: "f".repeat(64),
    },
    ...overrides,
  };
}

/**
 * The document's own words, in order, as one searchable string.
 *
 * `blocksPlainText` joins a table row's cells with " | ", so a label/value
 * row reads "Outcome | Accepted" — which is what the assertions below match
 * on. That is deliberate rather than normalised away: the separator is
 * evidence that the field really is a two-cell row and not one run of prose
 * that happens to contain the same words.
 */
const words = (d: EvidenceDocument) => blocksPlainText(evidenceBlocks(d));

test("an acceptance document carries the header, the full text, the log and the signature", () => {
  const text = words(doc());

  // Header: what agreement, which version, which send, which link.
  assert.match(text, /Evidence record/);
  assert.match(text, /Master Services Agreement/);
  assert.match(text, /msa-v2-20261101 \(v2\)/, "the citable public version ID, with vN beside it");
  assert.match(text, /#12/);
  assert.match(text, /tok_abcdefghijklmnopqrstuvwxyz0123456789/, "the unique link id, in the body");
  assert.match(text, /Northwind IT/);
  assert.match(text, /Times shown in \| UTC and America\/Chicago/);

  // The agreement itself, not a pointer to it — including its table.
  assert.match(text, /1\. Parties/);
  assert.match(text, /This agreement is between Northwind IT and Acme Co/);
  assert.match(text, /Monitoring/);

  // The log, with IP, browser and geo.
  assert.match(text, /Event log/);
  assert.match(text, /203\.0\.113\.7 \(US \/ AR\)/);
  assert.match(text, /Mozilla\/5\.0 \(Macintosh\)/);
  assert.match(text, /2026-12-03 16:14:02 UTC \/ 2026-12-03 10:14:02 CST/);

  // GH #39's signature block, every named field.
  assert.match(text, /Signature/);
  assert.match(text, /Signed by \(typed\) \| Dana Rivers/);
  assert.match(text, /dana@acme\.test/);
  assert.match(text, /Outcome \| Accepted/);
  assert.ok(text.includes(`Document SHA-256 | ${"f".repeat(64)}`), "the document SHA-256");
});

test("a decline document says Declined, says nothing was agreed to, and still has the block", () => {
  const text = words(
    doc({
      header: { ...doc().header, outcome: "declined", recipientName: null },
      agreementNote: "The full text as presented to the recipient, frozen at decline.",
      signature: { ...doc().signature, outcome: "declined", typedName: "dana@acme.test" },
    }),
  );

  assert.match(text, /DECLINED/, "the word, in the opening sentence");
  assert.match(text, /Nothing in it was agreed to/);
  assert.match(text, /Outcome \| Declined/);
  assert.match(text, /Agreement as presented/);
  assert.doesNotMatch(text, /Agreement as signed/);
  // No signature was given, and the block must not pretend otherwise.
  assert.match(text, /No signature was given/);
  assert.match(text, /Declined by \| dana@acme\.test/);
  assert.doesNotMatch(text, /Signed by \(typed\)/);
  // The log and the IP survive — they are the evidence a decline has.
  assert.match(text, /Event log/);
  assert.match(text, /203\.0\.113\.7/);
});

test("a UTC install's document shows one time column, and says so", () => {
  const utcDoc = doc({
    header: { ...doc().header, localZone: null },
    events: [{ ...doc().events[1], local: null }],
    signature: { ...doc().signature, local: null },
  });
  const text = words(utcDoc);
  assert.match(text, /Times shown in \| UTC$/m);
  assert.doesNotMatch(text, /America\/Chicago/);
  assert.doesNotMatch(text, /16:14:02 UTC \/ /, "no second column repeating the same clock");
});

test("a missing agreement copy is admitted, never papered over with a hash", () => {
  const text = words(
    doc({
      agreementMarkdown: null,
      agreementNote: "Not available: no captured copy was stored for this send.",
      signature: { ...doc().signature, bodySha256: null },
    }),
  );
  assert.match(text, /Not available/);
  assert.ok(text.includes(`Document SHA-256 | ${UNKNOWN}`), "no hash, said as a dash");
  assert.match(text, /does not assert which exact words were shown/);
  assert.doesNotMatch(text, /1\. Parties/, "no body means no body, not a stale one");
});

test("unknown fields are one dash, and the dash is drawable", () => {
  assert.equal(orUnknown(null), UNKNOWN);
  assert.equal(orUnknown(undefined), UNKNOWN);
  assert.equal(orUnknown("   "), UNKNOWN);
  assert.equal(orUnknown(" 203.0.113.7 "), "203.0.113.7");
  // An em dash is one of the 27 WinAnsi specials, so pdf-lib draws it.
  assert.equal(UNKNOWN, "—");
});

test("the filename carries the outcome and NEVER the token", () => {
  const token = "tok_abcdefghijklmnopqrstuvwxyz0123456789";
  assert.equal(evidenceFilename(12, "accepted"), "standard-msa-evidence-12-accepted.pdf");
  assert.equal(evidenceFilename(12, "declined"), "standard-msa-evidence-12-declined.pdf");
  for (const outcome of ["accepted", "declined"] as const) {
    const name = evidenceFilename(12, outcome);
    assert.ok(!name.includes(token), "a forwarded filename must not carry the link");
    // Header-safe by construction: no quote, newline or non-ASCII byte.
    assert.match(name, /^[a-z0-9-]+\.pdf$/);
  }
});
