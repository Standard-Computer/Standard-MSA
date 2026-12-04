// SHA-5999 / GH #52 §4: "preview a reminder and send a test reminder to your
// own address", composed through #51's shared piece.
//
// The composer half is PURE and that is where the security rule lives, so
// most of this file drives `draftReminderTestSend` directly against a real
// send row and inspects the output. A reminder is the harder case than #51's
// MSA email, for one reason that is the whole point of the file:
//
//   A REMINDER CARRIES THE SEND'S TOKEN TWICE.
//
// Once as the recipient's signing URL, and once inside the "Stop these
// reminders" URL — which is deliberately the same token under a longer path
// (src/lib/sends/tokens.ts explains why it is not a second secret). So:
//
//   - both have to be rewritten, or `composeTestSend`'s `forbid` backstop
//     refuses the whole message. That refusal working is itself asserted
//     below, by composing with only one rewrite.
//   - the STOP url has to be rewritten FIRST, because the signing URL is its
//     prefix. The other order leaves `…/sends/7/preview/stop-reminders`,
//     which 404s. That is an ordering bug a passing "the token is gone" test
//     would not notice, so it has its own arm.
//   - neutralising the stop link is not only about the token: it is a real
//     control that turns a customer's reminders off, and a test goes to
//     whatever address the operator typed.
//
// The last arms drive the real `testReminderAction` as a form post and read
// the persisted consequences off the rows, the way #51's own DB test does.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { createServer, type Server, type Socket } from "node:net";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5999-reminder-test-send-"));
const OPERATOR_PASSWORD = "not-a-real-operator-password-0000";
const BASE_URL = "https://msa.example.test";
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = BASE_URL;
process.env.OPERATOR_PASSWORD = OPERATOR_PASSWORD;
// Delivery goes to an in-process SMTP SINK on loopback — the one in
// tests/sends/test-send-db.test.ts, trimmed to what this file needs. The
// success path then produces a genuine `ok` redirect and a genuine
// `status: "sent"` row, which is what lets "nothing was recorded against the
// send" be an assertion about a message that really went rather than about one
// that failed on the way out. Nothing can leave the box: the only listener is
// 127.0.0.1, and SMTP_PORT is filled in by before() once it is up.
process.env.EMAIL_PROVIDER = "smtp";
process.env.EMAIL_FROM = "msa@example.test";
process.env.SMTP_HOST = "127.0.0.1";
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

/** Enough RFC 5321 to accept one message, on a loopback port. */
function startSmtpSink(): Promise<{ port: number; close: () => Promise<void> }> {
  const server: Server = createServer((socket: Socket) => {
    let inData = false;
    let buffer = "";
    socket.write("220 sink.local ESMTP test\r\n");
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let idx: number;
      while ((idx = buffer.indexOf("\r\n")) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            socket.write("250 OK queued\r\n");
          }
          continue;
        }
        const verb = line.split(" ")[0].toUpperCase();
        if (verb === "EHLO" || verb === "HELO") socket.write("250-sink.local\r\n250 8BITMIME\r\n");
        else if (verb === "DATA") {
          inData = true;
          socket.write("354 go ahead\r\n");
        } else if (verb === "QUIT") {
          socket.write("221 bye\r\n");
          socket.end();
        } else socket.write("250 OK\r\n");
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        port: typeof address === "object" && address ? address.port : 0,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

let sink: { port: number; close: () => Promise<void> };

const req = createRequire(join(process.cwd(), "package.json"));

function aliasModule(specifier: string, exports: unknown): void {
  const resolved = req.resolve(specifier);
  const alias = new Module(resolved, undefined);
  alias.filename = resolved;
  alias.loaded = true;
  alias.exports = exports;
  req.cache[resolved] = alias;
}

const navigation = req(req.resolve("next/dist/client/components/navigation.react-server"));
aliasModule("next/navigation", navigation);
const unstableRethrow = navigation.unstable_rethrow as (error: unknown) => void;

let sessionCookie = "";
aliasModule("next/headers", {
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === "msa_operator_session" && sessionCookie
          ? { name, value: sessionCookie }
          : undefined,
    }),
});

aliasModule("next/link", {
  __esModule: true,
  default: function Link(props: Record<string, unknown>) {
    return { type: "a", props };
  },
});

let prisma: typeof import("../../src/lib/db").prisma;
let sends: typeof import("../../src/lib/sends/sends");
let testReminder: typeof import("../../src/lib/sends/reminders/testReminder");
let testSend: typeof import("../../src/lib/sends/testSend");
let reminderEmail: typeof import("../../src/lib/sends/reminderEmail");
let tokens: typeof import("../../src/lib/sends/tokens");
let sendsActions: typeof import("../../src/app/sends/actions");

let versionId = 0;
let retiredVersionId = 0;
let retiredDocId = 0;
let seq = 0;

function redirectTarget(thrown: unknown): string {
  const digest = (thrown as { digest?: unknown } | null)?.digest;
  assert.equal(typeof digest, "string", `not a redirect: ${String(thrown)}`);
  const parts = String(digest).split(";");
  assert.equal(parts[0], "NEXT_REDIRECT");
  assert.throws(() => unstableRethrow(thrown), "Next must recognise its own redirect");
  return parts[2] ?? "";
}

async function postTestReminder(fields: [string, string][]): Promise<URL> {
  const form = new FormData();
  for (const [name, value] of fields) form.append(name, value);
  try {
    await sendsActions.testReminderAction(form);
  } catch (thrown) {
    return new URL(redirectTarget(thrown), BASE_URL);
  }
  assert.fail("the action returned without redirecting");
}

before(async () => {
  sink = await startSmtpSink();
  process.env.SMTP_PORT = String(sink.port);
  prisma = (await import("../../src/lib/db")).prisma;
  sends = await import("../../src/lib/sends/sends");
  testReminder = await import("../../src/lib/sends/reminders/testReminder");
  testSend = await import("../../src/lib/sends/testSend");
  reminderEmail = await import("../../src/lib/sends/reminderEmail");
  tokens = await import("../../src/lib/sends/tokens");
  sendsActions = await import("../../src/app/sends/actions");

  await prisma.mspIdentity.create({ data: { name: "Northwind Managed IT" } });
  const doc = await prisma.legalDocument.create({
    data: { slug: "msa", title: "Master Services Agreement", kind: "msa" },
  });
  versionId = (
    await prisma.legalDocumentVersion.create({
      data: {
        documentId: doc.id,
        version: 1,
        bodyMarkdown: "## 1. Term\n\nOne year.",
        publishedAt: new Date("2026-10-01T00:00:00Z"),
      },
    })
  ).id;
  const old = await prisma.legalDocument.create({
    data: {
      slug: "msa-2025",
      title: "Master Services Agreement (2025)",
      kind: "msa",
      retiredAt: new Date("2026-09-01T00:00:00Z"),
    },
  });
  retiredDocId = old.id;
  retiredVersionId = (
    await prisma.legalDocumentVersion.create({
      data: {
        documentId: old.id,
        version: 1,
        bodyMarkdown: "## 1. Term\n\nOne year.",
        publishedAt: new Date("2025-10-01T00:00:00Z"),
      },
    })
  ).id;

  const { mintSession } = await import("../../src/lib/auth/session");
  sessionCookie = await mintSession(OPERATOR_PASSWORD);
});

beforeEach(async () => {
  await prisma.emailDeliveryEvent.deleteMany();
  await prisma.emailOutbound.deleteMany();
  await prisma.sendReminder.deleteMany();
  await prisma.acceptanceRecord.deleteMany();
  await prisma.sendEvent.deleteMany();
  await prisma.send.deleteMany();
  await prisma.recipient.deleteMany();
});

after(async () => {
  await prisma.$disconnect();
  await sink.close();
  rmSync(dbDir, { recursive: true, force: true });
});

async function newSend(versionIdToUse = versionId, fullName: string | null = "Dana Reyes") {
  seq += 1;
  const { send } = await sends.createSend(
    versionIdToUse,
    { email: `dana${seq}@example.test`, fullName: fullName ?? undefined },
    "operator",
  );
  return sends.sendById(send.id).then((s) => {
    assert.ok(s, "the send must exist");
    return s;
  });
}

async function draft(versionIdToUse = versionId) {
  const send = await newSend(versionIdToUse);
  const composed = await testReminder.draftReminderTestSend({
    send,
    mspName: "Northwind Managed IT",
    baseUrl: BASE_URL,
  });
  return { send, composed };
}

// ── The security rule: the token survives nowhere ──────────────────────────

test("neither the signing link nor the stop link survives the rewrite", async () => {
  const { send, composed } = await draft();
  assert.ok(composed.ok, composed.ok ? "" : composed.error);
  const { subject, text, html } = composed.message;

  // The token is the whole authorisation to read this agreement, to accept it
  // and to turn its reminders off. It appears in a real reminder TWICE.
  for (const part of [subject, text, html]) {
    assert.ok(!part.includes(send.token), "the token must not survive anywhere");
  }
  const liveUrl = tokens.sendUrl(BASE_URL, send.token);
  const stopUrl = tokens.stopRemindersUrl(BASE_URL, send.token);
  for (const part of [text, html]) {
    assert.ok(!part.includes(liveUrl));
    assert.ok(!part.includes(stopUrl));
  }

  // And the real reminder DOES carry both — the positive control, without
  // which every assertion above would pass against a composer that emitted
  // no links at all.
  const real = reminderEmail.composeReminderEmail({
    documentTitle: send.documentVersion.document.title,
    mspName: "Northwind Managed IT",
    recipientName: send.recipient.fullName,
    url: liveUrl,
    stopUrl,
  });
  assert.ok(real.text.includes(liveUrl), "the real reminder carries the signing link");
  assert.ok(real.text.includes(stopUrl), "...and the stop link");
  assert.ok(real.text.includes(send.token));
});

test("the stop link is rewritten FIRST, so no /stop-reminders tail is left dangling", async () => {
  // THE ordering bug. `stopRemindersUrl` is `sendUrl(...) + "/stop-reminders"`,
  // so rewriting the shorter URL first turns the stop link into
  // `…/sends/7/preview/stop-reminders` — token-free, so a "the token is gone"
  // assertion still passes, and a 404 for the operator reading the test.
  const { send, composed } = await draft();
  assert.ok(composed.ok, composed.ok ? "" : composed.error);
  const previewUrl = testSend.sendPreviewUrl(BASE_URL, send.id);
  for (const part of [composed.message.text, composed.message.html]) {
    assert.ok(
      !part.includes(`${previewUrl}/${tokens.STOP_REMINDERS_PATH_SEGMENT}`),
      "the stop link must not be rewritten into a path under the preview",
    );
    assert.ok(!part.includes(tokens.STOP_REMINDERS_PATH_SEGMENT), part.slice(0, 400));
  }
  // Both links now point at the operator preview, which is behind
  // `requireOperator()` and mounts no accept panel.
  assert.ok(composed.message.text.includes(previewUrl));
  assert.ok(composed.message.html.includes(previewUrl));
});

test("the two rewrites fail in DIFFERENT ways, and only one of them is caught", async () => {
  // Measured, because it decides which rewrite needs a test of its own.
  //
  // `stopUrl` has `liveUrl` as its PREFIX, so rewriting the signing link
  // alone also strips the token out of the stop link. That means:
  //
  //   - DROP THE SIGNING REWRITE and the token survives verbatim. The
  //     `forbid` backstop catches it and refuses — a refusal, never a mail.
  //   - DROP THE STOP REWRITE (or run it second) and the token does NOT
  //     survive, so the backstop stays silent and the test email composes
  //     cleanly with a dead `…/sends/7/preview/stop-reminders` link in it.
  //
  // Only the first is a security failure; the second is a broken link the
  // backstop cannot see. That asymmetry is exactly why the ordering has its
  // own arm above rather than being left to this one.
  const send = await newSend();
  const liveUrl = tokens.sendUrl(BASE_URL, send.token);
  const stopUrl = tokens.stopRemindersUrl(BASE_URL, send.token);
  const previewUrl = testSend.sendPreviewUrl(BASE_URL, send.id);
  const message = reminderEmail.composeReminderEmail({
    documentTitle: send.documentVersion.document.title,
    mspName: "Northwind Managed IT",
    recipientName: send.recipient.fullName,
    url: liveUrl,
    stopUrl,
  });

  // Stop link rewritten, signing link forgotten: the token is in the body.
  const leaky = testSend.composeTestSend({
    message,
    recipientLabel: send.recipient.email,
    rewrite: [{ from: stopUrl, to: previewUrl }],
    forbid: [send.token],
    notices: [],
  });
  assert.equal(leaky.ok, false, "a surviving token must be a refusal, not a mail");
  assert.match(
    leaky.ok ? "" : leaky.error,
    /still contained the recipient's own signing credential/,
  );

  // Signing link rewritten, stop link forgotten: NO token survives, so the
  // backstop passes it — and the message carries a dead link. This is the
  // failure the ordering arm above is the only guard against.
  const dangling = testSend.composeTestSend({
    message,
    recipientLabel: send.recipient.email,
    rewrite: [{ from: liveUrl, to: previewUrl }],
    forbid: [send.token],
    notices: [],
  });
  assert.equal(dangling.ok, true, "the backstop cannot see a broken link");
  assert.ok(
    dangling.ok &&
      dangling.message.text.includes(`${previewUrl}/${tokens.STOP_REMINDERS_PATH_SEGMENT}`),
    "...and this is the dead link it left behind",
  );

  // With both, in the right order, it composes and no link is dead.
  const done = testSend.composeTestSend({
    message,
    recipientLabel: send.recipient.email,
    rewrite: [
      { from: stopUrl, to: previewUrl },
      { from: liveUrl, to: previewUrl },
    ],
    forbid: [send.token],
    notices: [],
  });
  assert.equal(done.ok, true);
  assert.ok(
    done.ok && !done.message.text.includes(tokens.STOP_REMINDERS_PATH_SEGMENT),
    "the right order leaves no stop-reminders path at all",
  );
});

test("the forbid list is load-bearing: a token reaching the body another way refuses", async () => {
  // Measured, because `forbid: [send.token]` is otherwise an UNTESTED
  // ARGUMENT: with both rewrites in place no token survives, so emptying the
  // list changes nothing and every arm above stays green. The backstop exists
  // for a composer that mentions the token a way a substring rewrite does not
  // cover — #51's header says so — and this is that case, reached through
  // data rather than through a planted composer.
  //
  // The DOCUMENT TITLE goes into the reminder's subject and both body parts
  // verbatim (`composeReminderEmail`), and no rewrite touches it. So a title
  // carrying the send's own token is a real path from a stored string to the
  // outbound message, and `draftReminderTestSend` must refuse rather than mail
  // it.
  const send = await newSend();
  const titled = await prisma.legalDocument.create({
    data: { slug: `leaky-${send.id}`, title: `MSA ${send.token}`, kind: "msa" },
  });
  const version = await prisma.legalDocumentVersion.create({
    data: {
      documentId: titled.id,
      version: 1,
      bodyMarkdown: "## 1. Term",
      publishedAt: new Date("2026-11-01T00:00:00Z"),
    },
  });
  await prisma.send.update({ where: { id: send.id }, data: { documentVersionId: version.id } });
  const leaky = await sends.sendById(send.id);
  assert.ok(leaky);
  assert.ok(
    leaky.documentVersion.document.title.includes(send.token),
    "the fixture really does carry the token somewhere no rewrite looks",
  );

  const composed = await testReminder.draftReminderTestSend({
    send: leaky,
    mspName: "Northwind Managed IT",
    baseUrl: BASE_URL,
  });
  assert.equal(composed.ok, false, "a surviving token must be a refusal, not a mail");
  assert.match(
    composed.ok ? "" : composed.error,
    /still contained the recipient's own signing credential/,
  );

  // ...and the ACTION mails nothing, so the refusal is not merely a value the
  // screen could ignore.
  const target = await postTestReminder([
    ["sendId", String(send.id)],
    ["testTo", "operator@example.test"],
  ]);
  assert.equal(target.searchParams.get("ok"), "0");
  assert.equal(await prisma.emailOutbound.count(), 0);
});

// ── What the operator reads ────────────────────────────────────────────────

test("the test carries the [TEST] prefix, the banner, and the real wording", async () => {
  const { send, composed } = await draft();
  assert.ok(composed.ok, composed.ok ? "" : composed.error);
  assert.ok(composed.message.subject.startsWith(testSend.TEST_SUBJECT_PREFIX));
  // The REAL subject underneath, from Part A's composer — so the operator is
  // reading the message, not a mock of it.
  assert.match(
    composed.message.subject,
    /Reminder: your updated Master Services Agreement from Northwind Managed IT/,
  );
  assert.ok(composed.message.text.includes(testSend.testSendBanner(send.recipient.email)));
  // Sean's gentle wording, and the absence of urgency. The reminder is for
  // somebody who has been busy, not somebody who refused.
  assert.match(composed.message.text, /no action is needed/);
  for (const word of ["urgent", "final notice", "deadline", "immediately", "expires"]) {
    assert.ok(
      !composed.message.text.toLowerCase().includes(word),
      `a reminder must not say “${word}”`,
    );
  }
  // The "do not forward" line the first email carries, imported rather than
  // retyped, so the two messages cannot drift into different warnings.
  const { DO_NOT_FORWARD_LINE } = await import("../../src/lib/sends/msaEmail");
  assert.ok(composed.message.text.includes(DO_NOT_FORWARD_LINE));
});

test("the stop line is PRESENT in the test — it is part of what is being checked", async () => {
  // Composing with `stopUrl: null` would have been the easy way past the
  // backstop and would show the operator a message the recipient never gets.
  const { composed } = await draft();
  assert.ok(composed.ok, composed.ok ? "" : composed.error);
  assert.match(composed.message.text, /Stop these reminders/);
  assert.match(composed.message.html, /Stop these reminders/);
});

test("a superseded send's own notice is carried into the test", async () => {
  // Same stance as #51's test send: it works for any send, including a
  // superseded one, and the notice the RECIPIENT would see is shown so the
  // operator reads the test in the state the recipient is in.
  const { composed } = await draft(retiredVersionId);
  assert.ok(composed.ok, composed.ok ? "" : composed.error);
  assert.match(composed.message.text, /no longer valid|has been replaced|superseded/i);

  // Re-publishing the document clears `retiredAt`, and the notice goes away —
  // evaluated at compose time, never cached.
  await prisma.legalDocument.update({ where: { id: retiredDocId }, data: { retiredAt: null } });
  const again = await draft(retiredVersionId);
  assert.ok(again.composed.ok);
  assert.ok(!/no longer valid/i.test(again.composed.message.text));
  await prisma.legalDocument.update({
    where: { id: retiredDocId },
    data: { retiredAt: new Date("2026-09-01T00:00:00Z") },
  });
});

test("a recipient with no name still gets a composed reminder", async () => {
  const send = await newSend(versionId, null);
  const composed = await testReminder.draftReminderTestSend({
    send,
    mspName: "Northwind Managed IT",
    baseUrl: BASE_URL,
  });
  assert.ok(composed.ok, composed.ok ? "" : composed.error);
  assert.match(composed.message.text, /Hello,/);
});

// ── The persisted consequences ─────────────────────────────────────────────

test("the action mails, records NOTHING against the send, and spends no step", async () => {
  const send = await newSend();
  const before = await prisma.send.findUniqueOrThrow({ where: { id: send.id } });
  const target = await postTestReminder([
    ["sendId", String(send.id)],
    ["testTo", "operator@example.test"],
  ]);
  assert.equal(target.searchParams.get("ok"), "1", target.searchParams.get("msg") ?? "");
  assert.match(target.pathname, /^\/sends\/\d+\/preview$/);
  assert.match(target.searchParams.get("msg") ?? "", /Test reminder sent/);
  assert.match(target.searchParams.get("msg") ?? "", /no reminder step was spent/);

  // THE three isolation claims, read off the rows.
  //
  // 1. No ledger row. A test is not a reminder, and a `SendReminder` row is
  //    permanent — it would spend the step and the real recipient would never
  //    get that rung.
  assert.equal(await prisma.sendReminder.count(), 0);
  // 2. No SendEvent, and the send row byte-for-byte unchanged.
  assert.equal(await prisma.sendEvent.count({ where: { sendId: send.id } }), 1, "just `created`");
  const after_ = await prisma.send.findUniqueOrThrow({ where: { id: send.id } });
  assert.deepEqual(after_, before);
  // 3. The outbound row carries the test kind and NO ref, so
  //    `projectDeliverySignals` has no join to attribute a test open through.
  const rows = await prisma.emailOutbound.findMany();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, testSend.TEST_SEND_EMAIL_KIND);
  assert.equal(rows[0].toAddress, "operator@example.test");
  assert.deepEqual(JSON.parse(rows[0].refJson), {});
  // ...and the stored body carries the preview URL, not the token — read back
  // from what was persisted rather than from the call site.
  assert.ok(!rows[0].bodyText.includes(send.token));
  assert.ok(rows[0].bodyText.includes(testSend.sendPreviewUrl(BASE_URL, send.id)));
});

test("the reminder kind is NOT what a test is sent under", async () => {
  // `REMINDER_EMAIL_KIND` is in `PROJECTED_SEND_KINDS`, so a test sent under
  // it would have its opens and clicks projected onto the customer's trail —
  // and a `clicked` there is what stops the next real reminder. The test kind
  // is outside that list, and this asserts the list rather than the one call.
  const constants = await import("../../src/lib/sends/constants");
  assert.ok(!constants.isProjectedSendKind(testSend.TEST_SEND_EMAIL_KIND));
  assert.ok(constants.isProjectedSendKind(constants.REMINDER_EMAIL_KIND));

  const send = await newSend();
  await postTestReminder([["sendId", String(send.id)], ["testTo", "operator@example.test"]]);
  const row = await prisma.emailOutbound.findFirstOrThrow();
  assert.notEqual(row.kind, constants.REMINDER_EMAIL_KIND);
});

test("an empty or malformed address is refused, and nothing is mailed", async () => {
  const send = await newSend();
  for (const [to, expected] of [
    ["", /Type the address to send the test to/],
    ["   ", /Type the address to send the test to/],
    ["not-an-address", /is not a valid email address/],
  ] as [string, RegExp][]) {
    const target = await postTestReminder([["sendId", String(send.id)], ["testTo", to]]);
    assert.equal(target.searchParams.get("ok"), "0", to);
    assert.match(target.searchParams.get("msg") ?? "", expected, to);
  }
  assert.equal(await prisma.emailOutbound.count(), 0);
  // The positive control: the same send with a real address DOES mail, so the
  // three refusals above are about the address and not about the feature.
  await postTestReminder([["sendId", String(send.id)], ["testTo", "operator@example.test"]]);
  assert.equal(await prisma.emailOutbound.count(), 1);
});

test("the hourly limit is ONE allowance shared with #51's MSA test send", async () => {
  // The limit protects the outbound mail path, not a feature — so a reminder
  // test spends the same budget an MSA test does. Two separate counters would
  // double what one hour of this form can mail.
  const send = await newSend();
  for (let i = 0; i < testSend.TEST_SEND_HOURLY_LIMIT; i += 1) {
    // Alternate the two forms, so the allowance is spent by both.
    const action = i % 2 === 0 ? sendsActions.testReminderAction : sendsActions.testSendAction;
    const form = new FormData();
    form.append("sendId", String(send.id));
    form.append("testTo", "operator@example.test");
    try {
      await action(form);
      assert.fail("the action returned without redirecting");
    } catch (thrown) {
      const target = new URL(redirectTarget(thrown), BASE_URL);
      assert.equal(target.searchParams.get("ok"), "1", `send ${i}`);
    }
  }
  assert.equal(await prisma.emailOutbound.count(), testSend.TEST_SEND_HOURLY_LIMIT);

  const refused = await postTestReminder([
    ["sendId", String(send.id)],
    ["testTo", "operator@example.test"],
  ]);
  assert.equal(refused.searchParams.get("ok"), "0");
  assert.match(refused.searchParams.get("msg") ?? "", /limit is 10 per hour/);
  assert.equal(
    await prisma.emailOutbound.count(),
    testSend.TEST_SEND_HOURLY_LIMIT,
    "the eleventh must not have been mailed",
  );
});

test("an unknown send is refused", async () => {
  for (const id of ["0", "-1", "abc", "999999"]) {
    const target = await postTestReminder([["sendId", id], ["testTo", "operator@example.test"]]);
    assert.equal(target.searchParams.get("ok"), "0", id);
    assert.match(target.searchParams.get("msg") ?? "", /Unknown send/, id);
  }
  assert.equal(await prisma.emailOutbound.count(), 0);
});

test("without an operator session nothing is mailed", async () => {
  const send = await newSend();
  const held = sessionCookie;
  sessionCookie = "";
  try {
    const target = await postTestReminder([
      ["sendId", String(send.id)],
      ["testTo", "operator@example.test"],
    ]);
    assert.match(target.pathname, /^\/login$/);
  } finally {
    sessionCookie = held;
  }
  assert.equal(await prisma.emailOutbound.count(), 0);
});

test("the MSP name matches the one the SWEEP signs real reminders with", async () => {
  // `senderName()` turns this into the "from" both messages print. A test
  // signed with the legal entity name while the real reminder is signed with
  // the trading name would be testing the wrong message, and the sweep reads
  // it as `identity?.name ?? null`.
  assert.equal(await testReminder.reminderMspName(), "Northwind Managed IT");
  const { composed } = await draft();
  assert.ok(composed.ok);
  assert.match(composed.message.text, /Northwind Managed IT sent you an updated/);
});
