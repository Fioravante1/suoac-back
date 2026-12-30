-- CreateTable
CREATE TABLE "login_throttles" (
    "key_hash" VARCHAR(64) NOT NULL,
    "failed_attempts" INTEGER NOT NULL,
    "last_failed_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "login_throttles_pkey" PRIMARY KEY ("key_hash")
);

-- CreateIndex
CREATE INDEX "login_throttles_last_failed_at_idx" ON "login_throttles"("last_failed_at");
