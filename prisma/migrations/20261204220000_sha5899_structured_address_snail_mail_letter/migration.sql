-- AlterTable
ALTER TABLE "Recipient" ADD COLUMN "addressLine1" TEXT;
ALTER TABLE "Recipient" ADD COLUMN "addressLine2" TEXT;
ALTER TABLE "Recipient" ADD COLUMN "city" TEXT;
ALTER TABLE "Recipient" ADD COLUMN "country" TEXT;
ALTER TABLE "Recipient" ADD COLUMN "postalCode" TEXT;
ALTER TABLE "Recipient" ADD COLUMN "state" TEXT;

-- CreateTable
CREATE TABLE "SnailMailLetter" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "sendId" INTEGER NOT NULL,
    "documentId" INTEGER NOT NULL,
    "stannpTemplateId" INTEGER NOT NULL,
    "stannpLetterId" TEXT,
    "status" TEXT NOT NULL,
    "testMode" BOOLEAN NOT NULL DEFAULT true,
    "liveMailRound" INTEGER,
    "cost" TEXT,
    "pdfUrl" TEXT,
    "lastError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SnailMailLetter_sendId_fkey" FOREIGN KEY ("sendId") REFERENCES "Send" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SnailMailLetter_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "LegalDocument" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "SnailMailLetter_status_idx" ON "SnailMailLetter"("status");

-- CreateIndex
CREATE INDEX "SnailMailLetter_sendId_createdAt_idx" ON "SnailMailLetter"("sendId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SnailMailLetter_sendId_stannpTemplateId_liveMailRound_key" ON "SnailMailLetter"("sendId", "stannpTemplateId", "liveMailRound");

