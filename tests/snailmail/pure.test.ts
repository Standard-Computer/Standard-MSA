// Snail Mail's pure rules (SHA-5896, GH #53): the merge-field constant held
// against the live resolvers, the live-mode confirmation, and the template
// cache.
//
// No database and no network, so these are the assertions that run in
// milliseconds and fail loudly when a rename somewhere else makes the letter
// wrong. The merge-field half is the important one: a merge field this app
// does not actually send prints EMPTY on a real posted letter, which nobody
// gets to re-read.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  LIVE_MODE_CONFIRMATION,
  LIVE_MODE_NOT_CONFIRMED,
  resolveTestMode,
  SNAIL_MAIL_UNCONFIGURED,
  templateCountMessage,
  TEST_MODE_EXPLANATION,
} from "../../src/lib/snailmail/copy";
import {
  SNAIL_MAIL_MERGE_FIELDS,
  stannpMergeToken,
} from "../../src/lib/snailmail/mergeFields";
import { acceptanceMergeVars, recipientMergeVars } from "../../src/lib/sends/merge";

// ── The merge-field constant vs. the live resolvers ─────────────────────────

const names = () => SNAIL_MAIL_MERGE_FIELDS.map((f) => f.name);

test("the field list is non-empty, unique, and split into address and merge", () => {
  // Non-vacuity: every rule below filters this list, so an empty or
  // duplicated list would make the file green while checking nothing.
  assert.ok(SNAIL_MAIL_MERGE_FIELDS.length >= 20, `found ${SNAIL_MAIL_MERGE_FIELDS.length}`);
  assert.equal(new Set(names()).size, names().length, "no field is listed twice");
  const kinds = new Set(SNAIL_MAIL_MERGE_FIELDS.map((f) => f.kind));
  assert.deepEqual([...kinds].sort(), ["address", "merge"], "both kinds are present");
  for (const field of SNAIL_MAIL_MERGE_FIELDS) {
    assert.ok(field.description.trim().length > 0, `${field.name} explains itself`);
    // The names reach Stannp as `recipient[<name>]`, so a name with a bracket
    // or a space would produce a parameter Stannp cannot route.
    assert.match(field.name, /^[a-z0-9_]+$/, `${field.name} is a safe parameter name`);
  }
});

test("every client_* and signer field the constant lists is one recipientMergeVars REALLY emits", () => {
  // THE anti-drift rule, in the direction that matters: a field the screen
  // advertises but the app never sends is a blank on a posted letter.
  // Measured against the live resolver with every input filled, which is the
  // only call that emits the full set.
  //
  // NO `as Parameters<…>` cast on this fixture, deliberately. It carried one
  // until SHA-5899, and the cast is what let six new RecipientInput fields
  // reach `recipientMergeVars` as `undefined` — a TypeError at runtime in
  // this very test, where a typed object would have reded at `tsc` with the
  // field names in the message. A fixture that lies about its type tests the
  // lie.
  const emitted = recipientMergeVars({
    fullName: "Ada Lovelace",
    companyName: "Northwind Ltd",
    legalName: "Northwind Limited",
    address: "1 Analytical Way",
    email: "ada@northwind.example",
    phone: "+1 555 0100",
    addressLine1: "1 Analytical Way",
    addressLine2: "Difference Wing",
    city: "Northwind",
    state: "NW",
    postalCode: "00001",
    country: "GB",
  });

  const advertised = names().filter((n) => n.startsWith("client_") || n === "signer_name");
  assert.ok(advertised.length >= 7, `expected the client token set, found ${advertised.length}`);
  for (const name of advertised) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(emitted, name),
      `the screen advertises ${name} but src/lib/sends/merge.ts does not emit it`,
    );
  }

  // …and the other direction, so a token the resolver GAINS is not silently
  // missing from the letter reference.
  for (const name of Object.keys(emitted)) {
    assert.ok(
      names().includes(name),
      `recipientMergeVars emits ${name} but SNAIL_MAIL_MERGE_FIELDS does not list it — ` +
        `add it, or #54 will send a field no template knows about`,
    );
  }
});

test("both date tokens are the ones acceptanceMergeVars emits, and both are optional", () => {
  const dated = acceptanceMergeVars(new Date("2026-12-04T10:00:00Z"));
  assert.deepEqual(Object.keys(dated).sort(), ["accepted_date", "effective_date"]);
  for (const name of Object.keys(dated)) {
    const field = SNAIL_MAIL_MERGE_FIELDS.find((f) => f.name === name);
    assert.ok(field, `${name} is listed`);
    // Not known at letter-creation time for an unaccepted send, so a template
    // must read as complete without it.
    assert.equal(field.alwaysPresent, false, `${name} must be marked as possibly empty`);
  }
  // The resolver emits NOTHING before acceptance, which is exactly why.
  assert.deepEqual(acceptanceMergeVars(null), {});
});

test("the Stannp merge token wraps the name and nothing else", () => {
  for (const field of SNAIL_MAIL_MERGE_FIELDS) {
    assert.equal(stannpMergeToken(field), `{{${field.name}}}`);
  }
  // The copy button hands over something a template designer can paste, so
  // the braces are part of it rather than something they have to remember.
  assert.equal(new Set(SNAIL_MAIL_MERGE_FIELDS.map(stannpMergeToken)).size, names().length);
});

test("the address fields Stannp needs for delivery are all present", () => {
  // GH #53 § 2 names "the standard address fields" and Stannp's own letters
  // API requires these to post anything at all.
  const address = SNAIL_MAIL_MERGE_FIELDS.filter((f) => f.kind === "address").map((f) => f.name);
  for (const required of ["address1", "city", "zipcode", "country"]) {
    assert.ok(address.includes(required), `${required} is a Stannp delivery field`);
  }
  // And they are marked as required rather than as "may be empty", because a
  // letter with no city does not get delivered.
  for (const name of ["address1", "city", "zipcode", "country"]) {
    assert.equal(
      SNAIL_MAIL_MERGE_FIELDS.find((f) => f.name === name)?.alwaysPresent,
      true,
      `${name} is not optional for a posted letter`,
    );
  }
});

test("the constant is standalone — it does not import the still-open #48 catalog", async () => {
  // GH #53 § 6 / CTO decision 6: #48 is OPEN, so this lane must not wait on
  // it or depend on it. A dependency would also make this module unusable
  // from #54 until #48 lands.
  const { readFileSync } = await import("node:fs");
  const source = readFileSync("src/lib/snailmail/mergeFields.ts", "utf8");
  assert.doesNotMatch(source, /^import[^\n]*from/m, "no imports at all: it is a data module");
});

// ── Live mode (GH #53 § 2: "turning it off requires a confirm") ─────────────

test("test mode stays on unless live mode is explicitly confirmed", () => {
  // The asymmetry is the whole rule. Three of these four cases keep test mode
  // on, and the fourth is the only one that posts real letters.
  assert.deepEqual(resolveTestMode({ testMode: true, liveModeConfirmed: false }), {
    testMode: true,
  });
  assert.deepEqual(
    resolveTestMode({ testMode: true, liveModeConfirmed: true }),
    { testMode: true },
    "a confirmation while staying in test mode is ignored, not a trigger",
  );
  assert.deepEqual(resolveTestMode({ testMode: false, liveModeConfirmed: false }), {
    testMode: true,
    refusal: LIVE_MODE_NOT_CONFIRMED,
  });
  assert.deepEqual(resolveTestMode({ testMode: false, liveModeConfirmed: true }), {
    testMode: false,
  });
});

test("an unconfirmed attempt to go live is REFUSED, and says so", () => {
  // Not silently ignored: an operator who unticked test mode and got no
  // message would believe the instance is live, and discover otherwise when a
  // client does not receive a letter.
  const outcome = resolveTestMode({ testMode: false, liveModeConfirmed: false });
  assert.equal(outcome.testMode, true);
  assert.ok("refusal" in outcome && outcome.refusal, "the refusal is reported");
  assert.match(outcome.refusal ?? "", /test mode stays on/i);
});

test("the confirmation sentence names the cost, because that is what is irreversible", () => {
  // GH #53 § 2: "a confirm that says real letters cost money".
  assert.match(LIVE_MODE_CONFIRMATION, /real letters/i);
  assert.match(LIVE_MODE_CONFIRMATION, /cost money/i);
});

test("the unconfigured sentence is the one GH #53 asked for, verbatim", () => {
  assert.equal(
    SNAIL_MAIL_UNCONFIGURED,
    "Not configured. Snail Mail actions on MSA sends stay disabled until a key is set.",
  );
  // The test-mode explanation is quoted in the issue too.
  assert.match(TEST_MODE_EXPLANATION, /sample PDF/);
  assert.match(TEST_MODE_EXPLANATION, /no charge/);
});

test("the connection-test message carries a count and never a template name", () => {
  // It becomes a redirect query string, so a template NAME — operator data —
  // has no business in it.
  assert.equal(templateCountMessage(0), "Stannp accepted the key. 0 letter templates found.");
  assert.equal(templateCountMessage(1), "Stannp accepted the key. 1 letter template found.");
  assert.equal(templateCountMessage(7), "Stannp accepted the key. 7 letter templates found.");
});

// ── The template cache ─────────────────────────────────────────────────────

test("the template cache is empty until a connection test fills it, and can be forgotten", async () => {
  const cache = await import("../../src/lib/snailmail/templateCache");
  cache.forgetTemplates();
  assert.equal(cache.cachedTemplates(), null, "a fresh process offers the typed-id field");

  cache.cacheTemplates([{ id: "1", name: "MSA letter" }]);
  assert.deepEqual(cache.cachedTemplates(), [{ id: "1", name: "MSA letter" }]);

  // Forgotten when the key changes: a list fetched under the old key may be
  // from a different Stannp account.
  cache.forgetTemplates();
  assert.equal(cache.cachedTemplates(), null);
});
