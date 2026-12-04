// "Stop these reminders" — the recipient's opt-out (SHA-5898 / GH #52 Part B).
//
// The WRITE half of the link `stopRemindersUrl()` already puts in every
// reminder email. Part A ruled the shape of this route with the URL, because
// the URL is the thing that goes into inboxes:
//
//   - **The GET only RENDERS.** This function is reached from a POST, never
//     from the page load. Mail scanners, link previewers and corporate
//     security gateways fetch every URL in a message, so a GET that wrote
//     would turn reminders off for recipients who never clicked anything —
//     and the operator would see an opt-out that never happened. The
//     scanner case is tested.
//   - **Scope is ONE send.** `Send.reminderEnabledAt` for that send and
//     nothing else. No `ReminderPolicy` field is touched, no other send is
//     touched: nothing a recipient clicks may change an install-wide
//     setting on behalf of everybody else, and the master switch is the
//     operator's. Tested in both directions.
//   - **Authentication is the send token they already hold.** No second
//     token scheme — a separate signed opt-out token would add key
//     management, a revocation story and another value to leak, and would
//     protect nothing that is not already in the same email.
//
// Separate from the server action in
// src/app/msa/[token]/stop-reminders/actions.ts so the behaviour is
// reachable from a test without driving a form post, the same split
// `evidence.ts` uses for accept and decline.

import { prisma } from "@/lib/db";
import { appendSendEvent, sendByToken } from "../sends";
import { isSendTokenShape } from "../tokens";

export type StopRemindersResult =
  | { ok: true; alreadyOff: boolean; documentTitle: string }
  | { ok: false; error: "unknown_token" };

/**
 * Turn reminders off for the one send this token addresses.
 *
 * IDEMPOTENT, and it records nothing on a repeat: a recipient who clicks the
 * link in two different reminder emails, or whose browser re-posts, has said
 * one thing once. A second `reminder_stopped` event on the trail would read
 * as a second decision in the table that is evidence.
 *
 * An unknown token is a RESULT, not a throw (architecture principle 5), and
 * it is deliberately the same answer for "never existed" and "no longer
 * exists": the caller renders a 404, and confirming that a token is real but
 * somebody else's would be worse than useless.
 */
export async function stopRemindersForSend(
  token: string,
  identity: { ip?: string | null; userAgent?: string | null } = {},
): Promise<StopRemindersResult> {
  if (!isSendTokenShape(token)) return { ok: false, error: "unknown_token" };

  const send = await sendByToken(token);
  if (!send) return { ok: false, error: "unknown_token" };

  const documentTitle = send.documentVersion.document.title;
  if (send.reminderEnabledAt === null) {
    return { ok: true, alreadyOff: true, documentTitle };
  }

  await prisma.$transaction(async (tx) => {
    await tx.send.update({ where: { id: send.id }, data: { reminderEnabledAt: null } });
    // `reminder_stopped` has NO status effect (EVENT_STATUS in
    // lifecycle.ts). It is emphatically not a `declined`: they asked for
    // fewer emails, not to refuse the agreement, and their link still works.
    await appendSendEvent(
      send.id,
      {
        type: "reminder_stopped",
        ip: identity.ip ?? null,
        userAgent: identity.userAgent ?? null,
        meta: { source: "recipient" },
      },
      tx,
    );
  });

  return { ok: true, alreadyOff: false, documentTitle };
}
