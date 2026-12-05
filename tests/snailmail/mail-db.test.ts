// The single posting path, against a real database and a mocked Stannp
// (SHA-6061 / GH #54 § B1/B3/B4).
//
// What is pinned here, in the card's own order:
//   - test mode writes the row (testMode=true, liveMailRound NULL) and NO
//     SendEvent OF ANY TYPE — asserted as an absence over the whole trail;
//   - a live letter appends letter_created with ids only, and Send.status
//     does not move — asserted both ways;
//   - the double-post guard is the UNIQUE INDEX: second live run refused
//     without a network call, explicit Mail again succeeds at round 2,
//     test rows repeat freely — all three polarities, both directions;
//   - a createLetter timeout is the UNKNOWN outcome: one fetch call ever
//     (no retry), the row kept and marked, and the kept claim still
//     refuses a hopeful re-run;
//   - a DEFINITE refusal releases the claim, so fixing the problem makes
//     the same send mailable again;
//   - a voided link is never printed — refused before any claim or call;
//   - the payload carries the documented recipient[...] names, the key
//     travels in the header and never the URL, and no address reaches any
//     SendEvent, lastError or webhook row.
//
// NO REAL KEY — the fixture key is an obvious fake, and the HTTP layer is
// the same scripted stub stannp-db.test.ts uses.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha6061-mail-"));
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = "https://msa.example.com";
delete process.env.STANNP_API_KEY;
delete process.env.APP_ENCRYPTION_KEY;
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

const FAKE_KEY = "stannp-test-key-0000-not-real-abcd";
const TEMPLATE_ID = 4242;

let prisma: typeof import("../../src/lib/db").prisma;
let integration: typeof import("../../src/lib/secrets/integration");
let sends: typeof import("../../src/lib/sends/sends");
let mail: typeof import("../../src/lib/snailmail/mail");
let stannp: typeof import("../../src/lib/snailmail/stannp");
let snailSettings: typeof import("../../src/lib/snailmail/settings");

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  integration = await import("../../src/lib/secrets/integration");
  sends = await import("../../src/lib/sends/sends");
  mail = await import("../../src/lib/snailmail/mail");
  stannp = await import("../../src/lib/snailmail/stannp");
  snailSettings = await import("../../src/lib/snailmail/settings");
});

let versionId = 0;
let documentId = 0;

beforeEach(async () => {
  await prisma.snailMailLetter.deleteMany();
  await prisma.webhookDelivery.deleteMany();
  await prisma.webhook.deleteMany();
  await prisma.sendEvent.deleteMany();
  await prisma.acceptanceRecord.deleteMany();
  await prisma.send.deleteMany();
  await prisma.recipient.deleteMany();
  await prisma.legalDocumentVersion.deleteMany();
  await prisma.legalDocument.deleteMany();
  await prisma.stannpSettings.deleteMany();
  await prisma.mspIdentity.deleteMany();
  await prisma.integrationCredentialAudit.deleteMany();
  await prisma.integrationCredential.deleteMany();
  await prisma.appEncryptionKey.deleteMany();
  delete process.env.STANNP_API_KEY;
  delete process.env.APP_ENCRYPTION_KEY;
  await integration.storeIntegrationCredential("stannp", FAKE_KEY);

  const doc = await prisma.legalDocument.create({
    data: { slug: "msa", title: "Master Services Agreement", kind: "msa" },
  });
  documentId = doc.id;
  const version = await prisma.legalDocumentVersion.create({
    data: {
      documentId: doc.id,
      version: 2,
      bodyMarkdown: "## 1. Parties",
      variablesJson: "{}",
      publishedAt: new Date("2026-12-01T00:00:00.000Z"),
    },
  });
  versionId = version.id;
});

after(async () => {
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

const RECIPIENT = {
  email: "maria@client.example",
  fullName: "Maria Reyes",
  companyName: "Reyes Dental",
  addressLine1: "100 Main St",
  addressLine2: "Suite 4",
  city: "Lincoln",
  state: "NE",
  postalCode: "68502",
  country: "US",
};

async function newSend(): Promise<{ id: number; token: string }> {
  const { send } = await sends.createSend(versionId, RECIPIENT, "operator");
  return { id: send.id, token: send.token };
}

interface Call {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
}

/** The scripted fetch from stannp-db.test.ts: replies consumed in order,
 *  "hang" never answers so the client's real deadline ends it. */
function stubFetch(replies: ReadonlyArray<{ status: number; body: string } | Error | "hang">) {
  const calls: Call[] = [];
  let i = 0;
  const fetchImpl = (
    url: string,
    init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
  ) => {
    calls.push({
      url,
      method: init.method,
      headers: init.headers,
      ...(init.body === undefined ? {} : { body: init.body }),
    });
    const reply = replies[i] ?? replies[replies.length - 1];
    i += 1;
    if (reply === "hang") {
      return new Promise<never>((_resolve, reject) => {
        init.signal?.addEventListener(
          "abort",
          () => reject(new Error("The operation was aborted.")),
          { once: true },
        );
      });
    }
    if (reply instanceof Error) return Promise.reject(reply);
    return Promise.resolve({ status: reply.status, text: () => Promise.resolve(reply.body) });
  };
  return { fetchImpl: fetchImpl as never, calls };
}

const SHORT_TIMEOUT_MS = 25;

function createdLetterBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    success: true,
    data: { id: 987654, status: "received", cost: 1.15, ...overrides },
  });
}

/** Every event on a send, oldest first. */
async function trail(sendId: number) {
  return prisma.sendEvent.findMany({ where: { sendId }, orderBy: { occurredAt: "asc" } });
}

// ── Test mode ───────────────────────────────────────────────────────────────

test("test mode: the row is written (testMode, NULL round) and NO SendEvent of any type", async () => {
  const send = await newSend();
  const eventsBefore = await trail(send.id);
  const { fetchImpl, calls } = stubFetch([
    { status: 200, body: createdLetterBody({ status: "test", pdf: "https://stannp.example/sample.pdf" }) },
  ]);

  const outcome = await mail.mailLetterForSend(send.id, TEMPLATE_ID, {
    test: true,
    stannp: { fetchImpl },
  });
  assert.ok(outcome.ok, outcome.ok ? "" : outcome.message);
  assert.equal(outcome.testMode, true);
  assert.equal(outcome.pdfUrl, "https://stannp.example/sample.pdf");

  const rows = await prisma.snailMailLetter.findMany();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].testMode, true);
  assert.equal(rows[0].liveMailRound, null, "a test row carries NULL, Part A's shape");
  assert.equal(rows[0].stannpLetterId, "987654");
  assert.equal(rows[0].cost, "1.15");

  // The absence, not just the presence: the WHOLE trail is unchanged, so a
  // test run can never reach the funnel, filters, reminders or webhooks.
  const eventsAfter = await trail(send.id);
  assert.deepEqual(
    eventsAfter.map((e) => e.id),
    eventsBefore.map((e) => e.id),
    "test mode must write no SendEvent of any type",
  );
  assert.equal(await prisma.webhookDelivery.count(), 0);

  // And the request really was a test: Stannp's own switch on the wire.
  const form = new URLSearchParams(calls[0].body ?? "");
  assert.equal(form.get("test"), "true");
});

test("test mode repeats freely: a second test batch is not a double post", async () => {
  const send = await newSend();
  const { fetchImpl } = stubFetch([
    { status: 200, body: createdLetterBody({ status: "test" }) },
  ]);
  const first = await mail.mailLetterForSend(send.id, TEMPLATE_ID, { test: true, stannp: { fetchImpl } });
  const second = await mail.mailLetterForSend(send.id, TEMPLATE_ID, { test: true, stannp: { fetchImpl } });
  assert.ok(first.ok);
  assert.ok(second.ok, "SQLite treats NULLs as distinct: test rows never collide");
  assert.equal(await prisma.snailMailLetter.count({ where: { testMode: true } }), 2);
});

// ── Live mode: the event, the status, the payload ──────────────────────────

test("live: letter_created appended with ids only; Send.status and sentAt unchanged", async () => {
  const send = await newSend();
  const before = await prisma.send.findUniqueOrThrow({ where: { id: send.id } });
  const { fetchImpl, calls } = stubFetch([{ status: 200, body: createdLetterBody() }]);

  const outcome = await mail.mailLetterForSend(send.id, TEMPLATE_ID, {
    test: false,
    stannp: { fetchImpl },
  });
  assert.ok(outcome.ok, outcome.ok ? "" : outcome.message);

  const row = await prisma.snailMailLetter.findFirstOrThrow();
  assert.equal(row.testMode, false);
  assert.equal(row.liveMailRound, 1);
  assert.equal(row.stannpLetterId, "987654");
  assert.equal(row.status, "received");
  assert.equal(row.cost, "1.15");

  const events = await trail(send.id);
  const letterEvents = events.filter((e) => e.type === "letter_created");
  assert.equal(letterEvents.length, 1);
  // Ids and a status word ONLY — these three keys exactly, no address, no
  // payload, nothing to leak into the webhook that carries this meta.
  assert.deepEqual(JSON.parse(letterEvents[0].metaJson), {
    stannpLetterId: "987654",
    status: "received",
    templateId: TEMPLATE_ID,
  });

  const after = await prisma.send.findUniqueOrThrow({ where: { id: send.id } });
  assert.equal(after.status, before.status, "letter_created must not move Send.status");
  assert.equal(String(after.sentAt), String(before.sentAt), "and must not stamp sentAt");

  // The wire: form-encoded create, test=false, template, tags, the
  // documented recipient[...] names, and the recipient's own live link.
  assert.ok(calls[0].url.endsWith("/letters/create"));
  assert.ok(!calls[0].url.includes(FAKE_KEY), "the key never travels in the URL");
  assert.equal(calls[0].headers.Authorization, stannp.stannpAuthHeader(FAKE_KEY));
  const form = new URLSearchParams(calls[0].body ?? "");
  assert.equal(form.get("test"), "false");
  assert.equal(form.get("template"), String(TEMPLATE_ID));
  assert.equal(form.get("tags"), `standard-msa,send-${send.id}`);
  assert.equal(form.get("recipient[firstname]"), "Maria");
  assert.equal(form.get("recipient[lastname]"), "Reyes");
  assert.equal(form.get("recipient[company]"), "Reyes Dental");
  assert.equal(form.get("recipient[address1]"), "100 Main St");
  assert.equal(form.get("recipient[address2]"), "Suite 4");
  assert.equal(form.get("recipient[city]"), "Lincoln");
  assert.equal(form.get("recipient[zipcode]"), "68502");
  assert.equal(form.get("recipient[country]"), "US");
  assert.equal(form.get("recipient[signing_url]"), `https://msa.example.com/msa/${send.token}`);
  assert.equal(form.get("recipient[document_title]"), "Master Services Agreement");
  assert.equal(form.get("recipient[document_version]"), "2");
});

test("settings addons and tags ride along; blank settings send neither", async () => {
  await snailSettings.updateStannpSettings({ defaultAddons: "FIRST_CLASS", defaultTags: "q4" });
  const send = await newSend();
  const { fetchImpl, calls } = stubFetch([{ status: 200, body: createdLetterBody() }]);
  const outcome = await mail.mailLetterForSend(send.id, TEMPLATE_ID, {
    test: false,
    stannp: { fetchImpl },
  });
  assert.ok(outcome.ok);
  const form = new URLSearchParams(calls[0].body ?? "");
  assert.equal(form.get("addons"), "FIRST_CLASS");
  assert.equal(form.get("tags"), `standard-msa,send-${send.id},q4`);
});

// ── The double-post guard, all three polarities ────────────────────────────

test("a second live run is refused BY THE INDEX, before any network call", async () => {
  const send = await newSend();
  const { fetchImpl, calls } = stubFetch([{ status: 200, body: createdLetterBody() }]);
  const first = await mail.mailLetterForSend(send.id, TEMPLATE_ID, { test: false, stannp: { fetchImpl } });
  assert.ok(first.ok);
  assert.equal(calls.length, 1);

  const second = await mail.mailLetterForSend(send.id, TEMPLATE_ID, { test: false, stannp: { fetchImpl } });
  assert.ok(!second.ok);
  assert.equal(second.ok ? "" : second.kind, "already_mailed");
  assert.equal(calls.length, 1, "the refusal happened at the claim — Stannp was never asked");
  assert.equal(await prisma.snailMailLetter.count(), 1);
  assert.equal(
    (await trail(send.id)).filter((e) => e.type === "letter_created").length,
    1,
    "and no second letter_created exists",
  );
});

test("an explicit Mail again succeeds at round 2; a plain third run is still refused", async () => {
  const send = await newSend();
  const { fetchImpl } = stubFetch([
    { status: 200, body: createdLetterBody() },
    { status: 200, body: createdLetterBody({ id: 987655 }) },
  ]);
  const first = await mail.mailLetterForSend(send.id, TEMPLATE_ID, { test: false, stannp: { fetchImpl } });
  assert.ok(first.ok);
  const again = await mail.mailLetterForSend(send.id, TEMPLATE_ID, {
    test: false,
    mailAgain: true,
    stannp: { fetchImpl },
  });
  assert.ok(again.ok, again.ok ? "" : again.message);

  const rounds = (await prisma.snailMailLetter.findMany({ orderBy: { id: "asc" } })).map(
    (row) => row.liveMailRound,
  );
  assert.deepEqual(rounds, [1, 2]);

  const third = await mail.mailLetterForSend(send.id, TEMPLATE_ID, { test: false, stannp: { fetchImpl } });
  assert.ok(!third.ok);
  assert.equal(third.ok ? "" : third.kind, "already_mailed", "Mail again does not loosen round 1");
});

test("a different template is a different letter, not a double post", async () => {
  const send = await newSend();
  const { fetchImpl } = stubFetch([
    { status: 200, body: createdLetterBody() },
    { status: 200, body: createdLetterBody({ id: 987655 }) },
  ]);
  const msa = await mail.mailLetterForSend(send.id, TEMPLATE_ID, { test: false, stannp: { fetchImpl } });
  const other = await mail.mailLetterForSend(send.id, 9999, { test: false, stannp: { fetchImpl } });
  assert.ok(msa.ok);
  assert.ok(other.ok, "the guard is per (send, template)");
});

// ── The unknown outcome ────────────────────────────────────────────────────

test("a createLetter timeout is UNKNOWN: one call ever, row kept and marked, claim holds", async () => {
  const send = await newSend();
  const eventsBefore = await trail(send.id);
  const { fetchImpl, calls } = stubFetch(["hang"]);

  const outcome = await mail.mailLetterForSend(send.id, TEMPLATE_ID, {
    test: false,
    stannp: { fetchImpl, timeoutMs: SHORT_TIMEOUT_MS },
  });
  assert.ok(!outcome.ok);
  assert.equal(outcome.ok ? "" : outcome.kind, "unknown");
  assert.equal(calls.length, 1, "NEVER retried: a retry could post a second letter");

  const row = await prisma.snailMailLetter.findFirstOrThrow();
  assert.equal(row.status, "unknown");
  assert.equal(row.stannpLetterId, null);
  assert.equal(row.liveMailRound, 1, "the claim is kept — the letter MAY exist");
  assert.equal(row.lastError, stannp.STANNP_UNKNOWN_OUTCOME_MESSAGE);

  // No letter_created: we cannot record a letter nobody can show exists.
  assert.deepEqual(
    (await trail(send.id)).map((e) => e.id),
    eventsBefore.map((e) => e.id),
  );

  // The kept claim refuses a hopeful re-run — operator action, not retry.
  const rerun = await mail.mailLetterForSend(send.id, TEMPLATE_ID, { test: false, stannp: { fetchImpl } });
  assert.ok(!rerun.ok);
  assert.equal(rerun.ok ? "" : rerun.kind, "already_mailed");
  assert.equal(calls.length, 1, "and still no second network call");
});

// ── Definite failures release the claim ────────────────────────────────────

test("a refusal Stannp stated releases the claim; the fixed batch mails", async () => {
  const send = await newSend();
  const { fetchImpl, calls } = stubFetch([
    { status: 400, body: JSON.stringify({ success: false, error: "Template not found" }) },
    { status: 200, body: createdLetterBody() },
  ]);

  const failed = await mail.mailLetterForSend(send.id, TEMPLATE_ID, { test: false, stannp: { fetchImpl } });
  assert.ok(!failed.ok);
  assert.equal(failed.ok ? "" : failed.kind, "api");
  assert.equal(await prisma.snailMailLetter.count(), 0, "nothing exists at Stannp, so no row");

  const retried = await mail.mailLetterForSend(send.id, TEMPLATE_ID, { test: false, stannp: { fetchImpl } });
  assert.ok(retried.ok, "the released claim makes the send mailable once the problem is fixed");
  assert.equal(calls.length, 2);
});

test("an unconfigured key fails closed, releases the claim, and never calls out", async () => {
  await prisma.integrationCredential.deleteMany();
  const send = await newSend();
  const { fetchImpl, calls } = stubFetch([{ status: 200, body: createdLetterBody() }]);
  const outcome = await mail.mailLetterForSend(send.id, TEMPLATE_ID, { test: false, stannp: { fetchImpl } });
  assert.ok(!outcome.ok);
  assert.equal(outcome.ok ? "" : outcome.kind, "unconfigured");
  assert.equal(calls.length, 0);
  assert.equal(await prisma.snailMailLetter.count(), 0);
});

// ── The voided link ────────────────────────────────────────────────────────

test("a voided link is never printed: refused before any claim or network call", async () => {
  const send = await newSend();
  await prisma.legalDocument.update({
    where: { id: documentId },
    data: { retiredAt: new Date("2026-12-02T00:00:00.000Z") },
  });
  const { fetchImpl, calls } = stubFetch([{ status: 200, body: createdLetterBody() }]);
  const outcome = await mail.mailLetterForSend(send.id, TEMPLATE_ID, { test: false, stannp: { fetchImpl } });
  assert.ok(!outcome.ok);
  assert.equal(outcome.ok ? "" : outcome.kind, "voided_link");
  assert.equal(calls.length, 0);
  assert.equal(await prisma.snailMailLetter.count(), 0);
});

test("a missing send is a data refusal, not a throw", async () => {
  const outcome = await mail.mailLetterForSend(999999, TEMPLATE_ID, { test: false });
  assert.ok(!outcome.ok);
  assert.equal(outcome.ok ? "" : outcome.kind, "send_not_found");
});

// ── Privacy: no address anywhere it must not be ────────────────────────────

test("no address, payload or key in any event meta, lastError or webhook row", async () => {
  // A webhook subscription, so the letter_created delivery row exists to
  // be inspected rather than vacuously absent.
  await prisma.webhook.create({
    data: {
      url: "https://hooks.example.com/sink",
      secret: "whsec-not-real-0000",
      eventsJson: JSON.stringify(["send.letter_created"]),
    },
  });
  const send = await newSend();
  const hang = stubFetch(["hang"]);
  await mail.mailLetterForSend(send.id, TEMPLATE_ID, {
    test: false,
    stannp: { fetchImpl: hang.fetchImpl, timeoutMs: SHORT_TIMEOUT_MS },
  });
  const ok = stubFetch([{ status: 200, body: createdLetterBody() }]);
  const posted = await mail.mailLetterForSend(send.id, TEMPLATE_ID, {
    test: false,
    mailAgain: true,
    stannp: { fetchImpl: ok.fetchImpl },
  });
  assert.ok(posted.ok);

  const leaky = ["100 Main St", "Suite 4", "Lincoln", "68502", "maria@client.example", FAKE_KEY];
  for (const event of await trail(send.id)) {
    for (const needle of leaky) {
      assert.ok(
        !event.metaJson.includes(needle),
        `SendEvent ${event.type} meta leaks "${needle}"`,
      );
    }
  }
  for (const row of await prisma.snailMailLetter.findMany()) {
    for (const needle of leaky) {
      assert.ok(!(row.lastError ?? "").includes(needle), `lastError leaks "${needle}"`);
    }
  }
  for (const delivery of await prisma.webhookDelivery.findMany()) {
    for (const needle of leaky) {
      assert.ok(!delivery.payloadJson.includes(needle), `webhook payload leaks "${needle}"`);
    }
  }
});
