// "Show me the reminder, and mail me one" (SHA-5999 / GH #52 § 4).
//
// #52 §4: "Use #51's shared preview/test piece so the operator can preview a
// reminder and send a test reminder to their own address." This file is the
// whole of that, and it is deliberately thin: #51 built `composeTestSend` and
// `mailTestSend` to take "what would be sent" precisely so this issue could
// pass its own body and its own links, and Part A built `composeReminderEmail`
// to produce that body. There is NO second preview path and no second set of
// gates here.
//
// ── Two links to neutralise, not one, and the order matters ────────────────
//
// A reminder carries the recipient's signing URL AND the "Stop these
// reminders" URL, and `stopRemindersUrl` is deliberately the send's own token
// under a LONGER PATH WITH THE SIGNING URL AS ITS PREFIX (../tokens.ts
// explains why it is not a second secret). That prefix relationship is what
// makes the two rewrites fail in two different ways — measured in
// tests/sends/reminder-test-send.test.ts, not reasoned about here:
//
//   - Omit the SIGNING rewrite and the token survives verbatim.
//     `composeTestSend`'s `forbid` backstop catches that and refuses to mail
//     anything, which is the backstop doing its job.
//   - Omit the STOP rewrite, or run it SECOND, and the token does not
//     survive — the signing rewrite strips it out of the stop URL too — so
//     the backstop stays silent and the message composes with a dead
//     `…/sends/7/preview/stop-reminders` link in it.
//
// So the backstop covers one of the two and nothing covers the other. The
// STOP url is therefore rewritten FIRST, and the order below IS the
// behaviour: `rewritten()` applies the array in order, and that test is the
// only guard on it.
//
// Neutralising the stop link is not only about the token. It is a real action
// URL — it turns reminders off for that send — and a test email goes to
// whatever address the operator typed. Mailing a working opt-out for a
// customer's send to a third party would let them silence a nag the operator
// set up.

import { prisma } from "@/lib/db";
import { supersededLinkRefusal } from "../evidence";
import { composeReminderEmail } from "../reminderEmail";
import type { SendWithTrail } from "../sends";
import { isVoidedLink } from "../superseded";
import {
  composeTestSend,
  mailTestSend,
  sendPreviewUrl,
  type ComposedTestSend,
  type TestSendResult,
} from "../testSend";
import { sendUrl, stopRemindersUrl } from "../tokens";

/**
 * Build the test reminder for one send, with no database write and no mail —
 * so the preview screen can SHOW the operator the message it would mail, from
 * the real composer rather than from a mock of it.
 *
 * `draftMsaTestSend`'s twin, and shaped identically on purpose: the two
 * screens render the same object type and the same refusal, so anyone
 * comparing them is comparing the message choice and nothing else.
 */
export async function draftReminderTestSend(input: {
  send: SendWithTrail;
  mspName: string | null;
  baseUrl: string;
}): Promise<ComposedTestSend> {
  const { send } = input;
  const liveUrl = sendUrl(input.baseUrl, send.token);
  const stopUrl = stopRemindersUrl(input.baseUrl, send.token);
  const previewUrl = sendPreviewUrl(input.baseUrl, send.id);

  const message = composeReminderEmail({
    documentTitle: send.documentVersion.document.title,
    mspName: input.mspName,
    recipientName: send.recipient.fullName,
    url: liveUrl,
    // Composed WITH the stop link, not without it. Passing `null` would have
    // been the easy way past the token backstop and would show the operator a
    // message the recipient never gets — the opt-out line is part of what
    // they are checking.
    stopUrl,
  });

  // The recipient's own notice, in the existing wording. `isVoidedLink` and
  // not `isSupersededSend`, matching the preview screen and `draftMsaTestSend`:
  // a recipient who signed before the supersede still has a working link to
  // their own copy and must not be shown "this link is no longer valid".
  const notices = isVoidedLink(send) ? [await supersededLinkRefusal(send)] : [];

  return composeTestSend({
    message,
    recipientLabel: send.recipient.email,
    // STOP URL FIRST — see the header.
    rewrite: [
      { from: stopUrl, to: previewUrl },
      { from: liveUrl, to: previewUrl },
    ],
    // THE token, which is the whole authorisation to read this agreement, to
    // accept it, and to turn its reminders off. Nothing else on a send is a
    // credential.
    forbid: [send.token],
    notices,
  });
}

/**
 * Mail the operator a test reminder for one send. #52 §4.
 *
 * Every gate is `mailTestSend`'s — including the hourly limit, which is ONE
 * allowance shared with #51's MSA test send, because the limit protects the
 * outbound path rather than a feature. Writes nothing to the send, and in
 * particular writes NO `SendReminder` ledger row: a test is not a reminder, it
 * must not spend a step, and the step it looks like still has to fire for the
 * real recipient on its real day.
 */
export async function sendReminderTestEmail(input: {
  send: SendWithTrail;
  to: string;
  mspName: string | null;
  now?: Date;
}): Promise<TestSendResult> {
  return mailTestSend({
    to: input.to,
    now: input.now,
    compose: (baseUrl) =>
      draftReminderTestSend({ send: input.send, mspName: input.mspName, baseUrl }),
  });
}

/**
 * The MSP's trading name, as every other caller in this lane reads it.
 *
 * Here so the preview screen and the action cannot disagree: `senderName()`
 * turns this into the "from" a reminder prints, and a test signed with the
 * legal entity name while the real reminder is signed with the trading name
 * would be testing the wrong message. The sweep reads it the same way
 * (`identity?.name ?? null` in ./sweep.ts).
 */
export async function reminderMspName(): Promise<string | null> {
  const identity = await prisma.mspIdentity.findFirst({ orderBy: { id: "asc" } });
  return identity?.name ?? null;
}
