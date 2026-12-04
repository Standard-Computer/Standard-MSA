// SHA-5875 / GH #45 — the void predicates and their one wording, PURE.
//
// The behaviour these feed is proved end to end against a real database in
// ./superseded-links-db.test.ts, which drives the real accept, decline and
// re-send paths. What is worth pinning HERE is the part that cannot be seen
// from any one of those paths: that `isVoidedLink` is strictly narrower than
// `isSupersededSend`, in both polarities, because the whole of "existing
// signed acceptances stay intact" rests on that one difference.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  isSupersededSend,
  isVoidedLink,
  supersededLinkMessage,
} from "../../src/lib/sends/superseded";

const RETIRED = new Date("2026-12-04T10:00:00Z");

function send(retiredAt: Date | null, acceptance: object | null) {
  return {
    documentVersion: {
      document: {
        slug: "coastal-msa",
        title: "Coastal Networks MSA",
        kind: "msa",
        retiredAt,
      },
    },
    acceptance,
  };
}

const IN_FORCE = { slug: "msa", title: "Managed Services Agreement", kind: "msa" };

test("isSupersededSend is exactly `the document is retired` — both polarities", () => {
  assert.equal(isSupersededSend(send(null, null)), false);
  assert.equal(isSupersededSend(send(RETIRED, null)), true);
  // An acceptance makes no difference to the WRITE question: a superseded
  // agreement must gain no new signature and no new invitation either way.
  assert.equal(isSupersededSend(send(RETIRED, { acceptedAt: RETIRED })), true);
});

test("isVoidedLink spares an already-accepted send — the whole of criterion 5", () => {
  // The four cases, so neither conjunct can be dropped without a red test.
  assert.equal(isVoidedLink(send(RETIRED, null)), true, "superseded + unaccepted is void");
  assert.equal(
    isVoidedLink(send(RETIRED, { acceptedAt: RETIRED })),
    false,
    "a recipient who already signed keeps a working link to their own copy",
  );
  assert.equal(isVoidedLink(send(null, null)), false, "an outstanding live link is not void");
  assert.equal(
    isVoidedLink(send(null, { acceptedAt: RETIRED })),
    false,
    "an accepted live send is not void",
  );
});

test("the refusal names the replaced agreement AND the one now in force", () => {
  const message = supersededLinkMessage(send(RETIRED, null), IN_FORCE);
  assert.match(message, /Coastal Networks MSA/, "it names what was replaced");
  assert.match(message, /no longer valid/, "it says the link is dead");
  assert.match(message, /Managed Services Agreement/, "it names the replacement");
  assert.match(message, /\/legal\/msa/, "and where to read it");
  assert.match(message, /MSA currently in force/);
});

test("with nothing in force the refusal still says why, and names no document", () => {
  const message = supersededLinkMessage(send(RETIRED, null), null);
  assert.match(message, /no longer valid/);
  assert.match(message, /No MSA is currently in force/);
  // The fallback must not leave a dangling link to a document it cannot name.
  assert.ok(!message.includes("/legal/"), `the null branch linked somewhere: ${message}`);
});
