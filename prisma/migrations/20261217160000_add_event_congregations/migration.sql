-- AlterTable
ALTER TABLE "events" ADD COLUMN "all_congregations" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "event_congregations" (
    "id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "congregation_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_congregations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "event_congregations_event_id_congregation_id_key" ON "event_congregations"("event_id", "congregation_id");

-- CreateIndex
CREATE INDEX "event_congregations_congregation_id_idx" ON "event_congregations"("congregation_id");

-- AddForeignKey
ALTER TABLE "event_congregations" ADD CONSTRAINT "event_congregations_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_congregations" ADD CONSTRAINT "event_congregations_congregation_id_fkey" FOREIGN KEY ("congregation_id") REFERENCES "congregations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
