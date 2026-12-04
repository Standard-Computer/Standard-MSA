-- SHA-5893 / GH #50: which door created a send, and a stable list order.
--
-- ADD-ONLY: one nullable column and one index. Nothing is dropped, renamed,
-- retyped or rewritten, and no row is touched. A rollback is "ignore the new
-- column and drop the index"; every existing row reads NULL, which is this
-- column's "not recorded" value, so an install that upgrades is bit-for-bit
-- unchanged in behaviour.
--
-- NO BACKFILL, and that is a decision rather than an omission. Sean's report
-- was that API-created sends looked hidden, so the column exists to say which
-- door a send came through — and for a row created before the column existed
-- the honest answer is "we did not record it". Guessing (say, "anything with
-- no `sent` event was the API") would stamp a manufactured provenance onto
-- rows that are acceptance evidence. The operator list renders NULL as "—".
--
-- The index backs the list's `ORDER BY createdAt DESC, id DESC` with its
-- server-side LIMIT/OFFSET. `createdAt` alone is not unique — two sends
-- created in the same millisecond are ordinary — and an unstable sort under
-- OFFSET paging repeats one row on page 2 and skips another.

-- AlterTable
ALTER TABLE "Send" ADD COLUMN "origin" TEXT;

-- CreateIndex
CREATE INDEX "Send_createdAt_id_idx" ON "Send"("createdAt", "id");
