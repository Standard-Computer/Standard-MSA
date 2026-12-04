// Proposing a structured address from a free-text one (SHA-5899 / GH #54). PURE.
//
// Every existing recipient holds its address as ONE free-text column, and the
// structured columns this lane added are NULL for all of them. GH #54 is
// explicit about what may be done with that: a best-effort split is
// "suggested, not silent" — a proposal an operator confirms in the Snail Mail
// pre-flight, which never overwrites the free text and never guesses a
// country.
//
// So this module WRITES NOTHING and DECIDES NOTHING. It reads a string and
// answers "here is how the punctuation reads, and whether I recognised an
// address at all". The caller shows that to a human.
//
// Two rules make it safe to show someone:
//
//   1. A country is NEVER proposed. Not from a code in the text, not from a
//      US-looking ZIP, not as a default. GH #54 defaults `US` only where a
//      US-region letter is actually being built, which is Part B's call on
//      Part B's data — a country invented here would be printed on an
//      envelope and would look like something the operator had told us.
//   2. A segment's words are never split into street and city by guessing
//      where one ends. "100 Main St Springfield IL 62701" has no comma
//      between street and city, and a helper that guessed "Springfield" from
//      a run of words would get "San Francisco" wrong in the same breath —
//      silently, on a proposal somebody is about to accept without reading.
//      City comes from a comma, or it comes from the operator.

import type { RecipientInput } from "./fields";

/** The structured half of a recipient — the six columns a letter needs. */
export type StructuredAddress = Pick<
  RecipientInput,
  "addressLine1" | "addressLine2" | "city" | "state" | "postalCode" | "country"
>;

export type AddressSplitProposal = {
  /** The proposal. Unfilled parts are "", exactly as a form expects them. */
  proposed: StructuredAddress;
  /**
   * Whether a postal code or a state was actually identified.
   *
   * False means "this did not read as a splittable address" — the whole
   * string is proposed as `addressLine1` and the rest is left blank, so a
   * screen can say so rather than present a confident-looking guess.
   */
  recognized: boolean;
};

const EMPTY_ADDRESS: StructuredAddress = {
  addressLine1: "",
  addressLine2: "",
  city: "",
  state: "",
  postalCode: "",
  country: "",
};

// A US ZIP, five digits — and the plus-four form as its OWN pattern rather
// than an optional group. `/^\d{5}(?:-\d{4})?$/` is the natural spelling and
// eslint-plugin-security's safe-regex heuristic rejects it; two literal
// patterns say the same thing with nothing to analyse.
const US_ZIP5 = /^\d{5}$/;
const US_ZIP9 = /^\d{5}-\d{4}$/;

/** A Canadian postal code written as one token, e.g. K1A0B1 or K1A-0B1. */
const CA_POSTAL = /^[A-Za-z]\d[A-Za-z]-?\d[A-Za-z]\d$/;

/** A bare two-letter state/province abbreviation. */
const STATE_ABBREVIATION = /^[A-Za-z]{2}$/;

function isPostalToken(token: string): boolean {
  return US_ZIP5.test(token) || US_ZIP9.test(token) || CA_POSTAL.test(token);
}

/**
 * A free-text address read as a structured one — a SUGGESTION, never a write.
 *
 * `EMPTY_RECIPIENT_INPUT`'s fields are the shape, so the result drops
 * straight into a form's state. An empty or whitespace-only input proposes
 * nothing at all rather than an empty-but-recognised address.
 */
export function proposeAddressSplit(freeText: string): AddressSplitProposal {
  // Commas and newlines are the only delimiters, because they are the only
  // ones a person typing an address means as one (rule 2 above).
  const segments = freeText
    .split(/[\n,]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment !== "");
  if (segments.length === 0) return { proposed: { ...EMPTY_ADDRESS }, recognized: false };

  const rest = [...segments];
  const tokens = (rest.pop() ?? "").split(/\s+/).filter((token) => token !== "");
  const onlySegment = rest.length === 0;
  const tailTokenCount = tokens.length;

  let postalCode = "";
  // The two-token Canadian form ("K1A 0B1") first: joined it matches the
  // one-token pattern, and peeling it as a single token would otherwise take
  // "0B1" as the code and leave "K1A" looking like a city.
  if (tokens.length >= 2 && CA_POSTAL.test(`${tokens[tokens.length - 2]}${tokens[tokens.length - 1]}`)) {
    const low = tokens.pop() ?? "";
    postalCode = `${tokens.pop() ?? ""} ${low}`;
  } else if (tokens.length >= 1 && isPostalToken(tokens[tokens.length - 1])) {
    postalCode = tokens.pop() ?? "";
  }

  // A segment AFTER the one holding the postal code is not part of the
  // address shape — nothing in a postal address follows the ZIP but the
  // country, and we never propose one. So the address is re-read without it.
  //
  // Positional, not a country list, which is why it covers "US", "USA",
  // "United States" and "France" alike. Without it, "…, IL 62701, US" read
  // "US" as the state and "IL 62701" as the city — a proposal with two wrong
  // fields in it, shown to someone about to accept it. Terminates because the
  // recursive call is strictly shorter and its own tail cannot repeat this.
  if (postalCode === "" && rest.length >= 1) {
    const previous = rest[rest.length - 1].split(/\s+/).filter((token) => token !== "");
    if (previous.length >= 1 && isPostalToken(previous[previous.length - 1])) {
      return proposeAddressSplit(rest.join(", "));
    }
  }

  // A two-letter token is a state only where that reading is the likely one,
  // and "likely" is narrow on purpose — plenty of street suffixes are two
  // letters, so a loose rule proposes the state of ST for "100 Main St".
  //
  // With a postal code just recognised, the token before it is a state unless
  // this is a one-segment string whose remainder would still hold words: in
  // "100 Main St 62701" nothing marks where the street ends, so "St" stays
  // part of it. With NO postal code, only a segment that is a lone two-letter
  // token reads as a state — "Springfield, IL" does, "Reyes Dental, Main St"
  // does not.
  let state = "";
  const stateIsPlausible =
    postalCode !== "" ? (onlySegment ? tokens.length === 1 : true) : !onlySegment && tailTokenCount === 1;
  if (stateIsPlausible && tokens.length >= 1 && STATE_ABBREVIATION.test(tokens[tokens.length - 1])) {
    state = (tokens.pop() ?? "").toUpperCase();
  } else if (
    // "Springfield, IL, 62701" — the postal code had its own segment, so the
    // state is the segment before it rather than a token beside it.
    tokens.length === 0 &&
    rest.length >= 1 &&
    STATE_ABBREVIATION.test(rest[rest.length - 1])
  ) {
    state = (rest.pop() ?? "").toUpperCase();
  }

  const leftover = tokens.join(" ");
  let city = "";
  let street: string[] = rest;
  if (leftover !== "") {
    if (onlySegment) {
      // Nothing told us where the street ends, so the whole remainder is the
      // street line and the city stays the operator's to fill.
      street = [leftover];
    } else {
      city = leftover;
    }
  } else if (rest.length >= 1) {
    street = [...rest];
    city = street.pop() ?? "";
  }

  return {
    proposed: {
      ...EMPTY_ADDRESS,
      addressLine1: street[0] ?? "",
      // Any further lines are rejoined rather than dropped: an address with
      // three street lines must not lose one to a proposal that only had two
      // boxes for it.
      addressLine2: street.slice(1).join(", "),
      city,
      state,
      postalCode,
      // Never proposed, in any input. See rule 1 in the header.
      country: "",
    },
    recognized: state !== "" || postalCode !== "",
  };
}
