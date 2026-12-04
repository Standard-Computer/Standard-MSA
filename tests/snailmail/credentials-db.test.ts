// The integration credential store against a real database (SHA-5896, GH #53).
//
// The acceptance list's storage half: a round trip, the fail-closed decrypt,
// the audit table's inability to hold a value, and the stored-wins-over-env
// precedence. Everything runs the REAL store/read/clear path against a
// freshly migrated throwaway SQLite file.
//
// It is a separate file from tests/email/credentials-db.test.ts rather than an
// addition to it, and that is load-bearing: the email file is the proof that
// SHA-5896's extraction changed no email behaviour, so it must stay byte-for-
// byte as it was.
//
// Fakes only, and deliberately not shaped like any real provider key —
// gitleaks is a required check, and src/lib/email/redact.ts hunts `SG.x.y` and
// `api-<24+>`. Stannp documents no key shape, so there is nothing to imitate
// even if it were allowed.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sameCiphertext } from "../crypto/_sealed";

const dbDir = mkdtempSync(join(tmpdir(), "sha5896-integration-"));
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
// The whole point of the card: a fresh deploy with none of these set.
delete process.env.STANNP_API_KEY;
delete process.env.APP_ENCRYPTION_KEY;
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

// Both fakes END IN LETTERS and both read `...not-real-...`, deliberately,
// and both halves were measured rather than guessed.
//
// The `not-real` body is what keeps gitleaks — a required check — quiet: the
// same value spelled `stannp-test-key-0000-from-env-wxyz` is reported as a
// generic-api-key at entropy 3.86 wherever it is assigned to something whose
// name contains `key`, while `...not-real-env1` is not. Measured on gitleaks
// 8.30.1, the version CI pins.
//
// The letter ending is a different guard. The presence test below sweeps the
// serialised shape for `String(key.length)` — a two-character needle — and a
// key ending in digits makes its own last-4 collide with that needle, so the
// assertion would fail on code that leaks nothing. The email suite documents
// the same class of false positive for its clock field.
const STORED_KEY = "stannp-test-key-0000-not-real-abcd";
const ENV_KEY = "stannp-test-key-0000-not-real-env1";

let prisma: typeof import("../../src/lib/db").prisma;
let integration: typeof import("../../src/lib/secrets/integration");
let appKey: typeof import("../../src/lib/crypto/appKey");
let secretBox: typeof import("../../src/lib/crypto/secretBox");

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  integration = await import("../../src/lib/secrets/integration");
  appKey = await import("../../src/lib/crypto/appKey");
  secretBox = await import("../../src/lib/crypto/secretBox");
});

beforeEach(async () => {
  await prisma.integrationCredentialAudit.deleteMany();
  await prisma.integrationCredential.deleteMany();
  await prisma.appEncryptionKey.deleteMany();
  delete process.env.STANNP_API_KEY;
  delete process.env.APP_ENCRYPTION_KEY;
});

after(async () => {
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

test("the slug registry is a registry, not a free string", async () => {
  // GH #53: "Only `stannp` is a valid slug today; validate against a registry
  // constant, not a free string." Both polarities, because a predicate that
  // returned true for everything would pass the positive case alone.
  assert.deepEqual([...integration.INTEGRATION_SLUGS], ["stannp"]);
  assert.equal(integration.isIntegrationSlug("stannp"), true);
  assert.equal(integration.isIntegrationSlug("stanp"), false);
  assert.equal(integration.isIntegrationSlug(""), false);
  assert.equal(integration.isIntegrationSlug("smtp2go"), false);
  // Every slug has a label and an env var, so a second integration cannot be
  // added without the operator-facing strings it needs.
  for (const slug of integration.INTEGRATION_SLUGS) {
    assert.ok(integration.INTEGRATION_LABEL[slug], `${slug} has a label`);
    assert.ok(integration.INTEGRATION_ENV_VAR[slug], `${slug} names its env var`);
  }
});

test("round trip: the row holds ciphertext and a last-4, never the key", async () => {
  assert.equal(await prisma.appEncryptionKey.count(), 0, "no key before the first write");

  const outcome = await integration.storeIntegrationCredential("stannp", STORED_KEY);
  assert.deepEqual(outcome, { ok: true, action: "set" });

  // First boot for the encryption key: the write generates and persists one,
  // which is what lets a one-click deploy work with no env step.
  const keyRows = await prisma.appEncryptionKey.findMany();
  assert.equal(keyRows.length, 1, "exactly one key row");
  assert.equal(keyRows[0].id, appKey.APP_KEY_ROW_ID);
  assert.equal(keyRows[0].algorithm, secretBox.SECRET_BOX_ALGORITHM);

  const resolved = await integration.resolveIntegrationKey("stannp");
  assert.ok(resolved.ok, resolved.ok ? "" : resolved.reason);
  assert.equal(resolved.key, STORED_KEY, "the value round-trips");
  assert.equal(resolved.source, "stored");

  const row = await prisma.integrationCredential.findUniqueOrThrow({ where: { slug: "stannp" } });
  assert.ok(!JSON.stringify(row).includes(STORED_KEY), "no column holds the plaintext");
  assert.equal(row.last4, "abcd", "the UI hint is the last four characters");
  assert.equal(row.algorithm, secretBox.SECRET_BOX_ALGORITHM);
});

test("replace overwrites the row; last4 moves and the old value is gone", async () => {
  await integration.storeIntegrationCredential("stannp", STORED_KEY);
  const before = await prisma.integrationCredential.findUniqueOrThrow({
    where: { slug: "stannp" },
  });

  const replacement = "stannp-test-key-0000-replaced-wxyz";
  const outcome = await integration.storeIntegrationCredential("stannp", replacement);
  assert.deepEqual(outcome, { ok: true, action: "replace" }, "the action is replace, not set");

  const rows = await prisma.integrationCredential.findMany();
  assert.equal(rows.length, 1, "replace overwrites rather than appending");
  assert.equal(rows[0].last4, "wxyz");
  assert.ok(!sameCiphertext(before, rows[0]), "the ciphertext really changed");

  const resolved = await integration.resolveIntegrationKey("stannp");
  assert.ok(resolved.ok);
  assert.equal(resolved.key, replacement);
  assert.notEqual(resolved.key, STORED_KEY, "the old value no longer resolves");
});

test("a stored key beats the env var, and Remove hands back to it", async () => {
  process.env.STANNP_API_KEY = ENV_KEY;

  // Env only, first: the fallback works on its own.
  let resolved = await integration.resolveIntegrationKey("stannp");
  assert.ok(resolved.ok);
  assert.equal(resolved.key, ENV_KEY);
  assert.equal(resolved.source, "environment");
  assert.equal(integration.integrationEnvSet("stannp"), true);

  await integration.storeIntegrationCredential("stannp", STORED_KEY);
  resolved = await integration.resolveIntegrationKey("stannp");
  assert.ok(resolved.ok);
  assert.equal(resolved.key, STORED_KEY, "stored wins over env");
  assert.equal(resolved.source, "stored");

  // …and Remove falls back to the env var, then to unconfigured.
  assert.deepEqual(await integration.clearIntegrationCredential("stannp"), {
    ok: true,
    cleared: true,
  });
  resolved = await integration.resolveIntegrationKey("stannp");
  assert.ok(resolved.ok);
  assert.equal(resolved.key, ENV_KEY, "the env fallback takes over");

  delete process.env.STANNP_API_KEY;
  resolved = await integration.resolveIntegrationKey("stannp");
  assert.equal(resolved.ok, false);
  assert.ok(!resolved.ok && resolved.configured === false);
  // The refusal names the screen first and the variable second, like email's.
  assert.ok(!resolved.ok && resolved.reason.includes("Settings → Snail mail"));
  assert.ok(!resolved.ok && resolved.reason.includes("STANNP_API_KEY"));
});

test("clearing nothing is not an error and writes no audit row", async () => {
  assert.deepEqual(await integration.clearIntegrationCredential("stannp"), {
    ok: true,
    cleared: false,
  });
  assert.equal(
    await prisma.integrationCredentialAudit.count(),
    0,
    "nothing changed, so nothing audited",
  );
});

// ── FAIL CLOSED (GH #53 § 1, explicit) ──────────────────────────────────────
//
// "Fail closed if the stored value cannot be decrypted (do not silently fall
// back to the env value)." Both halves are asserted, because the one that is
// easy to get wrong is the second: an implementation that checked `values`
// first and fell through to the env var on a miss would pass a test that only
// looked at `ok === false`.

test("an unreadable stored key fails CLOSED and never degrades to the env value", async () => {
  await integration.storeIntegrationCredential("stannp", STORED_KEY);
  // The realistic way to lose the key the ciphertext was written under: the
  // operator sets APP_ENCRYPTION_KEY *after* storing, and also has the env
  // fallback set.
  process.env.APP_ENCRYPTION_KEY = secretBox.generateKeyMaterial();
  process.env.STANNP_API_KEY = ENV_KEY;

  const resolved = await integration.resolveIntegrationKey("stannp");
  assert.equal(resolved.ok, false, "a row nothing can decrypt is not a usable key");
  assert.ok(!resolved.ok && resolved.configured === true, "and it reports that one IS stored");
  // THE assertion: not the env value, and not the stored value either.
  assert.ok(!resolved.ok && !resolved.reason.includes(ENV_KEY), "the env value is not used");
  assert.ok(!resolved.ok && !resolved.reason.includes(STORED_KEY));
  assert.ok(!resolved.ok && resolved.reason.includes(appKey.APP_KEY_ENV_VAR), "and it says what to fix");

  // Recovery stays available: the presence list does not depend on the key, so
  // the unreadable row can always be removed from the screen.
  const presence = await integration.listStoredIntegrationCredentials();
  assert.deepEqual(presence.map((row) => row.slug), ["stannp"], "Remove can still reach it");
  assert.deepEqual([...(await integration.unreadableIntegrationCredentials()).keys()], ["stannp"]);
});

test("a present but unparsable APP_ENCRYPTION_KEY fails closed, it does not fall through", async () => {
  process.env.APP_ENCRYPTION_KEY = "obviously-not-a-32-byte-key";
  const outcome = await integration.storeIntegrationCredential("stannp", STORED_KEY);
  assert.equal(outcome.ok, false, "a typo'd key must not write under a generated one");
  assert.ok(!outcome.ok && outcome.reason.includes(appKey.APP_KEY_ENV_VAR));
  assert.equal(await prisma.integrationCredential.count(), 0, "nothing was stored");
  assert.equal(await prisma.appEncryptionKey.count(), 0, "and no key was generated");
});

test("a row for a slug this build does not know blocks nothing", async () => {
  // A leftover row from a build that had a second integration is not a
  // credential anything here uses, so it must not fail Stannp closed.
  await prisma.integrationCredential.create({
    data: {
      slug: "carrier-pigeon",
      algorithm: secretBox.SECRET_BOX_ALGORITHM,
      iv: "notarealiv",
      authTag: "notarealauthtag",
      ciphertext: "notrealciphertext",
      last4: "9999",
    },
  });
  process.env.APP_ENCRYPTION_KEY = "obviously-not-a-32-byte-key";
  process.env.STANNP_API_KEY = ENV_KEY;

  const resolved = await integration.resolveIntegrationKey("stannp");
  assert.ok(resolved.ok, resolved.ok ? "" : resolved.reason);
  assert.equal(resolved.key, ENV_KEY, "the instance still works, on the env fallback");

  // It is also not offered to the UI as a removable credential.
  assert.deepEqual((await integration.listStoredIntegrationCredentials()).map((r) => r.slug), []);
  assert.equal((await integration.unreadableIntegrationCredentials()).size, 0);
});

// ── The audit table (GH #53 acceptance: "audit has no value column") ────────

test("every write is audited in the same transaction, and no row can hold a value", async () => {
  await integration.storeIntegrationCredential("stannp", STORED_KEY);
  await integration.storeIntegrationCredential("stannp", "stannp-test-key-0000-second-4321");
  await integration.clearIntegrationCredential("stannp");

  const audit = await prisma.integrationCredentialAudit.findMany({ orderBy: { id: "asc" } });
  assert.deepEqual(
    audit.map((row) => row.action),
    ["set", "replace", "clear"],
    "three writes, three audit rows, in order",
  );
  for (const row of audit) {
    assert.equal(row.slug, "stannp");
    assert.equal(row.actor, "operator");
    // The strongest form of "never store the value": there is nowhere to put
    // one. Asserted against the REAL column list, so adding a value-shaped
    // column to this model fails here rather than shipping.
    assert.deepEqual(Object.keys(row).sort(), ["action", "actor", "createdAt", "id", "slug"]);
    assert.ok(!JSON.stringify(row).includes(STORED_KEY));
  }
});

test("the write and its audit row share one transaction", async () => {
  // Asserted by making the audit insert fail FOR REAL — the table is dropped —
  // and checking the credential write rolled back with it. Without the shared
  // transaction the credential would be stored with no audit row, the exact
  // state src/lib/secrets/store.ts says it cannot produce, and nothing else in
  // this file would notice.
  //
  // A dropped table rather than a stubbed delegate, because the write runs
  // against the TRANSACTION client (`tx.integrationCredentialAudit`), which is
  // a different object from `prisma.integrationCredentialAudit` — patching the
  // latter changes nothing and the test passes while asserting nothing. That
  // version of this test was written first and is why this note exists.
  await prisma.$executeRawUnsafe(`DROP TABLE "IntegrationCredentialAudit"`);
  try {
    const outcome = await integration.storeIntegrationCredential("stannp", STORED_KEY);
    assert.equal(outcome.ok, false, "a failed audit fails the whole write");
    assert.equal(
      await prisma.integrationCredential.count(),
      0,
      "the credential row rolled back with the audit row",
    );
  } finally {
    // Restored verbatim from the migration, so the rest of the file runs
    // against the real schema rather than a rebuilt approximation.
    await prisma.$executeRawUnsafe(
      `CREATE TABLE "IntegrationCredentialAudit" (
        "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
        "actor" TEXT NOT NULL,
        "action" TEXT NOT NULL,
        "slug" TEXT NOT NULL,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`,
    );
    await prisma.$executeRawUnsafe(
      `CREATE INDEX "IntegrationCredentialAudit_createdAt_idx" ON "IntegrationCredentialAudit"("createdAt")`,
    );
  }
  // The teardown has to actually work, or every later test in this file would
  // be running against a missing table and failing for the wrong reason.
  assert.deepEqual(await integration.storeIntegrationCredential("stannp", STORED_KEY), {
    ok: true,
    action: "set",
  });
  assert.equal(await prisma.integrationCredentialAudit.count(), 1);
});

test("presence for the UI carries a last-4 and a date, never a value or a length", async () => {
  await integration.storeIntegrationCredential("stannp", STORED_KEY);

  const presence = await integration.listStoredIntegrationCredentials();
  assert.equal(presence.length, 1);
  assert.equal(presence[0].slug, "stannp");
  assert.equal(presence[0].last4, "abcd");
  assert.ok(presence[0].savedAt instanceof Date);
  // The field list first, the way tests/email/credentials-db.test.ts does it:
  // a new field on this shape fails here before any needle sweep is reached.
  assert.deepEqual(Object.keys(presence[0]).sort(), ["last4", "savedAt", "slug"]);

  // `savedAt` is held out of the sweep because it is a CLOCK, and the length
  // needle is a two-character string — the flake tests/email/credentials-db
  // documents at length. The field list above already pins that savedAt is the
  // only clock in the shape.
  const serialised = JSON.stringify(presence, (key, value) =>
    key === "savedAt" ? undefined : value,
  );
  assert.ok(!serialised.includes(STORED_KEY));
  assert.ok(!serialised.includes(String(STORED_KEY.length)));
  assert.ok(
    !/\d{4}-\d{2}-\d{2}T/.test(serialised),
    "the needle sweep must not be run over a clock",
  );
});

test("a secret too short to hint at gets no hint rather than most of itself", async () => {
  await integration.storeIntegrationCredential("stannp", "tiny");
  const presence = await integration.listStoredIntegrationCredentials();
  assert.equal(presence[0].last4, "");
});

test("storedIntegrationSecretValues feeds redaction and never throws", async () => {
  assert.deepEqual(await integration.storedIntegrationSecretValues(), [], "nothing stored yet");
  await integration.storeIntegrationCredential("stannp", STORED_KEY);
  assert.deepEqual(await integration.storedIntegrationSecretValues(), [STORED_KEY]);

  // An unreadable store must yield [] rather than throw: this runs on error
  // paths, where a throw would turn a redacted message into an unredacted one.
  process.env.APP_ENCRYPTION_KEY = secretBox.generateKeyMaterial();
  assert.deepEqual(await integration.storedIntegrationSecretValues(), []);
});

test("the email store and the integration store do not see each other's rows", async () => {
  // The reason these are two tables (src/lib/secrets/integration.ts's header).
  // If a Stannp key landed in EmailCredential, every email read path would
  // have to learn to skip it.
  const email = await import("../../src/lib/email/credentials");
  await integration.storeIntegrationCredential("stannp", STORED_KEY);
  await email.storeEmailCredential("smtp2go", "smtp2go-test-key-not-real-0001");

  assert.deepEqual(
    (await email.listStoredCredentials()).map((r) => r.provider),
    ["smtp2go"],
    "the email screen does not offer a Stannp row",
  );
  assert.deepEqual(
    (await integration.listStoredIntegrationCredentials()).map((r) => r.slug),
    ["stannp"],
    "and the snail-mail screen does not offer an email row",
  );
  // Each audit trail records only its own writes.
  assert.deepEqual(
    (await prisma.integrationCredentialAudit.findMany()).map((r) => r.slug),
    ["stannp"],
  );
  assert.deepEqual(
    (await prisma.emailCredentialAudit.findMany()).map((r) => r.provider),
    ["smtp2go"],
  );
  // Both decrypt under the one instance key, independently.
  const stannp = await integration.resolveIntegrationKey("stannp");
  assert.ok(stannp.ok && stannp.key === STORED_KEY);
  const read = await email.readStoredSecrets();
  assert.equal(read.secrets.smtp2goApiKey, "smtp2go-test-key-not-real-0001");
  assert.equal(read.unreadable.size, 0);
});
