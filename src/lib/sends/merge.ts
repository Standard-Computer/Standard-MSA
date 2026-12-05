// Recipient details -> document merge variables (SHA-2959). PURE.
//
// The vocabulary is the `client_*` / `signer_name` / `*_date` half of the
// token set already understood by src/lib/legal/variables.ts — this lane adds
// no new token names, it supplies VALUES for the ones the public surface
// renders generically.
//
// Empty values are OMITTED rather than written as "". That is what makes the
// progressive form work: a token with no captured value falls through to the
// version default and then to the generic public wording, so an MSA sent on
// an email address alone still reads as a complete agreement about "the
// Client" instead of showing holes where the optional fields were.

import type { RecipientInput } from "./fields";

export type MergeVars = Record<string, string>;

/** First non-empty candidate, or undefined if every candidate is blank. */
function firstFilled(...candidates: string[]): string | undefined {
  for (const candidate of candidates) {
    const trimmed = candidate.trim();
    if (trimmed !== "") return trimmed;
  }
  return undefined;
}

/**
 * The structured address parts written as one line, or `undefined` unless the
 * parts amount to an address (SHA-5899 / GH #54).
 *
 * Only ever a FALLBACK for `client_address` — see the note there, and note
 * what that token renders into: a contract's notices clause. So a STREET LINE
 * AND A CITY are the floor, and anything less composes nothing at all.
 *
 * Composing from whatever single fragment happened to be captured is worse
 * than omitting the token, which is the mistake this guard exists to stop: a
 * lone `country` of "US" froze `client_address: "US"`, and the clause then
 * read "Notices shall be sent to the Client at US." A lone city froze
 * "Lincoln", a lone ZIP "68502", a lone second line "Suite 4" — each one a
 * confident-looking sentence naming a place no notice can be delivered to.
 * Omitted, the same clause renders `client_address`'s generic default, "the
 * Client's address of record": true, complete, and not a wrong address in a
 * signed agreement.
 *
 * Above that floor every remaining part stays optional and the order is how a
 * US envelope reads, so a recipient holding a street and a city composes
 * "100 Main St, Springfield" rather than a line of stray punctuation.
 */
function composedAddress(recipient: RecipientInput): string | undefined {
  const addressLine1 = recipient.addressLine1.trim();
  const city = recipient.city.trim();
  if (addressLine1 === "" || city === "") return undefined;
  const street = [addressLine1, recipient.addressLine2.trim()].filter((part) => part !== "");
  const stateAndZip = [recipient.state.trim(), recipient.postalCode.trim()]
    .filter((part) => part !== "")
    .join(" ");
  const locality = [city, stateAndZip].filter((part) => part !== "").join(", ");
  return [...street, locality, recipient.country.trim()]
    .filter((part) => part !== "")
    .join(", ");
}

/**
 * Recipient-sourced tokens. The fallback chains are what a human would do
 * reading the form back: a send that captured only a company name still
 * names that company as the Client, rather than falling through to "the
 * Client" when we actually know who it is.
 */
export function recipientMergeVars(recipient: RecipientInput): MergeVars {
  const candidates: Record<string, string | undefined> = {
    client_name: firstFilled(recipient.fullName, recipient.companyName, recipient.legalName),
    client_legal_name: firstFilled(recipient.legalName, recipient.companyName, recipient.fullName),
    client_company: firstFilled(recipient.companyName, recipient.legalName),
    // FREE TEXT WINS (SHA-5899 / GH #54). The structured parts only fill this
    // when the free-text column is empty, and the free-text value is never
    // rewritten, reformatted or overwritten from them: it is what an operator
    // typed for the notices clause of a contract, and a composed line that
    // reordered or re-punctuated it would be this app editing an agreement's
    // terms. The composition is the fallback for an install that captured the
    // structured address first — a letter recipient, say — so the notices
    // clause still names a real address instead of generic prose — but only
    // from a street line plus a city upward. Below that floor the token stays
    // omitted and the generic wording is the correct answer; see
    // composedAddress for the clause a lone fragment used to produce.
    client_address: firstFilled(recipient.address) ?? composedAddress(recipient),
    client_email: firstFilled(recipient.email),
    client_phone: firstFilled(recipient.phone),
    // The three tokens GH #48's catalog had to mark "not captured yet",
    // because a one-field free-text address cannot answer them. Filled from
    // the structured parts ONLY — never parsed back out of the free-text
    // column, which is a guess this app does not make on a contract. The
    // split helper in ./address.ts PROPOSES one for an operator to confirm.
    client_city: firstFilled(recipient.city),
    client_state: firstFilled(recipient.state),
    client_zip: firstFilled(recipient.postalCode),
    // The signatory is a PERSON. A company name is not a signatory, so this
    // does not fall back to one — unsigned, it stays generic prose.
    signer_name: firstFilled(recipient.fullName),
  };
  const out: MergeVars = {};
  for (const [key, value] of Object.entries(candidates)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/**
 * Acceptance-sourced tokens. Not known at send time, so these are layered on
 * at render time: before acceptance the date tokens render as generic prose
 * ("the date of acceptance"), and after it they render the real date.
 */
export function acceptanceMergeVars(acceptedAt: Date | null): MergeVars {
  if (!acceptedAt) return {};
  const date = acceptedAt.toISOString().slice(0, 10);
  return { accepted_date: date, effective_date: date };
}

/** mergedVarsJson (frozen at send time) -> a safe record. */
export function parseMergeVars(json: string): MergeVars {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: MergeVars = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") out[key.toLowerCase()] = value;
    }
    return out;
  } catch {
    return {};
  }
}
