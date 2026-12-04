// Recipient field normalisation and the one-required-field bar (SHA-2959).

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  EMPTY_RECIPIENT_INPUT,
  OPTIONAL_RECIPIENT_FIELDS,
  RECIPIENT_FIELD_LABELS,
  STRUCTURED_ADDRESS_FIELDS,
  filledAddressFields,
  filledOptionalFields,
  normalizeRecipientInput,
  validateRecipientInput,
} from "../../src/lib/sends/fields";

test("an email address alone is enough to send — Sean's bar", () => {
  const result = validateRecipientInput({ email: "dana@mail.shadowpsa.com" });
  assert.ok(result.ok, "one field must be sufficient");
  assert.equal(result.input.email, "dana@mail.shadowpsa.com");
  assert.deepEqual(filledOptionalFields(result.input), [], "no optional field is required");
});

test("email is required and shape-checked; nothing else can fail", () => {
  const missing = validateRecipientInput({ fullName: "Dana Reyes", phone: "+1 555 010 0100" });
  assert.equal(missing.ok, false);
  assert.equal(missing.ok === false && missing.field, "email");

  const malformed = validateRecipientInput({ email: "dana@localhost" });
  assert.equal(malformed.ok, false, "no dot in the domain is refused");

  // Every optional field explicitly blank, email fine: still valid.
  const sparse = validateRecipientInput({ ...EMPTY_RECIPIENT_INPUT, email: "a@b.co" });
  assert.equal(sparse.ok, true);
});

test("emails are canonicalised so one person is one recipient, not two rows", () => {
  const input = normalizeRecipientInput({ email: "  Dana@Mail.ShadowPSA.com  " });
  assert.equal(input.email, "dana@mail.shadowpsa.com");
});

test("every field is trimmed, and nulls from a DB row normalise to empty strings", () => {
  const input = normalizeRecipientInput({
    email: "dana@mail.shadowpsa.com",
    fullName: "  Dana Reyes  ",
    companyName: null,
    legalName: undefined,
    address: "\t100 Main St\n",
    phone: "  ",
  });
  assert.equal(input.fullName, "Dana Reyes");
  assert.equal(input.companyName, "", "null column must not become the string 'null'");
  assert.equal(input.legalName, "");
  assert.equal(input.address, "100 Main St");
  assert.equal(input.phone, "", "whitespace-only is empty, not a captured value");
});

test("absurd values are clamped — a contract merges these", () => {
  const input = normalizeRecipientInput({
    email: "dana@mail.shadowpsa.com",
    fullName: "N".repeat(5000),
    address: "A".repeat(5000),
  });
  assert.equal(input.fullName.length, 200);
  assert.equal(input.address.length, 500);
});

// ── The structured address is its own group (SHA-5899 / GH #54) ────────────

test("the two field groups are disjoint and together cover every field", () => {
  // This is the guard on the deliberate decision, not on the count itself.
  // SHA-5899 added six fields and chose to keep them OUT of
  // OPTIONAL_RECIPIENT_FIELDS, because that list drives the "we captured N of
  // 5 extra details" line and six address parts would tell an operator who
  // typed a complete address that we are missing six things.
  //
  // A decision like that fails quietly in one specific way: a seventh field
  // added later to neither list, counted by neither line, rendered by neither
  // fieldset. So the two lists are pinned as a PARTITION of the type's keys.
  const optional = new Set(OPTIONAL_RECIPIENT_FIELDS);
  const address = new Set(STRUCTURED_ADDRESS_FIELDS);

  for (const field of STRUCTURED_ADDRESS_FIELDS) {
    assert.equal(optional.has(field), false, `${field} is in both groups`);
  }
  assert.equal(optional.size, OPTIONAL_RECIPIENT_FIELDS.length, "the optional list has a duplicate");
  assert.equal(address.size, STRUCTURED_ADDRESS_FIELDS.length, "the address list has a duplicate");

  assert.deepEqual(
    [...optional, ...address, "email"].sort(),
    Object.keys(EMPTY_RECIPIENT_INPUT).sort(),
    "a recipient field is in neither group — it would be counted and rendered by nothing",
  );

  // Every field in both groups has an operator-facing label, which is what
  // the two fieldsets render from.
  for (const field of [...optional, ...address]) {
    assert.notEqual(RECIPIENT_FIELD_LABELS[field]?.trim(), "", `${field} has no label`);
  }
});

test("the 'N of 5 extra details' count did NOT change when six fields arrived", () => {
  // The number in that sentence, asserted as a number. It is the one thing a
  // reviewer of SHA-5899 would want pinned, and a test that only checked
  // "filledOptionalFields returns what was filled" would have passed just as
  // happily at 11.
  assert.equal(OPTIONAL_RECIPIENT_FIELDS.length, 5);
  assert.deepEqual(OPTIONAL_RECIPIENT_FIELDS, [
    "fullName",
    "companyName",
    "legalName",
    "address",
    "phone",
  ]);

  // A fully captured postal address moves that count by nothing at all...
  const addressOnly = normalizeRecipientInput({
    email: "dana@mail.shadowpsa.com",
    addressLine1: "100 Main St",
    city: "Springfield",
    state: "IL",
    postalCode: "62701",
    country: "US",
  });
  assert.deepEqual(filledOptionalFields(addressOnly), [], "address parts are not extra details");
  // ...and is reported in full by its own helper, so it is not uncounted
  // either — the half that makes the exclusion a grouping and not a gap.
  assert.deepEqual(filledAddressFields(addressOnly), [
    "addressLine1",
    "city",
    "state",
    "postalCode",
    "country",
  ]);
  assert.deepEqual(filledAddressFields(normalizeRecipientInput({ email: "a@b.co" })), []);

  // And the free-text Address box is still one of the five, unmoved.
  assert.deepEqual(
    filledOptionalFields(
      normalizeRecipientInput({ email: "a@b.co", address: "100 Main St, Springfield, IL" }),
    ),
    ["address"],
  );
});

test("the structured fields normalise, clamp, and upper-case the country", () => {
  const input = normalizeRecipientInput({
    email: "dana@mail.shadowpsa.com",
    addressLine1: "  100 Main St  ",
    addressLine2: null,
    city: "\tSpringfield\n",
    state: "  ",
    postalCode: "62701",
    country: "us",
  });
  assert.equal(input.addressLine1, "100 Main St");
  assert.equal(input.addressLine2, "", "a null column must not become the string 'null'");
  assert.equal(input.city, "Springfield");
  assert.equal(input.state, "", "whitespace-only is empty, not a captured value");
  assert.equal(input.postalCode, "62701");
  assert.equal(input.country, "US", "a country code is stored upper-cased");

  // Clamped, like every other field — these reach a print vendor one line at
  // a time, and a 5000-character city is a defect worth stopping early.
  const absurd = normalizeRecipientInput({
    email: "dana@mail.shadowpsa.com",
    addressLine1: "A".repeat(5000),
    city: "C".repeat(5000),
    postalCode: "9".repeat(5000),
  });
  assert.equal(absurd.addressLine1.length, 200);
  assert.equal(absurd.city.length, 100);
  assert.equal(absurd.postalCode.length, 20);

  // `country` is NOT clamped to two characters, on purpose: a cap of 2 would
  // turn a typed "Canada" into "Ca" — a wrong country code, invented by a
  // truncation nobody saw, printed on an envelope. The whole value survives
  // so GH #54's pre-flight can refuse it as a named reason an operator can
  // act on.
  const typedOut = normalizeRecipientInput({ email: "a@b.co", country: "Canada" });
  assert.equal(typedOut.country, "CANADA");
  assert.notEqual(typedOut.country.slice(0, 2), typedOut.country, "a 2-char cap would hide this");
});

test("filledOptionalFields reports exactly what the operator captured", () => {
  const input = normalizeRecipientInput({
    email: "dana@mail.shadowpsa.com",
    companyName: "Reyes Dental",
    phone: "+1 555 010 0100",
  });
  assert.deepEqual(filledOptionalFields(input), ["companyName", "phone"]);
  assert.ok(
    filledOptionalFields(input).every((f) => OPTIONAL_RECIPIENT_FIELDS.includes(f)),
    "never reports a field the form does not offer",
  );
});
