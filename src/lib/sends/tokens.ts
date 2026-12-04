// Per-send URL tokens (SHA-2959).
//
// The token IS the authorisation to read and accept one agreement: there is
// no recipient login, which is deliberate — asking a prospect to create an
// account before they can read the MSA is how an MSA does not get signed.
// So the token has to be unguessable rather than merely unique: 32 bytes of
// CSPRNG, base64url, 256 bits. A sequential id or a timestamp-derived value
// would let anyone walk other recipients' contracts.

import { randomBytes } from "node:crypto";

export const SEND_TOKEN_BYTES = 32;

export function newSendToken(): string {
  return randomBytes(SEND_TOKEN_BYTES).toString("base64url");
}

/**
 * Shape gate for a token off the wire, so /msa/<garbage> is refused without
 * a database round trip. Never a substitute for the lookup — it proves only
 * that the value could be one of ours.
 */
export function isSendTokenShape(raw: unknown): raw is string {
  return typeof raw === "string" && /^[A-Za-z0-9_-]{22,64}$/.test(raw);
}

/** The recipient-facing URL for one send. */
export function sendUrl(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/msa/${token}`;
}

/** The path segment under a send's URL that turns its reminders off. */
export const STOP_REMINDERS_PATH_SEGMENT = "stop-reminders";

/**
 * "Stop these reminders" — the opt-out link a reminder email carries
 * (SHA-5898 / GH #52, recommended there).
 *
 * NO SECOND SECRET. It is the send's own token under a longer path, because
 * the recipient reading this email already holds that token and can accept
 * the agreement with it: a separate signed opt-out token would add key
 * management, a second revocation story and another value to leak, and would
 * protect nothing that is not already in the same message.
 *
 * Scope is ONE send, never the policy. Nothing a recipient clicks may change
 * an install-wide setting on behalf of every other recipient — the master
 * switch is the operator's.
 *
 * PART B OWNS THE ROUTE, and one thing about it is decided here with the URL
 * because the shape is what makes it possible: the GET must only RENDER a
 * confirmation, with the actual write behind a POST from that page. Mail
 * scanners, link previewers and corporate security gateways fetch every URL
 * in a message, so a GET that writes would silently turn reminders off for
 * recipients who never clicked anything — and the operator would see an
 * opt-out that never happened.
 */
export function stopRemindersUrl(baseUrl: string, token: string): string {
  return `${sendUrl(baseUrl, token)}/${STOP_REMINDERS_PATH_SEGMENT}`;
}
