import { test } from "node:test";
import assert from "node:assert/strict";
import { activeEmailProvider, resolveEmailConfig } from "../../src/lib/email/config";

// activeEmailProvider() is the single expression BOTH resolveEmailConfig() and
// getEmailConfig() resolve the provider through (SHA-5828). getEmailConfig()
// keys its fail-closed gate on it, so a drift here would guard a different
// provider than the one used to send — pinned directly rather than only
// through its two callers.
test("activeEmailProvider: env wins over the row, and it trims", () => {
  assert.equal(activeEmailProvider({}, {}), undefined, "neither source");
  assert.equal(activeEmailProvider({}, { provider: "sendgrid" }), "sendgrid", "row only");
  assert.equal(activeEmailProvider({ EMAIL_PROVIDER: "smtp" }, {}), "smtp", "env only");
  assert.equal(
    activeEmailProvider({ EMAIL_PROVIDER: "smtp2go" }, { provider: "sendgrid" }),
    "smtp2go",
    "env wins",
  );

  // Trimmed: a trailing newline is what a copy-pasted .env line carries, and
  // an untrimmed "smtp2go\n" matches no registry slug, so the instance would
  // report Unknown provider for a value that looks correct in the dashboard.
  assert.equal(activeEmailProvider({ EMAIL_PROVIDER: " smtp2go\n" }, {}), "smtp2go");

  // Whitespace-only is not a choice; the row still gets to answer.
  assert.equal(activeEmailProvider({ EMAIL_PROVIDER: "   " }, { provider: "smtp" }), "smtp");
});

// …and end to end through the resolver, so the trim is load-bearing and not
// merely asserted on the helper.
test("a copy-pasted EMAIL_PROVIDER with whitespace still resolves", () => {
  const state = resolveEmailConfig({
    EMAIL_PROVIDER: "  smtp2go\n",
    EMAIL_FROM: "a@b.co",
    SMTP2GO_API_KEY: "env-value-0001",
  });
  assert.ok(state.configured, state.configured ? "" : state.reason);
  assert.equal(state.config.provider, "smtp2go");
});

test("unconfigured when no provider anywhere", () => {
  const state = resolveEmailConfig({});
  assert.equal(state.configured, false);
  if (!state.configured) assert.match(state.reason, /EMAIL_PROVIDER/);
});

test("unknown provider fails loudly and names the valid ones", () => {
  const state = resolveEmailConfig({ EMAIL_PROVIDER: "pigeon", EMAIL_FROM: "a@b.co" });
  assert.equal(state.configured, false);
  if (!state.configured) assert.match(state.reason, /smtp2go, sendgrid, smtp/);
});

test("provider without its key is unconfigured, reason names the env var not the value", () => {
  for (const [provider, envVar] of [
    ["smtp2go", "SMTP2GO_API_KEY"],
    ["sendgrid", "SENDGRID_API_KEY"],
  ] as const) {
    const state = resolveEmailConfig({ EMAIL_PROVIDER: provider, EMAIL_FROM: "a@b.co" });
    assert.equal(state.configured, false);
    if (!state.configured) assert.ok(state.reason.includes(envVar), `reason names ${envVar}`);
  }
});

test("selects smtp2go from env", () => {
  const state = resolveEmailConfig({
    EMAIL_PROVIDER: "smtp2go",
    EMAIL_FROM: "msa@example.com",
    SMTP2GO_API_KEY: "api-TESTTESTTESTTESTTESTTEST00",
  });
  assert.equal(state.configured, true);
  if (state.configured) {
    assert.equal(state.config.provider, "smtp2go");
    assert.equal(state.config.fromAddress, "msa@example.com");
  }
});

test("env wins over DB settings; DB fills gaps", () => {
  const state = resolveEmailConfig(
    { EMAIL_PROVIDER: "smtp", SMTP_HOST: "mail.env.example" },
    { provider: "sendgrid", fromAddress: "db@example.com", smtpHost: "mail.db.example", smtpPort: 2525 },
  );
  assert.equal(state.configured, true);
  if (state.configured) {
    assert.equal(state.config.provider, "smtp"); // env beat the DB row
    assert.equal(state.config.fromAddress, "db@example.com"); // DB filled the gap
    assert.equal(state.config.smtp.host, "mail.env.example");
    assert.equal(state.config.smtp.port, 2525);
  }
});

test("smtp without a host is unconfigured", () => {
  const state = resolveEmailConfig({ EMAIL_PROVIDER: "smtp", EMAIL_FROM: "a@b.co" });
  assert.equal(state.configured, false);
  if (!state.configured) assert.match(state.reason, /SMTP_HOST/);
});

test("no secret value ever appears in an unconfigured reason", () => {
  const key = "SG.leakyleakyleakyleak.leakyleakyleakyleak";
  // Misconfigured on purpose: key present but provider missing its from-address.
  const state = resolveEmailConfig({ EMAIL_PROVIDER: "sendgrid", SENDGRID_API_KEY: key });
  assert.equal(state.configured, false);
  if (!state.configured) assert.ok(!state.reason.includes(key));
});

// ── Stored credentials, and the narrow precedence inversion (SHA-5815) ──────
//
// resolveEmailConfig() stays PURE: the decrypted secrets arrive as a third
// argument, so every rule below is a unit test with no database and no key.

test("a stored credential wins over the env var", () => {
  const env = {
    EMAIL_PROVIDER: "smtp2go",
    EMAIL_FROM: "a@b.co",
    SMTP2GO_API_KEY: "env-value-0001",
  };
  const state = resolveEmailConfig(env, {}, { smtp2goApiKey: "stored-value-0002" });
  assert.equal(state.configured, true);
  if (state.configured) {
    assert.equal(state.config.secrets.smtp2goApiKey, "stored-value-0002");
  }
});

test("env is the fallback when nothing is stored", () => {
  const env = {
    EMAIL_PROVIDER: "smtp2go",
    EMAIL_FROM: "a@b.co",
    SMTP2GO_API_KEY: "env-value-0001",
  };
  for (const stored of [undefined, {}, { smtp2goApiKey: "" }]) {
    const state = resolveEmailConfig(env, {}, stored);
    assert.equal(state.configured, true);
    if (state.configured) {
      assert.equal(state.config.secrets.smtp2goApiKey, "env-value-0001");
      }
  }
});

test("a stored credential alone configures the instance — the one-click case", () => {
  // No credential env var at all, which is the whole point of GH #37.
  const state = resolveEmailConfig(
    { EMAIL_PROVIDER: "sendgrid", EMAIL_FROM: "a@b.co" },
    {},
    { sendgridApiKey: "stored-value-0003" },
  );
  assert.equal(state.configured, true);
  if (state.configured) {
    assert.equal(state.config.secrets.sendgridApiKey, "stored-value-0003");
  }
});

test("the inversion is narrow: every NON-secret setting still has env winning", () => {
  // This is the half that must not move with the credentials. envPinnedSettings()
  // in setupGuide.ts mirrors it, and tests/email/setupGuide.test.ts cross-checks
  // that mirror against this function — so loosening either side fails there too.
  const state = resolveEmailConfig(
    {
      EMAIL_PROVIDER: "smtp",
      EMAIL_FROM: "env@b.co",
      SMTP_HOST: "mail.env.example",
      SMTP_PORT: "2526",
      SMTP_USERNAME: "env-user",
      SMTP_SECURE: "true",
    },
    {
      provider: "sendgrid",
      fromAddress: "row@b.co",
      smtpHost: "mail.row.example",
      smtpPort: 2525,
      smtpUsername: "row-user",
      smtpSecure: false,
    },
    { smtpPassword: "stored-value-0004" },
  );
  assert.equal(state.configured, true);
  if (state.configured) {
    assert.equal(state.config.provider, "smtp");
    assert.equal(state.config.fromAddress, "env@b.co");
    assert.equal(state.config.smtp.host, "mail.env.example");
    assert.equal(state.config.smtp.port, 2526);
    assert.equal(state.config.smtp.username, "env-user");
    assert.equal(state.config.smtp.secure, true);
    // …while the credential alongside them came from the store.
    assert.equal(state.config.secrets.smtpPassword, "stored-value-0004");
  }
});

test("webhook secrets stay env-only, with no stored slot to come from", () => {
  const state = resolveEmailConfig(
    {
      EMAIL_PROVIDER: "smtp2go",
      EMAIL_FROM: "a@b.co",
      SMTP2GO_API_KEY: "env-value-0001",
      EMAIL_WEBHOOK_SECRET: "webhook-value-0006",
    },
    {},
    {},
  );
  assert.equal(state.configured, true);
  if (state.configured) {
    assert.equal(state.config.secrets.webhookSecret, "webhook-value-0006");
    // Env-only, and the resolver has no stored slot for them to come from.
    assert.equal(state.config.secrets.smtp2goApiKey, "env-value-0001");
  }
});

test("the unconfigured reason names the screen first, then the env fallback", () => {
  // GH #37 item 5: an operator on a one-click deploy must not be told to go
  // set a variable as the fix. The variable is still named — it is still a
  // real fallback — but second.
  for (const [provider, envVar] of [
    ["smtp2go", "SMTP2GO_API_KEY"],
    ["sendgrid", "SENDGRID_API_KEY"],
  ] as const) {
    const state = resolveEmailConfig({ EMAIL_PROVIDER: provider, EMAIL_FROM: "a@b.co" });
    assert.equal(state.configured, false);
    if (!state.configured) {
      assert.ok(state.reason.includes("Settings → Email"), `${provider} refusal names the screen`);
      assert.ok(state.reason.includes(envVar), `${provider} refusal still names ${envVar}`);
      assert.ok(
        state.reason.indexOf("Settings → Email") < state.reason.indexOf(envVar),
        `${provider} refusal must lead with the screen, not the variable`,
      );
      assert.doesNotMatch(
        state.reason,
        /is not set in the environment/,
        "the old env-only sentence is gone",
      );
    }
  }
});

test("no stored secret value ever appears in an unconfigured reason", () => {
  const stored = "stored-value-that-must-not-leak-0007";
  // Misconfigured on purpose: credential present, from-address missing.
  const state = resolveEmailConfig({ EMAIL_PROVIDER: "sendgrid" }, {}, { sendgridApiKey: stored });
  assert.equal(state.configured, false);
  if (!state.configured) assert.ok(!state.reason.includes(stored));
});
