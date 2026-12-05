// The free-text -> structured address PROPOSAL (SHA-5899 / GH #54 § A4). PURE.
//
// This helper exists to be shown to a human, which is what the tests below
// are about. Two properties matter more than any individual split:
//
//   1. it never proposes a country, in ANY input — including inputs that
//      name one, because a country printed on an envelope must have come
//      from the operator and not from our parsing;
//   2. it never splits a run of words into street and city by guessing, and
//      says `recognized: false` rather than present a confident-looking
//      guess. The failure this prevents is an operator accepting a proposal
//      without reading it.
//
// And it is a function of its argument only: no database, no writes, nothing
// that could reach `Recipient.address`.

import { test } from "node:test";
import assert from "node:assert/strict";

import { proposeAddressSplit } from "../../src/lib/sends/address";
import { STRUCTURED_ADDRESS_FIELDS, normalizeRecipientInput } from "../../src/lib/sends/fields";

test("the US shape a send form's own placeholder shows", () => {
  const { proposed, recognized } = proposeAddressSplit("100 Main St, Springfield, IL 62701");
  assert.equal(recognized, true);
  assert.deepEqual(proposed, {
    addressLine1: "100 Main St",
    addressLine2: "",
    city: "Springfield",
    state: "IL",
    postalCode: "62701",
    country: "",
  });
});

test("a second street line is kept, not dropped", () => {
  const { proposed } = proposeAddressSplit("100 Main St, Suite 4, Springfield, IL 62701");
  assert.equal(proposed.addressLine1, "100 Main St");
  assert.equal(proposed.addressLine2, "Suite 4");
  assert.equal(proposed.city, "Springfield");

  // Three street lines have two boxes to go in, so the extras are rejoined
  // rather than one of them vanishing.
  const long = proposeAddressSplit("100 Main St, Suite 4, Attn Accounts, Springfield, IL 62701");
  assert.equal(long.proposed.addressLine1, "100 Main St");
  assert.equal(long.proposed.addressLine2, "Suite 4, Attn Accounts");
  assert.equal(long.proposed.city, "Springfield");
});

test("the city and state can each arrive in their own segment", () => {
  // "..., Springfield IL 62701" — city beside the state, no comma.
  const joined = proposeAddressSplit("100 Main St, Springfield IL 62701");
  assert.equal(joined.proposed.city, "Springfield");
  assert.equal(joined.proposed.state, "IL");
  assert.equal(joined.proposed.postalCode, "62701");
  assert.equal(joined.proposed.addressLine1, "100 Main St");

  // "Springfield, IL, 62701" — the ZIP in a segment of its own, so the state
  // is the segment before it rather than a token beside it.
  const split = proposeAddressSplit("100 Main St, Springfield, IL, 62701");
  assert.equal(split.proposed.city, "Springfield");
  assert.equal(split.proposed.state, "IL");
  assert.equal(split.proposed.postalCode, "62701");
  assert.equal(split.proposed.addressLine1, "100 Main St");

  // A state with no ZIP at all, alone in its segment.
  const noZip = proposeAddressSplit("Springfield, IL");
  assert.equal(noZip.proposed.city, "Springfield");
  assert.equal(noZip.proposed.state, "IL");
  assert.equal(noZip.proposed.postalCode, "");
  assert.equal(noZip.recognized, true, "a state alone is still a recognised part");
});

test("an address with no street line proposes none rather than promoting the city", () => {
  const { proposed } = proposeAddressSplit("Springfield, IL 62701");
  assert.equal(proposed.addressLine1, "", "there is no street in this input to propose");
  assert.equal(proposed.city, "Springfield");
  assert.equal(proposed.state, "IL");
});

test("newlines are a delimiter too — an address pasted off a letterhead", () => {
  const { proposed, recognized } = proposeAddressSplit("100 Main St\nSpringfield, IL 62701");
  assert.equal(recognized, true);
  assert.equal(proposed.addressLine1, "100 Main St");
  assert.equal(proposed.city, "Springfield");
  assert.equal(proposed.state, "IL");
  assert.equal(proposed.postalCode, "62701");
});

// ── It never guesses a country (GH #54 § A4) ────────────────────────────────

test("NO input makes it propose a country — not even one that names a country", () => {
  const inputs = [
    "100 Main St, Springfield, IL 62701",
    "100 Main St, Springfield, IL 62701, US",
    "100 Main St, Springfield, IL 62701, USA",
    "100 Main St, Springfield, IL 62701, United States",
    "12 Rue Test, Paris, France",
    "1 Probe Way, Toronto, ON K1A 0B1, Canada",
    "",
    "   ",
    "US",
  ];
  for (const input of inputs) {
    const { proposed } = proposeAddressSplit(input);
    assert.equal(
      proposed.country,
      "",
      `proposed a country for ${JSON.stringify(input)} — GH #54 forbids guessing one`,
    );
    // The half the `country` assertion alone could not see. Keeping a country
    // out of the `country` box is worth nothing if it lands in `city`
    // instead: that value is what gets PRINTED as the city line on an
    // envelope, so "France" there is the same forbidden guess wearing a
    // different field name. Measured before the fix: "12 Rue Test, Paris,
    // France" proposed city "France", and "…, ON K1A 0B1, Canada" proposed
    // city "Canada".
    for (const country of ["US", "USA", "United States", "France", "Canada"]) {
      assert.notEqual(
        proposed.city.toUpperCase(),
        country.toUpperCase(),
        `proposed ${JSON.stringify(country)} as the CITY for ${JSON.stringify(input)}`,
      );
    }
  }
});

test("a country after a two-token Canadian code is stripped, not read as the city", () => {
  // The root cause, pinned. One rule says what a postal code looks like; the
  // positional trailing-segment check and the tail peel both read it. While
  // the positional check tested a SINGLE token it could not see "K1A 0B1", so
  // the segment after it was never stripped and "Canada" fell through into the
  // city — on an input the tail peel handles correctly without the country.
  const withCountry = proposeAddressSplit("1 Probe Way, Toronto, ON K1A 0B1, Canada");
  assert.deepEqual(withCountry.proposed, {
    addressLine1: "1 Probe Way",
    addressLine2: "",
    city: "Toronto",
    state: "ON",
    postalCode: "K1A 0B1",
    country: "",
  });
  assert.equal(withCountry.recognized, true);

  // And the trailing country changes nothing about the split: the same input
  // without it proposes the same six values.
  assert.deepEqual(
    withCountry,
    proposeAddressSplit("1 Probe Way, Toronto, ON K1A 0B1"),
    "a trailing country changed a Canadian split",
  );
});

// ── It never guesses where a street ends (rule 2) ───────────────────────────

test("a run of words is never split into street and city", () => {
  // No comma says where the street stops, so the ZIP is taken and the rest
  // stays one line for the operator to correct. A helper that guessed would
  // get "San Francisco" wrong just as confidently as it got "Springfield"
  // right, and nobody would re-read the proposal to find out which.
  const { proposed, recognized } = proposeAddressSplit("100 Main St Springfield IL 62701");
  assert.equal(proposed.postalCode, "62701");
  assert.equal(proposed.city, "", "no comma, no city");
  assert.equal(recognized, true, "a ZIP was still recognised");
  assert.ok(proposed.addressLine1.includes("100 Main St"));
});

test("a two-letter street suffix is never proposed as a state", () => {
  // The concrete regression: "St" in "100 Main St" reading as the state ST.
  for (const input of ["100 Main St", "100 Main St 62701", "Reyes Dental, Main St"]) {
    assert.equal(
      proposeAddressSplit(input).proposed.state,
      "",
      `proposed a state from a street suffix in ${JSON.stringify(input)}`,
    );
  }
  // And the positive half, so the rule above is not satisfied by never
  // finding a state at all.
  assert.equal(proposeAddressSplit("Springfield, IL").proposed.state, "IL");
  assert.equal(proposeAddressSplit("100 Main St, IL 62701").proposed.state, "IL");
});

test("trailing text after the postal code does not derail the split", () => {
  // The whole point of the positional rule: a country written after the ZIP
  // used to be read as the STATE, pushing "IL 62701" into the city — a
  // proposal with two wrong fields, shown to somebody about to accept it.
  // Covered by position rather than by a country list, so every spelling of
  // the same mistake behaves the same.
  for (const suffix of ["US", "USA", "United States", "U.S.A."]) {
    const { proposed } = proposeAddressSplit(`100 Main St, Springfield, IL 62701, ${suffix}`);
    assert.deepEqual(
      proposed,
      {
        addressLine1: "100 Main St",
        addressLine2: "",
        city: "Springfield",
        state: "IL",
        postalCode: "62701",
        country: "",
      },
      `a trailing ${suffix} changed the split`,
    );
  }
});

test("an unrecognisable address reads as unrecognised, with the text kept", () => {
  const { proposed, recognized } = proposeAddressSplit("behind the blue door");
  assert.equal(recognized, false, "nothing here is a state or a postal code");
  assert.equal(proposed.addressLine1, "behind the blue door", "the text is kept, not discarded");
  assert.equal(proposed.city, "");
  assert.equal(proposed.state, "");
  assert.equal(proposed.postalCode, "");
});

test("recognized: false is a CONTRACT — the whole string in addressLine1, nothing else", () => {
  // `recognized` is not a hint a caller may second-guess: Part B's pre-flight
  // is built to trust it. So the flag being false has to mean exactly what
  // AddressSplitProposal says it means, for EVERY input where it is false —
  // and it did not. "12 Rue Test, Paris, France" reported false while
  // proposing city "France" and second street line "Paris", which is both a
  // guessed country and a screen that cannot say "we could not read this"
  // because it was handed a confident-looking split anyway.
  //
  // Asserted as a property over the inputs rather than value-by-value: what
  // matters is that no unrecognised input anywhere escapes the shape.
  const unrecognized = [
    "12 Rue Test, Paris, France",
    "behind the blue door",
    "Reyes Dental, Main St",
    "100 Main St",
    "100 Main St, Springfield",
    "Attn Accounts\nReyes Dental\nthe industrial estate",
    "US",
    "",
    "   ",
    ",,,",
  ];
  for (const input of unrecognized) {
    const { proposed, recognized } = proposeAddressSplit(input);
    assert.equal(recognized, false, `${JSON.stringify(input)} is not an anchored address`);
    for (const field of ["addressLine2", "city", "state", "postalCode", "country"] as const) {
      assert.equal(
        proposed[field],
        "",
        `unrecognised ${JSON.stringify(input)} still proposed ${field} ` +
          `${JSON.stringify(proposed[field])} — recognized: false promises it blank`,
      );
    }
    // The text is KEPT, whole: an operator who clicks into the proposal must
    // find every word they typed, because the alternative is a pre-flight
    // that quietly drops a street line from an address about to be printed.
    for (const word of input.split(/[\s,\n]+/).filter((w) => w !== "")) {
      assert.ok(
        proposed.addressLine1.includes(word),
        `${JSON.stringify(word)} was dropped from ${JSON.stringify(input)}`,
      );
    }
  }

  // The positive half, so the above is not satisfied by never recognising
  // anything: a recognised input still gets a real split, with its parts in
  // their own boxes.
  const ok = proposeAddressSplit("100 Main St, Springfield, IL 62701");
  assert.equal(ok.recognized, true);
  assert.equal(ok.proposed.city, "Springfield");
});

test("an empty or whitespace-only address proposes nothing at all", () => {
  for (const input of ["", "   ", "\n", ",,,", " , , "]) {
    const { proposed, recognized } = proposeAddressSplit(input);
    assert.equal(recognized, false);
    for (const value of Object.values(proposed)) assert.equal(value, "");
  }
});

// ── Postal code shapes ──────────────────────────────────────────────────────

test("ZIP+4 and a two-token Canadian code are read whole", () => {
  assert.equal(
    proposeAddressSplit("100 Main St, Springfield, IL 62701-1234").proposed.postalCode,
    "62701-1234",
  );
  // "K1A 0B1" is two tokens; peeling one would take "0B1" as the code and
  // leave "K1A" looking like a city.
  const ca = proposeAddressSplit("1 Probe Way, Toronto, ON K1A 0B1");
  assert.equal(ca.proposed.postalCode, "K1A 0B1");
  assert.equal(ca.proposed.state, "ON");
  assert.equal(ca.proposed.city, "Toronto");
  assert.equal(ca.proposed.country, "", "still no country, even for a Canadian code");
});

// ── It is a proposal, not a write ───────────────────────────────────────────

test("the proposal is exactly the structured fields, and leaves free text alone", () => {
  // The shape drops into a form's state as-is: the keys ARE the six
  // structured field names and nothing else — no `address`, so there is no
  // way for a caller to pass this straight back as an overwrite of the free
  // text it was derived from.
  const { proposed } = proposeAddressSplit("100 Main St, Springfield, IL 62701");
  assert.deepEqual(Object.keys(proposed).sort(), [...STRUCTURED_ADDRESS_FIELDS].sort());
  assert.equal("address" in proposed, false, "a proposal must not carry the free-text field");

  // And it is a pure function of its argument: called twice on the same
  // string it answers identically, and the original string is untouched.
  const text = "100 Main St, Springfield, IL 62701";
  assert.deepEqual(proposeAddressSplit(text), proposeAddressSplit(text));
  assert.equal(text, "100 Main St, Springfield, IL 62701");
});

test("a proposal normalises into a recipient input without changing", () => {
  // The round trip Part C will do: propose, let the operator confirm, save.
  // Nothing in the proposal is clamped or re-cased on the way through.
  const { proposed } = proposeAddressSplit("100 Main St, Springfield, IL 62701");
  const normalized = normalizeRecipientInput({ email: "a@b.co", ...proposed });
  for (const field of STRUCTURED_ADDRESS_FIELDS) {
    assert.equal(normalized[field], proposed[field as keyof typeof proposed]);
  }
  assert.equal(normalized.address, "", "proposing never fills the free-text column");
});
