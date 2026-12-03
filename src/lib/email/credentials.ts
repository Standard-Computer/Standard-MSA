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
//   4. A credential that cannot be decrypted fails CLOSED **for its own
//      provider**. Falling back to the env value would send mail under a
//      credential the screen does not report as active, and would hide a lost
//      APP_ENCRYPTION_KEY behind mail that mostly works. But the blast radius
//      stops at that provider: readStoredSecrets() reports what it could read
//      ALONGSIDE a per-slug map of what it could not, and getEmailConfig()
//      fails closed only when the ACTIVE provider's own row is in that map.
//      An all-or-nothing read made a stale credential for an unused provider
//      kill every send on the instance (SHA-5828), and an unused credential is
//      never transmitted, so failing the active provider protected nothing.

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

/**
 * A partial read of the credential store.
 *
 * Deliberately NOT a success/failure union. Modelling it as one is what made
 * an unused provider's stale row kill every send on the instance (SHA-5828):
 * one `ok: false` cannot say WHICH provider is affected, so every caller had
 * to treat it as "no credential is usable". The three fields below separate
 * the three genuinely different states, and the caller picks the one that
 * applies to the provider it is about to send with.
 */
export interface StoredSecretsRead {
  /** What decrypted, keyed by the `ResolvedEmailConfig.secrets` field it fills. */
  readonly secrets: StoredEmailSecrets;
  /**
   * One entry per stored row that could NOT be read, with the operator-facing
   * reason. A slug absent from this map has either no stored credential or a
   * readable one — `secrets` says which.
   */
  readonly unreadable: ReadonlyMap<CredentialSlug, string>;
  /**
   * Set only when the store ITSELF could not be listed, so nothing is known
   * about any slug and no per-provider answer is possible. This is the one
   * remaining state that fails every provider closed.
   */
  readonly storeError?: string;
}

/**
 * Decrypt every stored credential it can, and name the ones it cannot.
 *
 * No rows is an empty read — a fresh install, not a failure, and deliberately
 * no key is generated to establish that. A missing or unparsable key makes
 * every stored row unreadable, which is reported per slug like any other
 * failure rather than as one instance-wide verdict: the rows that exist are
 * what decides whose send is affected.
 */
export async function readStoredSecrets(): Promise<StoredSecretsRead> {
  const EMPTY: ReadonlyMap<CredentialSlug, string> = new Map();
  let rows;
  try {
    rows = await prisma.emailCredential.findMany();
  } catch {
    // No detail: this reaches an operator-facing "not configured" reason.
    return {
      secrets: {},
      unreadable: EMPTY,
      storeError:
        "This instance cannot read its stored email credentials. Check DATABASE_URL " +
        "and that migrations have been applied.",
    };
  }
  // Only slugs this build knows can be resolved or reported; an unknown one is
  // not a credential any provider here sends with.
  const known = rows.filter((row): row is typeof row & { provider: CredentialSlug } =>
    isCredentialSlug(row.provider),
  );
  if (known.length === 0) return { secrets: {}, unreadable: EMPTY };

  const unreadable = new Map<CredentialSlug, string>();
  const resolved = await readAppEncryptionKey();
  if (!resolved.ok) {
    const reason =
      resolved.reason === "closed"
        ? resolved.detail
        : `A credential is stored but this instance has no encryption key for it. ` +
          `If you set ${APP_KEY_ENV_VAR} after saving it, restore that value; ` +
          `otherwise clear and re-paste the credential in Settings → Email.`;
    for (const row of known) unreadable.set(row.provider, reason);
    return { secrets: {}, unreadable };
  }

  const secrets: StoredEmailSecrets = {};
  for (const row of known) {
    try {
      secrets[PROVIDER_SECRET_FIELD[row.provider]] = open(row, resolved.key);
    } catch {
      unreadable.set(
        row.provider,
        `The stored ${row.provider} credential cannot be decrypted with this ` +
          `instance's encryption key. If ${APP_KEY_ENV_VAR} changed, restore the ` +
          `previous value; otherwise clear and re-paste it in Settings → Email.`,
      );
    }
  }
  return { secrets, unreadable };
}

/**
 * Which stored credentials cannot be decrypted right now, and the sentence to
 * show for each. Presence-only: no value is returned, so this is safe for the
 * settings screen, which must say "this row is unreadable, clear it" rather
 * than render a cheerful `set · ••••1234` over a credential nothing can use.
 *
 * Keyed by plain `string` rather than CredentialSlug: the caller looks rows up
 * by the slug its presence list carries, and widening here beats making every
 * call site assert a slug it already got from the registry.
 */
export async function unreadableCredentials(): Promise<ReadonlyMap<string, string>> {
  return (await readStoredSecrets()).unreadable;
}

/**
 * Every stored credential value, for redactSecrets()'s `extraSecrets`.
 *
 * Never throws and never reports a reason: a redaction helper that could fail
 * would turn an already-failing error path into an unredacted one. An
 * unreadable store yields [], and the env values redactSecrets() reads for
 * itself still apply.
 *
 * Returns everything the partial read COULD decrypt. Under the old
 * all-or-nothing read, one stale row disabled redaction of every other stored
 * credential too — the opposite of what an error path needs.
 */
export async function storedSecretValues(): Promise<string[]> {
  try {
    const { secrets } = await readStoredSecrets();
    return Object.values(secrets).filter((v) => typeof v === "string");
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
