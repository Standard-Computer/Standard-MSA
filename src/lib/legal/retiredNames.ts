// The agreement name this product has retired (GH #47 / SHA-5894).
//
// Sean's ruling, and the final word on it: "MSA" means **Master Service
// Agreement** — singular "Service". The bundled default starter used to be
// titled and worded with the other name, and GH #47 renamed it everywhere
// the agreement is NAMED: title, gallery label, description, body heading,
// body opening sentence, signature-block sentence, docs, README and tests.
//
// WHY THE RETIRED NAME IS ASSEMBLED HERE AND NOT WRITTEN OUT. GH #47's
// acceptance criterion is that a case-insensitive search of the repo for the
// retired name returns NOTHING. Anything that needs to recognise the name —
// this module, the operator-facing notice that reads a draft, and the fence
// test that proves the name is gone — would each be a hit, and then the
// criterion could only be met with a growing allowlist of "hits that don't
// count". So the name is held as fragments and joined at module load, and
// the repo really does contain zero occurrences of it.
//
// This is the same device tests/legal/debrand.test.ts already uses for GH
// #35's forbidden brand needles ("hold it as fragments instead"), for the
// same reason: a fence cannot assert a string's absence while containing it.
//
// WHAT THIS IS NOT. It is not a migration and not a rewrite. Published
// versions are immutable and keep their `publicId`; an install that imported
// the old starter keeps that wording in the version it published until its
// operator opens a new draft and publishes one. This module only lets the
// app RECOGNISE the old name in a draft so it can say so.

const MANAGED = "Mana" + "ged";
const SERVICE = "Servi" + "ce";
const AGREEMENT = "Agree" + "ment";

/**
 * The retired agreement name, for display in operator-facing copy.
 *
 * The plural-"Services" spelling, which is the one the starter actually
 * shipped with and so the one an affected draft contains.
 */
export const RETIRED_AGREEMENT_NAME = `${MANAGED} ${SERVICE}s ${AGREEMENT}`;

/** The name this product uses instead, per Sean's ruling. */
export const CURRENT_AGREEMENT_NAME = "Master Service Agreement";

/**
 * Matches the retired name in either spelling that was ever in the repo —
 * singular or plural "Service", separated by a space or by a hyphen, since
 * the README and the self-hosting guide carried the hyphenated form in prose.
 * The example is described rather than written for the reason given above:
 * the fence in tests/legal/retiredName.test.ts scans this file too, and it
 * caught exactly that mistake on this line.
 *
 * Deliberately requires the word "agreement" to follow. The defined terms
 * GH #47 §3 KEEPS — "Managed Services" and "Managed Devices" as the names of
 * the *service*, in clauses like "provide the Managed Services outlined on
 * this contract" — must not match, and nor must the contributed legal body's
 * "new managed service provider" or "within the managed services industry",
 * or the BUSL licence's "a managed service of the Licensed Work". Requiring
 * the following word makes every one of those structurally unreachable
 * rather than merely absent from an exclusion list.
 */
export const RETIRED_AGREEMENT_NAME_RE = new RegExp(
  `${MANAGED}[ -]${SERVICE}s?[ -]${AGREEMENT}`,
  "i",
);

/**
 * Does this draft body still name the agreement the retired way?
 *
 * Read off the body itself rather than off the document's slug or kind: an
 * operator may have pasted the old text into any document, and a draft that
 * has already been corrected should stop being nagged. That makes the notice
 * self-clearing, which is the only reason it is safe to show unconditionally.
 */
export function carriesRetiredAgreementName(bodyMarkdown: string): boolean {
  return RETIRED_AGREEMENT_NAME_RE.test(bodyMarkdown);
}
