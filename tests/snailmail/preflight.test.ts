// The pre-flight classification matrix (SHA-6061 / GH #54 § B2). PURE.
//
// `classifyLetterRecipient` is the decide half of the batch — split from
// the loader precisely so this matrix can drive every reason and every
// precedence edge over plain fixtures, with no database. The loader's own
// behaviour (dedupe, which sends it loads, who computes `voided`) is
// pinned against a real database in tests/snailmail/batch-db.test.ts.

import { test } from "node:test";
import assert from "node:assert/strict";

import { EMPTY_RECIPIENT_INPUT, type RecipientInput } from "../../src/lib/sends/fields";
import {
  SNAIL_MAIL_SKIP_LABEL,
  SNAIL_MAIL_SKIP_REASONS,
  classifyLetterRecipient,
  type LetterRecipientFacts,
  type LetterSendFacts,
} from "../../src/lib/snailmail/preflight";

function recipient(overrides: Partial<RecipientInput>): RecipientInput {
  return { ...EMPTY_RECIPIENT_INPUT, ...overrides };
}

/** A mailable recipient: named, with a complete structured address. */
const MAILABLE = recipient({
  email: "maria@client.example",
  fullName: "Maria Reyes",
  addressLine1: "100 Main St",
  city: "Lincoln",
  postalCode: "68502",
});

/** A live, unsigned send on the current version with no letter yet. */
function usableSend(overrides: Partial<LetterSendFacts> = {}): LetterSendFacts {
  return {
    sendId: 11,
    onCurrentVersion: true,
    signed: false,
    voided: false,
    liveLetterForTemplate: false,
    ...overrides,
  };
}

function facts(overrides: Partial<LetterRecipientFacts> = {}): LetterRecipientFacts {
  return {
    recipientId: 7,
    recipient: MAILABLE,
    sends: [usableSend()],
    currentVersionInForce: true,
    ...overrides,
  };
}

// ── The happy paths ────────────────────────────────────────────────────────

test("a mailable recipient with a usable send posts on that send", () => {
  assert.deepEqual(classifyLetterRecipient(facts()), {
    recipientId: 7,
    action: "use-send",
    sendId: 11,
  });
});

test("voided-to-new-send: a recipient whose only send is voided gets a NEW send", () => {
  const item = classifyLetterRecipient(
    facts({ sends: [usableSend({ onCurrentVersion: false, voided: true })] }),
  );
  assert.deepEqual(item, { recipientId: 7, action: "new-send" });
});

test("a recipient never sent this agreement at all also gets a new send", () => {
  assert.deepEqual(classifyLetterRecipient(facts({ sends: [] })), {
    recipientId: 7,
    action: "new-send",
  });
});

test("an unsigned send on an OLD version is not usable; the new-send path takes over", () => {
  const item = classifyLetterRecipient(
    facts({ sends: [usableSend({ onCurrentVersion: false })] }),
  );
  assert.deepEqual(item, { recipientId: 7, action: "new-send" });
});

// ── Every skip reason ──────────────────────────────────────────────────────

test("already signed: any signed send on this agreement skips the recipient", () => {
  const item = classifyLetterRecipient(
    facts({
      sends: [
        usableSend({ sendId: 3, onCurrentVersion: false, signed: true }),
        usableSend({ sendId: 4 }),
      ],
    }),
  );
  assert.deepEqual(item, { recipientId: 7, action: "skip", reason: "already_signed" });
});

test("no name or company: nobody to address the envelope to", () => {
  const item = classifyLetterRecipient(
    facts({ recipient: recipient({ ...MAILABLE, fullName: "" }) }),
  );
  assert.deepEqual(item, { recipientId: 7, action: "skip", reason: "no_name_or_company" });
});

test("a company or a legal name alone IS addressable", () => {
  for (const field of ["companyName", "legalName"] as const) {
    const item = classifyLetterRecipient(
      facts({ recipient: recipient({ ...MAILABLE, fullName: "", [field]: "Reyes Dental" }) }),
    );
    assert.equal(item.action, "use-send", `${field} alone should be addressable`);
  }
});

test("incomplete address NAMES the missing fields, as form labels", () => {
  const item = classifyLetterRecipient(
    facts({
      recipient: recipient({ email: "m@c.example", fullName: "Maria Reyes", city: "Lincoln" }),
    }),
  );
  assert.deepEqual(item, {
    recipientId: 7,
    action: "skip",
    reason: "incomplete_address",
    missingFields: ["Street address", "ZIP / postal code"],
  });
});

test("invalid country: stored but not a two-letter code", () => {
  const item = classifyLetterRecipient(
    facts({ recipient: recipient({ ...MAILABLE, country: "Canada" }) }),
  );
  assert.deepEqual(item, { recipientId: 7, action: "skip", reason: "invalid_country" });
});

test("a BLANK country is not invalid — it resolves to the region default at build time", () => {
  assert.equal(classifyLetterRecipient(facts()).action, "use-send");
});

test("already mailed: the usable send has a live letter for this template", () => {
  const item = classifyLetterRecipient(
    facts({ sends: [usableSend({ liveLetterForTemplate: true })] }),
  );
  assert.deepEqual(item, { recipientId: 7, action: "skip", reason: "already_mailed" });
});

test("superseded with nothing in force: no letter and no new send to mint", () => {
  const item = classifyLetterRecipient(
    facts({
      sends: [usableSend({ onCurrentVersion: false, voided: true })],
      currentVersionInForce: false,
    }),
  );
  assert.deepEqual(item, { recipientId: 7, action: "skip", reason: "superseded_no_in_force" });
});

// ── Precedence ─────────────────────────────────────────────────────────────

test("signed outranks everything, including a broken address", () => {
  const item = classifyLetterRecipient(
    facts({
      recipient: recipient({ email: "m@c.example" }), // no name, no address
      sends: [usableSend({ signed: true })],
    }),
  );
  assert.equal(item.action, "skip");
  assert.equal((item as { reason: string }).reason, "already_signed");
});

test("the person's facts are checked in order: name, then address, then country", () => {
  // No name AND no address AND a bad country: the reason is the first one.
  const noName = classifyLetterRecipient(
    facts({ recipient: recipient({ email: "m@c.example", country: "Canada" }) }),
  );
  assert.equal((noName as { reason: string }).reason, "no_name_or_company");
  // Named, but no address and a bad country: address first.
  const noAddress = classifyLetterRecipient(
    facts({ recipient: recipient({ email: "m@c.example", fullName: "M R", country: "Canada" }) }),
  );
  assert.equal((noAddress as { reason: string }).reason, "incomplete_address");
});

test("a voided send never carries the letter even when it has no letter yet", () => {
  // Voided + a usable sibling: the sibling carries it.
  const item = classifyLetterRecipient(
    facts({
      sends: [
        usableSend({ sendId: 1, onCurrentVersion: false, voided: true }),
        usableSend({ sendId: 2 }),
      ],
    }),
  );
  assert.deepEqual(item, { recipientId: 7, action: "use-send", sendId: 2 });
});

// ── Vocabulary hygiene ─────────────────────────────────────────────────────

test("every skip reason has an operator-facing sentence", () => {
  for (const reason of SNAIL_MAIL_SKIP_REASONS) {
    assert.ok(
      SNAIL_MAIL_SKIP_LABEL[reason].length > 20,
      `${reason} has no explanation an operator could act on`,
    );
  }
});
