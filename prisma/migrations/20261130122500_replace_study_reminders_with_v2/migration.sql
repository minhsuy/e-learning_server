-- DropForeignKey
ALTER TABLE "study_reminder_deliveries" DROP CONSTRAINT "study_reminder_deliveries_setting_id_fkey";

-- DropForeignKey
ALTER TABLE "study_reminder_deliveries" DROP CONSTRAINT "study_reminder_deliveries_user_id_fkey";

-- DropForeignKey
ALTER TABLE "study_reminder_settings" DROP CONSTRAINT "study_reminder_settings_user_id_fkey";

-- DropTable
DROP TABLE "study_reminder_deliveries";

-- DropTable
DROP TABLE "study_reminder_settings";

-- CreateTable
CREATE TABLE "user_course_activities" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "last_activity_at" TIMESTAMP(3) NOT NULL,
    "last_activity_type" VARCHAR(40) NOT NULL,
    "last_entity_id" VARCHAR(100),
    "activity_count" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_course_activities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "study_reminder_v2_settings" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "is_enabled" BOOLEAN NOT NULL DEFAULT false,
    "reminder_time" VARCHAR(5) NOT NULL DEFAULT '20:00',
    "days_of_week" INTEGER[] DEFAULT ARRAY[1, 2, 3, 4, 5, 6, 7]::INTEGER[],
    "timezone" VARCHAR(50) NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
    "channel_in_app" BOOLEAN NOT NULL DEFAULT true,
    "channel_email" BOOLEAN NOT NULL DEFAULT false,
    "streak_at_risk_enabled" BOOLEAN NOT NULL DEFAULT true,
    "inactivity_days_threshold" INTEGER NOT NULL DEFAULT 3,
    "next_run_at" TIMESTAMP(3),
    "last_evaluated_at" TIMESTAMP(3),
    "last_reminded_at" TIMESTAMP(3),
    "processing_locked_at" TIMESTAMP(3),
    "processing_lock_id" VARCHAR(64),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "study_reminder_v2_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "study_reminder_v2_deliveries" (
    "id" UUID NOT NULL,
    "setting_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "course_id" UUID,
    "execution_key" VARCHAR(80) NOT NULL,
    "reminder_type" VARCHAR(30) NOT NULL,
    "channel" VARCHAR(20) NOT NULL,
    "period_key" VARCHAR(80) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'CLAIMED',
    "attempt_count" INTEGER NOT NULL DEFAULT 1,
    "skip_reason" VARCHAR(60),
    "failure_reason" TEXT,
    "metadata" JSONB,
    "claimed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "study_reminder_v2_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "user_course_activities_user_id_last_activity_at_idx" ON "user_course_activities"("user_id", "last_activity_at");

-- CreateIndex
CREATE INDEX "user_course_activities_course_id_idx" ON "user_course_activities"("course_id");

-- CreateIndex
CREATE UNIQUE INDEX "user_course_activities_user_id_course_id_key" ON "user_course_activities"("user_id", "course_id");

-- CreateIndex
CREATE UNIQUE INDEX "study_reminder_v2_settings_user_id_key" ON "study_reminder_v2_settings"("user_id");

-- CreateIndex
CREATE INDEX "study_reminder_v2_settings_is_enabled_next_run_at_idx" ON "study_reminder_v2_settings"("is_enabled", "next_run_at");

-- CreateIndex
CREATE INDEX "study_reminder_v2_settings_processing_locked_at_idx" ON "study_reminder_v2_settings"("processing_locked_at");

-- CreateIndex
CREATE INDEX "study_reminder_v2_deliveries_user_id_created_at_idx" ON "study_reminder_v2_deliveries"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "study_reminder_v2_deliveries_user_id_course_id_status_sent__idx" ON "study_reminder_v2_deliveries"("user_id", "course_id", "status", "sent_at");

-- CreateIndex
CREATE INDEX "study_reminder_v2_deliveries_status_claimed_at_idx" ON "study_reminder_v2_deliveries"("status", "claimed_at");

-- CreateIndex
CREATE UNIQUE INDEX "study_reminder_v2_deliveries_user_id_channel_period_key_key" ON "study_reminder_v2_deliveries"("user_id", "channel", "period_key");

-- AddForeignKey
ALTER TABLE "user_course_activities" ADD CONSTRAINT "user_course_activities_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_course_activities" ADD CONSTRAINT "user_course_activities_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "study_reminder_v2_settings" ADD CONSTRAINT "study_reminder_v2_settings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "study_reminder_v2_deliveries" ADD CONSTRAINT "study_reminder_v2_deliveries_setting_id_fkey" FOREIGN KEY ("setting_id") REFERENCES "study_reminder_v2_settings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "study_reminder_v2_deliveries" ADD CONSTRAINT "study_reminder_v2_deliveries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "study_reminder_v2_deliveries" ADD CONSTRAINT "study_reminder_v2_deliveries_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

