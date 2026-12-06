-- AlterEnum
ALTER TYPE "ENotificationType" ADD VALUE 'study_reminder';

-- CreateTable
CREATE TABLE "study_reminder_settings" (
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
    "last_reminded_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "study_reminder_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "study_reminder_deliveries" (
    "id" UUID NOT NULL,
    "setting_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "reminder_type" VARCHAR(30) NOT NULL,
    "channel" VARCHAR(20) NOT NULL,
    "period_key" VARCHAR(80) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'CLAIMED',
    "error_message" TEXT,
    "metadata" JSONB,
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "study_reminder_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "study_reminder_settings_user_id_key" ON "study_reminder_settings"("user_id");

-- CreateIndex
CREATE INDEX "study_reminder_settings_is_enabled_next_run_at_idx" ON "study_reminder_settings"("is_enabled", "next_run_at");

-- CreateIndex
CREATE INDEX "study_reminder_deliveries_user_id_created_at_idx" ON "study_reminder_deliveries"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "study_reminder_deliveries_user_id_reminder_type_channel_per_key" ON "study_reminder_deliveries"("user_id", "reminder_type", "channel", "period_key");

-- AddForeignKey
ALTER TABLE "study_reminder_settings" ADD CONSTRAINT "study_reminder_settings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "study_reminder_deliveries" ADD CONSTRAINT "study_reminder_deliveries_setting_id_fkey" FOREIGN KEY ("setting_id") REFERENCES "study_reminder_settings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "study_reminder_deliveries" ADD CONSTRAINT "study_reminder_deliveries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
