// The stored-secret POLICY, shared by every secret store (SHA-5896, GH #53).
//
// This module is the generalisation of src/lib/email/credentials.ts, extracted
// when the Stannp API key needed the same treatment (GH #53 § 1: "share the
// code with credentials.ts where it is natural rather than copying it, but do
// not change email behavior"). What moved here is exactly the part that is the
// same for any secret an operator pastes into a settings screen:
//
//   1. seal on the way in, open on the way out, through src/lib/crypto;
//   2. the write and its audit row in ONE transaction, so an unaudited change
//      is not a state this code can produce;
//   3. presence for the UI as last-4 plus a date, never a value, never a
//      length;
//   4. the PARTIAL read — what decrypted, ALONGSIDE a per-key map of what did
//      not — because collapsing that into one success/failure union is what
//      made an unused provider's stale row kill every send on the instance
//      (SHA-5828). Which keys a caller is willing to fail closed on is the
//      CALLER's decision, and this module refuses to make it for them.
//
// What deliberately did NOT move: anything that knows what a key MEANS. The
// email module keeps its registry-slug validation, its PROVIDER_SECRET_FIELD
// mapping and its provider-aware sentences; the integration module keeps its
// own slug list and its own sentences. Those differ per store, and a generic
// layer that tried to own them would grow a provider switch — which is the
// copy this extraction exists to avoid, with extra indirection on top.
//
// The seam is a SecretStoreAdapter: the delegate calls (which Prisma types per
// model, so they cannot be generic) plus the operator sentences. Everything
// above them is here, once.

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";

import { readAppEncryptionKey, requireAppEncryptionKey } from "@/lib/crypto/appKey";
import { open, seal, type SealedSecret } from "@/lib/crypto/secretBox";

/** What a secret change was. */
export type SecretAction = "set" | "replace" | "clear";

/**
 * The audit row's actor.
 *
 * This instance has exactly one operator (docs/PORT-ASSESSMENT.md § Auth) and
 * the session carries no subject to name (src/lib/auth/session.ts: a session
 * is a signed expiry and nothing else). So the column records the ROLE that
 * acted, which is the most the auth model can honestly assert.
 */
export const SECRET_ACTOR = "operator";

/** Why a stored row could not be read. The adapter turns this into a sentence. */
export type UnreadableCause =
  /** No usable encryption key at all, so every stored row is unreadable. */
  | "no-key"
  /** A key exists but this row's ciphertext does not authenticate under it. */
  | "decrypt";

/** One stored row, exactly as a table holds it. No plaintext, by construction. */
export interface StoredSecretRow extends SealedSecret {
  /** The row's key column — a provider slug, an integration slug. */
  readonly key: string;
  /** When it was last set or replaced. */
  readonly updatedAt: Date;
}

/**
 * The per-store half: the delegate calls, and the sentences an operator reads.
 *
 * `K` is the store's own key union, so a caller that has already validated a
 * slug keeps that proof through every function below.
 */
export interface SecretStoreAdapter<K extends string> {
  /** Is `key` one this build knows? Unknown keys are ignored, never reported. */
  isKnownKey(key: string): key is K;
  /** Every stored row, in key order. */
  list(): Promise<readonly StoredSecretRow[]>;
  /** Does a row exist for `key`? Called inside the write transaction. */
  exists(tx: Prisma.TransactionClient, key: K): Promise<boolean>;
  /** Insert or overwrite `key`'s row. Called inside the write transaction. */
  upsert(tx: Prisma.TransactionClient, key: K, sealed: SealedSecret): Promise<void>;
  /** Append the audit row. Called inside the SAME transaction as the write. */
  audit(tx: Prisma.TransactionClient, key: K, action: SecretAction): Promise<void>;
  /** Delete `key`'s row; returns how many rows went. Inside the transaction. */
  remove(tx: Prisma.TransactionClient, key: K): Promise<number>;
  /** What to tell the operator about a row that will not decrypt. */
  unreadableReason(key: K, cause: UnreadableCause): string;
  /** What to tell the operator when the TABLE itself cannot be read. */
  readonly storeErrorReason: string;
  /** What to tell the operator when a write could not be saved. */
  readonly writeErrorReason: string;
  /** What to tell the operator when a delete could not be applied. */
  readonly clearErrorReason: string;
  /** What to tell the operator when no encryption key could be established. */
  readonly noKeyWriteReason: string;
}

/** Presence for a settings screen: never a value, never a length. */
export interface StoredSecretPresence<K extends string> {
  readonly key: K;
  /** Last 4 characters of the secret, or "" when it was too short to hint at. */
  readonly last4: string;
  /** When it was last set or replaced. */
  readonly savedAt: Date;
}

/**
 * A PARTIAL read of a secret store.
 *
 * Deliberately NOT a success/failure union — see rule 4 at the top of this
 * file. The three fields separate the three genuinely different states, and
 * the caller picks the one that applies to the key it is about to use.
 */
export interface SecretStoreRead<K extends string> {
  /** What decrypted, keyed by the store's own key. */
  readonly values: ReadonlyMap<K, string>;
  /**
   * One entry per stored row that could NOT be read, with the operator-facing
   * reason. A key absent from this map has either no stored secret or a
   * readable one — `values` says which.
   */
  readonly unreadable: ReadonlyMap<K, string>;
  /**
   * Set only when the store ITSELF could not be listed, so nothing is known
   * about any key and no per-key answer is possible. This is the one state
   * that fails every key closed.
   */
  readonly storeError?: string;
}

/** Which keys have a secret stored, with their presence hints. */
export async function listStoredSecrets<K extends string>(
  adapter: SecretStoreAdapter<K>,
): Promise<StoredSecretPresence<K>[]> {
  const rows = await adapter.list();
  return rows
    .filter((row): row is StoredSecretRow & { key: K } => adapter.isKnownKey(row.key))
    .map((row) => ({ key: row.key, last4: row.last4, savedAt: row.updatedAt }));
}

/**
 * Decrypt every stored secret this store can, and name the ones it cannot.
 *
 * No rows is an empty read — a fresh install, not a failure, and deliberately
 * no key is generated to establish that. A missing or unparsable key makes
 * every stored row unreadable, which is reported PER KEY like any other
 * failure rather than as one instance-wide verdict: the rows that exist are
 * what decides whose call is affected.
 */
export async function readSecretStore<K extends string>(
  adapter: SecretStoreAdapter<K>,
): Promise<SecretStoreRead<K>> {
  const EMPTY: ReadonlyMap<K, string> = new Map();
  let rows: readonly StoredSecretRow[];
  try {
    rows = await adapter.list();
  } catch {
    // No detail: this reaches an operator-facing "not configured" reason.
    return { values: EMPTY, unreadable: EMPTY, storeError: adapter.storeErrorReason };
  }
  // Only keys this build knows can be resolved or reported; an unknown one is
  // not a secret anything here uses.
  const known = rows.filter((row): row is StoredSecretRow & { key: K } =>
    adapter.isKnownKey(row.key),
  );
  if (known.length === 0) return { values: EMPTY, unreadable: EMPTY };

  const unreadable = new Map<K, string>();
  const resolved = await readAppEncryptionKey();
  if (!resolved.ok) {
    for (const row of known) {
      unreadable.set(
        row.key,
        resolved.reason === "closed"
          ? resolved.detail
          : adapter.unreadableReason(row.key, "no-key"),
      );
    }
    return { values: EMPTY, unreadable };
  }

  const values = new Map<K, string>();
  for (const row of known) {
    try {
      values.set(row.key, open(row, resolved.key));
    } catch {
      unreadable.set(row.key, adapter.unreadableReason(row.key, "decrypt"));
    }
  }
  return { values, unreadable };
}

/**
 * Every stored value in this store, for redactSecrets()'s `extraSecrets`.
 *
 * Never throws and never reports a reason: a redaction helper that could fail
 * would turn an already-failing error path into an unredacted one. An
 * unreadable store yields [], and the env values redactSecrets() reads for
 * itself still apply. Returns everything the partial read COULD decrypt, so
 * one stale row does not disable redaction of the rest.
 */
export async function storedSecretValuesOf<K extends string>(
  adapter: SecretStoreAdapter<K>,
): Promise<string[]> {
  try {
    const { values } = await readSecretStore(adapter);
    return [...values.values()];
  } catch {
    return [];
  }
}

export type SecretWriteOutcome =
  | { ok: true; action: SecretAction }
  | { ok: false; reason: string };

/**
 * Store (or replace) one secret.
 *
 * The key is resolved for WRITING, so an instance with no encryption key
 * generates and persists one here — this call is first boot for that key,
 * which is what lets a one-click deploy work with no env step.
 *
 * `plaintext` is stored verbatim. The caller is responsible for having
 * rejected a blank submission; a blank field means "keep what is stored"
 * everywhere in this app, never "clear it".
 */
export async function storeSecret<K extends string>(
  adapter: SecretStoreAdapter<K>,
  key: K,
  plaintext: string,
): Promise<SecretWriteOutcome> {
  const resolved = await requireAppEncryptionKey();
  if (!resolved.ok) {
    return {
      ok: false,
      reason: resolved.reason === "closed" ? resolved.detail : adapter.noKeyWriteReason,
    };
  }
  const sealed = seal(plaintext, resolved.key);
  try {
    return await prisma.$transaction(async (tx) => {
      // The audit row and the write share this transaction, which is the
      // whole reason the transaction lives here rather than in the adapter:
      // an adapter that forgot it would be an adapter that can produce an
      // unaudited change, and no test of the generic layer would catch it.
      const action: SecretAction = (await adapter.exists(tx, key)) ? "replace" : "set";
      await adapter.upsert(tx, key, sealed);
      await adapter.audit(tx, key, action);
      return { ok: true as const, action };
    });
  } catch {
    return { ok: false, reason: adapter.writeErrorReason };
  }
}

export type SecretClearOutcome =
  | { ok: true; cleared: boolean }
  | { ok: false; reason: string };

/**
 * Remove one stored secret.
 *
 * Resolution then falls back to that secret's env var if it is set, and to
 * unconfigured if it is not — the same precedence as before the secret
 * existed. `cleared: false` means there was nothing stored; it is not an
 * error, and it writes no audit row, because nothing changed.
 */
export async function clearSecret<K extends string>(
  adapter: SecretStoreAdapter<K>,
  key: K,
): Promise<SecretClearOutcome> {
  try {
    return await prisma.$transaction(async (tx) => {
      const deleted = await adapter.remove(tx, key);
      if (deleted === 0) return { ok: true as const, cleared: false };
      await adapter.audit(tx, key, "clear");
      return { ok: true as const, cleared: true };
    });
  } catch {
    return { ok: false, reason: adapter.clearErrorReason };
  }
}
