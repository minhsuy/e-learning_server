-- CreateEnum
CREATE TYPE "coding_mentor_modes" AS ENUM ('socratic_debug', 'clean_code_review');

-- AlterEnum
ALTER TYPE "XPTransactionType" ADD VALUE 'coding_clean_code_bonus';

-- CreateTable
CREATE TABLE "coding_mentor_feedbacks" (
    "id" UUID NOT NULL,
    "submission_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "exercise_id" UUID NOT NULL,
    "mode" "coding_mentor_modes" NOT NULL,
    "clean_code_score" INTEGER,
    "is_optimal_complexity" BOOLEAN,
    "time_complexity" VARCHAR(64),
    "space_complexity" VARCHAR(64),
    "feedback_payload" JSONB NOT NULL,
    "bonus_xp_awarded" INTEGER NOT NULL DEFAULT 0,
    "model_id" VARCHAR(80) NOT NULL,
    "prompt_version" VARCHAR(20) NOT NULL DEFAULT 'v1',
    "latency_ms" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "coding_mentor_feedbacks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "coding_mentor_feedbacks_submission_id_key" ON "coding_mentor_feedbacks"("submission_id");

-- CreateIndex
CREATE INDEX "coding_mentor_feedbacks_user_id_created_at_idx" ON "coding_mentor_feedbacks"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "coding_mentor_feedbacks_exercise_id_idx" ON "coding_mentor_feedbacks"("exercise_id");

-- AddForeignKey
ALTER TABLE "coding_mentor_feedbacks" ADD CONSTRAINT "coding_mentor_feedbacks_submission_id_fkey" FOREIGN KEY ("submission_id") REFERENCES "coding_submissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coding_mentor_feedbacks" ADD CONSTRAINT "coding_mentor_feedbacks_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coding_mentor_feedbacks" ADD CONSTRAINT "coding_mentor_feedbacks_exercise_id_fkey" FOREIGN KEY ("exercise_id") REFERENCES "coding_exercises"("id") ON DELETE CASCADE ON UPDATE CASCADE;
