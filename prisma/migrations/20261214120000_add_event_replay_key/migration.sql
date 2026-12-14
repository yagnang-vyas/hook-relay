-- AlterTable
ALTER TABLE "events" ADD COLUMN     "replay_key" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "events_source_id_replay_key_key" ON "events"("source_id", "replay_key");
