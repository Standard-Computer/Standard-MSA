// Trustworthy client IP (SHA-3068). The login throttle is only as good as
// the key it counts on, and the whole point of this module is that the key
// is NOT caller-controlled — so the spoofing attempts are the tests.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import {
  DEFAULT_TRUSTED_PROXY_HOPS,
  MAX_TRUSTED_PROXY_HOPS,
  resolveTrustedProxyHops,
  trustedClientIpFrom,
  trustedProxyHops,
} from "../../src/lib/auth/client-ip";
import { clientIpFrom } from "../../src/lib/visits/visits";

const headersOf =
  (map: Record<string, string>) =>
  (name: string): string | null =>
    map[name] ?? null;

// ── The defect this card exists to close ────────────────────────────────────

test("rotating the leftmost x-forwarded-for hop cannot change the trusted key", () => {
  // SHA-3068: proxies APPEND, so the leftmost element is whatever the caller
  // sent. One trusted proxy in front, and the same attacker sending three
  // different spoofed prefixes must resolve to ONE key every time.
  const spoofs = ["203.0.113.1", "198.51.100.77", "unknown, 10.9.9.9"];
  const keys = spoofs.map((spoof) =>
    trustedClientIpFrom(headersOf({ "x-forwarded-for": `${spoof}, 192.0.2.50` }), 1),
  );
  assert.deepEqual(keys, ["192.0.2.50", "192.0.2.50", "192.0.2.50"]);

  // And the contrast that makes the fix necessary: the visitor-log helper
  // hands back a DIFFERENT value for each of those, which is exactly the
  // fresh-allowance-per-attempt bug when a throttle is keyed on it.
  const attributionKeys = new Set(
    spoofs.map((spoof) =>
      clientIpFrom(headersOf({ "x-forwarded-for": `${spoof}, 192.0.2.50` })),
    ),
  );
  assert.equal(attributionKeys.size, 3, "clientIpFrom is caller-controlled, by design");
});

// ── Hop counting ────────────────────────────────────────────────────────────

test("one trusted proxy: the client is the rightmost hop", () => {
  // Honest request: the proxy appended the client and nothing precedes it.
  assert.equal(trustedClientIpFrom(headersOf({ "x-forwarded-for": "192.0.2.50" }), 1), "192.0.2.50");
  // Spoofed: the proxy still appended the real client, on the right.
  assert.equal(
    trustedClientIpFrom(headersOf({ "x-forwarded-for": "10.0.0.1, 192.0.2.50" }), 1),
    "192.0.2.50",
  );
});

test("two trusted proxies: the client is the second hop from the right", () => {
  // App <- P1 <- P2 <- client. P2 appended the client; P1 appended P2.
  assert.equal(
    trustedClientIpFrom(headersOf({ "x-forwarded-for": "192.0.2.50, 172.16.0.2" }), 2),
    "192.0.2.50",
  );
  // With a spoofed prefix the index still lands on the client.
  assert.equal(
    trustedClientIpFrom(headersOf({ "x-forwarded-for": "10.0.0.1, 192.0.2.50, 172.16.0.2" }), 2),
    "192.0.2.50",
  );
});

test("a header with fewer hops than configured is not trusted at all", () => {
  // Two trusted hops configured but only one recorded, so the index would
  // land on an entry no proxy of ours wrote. Catches a misconfigured hop
  // count and a careless direct caller; the throttle's global floor takes it.
  // It does NOT catch a deliberate bypass — see the test below.
  assert.equal(trustedClientIpFrom(headersOf({ "x-forwarded-for": "192.0.2.50" }), 2), null);
  assert.equal(
    trustedClientIpFrom(headersOf({ "x-forwarded-for": "192.0.2.50, 172.16.0.2" }), 3),
    null,
  );
});

test("a direct caller sending exactly `hops` entries IS believed — the precondition", () => {
  // Pinning the limit of this helper honestly, because three places in
  // SHA-3068 originally claimed the short-header check above covered proxy
  // bypass and it does not: the bypassing caller just sends `hops` entries.
  // Non-zero TRUSTED_PROXY_HOPS is therefore only sound when the app is
  // unreachable except through those proxies (docs/SELF-HOSTING.md).
  //
  // If a future change DOES make bypass distinguishable, this test should
  // fail and the docs should be revisited with it.
  assert.equal(
    trustedClientIpFrom(headersOf({ "x-forwarded-for": "203.0.113.7" }), 1),
    "203.0.113.7",
    "one configured hop, one caller-written entry: indistinguishable from honest",
  );
  // And padding defeats a raised hop count, so the operator has no in-app
  // lever: each setting hands back an entry the attacker chose.
  for (const hops of [2, 3, 4]) {
    const padded = Array.from({ length: hops - 1 }, () => "10.0.0.0").concat("203.0.113.7");
    assert.equal(
      trustedClientIpFrom(headersOf({ "x-forwarded-for": padded.join(", ") }), hops),
      "10.0.0.0",
      `hops=${hops} still returns an attacker-chosen entry under bypass`,
    );
  }
});

test("over-counting hops is a bypass; under-counting only costs attribution", () => {
  // The H > R shape, which the padding case above does not reach: the header
  // is EXACTLY `hops` long and arrives through an honest ONE-proxy chain, so
  // the short-header check passes and the index lands on the entry the CALLER
  // sent rather than the one the proxy appended. No direct access to the app
  // is involved — this is the over-configuration hazard, not the
  // reachability precondition, and the two are independent.
  //
  // "9.9.9.9" is the caller's own prefix; "203.0.113.9" is what the single
  // real proxy appended.
  const throughOneProxy = headersOf({ "x-forwarded-for": "9.9.9.9, 203.0.113.9" });
  assert.equal(
    trustedClientIpFrom(throughOneProxy, 1),
    "203.0.113.9",
    "hops == chain: the entry the proxy wrote",
  );
  assert.equal(
    trustedClientIpFrom(throughOneProxy, 2),
    "9.9.9.9",
    "hops > chain: caller-chosen, so this direction is NOT merely blunt",
  );
  // ...and rotating that prefix earns a fresh key per attempt, which is the
  // defect this card closed for a correctly configured instance.
  const overCounted = new Set(
    Array.from({ length: 25 }, (_, i) =>
      trustedClientIpFrom(headersOf({ "x-forwarded-for": `9.9.${i}.1, 203.0.113.9` }), 2),
    ),
  );
  assert.equal(overCounted.size, 25, "over-counting restores fresh-allowance-per-attempt");

  // Under-counting is the safe direction: against a real TWO-proxy chain a
  // hops=1 reader stays inside the proxy-written suffix, so the same 25
  // rotated spoofs collapse onto one (blunt, but unspoofable) key.
  const underCounted = new Set(
    Array.from({ length: 25 }, (_, i) =>
      trustedClientIpFrom(
        headersOf({ "x-forwarded-for": `9.9.${i}.1, 203.0.113.9, 172.16.0.2` }),
        1,
      ),
    ),
  );
  assert.deepEqual(
    [...underCounted],
    ["172.16.0.2"],
    "under-counting lands on a proxy's own address: attribution lost, not safety",
  );
});

test("with no trusted proxy, no part of x-forwarded-for is believed", () => {
  const h = headersOf({ "x-forwarded-for": "192.0.2.50, 172.16.0.2", "x-real-ip": "198.51.100.7" });
  assert.equal(trustedClientIpFrom(h, 0), null);
  // A negative or non-integer hop count is a caller bug; fail closed.
  assert.equal(trustedClientIpFrom(h, -1), null);
  assert.equal(trustedClientIpFrom(h, 1.5), null);
});

test("missing or empty headers are not trusted", () => {
  assert.equal(trustedClientIpFrom(headersOf({}), 1), null);
  assert.equal(trustedClientIpFrom(headersOf({ "x-forwarded-for": "" }), 1), null);
  assert.equal(trustedClientIpFrom(headersOf({ "x-forwarded-for": "   " }), 1), null);
  // Only separators: nothing survives the filter, so there is no hop to read.
  assert.equal(trustedClientIpFrom(headersOf({ "x-forwarded-for": " , , " }), 1), null);
});

test("x-real-ip stands in for a single trusted hop, and only one", () => {
  const h = headersOf({ "x-real-ip": "198.51.100.7" });
  assert.equal(trustedClientIpFrom(h, 1), "198.51.100.7");
  // At two hops the nearest proxy's peer is the INNER proxy, not the client:
  // keying on it would drop every caller into one bucket.
  assert.equal(trustedClientIpFrom(h, 2), null);
  // x-forwarded-for wins when present, so a stale x-real-ip cannot override
  // the hop arithmetic.
  assert.equal(
    trustedClientIpFrom(
      headersOf({ "x-forwarded-for": "10.0.0.1, 192.0.2.50", "x-real-ip": "198.51.100.7" }),
      1,
    ),
    "192.0.2.50",
  );
});

test("an over-long hop value is clamped, so the key cannot be padded", () => {
  const long = "a".repeat(300);
  const got = trustedClientIpFrom(headersOf({ "x-forwarded-for": `10.0.0.1, ${long}` }), 1);
  assert.equal(got?.length, 64);
});

// ── Configuration ───────────────────────────────────────────────────────────

test("TRUSTED_PROXY_HOPS defaults to trusting nothing", () => {
  assert.deepEqual(resolveTrustedProxyHops({}), {
    hops: DEFAULT_TRUSTED_PROXY_HOPS,
    valid: true,
  });
  assert.equal(DEFAULT_TRUSTED_PROXY_HOPS, 0, "the default must be fail-closed");
  assert.deepEqual(resolveTrustedProxyHops({ TRUSTED_PROXY_HOPS: "  " }), { hops: 0, valid: true });
});

test("a whole-number hop count inside the range is accepted", () => {
  assert.deepEqual(resolveTrustedProxyHops({ TRUSTED_PROXY_HOPS: "1" }), { hops: 1, valid: true });
  assert.deepEqual(resolveTrustedProxyHops({ TRUSTED_PROXY_HOPS: " 2 " }), { hops: 2, valid: true });
  assert.deepEqual(resolveTrustedProxyHops({ TRUSTED_PROXY_HOPS: "0" }), { hops: 0, valid: true });
  assert.deepEqual(resolveTrustedProxyHops({ TRUSTED_PROXY_HOPS: String(MAX_TRUSTED_PROXY_HOPS) }), {
    hops: MAX_TRUSTED_PROXY_HOPS,
    valid: true,
  });
  // Literally, not against itself: the two assertions above derive their
  // input from the constant, so they hold for any ceiling and cannot see it
  // move. The value is worth pinning because raising it only widens the
  // over-counting hazard (see the bypass test above) — it never buys safety.
  assert.equal(MAX_TRUSTED_PROXY_HOPS, 16, "the ceiling bounds a typo's magnitude");
});

test("a malformed hop count falls back to trusting nothing, with a reason", () => {
  // "1abc" is the one that matters: parseInt would read 1 and silently trust
  // a hop, so this resolver uses Number() and rejects the whole value.
  for (const raw of ["1abc", "abc", "1.5", "-1", String(MAX_TRUSTED_PROXY_HOPS + 1), "1e3", "NaN"]) {
    const got = resolveTrustedProxyHops({ TRUSTED_PROXY_HOPS: raw });
    assert.equal(got.hops, DEFAULT_TRUSTED_PROXY_HOPS, `${raw} must not trust a hop`);
    assert.equal(got.valid, false, `${raw} must be reported invalid`);
    assert.ok(
      got.valid === false && got.reason.includes("TRUSTED_PROXY_HOPS"),
      `${raw} must name the variable in its reason`,
    );
  }
});

test("a hop count that is not plain decimal digits is refused, not coerced", () => {
  // Every one of these satisfies Number() AND Number.isInteger(), so an
  // isInteger-only resolver accepts them: "0x10" as 16, "0o7" as 7, "1e1" as
  // 10, "0b1" as 1, "2." as 2, "+1" as 1. The first three resolve above any
  // realistic chain, and over-counting is the bypassing direction (see the
  // hop-counting test above) — so coercing them would turn a typo into a
  // caller-chooses-its-own-key hole rather than a loss of attribution.
  // MAX_TRUSTED_PROXY_HOPS bounds the magnitude and cannot help with this.
  for (const raw of ["0x10", "0o7", "1e1", "0b1", "2.", "+1"]) {
    const got = resolveTrustedProxyHops({ TRUSTED_PROXY_HOPS: raw });
    assert.equal(got.hops, DEFAULT_TRUSTED_PROXY_HOPS, `${raw} must not trust a hop`);
    assert.equal(got.valid, false, `${raw} must be reported invalid`);
  }
});

test("trustedProxyHops reads the env it is handed", () => {
  assert.equal(trustedProxyHops({ TRUSTED_PROXY_HOPS: "2" }), 2);
  assert.equal(trustedProxyHops({}), DEFAULT_TRUSTED_PROXY_HOPS);
});

// ── The enumeration fence (SHA-3068 round 4) ────────────────────────────────
//
// Rounds 2, 3 and 4 of this card were all spent on one defect repeated in a
// different file each time: operator-facing text that called over-counting
// safe, when over-counting is the bypassing direction (see the hop-counting
// test above). The code was never wrong. What was wrong each round was a file
// nobody had on the list — round 2 missed docs/RAILWAY-TEMPLATE.md, round 3
// missed .env.example, and both times the list was written by hand and came
// up short.
//
// So pin the list instead of rewriting it. The walk below is the whole repo,
// not a set of named roots, so a mention in a file or a directory that does
// not exist yet still has to be added here — which makes adding one a
// decision to re-read the asymmetry claim in it, rather than an omission.
const HOPS_MENTION_SITES = [
  // Carries the asymmetry claim; re-read it when editing either direction.
  ".env.example",
  "docker-compose.yml",
  "docs/RAILWAY-TEMPLATE.md",
  "docs/SELF-HOSTING.md",
  // Code and tests: the claim lives in `trustedClientIpFrom`'s preconditions.
  "src/lib/auth/client-ip.ts",
  "src/lib/auth/throttle.ts",
  "src/lib/visits/visits.ts",
  "tests/auth/client-ip.test.ts",
];

const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "coverage"]);
// package-lock.json is machine-written. `.env` and `.env.local` are the
// operator's own untracked copies, where setting this variable is the
// documented thing to do — scanning them would fail the suite on a correctly
// configured box.
const SKIP_FILES = new Set(["package-lock.json", ".env", ".env.local"]);
const TEXT_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".md", ".prisma",
  ".css", ".sql", ".sh", ".yml", ".yaml", ".example", ".txt",
]);

// Every path here is composed from this repo's own tree, never from input —
// the same walk shape as tests/smoke.test.ts and tests/legal/debrand.test.ts.
/* eslint-disable security/detect-non-literal-fs-filename */
function collectTextFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry) || SKIP_FILES.has(entry)) continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) collectTextFiles(full, out);
    // Extensionless files (Dockerfile, Procfile) can hold an ENV line.
    else if (TEXT_EXTENSIONS.has(path.extname(entry)) || path.extname(entry) === "")
      out.push(full);
  }
  return out;
}
const readText = (full: string): string => readFileSync(full, "utf8");
/* eslint-enable security/detect-non-literal-fs-filename */

test("every file naming TRUSTED_PROXY_HOPS is on the enumerated list", () => {
  const repo = process.cwd();
  const files = collectTextFiles(repo);
  // A floor, so a broken walk cannot pass this by scanning nothing.
  assert.ok(files.length > 100, `expected a real file list, walked ${files.length}`);

  const mentions = files
    .filter((file) => readText(file).includes("TRUSTED_PROXY_HOPS"))
    .map((file) => path.relative(repo, file))
    .sort();

  assert.deepEqual(
    mentions,
    [...HOPS_MENTION_SITES].sort(),
    "a file mentions TRUSTED_PROXY_HOPS without being listed in this test (or " +
      "a listed one stopped mentioning it). If you added a site: check what it " +
      "says about a wrong value — too LOW is blunt but safe, too HIGH is a " +
      "bypass — then add it above. Three review rounds of this card went to a " +
      "hand-written list that was short.",
  );
});
