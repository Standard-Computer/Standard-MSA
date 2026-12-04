-- AlterTable
ALTER TABLE "Send" ADD COLUMN "reminderEnabledAt" DATETIME;
ALTER TABLE "Send" ADD COLUMN "reminderStopMode" TEXT;

-- CreateTable
CREATE TABLE "ReminderPolicy" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "stopMode" TEXT NOT NULL DEFAULT 'on_click',
    "autoEnableNewSends" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ReminderStep" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "dayOffset" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "archivedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "SendReminder" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "sendId" INTEGER NOT NULL,
    "stepId" INTEGER NOT NULL,
    "dueAt" DATETIME NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "outboundId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SendReminder_sendId_fkey" FOREIGN KEY ("sendId") REFERENCES "Send" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SendReminder_stepId_fkey" FOREIGN KEY ("stepId") REFERENCES "ReminderStep" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "ReminderStep_dayOffset_idx" ON "ReminderStep"("dayOffset");

-- CreateIndex
CREATE INDEX "SendReminder_sendId_createdAt_idx" ON "SendReminder"("sendId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SendReminder_sendId_stepId_key" ON "SendReminder"("sendId", "stepId");
