// The merge variables a Snail Mail letter can use (SHA-5896, GH #53 § 2).
//
// ONE constant, read by the settings screen (so whoever designs the Stannp
// template knows what to put in it) and by the send action (#54, which puts
// these on the request as `recipient[...]` custom fields). Two lists would
// drift, and the failure mode is silent: a template merge field that the app
// never sends prints empty on a real letter nobody gets to re-read.
//
// STANDALONE, on purpose. GH #48 — the token catalog — is still OPEN, and
// #53 must not wait on it or depend on it. The field NAMES here are sourced
// from the live resolvers that actually produce the values:
//
//   * `client_*` / `signer_name`      src/lib/sends/merge.ts, recipientMergeVars()
//   * `accepted_date`/`effective_date` src/lib/sends/merge.ts, acceptanceMergeVars()
//   * `msp_*` / `document_*`           src/lib/legal/variables.ts, the public resolver
//
// tests/snailmail/pure.test.ts holds every `client_*` and date name here
// against what recipientMergeVars()/acceptanceMergeVars() really emit, so a
// rename in the resolver fails there rather than printing a blank letter.
// When #48 lands it can source FROM this constant rather than the reverse.
//
// (That line used to name a `tests/snailmail/mergeFields.test.ts` which has
// never existed — finding 1 on PR #61's review. Corrected here rather than
// left for a second reviewer to re-report, because these headers are how this
// repo is navigated. The gate is real and bites: SHA-5899 adding client_city /
// client_state / client_zip to the resolver without listing them here reds
// that file, which is how the three below arrived in the same commit.)
//
// PURE: no database, no React, no server-only import, so #54, the screen and
// the test all read the same module.

/** One merge variable, as it reaches Stannp and as the screen explains it. */
export interface SnailMailMergeField {
  /**
   * The Stannp merge field name. For an address field this is Stannp's own
   * `recipient[...]` name; for everything else it is the app's own token name,
   * sent as a custom `recipient[...]` field.
   */
  readonly name: string;
  /** What a template designer should expect to see in it. */
  readonly description: string;
  /**
   * `address` — one of Stannp's structured address fields, which the letter
   * needs to be deliverable at all.
   * `merge` — an app token carrying agreement or party detail.
   */
  readonly kind: "address" | "merge";
  /**
   * False when the value is not known at the moment the letter is created, so
   * a template must read as complete without it. `accepted_date` on a letter
   * sent BEFORE acceptance is the case this exists for.
   */
  readonly alwaysPresent: boolean;
}

/**
 * Stannp's structured address fields.
 *
 * Named exactly as Stannp's `recipient[...]` parameters, because these are the
 * ones Stannp itself consumes for delivery rather than custom merge data.
 *
 * SHA-5899 / GH #54 Part A added the structured columns these are filled
 * from — `Recipient.addressLine1`/`city`/`state`/`postalCode`/`country`,
 * beside the still-untouched free-text `address`. The list here is unchanged
 * by that and stays what a TEMPLATE may reference; which column feeds which
 * parameter is the posting code's business, in Part B.
 */
const ADDRESS_FIELDS: readonly SnailMailMergeField[] = [
  { name: "title", description: "Mr / Ms / Dr, when captured.", kind: "address", alwaysPresent: false },
  { name: "firstname", description: "The signatory's first name.", kind: "address", alwaysPresent: false },
  { name: "lastname", description: "The signatory's last name.", kind: "address", alwaysPresent: false },
  { name: "company", description: "The client company on the agreement.", kind: "address", alwaysPresent: false },
  { name: "address1", description: "Street address, line 1.", kind: "address", alwaysPresent: true },
  { name: "address2", description: "Street address, line 2.", kind: "address", alwaysPresent: false },
  { name: "city", description: "City / town.", kind: "address", alwaysPresent: true },
  { name: "zipcode", description: "ZIP / postal code.", kind: "address", alwaysPresent: true },
  { name: "country", description: "Two-letter country code, e.g. US.", kind: "address", alwaysPresent: true },
];

/**
 * The app's own tokens, sent as custom `recipient[...]` merge data.
 *
 * `alwaysPresent: false` on most of them is not hedging — it is the same
 * contract src/lib/sends/merge.ts already keeps, where an empty value is
 * OMITTED rather than written as "". A letter template that assumes
 * `client_phone` is filled will print a gap on a send that captured an email
 * address alone, which is exactly the install this app supports.
 */
const MERGE_FIELDS: readonly SnailMailMergeField[] = [
  { name: "client_name", description: "Who the agreement is with, as a human would say it.", kind: "merge", alwaysPresent: true },
  { name: "client_legal_name", description: "The client's legal entity name.", kind: "merge", alwaysPresent: false },
  { name: "client_company", description: "The client's company name.", kind: "merge", alwaysPresent: false },
  { name: "client_address", description: "The client's address on one line — the free-text address when the send captured one, else the structured parts composed, which needs at least a street line and a city.", kind: "merge", alwaysPresent: false },
  { name: "client_email", description: "The client's email address.", kind: "merge", alwaysPresent: false },
  { name: "client_phone", description: "The client's phone number.", kind: "merge", alwaysPresent: false },
  // SHA-5899 / GH #54. Filled from the structured address columns, never
  // parsed out of the free-text one — so they are present on a send that
  // captured a structured address and absent on one that did not. A template
  // must read as complete without them (the `alwaysPresent: false` contract).
  { name: "client_city", description: "The city in the client's structured address.", kind: "merge", alwaysPresent: false },
  { name: "client_state", description: "The state or province in the client's structured address.", kind: "merge", alwaysPresent: false },
  { name: "client_zip", description: "The ZIP / postal code in the client's structured address.", kind: "merge", alwaysPresent: false },
  { name: "signer_name", description: "The person signing. A company name is never substituted here.", kind: "merge", alwaysPresent: false },
  { name: "msp_name", description: "Your trading name, from Onboarding.", kind: "merge", alwaysPresent: true },
  { name: "msp_legal_name", description: "Your legal entity name, from Onboarding.", kind: "merge", alwaysPresent: false },
  { name: "msp_legal_url", description: "The public URL where this install publishes its agreements.", kind: "merge", alwaysPresent: false },
  { name: "document_title", description: "The agreement's title, e.g. Master Services Agreement.", kind: "merge", alwaysPresent: true },
  { name: "document_version", description: "The published version number the letter is about.", kind: "merge", alwaysPresent: true },
  { name: "signing_url", description: "The recipient's unique link to read and accept online.", kind: "merge", alwaysPresent: true },
  { name: "effective_date", description: "The date the agreement takes effect. Known only once accepted.", kind: "merge", alwaysPresent: false },
  { name: "accepted_date", description: "The date the recipient accepted. Empty before acceptance.", kind: "merge", alwaysPresent: false },
];

/**
 * Every merge variable a Snail Mail letter can reference, address fields
 * first. The ONE list #54 and the Snail mail screen both read.
 */
export const SNAIL_MAIL_MERGE_FIELDS: readonly SnailMailMergeField[] = [
  ...ADDRESS_FIELDS,
  ...MERGE_FIELDS,
];

/**
 * How one field is written inside a Stannp template.
 *
 * Stannp's own merge syntax, so the screen's copy button yields something a
 * template designer can paste straight in rather than a bare name they then
 * have to guess the wrapping for.
 */
export function stannpMergeToken(field: SnailMailMergeField): string {
  return `{{${field.name}}}`;
}
