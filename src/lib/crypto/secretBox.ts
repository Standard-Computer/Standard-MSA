// Authenticated encryption for a stored secret (SHA-5815, GH #37 item 2).
//
// AES-256-GCM, a fresh 12-byte IV per write, and the 16-byte auth tag kept
// beside the ciphertext. GCM rather than CBC-plus-HMAC for one reason that
// matters here: decryption with the wrong key FAILS rather than returning
// plausible bytes, so `open()` throwing is a real integrity signal and the
// callers above can fail closed on it instead of handing an adapter garbage
// and watching a provider reject it with a confusing error.
//
// node:crypto rather than Web Crypto — the opposite of src/lib/auth/session.ts.
// That module is deliberately Web Crypto so the same code verifies a session
// in middleware; this one only ever runs in a server action, a server
// component or the queue sweep, and node:crypto gives GCM's auth tag as a
// first-class value instead of a tail slice.
//
// Everything here is PURE: a key in, bytes out. Key resolution and
// persistence are ./appKey.ts's job, so this file unit-tests with no database.

import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";

/** The one algorithm this app writes. Stored per row so a future bump can read today's rows. */
export const SECRET_BOX_ALGORITHM = "aes-256-gcm";

/** AES-256. */
export const KEY_BYTES = 32;
/** GCM's standard nonce width; 96 bits is what the mode is specified for. */
const IV_BYTES = 12;
/** Full-width GCM tag. */
const AUTH_TAG_BYTES = 16;

/**
 * Below this length a "last 4" is most of the secret, so there is no hint to
 * give. The UI renders presence and date alone in that case.
 */
const MIN_LENGTH_FOR_LAST4 = 8;

/** A sealed secret, exactly as a row stores it. No plaintext, by construction. */
export interface SealedSecret {
  readonly algorithm: string;
  /** base64url, 12 bytes, fresh per write. */
  readonly iv: string;
  /** base64url, 16 bytes. */
  readonly authTag: string;
  /** base64url. */
  readonly ciphertext: string;
  /** Last 4 characters of the plaintext, or "" when it is too short to hint at. */
  readonly last4: string;
}

/**
 * Why `open()` refused.
 *
 * Its message never carries ciphertext, a key, or a plaintext — it reaches an
 * operator-facing "not configured" reason, which is rendered.
 */
export class SecretBoxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretBoxError";
  }
}

/**
 * Parse supplied key material: 32 bytes as base64url or as hex.
 *
 * Returns null for anything else, including a correctly-encoded key of the
 * wrong width. The caller decides what a null means; ./appKey.ts treats a
 * PRESENT but unparsable env key as a misconfiguration and fails closed
 * rather than silently using a different key.
 */
export function parseKeyMaterial(raw: string | undefined | null): Buffer | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (value === "") return null;
  if (/^[0-9a-fA-F]+$/.test(value) && value.length === KEY_BYTES * 2) {
    return Buffer.from(value, "hex");
  }
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const bytes = Buffer.from(value, "base64url");
  return bytes.length === KEY_BYTES ? bytes : null;
}

/** Fresh key material, in the base64url form `parseKeyMaterial()` accepts. */
export function generateKeyMaterial(): string {
  return randomBytes(KEY_BYTES).toString("base64url");
}

/** The UI's hint: the last 4 characters, or "" when the secret is too short. */
export function last4Of(plaintext: string): string {
  return plaintext.length >= MIN_LENGTH_FOR_LAST4 ? plaintext.slice(-4) : "";
}

/** Encrypt `plaintext` under `key`. A fresh IV every call — never reused. */
export function seal(plaintext: string, key: Buffer): SealedSecret {
  assertKey(key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(SECRET_BOX_ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    algorithm: SECRET_BOX_ALGORITHM,
    iv: iv.toString("base64url"),
    authTag: cipher.getAuthTag().toString("base64url"),
    ciphertext: ciphertext.toString("base64url"),
    last4: last4Of(plaintext),
  };
}

/**
 * Decrypt a sealed secret, or throw.
 *
 * Throws — never returns a partial or a placeholder — on the wrong key, a
 * tampered ciphertext, a tampered tag, an unknown algorithm, or a malformed
 * field. A caller that cannot decrypt must report "not configured", not send
 * mail with a corrupted credential.
 */
export function open(sealed: SealedSecret, key: Buffer): string {
  assertKey(key);
  if (sealed.algorithm !== SECRET_BOX_ALGORITHM) {
    throw new SecretBoxError(`Unsupported stored-secret algorithm "${sealed.algorithm}".`);
  }
  const iv = decodeExact(sealed.iv, IV_BYTES, "iv");
  const authTag = decodeExact(sealed.authTag, AUTH_TAG_BYTES, "authTag");
  const ciphertext = decode(sealed.ciphertext, "ciphertext");
  const decipher = createDecipheriv(SECRET_BOX_ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    // GCM tag mismatch: the wrong key, or a modified row. Deliberately one
    // message for both — the difference is not something to disclose, and
    // neither case has a plaintext to return.
    throw new SecretBoxError(
      "A stored secret could not be decrypted with this instance's encryption key.",
    );
  }
}

/**
 * Do two sealed secrets hold the same ciphertext?
 *
 * Only used by tests asserting that a replace really rewrote the row, so the
 * comparison is on ciphertext and never needs a key. Constant-time anyway:
 * the inputs are secret-derived.
 */
export function sameCiphertext(a: SealedSecret, b: SealedSecret): boolean {
  const left = Buffer.from(a.ciphertext, "base64url");
  const right = Buffer.from(b.ciphertext, "base64url");
  return left.length === right.length && timingSafeEqual(left, right);
}

function assertKey(key: Buffer): void {
  if (key.length !== KEY_BYTES) {
    throw new SecretBoxError(`An ${SECRET_BOX_ALGORITHM} key must be ${KEY_BYTES} bytes.`);
  }
}

function decode(value: string, field: string): Buffer {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]*$/.test(value)) {
    throw new SecretBoxError(`Stored secret field "${field}" is not base64url.`);
  }
  return Buffer.from(value, "base64url");
}

function decodeExact(value: string, bytes: number, field: string): Buffer {
  const decoded = decode(value, field);
  if (decoded.length !== bytes) {
    throw new SecretBoxError(`Stored secret field "${field}" must be ${bytes} bytes.`);
  }
  return decoded;
}
