-- Enable pgvector extension
CREATE EXTENSION IF NOT EXISTS vector;

-- CreateEnum
CREATE TYPE "ai_tutor_index_statuses" AS ENUM ('pending', 'processing', 'completed', 'failed');

-- CreateEnum
CREATE TYPE "ai_tutor_message_roles" AS ENUM ('user', 'assistant');

-- CreateTable
CREATE TABLE "lesson_chunks" (
    "id" UUID NOT NULL,
    "lesson_id" UUID NOT NULL,
    "chunk_index" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "start_time" DOUBLE PRECISION NOT NULL,
    "end_time" DOUBLE PRECISION NOT NULL,
    "embedding" vector(384),
    "content_hash" VARCHAR(64) NOT NULL,
    "embedding_model" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lesson_chunks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_tutor_index_states" (
    "id" UUID NOT NULL,
    "lesson_id" UUID NOT NULL,
    "content_hash" VARCHAR(64) NOT NULL,
    "embedding_model" VARCHAR(100) NOT NULL DEFAULT 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2',
    "status" "ai_tutor_index_statuses" NOT NULL DEFAULT 'pending',
    "chunk_count" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,
    "indexed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_tutor_index_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_tutor_sessions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "lesson_id" UUID NOT NULL,
    "title" VARCHAR(255) NOT NULL DEFAULT 'Cuộc trò chuyện mới',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_tutor_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_tutor_messages" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "role" "ai_tutor_message_roles" NOT NULL,
    "content" TEXT NOT NULL,
    "citations" JSONB NOT NULL DEFAULT '[]',
    "prompt_tokens" INTEGER,
    "completion_tokens" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_tutor_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "lesson_chunks_lesson_id_idx" ON "lesson_chunks"("lesson_id");

-- CreateIndex
CREATE UNIQUE INDEX "lesson_chunks_lesson_id_content_hash_chunk_index_key" ON "lesson_chunks"("lesson_id", "content_hash", "chunk_index");

-- CreateIndex
CREATE UNIQUE INDEX "ai_tutor_index_states_lesson_id_key" ON "ai_tutor_index_states"("lesson_id");

-- CreateIndex
CREATE INDEX "ai_tutor_index_states_status_idx" ON "ai_tutor_index_states"("status");

-- CreateIndex
CREATE INDEX "ai_tutor_sessions_user_id_lesson_id_idx" ON "ai_tutor_sessions"("user_id", "lesson_id");

-- CreateIndex
CREATE INDEX "ai_tutor_sessions_lesson_id_idx" ON "ai_tutor_sessions"("lesson_id");

-- CreateIndex
CREATE INDEX "ai_tutor_sessions_user_id_updated_at_idx" ON "ai_tutor_sessions"("user_id", "updated_at");

-- CreateIndex
CREATE INDEX "ai_tutor_messages_session_id_created_at_idx" ON "ai_tutor_messages"("session_id", "created_at");

-- AddForeignKey
ALTER TABLE "lesson_chunks" ADD CONSTRAINT "lesson_chunks_lesson_id_fkey" FOREIGN KEY ("lesson_id") REFERENCES "lessons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_tutor_index_states" ADD CONSTRAINT "ai_tutor_index_states_lesson_id_fkey" FOREIGN KEY ("lesson_id") REFERENCES "lessons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_tutor_sessions" ADD CONSTRAINT "ai_tutor_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_tutor_sessions" ADD CONSTRAINT "ai_tutor_sessions_lesson_id_fkey" FOREIGN KEY ("lesson_id") REFERENCES "lessons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_tutor_messages" ADD CONSTRAINT "ai_tutor_messages_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "ai_tutor_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Check Constraints
ALTER TABLE "lesson_chunks" ADD CONSTRAINT "lesson_chunks_chunk_index_check" CHECK ("chunk_index" >= 0);
ALTER TABLE "lesson_chunks" ADD CONSTRAINT "lesson_chunks_start_time_check" CHECK ("start_time" >= 0);
ALTER TABLE "lesson_chunks" ADD CONSTRAINT "lesson_chunks_end_time_check" CHECK ("end_time" >= "start_time");

ALTER TABLE "ai_tutor_index_states" ADD CONSTRAINT "ai_tutor_index_states_chunk_count_check" CHECK ("chunk_count" >= 0);

ALTER TABLE "ai_tutor_messages" ADD CONSTRAINT "ai_tutor_messages_prompt_tokens_check" CHECK ("prompt_tokens" IS NULL OR "prompt_tokens" >= 0);
ALTER TABLE "ai_tutor_messages" ADD CONSTRAINT "ai_tutor_messages_completion_tokens_check" CHECK ("completion_tokens" IS NULL OR "completion_tokens" >= 0);

