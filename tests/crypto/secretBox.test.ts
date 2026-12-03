// AES-256-GCM secret box (SHA-5815, GH #37 item 2).
//
// Pure, so no database and no key resolution here — tests/email/credentials-db
// covers persistence. The properties that matter are the ones a caller above
// relies on to fail closed: a wrong key THROWS rather than returning
// plausible bytes, and every field is integrity-protected.
//
// Every secret in this file is an obvious fake, and deliberately not shaped
// like a real provider key: gitleaks is a required check, and redact.ts's own
// `SG.x.y` / `api-<24+>` patterns are the shapes to stay away from unless a
// test is about those patterns.

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import {
  generateKeyMaterial,
  KEY_BYTES,
  last4Of,
  open,
  parseKeyMaterial,
  seal,
  SECRET_BOX_ALGORITHM,
  SecretBoxError,
} from "../../src/lib/crypto/secretBox";
import { sameCiphertext } from "./_sealed";

const SECRET = "not-a-real-password-0000";

function key(): Buffer {
  const parsed = parseKeyMaterial(generateKeyMaterial());
  assert.ok(parsed, "generated material must parse");
  return parsed;
}

test("seal then open round-trips the exact plaintext", () => {
  const k = key();
  const sealed = seal(SECRET, k);
  assert.equal(sealed.algorithm, SECRET_BOX_ALGORITHM);
  assert.equal(open(sealed, k), SECRET);
  // The ciphertext is not the plaintext in disguise.
  assert.ok(!sealed.ciphertext.includes("not-a-real"));
  assert.ok(!Buffer.from(sealed.ciphertext, "base64url").toString("utf8").includes("password"));
});

test("a fresh IV per write, so the same secret never seals to the same bytes", () => {
  const k = key();
  const a = seal(SECRET, k);
  const b = seal(SECRET, k);
  assert.notEqual(a.iv, b.iv, "IV must be fresh per write");
  assert.ok(!sameCiphertext(a, b), "same plaintext + same key must not repeat ciphertext");
  // Both still decrypt: a fresh IV is not a new key.
  assert.equal(open(a, k), SECRET);
  assert.equal(open(b, k), SECRET);
});

test("the wrong key fails closed — throws, never returns plaintext", () => {
  const sealed = seal(SECRET, key());
  assert.throws(() => open(sealed, key()), SecretBoxError);
  // And not by accident of length: an all-zero key of the right width too.
  assert.throws(() => open(sealed, Buffer.alloc(KEY_BYTES)), SecretBoxError);
});

test("tampering with any field fails closed", () => {
  const k = key();
  const sealed = seal(SECRET, k);
  const flip = (value: string): string => {
    const bytes = Buffer.from(value, "base64url");
    bytes[0] ^= 0x01;
    return bytes.toString("base64url");
  };
  for (const field of ["iv", "authTag", "ciphertext"] as const) {
    assert.throws(
      () => open({ ...sealed, [field]: flip(sealed[field]) }, k),
      SecretBoxError,
      `a modified ${field} must not decrypt`,
    );
  }
  assert.throws(() => open({ ...sealed, algorithm: "aes-128-gcm" }, k), SecretBoxError);
  assert.throws(() => open({ ...sealed, iv: "not base64url!" }, k), SecretBoxError);
  // Right encoding, wrong width.
  assert.throws(() => open({ ...sealed, authTag: "AAAA" }, k), SecretBoxError);
});

test("a SecretBoxError message carries no key, ciphertext or plaintext", () => {
  const k = key();
  const sealed = seal(SECRET, k);
  const thrown = (() => {
    try {
      open(sealed, key());
      return null;
    } catch (err) {
      return err as Error;
    }
  })();
  assert.ok(thrown, "the wrong key must throw");
  for (const forbidden of [SECRET, sealed.ciphertext, sealed.iv, k.toString("base64url")]) {
    assert.ok(!thrown.message.includes(forbidden), "the message leaks a value");
  }
});

test("key material parses from base64url and hex, and only at 32 bytes", () => {
  const raw = randomBytes(KEY_BYTES);
  for (const encoded of [raw.toString("base64url"), raw.toString("hex")]) {
    const parsed = parseKeyMaterial(encoded);
    assert.ok(parsed, `${encoded.length}-char material must parse`);
    assert.equal(parsed.toString("hex"), raw.toString("hex"), "both encodings give the same key");
  }
  // Whitespace an operator pastes by accident does not break the key.
  assert.ok(parseKeyMaterial(`  ${raw.toString("base64url")}\n`));
  // Wrong widths and non-keys are refused, so appKey.ts can fail closed.
  for (const bad of [
    undefined,
    null,
    "",
    "   ",
    randomBytes(16).toString("base64url"),
    randomBytes(64).toString("base64url"),
    randomBytes(16).toString("hex"),
    "not a key at all",
    `${raw.toString("base64url")}=`,
  ]) {
    assert.equal(parseKeyMaterial(bad), null, `refused: ${String(bad).slice(0, 24)}`);
  }
});

test("generateKeyMaterial produces exactly what parseKeyMaterial accepts", () => {
  for (let i = 0; i < 25; i++) {
    const parsed = parseKeyMaterial(generateKeyMaterial());
    assert.ok(parsed && parsed.length === KEY_BYTES);
  }
});

test("a key of the wrong width is refused rather than silently padded", () => {
  assert.throws(() => seal(SECRET, Buffer.alloc(16)), SecretBoxError);
  assert.throws(() => open(seal(SECRET, key()), Buffer.alloc(31)), SecretBoxError);
});

test("last4 hints only when there is more secret than hint", () => {
  assert.equal(last4Of("abcdefgh"), "efgh");
  assert.equal(last4Of(SECRET), "0000");
  // Below 8 characters a "last 4" is half the secret, so there is no hint.
  assert.equal(last4Of("abcdefg"), "");
  assert.equal(last4Of("abcd"), "");
  assert.equal(last4Of(""), "");
  // And seal() stores exactly that, never more.
  assert.equal(seal("short", key()).last4, "");
  assert.equal(seal(SECRET, key()).last4, "0000");
});
