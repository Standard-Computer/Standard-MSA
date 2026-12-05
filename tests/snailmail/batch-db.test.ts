// The Snail Mail batch against a real database (SHA-6061 / GH #54 § B2).
//
// The classification MATRIX lives in tests/snailmail/preflight.test.ts over
// pure fixtures; what is pinned here is the half only a database can prove:
//   - dedupe by recipient — three selected sends for one person, one letter;
//   - the candidate sends are the RECIPIENT'S on the chosen agreement, not
//     the selection's rows;
//   - voided-to-new-send: the new send is minted on the current version
//     with origin "snail-mail" and a LIVE link, the old voided send is
//     untouched, and the letter carries the NEW link;
//   - per-recipient failure isolation — one Stannp refusal, the rest post;
//   - the cap bounds posts, reports the overflow, spends nothing for it;
//   - a TEST batch creates no send and writes no SendEvent of any type.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha6061-batch-"));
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
let batch: typeof import("../../src/lib/snailmail/batch");

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  integration = await import("../../src/lib/secrets/integration");
  sends = await import("../../src/lib/sends/sends");
  batch = await import("../../src/lib/snailmail/batch");
});

let documentId = 0;
let v1Id = 0;
let v2Id = 0;

beforeEach(async () => {
  await prisma.snailMailLetter.deleteMany();
  await prisma.sendEvent.deleteMany();
  await prisma.acceptanceRecord.deleteMany();
  await prisma.send.deleteMany();
  await prisma.recipient.deleteMany();
  await prisma.legalDocumentVersion.deleteMany();
  await prisma.legalDocument.deleteMany();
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
  const v1 = await prisma.legalDocumentVersion.create({
    data: {
      documentId: doc.id,
      version: 1,
      bodyMarkdown: "v1",
      variablesJson: "{}",
      publishedAt: new Date("2026-11-01T00:00:00.000Z"),
    },
  });
  v1Id = v1.id;
  const v2 = await prisma.legalDocumentVersion.create({
    data: {
      documentId: doc.id,
      version: 2,
      bodyMarkdown: "v2",
      variablesJson: "{}",
      publishedAt: new Date("2026-12-01T00:00:00.000Z"),
    },
  });
  v2Id = v2.id;
});

after(async () => {
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

function mailable(email: string, name: string) {
  return {
    email,
    fullName: name,
    addressLine1: "100 Main St",
    city: "Lincoln",
    postalCode: "68502",
  };
}

async function sendFor(email: string, name: string, versionId = v2Id): Promise<number> {
  const { send } = await sends.createSend(versionId, mailable(email, name), "operator");
  return send.id;
}

/** A scripted fetch; every reply after the script repeats the last one. */
function stubFetch(replies: ReadonlyArray<{ status: number; body: string }>) {
  const calls: { url: string; body?: string }[] = [];
  let i = 0;
  const fetchImpl = (url: string, init: { body?: string }) => {
    calls.push({ url, ...(init.body === undefined ? {} : { body: init.body }) });
    const reply = replies[Math.min(i, replies.length - 1)];
    i += 1;
    return Promise.resolve({ status: reply.status, text: () => Promise.resolve(reply.body) });
  };
  return { fetchImpl: fetchImpl as never, calls };
}

let nextStannpId = 100000;
function okBody(): { status: number; body: string } {
  nextStannpId += 1;
  return {
    status: 200,
    body: JSON.stringify({
      success: true,
      data: { id: nextStannpId, status: "received", cost: "1.15" },
    }),
  };
}

const REFUSAL = {
  status: 400,
  body: JSON.stringify({ success: false, error: "Template not found" }),
};

// ── Dedupe ──────────────────────────────────────────────────────────────────

test("three selected sends for one person produce ONE letter, on the usable send", async () => {
  const a = await sendFor("maria@client.example", "Maria Reyes");
  const b = await sendFor("maria@client.example", "Maria Reyes");
  const c = await sendFor("maria@client.example", "Maria Reyes");
  const { fetchImpl, calls } = stubFetch([okBody()]);

  const result = await batch.runSnailMailBatch([a, b, c], documentId, TEMPLATE_ID, {
    test: false,
    stannp: { fetchImpl },
  });
  assert.equal(result.posted, 1);
  assert.equal(calls.length, 1, "one person, one letter, one network call");
  assert.equal(await prisma.snailMailLetter.count(), 1);
});

test("the letter can ride a send that was NOT selected, when it is the usable one", async () => {
  // Recipient's current-version send exists, but the operator selected only
  // their old v1 send (not voided — the document is still in force).
  const oldSend = await sendFor("maria@client.example", "Maria Reyes", v1Id);
  const currentSend = await sendFor("maria@client.example", "Maria Reyes", v2Id);
  const { fetchImpl } = stubFetch([okBody()]);

  const result = await batch.runSnailMailBatch([oldSend], documentId, TEMPLATE_ID, {
    test: false,
    stannp: { fetchImpl },
  });
  assert.equal(result.posted, 1);
  const letter = await prisma.snailMailLetter.findFirstOrThrow();
  assert.equal(letter.sendId, currentSend, "the engine picked the current-version send");
});

// ── Voided-to-new-send ─────────────────────────────────────────────────────

test("a superseded recipient gets a NEW send (origin snail-mail) carrying a live link; the voided send is untouched", async () => {
  // Their only send is on a retired sibling document — voided link.
  const retired = await prisma.legalDocument.create({
    data: {
      slug: "msa-old",
      title: "Old MSA",
      kind: "msa",
      retiredAt: new Date("2026-11-20T00:00:00.000Z"),
    },
  });
  const retiredVersion = await prisma.legalDocumentVersion.create({
    data: {
      documentId: retired.id,
      version: 1,
      bodyMarkdown: "old",
      variablesJson: "{}",
      publishedAt: new Date("2026-10-01T00:00:00.000Z"),
    },
  });
  const voidedSend = await sendFor("maria@client.example", "Maria Reyes", retiredVersion.id);
  const voidedBefore = await prisma.send.findUniqueOrThrow({ where: { id: voidedSend } });

  const { fetchImpl, calls } = stubFetch([okBody()]);
  const result = await batch.runSnailMailBatch([voidedSend], documentId, TEMPLATE_ID, {
    test: false,
    stannp: { fetchImpl },
  });
  assert.equal(result.posted, 1, JSON.stringify(result.outcomes));

  const letter = await prisma.snailMailLetter.findFirstOrThrow();
  assert.notEqual(letter.sendId, voidedSend, "the letter rides the NEW send");
  const minted = await prisma.send.findUniqueOrThrow({ where: { id: letter.sendId } });
  assert.equal(minted.origin, "snail-mail");
  assert.equal(minted.documentVersionId, v2Id, "minted on the chosen agreement's current version");

  // The letter printed the NEW live link, never the voided one.
  const form = new URLSearchParams(calls[0].body ?? "");
  assert.equal(form.get("recipient[signing_url]"), `https://msa.example.com/msa/${minted.token}`);
  assert.notEqual(minted.token, voidedBefore.token);

  // The old send: same row, same trail, no letter.
  const voidedAfter = await prisma.send.findUniqueOrThrow({ where: { id: voidedSend } });
  assert.deepEqual(
    { status: voidedAfter.status, token: voidedAfter.token, versionId: voidedAfter.documentVersionId },
    { status: voidedBefore.status, token: voidedBefore.token, versionId: voidedBefore.documentVersionId },
  );
  assert.equal(await prisma.snailMailLetter.count({ where: { sendId: voidedSend } }), 0);
});

// ── Isolation ──────────────────────────────────────────────────────────────

test("one recipient's refusal does not stop the batch, and each outcome is independent", async () => {
  const a = await sendFor("a@client.example", "Ann A");
  const b = await sendFor("b@client.example", "Bob B");
  const c = await sendFor("c@client.example", "Cy C");
  // Second create refused; first and third succeed.
  const { fetchImpl } = stubFetch([okBody(), REFUSAL, okBody()]);

  const result = await batch.runSnailMailBatch([a, b, c], documentId, TEMPLATE_ID, {
    test: false,
    stannp: { fetchImpl },
  });
  assert.equal(result.posted, 2);
  assert.equal(result.failed, 1);
  const failed = result.outcomes.find((o) => o.disposition.kind === "failed");
  assert.equal(failed?.email, "b@client.example");
  assert.equal(await prisma.snailMailLetter.count(), 2, "the refusal released its claim");
});

test("a signed recipient is skipped and everyone else still posts", async () => {
  const signed = await sendFor("signed@client.example", "Sig Ned");
  await prisma.acceptanceRecord.create({
    data: { sendId: signed, acceptedAt: new Date("2026-12-02T00:00:00.000Z") },
  });
  const fresh = await sendFor("fresh@client.example", "Fre Sh");
  const { fetchImpl } = stubFetch([okBody()]);

  const result = await batch.runSnailMailBatch([signed, fresh], documentId, TEMPLATE_ID, {
    test: false,
    stannp: { fetchImpl },
  });
  assert.equal(result.posted, 1);
  assert.equal(result.skipped, 1);
  const skip = result.outcomes.find((o) => o.disposition.kind === "skipped");
  assert.equal(skip?.email, "signed@client.example");
  assert.equal(
    skip?.disposition.kind === "skipped" ? skip.disposition.reason : "",
    "already_signed",
  );
});

// ── The cap ────────────────────────────────────────────────────────────────

test("the cap bounds POSTS; the overflow is reported, not silently dropped", async () => {
  const a = await sendFor("a@client.example", "Ann A");
  const b = await sendFor("b@client.example", "Bob B");
  const c = await sendFor("c@client.example", "Cy C");
  const { fetchImpl, calls } = stubFetch([okBody()]);

  const result = await batch.runSnailMailBatch([a, b, c], documentId, TEMPLATE_ID, {
    test: false,
    cap: 1,
    stannp: { fetchImpl },
  });
  assert.equal(result.posted, 1);
  assert.equal(result.capHit, true);
  assert.equal(calls.length, 1, "nothing past the cap reached the network");
  assert.equal(
    result.outcomes.filter((o) => o.disposition.kind === "over_cap").length,
    2,
    "the rows past the cap are visible in the report",
  );
  assert.equal(await prisma.snailMailLetter.count(), 1, "and nothing was claimed for them");
});

test("the cap counts CLAIMS that may have cost money: an unknown outcome spends a slot", async () => {
  // Part B reviewer finding #3, fixed in SHA-6073: a create whose answer
  // never came back may have been printed and charged, so it must count
  // toward the cap exactly as a confirmed post does — otherwise a run of
  // timeouts posts (and pays) past the bound the operator confirmed.
  const a = await sendFor("a@client.example", "Ann A");
  const b = await sendFor("b@client.example", "Bob B");

  // The first create HANGS until the real deadline fires (the stannp.ts
  // header explains why a faked abort would test the wrong branch); the
  // batch never reaches a second call, so one scripted reply is the script.
  const calls: string[] = [];
  const fetchImpl = ((
    url: string,
    init: { signal?: AbortSignal },
  ) => {
    calls.push(url);
    return new Promise<never>((_resolve, reject) => {
      init.signal?.addEventListener(
        "abort",
        () => reject(new Error("The operation was aborted.")),
        { once: true },
      );
    });
  }) as never;

  const result = await batch.runSnailMailBatch([a, b], documentId, TEMPLATE_ID, {
    test: false,
    cap: 1,
    stannp: { fetchImpl, timeoutMs: 25 },
  });

  assert.equal(result.posted, 0);
  assert.equal(
    result.outcomes.filter(
      (o) => o.disposition.kind === "failed" && o.disposition.failureKind === "unknown",
    ).length,
    1,
  );
  assert.equal(
    result.outcomes.filter((o) => o.disposition.kind === "over_cap").length,
    1,
    "the unknown outcome spent the only slot — the second recipient is over the cap",
  );
  assert.equal(result.capHit, true);
  assert.equal(calls.length, 1, "nothing past the spent cap reached the network");
  assert.equal(
    await prisma.snailMailLetter.count(),
    1,
    "exactly the kept unknown claim — no claim was written for the over-cap row",
  );
});

// ── Test mode ──────────────────────────────────────────────────────────────

test("a TEST batch posts test letters, creates no send, and writes no SendEvent at all", async () => {
  const a = await sendFor("a@client.example", "Ann A");
  // A recipient who would need a new send in live mode: never sent this doc.
  await prisma.recipient.create({ data: mailable("new@client.example", "New Person") });
  const other = await prisma.legalDocument.create({
    data: { slug: "baa", title: "BAA", kind: "baa" },
  });
  const otherVersion = await prisma.legalDocumentVersion.create({
    data: {
      documentId: other.id,
      version: 1,
      bodyMarkdown: "x",
      variablesJson: "{}",
      publishedAt: new Date("2026-11-01T00:00:00.000Z"),
    },
  });
  const otherSend = await sends.createSend(
    otherVersion.id,
    mailable("new@client.example", "New Person"),
    "operator",
  );

  const sendsBefore = await prisma.send.count();
  const eventsBefore = await prisma.sendEvent.count();
  const { fetchImpl, calls } = stubFetch([
    {
      status: 200,
      body: JSON.stringify({
        success: true,
        data: { id: 555, status: "test", pdf: "https://stannp.example/sample.pdf" },
      }),
    },
  ]);

  const result = await batch.runSnailMailBatch(
    [a, otherSend.send.id],
    documentId,
    TEMPLATE_ID,
    { test: true, stannp: { fetchImpl } },
  );
  assert.equal(result.posted, 1, JSON.stringify(result.outcomes));
  assert.equal(
    result.outcomes.find((o) => o.email === "new@client.example")?.disposition.kind,
    "needs_new_send",
    "a test batch REPORTS the new-send recipient instead of minting a send",
  );

  const form = new URLSearchParams(calls[0].body ?? "");
  assert.equal(form.get("test"), "true");
  assert.equal(await prisma.send.count(), sendsBefore, "no send minted in test mode");
  assert.equal(await prisma.sendEvent.count(), eventsBefore, "no SendEvent of ANY type");
  const rows = await prisma.snailMailLetter.findMany();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].testMode, true);
  assert.equal(rows[0].liveMailRound, null);
});

// ── The plan is a read ─────────────────────────────────────────────────────

test("planSnailMailBatch writes nothing and classifies without posting", async () => {
  const a = await sendFor("a@client.example", "Ann A");
  const lettersBefore = await prisma.snailMailLetter.count();
  const plan = await batch.planSnailMailBatch([a], documentId, TEMPLATE_ID);
  assert.equal(plan.letters.length, 1);
  assert.deepEqual(plan.letters[0].item, {
    recipientId: plan.letters[0].recipientId,
    action: "use-send",
    sendId: a,
  });
  assert.equal(plan.currentVersion, 2);
  assert.equal(await prisma.snailMailLetter.count(), lettersBefore);
});
