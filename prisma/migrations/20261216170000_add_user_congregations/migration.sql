-- CreateTable
CREATE TABLE "user_congregations" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "congregation_id" UUID NOT NULL,
    "role" "UserRole" NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_congregations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "user_congregations_user_id_congregation_id_key" ON "user_congregations"("user_id", "congregation_id");

-- CreateIndex
CREATE INDEX "user_congregations_congregation_id_idx" ON "user_congregations"("congregation_id");

-- AddForeignKey
ALTER TABLE "user_congregations" ADD CONSTRAINT "user_congregations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_congregations" ADD CONSTRAINT "user_congregations_congregation_id_fkey" FOREIGN KEY ("congregation_id") REFERENCES "congregations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: vincula cada usuário existente à sua congregação primária atual
INSERT INTO "user_congregations" ("id", "user_id", "congregation_id", "role", "created_at")
SELECT gen_random_uuid(), "id", "congregation_id", "role", "created_at"
FROM "users"
WHERE "congregation_id" IS NOT NULL
ON CONFLICT ("user_id", "congregation_id") DO NOTHING;
