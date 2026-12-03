// Email configuration resolution (SHA-2958, credentials SHA-5815).
//
// PRECEDENCE RUNS TWO WAYS HERE, ON PURPOSE. Do not "fix" either half.
//
//   Non-secret settings (EMAIL_PROVIDER, EMAIL_FROM, SMTP_HOST/PORT/USERNAME/
//   SECURE) — ENV WINS over the EmailProviderConfig row. A self-hoster who
//   owns the shell configures the instance from the environment, and
//   envPinnedSettings() in ./setupGuide.ts mirrors this exactly so the UI can
//   tell an operator which of their saved fields is being overridden.
//
//   The three provider CREDENTIALS (SMTP2GO key, SendGrid key, SMTP password)
//   — STORED WINS, env is the fallback. Sean's ruling on GH #37: an operator
//   must be able to paste a credential on the Email Delivery screen and have
//   it used, and a one-click deploy has no env step at which to do otherwise.
//   Inverting this back would make the screen's whole point unreachable on
//   any instance that happens to have the env var set.
//
// The webhook secrets stay env-only (GH #37 § Out of scope), so they have no
// precedence question and no source to report.
//
// resolveEmailConfig() is PURE: env, the non-secret DB row and the
// already-decrypted stored secrets all arrive as arguments. Decryption needs
// a database and a key, so it belongs to ./credentials.ts and getEmailConfig()
// below — never to this function, whose purity is what makes every rule above
// a unit test.

import { prisma } from "@/lib/db";
import type {
  EmailConfigState,
  ResolvedEmailConfig,
  SecretSource,
  StoredEmailSecrets,
} from "./types";
import { getProvider, providerSlugs } from "./registry";
import { isCredentialSlug, readStoredSecrets } from "./credentials";

type Env = Record<string, string | undefined>;

/**
 * One credential's resolution: stored first, env second.
 *
 * Returns the source alongside the value so `secretSources` can never drift
 * out of step with `secrets` — they are produced by the same call.
 */
function pickCredential(
  storedValue: string | undefined,
  envValue: string | undefined,
): { value: string; source: SecretSource } | undefined {
  if (storedValue) return { value: storedValue, source: "stored" };
  if (envValue) return { value: envValue, source: "environment" };
  return undefined;
}

interface DbEmailSettings {
  provider?: string;
  fromAddress?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpUsername?: string;
  smtpSecure?: boolean;
}

/**
 * The provider this instance would send with right now — env wins, as it does
 * for every non-secret setting.
 *
 * Exported and used by BOTH resolveEmailConfig() below and getEmailConfig(),
 * which has to know the active provider before it can decide whether an
 * unreadable credential is one that matters. Two copies of this expression
 * would be a silent drift: the fail-closed gate would guard a different
 * provider than the one actually used to send.
 */
export function activeEmailProvider(env: Env, db: DbEmailSettings = {}): string | undefined {
  return env.EMAIL_PROVIDER?.trim() || db.provider;
}

/**
 * Pure resolution from env + optional non-secret DB settings + optional
 * already-decrypted stored credentials; unit-testable. Returns an explicit
 * unconfigured state with a human-usable reason — this is what every send
 * surface shows instead of silently doing nothing.
 */
export function resolveEmailConfig(
  env: Env,
  db: DbEmailSettings = {},
  stored: StoredEmailSecrets = {},
): EmailConfigState {
  const provider = activeEmailProvider(env, db);
  if (!provider) {
    return {
      configured: false,
      reason:
        "No email provider configured. Set EMAIL_PROVIDER (smtp2go, sendgrid or smtp) " +
        "or pick a provider in Settings → Email.",
    };
  }
  if (!getProvider(provider)) {
    return {
      configured: false,
      reason: `Unknown email provider "${provider}". Supported: ${providerSlugs().join(", ")}.`,
    };
  }

  const fromAddress = env.EMAIL_FROM?.trim() || db.fromAddress;
  if (!fromAddress) {
    return {
      configured: false,
      reason: "No from-address configured. Set EMAIL_FROM or fill it in Settings → Email.",
    };
  }

  // Stored wins for these three, env for everything else — see the header.
  const smtp2go = pickCredential(stored.smtp2goApiKey, env.SMTP2GO_API_KEY);
  const sendgrid = pickCredential(stored.sendgridApiKey, env.SENDGRID_API_KEY);
  const smtpPassword = pickCredential(stored.smtpPassword, env.SMTP_PASSWORD);

  const config: ResolvedEmailConfig = {
    provider,
    fromAddress,
    secrets: {
      smtp2goApiKey: smtp2go?.value,
      sendgridApiKey: sendgrid?.value,
      smtpPassword: smtpPassword?.value,
      webhookSecret: env.EMAIL_WEBHOOK_SECRET || undefined,
      sendgridWebhookPublicKey: env.SENDGRID_WEBHOOK_PUBLIC_KEY || undefined,
    },
    secretSources: {
      ...(smtp2go ? { smtp2goApiKey: smtp2go.source } : {}),
      ...(sendgrid ? { sendgridApiKey: sendgrid.source } : {}),
      ...(smtpPassword ? { smtpPassword: smtpPassword.source } : {}),
    },
    smtp: {
      host: env.SMTP_HOST?.trim() || db.smtpHost,
      port: parsePort(env.SMTP_PORT) ?? db.smtpPort ?? 587,
      username: env.SMTP_USERNAME || db.smtpUsername,
      secure: env.SMTP_SECURE !== undefined ? env.SMTP_SECURE === "true" : (db.smtpSecure ?? false),
    },
    baseUrl: (env.APP_BASE_URL?.trim() || "http://localhost:3000").replace(/\/+$/, ""),
  };

  // Per-provider required pieces, named precisely so misconfiguration fails
  // loudly with the fix — but never with a value. The fix named FIRST is now
  // the screen, not the environment (GH #37 item 5); the env var is still
  // named, as the optional fallback it has become.
  if (provider === "smtp2go" && !config.secrets.smtp2goApiKey) {
    return {
      configured: false,
      reason:
        "SMTP2GO selected but no API key is set. Paste it in Settings → Email, " +
        "or set SMTP2GO_API_KEY in the environment.",
    };
  }
  if (provider === "sendgrid" && !config.secrets.sendgridApiKey) {
    return {
      configured: false,
      reason:
        "SendGrid selected but no API key is set. Paste it in Settings → Email, " +
        "or set SENDGRID_API_KEY in the environment.",
    };
  }
  if (provider === "smtp" && !config.smtp.host) {
    return { configured: false, reason: "SMTP selected but no host is set. Set SMTP_HOST or fill it in Settings → Email." };
  }

  return { configured: true, config };
}

function parsePort(raw: string | undefined): number | undefined {
  if (!raw?.trim()) return undefined;
  const port = Number(raw);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined;
}

/**
 * DB-backed wrapper: the active EmailProviderConfig row (non-secret) plus the
 * decrypted EmailCredential rows.
 *
 * The ACTIVE provider's credential being present but undecryptable fails the
 * whole resolution closed, with the reason the operator needs. It must not
 * degrade to the env fallback: that would silently send with a different
 * credential than the one the screen says is active, and it would hide a lost
 * APP_ENCRYPTION_KEY behind mail that mostly works.
 *
 * An unreadable credential for any OTHER provider changes nothing. That row is
 * never transmitted, so failing the active provider's send would protect
 * nothing while killing every MSA send, update notice and liveness mail on the
 * instance — reachable, before SHA-5828, just by setting APP_ENCRYPTION_KEY
 * for real and then switching provider.
 */
export async function getEmailConfig(): Promise<EmailConfigState> {
  const stored = await readStoredSecrets();
  // The store itself being unreadable is the one failure with no per-provider
  // answer: nothing is known about any slug, so nothing can be sent.
  if (stored.storeError) return { configured: false, reason: stored.storeError };

  const row = await prisma.emailProviderConfig.findFirst({
    where: { active: true },
    orderBy: { id: "desc" },
  });
  let db: DbEmailSettings = {};
  if (row) {
    let settings: Record<string, unknown> = {};
    try {
      settings = JSON.parse(row.settingsJson) as Record<string, unknown>;
    } catch {
      // Corrupt settings JSON: fall back to the row's scalar fields only.
    }
    db = {
      provider: row.provider,
      fromAddress: row.fromAddress,
      smtpHost: typeof settings.smtpHost === "string" ? settings.smtpHost : undefined,
      smtpPort: typeof settings.smtpPort === "number" ? settings.smtpPort : undefined,
      smtpUsername: typeof settings.smtpUsername === "string" ? settings.smtpUsername : undefined,
      smtpSecure: typeof settings.smtpSecure === "boolean" ? settings.smtpSecure : undefined,
    };
  }
  // Resolve WHO is sending before deciding whether an unreadable credential
  // matters. Same expression resolveEmailConfig() uses, via the same helper.
  const active = activeEmailProvider(process.env, db);
  if (active && isCredentialSlug(active)) {
    const blocked = stored.unreadable.get(active);
    // Fail closed, with the reason naming the provider — byte for byte what
    // this returned before SHA-5828, for the case that always deserved it.
    if (blocked) return { configured: false, reason: blocked };
  }
  return resolveEmailConfig(process.env, db, stored.secrets);
}
