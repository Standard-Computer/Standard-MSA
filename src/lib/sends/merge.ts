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
 * The structured address parts written as one line, or undefined when not one
 * part was captured (SHA-5899 / GH #54).
 *
 * Only ever a FALLBACK for `client_address` — see the note there. The order
 * is how a US envelope reads, and every part is optional, so a recipient
 * holding only a city and a ZIP composes "Lincoln, NE 68502" rather than a
 * line of stray punctuation.
 */
function composedAddress(recipient: RecipientInput): string | undefined {
  const street = [recipient.addressLine1, recipient.addressLine2]
    .map((part) => part.trim())
    .filter((part) => part !== "");
  const locality = [recipient.city.trim(), [recipient.state.trim(), recipient.postalCode.trim()]
    .filter((part) => part !== "")
    .join(" ")]
    .filter((part) => part !== "")
    .join(", ");
  const parts = [...street, locality, recipient.country.trim()].filter((part) => part !== "");
  return parts.length === 0 ? undefined : parts.join(", ");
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
    // clause still names a real address instead of generic prose.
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
