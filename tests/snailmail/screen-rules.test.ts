// The Snail Mail confirm screen's PURE rules (SHA-6073 / GH #54 Part C):
// the action-availability precedence, the stale-attestation warning in BOTH
// directions, and the public-base-URL gate in both directions — the rule that
// decides whether the live path may spend money behind this install's idea of
// its own address.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  SNAIL_MAIL_NOT_OFFERED,
  attestationWarning,
  isPublicBaseUrl,
  snailMailActionState,
} from "../../src/lib/snailmail/screen";
import { SNAIL_MAIL_UNCONFIGURED } from "../../src/lib/snailmail/copy";

// ── snailMailActionState ────────────────────────────────────────────────────

test("no key: the reason is the unconfigured sentence, whatever the offer switch says", () => {
  for (const enabled of [true, false]) {
    const state = snailMailActionState({ configured: false, enabled });
    assert.equal(state.offered, false);
    assert.equal(state.offered ? "" : state.reason, SNAIL_MAIL_UNCONFIGURED);
  }
});

test("key set but the offer switch off: offered=false with its own reason", () => {
  const state = snailMailActionState({ configured: true, enabled: false });
  assert.equal(state.offered, false);
  assert.equal(state.offered ? "" : state.reason, SNAIL_MAIL_NOT_OFFERED);
});

test("key set and offered: the action is available", () => {
  assert.deepEqual(snailMailActionState({ configured: true, enabled: true }), { offered: true });
});

// ── attestationWarning — both directions, per the acceptance ───────────────

test("fires when the published version is newer than the attested one", () => {
  const warning = attestationWarning(1, 2);
  assert.ok(warning !== null);
  assert.match(warning, /version 1/);
  assert.match(warning, /version 2/);
});

test("fires when no version was ever attested", () => {
  const warning = attestationWarning(null, 3);
  assert.ok(warning !== null);
  assert.match(warning, /No version is attested/);
});

test("does NOT fire when the attestation is current — or ahead of it", () => {
  assert.equal(attestationWarning(2, 2), null);
  // An attestation ahead of the published version (the operator re-attested
  // against a draft about to publish) is not "stale"; nothing to warn about.
  assert.equal(attestationWarning(3, 2), null);
});

// ── isPublicBaseUrl — both directions, per the acceptance ──────────────────

test("refused: unset, blank, loopback and unparseable base URLs", () => {
  const refused = [
    undefined,
    null,
    "",
    "   ",
    "http://localhost:3000",
    "https://localhost",
    "http://app.localhost:3000",
    "http://127.0.0.1:3000",
    "http://127.1.2.3",
    "http://0.0.0.0:3000",
    "http://[::1]:3000",
    "not a url",
    "ftp://msa.example.com",
  ];
  for (const raw of refused) {
    assert.equal(isPublicBaseUrl(raw), false, `expected refusal for ${JSON.stringify(raw)}`);
  }
});

test("accepted: public http(s) origins, including with paths and ports", () => {
  const accepted = [
    "https://msa.example.com",
    "https://msa.example.com/",
    "http://msa.example.com:8443",
    " https://msa.example.com ",
  ];
  for (const raw of accepted) {
    assert.equal(isPublicBaseUrl(raw), true, `expected acceptance for ${JSON.stringify(raw)}`);
  }
});
