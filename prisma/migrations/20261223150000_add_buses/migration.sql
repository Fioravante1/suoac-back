-- CreateTable
CREATE TABLE "buses" (
    "id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "capacity" INTEGER NOT NULL DEFAULT 46,
    "label" VARCHAR(100),
    "event_day_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "buses_pkey" PRIMARY KEY ("id"),
    -- O Prisma não representa CHECK no schema; as duas regras vivem só aqui.
    CONSTRAINT "buses_number_check" CHECK ("number" >= 1),
    CONSTRAINT "buses_capacity_check" CHECK ("capacity" >= 1)
);

-- CreateIndex
CREATE UNIQUE INDEX "buses_event_day_id_number_key" ON "buses"("event_day_id", "number");

-- AddForeignKey
ALTER TABLE "buses" ADD CONSTRAINT "buses_event_day_id_fkey" FOREIGN KEY ("event_day_id") REFERENCES "event_days"("id") ON DELETE CASCADE ON UPDATE CASCADE;
