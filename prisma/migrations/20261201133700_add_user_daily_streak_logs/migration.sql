-- CreateEnum
CREATE TYPE "streak_day_statuses" AS ENUM ('completed', 'frozen');

-- CreateTable
CREATE TABLE "user_daily_streak_logs" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "activity_date" VARCHAR(10) NOT NULL,
    "status" "streak_day_statuses" NOT NULL DEFAULT 'completed',
    "streak_day_number" INTEGER NOT NULL DEFAULT 1,
    "activity_count" INTEGER NOT NULL DEFAULT 1,
    "lesson_count" INTEGER NOT NULL DEFAULT 0,
    "quiz_count" INTEGER NOT NULL DEFAULT 0,
    "coding_count" INTEGER NOT NULL DEFAULT 0,
    "xp_awarded" INTEGER NOT NULL DEFAULT 0,
    "first_activity_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_activity_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_daily_streak_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "user_daily_streak_logs_user_id_activity_date_idx" ON "user_daily_streak_logs"("user_id", "activity_date");

-- CreateIndex
CREATE UNIQUE INDEX "user_daily_streak_logs_user_id_activity_date_key" ON "user_daily_streak_logs"("user_id", "activity_date");

-- AddForeignKey
ALTER TABLE "user_daily_streak_logs" ADD CONSTRAINT "user_daily_streak_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
