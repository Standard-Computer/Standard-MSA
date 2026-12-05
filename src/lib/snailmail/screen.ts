// The Snail Mail confirm screen's wire contract and pure rules (SHA-6073 /
// GH #54 Part C). PURE: no database, no React, no server-only import.
//
// Same split as src/lib/sends/selectionForm.ts and ./copy.ts, for the same
// two reasons: the /sends/snail-mail screen, its server actions and the
// /sends Actions menu all read these names, and the sentences below are
// acceptance lines — asserted as constants, then asserted CONTAINED in the
// rendered tree, so neither half can drift.

import { SNAIL_MAIL_UNCONFIGURED } from "./copy";

/** The Agreement dropdown's parameter: the chosen document's id. Its own
 *  name because the selection the form also carries already uses `document`
 *  for the list filter's SLUG, and one name meaning two things is how a
 *  filter change would silently re-choose the agreement. */
export const AGREEMENT_PARAM = "agreement";

/** The live form's batch-cap override (GH #54 § 2: "default 50 per action,
 *  configurable"). Blank or malformed falls back to the default. */
export const CAP_FIELD = "cap";

/** Which send "Preview letter" runs: one send id from the planned rows. */
export const PREVIEW_SEND_FIELD = "previewSend";

/** The inline address editor's subject. */
export const RECIPIENT_ID_FIELD = "recipientId";

/** Why the Actions menu offers Snail Mail disabled (never hidden). */
export type SnailMailActionState =
  | { offered: true }
  | { offered: false; reason: string };

/** Shown when the key is fine but "Offer Snail Mail on MSA sends" is off. */
export const SNAIL_MAIL_NOT_OFFERED =
  "Snail Mail is turned off for MSA sends. Turn on “Offer Snail Mail on MSA sends” " +
  "in Settings → Snail mail.";

/**
 * Is the Snail Mail action available, and if not, why — in ONE place, so the
 * /sends menu and the confirm screen cannot disagree about it.
 *
 * The key check wins over the offer switch: GH #54's acceptance names the
 * unconfigured state ("visible, disabled, and says why"), and an operator
 * with no key has nothing to gain from being sent to a checkbox first.
 */
export function snailMailActionState(facts: {
  configured: boolean;
  enabled: boolean;
}): SnailMailActionState {
  if (!facts.configured) return { offered: false, reason: SNAIL_MAIL_UNCONFIGURED };
  if (!facts.enabled) return { offered: false, reason: SNAIL_MAIL_NOT_OFFERED };
  return { offered: true };
}

/**
 * The stale-template warning (GH #54 § 2): the letter text lives in Stannp
 * and this app cannot read it, so the mapping carries the operator's own
 * attestation of which published version the letter contains. Null when the
 * attestation is current; a sentence when it is older than what is published,
 * or was never made at all.
 */
export function attestationWarning(
  confirmedVersion: number | null,
  currentVersion: number,
): string | null {
  if (confirmedVersion === null) {
    return (
      `No version is attested for this letter, and version ${currentVersion} is published. ` +
      "Check the Stannp template contains it, then attest the version in Settings → Snail mail."
    );
  }
  if (confirmedVersion < currentVersion) {
    return (
      `The letter is attested as version ${confirmedVersion}, but version ${currentVersion} ` +
      "is now published — the printed agreement may be stale. Update the Stannp template, " +
      "then re-attest it in Settings → Snail mail."
    );
  }
  return null;
}

/**
 * Hostnames that can never be a RECIPIENT'S route to this install. The list
 * is loopback shapes only — a private LAN address is the operator's own call,
 * but a loopback printed on paper is reachable by nobody.
 *
 * `"[::1]"` is the entry that does the IPv6 work: on this repo's Node (v24),
 * `new URL("http://[::1]/").hostname` is `"[::1]"` WITH the brackets —
 * measured, and re-measured by the SHA-6075 review. `"::1"` is kept as the
 * belt-and-braces spelling (WHATWG once answered without brackets, and some
 * runtimes still do); do not "clean up" either one as dead.
 */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "::1", "[::1]"]);

/**
 * May a LIVE letter print links under this base URL? (Reviewer finding #2 on
 * Part B: `signing_url` keeps the repo-wide `localhost:3000` fallback, so
 * APP_BASE_URL unset + live mode would post, charge and print an unreachable
 * link on every letter. The fallback stays as it is for every other reader;
 * the live confirm just refuses to spend money behind it.)
 *
 * False for: unset/blank, anything that does not parse as an http(s) URL,
 * and any loopback host (localhost, *.localhost, 127.*, ::1, 0.0.0.0).
 */
export function isPublicBaseUrl(raw: string | null | undefined): boolean {
  const trimmed = raw?.trim() ?? "";
  if (trimmed === "") return false;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  if (LOOPBACK_HOSTS.has(host)) return false;
  if (host.endsWith(".localhost")) return false;
  if (host.startsWith("127.")) return false;
  return true;
}

/** The live confirm's refusal when `isPublicBaseUrl` says no. Rendered on the
 *  screen in place of the submit button AND returned by the action, because a
 *  server action is a POST endpoint and a missing button is not a gate. */
export const SNAIL_MAIL_BASE_URL_REFUSAL =
  "Live letters are refused: APP_BASE_URL is not a public URL, so every letter would " +
  "print a signing link the recipient cannot reach. Set APP_BASE_URL to this install's " +
  "public address first.";

/** The live action's refusal while test mode is on (GH #54 § 2: the send
 *  step is "only enabled when the settings are in live mode"). */
export const SNAIL_MAIL_TEST_MODE_REFUSAL =
  "Nothing was posted: test mode is on. Turn test mode off in Settings → Snail mail " +
  "to post real letters.";

/** What the batch cap bounds, said next to the field that sets it (Reviewer
 *  finding #3 on Part B): letters that MAY HAVE COST MONEY — confirmed posts
 *  and unknown outcomes alike — not merely confirmed posts. */
export const SNAIL_MAIL_CAP_NOTE =
  "Counts every letter that may have been charged: posted letters, and letters whose " +
  "outcome is unknown (the request went out and no answer came back).";
