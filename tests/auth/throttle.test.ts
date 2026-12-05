// Login throttle (SHA-3047). One shared password means the login form is a
// guessing target, so the counting rules get asserted rather than assumed.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { trustedClientIpFrom } from "../../src/lib/auth/client-ip";
import {
  clearFailedLogins,
  FAILURE_WINDOW_MS,
  FRESH,
  isExpired,
  LOCKOUT_MS,
  lockoutRemainingMs,
  MAX_FAILURES,
  MAX_GLOBAL_FAILURES,
  MAX_TRACKED_CLIENTS,
  noteFailedLogin,
  recordFailure,
  resetThrottleForTests,
  throttleRemainingMs,
} from "../../src/lib/auth/throttle";

const NOW = 1_763_500_000_000;

beforeEach(() => resetThrottleForTests());

test("a client is locked out on the MAX_FAILURES-th failure, not before", () => {
  let state = FRESH;
  for (let i = 1; i < MAX_FAILURES; i++) {
    state = recordFailure(state, NOW);
    assert.equal(lockoutRemainingMs(state, NOW), 0, `failure ${i} must not lock`);
  }
  state = recordFailure(state, NOW);
  assert.equal(lockoutRemainingMs(state, NOW), LOCKOUT_MS);
});

test("the lockout runs out, and the wait shrinks as it does", () => {
  let state = FRESH;
  for (let i = 0; i < MAX_FAILURES; i++) state = recordFailure(state, NOW);
  assert.equal(lockoutRemainingMs(state, NOW + LOCKOUT_MS / 2), LOCKOUT_MS / 2);
  assert.equal(lockoutRemainingMs(state, NOW + LOCKOUT_MS), 0);
  assert.equal(lockoutRemainingMs(state, NOW + LOCKOUT_MS + 1), 0);
});

test("failures spread beyond the window never accumulate into a lockout", () => {
  // An honest operator mistyping once a day must never lock themselves out.
  let state = FRESH;
  for (let day = 0; day < 10; day++) {
    state = recordFailure(state, NOW + day * 24 * 60 * 60 * 1000);
    assert.equal(state.failures, 1);
    assert.equal(lockoutRemainingMs(state, NOW + day * 24 * 60 * 60 * 1000), 0);
  }
});

test("the window restarts exactly at FAILURE_WINDOW_MS", () => {
  let state = recordFailure(FRESH, NOW);
  state = recordFailure(state, NOW + FAILURE_WINDOW_MS - 1);
  assert.equal(state.failures, 2, "inside the window the count grows");
  state = recordFailure(state, NOW + FAILURE_WINDOW_MS);
  assert.equal(state.failures, 1, "at the boundary the window restarts");
});

test("state is only droppable once BOTH the lockout and the window have lapsed", () => {
  let state = FRESH;
  for (let i = 0; i < MAX_FAILURES; i++) state = recordFailure(state, NOW);
  assert.equal(isExpired(state, NOW), false, "locked right now");
  // Written against the constants rather than today's values, which happen to
  // be equal: the invariant is "the later of the two", not a number.
  const bothLapsed = Math.max(LOCKOUT_MS, FAILURE_WINDOW_MS);
  assert.equal(isExpired(state, NOW + bothLapsed - 1), false, "one of the two still runs");
  assert.equal(isExpired(state, NOW + bothLapsed), true);
});

test("a lockout earned late in the window is not dropped when the window lapses", () => {
  // The window starts at the FIRST failure, so a burst finishing just before
  // it lapses earns a lockout that outlives it. Pruning on the window alone
  // would hand the attacker their attempts back.
  let state = recordFailure(FRESH, NOW);
  const last = NOW + FAILURE_WINDOW_MS - 1;
  for (let i = 1; i < MAX_FAILURES; i++) state = recordFailure(state, last);
  assert.equal(lockoutRemainingMs(state, last), LOCKOUT_MS, "the burst locked out");
  assert.equal(isExpired(state, NOW + FAILURE_WINDOW_MS), false, "still locked, so still tracked");
  assert.equal(isExpired(state, last + LOCKOUT_MS), true);
});

test("the store locks one client without touching another", () => {
  for (let i = 0; i < MAX_FAILURES; i++) noteFailedLogin("10.0.0.1", NOW);
  assert.equal(throttleRemainingMs("10.0.0.1", NOW), LOCKOUT_MS);
  assert.equal(throttleRemainingMs("10.0.0.2", NOW), 0);
  assert.equal(throttleRemainingMs(null, NOW), 0);
});

test("a successful sign-in forgets the failures before it", () => {
  for (let i = 0; i < MAX_FAILURES - 1; i++) noteFailedLogin("10.0.0.1", NOW);
  clearFailedLogins("10.0.0.1");
  assert.equal(noteFailedLogin("10.0.0.1", NOW), 0, "count restarted from zero");
});

test("the operator-facing limits hold the values the docs promise", () => {
  // Every other assertion in this file derives its loop bound from these
  // constants, so the suite asks the subject what to expect and any value
  // passes — mutating MAX_GLOBAL_FAILURES from 50 to 5000 survived all of
  // them. These numbers are operator-facing: docs/SELF-HOSTING.md § "Login
  // throttle" promises "5 times inside 15 minutes" and a floor of "50
  // failures in 15 minutes", so drift here silently falsifies the docs.
  assert.equal(MAX_FAILURES, 5, "docs promise 5 per-client failures");
  assert.equal(MAX_GLOBAL_FAILURES, 50, "docs promise a floor of 50");
  assert.equal(
    MAX_GLOBAL_FAILURES,
    MAX_FAILURES * 10,
    "the floor's stated rationale is ten times the per-client limit",
  );
  assert.equal(LOCKOUT_MS, 15 * 60 * 1000, "docs promise a 15-minute wait");
  assert.equal(FAILURE_WINDOW_MS, 15 * 60 * 1000, "docs promise a 15-minute window");
  // Floor tests below spread failures as `192.0.2.${i % 256}`, which only
  // yields distinct addresses while the floor stays under 256.
  assert.ok(MAX_GLOBAL_FAILURES <= 256, "the floor tests' address generator stays injective");
});

test("attempts with no attributable IP are counted against the global floor", () => {
  // SHA-3068: `null` means no trusted proxy named this caller, so it shares
  // the floor rather than a per-client bucket. The floor is LOOSER than
  // MAX_FAILURES on purpose — a shared bucket is a lockout anyone can trip,
  // so an operator's handful of typos must not reach it.
  assert.ok(MAX_GLOBAL_FAILURES > MAX_FAILURES, "the floor must be looser than the per-IP limit");
  for (let i = 0; i < MAX_GLOBAL_FAILURES - 1; i++) {
    noteFailedLogin(null, NOW);
    assert.equal(throttleRemainingMs(null, NOW), 0, `floor failure ${i + 1} must not lock`);
  }
  assert.equal(noteFailedLogin(null, NOW), LOCKOUT_MS, "the MAX_GLOBAL_FAILURES-th locks");
  assert.equal(throttleRemainingMs(null, NOW), LOCKOUT_MS);
});

test("the floor still bites an attacker who rotates x-forwarded-for with no proxy", () => {
  // The no-proxy deployment: every hop is caller-supplied, so every attempt
  // resolves to `null` no matter what header is sent. Before SHA-3068 this
  // was the ONLY bucket and it locked at 5; the point now is that rotation
  // buys nothing — the attempts all land in the same place and are capped.
  for (let i = 0; i < MAX_GLOBAL_FAILURES; i++) {
    const ip = trustedClientIpFrom(
      (name) => (name === "x-forwarded-for" ? `203.0.113.${i % 256}` : null),
      0,
    );
    assert.equal(ip, null, "no trusted hop, so nothing is attributable");
    noteFailedLogin(ip, NOW);
  }
  assert.equal(throttleRemainingMs(null, NOW), LOCKOUT_MS, "rotation bought no extra allowance");
});

test("an attacker rotating x-forwarded-for behind a trusted proxy is locked out", () => {
  // The defect end to end. One trusted proxy appends the real client, so
  // every rotated prefix resolves to the SAME key and MAX_FAILURES bites.
  for (let i = 0; i < MAX_FAILURES; i++) {
    const ip = trustedClientIpFrom(
      (name) => (name === "x-forwarded-for" ? `10.0.0.${i}, 192.0.2.50` : null),
      1,
    );
    assert.equal(ip, "192.0.2.50");
    noteFailedLogin(ip, NOW);
  }
  assert.equal(throttleRemainingMs("192.0.2.50", NOW), LOCKOUT_MS);
});

test("a burst of unattributable guesses cannot lock out a named operator", () => {
  // The floor's cost is that it is shared, so it must not be reachable as a
  // denial of service against a caller the proxy DOES name.
  for (let i = 0; i < MAX_GLOBAL_FAILURES * 2; i++) noteFailedLogin(null, NOW);
  assert.equal(throttleRemainingMs(null, NOW), LOCKOUT_MS, "the floor is locked");
  assert.equal(throttleRemainingMs("192.0.2.50", NOW), 0, "a trusted caller is unaffected");
});

test("the floor counts attributable failures too, so spreading addresses cannot evade it", () => {
  // A per-IP bucket cannot see a spread of real addresses; the floor can.
  for (let i = 0; i < MAX_GLOBAL_FAILURES; i++) noteFailedLogin(`192.0.2.${i % 256}`, NOW);
  assert.equal(throttleRemainingMs(null, NOW), LOCKOUT_MS, "the spread reached the floor");
});

test("the floor lapses with its own window, like any other bucket", () => {
  for (let i = 0; i < MAX_GLOBAL_FAILURES; i++) noteFailedLogin(null, NOW);
  assert.equal(throttleRemainingMs(null, NOW), LOCKOUT_MS);
  const later = NOW + LOCKOUT_MS + FAILURE_WINDOW_MS + 1;
  assert.equal(throttleRemainingMs(null, later), 0, "the lockout ran out");
  // And the count restarts rather than resuming near the limit.
  assert.equal(noteFailedLogin(null, later), 0, "pruned back to a fresh window");
});

test("a successful sign-in clears the floor as well as the client", () => {
  // Reaching this requires the password, so it is not a reset an attacker
  // can trigger — and an operator who just proved they hold it should not
  // stay subject to a shared lockout they have just disproved.
  for (let i = 0; i < MAX_GLOBAL_FAILURES; i++) noteFailedLogin(null, NOW);
  assert.equal(throttleRemainingMs(null, NOW), LOCKOUT_MS);
  clearFailedLogins(null);
  assert.equal(throttleRemainingMs(null, NOW), 0);
});

test("recordFailure takes the limit it should count against", () => {
  // The floor and a client share the folding rules and differ only here.
  let state = FRESH;
  for (let i = 0; i < MAX_FAILURES; i++) state = recordFailure(state, NOW, MAX_GLOBAL_FAILURES);
  assert.equal(lockoutRemainingMs(state, NOW), 0, "MAX_FAILURES is not the floor's limit");
  assert.equal(recordFailure(FRESH, NOW, 1).lockedUntil, NOW + LOCKOUT_MS);
  // Default stays the per-client limit, which is every caller but the floor.
  let perClient = FRESH;
  for (let i = 0; i < MAX_FAILURES; i++) perClient = recordFailure(perClient, NOW);
  assert.equal(lockoutRemainingMs(perClient, NOW), LOCKOUT_MS);
});

test("a flood of fresh clients cannot evict a real operator's lockout", () => {
  for (let i = 0; i < MAX_FAILURES; i++) noteFailedLogin("10.0.0.1", NOW);
  assert.equal(throttleRemainingMs("10.0.0.1", NOW), LOCKOUT_MS);
  // Cycle far more source addresses than the map will hold.
  for (let i = 0; i < MAX_TRACKED_CLIENTS + 100; i++) noteFailedLogin(`192.0.2.${i}`, NOW);
  assert.equal(
    throttleRemainingMs("10.0.0.1", NOW),
    LOCKOUT_MS,
    "the tracked lockout survived the flood",
  );
});

test("a saturated map refuses to track a new client rather than evicting one", () => {
  // The other half of the MAX_TRACKED_CLIENTS guard. The test above pins that
  // a real lockout SURVIVES a flood; this one pins that the guard exists at
  // all, which that test cannot see — a Map never evicts, so deleting the
  // `attempts.size >= MAX_TRACKED_CLIENTS` check leaves it green.
  for (let i = 0; i < MAX_TRACKED_CLIENTS; i++) noteFailedLogin(`10.1.${i >> 8}.${i & 255}`, NOW);
  // A fresh address would normally earn a lockout on its MAX_FAILURES-th
  // failure. Saturated, it is not tracked and so earns nothing: the throttle
  // fails OPEN per-IP here, and the global floor is what still counts.
  let earned = -1;
  for (let i = 0; i < MAX_FAILURES; i++) earned = noteFailedLogin("203.0.113.99", NOW);
  assert.equal(earned, 0, "a new client past the cap is not tracked");
  assert.equal(throttleRemainingMs("203.0.113.99", NOW), 0, "and holds no state of its own");
  assert.equal(
    throttleRemainingMs(null, NOW),
    LOCKOUT_MS,
    "the floor counted the flood, so saturation is not a free oracle",
  );
});

test("lapsed entries are pruned, so the map does not grow without bound", () => {
  for (let i = 0; i < 50; i++) noteFailedLogin(`198.51.100.${i}`, NOW);
  // Well past both the lockout and the window: the next call prunes them.
  const later = NOW + LOCKOUT_MS + FAILURE_WINDOW_MS + 1;
  noteFailedLogin("203.0.113.1", later);
  assert.equal(throttleRemainingMs("198.51.100.0", later), 0);
  // And a brand-new client is accepted rather than refused as "full".
  for (let i = 0; i < MAX_FAILURES; i++) noteFailedLogin("203.0.113.2", later);
  assert.equal(throttleRemainingMs("203.0.113.2", later), LOCKOUT_MS);
});
