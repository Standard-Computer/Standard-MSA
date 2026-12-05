// The SHA-5899 migration is ADD-ONLY and lands on a populated database
// (GH #54 § A1, and the company standing bar).
//
// Same shape and the same reasons as tests/sends/reminders-migration.test.ts:
// "I read the SQL and it looked fine" is not a guarantee, because SQLite's
// `ALTER TABLE` is narrow enough that Prisma rebuilds a table
// (create-copy-drop-rename) whenever a change needs more than an ADD COLUMN —
// and a rebuild is exactly where evidence rows get silently reshaped.
//
// So both halves run: the shipped SQL is refused if it contains a destructive
// statement, and a database is migrated to the state BEFORE this migration,
// given real evidence rows, migrated, and read back.
//
// The acceptance line this file is really about is the one GH #54 states
// twice: EMAIL SENDS BEHAVE IDENTICALLY. Six nullable columns beside the
// free-text `address` must leave every existing row — and every existing
// merge — exactly as it was, with no backfill and no invented country.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO = join(import.meta.dirname, "..", "..");
const MIGRATIONS = join(REPO, "prisma", "migrations");

/**
 * EVERY migration this lane ships, found by suffix rather than pinned to a
 * timestamp — the precedent SHA-5898 set after its Part B added a second one
 * that a name-scoped guard would have let through unread. A second entry here
 * is covered the moment it is named.
 */
const LANE_MIGRATION_SUFFIXES = ["_sha5899_structured_address_snail_mail_letter"] as const;

function migrationDirs(): string[] {
  return LANE_MIGRATION_SUFFIXES.map((suffix) => {
    const found = readdirSync(MIGRATIONS).filter((d) => d.endsWith(suffix));
    assert.equal(found.length, 1, `expected exactly one ${suffix} migration, got ${found}`);
    return found[0];
  });
}

/** This lane's own migration — the one the populated half stages around. */
function migrationDir(): string {
  return migrationDirs()[0];
}

const stageDir = mkdtempSync(join(tmpdir(), "sha5899-migrate-"));
process.env.DATABASE_URL = `file:${join(stageDir, "existing.db")}`;

let prisma: typeof import("../../src/lib/db").prisma;

before(async () => {
  const schema = join(stageDir, "schema.prisma");
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  writeFileSync(schema, readFileSync(join(REPO, "prisma", "schema.prisma"), "utf8"), "utf8");
  // Every migration EXCEPT this lane's: the state an existing install is in.
  cpSync(MIGRATIONS, join(stageDir, "migrations"), { recursive: true });
  for (const dir of migrationDirs()) {
    rmSync(join(stageDir, "migrations", dir), { recursive: true, force: true });
  }

  const deploy = (): void => {
    execFileSync("npx", ["prisma", "migrate", "deploy", "--schema", schema], {
      stdio: "pipe",
      env: process.env,
    });
  };

  deploy();

  // Real rows, written with raw SQL so what lands is what a PRE-EXISTING
  // database holds — not what today's client would write. Epoch
  // milliseconds, which is Prisma's own SQLite datetime storage.
  prisma = (await import("../../src/lib/db")).prisma;
  for (const statement of [
    `INSERT INTO "LegalDocument" ("id","slug","title","kind","createdAt","updatedAt")
       VALUES (1,'msa','Master Service Agreement','msa',1764000000000,1764000000000)`,
    `INSERT INTO "LegalDocumentVersion"
       ("id","documentId","version","bodyMarkdown","variablesJson","createdAt","publishedAt")
       VALUES (1,1,1,'## 1. Parties','{}',1764000000000,1764000000000)`,
    // A recipient whose address is in the FREE-TEXT column, which is the only
    // place one could be before this migration.
    `INSERT INTO "Recipient" ("id","email","fullName","companyName","address","phone","createdAt")
       VALUES (1,'dana@example.test','Dana Reyes','Reyes Dental','100 Main St, Springfield, IL 62701','+1 555 010 0100',1764000000000)`,
    `INSERT INTO "Send"
       ("id","token","documentVersionId","recipientId","mergedVarsJson","status",
        "createdAt","sentAt","acceptedAt")
       VALUES (1,'tok-existing-send',1,1,'{"client_name":"Dana Reyes","client_address":"100 Main St, Springfield, IL 62701"}','accepted',
               1764000000000,1764000100000,1764000200000)`,
    `INSERT INTO "SendEvent" ("id","sendId","type","occurredAt","metaJson")
       VALUES (1,1,'created',1764000000000,'{}'),
              (2,1,'sent',1764000100000,'{}'),
              (3,1,'accepted',1764000200000,'{"acceptorName":"Dana Reyes"}')`,
    `INSERT INTO "AcceptanceRecord"
       ("id","sendId","acceptedAt","acceptorName","signatureJson","evidenceJson")
       VALUES (1,1,1764000200000,'Dana Reyes','{"typed":"Dana Reyes"}','{"frozen":true}')`,
  ]) {
    await prisma.$executeRawUnsafe(statement);
  }

  // Now this lane's migration, onto that populated database.
  cpSync(join(MIGRATIONS, migrationDir()), join(stageDir, "migrations", migrationDir()), {
    recursive: true,
  });
  deploy();
});

after(async () => {
  await prisma.$disconnect();
  rmSync(stageDir, { recursive: true, force: true });
});

// ── The SQL itself ─────────────────────────────────────────────────────────

/** The SQL statements of one migration, comments stripped. */
function statementsOf(dir: string): string[] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  const sql = readFileSync(join(MIGRATIONS, dir, "migration.sql"), "utf8");
  return sql
    .split(";")
    .map((chunk) =>
      chunk
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("--"))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((chunk) => chunk !== "");
}

test("NO migration in this lane contains a destructive statement", () => {
  const dirs = migrationDirs();
  assert.equal(dirs.length, LANE_MIGRATION_SUFFIXES.length, "every named migration was found");

  for (const dir of dirs) {
    const statements = statementsOf(dir);
    assert.ok(
      statements.length > 0,
      `read no statements from ${dir} — this guard would pass vacuously`,
    );

    for (const statement of statements) {
      for (const forbidden of [
        /^DROP\b/i,
        /\bDROP (TABLE|COLUMN|INDEX)\b/i,
        /^DELETE\b/i,
        /^UPDATE\b/i,
        /\bRENAME\b/i,
        /^PRAGMA\b/i,
      ]) {
        assert.equal(
          forbidden.test(statement),
          false,
          `destructive statement in ${dir}: ${statement.slice(0, 120)}`,
        );
      }
    }
  }
});

test("the only changes to an EXISTING table are the six nullable address columns", () => {
  // Spelled out as an exact list, in the order the SQL ships them. A NOT NULL
  // addition would need a default or a rewrite, and a rewrite is where
  // evidence rows get reshaped; a seventh entry here is a change to an
  // existing table that nobody described.
  const altered = migrationDirs().flatMap((dir) =>
    statementsOf(dir).filter((s) => /^ALTER TABLE/i.test(s)),
  );
  assert.deepEqual(altered, [
    'ALTER TABLE "Recipient" ADD COLUMN "addressLine1" TEXT',
    'ALTER TABLE "Recipient" ADD COLUMN "addressLine2" TEXT',
    'ALTER TABLE "Recipient" ADD COLUMN "city" TEXT',
    'ALTER TABLE "Recipient" ADD COLUMN "country" TEXT',
    'ALTER TABLE "Recipient" ADD COLUMN "postalCode" TEXT',
    'ALTER TABLE "Recipient" ADD COLUMN "state" TEXT',
  ]);

  // Not one of them carries a DEFAULT. A default would be a value this app
  // invented for every existing recipient — and for `country` it would be a
  // country printed on an envelope that nobody told us.
  for (const statement of altered) {
    assert.doesNotMatch(statement, /DEFAULT/i, `${statement} defaults a column that must stay NULL`);
  }

  // `Send`, `SendEvent` and `AcceptanceRecord` are evidence and are not
  // touched at all — the relation fields the schema gained are virtual.
  for (const table of ["Send", "SendEvent", "AcceptanceRecord", "LegalDocument"]) {
    assert.equal(
      altered.some((s) => s.includes(`"${table}"`)),
      false,
      `${table} must not be altered by this migration`,
    );
  }
});

test("the migration creates SnailMailLetter with its guard index", () => {
  const statements = migrationDirs().flatMap(statementsOf);
  assert.ok(
    statements.some((s) => /^CREATE TABLE "SnailMailLetter"/i.test(s)),
    "SnailMailLetter is not created",
  );
  // The double-post guard is a UNIQUE index in the shipped SQL, not only a
  // line in the Prisma schema — an index described but never created is a
  // guard that does not exist on a deployed install.
  assert.ok(
    statements.some(
      (s) =>
        /^CREATE UNIQUE INDEX/i.test(s) &&
        s.includes('"SnailMailLetter"') &&
        s.includes('"sendId", "stannpTemplateId", "liveMailRound"'),
    ),
    "the (sendId, stannpTemplateId, liveMailRound) unique index is not in the SQL",
  );
});

// ── On a populated database ────────────────────────────────────────────────

test("the evidence rows survive the migration byte for byte", async () => {
  const send = await prisma.send.findUniqueOrThrow({ where: { id: 1 } });
  assert.equal(send.token, "tok-existing-send");
  assert.equal(send.status, "accepted");
  assert.deepEqual(send.sentAt, new Date(1764000100000));
  assert.deepEqual(send.acceptedAt, new Date(1764000200000));
  assert.equal(
    send.mergedVarsJson,
    '{"client_name":"Dana Reyes","client_address":"100 Main St, Springfield, IL 62701"}',
    "the frozen merge blob must not be recomputed by a schema change",
  );

  const trail = await prisma.sendEvent.findMany({
    where: { sendId: 1 },
    orderBy: { occurredAt: "asc" },
  });
  assert.deepEqual(
    trail.map((e) => e.type),
    ["created", "sent", "accepted"],
  );
  assert.equal(trail[2].metaJson, '{"acceptorName":"Dana Reyes"}');

  const acceptance = await prisma.acceptanceRecord.findUniqueOrThrow({ where: { sendId: 1 } });
  assert.equal(acceptance.evidenceJson, '{"frozen":true}');
  assert.equal(acceptance.signatureJson, '{"typed":"Dana Reyes"}');

  const version = await prisma.legalDocumentVersion.findUniqueOrThrow({ where: { id: 1 } });
  assert.deepEqual(version.publishedAt, new Date(1764000000000));
  assert.equal(version.bodyMarkdown, "## 1. Parties");
});

test("the pre-existing recipient keeps its free-text address, and gains NO structured one", async () => {
  // The acceptance line. No backfill ran, so every structured column is NULL
  // — "not captured" — and the free text is the string it always was. In
  // particular nothing parsed "IL" and "62701" out of it: GH #54 keeps that a
  // proposal an operator confirms, never a silent write.
  const recipient = await prisma.recipient.findUniqueOrThrow({ where: { id: 1 } });
  assert.equal(recipient.address, "100 Main St, Springfield, IL 62701");
  assert.equal(recipient.fullName, "Dana Reyes");
  assert.equal(recipient.companyName, "Reyes Dental");
  assert.equal(recipient.phone, "+1 555 010 0100");

  assert.equal(recipient.addressLine1, null);
  assert.equal(recipient.addressLine2, null);
  assert.equal(recipient.city, null, "the city was NOT parsed out of the free text");
  assert.equal(recipient.state, null, "the state was NOT parsed out of the free text");
  assert.equal(recipient.postalCode, null, "the ZIP was NOT parsed out of the free text");
  assert.equal(recipient.country, null, "no country was invented for an existing recipient");
});

test("an upgraded install still merges that recipient exactly as it did before", async () => {
  // "Email sends behave identically", measured through the real merge rather
  // than asserted about the column: the recipient's tokens are what they were
  // before the six columns existed, and the three new ones are ABSENT (not
  // "") so a contract still falls through to its generic wording.
  const { recipientMergeVars } = await import("../../src/lib/sends/merge");
  const { normalizeRecipientInput } = await import("../../src/lib/sends/fields");

  const recipient = await prisma.recipient.findUniqueOrThrow({ where: { id: 1 } });
  const vars = recipientMergeVars(normalizeRecipientInput(recipient));

  assert.equal(vars.client_address, "100 Main St, Springfield, IL 62701");
  assert.equal(vars.client_name, "Dana Reyes");
  assert.equal(vars.client_company, "Reyes Dental");
  assert.equal(vars.client_phone, "+1 555 010 0100");
  for (const token of ["client_city", "client_state", "client_zip"]) {
    assert.equal(token in vars, false, `${token} must be omitted for an uncaptured address`);
  }
  // And the frozen blob on the existing send still matches what the live
  // resolver produces for its recipient, so nothing drifted under it.
  const send = await prisma.send.findUniqueOrThrow({ where: { id: 1 } });
  const frozen = JSON.parse(send.mergedVarsJson) as Record<string, string>;
  assert.equal(frozen.client_address, vars.client_address);
});

test("migrate deploy on its own creates no letter and no settings row", async () => {
  // Nothing is seeded: an install that never opens the Snail Mail screen
  // holds no letter, and the migration posts nothing to anybody.
  assert.equal(await prisma.snailMailLetter.count(), 0);
  assert.equal(await prisma.stannpTemplateMap.count(), 0);
});
