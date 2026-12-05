"use server";

// Send server actions (SHA-2959). Feedback travels as an ?ok=/&msg= redirect
// so every screen in this lane stays a plain server component, matching
// Settings → Email (SHA-2958).

import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { getEmailConfig } from "@/lib/email/config";
import { supersededLinkRefusal } from "@/lib/sends/evidence";
import {
  EMPTY_RECIPIENT_INPUT,
  validateRecipientInput,
  type RecipientInput,
} from "@/lib/sends/fields";
import { dispatchSend } from "@/lib/sends/msaEmail";
import {
  applyReminderToggle,
  isReminderToggleMode,
  planReminderToggle,
  reminderToggleSummary,
} from "@/lib/sends/reminders/enableFor";
import {
  reminderMspName,
  sendReminderTestEmail,
} from "@/lib/sends/reminders/testReminder";
import { planSendNow, runSendNow, sendNowSummary } from "@/lib/sends/sendNow";
import { parseSendSelection, resolveSendSelection } from "@/lib/sends/selection";
import {
  REMINDER_ENABLE_LIMIT,
  REMINDER_MODE_PARAM,
  SEND_NOW_LIMIT,
} from "@/lib/sends/selectionForm";
import { createSend, sendById } from "@/lib/sends/sends";
import { isSupersededSend } from "@/lib/sends/superseded";
import { sendMsaTestEmail } from "@/lib/sends/testSend";
import { activeConflict } from "@/lib/legal/authoring";
import { requireOperator } from "@/lib/auth/page";

// AUTH (SHA-3047): every action here calls requireOperator() first. A server
// action is a POST endpoint on its page's path, so gating the screen alone
// would leave the write reachable by anyone who can derive an action id —
// and this repo is public, so that build is reproducible.

function finish(path: string, ok: boolean, message: string): never {
  redirect(`${path}?ok=${ok ? "1" : "0"}&msg=${encodeURIComponent(message)}`);
}

/**
 * The posted recipient fields.
 *
 * Read from EMPTY_RECIPIENT_INPUT's keys rather than listed by hand, because
 * the form's input `name` attributes ARE those keys (see SendForm) — so a
 * field added to the type and rendered by the form cannot be silently
 * dropped here, which is what a hand-written list would have done to
 * SHA-5899's six structured address inputs.
 */
function recipientFrom(formData: FormData): Partial<RecipientInput> {
  const out: Partial<RecipientInput> = {};
  for (const field of Object.keys(EMPTY_RECIPIENT_INPUT) as (keyof RecipientInput)[]) {
    const value = formData.get(field);
    out[field] = typeof value === "string" ? value : "";
  }
  return out;
}

/**
 * Create a unique send and mail it.
 *
 * A delivery failure still leaves the send created with its own URL, and
 * says so — the operator can copy the link to the recipient by hand, or fix
 * the provider and re-send. Throwing the send away because the mailer was
 * misconfigured would lose the captured details for no reason.
 */
export async function createAndSendAction(formData: FormData): Promise<void> {
  await requireOperator("/sends/new");
  const versionIdRaw = String(formData.get("documentVersionId") ?? "");
  const documentVersionId = Number(versionIdRaw);
  if (!Number.isInteger(documentVersionId) || documentVersionId <= 0) {
    finish("/sends/new", false, "Pick a document to send.");
  }
  const version = await prisma.legalDocumentVersion.findUnique({
    where: { id: documentVersionId },
    include: { document: true },
  });
  if (!version || version.publishedAt === null) {
    // Only published versions may be sent: a draft is not an offer.
    finish("/sends/new", false, "That document version is not published.");
  }
  // A SUPERSEDED agreement is readable, not sendable — the same refusal
  // POST /api/v1/sends makes, for the same reason: a send is a live signature
  // URL, so creating one would produce a NEW acceptance of a contract this
  // install has already replaced. `createSend()` is a bare write with no
  // document-level guard, so this rule lives in its callers and has to live
  // in BOTH of them. The picker reads publishedDocuments() and never offers a
  // retired version, but per the AUTH note above a server action is a POST
  // endpoint, so a superseded version id can be posted to it directly.
  if (version.document.retiredAt !== null) {
    // Through activeConflict(), not a lookup of its own, so this door and the
    // API's cannot disagree about which agreement is currently in force.
    const inForce = await activeConflict(version.document);
    finish(
      "/sends/new",
      false,
      `“${version.document.title}” has been superseded and cannot be sent for signature. ` +
        (inForce
          ? `“${inForce.title}” is the ${inForce.kind.toUpperCase()} currently in force.`
          : `No ${version.document.kind.toUpperCase()} is currently in force; publish one first.`),
    );
  }

  const validation = validateRecipientInput(recipientFrom(formData));
  if (!validation.ok) {
    finish("/sends/new", false, validation.error);
  }

  // "operator" (SHA-5893 / GH #50): this is the /sends/new form, behind
  // requireOperator(). `createSend` takes the origin as a required parameter
  // with no default precisely so this door and the API's cannot both end up
  // recording whichever one somebody wrote a default for.
  const { send } = await createSend(documentVersionId, validation.input, "operator");
  const identity = await prisma.mspIdentity.findFirst({ orderBy: { id: "asc" } });
  const dispatched = await dispatchSend(send, identity?.name ?? null);

  if (!dispatched.ok) {
    finish(
      `/sends/${send.id}`,
      false,
      `Send created, but the email could not be delivered: ${dispatched.error} The unique link is on this page.`,
    );
  }
  finish(`/sends/${send.id}`, true, `Sent to ${send.recipient.email}.`);
}

/**
 * Re-send the same unique URL to the same recipient.
 *
 * Refused once the agreement has been superseded (SHA-5875 / GH #45): that
 * URL no longer offers a signing page, so mailing it again would mail an
 * invitation to sign a replaced agreement. The predicate is the shared one
 * and not `retiredAt !== null` spelled out again here; `isSupersededSend` and
 * not `isVoidedLink`, because the email this sends is the "please sign" mail
 * whichever way the send ended, so an already-signed one is no reason to mail
 * it.
 */
export async function resendAction(formData: FormData): Promise<void> {
  await requireOperator("/sends");
  const sendId = Number(String(formData.get("sendId") ?? ""));
  if (!Number.isInteger(sendId) || sendId <= 0) {
    finish("/sends", false, "Unknown send.");
  }
  const send = await sendById(sendId);
  if (!send) {
    finish("/sends", false, "Unknown send.");
  }
  if (isSupersededSend(send)) {
    finish(`/sends/${sendId}`, false, await supersededLinkRefusal(send));
  }
  const identity = await prisma.mspIdentity.findFirst({ orderBy: { id: "asc" } });
  const dispatched = await dispatchSend(send, identity?.name ?? null);
  if (!dispatched.ok) {
    finish(`/sends/${sendId}`, false, `Could not re-send: ${dispatched.error}`);
  }
  finish(`/sends/${sendId}`, true, `Re-sent to ${send.recipient.email}.`);
}

/**
 * Bulk "Send now" over the /sends selection (SHA-5945 / GH #51 §1).
 *
 * Submitted by the form on `/sends/send-now`, which is the confirm screen the
 * operator has just read: the counts and the skipped rows it showed are a
 * PREVIEW, and every gate is re-asked here. A server action is a POST
 * endpoint on its page's path (see the AUTH note above), so this action has to
 * stand on its own against a hand-made post that never saw the screen.
 *
 * Four gates, in order, each of which leaves the batch entirely undone:
 *   - `requireOperator()`.
 *   - `getEmailConfig()`, RE-CHECKED here. The confirm screen renders no
 *     submit button while email is unconfigured, and a missing button is not
 *     a gate.
 *   - `parseSendSelection` — the selection travels in the form fields under
 *     the same two names the list's checkboxes use, so there is one wire
 *     contract and one parser for both this and "Copy emails".
 *   - `resolveSendSelection(…, SEND_NOW_LIMIT)` — the shared gate: it refuses
 *     an empty selection, more ids than a page can hold, a count that has
 *     moved since the operator confirmed it (twice: before and after the row
 *     fetch), and a set over the cap, naming both numbers.
 *
 * Then `runSendNow`, which re-reads the per-send rules immediately before
 * each dispatch and isolates each recipient. Nothing writes a `sent` event:
 * `dispatchSend` → `projectDeliverySignals` → `appendSendEvent` stays the
 * only path, so a bulk send produces exactly the events, webhooks and trail a
 * single send does.
 */
export async function sendNowAction(formData: FormData): Promise<void> {
  await requireOperator("/sends");

  // The form's fields, read as the query parameters they mirror. The confirm
  // screen renders the selection it was given back as hidden inputs, so this
  // is the same `?id=…&id=…` / `?all=214` the list form submitted, and
  // `parseSendSelection` is the same parser the screen resolved it with.
  const params = new URLSearchParams();
  for (const [name, value] of formData.entries()) {
    if (typeof value === "string") params.append(name, value);
  }

  const parsed = parseSendSelection(params);
  if (!parsed.ok) {
    finish("/sends", false, parsed.error);
  }
  const email = await getEmailConfig();
  if (!email.configured) {
    finish("/sends", false, `Nothing was sent. ${email.reason}`);
  }
  const resolved = await resolveSendSelection(parsed.selection, SEND_NOW_LIMIT);
  if (!resolved.ok) {
    finish("/sends", false, resolved.error);
  }

  const identity = await prisma.mspIdentity.findFirst({ orderBy: { id: "asc" } });
  const mspName = identity?.name ?? null;
  const outcome = await runSendNow(await planSendNow(resolved.sends), (send) =>
    dispatchSend(send, mspName),
  );
  const summary = sendNowSummary(outcome);
  finish("/sends", summary.ok, summary.message);
}

/**
 * Turn reminders on or off for a selection of sends (SHA-5999 / GH #52 §4).
 *
 * Submitted by the form on `/sends/reminders/enable`, which is the confirm
 * screen the operator has just read: the counts and the skipped rows it showed
 * are a PREVIEW, and every gate is re-asked here. A server action is a POST
 * endpoint on its page's path (see the AUTH note above), so this has to stand
 * on its own against a hand-made post that never saw the screen.
 *
 * Four gates, in order, each of which leaves the batch entirely undone:
 *   - `requireOperator()`.
 *   - the mode being one of the two. Neither direction is a default: a post
 *     that does not say which way it means is a post nobody made.
 *   - `parseSendSelection` — the selection travels in the form fields under
 *     the same two names the list's checkboxes use, so there is one wire
 *     contract and one parser for this, "Copy emails" and "Send now".
 *   - `resolveSendSelection(…, REMINDER_ENABLE_LIMIT)` — the shared gate: it
 *     refuses an empty selection, more ids than a page can hold, a count that
 *     has moved since the operator confirmed it, and a set over the cap,
 *     naming both numbers. That last refusal is #52's own requirement and is
 *     kept rather than worked around.
 *
 * Then `planReminderToggle` AGAIN — not the screen's rows — so the per-send
 * rules are read off the trail as it stands now, and `applyReminderToggle`,
 * which writes `Send.reminderEnabledAt` and nothing else. No email is sent and
 * NO `SendReminder` ledger row is written: turning reminders off leaves every
 * unsent step unspent, which is what makes it undoable.
 */
export async function toggleRemindersAction(formData: FormData): Promise<void> {
  await requireOperator("/sends");

  const mode = String(formData.get(REMINDER_MODE_PARAM) ?? "");
  if (!isReminderToggleMode(mode)) {
    finish("/sends", false, "That link does not say whether to turn reminders on or off.");
  }

  // The form's fields, read as the query parameters they mirror — the same
  // `?id=…&id=…` / `?all=214` the list form submitted, through the same
  // parser the confirm screen resolved it with.
  const params = new URLSearchParams();
  for (const [name, value] of formData.entries()) {
    if (typeof value === "string") params.append(name, value);
  }

  const parsed = parseSendSelection(params);
  if (!parsed.ok) {
    finish("/sends", false, parsed.error);
  }
  const resolved = await resolveSendSelection(parsed.selection, REMINDER_ENABLE_LIMIT);
  if (!resolved.ok) {
    finish("/sends", false, resolved.error);
  }

  const outcome = await applyReminderToggle(
    await planReminderToggle(resolved.sends, mode),
    mode,
  );
  const summary = reminderToggleSummary(mode, outcome);
  finish("/sends", summary.ok, summary.message);
}

/**
 * Mail the operator a test copy of one send's email (SHA-5959 / GH #51 §2).
 *
 * Submitted by the form on `/sends/{id}/preview` — the screen that already
 * shows the recipient's rendered copy read-only — and it redirects back
 * there, so the result lands next to the thing it is a test of.
 *
 * A THIN WRAPPER on purpose: every rule lives in `sendMsaTestEmail`
 * (src/lib/sends/testSend.ts), which lists them. In particular the empty
 * address, the shape check, the unconfigured provider and the hourly limit
 * are all re-asked THERE rather than here, because the API-shaped path and
 * this one must refuse identically, and because the screen's own prefill and
 * disabled button are not gates — a server action is a POST endpoint on its
 * page's path (see the AUTH note above), so this has to stand on its own
 * against a hand-made post that never saw the screen.
 *
 * Writes nothing to the send: see `sendMsaTestEmail`. The redirect carries
 * the composed SUBJECT on success, which is the shortest thing that proves
 * to the operator which message went and that it carried the `[TEST]` prefix.
 */
export async function testSendAction(formData: FormData): Promise<void> {
  const sendId = Number(String(formData.get("sendId") ?? ""));
  // Gated on the PREVIEW path, so an unauthenticated post is redirected to
  // the login screen that returns there — the same `next` target the page
  // itself uses.
  await requireOperator(
    Number.isInteger(sendId) && sendId > 0 ? `/sends/${sendId}/preview` : "/sends",
  );
  if (!Number.isInteger(sendId) || sendId <= 0) {
    finish("/sends", false, "Unknown send.");
  }
  const send = await sendById(sendId);
  if (!send) {
    finish("/sends", false, "Unknown send.");
  }
  // NOT refused for a superseded or signed send: #51 §2 says a test send
  // "works for any send, including superseded and signed ones (it is a
  // preview)". The notice the recipient would see is carried into the test
  // email instead, in the shared wording.
  const identity = await prisma.mspIdentity.findFirst({ orderBy: { id: "asc" } });
  const result = await sendMsaTestEmail({
    send,
    to: String(formData.get("testTo") ?? ""),
    mspName: identity?.name ?? null,
  });
  if (!result.ok) {
    finish(`/sends/${sendId}/preview`, false, result.error);
  }
  finish(
    `/sends/${sendId}/preview`,
    true,
    `Test sent: “${result.message.subject}”. Nothing was recorded against this send, and ` +
      `nothing went to ${send.recipient.email}.`,
  );
}

/**
 * Mail the operator a test REMINDER for one send (SHA-5999 / GH #52 §4).
 *
 * `testSendAction`'s twin, on the same screen, and a thin wrapper for the same
 * reason: every rule lives in `sendReminderTestEmail`
 * (src/lib/sends/reminders/testReminder.ts) → `mailTestSend`, which is
 * literally the same six gates #51's test send passes through — one hourly
 * allowance across both, because the limit protects the outbound path and not
 * a feature.
 *
 * NOT refused for a send with no reminders, no `sent` event, a superseded
 * agreement or an acceptance. This is a PREVIEW of the wording, which is
 * exactly the thing an operator wants to read before they turn the master
 * switch on — refusing it until a reminder was already due would make it
 * useless for the one decision it exists to inform. The notice the recipient
 * would see is carried into the test email instead, in the shared wording,
 * and nothing about this writes a ledger row or spends a step.
 */
export async function testReminderAction(formData: FormData): Promise<void> {
  const sendId = Number(String(formData.get("sendId") ?? ""));
  // Gated on the PREVIEW path, so an unauthenticated post is redirected to
  // the login screen that returns there — the same `next` target the page
  // itself uses.
  await requireOperator(
    Number.isInteger(sendId) && sendId > 0 ? `/sends/${sendId}/preview` : "/sends",
  );
  if (!Number.isInteger(sendId) || sendId <= 0) {
    finish("/sends", false, "Unknown send.");
  }
  const send = await sendById(sendId);
  if (!send) {
    finish("/sends", false, "Unknown send.");
  }
  const result = await sendReminderTestEmail({
    send,
    to: String(formData.get("testTo") ?? ""),
    mspName: await reminderMspName(),
  });
  if (!result.ok) {
    finish(`/sends/${sendId}/preview`, false, result.error);
  }
  finish(
    `/sends/${sendId}/preview`,
    true,
    `Test reminder sent: “${result.message.subject}”. Nothing was recorded against this ` +
      `send, no reminder step was spent, and nothing went to ${send.recipient.email}.`,
  );
}
