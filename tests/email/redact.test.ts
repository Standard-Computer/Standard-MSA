import { test } from "node:test";
import assert from "node:assert/strict";
import {
  describeCredentialPresence,
  describeSecret,
  redactSecrets,
  REDACTED,
  secretsFrom,
} from "../../src/lib/email/redact";

test("redacts secret values taken from the environment", () => {
  // Built at runtime so no high-entropy key-shaped literal lands in the repo
  // (the gitleaks gate would flag it as a real credential).
  const envKey = ["SG", "testenvkeyabcdef1234", "testenvsecretpart5678"].join(".");
  process.env.SENDGRID_API_KEY = envKey;
  try {
    const message = `401 Unauthorized for key ${envKey}`;
    const safe = redactSecrets(message);
    assert.ok(!safe.includes("testenvsecretpart5678"), "key value must be gone");
    assert.ok(safe.includes(REDACTED));
  } finally {
    delete process.env.SENDGRID_API_KEY;
  }
});

test("redacts extra caller-supplied secrets, longest first", () => {
  const long = "secretvalue-and-more";
  const short = "secretvalue";
  const safe = redactSecrets(`a=${long} b=${short}`, [short, long]);
  assert.equal(safe, `a=${REDACTED} b=${REDACTED}`);
});

test("redacts provider-shaped keys even when not in env", () => {
  const sg = redactSecrets("provider said: SG.aaaaaaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbb invalid");
  assert.ok(!sg.includes("SG.aaaaaaaaaaaaaaaaaaaa"), "SendGrid-shaped key must be gone");
  const s2g = redactSecrets("provider said: api-ABCDEFGHIJKLMNOPQRSTUVWX12 invalid");
  assert.ok(!s2g.includes("api-ABCDEFGHIJKLMNOPQRSTUVWX12"), "SMTP2GO-shaped key must be gone");
});

test("short or unset env values are never used as redaction patterns", () => {
  process.env.SMTP_PASSWORD = "abc"; // too short — redacting 'abc' would shred text
  try {
    assert.equal(redactSecrets("abcdef is fine"), "abcdef is fine");
  } finally {
    delete process.env.SMTP_PASSWORD;
  }
});

test("describeSecret reports presence and NOT the length (SHA-5815)", () => {
  // The length went away deliberately. `set (14 chars)` is mild for an API
  // key and a real hint for a password, and the presence contract GH #37
  // item 3 fixes is set / last-4 / date — none of which needs one.
  assert.equal(describeSecret(undefined), "not set");
  assert.equal(describeSecret(""), "not set");
  const described = describeSecret("hunter2hunter2");
  assert.equal(described, "set");
  assert.ok(!described.includes("hunter2"), "never the value");
  assert.ok(!described.includes("14"), "and never the length");
  // Two secrets of different lengths are indistinguishable, which is the point.
  assert.equal(describeSecret("a"), describeSecret("hunter2hunter2hunter2"));
});

test("credential presence names the active source, last-4 and date — never the value", () => {
  const savedAt = new Date("2026-12-03T16:04:05.000Z");

  // Neither source.
  assert.equal(describeCredentialPresence({ envSet: false }), "not set");

  // Env only: the fallback, and it says so.
  assert.equal(describeCredentialPresence({ envSet: true }), "set (from environment)");

  // Stored: last-4 and the date it was saved, on a fixed ISO day so the
  // string is identical in a test, a screenshot and a support ticket.
  assert.equal(
    describeCredentialPresence({ stored: { last4: "0000", savedAt }, envSet: false }),
    "set · ••••0000 · saved 2026-12-03",
  );

  // Both set: stored WINS (config.ts inverts precedence for credentials), so
  // the sentence has to say the env value is not the one in use.
  const both = describeCredentialPresence({ stored: { last4: "0000", savedAt }, envSet: true });
  assert.match(both, /••••0000/);
  assert.match(both, /environment value is ignored/);

  // A secret too short for a hint gets presence and date, not half of itself.
  const short = describeCredentialPresence({ stored: { last4: "", savedAt }, envSet: false });
  assert.equal(short, "set · saved 2026-12-03");
  assert.ok(!short.includes("••••"));

  // No sentence here can carry a length.
  for (const sentence of [both, short, describeCredentialPresence({ envSet: true })]) {
    assert.doesNotMatch(sentence, /\d+ chars/);
  }
});

test("an UNREADABLE stored row says so and points at Clear, never 'set' (SHA-5828)", () => {
  const savedAt = new Date("2026-12-03T16:04:05.000Z");
  const unreadable = describeCredentialPresence({
    stored: { last4: "0000", savedAt },
    envSet: false,
    unreadable: true,
  });

  // The defect this replaces: a row nothing can decrypt rendered as a cheerful
  // `set · ••••0000 · saved …`, so the operator had no way to tell from the
  // screen that the credential was dead.
  assert.doesNotMatch(unreadable, /^set/, "it must not open by claiming the credential is set");
  assert.match(unreadable, /UNREADABLE/);
  assert.match(unreadable, /Clear it below/, "the recovery is named, and it is on this screen");

  // The last-4 and the date survive: they are how an operator recognises WHICH
  // credential to clear when more than one is stored.
  assert.match(unreadable, /••••0000/);
  assert.match(unreadable, /saved 2026-12-03/);
  assert.doesNotMatch(unreadable, /\d+ chars/);

  // `unreadable` is ignored with nothing stored — there is no row to fault, so
  // the env fallback's own sentence must not be overwritten by this one.
  assert.equal(
    describeCredentialPresence({ envSet: true, unreadable: true }),
    "set (from environment)",
  );
  assert.equal(describeCredentialPresence({ envSet: false, unreadable: true }), "not set");

  // An env var set alongside an unreadable row does NOT mean env is in use:
  // getEmailConfig() fails that provider closed rather than degrading to it,
  // so the sentence must not claim the stored value is merely "ignored".
  const withEnv = describeCredentialPresence({
    stored: { last4: "0000", savedAt },
    envSet: true,
    unreadable: true,
  });
  assert.match(withEnv, /UNREADABLE/);
  assert.doesNotMatch(withEnv, /environment value is ignored/);
});

test("secretsFrom collects every resolved secret, so no call site hand-lists them", () => {
  // The guardrail: a secret ADDED to ResolvedEmailConfig.secrets is redacted
  // at every call site without touching one of them, because they all pass
  // this helper rather than their own list.
  const secrets = {
    smtp2goApiKey: "stored-smtp2go-value-0001",
    sendgridApiKey: undefined,
    smtpPassword: "stored-smtp-value-0002",
    webhookSecret: "webhook-value-0003",
    sendgridWebhookPublicKey: undefined,
  };
  const collected = secretsFrom({ secrets }).sort();
  assert.deepEqual(collected, [
    "stored-smtp-value-0002",
    "stored-smtp2go-value-0001",
    "webhook-value-0003",
  ]);

  // And the values it collects really are removed — including a STORED one,
  // which redactSecrets() cannot find in process.env by itself.
  const quoted = "535 auth failed for stored-smtp-value-0002";
  assert.ok(!redactSecrets(quoted, collected).includes("stored-smtp-value-0002"));
  assert.ok(
    redactSecrets(quoted).includes("stored-smtp-value-0002"),
    "without the extras it would leak — which is why every call site passes them",
  );
});
