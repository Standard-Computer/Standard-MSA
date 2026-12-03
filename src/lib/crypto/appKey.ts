// This instance's secret-encryption key (SHA-5815, GH #37 item 2).
//
// Resolution order, and the reason for each step — the same shape as the
// operator password's (src/lib/auth/credential.ts), because it answers the
// same question: how does a one-click deploy work with no env step, without
// making the env path worse for a self-hoster who owns the shell?
//
//   1. APP_ENCRYPTION_KEY set and parsable  -> use it. A self-hoster who sets
//      this gets real at-rest separation: the ciphertext is in the database,
//      the key is not.
//   2. set but NOT parsable                 -> closed. Deliberately not a
//      fall-through: an operator who typo'd the key would otherwise have
//      credentials silently written under a generated key, and then find the
//      env key they thought was in use does not decrypt them. An explicit
//      misconfiguration fails closed and says what to fix — the same call
//      src/lib/auth/gate.ts makes for a too-short OPERATOR_PASSWORD.
//   3. unset, a key row exists              -> use it.
//   4. unset, no key row, and we are WRITING -> generate 32 bytes, persist,
//      use. This is the one-click path: first boot needs no env step.
//   5. unset, no key row, and we are READING -> absent. Reading never
//      generates: a key created by a read would be a key no ciphertext was
//      written under, and if a row somehow has ciphertext while no key row
//      exists, inventing one must not look like a decryption failure of a
//      key we chose.
//
// HONEST LIMIT (docs/ARCHITECTURE.md says the same, in the same words): a
// generated key stored in the same database as the ciphertext does NOT
// protect against someone who has the database. What it does protect against
// is a credential sitting in a plaintext column and travelling in a backup, a
// log line, a `prisma studio` screenshot, or a support copy of the DB. The
// env key is the variant that gives real separation, and it stays optional.

import { prisma } from "@/lib/db";

import { generateKeyMaterial, parseKeyMaterial, SECRET_BOX_ALGORITHM } from "./secretBox";

/** The documented (optional) variable name. Placeholder only in .env.example. */
export const APP_KEY_ENV_VAR = "APP_ENCRYPTION_KEY";

/**
 * The single row's primary key.
 *
 * One key per instance, so the table holds at most one row and its key is a
 * constant — supplied explicitly, like OperatorCredential's. That is what
 * makes first boot atomic: a concurrent second boot violates the primary key
 * instead of racing a SELECT and persisting a second key that would make the
 * first boot's ciphertext undecryptable.
 */
export const APP_KEY_ROW_ID = 1;

/** Prisma's unique-constraint code. */
const UNIQUE_VIOLATION = "P2002";

export type AppKeySource = "environment" | "database";

export type AppKeyResolution =
  | { ok: true; key: Buffer; source: AppKeySource }
  /** No key anywhere. Only a READ can return this; a write generates one. */
  | { ok: false; reason: "absent" }
  /** A present env value that is not a key, or a database we cannot consult. */
  | { ok: false; reason: "closed"; detail: string };

function fromEnv(): AppKeyResolution | null {
  // Read by its one literal name, never through a computed index: this is the
  // only env lookup in the module and the value never leaves it.
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (raw === undefined || raw.trim() === "") return null;
  const key = parseKeyMaterial(raw);
  if (key === null) {
    return {
      ok: false,
      reason: "closed",
      detail:
        `${APP_KEY_ENV_VAR} is set but is not a 32-byte key. Supply 32 bytes as ` +
        `base64url (43 characters) or hex (64 characters), or unset it to let this ` +
        `instance manage its own key.`,
    };
  }
  return { ok: true, key, source: "environment" };
}

const UNREADABLE: AppKeyResolution = {
  ok: false,
  reason: "closed",
  detail:
    "This instance cannot read its own encryption key, so stored credentials stay " +
    "unreadable. Check DATABASE_URL and that migrations have been applied.",
};

async function fromDatabase(): Promise<AppKeyResolution | null> {
  let row: { algorithm: string; key: string } | null;
  try {
    row = await prisma.appEncryptionKey.findUnique({ where: { id: APP_KEY_ROW_ID } });
  } catch {
    return UNREADABLE;
  }
  if (row === null) return null;
  if (row.algorithm !== SECRET_BOX_ALGORITHM) {
    return {
      ok: false,
      reason: "closed",
      detail: `The stored encryption key is for "${row.algorithm}", which this build cannot use.`,
    };
  }
  const key = parseKeyMaterial(row.key);
  if (key === null) {
    return {
      ok: false,
      reason: "closed",
      detail: "The stored encryption key row is unreadable. Restore it from a backup.",
    };
  }
  return { ok: true, key, source: "database" };
}

/**
 * The key for READING stored secrets. Never generates one.
 *
 * `{ ok: false, reason: "absent" }` means "nothing is stored under any key",
 * which is a legitimate fresh install — distinct from `"closed"`, which is a
 * misconfiguration an operator has to fix.
 */
export async function readAppEncryptionKey(): Promise<AppKeyResolution> {
  return (await fromEnv()) ?? (await fromDatabase()) ?? { ok: false, reason: "absent" };
}

/**
 * The key for WRITING a secret, generating and persisting one on first use.
 *
 * Never returns `"absent"`: either there is a usable key or something is
 * explicitly broken. The generate step loses a concurrent race safely — a
 * second writer's INSERT violates the primary key, and it then re-reads the
 * winner's row rather than overwriting it.
 */
export async function requireAppEncryptionKey(): Promise<AppKeyResolution> {
  const existing = (await fromEnv()) ?? (await fromDatabase());
  if (existing !== null) return existing;

  const material = generateKeyMaterial();
  try {
    await prisma.appEncryptionKey.create({
      data: { id: APP_KEY_ROW_ID, algorithm: SECRET_BOX_ALGORITHM, key: material },
    });
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === UNIQUE_VIOLATION) {
      // Another boot got there first. Its key is the one the ciphertext will
      // be written under, so adopt it rather than the one generated here.
      return (await fromDatabase()) ?? UNREADABLE;
    }
    return UNREADABLE;
  }
  const key = parseKeyMaterial(material);
  // Unreachable: generateKeyMaterial() produces exactly what parseKeyMaterial
  // accepts, and tests/crypto/secretBox.test.ts pins that round trip.
  return key === null ? UNREADABLE : { ok: true, key, source: "database" };
}
