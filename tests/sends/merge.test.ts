// Recipient merge variables and the filled/public render modes (SHA-2959).
//
// The load-bearing test in this file is the last one: public mode must be
// incapable of rendering a recipient value even when one is handed to it.

import { test } from "node:test";
import assert from "node:assert/strict";

import { mspValuesFrom } from "../../src/lib/legal/embedAssemble";
import { hasRawTokens, parseVersionDefaults, renderLegalBody } from "../../src/lib/legal/variables";
import { normalizeRecipientInput } from "../../src/lib/sends/fields";
import {
  acceptanceMergeVars,
  parseMergeVars,
  recipientMergeVars,
} from "../../src/lib/sends/merge";

const MSP = mspValuesFrom({
  name: "Standard Computer",
  legalName: "Standard Computer LLC",
  address: "1 Main St, Lincoln NE",
  ownerName: "Sean",
  email: "sean@standardcomputer.com",
  website: "https://standardcomputer.com",
  venue: "Nebraska",
});

const BODY =
  "{{msp_name}} agrees with {{client_name}} of {{client_company}} " +
  "at {{client_address}}, contactable at {{client_email}}, " +
  "signed by {{signer_name}} on {{accepted_date}}.";

test("an email-only send produces no recipient values at all", () => {
  const vars = recipientMergeVars(normalizeRecipientInput({ email: "dana@mail.shadowpsa.com" }));
  assert.deepEqual(vars, { client_email: "dana@mail.shadowpsa.com" });
});

test("empty fields are omitted, so the generic wording still applies", () => {
  const vars = recipientMergeVars(
    normalizeRecipientInput({ email: "dana@mail.shadowpsa.com", companyName: "Reyes Dental" }),
  );
  assert.equal(vars.client_name, "Reyes Dental", "a known company names the Client");
  assert.equal("client_address" in vars, false, "an uncaptured field is absent, not empty");

  const filled = renderLegalBody(BODY, "filled", MSP, {}, vars);
  assert.match(filled, /Reyes Dental/);
  assert.match(filled, /the Client's address of record/, "absent field falls back to generic prose");
  assert.ok(!hasRawTokens(filled), "no raw token survives");
  assert.ok(!filled.includes("[unset:"), "a complete agreement shows no holes");
});

test("signer_name does not fall back to a company — a company cannot sign", () => {
  const vars = recipientMergeVars(
    normalizeRecipientInput({ email: "dana@mail.shadowpsa.com", companyName: "Reyes Dental" }),
  );
  assert.equal("signer_name" in vars, false);

  const withPerson = recipientMergeVars(
    normalizeRecipientInput({ email: "dana@mail.shadowpsa.com", fullName: "Dana Reyes" }),
  );
  assert.equal(withPerson.signer_name, "Dana Reyes");
});

test("legal name falls back through company to person, and vice versa", () => {
  const legalOnly = recipientMergeVars(
    normalizeRecipientInput({ email: "d@mail.shadowpsa.com", legalName: "Reyes Dental Group LLC" }),
  );
  assert.equal(legalOnly.client_name, "Reyes Dental Group LLC");
  assert.equal(legalOnly.client_company, "Reyes Dental Group LLC");

  const personOnly = recipientMergeVars(
    normalizeRecipientInput({ email: "d@mail.shadowpsa.com", fullName: "Dana Reyes" }),
  );
  assert.equal(personOnly.client_legal_name, "Dana Reyes");
  assert.equal("client_company" in personOnly, false, "a person is not a company");
});

// ── The structured address tokens (SHA-5899 / GH #54 § A3) ─────────────────
//
// `client_city`, `client_state` and `client_zip` are the three tokens GH #48
// had to mark "not captured yet", because a one-field free-text address
// cannot answer them. These are the tests that they now fill, that they still
// obey this module's omit-when-empty contract, and — the load-bearing half —
// that the free-text address is never rewritten by them.

test("client_city / client_state / client_zip fill from the structured address", () => {
  const vars = recipientMergeVars(
    normalizeRecipientInput({
      email: "dana@mail.shadowpsa.com",
      addressLine1: "100 Main St",
      city: "Springfield",
      state: "IL",
      postalCode: "62701",
      country: "US",
    }),
  );
  assert.equal(vars.client_city, "Springfield");
  assert.equal(vars.client_state, "IL");
  assert.equal(vars.client_zip, "62701");
});

test("each structured token is omitted on its own when its part is empty", () => {
  // Per-token, not "the address is absent": an install that captured a city
  // and a ZIP but no state must fill two tokens and omit the third, so the
  // state clause falls through to the generic wording instead of printing a
  // hole or an empty string.
  const partial = recipientMergeVars(
    normalizeRecipientInput({
      email: "dana@mail.shadowpsa.com",
      city: "Springfield",
      postalCode: "62701",
    }),
  );
  assert.equal(partial.client_city, "Springfield");
  assert.equal(partial.client_zip, "62701");
  assert.equal("client_state" in partial, false, "an uncaptured part is absent, not empty");

  // And none of the three appears at all on a send that captured no address.
  const none = recipientMergeVars(normalizeRecipientInput({ email: "dana@mail.shadowpsa.com" }));
  for (const token of ["client_city", "client_state", "client_zip", "client_address"]) {
    assert.equal(token in none, false, `${token} must be omitted, not ""`);
  }

  // Whitespace is empty, not a captured value — the same rule the rest of
  // the form keeps, so " " in a city box does not print a blank city.
  const blank = recipientMergeVars(
    normalizeRecipientInput({ email: "dana@mail.shadowpsa.com", city: "   " }),
  );
  assert.equal("client_city" in blank, false);
});

test("client_address PREFERS the free text and never rewrites it", () => {
  // The free-text column is what an operator typed for a contract's notices
  // clause. A composed line that reordered or re-punctuated it would be this
  // app editing an agreement's terms, so free text wins whole — even when
  // every structured part is also captured, and even when the two disagree.
  const both = recipientMergeVars(
    normalizeRecipientInput({
      email: "dana@mail.shadowpsa.com",
      address: "PO Box 12, Springfield IL",
      addressLine1: "100 Main St",
      city: "Springfield",
      state: "IL",
      postalCode: "62701",
    }),
  );
  assert.equal(both.client_address, "PO Box 12, Springfield IL", "free text wins, verbatim");
  // ...while the three part tokens still come from the parts, so a letter can
  // address an envelope from them.
  assert.equal(both.client_city, "Springfield");
  assert.equal(both.client_zip, "62701");
});

test("client_address FALLS BACK to the structured parts when the free text is empty", () => {
  const composed = recipientMergeVars(
    normalizeRecipientInput({
      email: "dana@mail.shadowpsa.com",
      addressLine1: "100 Main St",
      addressLine2: "Suite 4",
      city: "Springfield",
      state: "IL",
      postalCode: "62701",
      country: "US",
    }),
  );
  assert.equal(composed.client_address, "100 Main St, Suite 4, Springfield, IL 62701, US");

  // Above the floor below, every remaining part stays optional: a street and
  // a city with no state, ZIP or country still compose a line a human would
  // write rather than a run of stray punctuation.
  assert.equal(
    recipientMergeVars(
      normalizeRecipientInput({
        email: "d@mail.shadowpsa.com",
        addressLine1: "100 Main St",
        city: "Springfield",
      }),
    ).client_address,
    "100 Main St, Springfield",
  );
});

test("client_address is OMITTED rather than composed from a single fragment", () => {
  // The defect this pins, measured through POST /api/v1/sends and read back
  // off Send.mergedVarsJson: a lone `country` of "US" froze
  // `client_address: "US"`, so the Standard MSA's notices clause rendered
  // "Notices shall be sent to the Client at US." — a confident sentence
  // naming a place no notice can be delivered to, frozen into a signed
  // agreement. A lone city froze "Lincoln", a lone ZIP "68502", a lone
  // second line "Suite 4".
  //
  // Omission is not a smaller version of that answer, it is the RIGHT one:
  // the token falls through to its default and the clause reads "…at the
  // Client's address of record", which is true and complete. So this asserts
  // omission POSITIVELY — `in`, not a comparison against "" — because an
  // empty string would print the hole this module exists to avoid.
  const fragments: Record<string, string>[] = [
    { country: "US" },
    { city: "Lincoln" },
    { postalCode: "68502" },
    { addressLine2: "Suite 4" },
    { state: "NE" },
    // A street with no locality, and a locality with no street: each half of
    // the floor alone is still not an address.
    { addressLine1: "100 Main St" },
    { city: "Springfield", state: "IL", postalCode: "62701" },
    { addressLine1: "100 Main St", addressLine2: "Suite 4", state: "IL", postalCode: "62701" },
  ];
  for (const fragment of fragments) {
    const vars = recipientMergeVars(
      normalizeRecipientInput({ email: "d@mail.shadowpsa.com", ...fragment }),
    );
    assert.equal(
      "client_address" in vars,
      false,
      `${JSON.stringify(fragment)} composed client_address ${JSON.stringify(vars.client_address)} ` +
        "— a notices clause must not name an address assembled from one fragment",
    );
    // ...while the parts that WERE captured still fill their own tokens, so
    // this is an omission of the composed line and not of the address data.
    if (fragment.city !== undefined) assert.equal(vars.client_city, fragment.city);
    if (fragment.postalCode !== undefined) assert.equal(vars.client_zip, fragment.postalCode);
  }

  // And free text is unaffected by the floor: it is the operator's own line,
  // so it prints whole however sparse the structured parts beside it are.
  assert.equal(
    recipientMergeVars(
      normalizeRecipientInput({
        email: "d@mail.shadowpsa.com",
        address: "behind the blue door",
        country: "US",
      }),
    ).client_address,
    "behind the blue door",
  );
});

test("the structured address keeps a contract complete, with no raw tokens", () => {
  // The end-to-end claim, in the renderer the public surface uses: an MSA
  // sent to a recipient captured through the postal form reads as a finished
  // agreement, with no `{{token}}` and no `[unset:` hole.
  const body =
    "{{client_name}} of {{client_city}}, {{client_state}} {{client_zip}} " +
    "at {{client_address}}.";
  const vars = recipientMergeVars(
    normalizeRecipientInput({
      email: "dana@mail.shadowpsa.com",
      companyName: "Reyes Dental",
      addressLine1: "100 Main St",
      city: "Springfield",
      state: "IL",
      postalCode: "62701",
    }),
  );
  const filled = renderLegalBody(body, "filled", MSP, {}, vars);
  assert.match(filled, /Springfield, IL 62701/);
  assert.ok(!hasRawTokens(filled), "no raw token survives");
  assert.ok(!filled.includes("[unset:"), "a complete agreement shows no holes");

  // And PUBLIC mode still cannot print any of them — the guard that matters
  // most in this file, now that three more recipient values exist to leak.
  const published = renderLegalBody(body, "public", MSP, {}, vars);
  for (const value of ["Springfield", "IL", "62701", "100 Main St"]) {
    assert.ok(!published.includes(value), `public surface leaked ${value}`);
  }
  assert.ok(!hasRawTokens(published));
});

test("date tokens appear only once accepted", () => {
  assert.deepEqual(acceptanceMergeVars(null), {});
  assert.deepEqual(acceptanceMergeVars(new Date("2026-11-19T10:30:00Z")), {
    accepted_date: "2026-11-19",
    effective_date: "2026-11-19",
  });

  const unaccepted = renderLegalBody(BODY, "filled", MSP, {}, { client_name: "Dana" });
  assert.match(unaccepted, /the date of acceptance/, "an unsigned agreement has no effective date");
});

test("a recipient value beats a version default for the same token", () => {
  const defaults = parseVersionDefaults('{"client_name":"TEMPLATE PLACEHOLDER"}');
  const filled = renderLegalBody(BODY, "filled", MSP, defaults, { client_name: "Dana Reyes" });
  assert.match(filled, /Dana Reyes/);
  assert.ok(!filled.includes("TEMPLATE PLACEHOLDER"), "we now know who this is");
});

test("parseMergeVars survives a corrupt frozen blob", () => {
  assert.deepEqual(parseMergeVars("not json"), {});
  assert.deepEqual(parseMergeVars("[1,2]"), {});
  assert.deepEqual(parseMergeVars('{"client_name":"Dana","n":5}'), { client_name: "Dana" });
  assert.deepEqual(parseMergeVars('{"CLIENT_NAME":"Dana"}'), { client_name: "Dana" });
});

test("PUBLIC mode cannot render a recipient value even when handed one", () => {
  const leak = {
    client_name: "Dana Reyes",
    client_email: "dana@mail.shadowpsa.com",
    client_address: "100 Main St, Springfield IL",
    signer_name: "Dana Reyes",
  };
  const published = renderLegalBody(BODY, "public", MSP, {}, leak);

  for (const value of Object.values(leak)) {
    assert.ok(
      !published.includes(value),
      `public surface leaked a recipient value: ${value}`,
    );
  }
  // It still reads as a complete agreement, in generic prose.
  assert.match(published, /the Client/);
  assert.ok(!hasRawTokens(published));

  // And the same call in filled mode DOES render them — proving the guard is
  // the mode, not a quirk of this body or these values.
  const filled = renderLegalBody(BODY, "filled", MSP, {}, leak);
  for (const value of Object.values(leak)) {
    assert.ok(filled.includes(value), `filled mode must render ${value}`);
  }
});
