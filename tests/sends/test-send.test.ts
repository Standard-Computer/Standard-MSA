// SHA-5959 / GH #51 §2: composing a test send, without a database.
//
// THE CASE TO LOOK FOR is "the live signing link never leaves the box".
// GH #51 calls it the one security requirement of §2 and a blocking defect if
// broken: "anyone holding that link can accept on the recipient's behalf. A
// test that embeds it is a blocking defect, not a nit. Assert it: a test must
// fail if the composed test email contains the send's token."
//
// That claim is asserted here three different ways, because they fail
// independently:
//
//   1. the REWRITE works — the live URL is gone from both body parts and the
//      preview URL stands where it stood;
//   2. the REFUSAL works — a composer that leaks the token a SECOND way, past
//      the rewrite, is refused rather than mailed. This is the one that
//      matters in a year's time: a rewrite keyed on the full URL is only as
//      complete as the list of things to replace, and the leak that gets
//      added later will not be a second copy of the URL;
//   3. the refusal is NOT vacuous — the same composer with the token removed
//      composes fine, so assertion 2 is about the leak and not about the
//      fixture being rejected for some other reason.
//
// Everything in this file is the PURE core, which is the half #52 (reminders)
// and #54 (Snail Mail) will call with their own composed messages — so the
// tests drive it with a non-MSA message too, and with no links at all.

import "../email/setup";

import { test } from "node:test";
import assert from "node:assert/strict";

import { composeMsaEmail } from "../../src/lib/sends/msaEmail";
import {
  TEST_SEND_HOURLY_LIMIT,
  TEST_SUBJECT_PREFIX,
  composeTestSend,
  sendPreviewUrl,
  testSendBanner,
  testSendLimitRefusal,
} from "../../src/lib/sends/testSend";

const BASE = "https://msa.example.test";
/**
 * An OBVIOUS FAKE, and the shape is load-bearing in two directions.
 *
 * It has to pass `isSendTokenShape` (`/^[A-Za-z0-9_-]{22,64}$/`, ./tokens.ts)
 * or the assertions below would be about a string no real send could hold —
 * this is 41 characters of that alphabet. And it has to be LOW ENTROPY: the
 * first draft used 43 random base64url characters, which is what a real token
 * looks like, and the gitleaks `generic-api-key` rule flagged it (entropy
 * 5.24) on the strength of the `TOKEN` identifier beside it. Measured against
 * the pinned binary (8.30.1): the random one is a finding under this name and
 * this one is not, so the fix is the repo's existing `not-a-real-…-0000`
 * idiom rather than renaming the variable, which a later edit would undo.
 * Please do not "improve" this into something realistic.
 */
const TOKEN = "not-a-real-send-token-0000000000000000000";
const LIVE = `${BASE}/msa/${TOKEN}`;
const PREVIEW = `${BASE}/sends/12/preview`;

/** The real MSA email for a send, exactly as `dispatchSend` composes it. */
const real = () =>
  composeMsaEmail({
    documentTitle: "Managed Services Agreement",
    mspName: "Standard Computer",
    recipientName: "Dana Reyes",
    url: LIVE,
  });

/** The MSA draft, as `draftMsaTestSend` assembles it. */
const draft = (overrides: Partial<Parameters<typeof composeTestSend>[0]> = {}) => ({
  message: real(),
  recipientLabel: "dana@example.test",
  rewrite: [{ from: LIVE, to: PREVIEW }],
  forbid: [TOKEN],
  ...overrides,
});

function composed(overrides: Partial<Parameters<typeof composeTestSend>[0]> = {}) {
  const result = composeTestSend(draft(overrides));
  assert.ok(result.ok, `composing refused unexpectedly: ${result.ok ? "" : result.error}`);
  return result.message;
}

// ── 1. The rewrite ──────────────────────────────────────────────────────────

test("the live signing URL and its token are absent from every part", () => {
  const message = composed();
  for (const [part, body] of Object.entries(message)) {
    assert.ok(!body.includes(TOKEN), `the send's token is in the test email's ${part}`);
    assert.ok(!body.includes(LIVE), `the live signing URL is in the test email's ${part}`);
  }
});

test("non-vacuity: the REAL email does contain both, so the check discriminates", () => {
  // Without this, deleting the rewrite and composing an empty body would pass
  // the assertions above. The thing being removed has to be demonstrably
  // present in the input.
  const input = real();
  assert.ok(input.text.includes(LIVE), "the real email must carry the live URL");
  assert.ok(input.html.includes(LIVE), "the real email's html must carry the live URL");
  assert.ok(input.text.includes(TOKEN));
});

test("the preview URL stands where the live URL stood, in both parts", () => {
  // Not merely "the token is gone": the operator has to be able to open the
  // link that sits where the recipient's link sits, or the test email tells
  // them nothing about the layout they are checking.
  const message = composed();
  assert.ok(message.text.includes(PREVIEW), "the text has no preview link");
  assert.ok(message.html.includes(`href="${PREVIEW}"`), "the html's href is not the preview");
  // One occurrence in the text for each occurrence the real email had.
  const input = real();
  assert.equal(
    message.text.split(PREVIEW).length - 1,
    input.text.split(LIVE).length - 1,
    "the rewrite dropped or duplicated an occurrence",
  );
});

test("a URL containing regex and HTML metacharacters is still fully rewritten", () => {
  // `from` is a URL, and a URL can hold `?`, `+`, `.` and `&` — which a regex
  // reads as syntax and `escapeHtml` rewrites in the html part. Both are why
  // the implementation uses split/join and replaces the escaped form too.
  const live = "https://msa.example.test/msa/a+b.c?x=1&y=2";
  const message = composed({
    message: composeMsaEmail({
      documentTitle: "MSA",
      mspName: "Standard Computer",
      recipientName: null,
      url: live,
    }),
    rewrite: [{ from: live, to: PREVIEW }],
    forbid: ["a+b.c"],
  });
  assert.ok(!message.text.includes(live));
  assert.ok(!message.text.includes("a+b.c"), "the token-ish segment survived in the text");
  assert.ok(!message.html.includes("a+b.c"), "the token-ish segment survived in the html");
  // And the ESCAPED form is gone too, which is the occurrence a raw
  // replacement alone would have missed.
  assert.ok(!message.html.includes("x=1&amp;y=2"), "the escaped URL survived in the html");
});

// ── 2. The refusal, and 3. its non-vacuity ──────────────────────────────────

/** A composer that leaks the token a SECOND way, past the URL rewrite. */
const leaky = (token: string) => {
  const base = real();
  return {
    subject: base.subject,
    text: `${base.text}\n\nYour reference code is ${token}.`,
    html: base.html.replace("</body>", `<p>Your reference code is ${token}.</p></body>`),
  };
};

test("a composer that leaks the token past the rewrite is REFUSED, not mailed", () => {
  const result = composeTestSend(draft({ message: leaky(TOKEN) }));
  assert.equal(result.ok, false, "the leak was composed into a mailable message");
  assert.ok(!result.ok && /signing credential/.test(result.error));
});

test("the same composer without the token composes fine — the refusal is not vacuous", () => {
  // Discriminates the refusal: it is the TOKEN that is refused, not the extra
  // paragraph, not the html edit, and not the fixture's shape.
  const result = composeTestSend(draft({ message: leaky("not-a-token-0000") }));
  assert.ok(result.ok, "a body with an extra paragraph but no token must compose");
  assert.ok(result.message.text.includes("not-a-token-0000"));
});

test("a leak in the SUBJECT is refused too", () => {
  // The subject is rewritten like the bodies and checked like them: a leak
  // there is the most visible one of all, and `composeMsaEmail`'s subject
  // takes the document title, which an operator types.
  const base = real();
  const result = composeTestSend(
    draft({ message: { ...base, subject: `Your MSA (${TOKEN})` } }),
  );
  assert.equal(result.ok, false, "a token in the subject was mailable");
});

test("an empty forbid entry is ignored rather than refusing everything", () => {
  // `"".includes("")` is true for every string, so an unguarded loop would
  // refuse every message a caller passed an empty token for — turning a
  // missing value into a dead feature instead of a visible error.
  const result = composeTestSend(draft({ forbid: ["", TOKEN] }));
  assert.ok(result.ok);
});

// ── What the operator sees ──────────────────────────────────────────────────

test("the subject carries [TEST] and the real subject behind it", () => {
  const message = composed();
  assert.equal(message.subject, `${TEST_SUBJECT_PREFIX}${real().subject}`);
  assert.match(message.subject, /^\[TEST\] /);
  assert.match(message.subject, /Managed Services Agreement from Standard Computer/);
});

test("GH #51's banner line is present verbatim, naming the real recipient", () => {
  const message = composed();
  const banner = "This is a test. Nothing was sent to dana@example.test.";
  assert.equal(testSendBanner("dana@example.test"), banner);
  assert.ok(message.text.includes(banner), "the text has no banner line");
  assert.ok(message.html.includes(banner), "the html has no banner line");
});

test("the email says the link only opens for a signed-in operator", () => {
  // #51 §2.1: "Say in the email body that the link only opens for a signed-in
  // operator." An operator who forwards the test to the customer otherwise
  // sends them to a login screen with no explanation.
  const message = composed();
  assert.match(message.text, /only opens for an operator signed in to this install/);
  assert.match(message.text, /nothing reached from this email can sign on dana@example\.test's behalf/);
  assert.match(message.html, /only opens for an operator signed in to this install/);
});

test("the real message's own wording survives the banner", () => {
  // The point of a test send is reading the REAL email. A banner that
  // replaced the body would make this feature worthless.
  const message = composed();
  assert.match(message.text, /Standard Computer has sent you a Managed Services Agreement/);
  assert.match(message.text, /Hello Dana Reyes,/);
  assert.match(message.html, /Review and accept your Managed Services Agreement/);
});

test("the html is one document, not a document nested in a document", () => {
  const message = composed();
  assert.equal(message.html.match(/<html>/g)?.length, 1, "nested <html> in the test email");
  assert.equal(message.html.match(/<body>/g)?.length, 1, "nested <body> in the test email");
  // And the real email's own markup is still in there.
  assert.match(message.html, /<strong>Managed Services Agreement<\/strong>/);
});

test("the banner escapes a recipient label that contains markup", () => {
  // The label is an email address from the recipient row, which is operator
  // input. It lands in the html banner, so it is escaped there.
  const message = composed({ recipientLabel: `<img src=x onerror="alert(1)">` });
  assert.ok(!message.html.includes("<img src=x"), "the label was injected unescaped");
  assert.ok(message.html.includes("&lt;img src=x"), "the label is not in the banner at all");
});

// ── The notices (#51 §2.9) ──────────────────────────────────────────────────

test("a notice is carried into both parts, above the message", () => {
  const notice = "“MSA” has been replaced and this signature link is no longer valid.";
  const message = composed({ notices: [notice] });
  assert.ok(message.text.includes(notice));
  assert.ok(message.html.includes("no longer valid"));
  // Above the message, which is the whole reason it is there: an operator
  // reading a superseded send's test has to know before they read the body.
  assert.ok(
    message.text.indexOf(notice) < message.text.indexOf("Hello Dana Reyes,"),
    "the notice is below the message body",
  );
});

// ── Reusable by #52 and #54 ─────────────────────────────────────────────────

test("a message with NO links drops the link sentence and still composes", () => {
  // #54's letter. An empty `rewrite` must not produce a paragraph claiming
  // links were rewritten, because there were none.
  const result = composeTestSend({
    message: { subject: "Your agreement is in the post", text: "A letter is on its way." },
    recipientLabel: "Dana Reyes, 1 High St",
    rewrite: [],
    forbid: [],
  });
  assert.ok(result.ok);
  assert.ok(!result.message.text.includes("Every link below"), "claimed a rewrite that was not");
  assert.match(result.message.subject, /^\[TEST\] Your agreement is in the post$/);
  assert.match(result.message.text, /A letter is on its way\./);
});

test("a text-only message gets an html part built from its text", () => {
  // #52's and #54's likely shape: `html` is optional, and `sendEmail` takes
  // one, so the core produces it rather than leaving a caller to.
  const result = composeTestSend({
    message: { subject: "Reminder", text: "Please sign.\n\nSecond paragraph." },
    recipientLabel: "dana@example.test",
    rewrite: [],
    forbid: [],
  });
  assert.ok(result.ok);
  assert.match(result.message.html, /<html><body>/);
  assert.match(result.message.html, /Please sign\./);
  assert.match(result.message.html, /Second paragraph\./);
});

test("a text-only message's rewrite still applies, and its escaping holds", () => {
  const result = composeTestSend({
    message: { subject: "Reminder", text: `Sign here: ${LIVE} <not-a-tag>` },
    recipientLabel: "dana@example.test",
    rewrite: [{ from: LIVE, to: PREVIEW }],
    forbid: [TOKEN],
  });
  assert.ok(result.ok);
  assert.ok(!result.message.html.includes(TOKEN));
  assert.ok(result.message.html.includes(PREVIEW));
  assert.ok(!result.message.html.includes("<not-a-tag>"), "text was embedded as raw html");
});

// ── The preview URL ─────────────────────────────────────────────────────────

test("the preview URL is the operator-gated route for that send, absolutely", () => {
  assert.equal(sendPreviewUrl("https://msa.example.test", 12), "https://msa.example.test/sends/12/preview");
  // A trailing slash on the configured base must not produce a double slash,
  // matching `sendUrl`'s own normalisation — the two are compared as strings
  // by the rewrite, so a mismatch here would silently defeat it.
  assert.equal(sendPreviewUrl("https://msa.example.test/", 12), "https://msa.example.test/sends/12/preview");
  assert.equal(sendPreviewUrl("https://msa.example.test///", 7), "https://msa.example.test/sends/7/preview");
});

// ── The rate limit (#51 §2.5) ───────────────────────────────────────────────

test("the limit refuses at the limit, not one past it", () => {
  // The off-by-one that matters: #51 asks for "10 per hour" and "a test
  // plants 10 rows and asserts the 11th refuses", so the tenth send is the
  // last allowed one and the count of 10 already-sent is a refusal.
  assert.equal(TEST_SEND_HOURLY_LIMIT, 10);
  for (let sent = 0; sent < TEST_SEND_HOURLY_LIMIT; sent += 1) {
    assert.equal(testSendLimitRefusal(sent), null, `${sent} already sent must be allowed`);
  }
  const refusal = testSendLimitRefusal(TEST_SEND_HOURLY_LIMIT);
  assert.ok(refusal !== null, "the 11th test send was allowed");
  assert.match(refusal, /Nothing was sent/);
  assert.match(refusal, /already sent 10 test emails/);
  assert.match(refusal, /the limit is 10 per hour/);
});

test("the limit refusal names both numbers at any limit", () => {
  // Parameterised so the wording cannot quietly stop tracking the constant.
  const refusal = testSendLimitRefusal(7, 3);
  assert.ok(refusal !== null);
  assert.match(refusal, /already sent 7 test emails/);
  assert.match(refusal, /the limit is 3 per hour/);
  assert.equal(testSendLimitRefusal(2, 3), null);
});
