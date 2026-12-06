-- AlterTable
ALTER TABLE "teacher_payouts" ALTER COLUMN "updated_at" DROP DEFAULT;

-- CreateTable
CREATE TABLE "learning_paths" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "target_goal" VARCHAR(300),
    "current_level" VARCHAR(20) NOT NULL,
    "weekly_hours" DOUBLE PRECISION NOT NULL DEFAULT 6.0,
    "preferred_category_names" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "preferred_topics" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "strategy_used" VARCHAR(50) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "learning_paths_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "learning_path_items" (
    "id" UUID NOT NULL,
    "learning_path_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "step_order" INTEGER NOT NULL,
    "stage_index" INTEGER NOT NULL,
    "stage_label" VARCHAR(120) NOT NULL,
    "estimated_hours" DOUBLE PRECISION NOT NULL,
    "relevance_score" DOUBLE PRECISION NOT NULL,
    "explanation" TEXT NOT NULL,

    CONSTRAINT "learning_path_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "learning_paths_user_id_is_active_idx" ON "learning_paths"("user_id", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "learning_path_items_learning_path_id_step_order_key" ON "learning_path_items"("learning_path_id", "step_order");

-- CreateIndex
CREATE UNIQUE INDEX "learning_path_items_learning_path_id_course_id_key" ON "learning_path_items"("learning_path_id", "course_id");

-- AddForeignKey
ALTER TABLE "learning_paths" ADD CONSTRAINT "learning_paths_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learning_path_items" ADD CONSTRAINT "learning_path_items_learning_path_id_fkey" FOREIGN KEY ("learning_path_id") REFERENCES "learning_paths"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learning_path_items" ADD CONSTRAINT "learning_path_items_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
