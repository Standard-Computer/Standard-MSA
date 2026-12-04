// Shared constants for the send lane (SHA-2959). Dependency-free so the
// recipient page's inline read-timer script and the API route can agree
// without either pulling the database in.

/** EmailOutbound.kind for an MSA send. The projection keys off this. */
export const SEND_EMAIL_KIND = "send";

/** EmailOutbound.kind for an update notice. */
export const NOTICE_EMAIL_KIND = "notice";

/** EmailOutbound.kind for a reminder about a send (SHA-5898 / GH #52). */
export const REMINDER_EMAIL_KIND = "reminder";

/**
 * Every EmailOutbound.kind whose delivery signals belong to a SEND.
 *
 * ONE tuple because src/lib/sends/projection.ts has THREE kind filters — the
 * list-screen pre-check, the per-send projection, and the at-birth scorer
 * that returns 0 for a foreign kind — and a reminder that reached only two of
 * them would produce no `delivered` / `opened` / `clicked` events for part of
 * the channel. That silently breaks "stop reminding once the recipient
 * clicks", which is the exact failure #52 calls out. A fourth kind added here
 * reaches all three sites at once; added to one of them it cannot.
 */
export const PROJECTED_SEND_KINDS = [SEND_EMAIL_KIND, REMINDER_EMAIL_KIND] as const;

export function isProjectedSendKind(kind: string): boolean {
  return (PROJECTED_SEND_KINDS as readonly string[]).includes(kind);
}

/** First-party read-timer beacon for the recipient page. Same-origin. */
export const SEND_VIEW_API_PATH = "/api/sends/view";

/** The read-timer flushes accrued whole seconds this often while visible. */
export const SEND_PING_SECONDS = 15;
