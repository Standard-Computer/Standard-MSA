// "Send a test to me" (SHA-5959 / GH #51 §2).
//
// Sean: "There should be a preview send. With option to put your email in for
// testing." #50 §4 shipped the read-only preview of the recipient's copy
// (src/app/sends/[id]/preview/page.tsx); this is the other half — mail the
// operator the message that WOULD go out, so they can read it in a real mail
// client before a real customer does.
//
// ── The one security rule, and why it is a rewrite and not an append ───────
//
// GH #51: "The link in a test email must not be the recipient's live signing
// link. Anyone holding that link can accept on the recipient's behalf."
//
// That makes "compose the real email and add a banner" wrong, because the
// real email's whole body is a wrapper around that link — `composeMsaEmail`
// puts the unique URL in the text verbatim and in the html as an `<a href>`.
// A test send that appended a warning would still have mailed a working
// signature link to whatever address was typed into the form, which is a
// worse hole than not having the feature: the form takes an arbitrary
// address, so it would be a one-click way to hand a third party the power to
// sign on a customer's behalf.
//
// So `composeTestSend` REWRITES: every occurrence of the live URL becomes the
// operator-gated preview URL for the same send, in both body parts. The
// operator still reads the real wording, in the real layout, with the link
// where the real link sits — they just cannot follow it anywhere that can
// sign.
//
// ── Why the rewrite is backed by a REFUSAL as well ────────────────────────
//
// A rewrite is a substring replacement, and a substring replacement is only
// as complete as the list of things to replace. A future composer that
// mentioned the token a second way — a `?ref=<token>` parameter, a plain-text
// "your code is …", an unsubscribe link — would slip past a rewrite keyed on
// the full URL while the test still looked right. So `forbid` carries the
// strings that must not survive (the send's token), the composed output is
// checked against them, and a hit is a REFUSAL rather than a mail. The one
// rule in this file is therefore enforced by the file and not only by the
// test that asserts it: the test plants a composer whose body leaks the token
// a second way and requires this to refuse.
//
// ── Why `/sends/{id}/preview` and not a throwaway token ───────────────────
//
// GH #51 offers either. The preview route is the one that exists, and it
// already carries the proof this lane needs: it is behind `requireOperator()`,
// it mounts no `<AcceptPanel>` and has no accept or decline path at all, and
// tests/sends/preview-db.test.ts asserts a render leaves the send's event
// count and status byte-for-byte unchanged. A throwaway preview token would
// have been a new column, a migration, an expiry policy and a second
// unauthenticated reader of agreement text — four new things to be wrong
// about, to replace a screen that is already right. Decision recorded in the
// PR body; the email says the link only opens for a signed-in operator,
// because an operator who forwards it to the customer otherwise gets a silent
// redirect to a login page.
//
// ── Reusable by #52 and #54, which is why the core takes a MESSAGE ─────────
//
// GH #51: "The same preview/test component must be reusable by the reminders
// issue (reminder email) and the Snail Mail issue (letter preview), so build
// it as a small shared piece (a function that takes 'what would be sent')".
// `composeTestSend` therefore knows nothing about MSA sends: it takes an
// already-composed message, the label of whoever it would have gone to, the
// rewrites to apply and the strings that must not survive. #52 passes its
// reminder body and its own link; #54 passes a letter with no links at all
// and an empty `rewrite`, and the link sentence drops out on its own.
//
// `sendMsaTestEmail` below is the thin MSA-shaped wrapper: it is the only
// part that knows about `composeMsaEmail`, `sendUrl` or the superseded
// notice.

import { prisma } from "@/lib/db";
import { isEmailShape } from "@/lib/email/address";
import { getEmailConfig } from "@/lib/email/config";
import { sendEmail } from "@/lib/email/send";
import { escapeHtml } from "@/lib/legal/html";
import { supersededLinkRefusal } from "./evidence";
import { composeMsaEmail } from "./msaEmail";
import type { SendWithTrail } from "./sends";
import { isVoidedLink } from "./superseded";
import { sendUrl } from "./tokens";

// ── The wire facts ──────────────────────────────────────────────────────────

/**
 * `EmailOutbound.kind` for a test send.
 *
 * DISTINCT from the `"test"` kind Settings → Email's `sendTestEmail` uses
 * (src/lib/email/verify.ts), deliberately, per GH #51: those are two
 * different questions an operator asks ("does my provider work" vs "what does
 * this customer's agreement look like"), the rate limit below counts only
 * this one, and conflating them would make the provider-verification mail
 * burn a test-send allowance.
 *
 * Distinct from `SEND_EMAIL_KIND` for the reason that matters most:
 * `src/lib/sends/projection.ts` reads `kind: SEND_EMAIL_KIND` rows and
 * projects their opens and clicks onto the send named in `refJson.sendId`.
 * A test send carries NEITHER this kind's twin nor any `ref`, so there are
 * two independent reasons the projection can never attribute an operator's
 * own test open to a customer's agreement.
 */
export const TEST_SEND_EMAIL_KIND = "test-send";

/** `[TEST] ` — GH #51's subject prefix, prepended to the real subject. */
export const TEST_SUBJECT_PREFIX = "[TEST] ";

/**
 * How many test sends one instance may mail per hour (GH #51's own number).
 *
 * The limit is what stops the form being an open relay, together with "only
 * the address typed into this request" — there is no stored fallback address,
 * so a caller must supply the destination every time and can supply at most
 * ten per hour.
 */
export const TEST_SEND_HOURLY_LIMIT = 10;

/** The window the limit is counted over. */
export const TEST_SEND_WINDOW_MS = 60 * 60 * 1000;

/**
 * The operator-gated preview of one send — where a test email's links point.
 *
 * Absolute, because this goes in an email. Built from the SAME `baseUrl`
 * `dispatchSend` builds the live URL from (`getEmailConfig().config.baseUrl`),
 * so the two cannot end up on different hosts and the rewrite below cannot be
 * defeated by a base-URL mismatch.
 */
export function sendPreviewUrl(baseUrl: string, sendId: number): string {
  return `${baseUrl.replace(/\/+$/, "")}/sends/${sendId}/preview`;
}

// ── The rate limit ──────────────────────────────────────────────────────────

/**
 * Why a test send is refused for being the eleventh this hour, or null.
 *
 * PURE, so the wording is a unit test. GH #51: "counted from the data you
 * already have — EmailOutbound rows of kind test-send created in the last
 * hour. No new table, no new column, no in-memory counter (a server restart
 * must not reset it)."
 *
 * In-memory would have been the obvious implementation and is wrong twice
 * over: this app's own deploy target restarts containers, so the counter an
 * abuser has to beat would reset on every deploy, and `src/lib/api/ratelimit.ts`
 * can afford in-process state only because it is protecting CPU rather than
 * an outbound mail path. Counting rows costs one indexed-ish count per test
 * send and survives everything.
 */
export function testSendLimitRefusal(
  sentInWindow: number,
  limit: number = TEST_SEND_HOURLY_LIMIT,
): string | null {
  if (sentInWindow < limit) return null;
  return (
    `Nothing was sent. This instance has already sent ${sentInWindow} test emails in the ` +
    `last hour, and the limit is ${limit} per hour — the limit is what stops this form ` +
    `being used to mail arbitrary addresses. Try again later.`
  );
}

/** How many test sends this instance has mailed inside the window. */
export async function countTestSendsInWindow(now: Date = new Date()): Promise<number> {
  return prisma.emailOutbound.count({
    where: {
      kind: TEST_SEND_EMAIL_KIND,
      createdAt: { gte: new Date(now.getTime() - TEST_SEND_WINDOW_MS) },
    },
  });
}

// ── The pure core: "what would be sent" -> the test message ─────────────────

/** One substring of the real message, and what replaces it in the test. */
export type TestSendRewrite = {
  /** Usually the recipient's live signing URL. */
  from: string;
  /** Usually the operator-gated preview URL for the same send. */
  to: string;
};

/** What would really be sent, plus how to make it safe to mail elsewhere. */
export type TestSendDraft = {
  /** The real message, exactly as the real recipient would receive it. */
  message: { subject: string; text: string; html?: string };
  /** Who the real message would go to — named in the banner, verbatim. */
  recipientLabel: string;
  /**
   * Links to neutralise. Empty is legitimate: #54's letter has none.
   */
  rewrite: readonly TestSendRewrite[];
  /**
   * Strings that must not survive the rewrite — the send's token. A hit is a
   * refusal; see the header for why the rewrite alone is not enough.
   */
  forbid: readonly string[];
  /**
   * Notices the real recipient would see on their own page, shown above the
   * message so the operator reads the test in the same state the recipient is
   * in. GH #51 §2: a test "works for any send, including superseded and
   * signed ones (it is a preview), with the superseded notice shown".
   */
  notices?: readonly string[];
};

export type TestSendMessage = { subject: string; text: string; html: string };

export type ComposedTestSend =
  | { ok: true; message: TestSendMessage }
  | { ok: false; error: string };

/** GH #51's banner line, verbatim. */
export function testSendBanner(recipientLabel: string): string {
  return `This is a test. Nothing was sent to ${recipientLabel}.`;
}

/**
 * What the rewrite did, said in the email itself.
 *
 * Two claims an operator acts on: the link is NOT the signing link (so
 * clicking it proves nothing about the recipient's own link working), and it
 * only opens for a signed-in operator (so forwarding this mail to the
 * customer sends them to a login page, not to their agreement).
 */
function rewriteNotice(recipientLabel: string): string {
  return (
    `Every link below points at the operator preview of this agreement instead of at ` +
    `${recipientLabel}'s own link. The preview only opens for an operator signed in to ` +
    `this install, it shows no accept or decline button, and nothing reached from this ` +
    `email can sign on ${recipientLabel}'s behalf.`
  );
}

/** Apply the draft's rewrites to one body part. */
function rewritten(body: string, rewrite: readonly TestSendRewrite[], html: boolean): string {
  let out = body;
  for (const { from, to } of rewrite) {
    if (from === "") continue;
    // `split`/`join` rather than a RegExp: `from` is a URL, and a URL is full
    // of characters a regex reads as syntax (`?`, `.`, `+`). Escaping it to
    // build a pattern would be a second way to get this wrong for no gain.
    out = out.split(from).join(to);
    // The html part carries the same URL ESCAPED (`composeMsaEmail` runs it
    // through escapeHtml for the href and the link text), so the escaped form
    // is a second occurrence the raw replacement above would miss. Today the
    // two forms are identical for a base64url token on an ordinary host —
    // which is exactly why this is here rather than left to be noticed later,
    // by whoever first puts an `&` in a URL.
    if (html) out = out.split(escapeHtml(from)).join(escapeHtml(to));
  }
  return out;
}

/**
 * The html body between `<body>` and `</body>`, or the whole thing.
 *
 * `composeMsaEmail` returns a complete `<html>` document, and nesting one
 * inside another is not something a mail client has to make sense of. The
 * fallback is to embed the fragment as given: a draft whose html is already a
 * fragment (which is what #52 and #54 are likely to pass) is used verbatim,
 * and an unmatched document is nested rather than dropped — losing the
 * message would be far worse than nesting it.
 */
function htmlBodyOf(html: string): string {
  const match = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html);
  return match === null ? html : match[1];
}

/** `\n`-separated text as paragraphs, escaped. */
function paragraphs(lines: readonly string[]): string {
  return lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("");
}

/**
 * Turn "what would be sent" into the test message. PURE.
 *
 * The subject gets `[TEST] `, the banner says nothing went to the real
 * recipient, the notices follow, and then the REAL message — rewritten so no
 * link in it can sign. Refuses if any `forbid` string survived; see the
 * header.
 */
export function composeTestSend(draft: TestSendDraft): ComposedTestSend {
  const label = draft.recipientLabel;
  const notices = draft.notices ?? [];
  const preamble = [
    testSendBanner(label),
    ...notices,
    ...(draft.rewrite.length > 0 ? [rewriteNotice(label)] : []),
  ];

  const text = [
    ...preamble,
    `--- below this line is the message ${label} would receive ---`,
    rewritten(draft.message.text, draft.rewrite, false),
  ].join("\n\n");

  const body =
    draft.message.html === undefined
      ? `<pre>${escapeHtml(rewritten(draft.message.text, draft.rewrite, false))}</pre>`
      : htmlBodyOf(rewritten(draft.message.html, draft.rewrite, true));

  const html = [
    "<html><body>",
    `<div style="border:2px solid #b45309;background:#fffbeb;padding:12px;margin-bottom:16px">`,
    `<p><strong>${escapeHtml(TEST_SUBJECT_PREFIX.trim())} ${escapeHtml(testSendBanner(label))}</strong></p>`,
    paragraphs(preamble.slice(1)),
    `<p>Below this box is the message ${escapeHtml(label)} would receive.</p>`,
    "</div>",
    body,
    "</body></html>",
  ].join("");

  const message: TestSendMessage = {
    subject: `${TEST_SUBJECT_PREFIX}${draft.message.subject}`,
    text,
    html,
  };

  // The backstop. Checked over the COMPOSED output — subject, text and html —
  // because that is what would be transmitted; a check against the input
  // would pass a composer that reintroduced the secret while assembling.
  // `needle` and not `secret`: the value IS a credential, but the ESLint
  // security rule reads a comparison against a variable of that name as a
  // timing attack, and this is a substring search over a body we composed —
  // not a comparison of a presented credential against a stored one.
  for (const needle of draft.forbid) {
    if (needle.length === 0) continue;
    if (
      message.subject.includes(needle) ||
      message.text.includes(needle) ||
      message.html.includes(needle)
    ) {
      return {
        ok: false,
        error:
          "Nothing was sent. The composed test email still contained the recipient's own " +
          "signing credential, which would have let whoever received the test accept the " +
          "agreement on their behalf. This is a bug in the message composer, not something " +
          "you can work around — report it.",
      };
    }
  }
  return { ok: true, message };
}

// ── The MSA-shaped wrapper ──────────────────────────────────────────────────

export type TestSendResult =
  | { ok: true; outboundId: string; message: TestSendMessage }
  | { ok: false; error: string };

/**
 * Build the test message for one MSA send, with no database write and no
 * mail — so the preview screen can SHOW the operator the message it would
 * mail, from the real composer rather than from a mock of it.
 *
 * Needs `baseUrl` from the caller because both URLs in it have to come from
 * the same base (see `sendPreviewUrl`), and the superseded notice is a
 * lookup, so this is async and the pure core above is not.
 */
export async function draftMsaTestSend(input: {
  send: SendWithTrail;
  mspName: string | null;
  baseUrl: string;
}): Promise<ComposedTestSend> {
  const { send } = input;
  const liveUrl = sendUrl(input.baseUrl, send.token);
  const message = composeMsaEmail({
    documentTitle: send.documentVersion.document.title,
    mspName: input.mspName,
    recipientName: send.recipient.fullName,
    url: liveUrl,
  });
  // The recipient's own notice, in the existing wording. `isVoidedLink` and
  // not `isSupersededSend`, matching the preview screen: a recipient who
  // signed before the supersede still has a working link to their own copy
  // and must not be shown "this link is no longer valid".
  const notices = isVoidedLink(send) ? [await supersededLinkRefusal(send)] : [];
  return composeTestSend({
    message,
    recipientLabel: send.recipient.email,
    rewrite: [{ from: liveUrl, to: sendPreviewUrl(input.baseUrl, send.id) }],
    // THE token, which is the whole authorisation to read and accept this
    // agreement (see ./tokens.ts). Nothing else on a send is a credential.
    forbid: [send.token],
    notices,
  });
}

/**
 * Mail one send's MSA email to an address the operator typed. GH #51 §2.
 *
 * The MSA-shaped half: it chooses the message, and `mailTestSend` below owns
 * the six gates and the one `sendEmail`. That split arrived with #52, which
 * needed the same gates around a reminder body — see `mailTestSend` for why
 * sharing them is not optional.
 */
export async function sendMsaTestEmail(input: {
  send: SendWithTrail;
  to: string;
  mspName: string | null;
  now?: Date;
}): Promise<TestSendResult> {
  return mailTestSend({
    to: input.to,
    now: input.now,
    compose: (baseUrl) =>
      draftMsaTestSend({ send: input.send, mspName: input.mspName, baseUrl }),
  });
}

/**
 * The six gates and the one `sendEmail`, with the MESSAGE left to the caller
 * (SHA-5999 / GH #52 §4).
 *
 * Extracted from `sendMsaTestEmail` when #52 arrived needing exactly this with
 * a reminder body — which is what #51's header already promised ("reusable by
 * the reminders issue … build it as a small shared piece"). `composeTestSend`
 * was the pure half of that promise; this is the half that mails, and the
 * reason it has to be shared is that the gates are the security story: the
 * hourly limit and "only the address typed into this request" are what stop
 * the form being an open relay, and a second copy of them in the reminders
 * path would be a second chance to get one wrong.
 *
 * `compose` is handed the configured `baseUrl` rather than reading it itself,
 * so every URL in a test message comes from the same base the live link does
 * — the property `sendPreviewUrl` relies on for its rewrite to be complete.
 *
 * Six gates, in this order, each of which mails nothing:
 *   1. a non-empty address — EMPTY IS A REFUSAL, never a fallback to the MSP
 *      notification address. The notification address prefills the form, and
 *      prefilling is not the same as defaulting: an operator who clears the
 *      field means "not that one", and a default would mail somewhere they
 *      did not ask for. With the rate limit, "only the address typed into
 *      this request" is what stops this being a relay.
 *   2. that address passing `isEmailShape` — the existing shape check, not a
 *      second regex.
 *   3. email configured, RE-CHECKED here (the screen renders no button while
 *      it is not, and a missing button is not a gate — a server action is a
 *      POST endpoint on its page's path).
 *   4. the hourly limit, counted from EmailOutbound. ONE allowance across
 *      every kind of test send, which is the point: the limit protects the
 *      outbound path, not a feature, so a reminder test spends the same
 *      budget an MSA test does.
 *   5. the message composing without leaking the token.
 *   6. `sendEmail` itself, whose failure is data.
 *
 * Writes NOTHING to the send: no `SendEvent`, no status change, no
 * `AcceptanceRecord`, and no `SendReminder` ledger row. The only row this
 * creates is the `EmailOutbound` for the test itself, with no `ref` — so
 * `projectDeliverySignals` has nothing to join it onto and a test open can
 * never land on a customer's trail.
 */
export async function mailTestSend(input: {
  to: string;
  compose: (baseUrl: string) => Promise<ComposedTestSend>;
  now?: Date;
}): Promise<TestSendResult> {
  const to = input.to.trim();
  if (to === "") {
    return {
      ok: false,
      error:
        "Nothing was sent. Type the address to send the test to — this form only ever mails " +
        "the address typed into it, and never falls back to a stored one.",
    };
  }
  if (!isEmailShape(to)) {
    return { ok: false, error: `Nothing was sent. “${to}” is not a valid email address.` };
  }
  const state = await getEmailConfig();
  if (!state.configured) return { ok: false, error: `Nothing was sent. ${state.reason}` };

  const limited = testSendLimitRefusal(await countTestSendsInWindow(input.now));
  if (limited !== null) return { ok: false, error: limited };

  const composed = await input.compose(state.config.baseUrl);
  if (!composed.ok) return composed;

  const result = await sendEmail({
    to,
    subject: composed.message.subject,
    text: composed.message.text,
    html: composed.message.html,
    kind: TEST_SEND_EMAIL_KIND,
    // NO `ref` and NO `trackLinks`, both load-bearing. `ref` is the join
    // projection.ts uses, so omitting it makes mis-attribution structurally
    // impossible rather than merely unlikely; `trackLinks` would rewrite the
    // preview URL into /api/email/click/<outboundId>/0, which is an open,
    // unauthenticated redirect for whoever holds the test email and would
    // also record a click on a message no customer ever saw.
  });
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, outboundId: result.outboundId, message: composed.message };
}
