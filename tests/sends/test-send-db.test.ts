// SHA-5959 / GH #51 §2: the test send, against a real database and through
// the real server action.
//
// What this file is for, and what tests/sends/test-send.test.ts is not: the
// pure file proves the COMPOSER never emits the live link. This one proves
// the PERSISTED consequences — read back off the rows, not off the call site,
// which is what #51 asks for ("Assert that too, from the persisted
// EmailOutbound row, not from the call site").
//
// Three independent isolation claims, each read from the database:
//
//   1. the outbound row carries NO `ref.sendId`, so `projectDeliverySignals`
//      has no join to attribute a test open or click through. Asserted
//      against its own discriminator: a REAL dispatch's row for the same send
//      does carry it, so "refJson is {}" is a fact about the test send and
//      not about how the fixture was built.
//   2. no `SendEvent` lands on the real send, and its status and timestamps
//      are byte-for-byte unchanged — the same assertion shape
//      preview-db.test.ts makes about a render.
//   3. the stored body carries the preview URL and not the token, read from
//      `bodyText`/`bodyHtml` after the send.
//
// Delivery goes to an in-process SMTP SINK on loopback, not to a stub of our
// own code and not to a real provider. Two reasons it is worth the forty
// lines: the success path then produces a genuine `ok` redirect, a genuine
// `status: "sent"` row and a genuine `sent` delivery event — which is what
// lets the "a test open is never projected" test below run the real
// projection over a real signal — and nothing can leave the box, because the
// only listener is 127.0.0.1. The sink is the one in
// tests/email/smtp-live.test.ts, trimmed to what this file needs.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { createServer, type Server, type Socket } from "node:net";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5959-test-send-"));
const OPERATOR_PASSWORD = "not-a-real-operator-password-0000";
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = "https://msa.example.test";
process.env.OPERATOR_PASSWORD = OPERATOR_PASSWORD;
// Set here rather than per test because the action re-checks
// `getEmailConfig()` and every test below needs it configured — the ONE test
// that needs it unconfigured clears it itself. SMTP_PORT is filled in by
// before(), once the sink is listening.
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

let prisma: typeof import("../../src/lib/db").prisma;
let sends: typeof import("../../src/lib/sends/sends");
let msaEmail: typeof import("../../src/lib/sends/msaEmail");
let testSend: typeof import("../../src/lib/sends/testSend");
let actions: typeof import("../../src/app/sends/actions");

let msaVersionId = 0;
let addendumVersionId = 0;
let addendumDocId = 0;

before(async () => {
  sink = await startSmtpSink();
  process.env.SMTP_PORT = String(sink.port);
  prisma = (await import("../../src/lib/db")).prisma;
  sends = await import("../../src/lib/sends/sends");
  msaEmail = await import("../../src/lib/sends/msaEmail");
  testSend = await import("../../src/lib/sends/testSend");
  actions = await import("../../src/app/sends/actions");

  const { mintSession } = await import("../../src/lib/auth/session");
  sessionCookie = await mintSession(OPERATOR_PASSWORD);
});

beforeEach(async () => {
  await prisma.emailDeliveryEvent.deleteMany();
  await prisma.emailOutbound.deleteMany();
  await prisma.acceptanceRecord.deleteMany();
  await prisma.sendEvent.deleteMany();
  await prisma.send.deleteMany();
  await prisma.recipient.deleteMany();
  await prisma.legalDocumentVersion.deleteMany();
  await prisma.legalDocument.deleteMany();
  await prisma.mspIdentity.deleteMany();

  await prisma.mspIdentity.create({
    data: { name: "Standard Computer", email: "ops@example.test" },
  });
  const msa = await prisma.legalDocument.create({
    data: {
      slug: "msa",
      title: "Managed Services Agreement",
      kind: "msa",
      versions: {
        create: {
          version: 1,
          bodyMarkdown: "## 1. Parties\n\nBetween {{msp_name}} and {{client_name}}.",
          publishedAt: new Date("2026-11-01T00:00:00Z"),
          publicId: "msa-v1-20261101",
        },
      },
    },
    include: { versions: true },
  });
  msaVersionId = msa.versions[0].id;

  const addendum = await prisma.legalDocument.create({
    data: {
      slug: "security-addendum",
      title: "Security Addendum",
      kind: "addendum",
      versions: {
        create: {
          version: 1,
          bodyMarkdown: "## 1. Scope\n\nSecurity obligations apply.",
          publishedAt: new Date("2026-11-02T00:00:00Z"),
          publicId: "security-addendum-v1-20261102",
        },
      },
    },
    include: { versions: true },
  });
  addendumDocId = addendum.id;
  addendumVersionId = addendum.versions[0].id;
});

after(async () => {
  await prisma.$disconnect();
  await sink.close();
  rmSync(dbDir, { recursive: true, force: true });
});

async function seed(email: string, versionId?: number) {
  const { send } = await sends.createSend(
    versionId ?? msaVersionId,
    { email, fullName: "Dana Reyes", companyName: "Acme Robotics" },
    "operator",
  );
  return send;
}

/** Everything about a send that a write would change. */
async function trailOf(id: number) {
  const send = await prisma.send.findUniqueOrThrow({
    where: { id },
    select: { status: true, sentAt: true, acceptedAt: true },
  });
  const events = await prisma.sendEvent.findMany({
    where: { sendId: id },
    orderBy: { id: "asc" },
    select: { id: true, type: true, occurredAt: true },
  });
  return { send, events, acceptances: await prisma.acceptanceRecord.count({ where: { sendId: id } }) };
}

/**
 * Drive `testSendAction`, which redirects — so the redirect IS the result.
 * Returns the parsed `?ok=&msg=` it threw with.
 */
async function runAction(fields: Record<string, string>): Promise<{
  path: string;
  ok: boolean;
  message: string;
}> {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  try {
    await actions.testSendAction(form);
  } catch (thrown) {
    // The destination is on the thrown error's `digest`, not its message —
    // `NEXT_REDIRECT;<kind>;<url>;<status>;`. Same parse as
    // tests/sends/send-now-db.test.ts.
    const digest = (thrown as { digest?: unknown } | null)?.digest;
    assert.equal(typeof digest, "string", `the action did not redirect: ${String(thrown)}`);
    const parts = String(digest).split(";");
    assert.equal(parts[0], "NEXT_REDIRECT");
    const url = new URL(parts[2] ?? "", "https://msa.example.test");
    return {
      path: url.pathname,
      ok: url.searchParams.get("ok") === "1",
      message: url.searchParams.get("msg") ?? "",
    };
  }
  throw new Error("testSendAction returned without redirecting");
}

/** The one test-send outbound row. */
async function testOutbound() {
  const rows = await prisma.emailOutbound.findMany({
    where: { kind: testSend.TEST_SEND_EMAIL_KIND },
  });
  assert.equal(rows.length, 1, `expected exactly one test-send row, found ${rows.length}`);
  return rows[0];
}

// ── 1. No ref.sendId on the persisted row ───────────────────────────────────

test("the test send's outbound row carries no sendId ref — and a real one does", async () => {
  const send = await seed("dana@example.test");
  const result = await runAction({ sendId: String(send.id), testTo: "ops@example.test" });
  assert.equal(result.ok, true, `the test send was refused: ${result.message}`);

  const row = await testOutbound();
  assert.equal(row.refJson, "{}", "the test send's row carries a ref");
  const { refSendId } = await import("../../src/lib/sends/projection");
  assert.equal(refSendId(row.refJson), null, "the projection can join this row to a send");
  // No click wrapper either: `trackLinks` would rewrite the preview URL into
  // /api/email/click/<outboundId>/0, an unauthenticated redirect for whoever
  // holds the test email, and would record a click on a message no customer
  // ever saw.
  assert.equal(row.linksJson, "[]", "the test send click-wrapped its links");

  // THE DISCRIMINATOR. A real dispatch of the same send writes a row that
  // DOES carry the ref, so the assertions above are about the test send and
  // not about `refJson` being empty for every row this app writes.
  const full = await sends.sendById(send.id);
  assert.ok(full);
  await msaEmail.dispatchSend(full, "Standard Computer");
  const real = await prisma.emailOutbound.findFirstOrThrow({ where: { kind: "send" } });
  assert.equal(refSendId(real.refJson), send.id, "a real dispatch stopped carrying its ref");
  assert.notEqual(real.linksJson, "[]", "a real dispatch stopped click-wrapping its link");
});

test("the test send's kind is distinct from both `send` and Settings → Email's `test`", async () => {
  // Three kinds, three questions. The rate limit counts only `test-send`, so
  // reusing `test` would make a provider-verification mail burn a test-send
  // allowance, and reusing `send` would hand the row straight to the
  // projection.
  const send = await seed("dana@example.test");
  await runAction({ sendId: String(send.id), testTo: "ops@example.test" });
  const row = await testOutbound();
  assert.equal(row.kind, "test-send");
  assert.notEqual(row.kind, "send");
  assert.notEqual(row.kind, "test");

  const { sendTestEmail } = await import("../../src/lib/email/verify");
  await sendTestEmail("ops@example.test");
  const verify = await prisma.emailOutbound.findFirstOrThrow({ where: { kind: "test" } });
  assert.equal(verify.kind, "test", "Settings → Email's own kind moved");
  // And the limit still counts one, not two.
  assert.equal(await testSend.countTestSendsInWindow(), 1);
});

// ── 2. Nothing on the real send ─────────────────────────────────────────────

test("a test send records NOTHING against the real send", async () => {
  const send = await seed("dana@example.test");
  await sends.appendSendEvent(send.id, { type: "sent" });
  const before_ = await trailOf(send.id);

  await runAction({ sendId: String(send.id), testTo: "ops@example.test" });
  await runAction({ sendId: String(send.id), testTo: "ops@example.test" });

  assert.deepEqual(await trailOf(send.id), before_, "a test send wrote to the real send");
});

test("a test open can never be projected onto the real send", async () => {
  // Claim 1's consequence, executed rather than reasoned about: give the test
  // send's own outbound row an `opened` delivery event and run the projection
  // over the real send. Nothing may land.
  //
  // It exercises BOTH defences at once, and the KIND is the one that is
  // load-bearing here: `projectUnguarded` narrows to `kind: SEND_EMAIL_KIND`
  // before it looks at `refJson`, so measured by mutation, adding
  // `ref: { sendId }` alone leaves this test green (the missing `ref` is
  // pinned by the test above instead) while flipping the kind to `"send"`
  // reds it. That is the point of having two: either one alone would hold.
  const send = await seed("dana@example.test");
  await runAction({ sendId: String(send.id), testTo: "ops@example.test" });
  const row = await testOutbound();
  await prisma.emailDeliveryEvent.create({
    data: { outboundId: row.id, type: "opened", source: "pixel" },
  });

  const full = await sends.sendById(send.id);
  assert.ok(full);
  const { projectDeliverySignals } = await import("../../src/lib/sends/projection");
  assert.equal(await projectDeliverySignals(full), 0, "the test's open was projected");
  assert.equal(await prisma.sendEvent.count({ where: { sendId: send.id, type: "opened" } }), 0);

  // Non-vacuity: the identical delivery event on a row that DOES carry the
  // ref projects. So the zero above is the missing ref, not a broken fixture.
  const dispatched = await msaEmail.dispatchSend(full, "Standard Computer");
  assert.equal(dispatched.ok, true, "the real dispatch must reach the sink");
  const real = await prisma.emailOutbound.findFirstOrThrow({ where: { kind: "send" } });
  await prisma.emailDeliveryEvent.create({
    data: { outboundId: real.id, type: "opened", source: "pixel" },
  });
  const again = await sends.sendById(send.id);
  assert.ok(again);
  assert.ok((await projectDeliverySignals(again)) > 0, "a real row's open stopped projecting");
  assert.equal(await prisma.sendEvent.count({ where: { sendId: send.id, type: "opened" } }), 1);
});

// ── 3. The stored body ──────────────────────────────────────────────────────

test("the stored body carries the preview link and not the recipient's token", async () => {
  const send = await seed("dana@example.test");
  await runAction({ sendId: String(send.id), testTo: "ops@example.test" });
  const row = await testOutbound();

  assert.match(row.subject, /^\[TEST\] /);
  assert.ok(row.bodyText.includes(`https://msa.example.test/sends/${send.id}/preview`));
  assert.ok(row.bodyHtml?.includes(`https://msa.example.test/sends/${send.id}/preview`));
  // THE blocking defect #51 names, asserted against what was persisted.
  assert.ok(!row.subject.includes(send.token), "the subject carries the live token");
  assert.ok(!row.bodyText.includes(send.token), "the stored text carries the live token");
  assert.ok(!(row.bodyHtml ?? "").includes(send.token), "the stored html carries the live token");
  assert.ok(!row.bodyText.includes("/msa/"), "the stored text carries a recipient-facing URL");

  // Non-vacuity: a REAL dispatch's stored body does carry both, so these are
  // facts about the test send.
  const full = await sends.sendById(send.id);
  assert.ok(full);
  await msaEmail.dispatchSend(full, "Standard Computer");
  const real = await prisma.emailOutbound.findFirstOrThrow({ where: { kind: "send" } });
  assert.ok(real.bodyText.includes(send.token), "the real email stopped carrying the link");
});

test("the test goes to the typed address, never to the send's recipient", async () => {
  const send = await seed("dana@example.test");
  await runAction({ sendId: String(send.id), testTo: "ops@example.test" });
  const row = await testOutbound();
  assert.equal(row.toAddress, "ops@example.test");
  assert.notEqual(row.toAddress, "dana@example.test");
  assert.equal(
    await prisma.emailOutbound.count({ where: { toAddress: "dana@example.test" } }),
    0,
    "the recipient was mailed",
  );
});

// ── Refusals ────────────────────────────────────────────────────────────────

test("an EMPTY address is refused, and never falls back to the stored one", async () => {
  // The relay guard. The MSP notification address prefills the form, and an
  // operator who clears the box means "not that one" — a fallback would mail
  // somewhere they did not ask for. The row below proves nothing was mailed
  // even though a perfectly good stored address was sitting right there.
  const send = await seed("dana@example.test");
  const identity = await prisma.mspIdentity.findFirstOrThrow();
  assert.equal(identity.email, "ops@example.test", "the fixture must HAVE a stored address");

  for (const typed of ["", "   "]) {
    const result = await runAction({ sendId: String(send.id), testTo: typed });
    assert.equal(result.ok, false, `“${typed}” was accepted as an address`);
    assert.match(result.message, /Type the address to send the test to/);
    assert.match(result.message, /never falls back to a stored one/);
  }
  // And with the field absent entirely, which is what a hand-made post does.
  const absent = await runAction({ sendId: String(send.id) });
  assert.equal(absent.ok, false);
  assert.equal(await prisma.emailOutbound.count(), 0, "a refused test send mailed something");
});

test("a malformed address is refused by the existing shape check", async () => {
  const send = await seed("dana@example.test");
  for (const typed of ["ops", "ops@", "@example.test", "ops@example", "a b@example.test"]) {
    const result = await runAction({ sendId: String(send.id), testTo: typed });
    assert.equal(result.ok, false, `“${typed}” was accepted`);
    assert.match(result.message, /is not a valid email address/);
  }
  assert.equal(await prisma.emailOutbound.count(), 0);

  // The same predicate the form validates with, not a second regex.
  const { isEmailShape } = await import("../../src/lib/email/address");
  assert.equal(isEmailShape("ops@example"), false);
  assert.equal(isEmailShape("ops@example.test"), true);
});

test("email unconfigured is refused IN THE ACTION, not only on the screen", async () => {
  // #51 §2.10: "Re-check it inside the action: a server action is a POST
  // endpoint on its page's path, and a screen that renders no button protects
  // nothing." This drives the action directly, exactly as that post would.
  const held = process.env.EMAIL_PROVIDER;
  delete process.env.EMAIL_PROVIDER;
  try {
    const send = await seed("dana@example.test");
    const result = await runAction({ sendId: String(send.id), testTo: "ops@example.test" });
    assert.equal(result.ok, false, "a test send went out with no provider configured");
    assert.match(result.message, /Nothing was sent\./);
    assert.match(result.message, /No email provider configured/);
    assert.equal(await prisma.emailOutbound.count(), 0);
  } finally {
    process.env.EMAIL_PROVIDER = held;
  }
});

test("the 11th test send in an hour is refused, and the 10th is not", async () => {
  // #51 §2.5, its own acceptance sentence: "A test plants 10 rows and asserts
  // the 11th refuses."
  const send = await seed("dana@example.test");
  for (let i = 0; i < 9; i += 1) {
    await prisma.emailOutbound.create({
      data: {
        toAddress: "ops@example.test",
        subject: `[TEST] planted ${i}`,
        bodyText: "planted",
        kind: "test-send",
        status: "sent",
      },
    });
  }
  // The tenth is a REAL one through the action, so the boundary is crossed by
  // the code under test rather than by the fixture.
  const tenth = await runAction({ sendId: String(send.id), testTo: "ops@example.test" });
  assert.equal(tenth.ok, true, `the 10th was refused: ${tenth.message}`);
  assert.equal(await testSend.countTestSendsInWindow(), 10);

  const eleventh = await runAction({ sendId: String(send.id), testTo: "ops@example.test" });
  assert.equal(eleventh.ok, false, "the 11th test send was allowed");
  assert.match(eleventh.message, /already sent 10 test emails in the last hour/);
  assert.equal(await testSend.countTestSendsInWindow(), 10, "the refused 11th still wrote a row");
});

test("the limit is counted from rows, so rows older than the window don't count", async () => {
  // Which is what makes it survive a restart — #51 forbids an in-memory
  // counter precisely because this app's deploy target restarts containers.
  const send = await seed("dana@example.test");
  const stale = new Date(Date.now() - 2 * 60 * 60 * 1000);
  for (let i = 0; i < 20; i += 1) {
    await prisma.emailOutbound.create({
      data: {
        toAddress: "ops@example.test",
        subject: `[TEST] stale ${i}`,
        bodyText: "stale",
        kind: "test-send",
        status: "sent",
        createdAt: stale,
      },
    });
  }
  assert.equal(await testSend.countTestSendsInWindow(), 0, "stale rows counted against the limit");
  const result = await runAction({ sendId: String(send.id), testTo: "ops@example.test" });
  assert.equal(result.ok, true, `20 two-hour-old rows blocked a test send: ${result.message}`);
});

test("an unknown or malformed send id is refused without mailing", async () => {
  for (const id of ["", "0", "-1", "abc", "1.5", "999999"]) {
    const result = await runAction({ sendId: id, testTo: "ops@example.test" });
    assert.equal(result.ok, false, `sendId=${id} was accepted`);
    assert.match(result.message, /Unknown send\./);
  }
  assert.equal(await prisma.emailOutbound.count(), 0);
});

test("the action is operator-gated: no session, no mail", async () => {
  const send = await seed("dana@example.test");
  const held = sessionCookie;
  sessionCookie = "";
  try {
    const result = await runAction({ sendId: String(send.id), testTo: "ops@example.test" });
    // requireOperator() redirects to the login screen, which returns to this
    // send's preview — so the redirect is the refusal, and it is NOT an
    // `?ok=` one.
    assert.equal(result.ok, false);
    assert.match(result.path, /^\/login$/);
    assert.equal(await prisma.emailOutbound.count(), 0, "an unauthenticated post mailed");
  } finally {
    sessionCookie = held;
  }
});

// ── Works for any send (#51 §2.9) ───────────────────────────────────────────

test("a SUPERSEDED send can still be tested, with the dead-link notice in it", async () => {
  const send = await seed("voided@example.test", addendumVersionId);
  await prisma.legalDocument.update({
    where: { id: addendumDocId },
    data: { retiredAt: new Date("2026-11-25T00:00:00Z") },
  });
  const result = await runAction({ sendId: String(send.id), testTo: "ops@example.test" });
  assert.equal(result.ok, true, `a superseded send's test was refused: ${result.message}`);
  const row = await testOutbound();
  assert.match(row.bodyText, /has been replaced and this signature link is no longer valid/);
  assert.ok(!row.bodyText.includes(send.token));

  // And the wording is the SHARED one, not a second spelling: compare it with
  // what the refusal helper produces for the same send.
  const full = await sends.sendById(send.id);
  assert.ok(full);
  const { supersededLinkRefusal } = await import("../../src/lib/sends/evidence");
  assert.ok(row.bodyText.includes(await supersededLinkRefusal(full)));
});

test("a SIGNED send can still be tested, and gains no second acceptance", async () => {
  const send = await seed("signed@example.test");
  await prisma.acceptanceRecord.create({
    data: {
      sendId: send.id,
      acceptedAt: new Date("2026-11-20T12:00:00Z"),
      acceptorName: "Dana Reyes",
    },
  });
  const before_ = await trailOf(send.id);
  const result = await runAction({ sendId: String(send.id), testTo: "ops@example.test" });
  assert.equal(result.ok, true, `a signed send's test was refused: ${result.message}`);
  assert.deepEqual(await trailOf(send.id), before_);
  assert.equal(await prisma.acceptanceRecord.count({ where: { sendId: send.id } }), 1);
  // A signed send's link is NOT void (they keep access to their own copy), so
  // no dead-link notice — which is the `isVoidedLink`-not-`isSupersededSend`
  // distinction, executed.
  const row = await testOutbound();
  assert.ok(!row.bodyText.includes("no longer valid"));
});

// ── What the operator is told ───────────────────────────────────────────────

test("a successful test redirects back to the preview, naming the subject", async () => {
  const send = await seed("dana@example.test");
  const result = await runAction({ sendId: String(send.id), testTo: "ops@example.test" });
  assert.equal(result.path, `/sends/${send.id}/preview`);
  assert.match(result.message, /^Test sent: “\[TEST\] Managed Services Agreement from Standard Computer”\./);
  assert.match(result.message, /nothing went to dana@example\.test/);
  // The subject quoted back is the one that was stored.
  const row = await testOutbound();
  assert.ok(result.message.includes(row.subject));
});
