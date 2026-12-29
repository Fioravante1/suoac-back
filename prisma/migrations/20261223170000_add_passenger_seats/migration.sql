-- AlterTable
ALTER TABLE "event_passenger_days" ADD COLUMN     "bus_id" UUID,
ADD COLUMN     "seat_number" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "buses_id_event_day_id_key" ON "buses"("id", "event_day_id");

-- CreateIndex
CREATE INDEX "event_passenger_days_event_day_id_bus_id_idx" ON "event_passenger_days"("event_day_id", "bus_id");

-- CreateIndex
CREATE UNIQUE INDEX "event_passenger_days_bus_id_seat_number_key" ON "event_passenger_days"("bus_id", "seat_number");

-- AddForeignKey
ALTER TABLE "event_passenger_days" ADD CONSTRAINT "event_passenger_days_bus_id_event_day_id_fkey" FOREIGN KEY ("bus_id", "event_day_id") REFERENCES "buses"("id", "event_day_id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- O Prisma não representa CHECK no schema: ônibus e número da poltrona vêm sempre juntos.
ALTER TABLE "event_passenger_days" ADD CONSTRAINT "event_passenger_days_seat_pair_check" CHECK (
    ("bus_id" IS NULL AND "seat_number" IS NULL)
    OR ("bus_id" IS NOT NULL AND "seat_number" IS NOT NULL AND "seat_number" >= 1)
);
