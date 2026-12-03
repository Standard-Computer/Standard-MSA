// Test-only helper for SealedSecret rows (SHA-5828).
//
// This lived in src/lib/crypto/secretBox.ts and its own doc comment said
// "only used by tests" — so it was a production export with no production
// reader, which the quality bar treats as dead code. It is a test assertion
// helper, so it lives with the tests, next to tests/legal/_pdfReadback.ts and
// under the same `_` prefix that keeps it out of the `*.test.ts` glob.

import { timingSafeEqual } from "node:crypto";

import type { SealedSecret } from "../../src/lib/crypto/secretBox";

/**
 * Do two sealed secrets hold the same ciphertext?
 *
 * Used to assert that a replace really rewrote the row, so the comparison is
 * on ciphertext and never needs a key. Constant-time anyway: the inputs are
 * secret-derived.
 */
export function sameCiphertext(a: SealedSecret, b: SealedSecret): boolean {
  const left = Buffer.from(a.ciphertext, "base64url");
  const right = Buffer.from(b.ciphertext, "base64url");
  return left.length === right.length && timingSafeEqual(left, right);
}
