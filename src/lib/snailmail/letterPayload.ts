// One letter's `recipient[...]` payload (SHA-6061 / GH #54 § 2, Part B3). PURE.
//
// This is the ONE place a Stannp request body is assembled, so the three
// rules about that body live here and nowhere else:
//
//   1. Every key is a name from SNAIL_MAIL_MERGE_FIELDS — exactly as
//      mergeFields.ts lists them, because a template merge field the app
//      never sends prints EMPTY on a letter nobody gets to re-read. The
//      output is filtered against that list, so a typo here is a dropped
//      key a test can see, not a silent blank on paper.
//   2. Empty values are OMITTED, never sent as "" — the same contract
//      src/lib/sends/merge.ts keeps, and the reason every merge field is
//      documented `alwaysPresent: false` unless the posting path can really
//      always supply it.
//   3. The US default for a blank country is applied HERE, where a
//      US-region letter is actually being built — and only here. It is
//      never written back to the recipient (Part A's schema note: a country
//      this app invented must not be stored as something the operator said)
//      and never applied by the pre-flight, which VALIDATES rather than
//      builds.
//
// The payload carries personal data by definition — it is a postal
// envelope. It must never be logged, never land in `SendEvent.metaJson`,
// `SnailMailLetter.lastError` or a webhook, and the Stannp client already
// refuses to log request bodies (stannp.ts, header property list).

import { acceptanceMergeVars, type MergeVars } from "@/lib/sends/merge";
import type { RecipientInput } from "@/lib/sends/fields";
import { SNAIL_MAIL_MERGE_FIELDS } from "./mergeFields";

/**
 * The region default for a recipient with no stored country. This install
 * talks to Stannp's US region only (stannp.ts pins the base URL), so the
 * letter being built here is a US-region letter by construction.
 */
export const LETTER_COUNTRY_DEFAULT = "US";

/** The structured parts a letter cannot be delivered without. `country` is
 *  absent because a blank one resolves to LETTER_COUNTRY_DEFAULT at build
 *  time; a NON-blank invalid one is its own pre-flight refusal. */
export const REQUIRED_LETTER_ADDRESS_FIELDS = [
  "addressLine1",
  "city",
  "postalCode",
] as const satisfies readonly (keyof RecipientInput)[];

/** The required parts this recipient has NOT captured, in envelope order. */
export function missingLetterAddressFields(
  recipient: Pick<RecipientInput, (typeof REQUIRED_LETTER_ADDRESS_FIELDS)[number]>,
): (typeof REQUIRED_LETTER_ADDRESS_FIELDS)[number][] {
  return REQUIRED_LETTER_ADDRESS_FIELDS.filter((field) => recipient[field].trim() === "");
}

/**
 * Is this stored country usable on a letter? Blank is — it resolves to the
 * region default at build time. Anything else must be a two-letter code,
 * because the column is documented ISO 3166-1 alpha-2 and fields.ts
 * deliberately does NOT truncate a typed "Canada" into "Ca" — it leaves it
 * whole for THIS check to refuse as a named, fixable skip reason.
 */
export function isValidLetterCountry(country: string): boolean {
  const trimmed = country.trim();
  return trimmed === "" || /^[A-Za-z]{2}$/.test(trimmed);
}

/**
 * A contact name split into Stannp's `firstname` / `lastname`.
 *
 * First word, then everything else — "Mary Jane Watson" is firstname "Mary",
 * lastname "Jane Watson", which errs on the side of the surname keeping its
 * parts. A single-word name is all firstname with no lastname sent at all
 * (rule 2 above), rather than a fabricated surname.
 */
export function splitContactName(fullName: string): { firstname: string; lastname: string } {
  const words = fullName.trim().split(/\s+/).filter((word) => word !== "");
  return { firstname: words[0] ?? "", lastname: words.slice(1).join(" ") };
}

/** Everything one letter's payload is built from. All strings normalized;
 *  "" means not captured and is omitted per rule 2. */
export type LetterRecipientSource = {
  /** The recipient row as stored NOW — the envelope must reach the person
   *  at their current address, not the one frozen at send time. */
  recipient: RecipientInput;
  /**
   * The send's FROZEN merge variables (parseMergeVars of mergedVarsJson).
   * The letter's `client_*` / `signer_name` custom fields come from here,
   * not from a live re-read, because they describe the AGREEMENT — and what
   * the agreement says must be what was frozen when it was created.
   */
  frozenVars: MergeVars;
  /** The recipient's own live link — their clicks and acceptance keep
   *  tracking on the same send. */
  signingUrl: string;
  documentTitle: string;
  documentVersion: number;
  /** "" omits, like every other optional value. */
  mspName: string;
  mspLegalName: string;
  mspLegalUrl: string;
  acceptedAt: Date | null;
};

/** The merge-field names a letter may carry, for the output filter. */
const KNOWN_FIELD_NAMES: ReadonlySet<string> = new Set(
  SNAIL_MAIL_MERGE_FIELDS.map((field) => field.name),
);

/**
 * The full `recipient[...]` map for one letter.
 *
 * Address fields come from the structured columns as they are now; custom
 * merge data comes from the frozen variables plus the agreement facts the
 * caller resolved. Every key is checked against SNAIL_MAIL_MERGE_FIELDS and
 * every empty value is dropped — the two halves of the "exactly as
 * mergeFields.ts lists them" contract.
 */
export function buildLetterRecipient(source: LetterRecipientSource): Record<string, string> {
  const { recipient, frozenVars } = source;
  const name = splitContactName(recipient.fullName);
  const company = recipient.companyName || recipient.legalName;

  const candidates: Record<string, string> = {
    // Stannp's own address fields — what the envelope is printed from.
    firstname: name.firstname,
    lastname: name.lastname,
    company,
    address1: recipient.addressLine1,
    address2: recipient.addressLine2,
    city: recipient.city,
    zipcode: recipient.postalCode,
    country: recipient.country.trim() === "" ? LETTER_COUNTRY_DEFAULT : recipient.country,
  };

  // The frozen agreement variables, filtered to the names a template may
  // reference. `frozenVars` can hold tokens that are not letter merge
  // fields; the KNOWN_FIELD_NAMES filter below drops those rather than
  // posting vocabulary mergeFields.ts never promised.
  for (const [key, value] of Object.entries(frozenVars)) {
    candidates[key] = value;
  }

  // Agreement facts resolved by the caller, which win over a frozen value
  // of the same name: the letter is being posted NOW, about this title,
  // this version, this link.
  candidates.document_title = source.documentTitle;
  candidates.document_version = String(source.documentVersion);
  candidates.signing_url = source.signingUrl;
  candidates.msp_name = source.mspName;
  candidates.msp_legal_name = source.mspLegalName || source.mspName;
  candidates.msp_legal_url = source.mspLegalUrl;
  for (const [key, value] of Object.entries(acceptanceMergeVars(source.acceptedAt))) {
    candidates[key] = value;
  }

  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(candidates)) {
    if (!KNOWN_FIELD_NAMES.has(key)) continue;
    if (value.trim() === "") continue;
    out[key] = value;
  }
  return out;
}

/**
 * The letter's Stannp tags: ours first, then the operator's own from
 * Settings → Snail mail, verbatim (GH #54 § 2: `tags` e.g.
 * `standard-msa,send-{id}`). The send id is the one thing that lets an
 * operator find this letter's send from Stannp's dashboard, which carries
 * no other reference to this app.
 */
export function letterTags(sendId: number, defaultTags: string | null): string {
  const base = `standard-msa,send-${sendId}`;
  return defaultTags === null || defaultTags.trim() === "" ? base : `${base},${defaultTags.trim()}`;
}
