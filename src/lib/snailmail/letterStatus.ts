// Which Stannp letter statuses the sweep treats as FINAL (SHA-6061 /
// GH #54 § 3). PURE.
//
// The status vocabulary is STANNP'S, not ours: `SnailMailLetter.status`
// stores whatever string `letters/get/{id}` reported, verbatim, and this
// module never renames or normalises what an operator will reconcile against
// Stannp's own dashboard. What it decides is one thing only — whether the
// sweep should keep polling a letter — and it decides it conservatively:
//
//   - A status in the list below means the letter's journey is OVER
//     (delivered, or never going to be): polling it again can learn nothing.
//   - An UNRECOGNISED status means KEEP POLLING. Stannp can add vocabulary
//     without telling us, and a new in-flight status mistaken for a final
//     one would freeze the row there forever — the operator would read
//     "printing" for a letter that was delivered weeks ago. The sweep's
//     per-tick cap is what bounds the cost of this choice, not a guess
//     about strings we have never seen.
//
// Compared case-insensitively, because the stored value is verbatim and
// Stannp's own casing is not a contract this app should break on.

/**
 * Statuses after which a letter cannot change again. Lower-case; compare
 * through `isFinalLetterStatus`, never against this array directly.
 */
export const FINAL_LETTER_STATUSES = [
  "delivered",
  "cancelled",
  "returned",
  "rejected",
  "failed",
  "expired",
] as const;

/**
 * Our own sentinel for a create whose outcome Stannp never confirmed
 * (GH #54 § 5: never auto-retried; operator action required). Not Stannp
 * vocabulary — such a row has no `stannpLetterId`, so the sweep cannot poll
 * it and skips it structurally rather than by this string.
 */
export const LETTER_UNKNOWN_STATUS = "unknown";

/** Should the sweep stop polling a letter in this status? */
export function isFinalLetterStatus(raw: string): boolean {
  return (FINAL_LETTER_STATUSES as readonly string[]).includes(raw.trim().toLowerCase());
}
