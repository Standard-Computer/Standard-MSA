// The SnailMailLetter double-post guard, against a real database
// (SHA-5899 / GH #54 § A1).
//
// The one real design call in Part A, so it is pinned in ALL THREE
// polarities the card names rather than in the one direction that is easy:
//
//   1. a second LIVE letter for the same (send, template) is REFUSED;
//   2. two TEST-mode letters for that same pair are ALLOWED, repeatedly,
//      because Part C runs `test=true` batches over and over;
//   3. an explicit "Mail again" SUCCEEDS.
//
// A guard asserted in one direction only is the failure mode this repo keeps
// finding: `@@unique([sendId, stannpTemplateId])` passes (1) and fails (2) and
// (3), and `@@unique([sendId, stannpTemplateId, mailRound, testMode])` passes
// (1) and (3) and still fails (2) — two test rows share round 1 and
// testMode=true. Only the first of those is obvious from reading the schema.
//
// Enforced by the DATABASE, which is the point: a guard that lives in a code
// path can be bypassed by the next caller that forgets it, and the thing
// being guarded costs the operator real money and cannot be un-posted.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5899-letter-"));
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

let prisma: typeof import("../../src/lib/db").prisma;
let sends: typeof import("../../src/lib/sends/sends");
let fields: typeof import("../../src/lib/sends/fields");

const TEMPLATE_ID = 4242;
const OTHER_TEMPLATE_ID = 9999;

let documentId = 0;
let versionId = 0;

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  sends = await import("../../src/lib/sends/sends");
  fields = await import("../../src/lib/sends/fields");
});

beforeEach(async () => {
  await prisma.snailMailLetter.deleteMany();
  await prisma.sendEvent.deleteMany();
  await prisma.send.deleteMany();
  await prisma.recipient.deleteMany();
  await prisma.legalDocumentVersion.deleteMany();
  await prisma.legalDocument.deleteMany();

  const doc = await prisma.legalDocument.create({
    data: { slug: "msa", title: "Master Service Agreement", kind: "msa" },
  });
  documentId = doc.id;
  const version = await prisma.legalDocumentVersion.create({
    data: {
      documentId: doc.id,
      version: 1,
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

/** A send to mail about. */
async function newSend(email: string): Promise<number> {
  const { send } = await sends.createSend(versionId, { email }, "operator");
  return send.id;
}

type LetterOverrides = {
  testMode?: boolean;
  liveMailRound?: number | null;
  stannpTemplateId?: number;
  status?: string;
};

/** Insert one letter row. Live by default, round 1 — the first live post. */
async function insertLetter(sendId: number, overrides: LetterOverrides = {}) {
  const testMode = overrides.testMode ?? false;
  return prisma.snailMailLetter.create({
    data: {
      sendId,
      documentId,
      stannpTemplateId: overrides.stannpTemplateId ?? TEMPLATE_ID,
      status: overrides.status ?? "received",
      testMode,
      // The shape's rule: NULL on a test row, the live ordinal otherwise.
      liveMailRound:
        overrides.liveMailRound !== undefined ? overrides.liveMailRound : testMode ? null : 1,
    },
  });
}

/** Whether a write was refused by the unique index. */
async function refused(write: () => Promise<unknown>): Promise<boolean> {
  try {
    await write();
    return false;
  } catch (error) {
    assert.match(
      String((error as { message?: string }).message ?? error),
      /[Uu]nique constraint/,
      "refused for some reason OTHER than the unique guard",
    );
    return true;
  }
}

// ── Polarity 1: a second live letter is refused ────────────────────────────

test("a second LIVE letter for the same (send, template) is refused", async () => {
  const sendId = await newSend("dana@example.test");
  await insertLetter(sendId);

  assert.equal(
    await refused(() => insertLetter(sendId)),
    true,
    "the same live letter posted twice must be refused by the database",
  );
  assert.equal(await prisma.snailMailLetter.count(), 1, "exactly one letter survived");
});

test("the guard is per (send, template) — it blocks neither a second send nor a second template", async () => {
  // A guard that refused too much would be just as broken, and an operator
  // would discover it by being unable to mail a second client.
  const dana = await newSend("dana@example.test");
  const reyes = await newSend("reyes@example.test");
  await insertLetter(dana);

  // Another recipient, same template: allowed.
  await insertLetter(reyes);
  // Same recipient, a DIFFERENT agreement's template: allowed.
  await insertLetter(dana, { stannpTemplateId: OTHER_TEMPLATE_ID });

  assert.equal(await prisma.snailMailLetter.count(), 3);
});

// ── Polarity 2: test-mode rows are freely repeatable ──────────────────────

test("TEST-mode letters for one (send, template) are repeatable, as many as Part C runs", async () => {
  // The half that both tempting schema shapes get wrong. Part C runs
  // `test=true` batches over the same recipients again and again, so this is
  // not an edge case — it is the normal use of the preview button.
  const sendId = await newSend("dana@example.test");
  for (let run = 0; run < 5; run += 1) {
    await insertLetter(sendId, { testMode: true });
  }
  assert.equal(
    await prisma.snailMailLetter.count({ where: { sendId, testMode: true } }),
    5,
    "five test runs must leave five rows; a collision here is the bug this shape exists to avoid",
  );

  // And a test row does not block the LIVE letter that follows it, nor the
  // other way round: previewing a letter must not consume the right to post
  // it, and posting it must not stop a later preview.
  await insertLetter(sendId);
  await insertLetter(sendId, { testMode: true });
  assert.equal(await prisma.snailMailLetter.count({ where: { sendId } }), 7);
  assert.equal(await prisma.snailMailLetter.count({ where: { sendId, testMode: false } }), 1);
});

// ── Polarity 3: Mail again succeeds ───────────────────────────────────────

test("an explicit Mail again SUCCEEDS, and the ordinal records how many times", async () => {
  const sendId = await newSend("dana@example.test");
  await insertLetter(sendId);

  // Round 2 is what "Mail again" writes. It is allowed...
  await insertLetter(sendId, { liveMailRound: 2 });
  // ...and the round is itself guarded, so a double-submit of Mail again is
  // refused exactly like the first double-post was. "Mail again" means one
  // more letter, not unlimited letters.
  assert.equal(await refused(() => insertLetter(sendId, { liveMailRound: 2 })), true);

  await insertLetter(sendId, { liveMailRound: 3 });
  const rounds = await prisma.snailMailLetter.findMany({
    where: { sendId, testMode: false },
    orderBy: { liveMailRound: "asc" },
    select: { liveMailRound: true },
  });
  assert.deepEqual(
    rounds.map((r) => r.liveMailRound),
    [1, 2, 3],
    "the ordinal is a visible record of how many times this client was mailed",
  );
});

test("test runs never advance the live ordinal", async () => {
  // Why the ordinal is not shared between the two modes: a few dozen preview
  // batches would otherwise push the first REAL letter to round 47, and the
  // one thing the ordinal is for — "how many times was this client actually
  // mailed" — would be gone.
  const sendId = await newSend("dana@example.test");
  for (let run = 0; run < 20; run += 1) await insertLetter(sendId, { testMode: true });
  await insertLetter(sendId);

  const live = await prisma.snailMailLetter.findMany({ where: { sendId, testMode: false } });
  assert.equal(live.length, 1);
  assert.equal(live[0].liveMailRound, 1, "the first live letter is round 1 after any number of tests");
});

test("testMode and liveMailRound agree in both directions, on every row", async () => {
  // The invariant the schema comment states: `testMode === (liveMailRound ===
  // null)`. The two columns are deliberately separate — one is the guard, one
  // is what screens render and what decides whether a SendEvent is written —
  // so the redundancy is asserted rather than trusted.
  const sendId = await newSend("dana@example.test");
  await insertLetter(sendId, { testMode: true });
  await insertLetter(sendId);
  await insertLetter(sendId, { liveMailRound: 2 });
  await insertLetter(sendId, { stannpTemplateId: OTHER_TEMPLATE_ID, testMode: true });

  const rows = await prisma.snailMailLetter.findMany({ where: { sendId } });
  assert.equal(rows.length, 4, "all four shapes are present, so this is not vacuous");
  for (const row of rows) {
    assert.equal(
      row.testMode,
      row.liveMailRound === null,
      `row ${row.id} has testMode=${row.testMode} with liveMailRound=${row.liveMailRound}`,
    );
  }
});

// ── What the row holds ────────────────────────────────────────────────────

test("a letter row defaults to TEST mode and holds cost as a string", async () => {
  const sendId = await newSend("dana@example.test");

  // Default ON, the same reasoning StannpSettings.testMode carries: a letter
  // costs real money and cannot be un-posted, so the safe value is also the
  // default value. A row written without naming the mode is a test row.
  const defaulted = await prisma.snailMailLetter.create({
    data: { sendId, documentId, stannpTemplateId: TEMPLATE_ID, status: "created" },
  });
  assert.equal(defaulted.testMode, true, "an unspecified mode must not be live");
  assert.equal(defaulted.liveMailRound, null);
  assert.equal(defaulted.stannpLetterId, null, "null until Stannp answers");
  assert.equal(defaulted.cost, null);
  assert.equal(defaulted.pdfUrl, null);
  assert.equal(defaulted.lastError, null);

  // Cost round-trips verbatim as a decimal STRING. A float here is a charge
  // stored in binary floating point, which is not a thing to reconcile an
  // invoice against — and "1.10" surviving with its trailing zero is the
  // observable difference.
  const priced = await prisma.snailMailLetter.update({
    where: { id: defaulted.id },
    data: { cost: "1.10", stannpLetterId: "ltr_abc123", status: "dispatched" },
  });
  assert.equal(priced.cost, "1.10");
  assert.equal(typeof priced.cost, "string");
  assert.equal(priced.stannpLetterId, "ltr_abc123");
});

test("a letter hangs off the send and the document it is about", async () => {
  // A letter is a DELIVERY CHANNEL of a send, not a thing of its own, which
  // is what both relations say. Readable from either end.
  const sendId = await newSend("dana@example.test");
  await insertLetter(sendId);

  const send = await prisma.send.findUniqueOrThrow({
    where: { id: sendId },
    include: { snailMailLetters: true },
  });
  assert.equal(send.snailMailLetters.length, 1);
  assert.equal(send.snailMailLetters[0].documentId, documentId);

  const doc = await prisma.legalDocument.findUniqueOrThrow({
    where: { id: documentId },
    include: { snailMailLetters: true },
  });
  assert.equal(doc.snailMailLetters.length, 1);
});

test("writing a letter row moves Send.status not at all, and writes no event", async () => {
  // Part A writes no letters, but the row has to be incapable of disturbing
  // the send it hangs off: `Send.status` is a monotonic cache of acceptance
  // evidence, and a SnailMailLetter is a record, not evidence.
  const sendId = await newSend("dana@example.test");
  const before = await prisma.send.findUniqueOrThrow({ where: { id: sendId } });
  const trailBefore = await prisma.sendEvent.count({ where: { sendId } });

  await insertLetter(sendId, { testMode: true });
  await insertLetter(sendId);

  const after = await prisma.send.findUniqueOrThrow({ where: { id: sendId } });
  assert.equal(after.status, before.status);
  assert.deepEqual(after.sentAt, before.sentAt);
  assert.deepEqual(after.acceptedAt, before.acceptedAt);
  assert.equal(
    await prisma.sendEvent.count({ where: { sendId } }),
    trailBefore,
    "inserting a letter row must append no SendEvent of its own",
  );
});

// ── The structured address round-trips (GH #54 § A1) ──────────────────────

test("the structured address round-trips through the one Recipient write path", async () => {
  const input = fields.normalizeRecipientInput({
    email: "dana@example.test",
    address: "100 Main St, Springfield, IL 62701",
    addressLine1: "100 Main St",
    addressLine2: "Suite 4",
    city: "Springfield",
    state: "IL",
    postalCode: "62701",
    country: "us",
  });
  const row = await sends.upsertRecipient(input);

  assert.equal(row.addressLine1, "100 Main St");
  assert.equal(row.addressLine2, "Suite 4");
  assert.equal(row.city, "Springfield");
  assert.equal(row.state, "IL");
  assert.equal(row.postalCode, "62701");
  assert.equal(row.country, "US", "normalised upper-case reaches the column");
  assert.equal(row.address, "100 Main St, Springfield, IL 62701", "the free text is untouched");

  // An uncaptured part is NULL, not "" — the schema's "not recorded".
  const sparse = await sends.upsertRecipient(
    fields.normalizeRecipientInput({ email: "sparse@example.test", city: "Lincoln" }),
  );
  assert.equal(sparse.city, "Lincoln");
  assert.equal(sparse.addressLine1, null);
  assert.equal(sparse.country, null, "no country was captured and none was invented");
});

test("a repeat send that omits the address does NOT blank the one we hold", async () => {
  // `upsertRecipient`'s non-destructive merge, extended to the six new
  // columns. An operator who leaves a field empty is declining to retype it,
  // and this is the half a "it saved the first time" test does not see.
  await sends.upsertRecipient(
    fields.normalizeRecipientInput({
      email: "dana@example.test",
      city: "Springfield",
      state: "IL",
      postalCode: "62701",
      country: "US",
    }),
  );
  const second = await sends.upsertRecipient(
    fields.normalizeRecipientInput({ email: "dana@example.test", fullName: "Dana Reyes" }),
  );

  assert.equal(second.fullName, "Dana Reyes", "the new detail was learned");
  assert.equal(second.city, "Springfield", "the captured address survived");
  assert.equal(second.state, "IL");
  assert.equal(second.postalCode, "62701");
  assert.equal(second.country, "US");
  assert.equal(await prisma.recipient.count({ where: { email: "dana@example.test" } }), 1);
});

test("a send freezes the structured tokens into mergedVarsJson at creation", async () => {
  // The merged variables are frozen at send time (SHA-2959), so the three
  // tokens GH #48 could not fill have to be IN that blob for a letter or a
  // rendered agreement to print them.
  const sendId = await newSend("plain@example.test");
  const plain = await prisma.send.findUniqueOrThrow({ where: { id: sendId } });
  const plainVars = JSON.parse(plain.mergedVarsJson) as Record<string, string>;
  assert.equal("client_city" in plainVars, false, "nothing was captured, so nothing is frozen");

  const { send } = await sends.createSend(
    versionId,
    {
      email: "dana@example.test",
      companyName: "Reyes Dental",
      addressLine1: "100 Main St",
      city: "Springfield",
      state: "IL",
      postalCode: "62701",
    },
    "operator",
  );
  const vars = JSON.parse(send.mergedVarsJson) as Record<string, string>;
  assert.equal(vars.client_city, "Springfield");
  assert.equal(vars.client_state, "IL");
  assert.equal(vars.client_zip, "62701");
  assert.equal(
    vars.client_address,
    "100 Main St, Springfield, IL 62701",
    "with no free text, the composed line is frozen",
  );
});
