-- CreateTable
CREATE TABLE "refunds" (
    "id" UUID NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "refunded_at" TIMESTAMP(3) NOT NULL,
    "observations" TEXT,
    "event_id" UUID NOT NULL,
    "congregation_id" UUID NOT NULL,
    "registered_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "refunds_event_id_congregation_id_idx" ON "refunds"("event_id", "congregation_id");

-- CreateIndex
CREATE INDEX "refunds_congregation_id_idx" ON "refunds"("congregation_id");

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_congregation_id_fkey" FOREIGN KEY ("congregation_id") REFERENCES "congregations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_registered_by_id_fkey" FOREIGN KEY ("registered_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
