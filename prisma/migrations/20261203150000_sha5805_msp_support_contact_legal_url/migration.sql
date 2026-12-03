-- SHA-5805 / Standard-MSA GH #35: the three install settings the bundled MSA
-- brands itself from — support email, support hours and the public legal URL.
--
-- Add-only: three nullable TEXT columns, no index, no backfill, nothing
-- dropped, renamed or retyped. A rollback is "ignore the new columns".
--
-- NO DEFAULT on any of them, and that is the requirement rather than an
-- omission. A default would be a value this repo invented for somebody
-- else's install: a support address that does not receive mail, hours in a
-- timezone nobody chose, or a legal URL on a hostname that is not this
-- deploy's. src/lib/legal/variables.ts renders an unset MSP token as the
-- visible labelled blank instead, which is the same posture
-- src/lib/legal/pdfDocument.ts takes on the cover citation: a dead citation
-- is worse than none.
--
-- NULL, not '': the identity writer (src/lib/identity/identity.ts) stores an
-- empty submission as NULL so "absent" has one representation and the
-- renderer's `|| null` fallthrough cannot be defeated by a blank string.

-- AlterTable
ALTER TABLE "MspIdentity" ADD COLUMN "supportEmail" TEXT;

-- AlterTable
ALTER TABLE "MspIdentity" ADD COLUMN "supportHours" TEXT;

-- AlterTable
ALTER TABLE "MspIdentity" ADD COLUMN "legalUrl" TEXT;
