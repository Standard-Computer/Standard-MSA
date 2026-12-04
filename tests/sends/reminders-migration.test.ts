// The reminders migration is ADD-ONLY and lands on a populated database
// (SHA-5898 / GH #52 Part A).
//
// The company standing bar is add-only schema changes, and #52 restates it:
// nothing here may rewrite or delete a published version, a SendEvent or an
// AcceptanceRecord, because those rows are evidence. "I read the SQL and it
// looked fine" is not that guarantee — SQLite's `ALTER TABLE` is narrow
// enough that Prisma rebuilds a table (create-copy-drop-rename) whenever a
// change needs more than an ADD COLUMN, and a rebuild is exactly where
// evidence rows get silently reshaped.
//
// So this test does both halves: it refuses any destructive statement in the
// shipped SQL, and it migrates a database to the state BEFORE this migration,
// writes real evidence rows into it, applies the migration, and reads those
// rows back.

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
 * timestamp.
 *
 * Part B added a second one (`_sha5898_scheduler_state`), and a guard scoped
 * to Part A's directory by name would have let it through unread — which is
 * how an add-only bar quietly stops covering the lane it was written for. So
 * the destructive-statement check below runs over this whole list, and a
 * third migration here is covered the moment it is named.
 */
const LANE_MIGRATION_SUFFIXES = ["_sha5898_reminders", "_sha5898_scheduler_state"] as const;

function migrationDirs(): string[] {
  return LANE_MIGRATION_SUFFIXES.map((suffix) => {
    const found = readdirSync(MIGRATIONS).filter((d) => d.endsWith(suffix));
    assert.equal(found.length, 1, `expected exactly one ${suffix} migration, got ${found}`);
    return found[0];
  });
}

/** Part A's own migration — the one the populated-database half stages around. */
function migrationDir(): string {
  return migrationDirs()[0];
}

const stageDir = mkdtempSync(join(tmpdir(), "sha5898-migrate-"));
process.env.DATABASE_URL = `file:${join(stageDir, "existing.db")}`;

let prisma: typeof import("../../src/lib/db").prisma;

before(async () => {
  const schema = join(stageDir, "schema.prisma");
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  writeFileSync(schema, readFileSync(join(REPO, "prisma", "schema.prisma"), "utf8"), "utf8");
  // Every migration EXCEPT this lane's: the state an existing install is in.
  cpSync(MIGRATIONS, join(stageDir, "migrations"), { recursive: true });
  rmSync(join(stageDir, "migrations", migrationDir()), { recursive: true, force: true });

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
    `INSERT INTO "Recipient" ("id","email","fullName","createdAt")
       VALUES (1,'dana@example.test','Dana Reyes',1764000000000)`,
    `INSERT INTO "Send"
       ("id","token","documentVersionId","recipientId","mergedVarsJson","status",
        "createdAt","sentAt","acceptedAt")
       VALUES (1,'tok-existing-send',1,1,'{"client_name":"Dana Reyes"}','accepted',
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

test("the only changes to an EXISTING table are Part A's two nullable columns", () => {
  // Across BOTH of the lane's migrations: Part B's adds a table and must
  // touch no existing one at all. A NOT NULL addition would need a default
  // or a rewrite, and a rewrite is where evidence rows get reshaped.
  const altered = migrationDirs().flatMap((dir) =>
    statementsOf(dir).filter((s) => /^ALTER TABLE/i.test(s)),
  );
  assert.deepEqual(
    altered,
    [
      'ALTER TABLE "Send" ADD COLUMN "reminderEnabledAt" DATETIME',
      'ALTER TABLE "Send" ADD COLUMN "reminderStopMode" TEXT',
    ],
    "the only changes to an existing table must be these two nullable columns",
  );
});

// ── On a populated database ────────────────────────────────────────────────

test("the evidence rows survive the migration byte for byte", async () => {
  const send = await prisma.send.findUniqueOrThrow({ where: { id: 1 } });
  assert.equal(send.token, "tok-existing-send");
  assert.equal(send.status, "accepted");
  assert.deepEqual(send.sentAt, new Date(1764000100000));
  assert.deepEqual(send.acceptedAt, new Date(1764000200000));
  assert.equal(send.mergedVarsJson, '{"client_name":"Dana Reyes"}');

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

test("the pre-existing send has reminders OFF, not defaulted on", async () => {
  // The acceptance line: no surprise emails after a deploy. NULL means "not
  // recorded", and no backfill ran — so an install that upgrades carries no
  // opted-in send at all.
  const send = await prisma.send.findUniqueOrThrow({ where: { id: 1 } });
  assert.equal(send.reminderEnabledAt, null);
  assert.equal(send.reminderStopMode, null);
});

test("migrate deploy on its own seeds no policy and no schedule", async () => {
  // The day 3 / day 7 defaults are create-on-first-write in code, NOT a
  // migration seed, so an install that never opens the Reminders panel holds
  // no policy row and can send nothing.
  assert.equal(await prisma.reminderPolicy.count(), 0);
  assert.equal(await prisma.reminderStep.count(), 0);
  assert.equal(await prisma.sendReminder.count(), 0);
});
