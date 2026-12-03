// Stored provider credentials against a real database (SHA-5815, GH #37).
//
// Everything here runs the REAL store/read/clear path against a freshly
// migrated throwaway SQLite file: encryption, the first-boot key, the
// stored-wins-over-env inversion, the fail-closed behaviour on a key that no
// longer matches, and the audit table's inability to hold a value. Node's
// test runner gives each file its own process, so the env set here never
// leaks into another test file.
//
// Fakes only, and deliberately not shaped like a real provider key (gitleaks
// is a required check; redact.ts hunts `SG.x.y` and `api-<24+>`).

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5815-credentials-"));
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.EMAIL_PROVIDER = "smtp2go";
process.env.EMAIL_FROM = "msa@example.com";
// The whole point of the card: a fresh deploy with none of these set.
delete process.env.SMTP2GO_API_KEY;
delete process.env.SENDGRID_API_KEY;
delete process.env.SMTP_PASSWORD;
delete process.env.APP_ENCRYPTION_KEY;
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

const STORED_KEY = "stored-smtp2go-key-not-real-0001";
const STORED_PASSWORD = "not-a-real-password-0000";
const ENV_KEY = "env-smtp2go-key-not-real-0002";

// Imported dynamically so the modules initialise after DATABASE_URL is set.
let prisma: typeof import("../../src/lib/db").prisma;
let credentials: typeof import("../../src/lib/email/credentials");
let config: typeof import("../../src/lib/email/config");
let appKey: typeof import("../../src/lib/crypto/appKey");
let secretBox: typeof import("../../src/lib/crypto/secretBox");

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  credentials = await import("../../src/lib/email/credentials");
  config = await import("../../src/lib/email/config");
  appKey = await import("../../src/lib/crypto/appKey");
  secretBox = await import("../../src/lib/crypto/secretBox");
});

beforeEach(async () => {
  await prisma.emailCredentialAudit.deleteMany();
  await prisma.emailCredential.deleteMany();
  await prisma.appEncryptionKey.deleteMany();
  delete process.env.SMTP2GO_API_KEY;
  delete process.env.APP_ENCRYPTION_KEY;
});

after(async () => {
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

test("first boot with no env key: the write generates and persists one", async () => {
  assert.equal(await prisma.appEncryptionKey.count(), 0, "no key before the first write");

  const outcome = await credentials.storeEmailCredential("smtp2go", STORED_KEY);
  assert.deepEqual(outcome, { ok: true, action: "set" });

  const keyRows = await prisma.appEncryptionKey.findMany();
  assert.equal(keyRows.length, 1, "exactly one key row");
  assert.equal(keyRows[0].id, appKey.APP_KEY_ROW_ID, "on the fixed primary key");
  assert.equal(keyRows[0].algorithm, secretBox.SECRET_BOX_ALGORITHM);

  // The credential round-trips through the database, and the row holds
  // ciphertext rather than the value.
  const read = await credentials.readStoredSecrets();
  assert.ok(read.ok);
  assert.equal(read.secrets.smtp2goApiKey, STORED_KEY);
  const row = await prisma.emailCredential.findUniqueOrThrow({ where: { provider: "smtp2go" } });
  assert.ok(!JSON.stringify(row).includes(STORED_KEY), "no column holds the plaintext");
  assert.equal(row.last4, "0001", "the UI hint is the last four characters");
});

test("a second write does not mint a second key", async () => {
  await credentials.storeEmailCredential("smtp2go", STORED_KEY);
  const first = await prisma.appEncryptionKey.findUniqueOrThrow({
    where: { id: appKey.APP_KEY_ROW_ID },
  });
  await credentials.storeEmailCredential("smtp", STORED_PASSWORD);
  const after = await prisma.appEncryptionKey.findMany();
  assert.equal(after.length, 1);
  assert.equal(after[0].key, first.key, "the existing key is reused, never replaced");

  // Both credentials coexist and both decrypt — an operator can keep two and
  // switch provider without re-pasting either.
  const read = await credentials.readStoredSecrets();
  assert.ok(read.ok);
  assert.equal(read.secrets.smtp2goApiKey, STORED_KEY);
  assert.equal(read.secrets.smtpPassword, STORED_PASSWORD);
});

test("a stored credential beats the env var, and the source says which", async () => {
  process.env.SMTP2GO_API_KEY = ENV_KEY;

  // Env only, first: the fallback still works exactly as before this lane.
  let state = await config.getEmailConfig();
  assert.ok(state.configured);
  assert.equal(state.config.secrets.smtp2goApiKey, ENV_KEY);
  assert.equal(state.config.secretSources.smtp2goApiKey, "environment");

  await credentials.storeEmailCredential("smtp2go", STORED_KEY);
  state = await config.getEmailConfig();
  assert.ok(state.configured);
  assert.equal(state.config.secrets.smtp2goApiKey, STORED_KEY, "stored wins over env");
  assert.equal(state.config.secretSources.smtp2goApiKey, "stored");
});

test("env-wins still holds for every NON-secret setting", async () => {
  // The inversion is narrow on purpose; this is the half that must not move.
  await prisma.emailProviderConfig.deleteMany();
  await prisma.emailProviderConfig.create({
    data: {
      provider: "sendgrid",
      fromAddress: "row@example.com",
      settingsJson: JSON.stringify({ smtpHost: "mail.row.example" }),
      active: true,
    },
  });
  process.env.SMTP_HOST = "mail.env.example";
  try {
    await credentials.storeEmailCredential("smtp2go", STORED_KEY);
    const state = await config.getEmailConfig();
    assert.ok(state.configured);
    // EMAIL_PROVIDER/EMAIL_FROM are set at the top of this file.
    assert.equal(state.config.provider, "smtp2go", "env provider beat the row");
    assert.equal(state.config.fromAddress, "msa@example.com", "env from-address beat the row");
    assert.equal(state.config.smtp.host, "mail.env.example", "env host beat the row");
  } finally {
    delete process.env.SMTP_HOST;
    await prisma.emailProviderConfig.deleteMany();
  }
});

test("replace overwrites the row; last4 moves and the old value is gone", async () => {
  await credentials.storeEmailCredential("smtp2go", STORED_KEY);
  const before = await prisma.emailCredential.findUniqueOrThrow({ where: { provider: "smtp2go" } });

  const replacement = "replacement-smtp2go-key-not-real-9999";
  const outcome = await credentials.storeEmailCredential("smtp2go", replacement);
  assert.deepEqual(outcome, { ok: true, action: "replace" }, "the audit action is replace, not set");

  const rows = await prisma.emailCredential.findMany();
  assert.equal(rows.length, 1, "replace overwrites rather than appending");
  assert.equal(rows[0].last4, "9999");
  assert.ok(!secretBox.sameCiphertext(before, rows[0]), "the ciphertext really changed");

  // The old value no longer resolves as the active secret.
  const read = await credentials.readStoredSecrets();
  assert.ok(read.ok);
  assert.equal(read.secrets.smtp2goApiKey, replacement);
  assert.notEqual(read.secrets.smtp2goApiKey, STORED_KEY);
});

test("clear removes the stored value and falls back to env, then unconfigured", async () => {
  await credentials.storeEmailCredential("smtp2go", STORED_KEY);
  process.env.SMTP2GO_API_KEY = ENV_KEY;

  assert.deepEqual(await credentials.clearEmailCredential("smtp2go"), { ok: true, cleared: true });
  assert.equal(await prisma.emailCredential.count(), 0);

  let state = await config.getEmailConfig();
  assert.ok(state.configured, "the env fallback takes over");
  assert.equal(state.config.secrets.smtp2goApiKey, ENV_KEY);
  assert.equal(state.config.secretSources.smtp2goApiKey, "environment");

  // …and with no env var either, back to an unconfigured state that names
  // the screen first and the variable second.
  delete process.env.SMTP2GO_API_KEY;
  state = await config.getEmailConfig();
  assert.equal(state.configured, false);
  assert.ok(!state.configured && state.reason.includes("Settings → Email"));
  assert.ok(!state.configured && state.reason.includes("SMTP2GO_API_KEY"));
});

test("clearing nothing is not an error and writes no audit row", async () => {
  assert.deepEqual(await credentials.clearEmailCredential("sendgrid"), { ok: true, cleared: false });
  assert.equal(await prisma.emailCredentialAudit.count(), 0, "nothing changed, so nothing audited");
});

test("a credential that no longer decrypts fails CLOSED, never to the env value", async () => {
  await credentials.storeEmailCredential("smtp2go", STORED_KEY);
  // The operator sets an env key AFTER storing — the realistic way to lose
  // the key the ciphertext was written under.
  process.env.APP_ENCRYPTION_KEY = secretBox.generateKeyMaterial();
  process.env.SMTP2GO_API_KEY = ENV_KEY;

  const read = await credentials.readStoredSecrets();
  assert.equal(read.ok, false, "an undecryptable credential is a failure, not an absence");
  assert.ok(!read.ok && read.reason.includes(appKey.APP_KEY_ENV_VAR));

  const state = await config.getEmailConfig();
  assert.equal(state.configured, false, "the whole resolution fails closed");
  // The crucial half: it must NOT quietly send under the env credential while
  // the screen reports a stored one.
  assert.ok(!state.configured && !state.reason.includes(ENV_KEY));
  assert.ok(!state.configured && !state.reason.includes(STORED_KEY));
});

test("a present but unparsable APP_ENCRYPTION_KEY fails closed, it does not fall through", async () => {
  process.env.APP_ENCRYPTION_KEY = "obviously-not-a-32-byte-key";
  const outcome = await credentials.storeEmailCredential("smtp2go", STORED_KEY);
  assert.equal(outcome.ok, false, "a typo'd key must not write under a generated one");
  assert.ok(!outcome.ok && outcome.reason.includes(appKey.APP_KEY_ENV_VAR));
  assert.equal(await prisma.emailCredential.count(), 0, "nothing was stored");
  assert.equal(await prisma.appEncryptionKey.count(), 0, "and no key was generated");
});

test("an env key is used in preference to a persisted one", async () => {
  const material = secretBox.generateKeyMaterial();
  process.env.APP_ENCRYPTION_KEY = material;
  await credentials.storeEmailCredential("smtp2go", STORED_KEY);
  assert.equal(await prisma.appEncryptionKey.count(), 0, "an env key means nothing is persisted");

  const resolved = await appKey.readAppEncryptionKey();
  assert.ok(resolved.ok && resolved.source === "environment");
  const read = await credentials.readStoredSecrets();
  assert.ok(read.ok && read.secrets.smtp2goApiKey === STORED_KEY);
});

test("every write is audited in the same transaction, and no row can hold a value", async () => {
  await credentials.storeEmailCredential("smtp2go", STORED_KEY);
  await credentials.storeEmailCredential("smtp2go", STORED_PASSWORD);
  await credentials.clearEmailCredential("smtp2go");

  const audit = await prisma.emailCredentialAudit.findMany({ orderBy: { id: "asc" } });
  assert.deepEqual(
    audit.map((row) => row.action),
    ["set", "replace", "clear"],
  );
  for (const row of audit) {
    assert.equal(row.provider, "smtp2go");
    assert.equal(row.actor, credentials.CREDENTIAL_ACTOR);
    // The strongest form of "never store the value": there is nowhere to put
    // one. Asserted against the real column list, so adding a value-shaped
    // column to this model fails here.
    assert.deepEqual(Object.keys(row).sort(), ["action", "actor", "createdAt", "id", "provider"]);
    assert.ok(!JSON.stringify(row).includes(STORED_KEY));
    assert.ok(!JSON.stringify(row).includes(STORED_PASSWORD));
  }
});

test("presence for the UI carries a last-4 and a date, never a value or a length", async () => {
  await credentials.storeEmailCredential("smtp2go", STORED_KEY);
  await credentials.storeEmailCredential("smtp", "tiny");

  const presence = await credentials.listStoredCredentials();
  assert.deepEqual(
    presence.map((p) => p.provider).sort(),
    ["smtp", "smtp2go"],
  );
  const smtp2go = presence.find((p) => p.provider === "smtp2go");
  assert.equal(smtp2go?.last4, "0001");
  assert.ok(smtp2go?.savedAt instanceof Date);
  // A secret too short to hint at gets no hint rather than most of itself.
  assert.equal(presence.find((p) => p.provider === "smtp")?.last4, "");
  const serialised = JSON.stringify(presence);
  assert.ok(!serialised.includes(STORED_KEY));
  assert.ok(!serialised.includes(String(STORED_KEY.length)));
});

test("storedSecretValues feeds redaction and never throws", async () => {
  assert.deepEqual(await credentials.storedSecretValues(), [], "nothing stored yet");
  await credentials.storeEmailCredential("smtp2go", STORED_KEY);
  assert.deepEqual(await credentials.storedSecretValues(), [STORED_KEY]);

  // An unreadable store must yield [] rather than throw: this runs on error
  // paths, where a throw would turn a redacted message into an unredacted one.
  process.env.APP_ENCRYPTION_KEY = secretBox.generateKeyMaterial();
  assert.deepEqual(await credentials.storedSecretValues(), []);
});

test("every registry slug has a credential field, so a fourth provider cannot be forgotten", async () => {
  const { providerSlugs } = await import("../../src/lib/email/registry");
  const { PROVIDER_SECRET_FIELD } = await import("../../src/lib/email/types");
  for (const slug of providerSlugs()) {
    assert.ok(
      credentials.isCredentialSlug(slug),
      `provider "${slug}" has no entry in PROVIDER_SECRET_FIELD — add the field its credential fills`,
    );
  }
  // And no orphan entries pointing at a provider that no longer exists.
  assert.deepEqual(
    Object.keys(PROVIDER_SECRET_FIELD).filter((slug) => !providerSlugs().includes(slug)),
    [],
  );
  assert.deepEqual(credentials.credentialSlugs(), providerSlugs());
});
