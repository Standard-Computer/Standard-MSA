// The letter status sweep and its two doors (SHA-6061 / GH #54 § B5).
//
// Pinned here:
//   - a changed status updates the row and appends ONE letter_status; an
//     unchanged status appends NOTHING on the next tick (on change only);
//   - Send.status does not move for letter_status — asserted both ways;
//   - an UNRECOGNISED status string is not mistaken for final: still
//     polled on the next tick;
//   - a FINAL status is never polled at all, and neither are test rows or
//     unknown-outcome rows (no Stannp id);
//   - the per-tick cap bounds the polls and reports capHit;
//   - the cron door runs the SAME sweep behind cronGuard: no secret 503,
//     wrong secret 401, right secret runs and records the tick.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha6061-sweep-"));
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = "https://msa.example.com";
delete process.env.STANNP_API_KEY;
delete process.env.APP_ENCRYPTION_KEY;
delete process.env.CRON_SECRET;
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

const FAKE_KEY = "stannp-test-key-0000-not-real-abcd";
const TEMPLATE_ID = 4242;

let prisma: typeof import("../../src/lib/db").prisma;
let integration: typeof import("../../src/lib/secrets/integration");
let sends: typeof import("../../src/lib/sends/sends");
let sweep: typeof import("../../src/lib/snailmail/sweepLetters");
let route: typeof import("../../src/app/api/cron/snail-mail/route");

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  integration = await import("../../src/lib/secrets/integration");
  sends = await import("../../src/lib/sends/sends");
  sweep = await import("../../src/lib/snailmail/sweepLetters");
  route = await import("../../src/app/api/cron/snail-mail/route");
});

let documentId = 0;
let versionId = 0;

beforeEach(async () => {
  await prisma.schedulerState.deleteMany();
  await prisma.snailMailLetter.deleteMany();
  await prisma.sendEvent.deleteMany();
  await prisma.send.deleteMany();
  await prisma.recipient.deleteMany();
  await prisma.legalDocumentVersion.deleteMany();
  await prisma.legalDocument.deleteMany();
  await prisma.integrationCredentialAudit.deleteMany();
  await prisma.integrationCredential.deleteMany();
  await prisma.appEncryptionKey.deleteMany();
  delete process.env.STANNP_API_KEY;
  delete process.env.APP_ENCRYPTION_KEY;
  delete process.env.CRON_SECRET;
  await integration.storeIntegrationCredential("stannp", FAKE_KEY);

  const doc = await prisma.legalDocument.create({
    data: { slug: "msa", title: "MSA", kind: "msa" },
  });
  documentId = doc.id;
  const version = await prisma.legalDocumentVersion.create({
    data: {
      documentId: doc.id,
      version: 1,
      bodyMarkdown: "x",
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

async function newSendId(email: string): Promise<number> {
  const { send } = await sends.createSend(versionId, { email }, "operator");
  return send.id;
}

type LetterSeed = {
  sendId: number;
  stannpLetterId?: string | null;
  status?: string;
  testMode?: boolean;
};

async function seedLetter(seed: LetterSeed): Promise<number> {
  const testMode = seed.testMode ?? false;
  const row = await prisma.snailMailLetter.create({
    data: {
      sendId: seed.sendId,
      documentId,
      stannpTemplateId: TEMPLATE_ID,
      stannpLetterId: seed.stannpLetterId === undefined ? "987654" : seed.stannpLetterId,
      status: seed.status ?? "received",
      testMode,
      liveMailRound: testMode ? null : 1,
    },
  });
  return row.id;
}

function letterBody(status: string): { status: number; body: string } {
  return {
    status: 200,
    body: JSON.stringify({ success: true, data: { id: 987654, status, cost: "1.15" } }),
  };
}

function stubFetch(replies: ReadonlyArray<{ status: number; body: string }>) {
  const calls: { url: string }[] = [];
  let i = 0;
  const fetchImpl = (url: string) => {
    calls.push({ url });
    const reply = replies[Math.min(i, replies.length - 1)];
    i += 1;
    return Promise.resolve({ status: reply.status, text: () => Promise.resolve(reply.body) });
  };
  return { fetchImpl: fetchImpl as never, calls };
}

// ── On change only ─────────────────────────────────────────────────────────

test("a changed status updates the row and appends ONE letter_status; unchanged appends nothing", async () => {
  const sendId = await newSendId("maria@client.example");
  const letterId = await seedLetter({ sendId, status: "received" });
  const sendBefore = await prisma.send.findUniqueOrThrow({ where: { id: sendId } });

  const first = await sweep.sweepSnailMailLetters({
    stannp: { fetchImpl: stubFetch([letterBody("dispatched")]).fetchImpl },
  });
  assert.equal(first.polled, 1);
  assert.equal(first.updated, 1);

  const row = await prisma.snailMailLetter.findUniqueOrThrow({ where: { id: letterId } });
  assert.equal(row.status, "dispatched");
  assert.equal(row.cost, "1.15", "a cost arriving late is kept");

  const events = await prisma.sendEvent.findMany({ where: { sendId, type: "letter_status" } });
  assert.equal(events.length, 1);
  assert.deepEqual(JSON.parse(events[0].metaJson), {
    stannpLetterId: "987654",
    status: "dispatched",
    templateId: TEMPLATE_ID,
  });

  // Send.status unchanged — both directions: the event exists, the cache
  // did not move.
  const sendAfter = await prisma.send.findUniqueOrThrow({ where: { id: sendId } });
  assert.equal(sendAfter.status, sendBefore.status);

  // Second tick, same status: polled again (dispatched is not final),
  // nothing recorded.
  const second = await sweep.sweepSnailMailLetters({
    stannp: { fetchImpl: stubFetch([letterBody("dispatched")]).fetchImpl },
  });
  assert.equal(second.polled, 1);
  assert.equal(second.updated, 0);
  assert.equal(
    (await prisma.sendEvent.findMany({ where: { sendId, type: "letter_status" } })).length,
    1,
    "on change ONLY: no second event for the same status",
  );
});

// ── What is polled at all ──────────────────────────────────────────────────

test("final, test-mode and unknown-outcome rows are never polled; an unrecognised status is", async () => {
  const a = await newSendId("a@client.example");
  const b = await newSendId("b@client.example");
  const c = await newSendId("c@client.example");
  const d = await newSendId("d@client.example");
  const e = await newSendId("e@client.example");
  await seedLetter({ sendId: a, status: "delivered" }); // final
  await seedLetter({ sendId: b, status: "Delivered" }); // final, Stannp's casing
  await seedLetter({ sendId: c, status: "test", testMode: true }); // test row
  await seedLetter({ sendId: d, status: "unknown", stannpLetterId: null }); // unknown outcome
  await seedLetter({ sendId: e, status: "shiny-new-status" }); // NOT final: poll it

  const { fetchImpl, calls } = stubFetch([letterBody("shiny-new-status")]);
  const result = await sweep.sweepSnailMailLetters({ stannp: { fetchImpl } });
  assert.equal(result.polled, 1, "only the unrecognised in-flight status was polled");
  assert.equal(calls.length, 1);

  // And the unrecognised status row is STILL a candidate next tick — it was
  // not mistaken for final.
  const again = await sweep.sweepSnailMailLetters({ stannp: { fetchImpl } });
  assert.equal(again.polled, 1);
});

// ── The cap ────────────────────────────────────────────────────────────────

test("the per-tick cap bounds polls, reports capHit, and the backlog drains next tick", async () => {
  for (const email of ["a@c.example", "b@c.example", "c@c.example"]) {
    const sendId = await newSendId(email);
    await seedLetter({ sendId, stannpLetterId: String(Math.random()).slice(2, 8) });
  }
  // The polls answer a FINAL status, so this tick's two letters leave the
  // candidate set and the next tick isolates the one past the cap.
  const { fetchImpl, calls } = stubFetch([letterBody("delivered")]);
  const result = await sweep.sweepSnailMailLetters({ cap: 2, stannp: { fetchImpl } });
  assert.equal(result.polled, 2);
  assert.equal(result.capHit, true);
  assert.equal(calls.length, 2);

  const next = await sweep.sweepSnailMailLetters({ cap: 2, stannp: { fetchImpl } });
  assert.equal(next.polled, 1, "the letter past the cap is simply next tick's work");
  assert.equal(next.capHit, false);
});

// ── Poll failures ──────────────────────────────────────────────────────────

test("a failed poll stores the redacted reason, keeps the status, and does not stop the sweep", async () => {
  const a = await newSendId("a@client.example");
  const b = await newSendId("b@client.example");
  const aLetter = await seedLetter({ sendId: a, stannpLetterId: "111" });
  await seedLetter({ sendId: b, stannpLetterId: "222" });

  // First poll refused (an HTTP 500 is an ANSWER, so the read retry does
  // not fire), second poll succeeds.
  const refusal = { status: 500, body: "oops" };
  const { fetchImpl } = stubFetch([refusal, letterBody("dispatched")]);
  const result = await sweep.sweepSnailMailLetters({ stannp: { fetchImpl } });
  assert.equal(result.errors, 1);
  assert.equal(result.updated, 1, "the second letter still progressed");

  const row = await prisma.snailMailLetter.findUniqueOrThrow({ where: { id: aLetter } });
  assert.equal(row.status, "received", "a failed poll says nothing about the letter");
  assert.ok(row.lastError, "the reason is stored for the operator");
  assert.ok(!(row.lastError ?? "").includes(FAKE_KEY), "and never the key");
});

// ── The cron door ──────────────────────────────────────────────────────────

test("GET /api/cron/snail-mail: 503 with no secret, 401 on the wrong one, runs on the right one", async () => {
  const noSecret = await route.GET(new Request("https://msa.example.com/api/cron/snail-mail"));
  assert.equal(noSecret.status, 503);

  process.env.CRON_SECRET = "cron-secret-not-real-0000";
  const wrong = await route.GET(
    new Request("https://msa.example.com/api/cron/snail-mail", {
      headers: { authorization: "Bearer wrong" },
    }),
  );
  assert.equal(wrong.status, 401);

  const sendId = await newSendId("maria@client.example");
  await seedLetter({ sendId, status: "delivered" }); // nothing in flight
  const ok = await route.GET(
    new Request("https://msa.example.com/api/cron/snail-mail", {
      headers: { authorization: "Bearer cron-secret-not-real-0000" },
    }),
  );
  assert.equal(ok.status, 200);
  const body = (await ok.json()) as { polled: number; updated: number };
  assert.equal(body.polled, 0, "the same sweep, through the cron door");

  // The tick is recorded with source "cron", so the readout stays truthful
  // on an install with the internal timer off.
  const state = await prisma.schedulerState.findFirstOrThrow({ orderBy: { id: "asc" } });
  assert.equal(state.lastSource, "cron");
  assert.match(state.lastDetail ?? "", /snail-mail polled=0/);
});
