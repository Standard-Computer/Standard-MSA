// Letter cost summation (SHA-6061 / GH #54 § B6). PURE.
//
// A Stannp cost is a decimal STRING end to end — `SnailMailLetter.cost` is a
// String column (SQLite has no decimal type, and binary floating point is not
// a thing to store a charge in), and `StannpLetter.cost` arrives as one. So
// the sum is string arithmetic over scaled integers (BigInt), and there is NO
// FLOAT ANYWHERE IN THIS FILE, including intermediates: `parseFloat` on
// "1.15" three hundred times is exactly the drift an operator reconciling
// against Stannp's invoice would eventually catch, and we would not.
//
// The other rule here is about ABSENCE. Stannp does not always quote a cost,
// and a letter whose cost is unknown is not a free letter. The answer for a
// missing cost is "per Stannp pricing" — GH #54's own words for the confirm
// step — never 0, which would render a batch of unquoted letters as costing
// nothing on the screen where an operator decides to spend money.

/** GH #54 § 2's wording for a cost Stannp did not quote. */
export const PER_STANNP_PRICING = "per Stannp pricing";

// A plain decimal string: optional minus, digits, optional fraction. Two
// literal patterns rather than `/^-?\d+(\.\d+)?$/` — the natural spelling —
// because eslint-plugin-security's safe-regex heuristic rejects the optional
// group; the same trade src/lib/sends/address.ts documents on its ZIP
// patterns. Two literals say the same thing with nothing to analyse.
const DECIMAL_WHOLE = /^-?\d+$/;
const DECIMAL_FRACTION = /^-?\d+\.\d+$/;

/** Is this string a cost this module can add? Exported for the tests. */
export function isDecimalString(raw: string): boolean {
  const trimmed = raw.trim();
  return DECIMAL_WHOLE.test(trimmed) || DECIMAL_FRACTION.test(trimmed);
}

/** A decimal string as a scaled BigInt: "1.15" -> { units: 115n, scale: 2 }. */
function scaled(raw: string): { units: bigint; scale: number } {
  const trimmed = raw.trim();
  const negative = trimmed.startsWith("-");
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [whole, fraction = ""] = unsigned.split(".");
  const units = BigInt(whole + fraction);
  return { units: negative ? -units : units, scale: fraction.length };
}

/** A scaled BigInt back to a decimal string, at exactly `scale` places. */
function unscaled(units: bigint, scale: number): string {
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(scale + 1, "0");
  const whole = digits.slice(0, digits.length - scale);
  const fraction = digits.slice(digits.length - scale);
  return `${negative ? "-" : ""}${whole}${scale === 0 ? "" : `.${fraction}`}`;
}

/**
 * Two decimal strings added exactly, at the wider of the two scales.
 *
 * "1.15" + "1.1" is "2.25", and "0.1" + "0.2" is "0.3" — the case that IS
 * this function's reason to exist, because the float answer is
 * 0.30000000000000004 and this is money.
 */
export function addDecimalStrings(a: string, b: string): string {
  const left = scaled(a);
  const right = scaled(b);
  const scale = Math.max(left.scale, right.scale);
  const leftUnits = left.units * 10n ** BigInt(scale - left.scale);
  const rightUnits = right.units * 10n ** BigInt(scale - right.scale);
  return unscaled(leftUnits + rightUnits, scale);
}

export type LetterCostSummary = {
  /**
   * The exact sum of every parseable cost, or null when none was. Null is
   * NOT "0": it means nothing here was quoted, and the only honest render
   * is PER_STANNP_PRICING.
   */
  total: string | null;
  /** Costs that were present and parseable, and are inside `total`. */
  counted: number;
  /** Letters with no usable cost — absent, blank, or not a decimal string. */
  missing: number;
};

/**
 * Sum a batch's costs, counting what could not be summed instead of hiding
 * it. A malformed stored value is counted as MISSING rather than guessed at:
 * this feeds the "estimated cost" line on the step where an operator commits
 * to spending money, and a wrong number there is worse than an honest "per
 * Stannp pricing".
 */
export function sumLetterCosts(
  costs: readonly (string | null | undefined)[],
): LetterCostSummary {
  let total: string | null = null;
  let counted = 0;
  let missing = 0;
  for (const cost of costs) {
    if (typeof cost === "string" && isDecimalString(cost)) {
      total = total === null ? cost.trim() : addDecimalStrings(total, cost.trim());
      counted += 1;
    } else {
      missing += 1;
    }
  }
  return { total, counted, missing };
}

/**
 * The estimate as the confirm step's sentence fragment (GH #54 § 2:
 * "estimated cost $Y (sum of the test responses' cost where available,
 * otherwise 'per Stannp pricing')").
 *
 * Every branch keeps the missing letters VISIBLE: a batch of ten where two
 * were quoted says so, rather than printing the two letters' total as if it
 * covered ten. And a batch where nothing was quoted says PER_STANNP_PRICING,
 * never "$0".
 */
export function describeLetterCostEstimate(summary: LetterCostSummary): string {
  if (summary.counted === 0) return PER_STANNP_PRICING;
  const dollars = `$${summary.total}`;
  if (summary.missing === 0) return dollars;
  return `${dollars} plus ${summary.missing} letter${summary.missing === 1 ? "" : "s"} at ${PER_STANNP_PRICING}`;
}
