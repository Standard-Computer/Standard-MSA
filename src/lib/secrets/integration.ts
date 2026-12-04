// Stored credentials for NON-email integrations (SHA-5896, GH #53).
//
// The counterpart of src/lib/email/credentials.ts: same policy, from the same
// module (./store.ts), over its own table. Only the part that knows what an
// integration IS lives here — the slug list, the env fallback, and the
// sentences an operator reads.
//
// Why a second table rather than a `stannp` row in EmailCredential: that
// column is an email-registry slug, validated against PROVIDER_SECRET_FIELD,
// and every email read path filters on `isCredentialSlug`. A Stannp row there
// would be a credential each of those paths has to learn to skip, and
// `credentialSlugs()` — which drives the Email screen's form fields — would
// have to grow an exclusion. Separate tables keep both stores' "every row
// here is mine" invariant true.
//
// The ENV FALLBACK is here rather than in ./store.ts deliberately. Which
// variable backs which key, and whether a key has one at all, is per
// integration; and process.env is read by LITERAL name, one per key, never
// through a computed index — a computed lookup is the shape that turns a copy
// change into an unintended variable read, and eslint-plugin-security flags it
// for the same reason.

import "server-only";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";

import { APP_KEY_ENV_VAR } from "@/lib/crypto/appKey";
import type { SealedSecret } from "@/lib/crypto/secretBox";

import {
  clearSecret,
  listStoredSecrets,
  readSecretStore,
  SECRET_ACTOR,
  storeSecret,
  storedSecretValuesOf,
  type SecretAction,
  type SecretClearOutcome,
  type SecretStoreAdapter,
  type SecretWriteOutcome,
  type StoredSecretRow,
  type UnreadableCause,
} from "./store";

/**
 * Every integration that can carry a stored credential.
 *
 * A REGISTRY, not a free string: GH #53 asks for a slug column, and a column
 * that accepts anything is a column that silently stores a typo under a key
 * nothing will ever read back. Adding an integration is one entry here plus
 * its label and env var below.
 */
export const INTEGRATION_SLUGS = ["stannp"] as const;

export type IntegrationSlug = (typeof INTEGRATION_SLUGS)[number];

/** Is `slug` an integration this build knows? */
export function isIntegrationSlug(slug: string): slug is IntegrationSlug {
  return (INTEGRATION_SLUGS as readonly string[]).includes(slug);
}

/** The operator-facing name of one integration's credential. */
export const INTEGRATION_LABEL: Readonly<Record<IntegrationSlug, string>> = {
  stannp: "Stannp API key",
};

/** The settings screen each integration's credential is pasted into. */
const INTEGRATION_SETTINGS_SCREEN: Readonly<Record<IntegrationSlug, string>> = {
  stannp: "Settings → Snail mail",
};

/** The optional env fallback for each integration. Names only, never values. */
export const INTEGRATION_ENV_VAR: Readonly<Record<IntegrationSlug, string>> = {
  stannp: "STANNP_API_KEY",
};

/**
 * Whether an integration's env fallback is set. Never its value.
 *
 * One literal `process.env.X` per slug — see the note at the top of this file.
 */
export function integrationEnvSet(slug: IntegrationSlug): boolean {
  switch (slug) {
    case "stannp":
      return typeof process.env.STANNP_API_KEY === "string" && process.env.STANNP_API_KEY.trim() !== "";
  }
}

/** An integration's env fallback value, or undefined. Stays inside this module's callers. */
function integrationEnvValue(slug: IntegrationSlug): string | undefined {
  switch (slug) {
    case "stannp": {
      const raw = process.env.STANNP_API_KEY;
      return typeof raw === "string" && raw.trim() !== "" ? raw.trim() : undefined;
    }
  }
}

const INTEGRATION_STORE: SecretStoreAdapter<IntegrationSlug> = {
  isKnownKey: isIntegrationSlug,

  async list(): Promise<readonly StoredSecretRow[]> {
    const rows = await prisma.integrationCredential.findMany({ orderBy: { slug: "asc" } });
    return rows.map((row) => ({ ...row, key: row.slug }));
  },

  async exists(tx: Prisma.TransactionClient, slug: IntegrationSlug): Promise<boolean> {
    const row = await tx.integrationCredential.findUnique({
      where: { slug },
      select: { slug: true },
    });
    return row !== null;
  },

  async upsert(
    tx: Prisma.TransactionClient,
    slug: IntegrationSlug,
    sealed: SealedSecret,
  ): Promise<void> {
    await tx.integrationCredential.upsert({
      where: { slug },
      create: { slug, ...sealed },
      update: {
        algorithm: sealed.algorithm,
        iv: sealed.iv,
        authTag: sealed.authTag,
        ciphertext: sealed.ciphertext,
        last4: sealed.last4,
      },
    });
  },

  async audit(
    tx: Prisma.TransactionClient,
    slug: IntegrationSlug,
    action: SecretAction,
  ): Promise<void> {
    await tx.integrationCredentialAudit.create({
      data: { actor: SECRET_ACTOR, action, slug },
    });
  },

  async remove(tx: Prisma.TransactionClient, slug: IntegrationSlug): Promise<number> {
    const deleted = await tx.integrationCredential.deleteMany({ where: { slug } });
    return deleted.count;
  },

  unreadableReason(slug: IntegrationSlug, cause: UnreadableCause): string {
    const screen = INTEGRATION_SETTINGS_SCREEN[slug];
    if (cause === "no-key") {
      return (
        `A ${INTEGRATION_LABEL[slug]} is stored but this instance has no encryption ` +
        `key for it. If you set ${APP_KEY_ENV_VAR} after saving it, restore that ` +
        `value; otherwise clear and re-paste it in ${screen}.`
      );
    }
    return (
      `The stored ${INTEGRATION_LABEL[slug]} cannot be decrypted with this ` +
      `instance's encryption key. If ${APP_KEY_ENV_VAR} changed, restore the ` +
      `previous value; otherwise clear and re-paste it in ${screen}.`
    );
  },

  storeErrorReason:
    "This instance cannot read its stored integration credentials. Check DATABASE_URL " +
    "and that migrations have been applied.",
  writeErrorReason: "The credential could not be saved. Check the server logs.",
  clearErrorReason: "The credential could not be cleared. Check the server logs.",
  noKeyWriteReason:
    "This instance could not establish an encryption key, so the credential was not saved.",
};

/** Presence for the settings screen: never a value, never a length. */
export interface StoredIntegrationPresence {
  readonly slug: IntegrationSlug;
  /** Last 4 characters of the secret, or "" when it was too short to hint at. */
  readonly last4: string;
  /** When it was last set or replaced. */
  readonly savedAt: Date;
}

/** Which integrations have a credential stored, with their presence hints. */
export async function listStoredIntegrationCredentials(): Promise<StoredIntegrationPresence[]> {
  const rows = await listStoredSecrets(INTEGRATION_STORE);
  return rows.map((row) => ({ slug: row.key, last4: row.last4, savedAt: row.savedAt }));
}

/**
 * Which stored integration credentials cannot be decrypted right now, and the
 * sentence to show for each. Presence-only — no value is returned, so this is
 * safe for the settings screen, which must say "this row is unreadable, clear
 * it" rather than render a cheerful `set · ••••1234` over a credential nothing
 * can use (SHA-5828's lesson, applied here before it can repeat).
 */
export async function unreadableIntegrationCredentials(): Promise<ReadonlyMap<string, string>> {
  return (await readSecretStore(INTEGRATION_STORE)).unreadable;
}

/**
 * Every stored integration value, for redactSecrets()'s `extraSecrets`.
 *
 * The integration-store counterpart of email's storedSecretValues(): never
 * throws, never reports a reason, and yields everything the partial read could
 * decrypt — so a stored Stannp key is reachable from an error path even though
 * redactSecrets() itself is synchronous and can only see process.env.
 */
export async function storedIntegrationSecretValues(): Promise<string[]> {
  return storedSecretValuesOf(INTEGRATION_STORE);
}

export type IntegrationWriteOutcome = SecretWriteOutcome;
export type IntegrationClearOutcome = SecretClearOutcome;

/** Store (or replace) one integration's credential. */
export async function storeIntegrationCredential(
  slug: IntegrationSlug,
  plaintext: string,
): Promise<IntegrationWriteOutcome> {
  return storeSecret(INTEGRATION_STORE, slug, plaintext);
}

/** Remove one integration's stored credential; its env var (if any) takes over. */
export async function clearIntegrationCredential(
  slug: IntegrationSlug,
): Promise<IntegrationClearOutcome> {
  return clearSecret(INTEGRATION_STORE, slug);
}

/**
 * How one integration's credential resolves right now.
 *
 * FAILS CLOSED on an unreadable stored row (GH #53 § 1, explicit): a stored
 * row this instance cannot decrypt must NOT silently degrade to the env value.
 * Doing so would call Stannp under a credential the screen does not report as
 * active, and would hide a lost APP_ENCRYPTION_KEY behind an integration that
 * mostly works — the same argument as email's rule 4, and the same reason
 * `unreadable` is checked before `envValue` below.
 *
 * `stored` wins over `env` when both exist, matching the email credentials'
 * precedence so an operator does not have to remember two rules.
 */
export type IntegrationKeyResolution =
  | { readonly ok: true; readonly key: string; readonly source: "stored" | "environment" }
  | { readonly ok: false; readonly reason: string; readonly configured: boolean };

export async function resolveIntegrationKey(
  slug: IntegrationSlug,
): Promise<IntegrationKeyResolution> {
  const read = await readSecretStore(INTEGRATION_STORE);
  if (read.storeError !== undefined) {
    return { ok: false, reason: read.storeError, configured: false };
  }
  // Fail closed BEFORE the env fallback is consulted, not after.
  const unreadable = read.unreadable.get(slug);
  if (unreadable !== undefined) {
    return { ok: false, reason: unreadable, configured: true };
  }
  const stored = read.values.get(slug);
  if (stored !== undefined) return { ok: true, key: stored, source: "stored" };

  const env = integrationEnvValue(slug);
  if (env !== undefined) return { ok: true, key: env, source: "environment" };

  return {
    ok: false,
    reason:
      `No ${INTEGRATION_LABEL[slug]} is set. Paste one in ` +
      `${INTEGRATION_SETTINGS_SCREEN[slug]}, or set ${INTEGRATION_ENV_VAR[slug]}.`,
    configured: false,
  };
}
