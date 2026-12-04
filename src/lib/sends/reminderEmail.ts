// The reminder email's wording (SHA-5898 / GH #52). PURE.
//
// A sibling of ./msaEmail.ts and shaped exactly like it — same
// `MsaEmailContent`, same `senderName`, same "do not forward" sentence
// imported rather than retyped — so the two messages cannot drift into
// different voices or different security warnings.
//
// SEAN'S WORDING IS THE SPEC and it is GENTLE. No urgency, no deadline, no
// consequence, no "final notice": the sentence "If you've already reviewed
// it, no action is needed" is doing the work, because the person receiving
// this has not refused anything — they have been busy. Tests pin the wording
// and assert the absence of urgency vocabulary, so a later "helpful" edit
// that adds a deadline fails rather than ships.
//
// NOTHING HERE SENDS. Part A has no caller for this function outside tests;
// Part B's sweep is what mails it.

import { escapeHtml } from "@/lib/legal/html";
import {
  DO_NOT_FORWARD_LINE,
  type MsaEmailContent,
  senderName,
} from "./msaEmail";

export type ReminderEmailInput = {
  documentTitle: string;
  mspName: string | null;
  recipientName: string | null;
  /** The recipient's own signing URL. Appears verbatim so the click wrapper can rewrite it. */
  url: string;
  /** "Stop these reminders" — `stopRemindersUrl()`. Omit only where the route is unreachable. */
  stopUrl: string | null;
};

/**
 * One reminder's subject and body.
 *
 * `url` appears VERBATIM in both the text and the HTML part, the same
 * requirement `composeMsaEmail` has: the click wrapper rewrites the literal
 * string, and a rewritten reminder link is what makes a reminder click a real
 * `clicked` signal — which is in turn what stops the next reminder in
 * `on_click` mode. A reminder whose link was not tracked would nag somebody
 * who had already responded to it.
 *
 * `stopUrl` is NOT tracked. It is an opt-out, not engagement, and counting a
 * click on "stop emailing me" as interest in the agreement would be a lie in
 * the funnel.
 */
export function composeReminderEmail(input: ReminderEmailInput): MsaEmailContent {
  const from = senderName(input.mspName);
  const greeting = input.recipientName?.trim() ? `Hello ${input.recipientName.trim()},` : "Hello,";
  const subject = `Reminder: your updated ${input.documentTitle} from ${from}`;

  const text = [
    greeting,
    "",
    `A reminder: ${from} sent you an updated ${input.documentTitle} to review.`,
    "",
    "Your personal copy is here:",
    input.url,
    "",
    "If you've already reviewed it, no action is needed, and you can reply to this email",
    "with any questions.",
    "",
    DO_NOT_FORWARD_LINE,
    ...(input.stopUrl === null ? [] : ["", "Stop these reminders:", input.stopUrl]),
    "",
    `— ${from}`,
  ].join("\n");

  const html = [
    "<html><body>",
    `<p>${escapeHtml(greeting)}</p>`,
    `<p>A reminder: ${escapeHtml(from)} sent you an updated <strong>${escapeHtml(input.documentTitle)}</strong> to review.</p>`,
    `<p><a href="${escapeHtml(input.url)}">Review your ${escapeHtml(input.documentTitle)}</a></p>`,
    "<p>If you&#39;ve already reviewed it, no action is needed, and you can reply to this email with any questions.</p>",
    `<p>${escapeHtml(DO_NOT_FORWARD_LINE)}</p>`,
    ...(input.stopUrl === null
      ? []
      : [`<p><a href="${escapeHtml(input.stopUrl)}">Stop these reminders</a></p>`]),
    `<p>— ${escapeHtml(from)}</p>`,
    "</body></html>",
  ].join("");

  return { subject, text, html };
}
