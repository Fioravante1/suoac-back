-- AlterTable
ALTER TABLE "users" ADD COLUMN     "password_changed_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "password_change_attempts" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_change_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "password_change_attempts_user_id_created_at_idx" ON "password_change_attempts"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "password_change_attempts_created_at_idx" ON "password_change_attempts"("created_at");

-- AddForeignKey
ALTER TABLE "password_change_attempts" ADD CONSTRAINT "password_change_attempts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
