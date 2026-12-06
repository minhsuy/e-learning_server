-- CreateEnum
CREATE TYPE "payment_methods" AS ENUM ('free', 'sepay_bank_transfer', 'manual_bank_transfer');

-- CreateEnum
CREATE TYPE "payment_transaction_statuses" AS ENUM ('received', 'success', 'pending_manual_review', 'ignored');

-- CreateEnum
CREATE TYPE "payment_webhook_statuses" AS ENUM ('received', 'processing', 'processed', 'failed');

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "expires_at" TIMESTAMP(3),
ADD COLUMN     "paid_at" TIMESTAMP(3),
ADD COLUMN     "payment_code" VARCHAR(50),
ADD COLUMN     "payment_method" "payment_methods";

-- CreateTable
CREATE TABLE "payment_transactions" (
    "id" UUID NOT NULL,
    "provider" VARCHAR(50) NOT NULL DEFAULT 'sepay',
    "sepay_transaction_id" BIGINT NOT NULL,
    "order_id" UUID,
    "gateway" VARCHAR(50),
    "transaction_date" TIMESTAMP(3),
    "account_number" VARCHAR(50) NOT NULL,
    "sub_account" VARCHAR(50),
    "transfer_type" VARCHAR(10) NOT NULL,
    "transfer_amount" DECIMAL(12,2) NOT NULL,
    "accumulated" DECIMAL(14,2),
    "payment_code" VARCHAR(50),
    "content" TEXT NOT NULL,
    "reference_code" VARCHAR(100),
    "description" TEXT,
    "status" "payment_transaction_statuses" NOT NULL DEFAULT 'received',
    "notes" TEXT,
    "raw_payload" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMP(3),

    CONSTRAINT "payment_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_webhook_events" (
    "id" UUID NOT NULL,
    "provider" VARCHAR(50) NOT NULL DEFAULT 'sepay',
    "provider_transaction_id" BIGINT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "payment_webhook_statuses" NOT NULL DEFAULT 'received',
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processing_started_at" TIMESTAMP(3),
    "processed_at" TIMESTAMP(3),
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "next_retry_at" TIMESTAMP(3),

    CONSTRAINT "payment_webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_transactions_sepay_transaction_id_key" ON "payment_transactions"("sepay_transaction_id");

-- CreateIndex
CREATE INDEX "payment_transactions_order_id_idx" ON "payment_transactions"("order_id");

-- CreateIndex
CREATE INDEX "payment_transactions_sepay_transaction_id_idx" ON "payment_transactions"("sepay_transaction_id");

-- CreateIndex
CREATE INDEX "payment_transactions_payment_code_idx" ON "payment_transactions"("payment_code");

-- CreateIndex
CREATE INDEX "payment_transactions_account_number_idx" ON "payment_transactions"("account_number");

-- CreateIndex
CREATE INDEX "payment_transactions_status_idx" ON "payment_transactions"("status");

-- CreateIndex
CREATE INDEX "payment_transactions_created_at_idx" ON "payment_transactions"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payment_webhook_events_provider_transaction_id_key" ON "payment_webhook_events"("provider_transaction_id");

-- CreateIndex
CREATE INDEX "payment_webhook_events_provider_transaction_id_idx" ON "payment_webhook_events"("provider_transaction_id");

-- CreateIndex
CREATE INDEX "payment_webhook_events_status_idx" ON "payment_webhook_events"("status");

-- CreateIndex
CREATE INDEX "payment_webhook_events_received_at_idx" ON "payment_webhook_events"("received_at");

-- CreateIndex
CREATE INDEX "payment_webhook_events_next_retry_at_idx" ON "payment_webhook_events"("next_retry_at");

-- CreateIndex
CREATE UNIQUE INDEX "orders_payment_code_key" ON "orders"("payment_code");

-- CreateIndex
CREATE INDEX "orders_payment_code_idx" ON "orders"("payment_code");

-- CreateIndex
CREATE INDEX "orders_expires_at_idx" ON "orders"("expires_at");

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
