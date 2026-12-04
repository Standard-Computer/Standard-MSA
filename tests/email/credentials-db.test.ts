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

import { sameCiphertext } from "../crypto/_sealed";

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
  assert.equal(read.storeError, undefined);
  assert.equal(read.unreadable.size, 0, "nothing unreadable");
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
  assert.equal(read.storeError, undefined);
  assert.equal(read.unreadable.size, 0, "both rows decrypted");
  assert.equal(read.secrets.smtp2goApiKey, STORED_KEY);
  assert.equal(read.secrets.smtpPassword, STORED_PASSWORD);
});

test("a stored credential beats the env var", async () => {
  process.env.SMTP2GO_API_KEY = ENV_KEY;

  // Env only, first: the fallback still works exactly as before this lane.
  let state = await config.getEmailConfig();
  assert.ok(state.configured);
  assert.equal(state.config.secrets.smtp2goApiKey, ENV_KEY);

  await credentials.storeEmailCredential("smtp2go", STORED_KEY);
  state = await config.getEmailConfig();
  assert.ok(state.configured);
  assert.equal(state.config.secrets.smtp2goApiKey, STORED_KEY, "stored wins over env");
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
  assert.ok(!sameCiphertext(before, rows[0]), "the ciphertext really changed");

  // The old value no longer resolves as the active secret.
  const read = await credentials.readStoredSecrets();
  assert.equal(read.storeError, undefined);
  assert.equal(read.unreadable.size, 0, "the replacement decrypts");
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

// ── The fail-closed PAIR (SHA-5828) ─────────────────────────────────────────
//
// One unreadable credential, two outcomes, and which one you get depends on a
// single thing: whether the row belongs to the provider this instance is
// actually sending with.
//
// Both halves are load-bearing and they pull in OPPOSITE directions, which is
// why they are written as a pair rather than one test each. Scoping the
// fail-closed too widely kills every send on the instance over a credential
// nobody transmits (the SHA-5828 defect). Scoping it too narrowly — or
// "fixing" it by letting the active provider degrade to its env var — is the
// worse bug, because mail then goes out under a credential the screen does not
// report as active. Delete either half and the other stops pinning anything.

test("ACTIVE provider's credential no longer decrypts: fails CLOSED, never to the env value", async () => {
  await credentials.storeEmailCredential("smtp2go", STORED_KEY);
  // The operator sets an env key AFTER storing — the realistic way to lose
  // the key the ciphertext was written under.
  process.env.APP_ENCRYPTION_KEY = secretBox.generateKeyMaterial();
  process.env.SMTP2GO_API_KEY = ENV_KEY;

  const read = await credentials.readStoredSecrets();
  assert.equal(read.storeError, undefined, "the STORE is fine; one row in it is not");
  assert.equal(read.secrets.smtp2goApiKey, undefined, "an undecryptable row yields no value");
  // The row is named, rather than collapsed into one instance-wide verdict.
  assert.deepEqual([...read.unreadable.keys()], ["smtp2go"]);
  assert.ok(read.unreadable.get("smtp2go")?.includes(appKey.APP_KEY_ENV_VAR));

  // EMAIL_PROVIDER is smtp2go (set at the top of this file), so this IS the
  // active provider and the whole resolution still fails closed.
  const state = await config.getEmailConfig();
  assert.equal(state.configured, false, "the whole resolution fails closed");
  assert.ok(!state.configured && state.reason.includes("smtp2go"), "and it names the provider");
  // The crucial half: it must NOT quietly send under the env credential while
  // the screen reports a stored one.
  assert.ok(!state.configured && !state.reason.includes(ENV_KEY));
  assert.ok(!state.configured && !state.reason.includes(STORED_KEY));
});

test("an INACTIVE provider's credential no longer decrypts: the active one still sends", async () => {
  // The SHA-5828 repro, step for step, following ARCHITECTURE.md's own advice.
  // (1) No env key yet: storing SendGrid generates and persists one.
  await credentials.storeEmailCredential("sendgrid", "stored-sendgrid-key-not-real-0003");
  assert.equal(await prisma.appEncryptionKey.count(), 1);

  // (2) The operator then sets APP_ENCRYPTION_KEY for real at-rest separation.
  process.env.APP_ENCRYPTION_KEY = secretBox.generateKeyMaterial();

  // (3) They switch to SMTP2GO and paste its key — sealed under the env key,
  //     so it decrypts perfectly. SendGrid is never touched again.
  await credentials.storeEmailCredential("smtp2go", STORED_KEY);

  const read = await credentials.readStoredSecrets();
  assert.equal(read.storeError, undefined);
  assert.deepEqual([...read.unreadable.keys()], ["sendgrid"], "only the stale row is unreadable");
  assert.equal(read.secrets.sendgridApiKey, undefined, "and it yields no value");
  assert.equal(read.secrets.smtp2goApiKey, STORED_KEY, "while the active one reads fine");

  // (4) Before the fix this was `configured: false` with the sendgrid reason —
  //     every MSA send, update notice and liveness mail dead on an instance
  //     whose chosen provider's credential was perfect.
  const state = await config.getEmailConfig();
  assert.ok(state.configured, `an unused provider's stale row killed all email: ${
    state.configured ? "" : state.reason
  }`);
  assert.equal(state.config.provider, "smtp2go");
  assert.equal(state.config.secrets.smtp2goApiKey, STORED_KEY, "the adapter gets the real key");
  assert.equal(state.config.secrets.sendgridApiKey, undefined, "and nothing for the stale slug");

  // Recovery stays available: Clear renders from the row list, which does not
  // depend on the key, so the unreadable row can always be removed.
  const presence = await credentials.listStoredCredentials();
  assert.ok(presence.some((row) => row.provider === "sendgrid"), "Clear can still reach it");
  assert.deepEqual([...(await credentials.unreadableCredentials()).keys()], ["sendgrid"]);
});

test("the fail-closed gate follows the ACTIVE provider, env over the saved row", async () => {
  // Same unreadable row, opposite verdicts, decided only by which provider is
  // active — so the gate cannot be keyed on "any unreadable row exists", and
  // its precedence cannot drift from resolveEmailConfig()'s.
  await credentials.storeEmailCredential("sendgrid", "stored-sendgrid-key-not-real-0003");
  process.env.APP_ENCRYPTION_KEY = secretBox.generateKeyMaterial();
  await credentials.storeEmailCredential("smtp2go", STORED_KEY);
  await prisma.emailProviderConfig.create({
    data: { provider: "sendgrid", fromAddress: "row@example.com", settingsJson: "{}", active: true },
  });
  const savedProvider = process.env.EMAIL_PROVIDER;
  try {
    // The row picks the provider whose credential is unreadable -> closed.
    delete process.env.EMAIL_PROVIDER;
    let state = await config.getEmailConfig();
    assert.equal(state.configured, false, "the row's provider is the unreadable one");
    assert.ok(!state.configured && state.reason.includes("sendgrid"));

    // Env overrides it with a provider whose credential is fine -> configured.
    process.env.EMAIL_PROVIDER = "smtp2go";
    state = await config.getEmailConfig();
    assert.ok(state.configured, "env wins, and smtp2go's credential reads fine");
    assert.equal(state.config.provider, "smtp2go");

    // And the helper both sides resolve through agrees with that precedence.
    assert.equal(
      config.activeEmailProvider({ EMAIL_PROVIDER: "smtp2go" }, { provider: "sendgrid" }),
      "smtp2go",
    );
    assert.equal(config.activeEmailProvider({}, { provider: "sendgrid" }), "sendgrid");
  } finally {
    if (savedProvider === undefined) delete process.env.EMAIL_PROVIDER;
    else process.env.EMAIL_PROVIDER = savedProvider;
    await prisma.emailProviderConfig.deleteMany();
  }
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
  assert.equal(read.storeError, undefined);
  assert.equal(read.unreadable.size, 0);
  assert.equal(read.secrets.smtp2goApiKey, STORED_KEY);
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

  // "Never a length" is asserted against the real field list first, the way the
  // audit test above does it. A needle sweep of the serialised blob cannot tell
  // a leaked length from a coincidence, and it cannot see a length hidden in a
  // field shaped differently from the needle; pinning the field list means a
  // new field on this shape fails here before the sweep is even reached.
  for (const row of presence) {
    assert.deepEqual(Object.keys(row).sort(), ["last4", "provider", "savedAt"]);
  }

  // `savedAt` is held out of the needle sweep below because it is a clock, and
  // `String(STORED_KEY.length)` is the two-character needle "32". "32" occurs
  // in 188620 of the 3600000 ms-resolution instants in any hour — 5.2394%, one
  // run in 19 — via seconds == 32, minutes == 32, or a millisecond field
  // containing "32"; the hour field (00-23) and the ':'/'.' separators
  // contribute none. So the old whole-blob sweep failed about one CI run in 19
  // on code that leaked nothing, and from 2032-01-01 it would have failed every
  // run, because the year itself carries "32".
  //
  // Holding it out costs no coverage: the field list above pins that `savedAt`
  // is the only clock in the shape, and the `instanceof Date` assertion above
  // pins that it is a Date rather than a number smuggled in under that name.
  const serialised = JSON.stringify(presence, (key, value) =>
    key === "savedAt" ? undefined : value,
  );
  assert.ok(!serialised.includes(STORED_KEY));
  assert.ok(!serialised.includes(String(STORED_KEY.length)));
  // And the hold-out has to actually happen: if the replacer above is dropped,
  // the flake comes back, so fail now rather than one run in 19 from now.
  assert.ok(
    !/\d{4}-\d{2}-\d{2}T/.test(serialised),
    "the needle sweep must not be run over a clock",
  );
});

test("storedSecretValues feeds redaction and never throws", async () => {
  assert.deepEqual(await credentials.storedSecretValues(), [], "nothing stored yet");
  await credentials.storeEmailCredential("smtp2go", STORED_KEY);
  assert.deepEqual(await credentials.storedSecretValues(), [STORED_KEY]);

  // An unreadable store must yield [] rather than throw: this runs on error
  // paths, where a throw would turn a redacted message into an unredacted one.
  process.env.APP_ENCRYPTION_KEY = secretBox.generateKeyMaterial();
  assert.deepEqual(await credentials.storedSecretValues(), []);

  // A PARTIAL read still redacts what it could read (SHA-5828). Under the old
  // all-or-nothing read one stale row disabled redaction of every other stored
  // credential — exactly backwards for a helper that only runs on error paths.
  await credentials.storeEmailCredential("smtp", STORED_PASSWORD);
  const values = await credentials.storedSecretValues();
  assert.deepEqual(values, [STORED_PASSWORD], "the readable row is still redacted");
  assert.ok(!values.includes(STORED_KEY), "and the unreadable one contributes nothing");
});

test("a row for a slug this build does not know blocks nothing", async () => {
  // A leftover row from a build that had a fourth provider is not a credential
  // any provider here sends with, so it must not fail anyone closed. The key
  // below is UNPARSABLE, which is the case that separates the two designs:
  // the old all-or-nothing read resolved the key for the whole store and
  // returned one `ok: false` the moment it could not, so an unusable slug took
  // the entire instance down. The partial read reports per slug, and there is
  // no known slug here to report.
  await prisma.emailCredential.create({
    data: {
      provider: "carrier-pigeon",
      algorithm: secretBox.SECRET_BOX_ALGORITHM,
      iv: "notarealiv",
      authTag: "notarealauthtag",
      ciphertext: "notrealciphertext",
      last4: "9999",
    },
  });
  process.env.APP_ENCRYPTION_KEY = "obviously-not-a-32-byte-key";
  process.env.SMTP2GO_API_KEY = ENV_KEY;

  const read = await credentials.readStoredSecrets();
  assert.equal(read.storeError, undefined, "an unusable slug is not a store failure");
  assert.equal(read.unreadable.size, 0, "an unknown slug is not reported as unreadable");
  assert.deepEqual(read.secrets, {}, "and yields no secret");

  // The instance still sends, on the env fallback.
  const state = await config.getEmailConfig();
  assert.ok(state.configured, state.configured ? "" : state.reason);
  assert.equal(state.config.secrets.smtp2goApiKey, ENV_KEY);

  // It is also not offered to the UI as a clearable credential.
  const presence = await credentials.listStoredCredentials();
  assert.deepEqual(presence.map((row) => row.provider), []);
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
