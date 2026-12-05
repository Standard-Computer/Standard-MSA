// Letter cost summation (SHA-6061 / GH #54 § B6). PURE — no database.
//
// Money as STRINGS end to end. The two properties that matter:
//   1. The arithmetic is exact — including the 0.1 + 0.2 case where the
//      float answer is 0.30000000000000004 and the exact answer is 0.3.
//   2. A missing cost is NEVER rendered as 0 — the answer is "per Stannp
//      pricing", because an unquoted letter is not a free letter.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  PER_STANNP_PRICING,
  addDecimalStrings,
  describeLetterCostEstimate,
  isDecimalString,
  sumLetterCosts,
} from "../../src/lib/snailmail/cost";

// ── Exact addition ──────────────────────────────────────────────────────────

test("adds decimal strings exactly, with no float anywhere in the path", () => {
  // THE float trap: parseFloat would answer 0.30000000000000004 here.
  assert.equal(addDecimalStrings("0.1", "0.2"), "0.3");
  // Mixed scales widen to the wider scale.
  assert.equal(addDecimalStrings("1.15", "1.1"), "2.25");
  assert.equal(addDecimalStrings("1", "0.05"), "1.05");
  // Carries across the decimal point.
  assert.equal(addDecimalStrings("0.95", "0.05"), "1.00");
  // Zero and credits (a negative adjustment) are ordinary values.
  assert.equal(addDecimalStrings("0", "0"), "0");
  assert.equal(addDecimalStrings("5.00", "-1.25"), "3.75");
  assert.equal(addDecimalStrings("-2.50", "-2.50"), "-5.00");
  // Very large amounts: far beyond Number's 2^53 integer safety.
  assert.equal(
    addDecimalStrings("90071992547409920.10", "90071992547409920.10"),
    "180143985094819840.20",
  );
});

test("a long batch sums to the exact cent (where floats would drift)", () => {
  // 300 letters at $1.15: floats accumulate error over repeated addition;
  // the exact answer is 345.00 and nothing else is acceptable on a charge.
  let total = "0";
  for (let i = 0; i < 300; i += 1) total = addDecimalStrings(total, "1.15");
  assert.equal(total, "345.00");
});

// ── What counts as a cost at all ───────────────────────────────────────────

test("only plain decimal strings are summable", () => {
  assert.equal(isDecimalString("1.15"), true);
  assert.equal(isDecimalString(" 1.15 "), true, "whitespace is trimmed, not rejected");
  assert.equal(isDecimalString("-0.49"), true);
  assert.equal(isDecimalString("7"), true);
  assert.equal(isDecimalString(""), false);
  assert.equal(isDecimalString("$1.15"), false, "currency symbols are not parsed, not guessed");
  assert.equal(isDecimalString("1,15"), false);
  assert.equal(isDecimalString("1.15.0"), false);
  assert.equal(isDecimalString("free"), false);
});

// ── Summation and the missing-cost rule ────────────────────────────────────

test("sums what is quoted and counts what is not — a missing cost is never 0", () => {
  const summary = sumLetterCosts(["1.15", null, "0.85", undefined, "not-a-cost"]);
  assert.equal(summary.total, "2.00");
  assert.equal(summary.counted, 2);
  assert.equal(summary.missing, 3, "null, undefined and malformed all count as missing");
});

test("a batch with nothing quoted has a NULL total, not a zero one", () => {
  const summary = sumLetterCosts([null, undefined]);
  assert.equal(summary.total, null, "null is 'unquoted'; 0 would be 'free', which is a lie");
  assert.equal(summary.counted, 0);
  assert.equal(summary.missing, 2);
});

test("an empty batch sums to null as well", () => {
  assert.deepEqual(sumLetterCosts([]), { total: null, counted: 0, missing: 0 });
});

// ── The confirm step's sentence ────────────────────────────────────────────

test("the estimate line renders every polarity honestly", () => {
  // Fully quoted: the exact dollar sum.
  assert.equal(describeLetterCostEstimate(sumLetterCosts(["1.15", "1.15"])), "$2.30");
  // Nothing quoted: Sean's wording, and NEVER "$0".
  const unquoted = describeLetterCostEstimate(sumLetterCosts([null, null]));
  assert.equal(unquoted, PER_STANNP_PRICING);
  assert.ok(!unquoted.includes("0"), "an unquoted batch must not read as free");
  // Mixed: the quoted sum, with the unquoted letters VISIBLE.
  assert.equal(
    describeLetterCostEstimate(sumLetterCosts(["1.15", null])),
    `$1.15 plus 1 letter at ${PER_STANNP_PRICING}`,
  );
  assert.equal(
    describeLetterCostEstimate(sumLetterCosts(["1.15", null, undefined])),
    `$1.15 plus 2 letters at ${PER_STANNP_PRICING}`,
  );
});
