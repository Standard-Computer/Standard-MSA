// The letter payload builder and the final-status vocabulary (SHA-6061 /
// GH #54 § B3 / B5). PURE — no database, no HTTP.
//
// The payload rules under test are the three in letterPayload.ts's header:
// every key is a SNAIL_MAIL_MERGE_FIELDS name, empty values are omitted
// (never sent as ""), and the US default for a blank country exists ONLY in
// the built payload — never proposed anywhere a write could pick it up.

import { test } from "node:test";
import assert from "node:assert/strict";

import { EMPTY_RECIPIENT_INPUT, type RecipientInput } from "../../src/lib/sends/fields";
import {
  LETTER_COUNTRY_DEFAULT,
  buildLetterRecipient,
  isValidLetterCountry,
  letterTags,
  missingLetterAddressFields,
  splitContactName,
  type LetterRecipientSource,
} from "../../src/lib/snailmail/letterPayload";
import {
  FINAL_LETTER_STATUSES,
  LETTER_UNKNOWN_STATUS,
  isFinalLetterStatus,
} from "../../src/lib/snailmail/letterStatus";
import { SNAIL_MAIL_MERGE_FIELDS } from "../../src/lib/snailmail/mergeFields";

function recipient(overrides: Partial<RecipientInput>): RecipientInput {
  return { ...EMPTY_RECIPIENT_INPUT, ...overrides };
}

const FULL_RECIPIENT = recipient({
  email: "maria@client.example",
  fullName: "Maria del Carmen Reyes",
  companyName: "Reyes Dental",
  addressLine1: "100 Main St",
  addressLine2: "Suite 4",
  city: "Lincoln",
  state: "NE",
  postalCode: "68502",
  country: "US",
});

function source(overrides: Partial<LetterRecipientSource> = {}): LetterRecipientSource {
  return {
    recipient: FULL_RECIPIENT,
    frozenVars: { client_name: "Maria del Carmen Reyes", client_company: "Reyes Dental" },
    signingUrl: "https://msa.example.com/msa/tok-123",
    documentTitle: "Master Services Agreement",
    documentVersion: 3,
    mspName: "Standard Computer",
    mspLegalName: "Standard Computer LLC",
    mspLegalUrl: "https://msa.example.com/legal",
    acceptedAt: null,
    ...overrides,
  };
}

// ── Name splitting ──────────────────────────────────────────────────────────

test("splitContactName: first word, then everything else", () => {
  assert.deepEqual(splitContactName("Maria Reyes"), { firstname: "Maria", lastname: "Reyes" });
  assert.deepEqual(splitContactName("Maria del Carmen Reyes"), {
    firstname: "Maria",
    lastname: "del Carmen Reyes",
  });
  // One word: no surname is sent at all, rather than a fabricated one.
  assert.deepEqual(splitContactName("Cher"), { firstname: "Cher", lastname: "" });
  assert.deepEqual(splitContactName("   "), { firstname: "", lastname: "" });
});

// ── The payload contract ────────────────────────────────────────────────────

test("every key the payload carries is a name mergeFields.ts lists", () => {
  const payload = buildLetterRecipient(source({ acceptedAt: new Date("2026-12-01T00:00:00Z") }));
  const known = new Set(SNAIL_MAIL_MERGE_FIELDS.map((field) => field.name));
  for (const key of Object.keys(payload)) {
    assert.ok(known.has(key), `payload key "${key}" is not in SNAIL_MAIL_MERGE_FIELDS`);
  }
});

test("the address fields are filled from the structured columns, exactly named", () => {
  const payload = buildLetterRecipient(source());
  assert.equal(payload.firstname, "Maria");
  assert.equal(payload.lastname, "del Carmen Reyes");
  assert.equal(payload.company, "Reyes Dental");
  assert.equal(payload.address1, "100 Main St");
  assert.equal(payload.address2, "Suite 4");
  assert.equal(payload.city, "Lincoln");
  assert.equal(payload.zipcode, "68502");
  assert.equal(payload.country, "US");
});

test("empty values are OMITTED, never sent as empty strings", () => {
  const payload = buildLetterRecipient(
    source({
      recipient: recipient({
        email: "co@client.example",
        companyName: "Client Co",
        addressLine1: "1 Square",
        city: "Lincoln",
        postalCode: "68502",
      }),
      frozenVars: {},
      mspLegalName: "",
      mspLegalUrl: "",
    }),
  );
  for (const [key, value] of Object.entries(payload)) {
    assert.notEqual(value, "", `"${key}" was sent as an empty string`);
  }
  // Company-only: the name fields are absent, the company carries the row.
  assert.equal(payload.firstname, undefined);
  assert.equal(payload.lastname, undefined);
  assert.equal(payload.company, "Client Co");
  assert.equal(payload.address2, undefined, "no second street line captured, none sent");
});

test("a blank country defaults to US in the PAYLOAD only; a stored one is passed through", () => {
  const blank = buildLetterRecipient(
    source({ recipient: recipient({ ...FULL_RECIPIENT, country: "" }) }),
  );
  assert.equal(blank.country, LETTER_COUNTRY_DEFAULT);
  const stored = buildLetterRecipient(
    source({ recipient: recipient({ ...FULL_RECIPIENT, country: "CA" }) }),
  );
  assert.equal(stored.country, "CA", "a captured country is never overwritten by the default");
});

test("agreement facts win over frozen variables of the same name, and dates appear once accepted", () => {
  const payload = buildLetterRecipient(
    source({
      // A frozen var trying to claim agreement facts and unknown vocabulary.
      frozenVars: {
        client_name: "Maria del Carmen Reyes",
        document_title: "An Old Title",
        signing_url: "https://msa.example.com/msa/stale",
        not_a_letter_field: "dropped",
      },
      acceptedAt: new Date("2026-11-30T12:00:00Z"),
    }),
  );
  assert.equal(payload.document_title, "Master Services Agreement");
  assert.equal(payload.document_version, "3");
  assert.equal(payload.signing_url, "https://msa.example.com/msa/tok-123");
  assert.equal(payload.not_a_letter_field, undefined, "unknown vocabulary is dropped");
  assert.equal(payload.accepted_date, "2026-11-30");
  assert.equal(payload.effective_date, "2026-11-30");
  // And before acceptance the date tokens are simply absent.
  const unsigned = buildLetterRecipient(source({ acceptedAt: null }));
  assert.equal(unsigned.accepted_date, undefined);
  assert.equal(unsigned.effective_date, undefined);
});

test("msp_legal_name falls back to the trading name, like the public resolver", () => {
  const payload = buildLetterRecipient(source({ mspLegalName: "" }));
  assert.equal(payload.msp_legal_name, "Standard Computer");
});

// ── Required address parts and the country gate ───────────────────────────

test("missingLetterAddressFields names exactly what a deliverable envelope lacks", () => {
  assert.deepEqual(missingLetterAddressFields(FULL_RECIPIENT), []);
  assert.deepEqual(
    missingLetterAddressFields(recipient({ city: "Lincoln" })),
    ["addressLine1", "postalCode"],
  );
  // `state` and `country` are deliberately not required: state is optional
  // on an envelope and a blank country resolves to the region default.
  assert.deepEqual(
    missingLetterAddressFields(recipient({ addressLine1: "1 Square", city: "L", postalCode: "1" })),
    [],
  );
});

test("country validity: blank or two letters; a typed word is a refusal, not a truncation", () => {
  assert.equal(isValidLetterCountry(""), true, "blank resolves to the default at build time");
  assert.equal(isValidLetterCountry("US"), true);
  assert.equal(isValidLetterCountry("gb"), true, "fields.ts upper-cases at intake; be lenient here");
  assert.equal(isValidLetterCountry("Canada"), false, "the un-truncated word fields.ts preserves");
  assert.equal(isValidLetterCountry("U"), false);
  assert.equal(isValidLetterCountry("U5"), false);
});

// ── Tags ────────────────────────────────────────────────────────────────────

test("tags carry the app marker and the send id, with the operator's own appended verbatim", () => {
  assert.equal(letterTags(42, null), "standard-msa,send-42");
  assert.equal(letterTags(42, "  "), "standard-msa,send-42");
  assert.equal(letterTags(42, "campaign-q4"), "standard-msa,send-42,campaign-q4");
});

// ── Final statuses (B5's vocabulary half) ──────────────────────────────────

test("final statuses are matched case-insensitively; anything unrecognised keeps polling", () => {
  for (const status of FINAL_LETTER_STATUSES) {
    assert.equal(isFinalLetterStatus(status), true);
    assert.equal(isFinalLetterStatus(status.toUpperCase()), true, `${status} upper-cased`);
  }
  // Stannp's in-flight vocabulary — and anything it adds tomorrow — is NOT
  // final. Mistaking a new status for final freezes the row forever.
  for (const status of ["received", "producing", "printing", "dispatched", "test", "", "shiny-new-status"]) {
    assert.equal(isFinalLetterStatus(status), false, `"${status}" must keep polling`);
  }
  // Our own unknown-outcome sentinel is not Stannp vocabulary and not final
  // by string games either — such rows are excluded structurally (no id).
  assert.equal(isFinalLetterStatus(LETTER_UNKNOWN_STATUS), false);
});
