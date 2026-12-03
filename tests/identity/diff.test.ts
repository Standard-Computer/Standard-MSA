import { test } from "node:test";
import assert from "node:assert/strict";

import { identityChanges } from "../../src/lib/identity/diff";
import { EMPTY_IDENTITY_INPUT } from "../../src/lib/identity/fields";

const BASE = {
  name: "Standard Computer",
  legalName: "Standard Computer LLC",
  address: "123 Main St",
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

test("identical inputs produce no changes", () => {
  assert.deepEqual(identityChanges(BASE, { ...BASE }), []);
});

test("whitespace-only differences are not changes", () => {
  assert.deepEqual(identityChanges(BASE, { ...BASE, name: "  Standard Computer  " }), []);
});

test("each changed field is reported with label, before and after", () => {
  const changes = identityChanges(BASE, { ...BASE, venueState: "Pulaski County, AR", email: "ops@standardcomputer.com" });
  assert.equal(changes.length, 2);
  const venue = changes.find((c) => c.field === "venueState");
  assert.deepEqual(venue, {
    field: "venueState",
    label: "Venue state/province",
    before: "Lonoke County, AR",
    after: "Pulaski County, AR",
  });
});

test("first run: every filled field reads as blank -> value", () => {
  const changes = identityChanges(EMPTY_IDENTITY_INPUT, BASE);
  // 12 = the 9 original fields + SHA-5805's supportEmail, supportHours and
  // legalUrl, all of which BASE fills. Kept a literal on purpose: it is what
  // goes stale, loudly, if a field is ever added to the form without the
  // re-run diff being thought about.
  assert.equal(changes.length, 12);
  assert.ok(changes.every((c) => c.before === "" && c.after !== ""));
});
