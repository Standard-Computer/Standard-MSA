// Stored provider credentials (SHA-5815, GH #37).
//
// The one place a credential value crosses between the Email Delivery screen
// and the database. Everything here holds to four rules:
//
//   1. A value only ever travels INWARD. Nothing exported returns a plaintext
//      to a caller that could render it — the one function that does hand
//      values back, readStoredSecrets(), feeds resolveEmailConfig() and the
//      adapters, and storedSecretValues() feeds redactSecrets(). Presence for
//      the UI goes through listStoredCredentials(), which carries last-4 and a
//      date and nothing else.
//   2. Credentials live in their own table, keyed by provider slug — NOT on
//      EmailProviderConfig, whose save path deactivates the old row and
//      inserts a new one, so a credential there would be silently dropped by
//      the next from-address change. It also lets an operator keep a SendGrid
//      key and an SMTP password stored at once and switch provider without
//      re-pasting (GH #37 acceptance, three providers, one instance).
//   3. Every write appends an EmailCredentialAudit row in the SAME
//      transaction, so an unaudited change is not a state this code can
//      produce. That table has no value column of any kind.
//   4. A credential that cannot be decrypted fails CLOSED. Falling back to
//      the env value would send mail under a credential the screen does not
//      report as active, and would hide a lost APP_ENCRYPTION_KEY behind mail
//      that mostly works.

import { prisma } from "@/lib/db";

import {
  APP_KEY_ENV_VAR,
  readAppEncryptionKey,
  requireAppEncryptionKey,
} from "@/lib/crypto/appKey";
import { open, seal } from "@/lib/crypto/secretBox";

import { providerSlugs } from "./registry";
import {
  PROVIDER_SECRET_FIELD,
  type CredentialSlug,
  type StoredEmailSecrets,
} from "./types";

/**
 * The audit row's actor.
 *
 * This instance has exactly one operator (docs/PORT-ASSESSMENT.md § Auth) and
 * the session carries no subject to name (src/lib/auth/session.ts: a session
 * is a signed expiry and nothing else). So the column records the ROLE that
 * acted, which is the most the auth model can honestly assert. It is a column
 * rather than an implied constant so a future multi-operator build has the
 * field already, and the audit rows written today do not lie about it.
 */
export const CREDENTIAL_ACTOR = "operator";

/** What a credential change was. */
export type CredentialAction = "set" | "replace" | "clear";

/** Is `slug` a provider that can carry a stored credential? */
export function isCredentialSlug(slug: string): slug is CredentialSlug {
  return Object.prototype.hasOwnProperty.call(PROVIDER_SECRET_FIELD, slug);
}

/** Every registry slug that can carry one, in registry order. */
export function credentialSlugs(): CredentialSlug[] {
  return providerSlugs().filter(isCredentialSlug);
}

/** Presence for the settings screen: never a value, never a length. */
export interface StoredCredentialPresence {
  readonly provider: CredentialSlug;
  /** Last 4 characters of the secret, or "" when it was too short to hint at. */
  readonly last4: string;
  /** When it was last set or replaced. */
  readonly savedAt: Date;
}

/** Which providers have a credential stored, with their presence hints. */
export async function listStoredCredentials(): Promise<StoredCredentialPresence[]> {
  const rows = await prisma.emailCredential.findMany({ orderBy: { provider: "asc" } });
  return rows
    .filter((row): row is typeof row & { provider: CredentialSlug } =>
      isCredentialSlug(row.provider),
    )
    .map((row) => ({ provider: row.provider, last4: row.last4, savedAt: row.updatedAt }));
}

export type StoredSecretsRead =
  | { ok: true; secrets: StoredEmailSecrets }
  /** Something is stored that we cannot read. Fail closed; the reason is rendered. */
  | { ok: false; reason: string };

/**
 * Decrypt every stored credential, keyed by the `ResolvedEmailConfig.secrets`
 * field it fills.
 *
 * No rows is `{ ok: true, secrets: {} }` — a fresh install, not a failure,
 * and deliberately no key is generated to establish that.
 */
export async function readStoredSecrets(): Promise<StoredSecretsRead> {
  let rows;
  try {
    rows = await prisma.emailCredential.findMany();
  } catch {
    // No detail: this reaches an operator-facing "not configured" reason.
    return {
      ok: false,
      reason:
        "This instance cannot read its stored email credentials. Check DATABASE_URL " +
        "and that migrations have been applied.",
    };
  }
  if (rows.length === 0) return { ok: true, secrets: {} };

  const resolved = await readAppEncryptionKey();
  if (!resolved.ok) {
    return {
      ok: false,
      reason:
        resolved.reason === "closed"
          ? resolved.detail
          : `A credential is stored but this instance has no encryption key for it. ` +
            `If you set ${APP_KEY_ENV_VAR} after saving it, restore that value; ` +
            `otherwise clear and re-paste the credential in Settings → Email.`,
    };
  }

  const secrets: StoredEmailSecrets = {};
  for (const row of rows) {
    if (!isCredentialSlug(row.provider)) continue; // a slug this build does not know
    try {
      secrets[PROVIDER_SECRET_FIELD[row.provider]] = open(row, resolved.key);
    } catch {
      return {
        ok: false,
        reason:
          `The stored ${row.provider} credential cannot be decrypted with this ` +
          `instance's encryption key. If ${APP_KEY_ENV_VAR} changed, restore the ` +
          `previous value; otherwise clear and re-paste it in Settings → Email.`,
      };
    }
  }
  return { ok: true, secrets };
}

/**
 * Every stored credential value, for redactSecrets()'s `extraSecrets`.
 *
 * Never throws and never reports a reason: a redaction helper that could fail
 * would turn an already-failing error path into an unredacted one. An
 * unreadable store yields [], and the env values redactSecrets() reads for
 * itself still apply.
 */
export async function storedSecretValues(): Promise<string[]> {
  try {
    const read = await readStoredSecrets();
    return read.ok ? Object.values(read.secrets).filter((v) => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export type CredentialWriteOutcome =
  | { ok: true; action: CredentialAction }
  | { ok: false; reason: string };

/**
 * Store (or replace) one provider's credential.
 *
 * The key is resolved for WRITING, so an instance with no key generates and
 * persists one here — this call is first boot for the encryption key, which
 * is what lets a one-click deploy work with no env step.
 *
 * `plaintext` is stored verbatim. The caller is responsible for having
 * rejected a blank submission; see src/app/settings/email/actions.ts for why
 * blank means "keep what is stored" rather than "clear it".
 */
export async function storeEmailCredential(
  provider: CredentialSlug,
  plaintext: string,
): Promise<CredentialWriteOutcome> {
  const resolved = await requireAppEncryptionKey();
  if (!resolved.ok) {
    return {
      ok: false,
      reason:
        resolved.reason === "closed"
          ? resolved.detail
          : "This instance could not establish an encryption key, so the credential was not saved.",
    };
  }
  const sealed = seal(plaintext, resolved.key);
  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.emailCredential.findUnique({
        where: { provider },
        select: { provider: true },
      });
      const action: CredentialAction = existing ? "replace" : "set";
      await tx.emailCredential.upsert({
        where: { provider },
        create: { provider, ...sealed },
        update: {
          algorithm: sealed.algorithm,
          iv: sealed.iv,
          authTag: sealed.authTag,
          ciphertext: sealed.ciphertext,
          last4: sealed.last4,
        },
      });
      await tx.emailCredentialAudit.create({
        data: { actor: CREDENTIAL_ACTOR, action, provider },
      });
      return { ok: true as const, action };
    });
  } catch {
    return { ok: false, reason: "The credential could not be saved. Check the server logs." };
  }
}

export type CredentialClearOutcome =
  | { ok: true; cleared: boolean }
  | { ok: false; reason: string };

/**
 * Remove one provider's stored credential.
 *
 * Resolution then falls back to that provider's env var if it is set, and to
 * unconfigured if it is not — the same precedence as before the credential
 * existed. `cleared: false` means there was nothing stored; it is not an
 * error, and it writes no audit row, because nothing changed.
 */
export async function clearEmailCredential(
  provider: CredentialSlug,
): Promise<CredentialClearOutcome> {
  try {
    return await prisma.$transaction(async (tx) => {
      const deleted = await tx.emailCredential.deleteMany({ where: { provider } });
      if (deleted.count === 0) return { ok: true as const, cleared: false };
      await tx.emailCredentialAudit.create({
        data: { actor: CREDENTIAL_ACTOR, action: "clear", provider },
      });
      return { ok: true as const, cleared: true };
    });
  } catch {
    return { ok: false, reason: "The credential could not be cleared. Check the server logs." };
  }
}
