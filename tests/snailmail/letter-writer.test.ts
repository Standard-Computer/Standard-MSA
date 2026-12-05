// The chokepoint writer — `createSnailMailLetter` — against a real database
// (SHA-6061 § B4, per the CTO's 2026-12-05 correction on the card).
//
// Part A's unique index cannot see a live row whose liveMailRound is NULL:
// SQLite treats NULLs as distinct, and no CHECK constraint ties
// testMode=false to a non-NULL ordinal. tests/snailmail/letter-db.test.ts
// cannot catch that escape either, because its `insertLetter` helper DERIVES
// the ordinal from testMode and so can never produce the bad row. So the
// missing polarity is pinned here, POSITIVELY and against the production
// writer itself:
//
//   1. a LIVE write with the ordinal omitted is REFUSED, before any row
//      exists — not merely "a second live run is refused";
//   2. a TEST write carrying an ordinal is REFUSED, because a test row
//      holding a live round slot makes the index refuse a later real post
//      at that round;
//   3. the well-formed shapes all still pass (live round 1, Mail-again
//      round 2, repeatable test NULLs) — the refusal must not over-reach.
//
// And a chokepoint is only real if nothing bypasses it, so this file also
// pins — by scanning src/ — that letter-db.ts holds the ONLY
// `snailMailLetter.create` call site in production code. Test files may
// insert fixture rows directly (planting a malformed row is how letter
// tests probe the schema); production code may not.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha6061-writer-"));
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

let prisma: typeof import("../../src/lib/db").prisma;
let createSnailMailLetter: typeof import("../../src/lib/snailmail/letter-db").createSnailMailLetter;

const TEMPLATE_ID = 4242;

let sendId = 0;
let documentId = 0;

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  createSnailMailLetter = (await import("../../src/lib/snailmail/letter-db"))
    .createSnailMailLetter;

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
  const sends = await import("../../src/lib/sends/sends");
  const { send } = await sends.createSend(
    version.id,
    { email: "writer@example.com" },
    "operator",
  );
  sendId = send.id;
});

after(async () => {
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

function claim(overrides: Partial<Parameters<typeof createSnailMailLetter>[0]>) {
  return {
    sendId,
    documentId,
    stannpTemplateId: TEMPLATE_ID,
    status: "created",
    testMode: false,
    liveMailRound: 1 as number | null,
    ...overrides,
  };
}

test("a live write with the ordinal omitted is refused, and no row is written", async () => {
  await assert.rejects(
    () => createSnailMailLetter(claim({ testMode: false, liveMailRound: null })),
    /live SnailMailLetter row without a liveMailRound/,
    "the writer must refuse a live row the unique index cannot see",
  );
  assert.equal(
    await prisma.snailMailLetter.count(),
    0,
    "the refusal must happen before the database is touched",
  );
});

test("a test write carrying a live round is refused, and no row is written", async () => {
  await assert.rejects(
    () => createSnailMailLetter(claim({ testMode: true, liveMailRound: 1 })),
    /test SnailMailLetter row carrying a liveMailRound/,
    "a test row must never occupy a live round slot",
  );
  assert.equal(await prisma.snailMailLetter.count(), 0);
});

test("well-formed shapes still pass: live round 1, Mail-again round 2, repeatable test NULLs", async () => {
  const live1 = await createSnailMailLetter(claim({ liveMailRound: 1 }));
  const live2 = await createSnailMailLetter(claim({ liveMailRound: 2 }));
  const testA = await createSnailMailLetter(claim({ testMode: true, liveMailRound: null }));
  const testB = await createSnailMailLetter(claim({ testMode: true, liveMailRound: null }));
  assert.ok(live1 > 0 && live2 > live1 && testA > 0 && testB > testA);
  assert.equal(await prisma.snailMailLetter.count(), 4);

  // And the index still bites THROUGH the writer: duplicate live round 1.
  await assert.rejects(
    () => createSnailMailLetter(claim({ liveMailRound: 1 })),
    /[Uu]nique constraint/,
    "the writer must not weaken the index's own refusal",
  );
});

test("letter-db.ts is the only snailMailLetter.create call site in src/", () => {
  const root = join(process.cwd(), "src");
  const offenders: string[] = [];
  const walk = (dir: string) => {
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else if (/\.(ts|tsx)$/.test(entry.name)) {
        // eslint-disable-next-line security/detect-non-literal-fs-filename
        if (readFileSync(path, "utf8").includes("snailMailLetter.create")) {
          offenders.push(relative(process.cwd(), path));
        }
      }
    }
  };
  walk(root);
  assert.deepEqual(
    offenders,
    [join("src", "lib", "snailmail", "letter-db.ts")],
    "a second call site bypasses the chokepoint and reopens the live-NULL escape",
  );
});
