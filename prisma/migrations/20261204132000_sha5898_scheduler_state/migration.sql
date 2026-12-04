-- SHA-5898 / GH #52 Part B: the in-process scheduler's "last ran" readout.
--
-- ADD-ONLY. One CREATE TABLE and nothing else: no ALTER on an existing
-- table, no UPDATE, no backfill, and nothing that could make SQLite rebuild
-- a table. SendEvent, AcceptanceRecord and the published versions are
-- evidence (company standing bar, restated in #52), and a table rebuild is
-- exactly where evidence rows get silently reshaped.
--
-- A missing row means "never ticked", which src/lib/scheduler/state.ts
-- resolves to defaults — so this migration seeds nothing and an install that
-- has not run a tick yet is a real, readable state rather than an error.

-- CreateTable
CREATE TABLE "SchedulerState" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "lastTickAt" DATETIME,
    "lastTickMs" INTEGER,
    "lastOutcome" TEXT,
    "lastDetail" TEXT,
    "lastSource" TEXT,
    "tickCount" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL
);
