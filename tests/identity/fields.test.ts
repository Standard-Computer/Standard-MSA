import { test } from "node:test";
import assert from "node:assert/strict";

import {
  composeVenue,
  isValidEmail,
  isValidWebsiteUrl,
  normalizeIdentityInput,
  validateIdentityInput,
  venueValueProblems,
  EMPTY_IDENTITY_INPUT,
  IDENTITY_FIELD_LABELS,
  type MspIdentityInput,
} from "../../src/lib/identity/fields";

const VALID: MspIdentityInput = {
  name: "Standard Computer",
  legalName: "Standard Computer LLC",
  address: "123 Main St, Cabot, AR 72023",
  ownerName: "Sean Kubin",
  email: "alerts@standardcomputer.com",
  phone: "555-0100",
  supportEmail: "help@standardcomputer.com",
  supportHours: "Mon-Fri 8am-5pm Central",
  legalUrl: "https://www.standardcomputer.com/legal",
  website: "https://www.standardcomputer.com",
  venueState: "Lonoke County, AR",
  venueCountry: "USA",
};

test("a fully valid input has no errors", () => {
  assert.deepEqual(validateIdentityInput(VALID), {});
});

test("required fields: name, legal name, email, website, both venue parts", () => {
  const errors = validateIdentityInput(EMPTY_IDENTITY_INPUT);
  assert.deepEqual(
    Object.keys(errors).sort(),
    ["email", "legalName", "name", "venueCountry", "venueState", "website"].sort(),
  );
});

test("address and owner are optional — the preview shows their blank instead", () => {
  const errors = validateIdentityInput({ ...VALID, address: "", ownerName: "" });
  assert.deepEqual(errors, {});
});

test("email must parse", () => {
  assert.equal(isValidEmail("a@b.co"), true);
  assert.equal(isValidEmail("not-an-email"), false);
  assert.equal(isValidEmail("two@at@signs.com"), false);
  assert.equal(isValidEmail("no-tld@host"), false);
  const errors = validateIdentityInput({ ...VALID, email: "nope" });
  assert.ok(errors.email);
});

test("website must be an absolute http(s) URL", () => {
  assert.equal(isValidWebsiteUrl("https://example.com"), true);
  assert.equal(isValidWebsiteUrl("http://localhost:3000"), true);
  assert.equal(isValidWebsiteUrl("example.com"), false); // no scheme
  assert.equal(isValidWebsiteUrl("ftp://example.com"), false);
  assert.equal(isValidWebsiteUrl("http://noDotHost"), false);
  const errors = validateIdentityInput({ ...VALID, website: "example.com" });
  assert.ok(errors.website);
});

test("venue values with braces are surfaced, never silently templated", () => {
  assert.ok(venueValueProblems("Lonoke {County}").length > 0);
  assert.ok(venueValueProblems("{{venue}}").length > 0);
  assert.deepEqual(venueValueProblems("Lonoke County, AR"), []);
  const errors = validateIdentityInput({ ...VALID, venueState: "{venue}" });
  assert.match(errors.venueState ?? "", /brace/);
});

test("venue values must be one clean line", () => {
  assert.ok(venueValueProblems("two\nlines").length > 0);
  assert.ok(venueValueProblems("ctrlchar").length > 0);
});

test("composeVenue joins the parts and tolerates a missing one", () => {
  assert.equal(composeVenue("Lonoke County, AR", "USA"), "Lonoke County, AR, USA");
  assert.equal(composeVenue("  Ontario  ", " Canada "), "Ontario, Canada");
  assert.equal(composeVenue("", "USA"), "USA");
  assert.equal(composeVenue("", ""), "");
});

test("normalize trims every field", () => {
  const n = normalizeIdentityInput({ ...VALID, name: "  Padded  ", email: " a@b.co " });
  assert.equal(n.name, "Padded");
  assert.equal(n.email, "a@b.co");
});

// ── {{msp_phone}} (SHA-4708 / GH #33 §4, AC5) ──────────────────────────────

test("phone is OPTIONAL — a blank one never blocks a save", () => {
  // Same posture as address: an install that skipped onboarding, and every
  // row that predates SHA-4708, must stay saveable.
  assert.deepEqual(validateIdentityInput({ ...VALID, phone: "" }), {});
  assert.ok(!("phone" in validateIdentityInput(EMPTY_IDENTITY_INPUT)));
});

test("phone is a field the shared label map knows, so every surface shows it", () => {
  // /settings/identity and the re-run diff both enumerate this map; a field
  // missing from it is a field that silently does not appear.
  assert.equal(IDENTITY_FIELD_LABELS.phone, "Phone");
  assert.ok("phone" in EMPTY_IDENTITY_INPUT);
  assert.equal(EMPTY_IDENTITY_INPUT.phone, "");
});

test("phone is trimmed at the boundary like every other field", () => {
  assert.equal(normalizeIdentityInput({ ...VALID, phone: "  555-0100  " }).phone, "555-0100");
});

test("no format validation on phone: real numbers are not all one shape", () => {
  for (const phone of ["+44 20 7946 0958", "(555) 010-0100 x2", "555.0100", "call the on-call line"]) {
    assert.deepEqual(validateIdentityInput({ ...VALID, phone }), {}, `${phone} must be accepted`);
  }
});

// ── Support contact + legal URL (SHA-5805 / GH #35 A3) ─────────────────────

const NEW_FIELDS = ["supportEmail", "supportHours", "legalUrl"] as const;

test("all three new fields are OPTIONAL — an existing install keeps saving", () => {
  // THE RULE THAT MUST NOT BEND. Making any of these required would break a
  // re-run of this form on every install that predates them, and the public
  // surfaces are built to show a labelled blank instead.
  assert.deepEqual(
    validateIdentityInput({ ...VALID, supportEmail: "", supportHours: "", legalUrl: "" }),
    {},
  );
  // …and they must not appear among the errors for a wholly empty form.
  const emptyErrors = validateIdentityInput(EMPTY_IDENTITY_INPUT);
  for (const field of NEW_FIELDS) {
    assert.ok(!(field in emptyErrors), `${field} must never be required`);
  }
});

test("each new field is in the shared label map, so every surface shows it", () => {
  // /settings/identity and the re-run diff both enumerate this map; a field
  // missing from it is a field that silently does not appear anywhere.
  for (const field of NEW_FIELDS) {
    assert.ok(IDENTITY_FIELD_LABELS[field], `${field} needs a label`);
    assert.ok(field in EMPTY_IDENTITY_INPUT, `${field} needs an empty default`);
    assert.equal(EMPTY_IDENTITY_INPUT[field], "");
  }
  // The support address must not be LABELLED as the notification one, or an
  // operator fills the wrong box and the agreement cites the alerts inbox.
  assert.notEqual(IDENTITY_FIELD_LABELS.supportEmail, IDENTITY_FIELD_LABELS.email);
});

test("each new field is trimmed at the boundary like every other", () => {
  const n = normalizeIdentityInput({
    ...VALID,
    supportEmail: "  help@example.com  ",
    supportHours: "  Mon-Fri 9-5 Pacific  ",
    legalUrl: "  https://example.com/legal  ",
  });
  assert.equal(n.supportEmail, "help@example.com");
  assert.equal(n.supportHours, "Mon-Fri 9-5 Pacific");
  assert.equal(n.legalUrl, "https://example.com/legal");
});

test("a submission missing the fields this release added still returns field errors", () => {
  // The deploy window (SHA-5805 review, note 1): a tab still running the
  // previous bundle posts the shape it was built with, so every field added
  // in this release is simply absent from the body of the POST. Reading
  // `.trim()` off it threw a TypeError inside the server action, which the
  // operator sees as a crash rather than as the field errors they can act on.
  const previousBundle = {
    name: "Northwind Managed IT",
    legalName: "Northwind Managed IT LLC",
    address: "9 Example Way, Testville, OR 97000",
    ownerName: "Dale Example",
    email: "alerts@northwind.test",
    website: "https://northwind.test",
    venueState: "Washington County",
    venueCountry: "USA",
    // phone, supportEmail, supportHours and legalUrl: not in that bundle.
  };

  const n = normalizeIdentityInput(previousBundle);
  for (const field of ["phone", ...NEW_FIELDS] as const) {
    assert.equal(n[field], "", `${field} must complete to the empty value, not throw`);
  }
  // Still the authoritative gate: nothing was waved through, the optional
  // fields are simply unset, and a required field that arrived missing would
  // come back as its own error rather than as a 500.
  assert.deepEqual(validateIdentityInput(n), {});
  assert.deepEqual(validateIdentityInput(normalizeIdentityInput({})).name, "MSP name is required.");
});

test("a non-empty support email must still parse as one", () => {
  assert.ok(validateIdentityInput({ ...VALID, supportEmail: "nope" }).supportEmail);
  assert.ok(validateIdentityInput({ ...VALID, supportEmail: "two@at@signs.com" }).supportEmail);
  assert.deepEqual(validateIdentityInput({ ...VALID, supportEmail: "a@b.co" }), {});
});

test("a non-empty legal URL must be an absolute http(s) URL", () => {
  assert.ok(validateIdentityInput({ ...VALID, legalUrl: "example.com/legal" }).legalUrl);
  assert.ok(validateIdentityInput({ ...VALID, legalUrl: "ftp://example.com" }).legalUrl);
  assert.ok(validateIdentityInput({ ...VALID, legalUrl: "/legal" }).legalUrl);
  assert.deepEqual(validateIdentityInput({ ...VALID, legalUrl: "https://a.example/legal" }), {});
});

test("support hours may not carry a brace — it renders into contract prose", () => {
  // The sta9063 defect, on the new field: "{{msp_name}}" typed in here would
  // recurse a token into a signed agreement. Same three checks as a venue
  // value, because it is the same kind of value — free text that ends up in
  // rendered prose.
  assert.match(validateIdentityInput({ ...VALID, supportHours: "9-5 {{tz}}" }).supportHours ?? "", /brace/);
  assert.ok(validateIdentityInput({ ...VALID, supportHours: "Mon\nFri" }).supportHours);
  assert.ok(validateIdentityInput({ ...VALID, supportHours: "9-5" }).supportHours);
});

test("support hours accepts the real shapes operators write, timezone included", () => {
  for (const hours of [
    "Monday-Friday 9am-6pm Pacific, excluding public holidays",
    "24/7",
    "Mon-Fri 08:00-18:00 Europe/London; on-call outside those hours",
    "Business hours (GMT+2)",
  ]) {
    assert.deepEqual(validateIdentityInput({ ...VALID, supportHours: hours }), {}, `${hours} must be accepted`);
  }
});
