// The reminder email's wording and its opt-out link (SHA-5898 / GH #52 § 2).
//
// Sean's wording IS the spec here, and it is gentle on purpose: the person
// receiving this has not refused anything, they have been busy. So the
// absence of urgency is asserted as hard as the presence of the sentences.

import { test } from "node:test";
import assert from "node:assert/strict";

import { composeReminderEmail } from "../../src/lib/sends/reminderEmail";
import { DO_NOT_FORWARD_LINE, composeMsaEmail } from "../../src/lib/sends/msaEmail";
import {
  STOP_REMINDERS_PATH_SEGMENT,
  sendUrl,
  stopRemindersUrl,
} from "../../src/lib/sends/tokens";

const BASE = "https://msa.example.test";
// The house shape for a fake send token (tests/sends/test-send.test.ts): it
// satisfies `isSendTokenShape` and says what it is, and its low entropy is
// load-bearing — a realistic-looking base64url value here trips gitleaks'
// generic-api-key rule and reds the required secret scan.
const TOKEN = "not-a-real-send-token-0000000000000000000";
const URL = sendUrl(BASE, TOKEN);
const STOP = stopRemindersUrl(BASE, TOKEN);

const compose = (over: Partial<Parameters<typeof composeReminderEmail>[0]> = {}) =>
  composeReminderEmail({
    documentTitle: "Master Service Agreement",
    mspName: "Standard Computer",
    recipientName: "Dana Reyes",
    url: URL,
    stopUrl: STOP,
    ...over,
  });

// ── Sean's wording ──────────────────────────────────────────────────────────

test("the subject is Sean's: Reminder: your updated <title> from <MSP>", () => {
  assert.equal(compose().subject, "Reminder: your updated Master Service Agreement from Standard Computer");
});

test("the body carries Sean's three sentences, in both parts", () => {
  const { text, html } = compose();
  for (const part of [text, html]) {
    assert.match(
      part,
      /A reminder: Standard Computer sent you an updated/,
      "the opening sentence is Sean's",
    );
    assert.match(part, /Master Service Agreement/);
    assert.match(
      part,
      /If you&#39;ve already reviewed it, no action is needed, and you can reply to this email[\s\S]{0,5}with any questions\.|If you've already reviewed it, no action is needed, and you can reply to this email[\s\S]{0,5}with any questions\./,
      "the reassurance sentence is Sean's, wrapping allowed",
    );
  }
});

test("no urgency, no deadline, no threat — the words Sean ruled out", () => {
  // The gentle tone is the feature. A later "helpful" edit that adds a
  // deadline or an ALL-CAPS nudge fails here rather than reaching a customer.
  const { subject, text, html } = compose();
  const forbidden = [
    "urgent",
    "immediately",
    "asap",
    "as soon as possible",
    "deadline",
    "expires",
    "expiring",
    "final notice",
    "last chance",
    "overdue",
    "action required",
    "must sign",
    "failure to",
    "required by",
    "!",
  ];
  for (const part of [subject, text, html]) {
    for (const word of forbidden) {
      assert.equal(
        part.toLowerCase().includes(word),
        false,
        `the reminder must not say "${word}" — the wording is gentle by ruling`,
      );
    }
  }
});

test("the greeting falls back to a plain Hello when there is no name", () => {
  assert.match(compose({ recipientName: null }).text, /^Hello,/);
  assert.match(compose({ recipientName: "   " }).text, /^Hello,/);
  assert.match(compose({ recipientName: "Dana Reyes" }).text, /^Hello Dana Reyes,/);
});

test("a missing MSP name falls back the same way the first email does", () => {
  // One `senderName`, shared, so the two emails cannot speak in different
  // voices on the same install.
  const reminder = compose({ mspName: null });
  const first = composeMsaEmail({
    documentTitle: "Master Service Agreement",
    mspName: null,
    recipientName: "Dana Reyes",
    url: URL,
  });
  assert.match(reminder.text, /your IT provider/);
  assert.match(first.text, /your IT provider/);
});

// ── The security warning, reused rather than retyped ────────────────────────

test("the reminder carries the SAME do-not-forward line as the first email", () => {
  const reminder = compose();
  const first = composeMsaEmail({
    documentTitle: "Master Service Agreement",
    mspName: "Standard Computer",
    recipientName: "Dana Reyes",
    url: URL,
  });
  // Asserted against the exported constant AND against the first email, so
  // neither a reworded reminder nor a reworded first email can drift alone.
  assert.ok(reminder.text.includes(DO_NOT_FORWARD_LINE));
  assert.ok(first.text.includes(DO_NOT_FORWARD_LINE));
  assert.match(DO_NOT_FORWARD_LINE, /anyone holding it can read and accept this agreement/);
});

// ── The tracked link and the opt-out ───────────────────────────────────────

test("the signing URL appears VERBATIM in both parts, so the click wrapper can rewrite it", () => {
  // A reminder whose link was not tracked produces no `clicked` signal, and
  // `on_click` mode would then nag somebody who had already responded to it.
  const { text, html } = compose();
  assert.ok(text.includes(URL));
  assert.ok(html.includes(URL));
});

test("the stop-reminders link is in both parts, and is this send's token under a longer path", () => {
  const { text, html } = compose();
  assert.ok(text.includes(STOP));
  assert.ok(html.includes(STOP));
  assert.match(text, /Stop these reminders/);
  assert.match(html, />Stop these reminders</);
  assert.equal(STOP, `${URL}/${STOP_REMINDERS_PATH_SEGMENT}`);
  // No second secret: the recipient reading this already holds the token.
  assert.ok(STOP.includes(TOKEN));
});

test("the opt-out URL honours a base with a trailing slash", () => {
  assert.equal(stopRemindersUrl(`${BASE}/`, TOKEN), STOP);
  assert.equal(stopRemindersUrl(`${BASE}///`, TOKEN), STOP);
});

test("with no opt-out URL the link and its heading are both absent, not left empty", () => {
  const { text, html } = compose({ stopUrl: null });
  assert.equal(text.includes("Stop these reminders"), false);
  assert.equal(html.includes("Stop these reminders"), false);
  assert.equal(html.includes("href=\"\""), false, "a dangling empty link is worse than none");
  // The rest of the email is intact.
  assert.ok(text.includes(URL));
  assert.ok(text.includes(DO_NOT_FORWARD_LINE));
});

test("a hostile title or name cannot inject markup into the HTML part", () => {
  const { html } = compose({
    documentTitle: '<script>alert(1)</script>',
    recipientName: 'Dana" onmouseover="x',
    mspName: "<b>ACME</b>",
  });
  assert.equal(html.includes("<script>"), false);
  assert.ok(html.includes("&lt;script&gt;"));
  assert.equal(html.includes('onmouseover="x'), false);
  assert.equal(html.includes("<b>ACME</b>"), false);
});
