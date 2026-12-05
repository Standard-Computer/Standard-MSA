// The ONE production writer of SnailMailLetter rows (SHA-6061 § B4, per the
// CTO's 2026-12-05 correction on the card).
//
// Part A's unique index on (sendId, stannpTemplateId, liveMailRound) is
// necessary and NOT sufficient: liveMailRound is nullable, SQLite treats
// NULLs as distinct in a unique index, and no CHECK constraint ties
// testMode=false to a non-NULL ordinal. A live row written with the ordinal
// omitted therefore sits OUTSIDE the guard entirely — the next live attempt
// on the same (send, template) is not refused, and a second physical letter
// is posted and charged. Measured on the merged DDL: four live NULL-ordinal
// rows accepted on one (sendId, template) pair.
//
// So the invariant the index cannot see is enforced here, in the only code
// allowed to call `prisma.snailMailLetter.create`:
//
//   testMode === false  ⇔  liveMailRound is a number
//
// Both directions, because both cost money: a live row without an ordinal
// escapes the double-post guard (a second charge), and a test row HOLDING an
// ordinal occupies a live round slot, so a later real post at that round is
// refused as "already mailed" for a letter that was never live.
//
// A chokepoint is only real if nothing bypasses it, so
// tests/snailmail/letter-writer.test.ts pins — by scanning src/ — that this
// file contains the only `snailMailLetter.create` call site, and asserts the
// refusal against THIS function, not against a fixture helper that derives
// the ordinal and so can never produce the bad row.

import { prisma } from "@/lib/db";

export type SnailMailLetterClaim = {
  sendId: number;
  documentId: number;
  stannpTemplateId: number;
  status: string;
  testMode: boolean;
  liveMailRound: number | null;
};

/**
 * Insert one SnailMailLetter row, refusing any row that would sit outside
 * the unique index's reach. Throws before anything touches the database —
 * a violation here is a caller bug, never an operator outcome.
 */
export async function createSnailMailLetter(claim: SnailMailLetterClaim): Promise<number> {
  if (!claim.testMode && claim.liveMailRound == null) {
    throw new Error(
      "Refusing a live SnailMailLetter row without a liveMailRound: a live row " +
        "with a NULL ordinal is outside the unique index (SQLite NULLs are " +
        "distinct), so the double-post guard would never refuse the next attempt. " +
        "Allocate the round before writing the claim.",
    );
  }
  if (claim.testMode && claim.liveMailRound != null) {
    throw new Error(
      "Refusing a test SnailMailLetter row carrying a liveMailRound: a test row " +
        "holding a live round slot makes the index refuse a later REAL post at " +
        "that round. Test rows carry NULL.",
    );
  }
  const row = await prisma.snailMailLetter.create({
    data: {
      sendId: claim.sendId,
      documentId: claim.documentId,
      stannpTemplateId: claim.stannpTemplateId,
      status: claim.status,
      testMode: claim.testMode,
      liveMailRound: claim.liveMailRound,
    },
    select: { id: true },
  });
  return row.id;
}
