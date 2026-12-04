// The Snail mail screen's operator-facing copy and its one pure rule
// (SHA-5896, GH #53 § 2).
//
// The strings live here rather than inline in the page for one reason: GH #53
// quotes some of them VERBATIM, and a quoted sentence that only exists inside
// JSX can only be tested by matching the page's source — which is the kind of
// guardrail this repo has already watched fail (see the note at the top of
// tests/auth/setup-screen-db.test.ts). As constants they are asserted
// directly, and the screen test asserts the rendered tree CONTAINS them, so
// both halves are held.
//
// PURE: no database, no React, no server-only import.

/**
 * What the screen says when no key is set. QUOTED VERBATIM from GH #53 § 2 —
 * "honest when nothing is configured" — so do not reword it without the card.
 */
export const SNAIL_MAIL_UNCONFIGURED =
  "Not configured. Snail Mail actions on MSA sends stay disabled until a key is set.";

/** What test mode does, in the plain words GH #53 § 2 asked for. */
export const TEST_MODE_EXPLANATION =
  "In test mode Stannp generates a sample PDF and sends nothing; no charge.";

/**
 * The confirmation an operator must tick to leave test mode.
 *
 * It names the COST, because that is the consequence that cannot be undone:
 * a posted letter is printed, franked and in the mail.
 */
export const LIVE_MODE_CONFIRMATION =
  "I understand that live mode posts real letters and that real letters cost money.";

/** The form field the confirmation above is submitted as. */
export const LIVE_MODE_CONFIRM_FIELD = "liveModeConfirmed";

/** Refusal when live mode was requested without the confirmation. */
export const LIVE_MODE_NOT_CONFIRMED =
  "Test mode stays on: live mode was not confirmed. Tick the confirmation to post real letters.";

/** The badge that stays on screen for as long as the instance is live. */
export const LIVE_MODE_BADGE = "Live mode";

/** What the badge means, beside it, so the badge is not just a colour. */
export const LIVE_MODE_BADGE_NOTE =
  "Snail Mail is live: letters created from MSA sends are printed and posted, and charged.";

/** Shown instead of the badge while test mode is on. */
export const TEST_MODE_BADGE = "Test mode";

/** The note under the write-only key field, matching the Email screen's. */
export const KEY_KEEP_NOTE = "Leave blank to keep the stored key.";

/** Why Test connection is unavailable with no key. */
export const TEST_CONNECTION_DISABLED_NOTE =
  "Set an API key first — the connection test is the key check.";

/** The heading over the merge-variable reference. */
export const MERGE_FIELDS_INTRO =
  "These are the exact fields this app sends with every letter. Whoever designs the " +
  "Stannp template should use these names; a field the template does not reference is " +
  "simply unused, and a name the template invents will always print empty.";

/**
 * What a successful connection test says.
 *
 * Takes the count rather than a template list: the message reaches a redirect
 * query string (see the actions file), and a template NAME is operator data
 * that has no business in a URL.
 */
export function templateCountMessage(count: number): string {
  return count === 1
    ? "Stannp accepted the key. 1 letter template found."
    : `Stannp accepted the key. ${count} letter templates found.`;
}

/**
 * Should test mode be turned off, given what the form submitted?
 *
 * Pure, and its own function, because this is the rule GH #53 § 2 states as
 * an acceptance criterion ("turning it off requires a confirm") and because
 * the safe direction is asymmetric: a request to go LIVE needs the
 * confirmation, while a request to go back to test mode never does. Expressed
 * as "live is the thing that must be proved" rather than "test is the thing
 * that must be requested", so a missing or malformed field leaves the
 * instance in test mode instead of posting letters.
 */
export function resolveTestMode(submitted: {
  /** The test-mode checkbox: present and "on" means test mode stays ON. */
  readonly testMode: boolean;
  /** The live-mode confirmation checkbox. */
  readonly liveModeConfirmed: boolean;
}): { readonly testMode: true; readonly refusal?: string } | { readonly testMode: false } {
  if (submitted.testMode) return { testMode: true };
  if (!submitted.liveModeConfirmed) return { testMode: true, refusal: LIVE_MODE_NOT_CONFIRMED };
  return { testMode: false };
}
