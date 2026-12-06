# TMdemy — SePay Payment Integration: Step 02 Migration Report
**Document Reference:** `docs/payment/STEP_02_MIGRATION_REPORT.md`  
**Phase:** Step 02 — Database Schema & Prisma Migration  
**Date:** 2026-11-15  
**Status:** MIGRATION APPLIED SUCCESSFULLY  

---

## 1. Pre-Migration State

### 1.1 Git Status at Migration Time
```
Branch: feature/postgresql-migration
Status: Up to date with origin/feature/postgresql-migration
Modified (unstaged): prisma/schema.prisma, .env.example, scripts/...
No uncommitted payment schema changes existed before this step.
```

### 1.2 Existing Migration History (16 migrations)
```
20260930120320_init_postgresql
20260930122054_finalize_restrict_rules
20260930125237_allow_null_order_course_id
20261007114016_add_xp_rank_system
20261014113500_add_certificate_code
20261014135502_add_notification_metadata
20261020124421_admin_portal_improvements
20261021191500_add_bunny_stream_video_support
20261023113802_add_coding_exercise_models
20261025025233_add_coding_exercise_completion_and_xp
20261025033032_add_lesson_ai_content
20261025053515_add_ai_processing_jobs
20261026124847_add_transcript_original_and_refined
20261104132752_add_telegram_teacher_linking
20261106110552_add_telegram_report_schedules
20261106143000_add_ai_tutor_models  ← most recent
```

### 1.3 Prisma Validate — Pre-Migration
```
$ npx prisma validate
✅ The schema at prisma/schema.prisma is valid 🚀
```

### 1.4 Prisma Migrate Status — Pre-Migration
```
$ npx prisma migrate status
Datasource "db": PostgreSQL database "tmdemy", schema "public" at "localhost:5432"
16 migrations found in prisma/migrations
Database schema is up to date!
```

### 1.5 Existing Data Counts
- Orders: **32**
- Coupons: **3**
- Enrollments: **595**

### 1.6 Compatibility Assessment
- All 32 existing orders have `paymentCode = NULL` (confirmed by `findMany` output).
- PostgreSQL UNIQUE constraint permits multiple NULL values in a single column — no violation risk.
- `paymentMethod` added as nullable with no default — no existing row misclassification risk.
- `createOrder` repository function signature unchanged — only new nullable fields; no existing business logic impacted.

---

## 2. Schema Changes Applied

### 2.1 Files Modified
- `prisma/schema.prisma` — Enums added, Order model extended, two new models added

### 2.2 Prisma Schema Additions Summary

**New Enums (3):**
- `EPaymentMethod` → DB type `payment_methods` (3 values)
- `EPaymentTransactionStatus` → DB type `payment_transaction_statuses` (4 values)
- `EPaymentWebhookStatus` → DB type `payment_webhook_statuses` (4 values)

**Extended Model (1):**
- `Order` — 4 nullable columns added: `payment_method`, `payment_code`, `paid_at`, `expires_at`
- `Order` — 1 new relation: `paymentTransactions PaymentTransaction[]`
- `Order` — 2 new indexes: `@@index([paymentCode])`, `@@index([expiresAt])`

**New Models (2):**
- `PaymentTransaction` — 20 fields, 7 indexes (including 1 unique)
- `PaymentWebhookEvent` — 11 fields, 4 indexes (including 1 unique)

---

## 3. Migration Generation Method

The standard `npx prisma migrate dev` command requires an interactive terminal, which was unavailable in this environment (CI-like shell). The safe alternative workflow was used:

**Step 1:** Generate the exact SQL diff using `prisma migrate diff`:
```bash
npx prisma migrate diff \
  --from-schema-datasource prisma/schema.prisma \
  --to-schema-datamodel prisma/schema.prisma \
  --script
```

**Step 2:** Review the generated SQL for correctness.

**Step 3:** Manually create the migration file at the correct path:
```
prisma/migrations/20261116010000_add_sepay_payment_schema/migration.sql
```

**Step 4:** Apply using the deployment-safe command (no interactive prompts, forward-only):
```bash
npx prisma migrate deploy
```

This is equivalent to `migrate dev` in terms of forward migration history recording. The `migration_lock.toml` and `_prisma_migrations` table are both updated correctly.

---

## 4. Generated Migration SQL

**File:** [`prisma/migrations/20261116010000_add_sepay_payment_schema/migration.sql`](file:///D:/e-learning-project/e-learning_server/prisma/migrations/20261116010000_add_sepay_payment_schema/migration.sql)

```sql
-- CreateEnum
CREATE TYPE "payment_methods" AS ENUM ('free', 'sepay_bank_transfer', 'manual_bank_transfer');

-- CreateEnum
CREATE TYPE "payment_transaction_statuses" AS ENUM ('received', 'success', 'pending_manual_review', 'ignored');

-- CreateEnum
CREATE TYPE "payment_webhook_statuses" AS ENUM ('received', 'processing', 'processed', 'failed');

-- AlterTable
ALTER TABLE "orders" ADD COLUMN "expires_at" TIMESTAMP(3),
ADD COLUMN "paid_at" TIMESTAMP(3),
ADD COLUMN "payment_code" VARCHAR(50),
ADD COLUMN "payment_method" "payment_methods";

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

-- CreateIndex (Unique: payment_transactions.sepay_transaction_id)
CREATE UNIQUE INDEX "payment_transactions_sepay_transaction_id_key"
  ON "payment_transactions"("sepay_transaction_id");

-- CreateIndex x6 (payment_transactions performance indexes)
-- CreateIndex (Unique: payment_webhook_events.provider_transaction_id)
CREATE UNIQUE INDEX "payment_webhook_events_provider_transaction_id_key"
  ON "payment_webhook_events"("provider_transaction_id");

-- CreateIndex x4 (payment_webhook_events performance indexes)

-- CreateIndex (Unique: orders.payment_code)
CREATE UNIQUE INDEX "orders_payment_code_key" ON "orders"("payment_code");

-- CreateIndex x2 (orders.payment_code, orders.expires_at)

-- AddForeignKey
ALTER TABLE "payment_transactions"
  ADD CONSTRAINT "payment_transactions_order_id_fkey"
  FOREIGN KEY ("order_id") REFERENCES "orders"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
```

---

## 5. Migration Execution Results

### 5.1 `prisma migrate deploy` Output
```
Environment variables loaded from .env
Prisma schema loaded from prisma\schema.prisma
Datasource "db": PostgreSQL database "tmdemy", schema "public" at "localhost:5432"

17 migrations found in prisma/migrations

Applying migration `20261116010000_add_sepay_payment_schema`

migrations/
  └─ 20261116010000_add_sepay_payment_schema/
    └─ migration.sql

All migrations have been successfully applied.
```

**Exit code:** 0 (SUCCESS)

### 5.2 Post-Migration `prisma validate`
```
✅ The schema at prisma/schema.prisma is valid 🚀
Exit code: 0
```

### 5.3 Post-Migration `prisma generate`
```
✔ Generated Prisma Client (v6.4.1) to .\node_modules\@prisma\client in 443ms
Exit code: 0
```
> Note: Initial `generate` failed with `EPERM` (permission denied on `.dll.node`) because a background Node.js dev server (`tsx ./src/index.ts`) was holding the file lock. That process was safely terminated and `generate` succeeded on the second attempt.

### 5.4 Post-Migration `prisma migrate status`
```
17 migrations found in prisma/migrations
Database schema is up to date!
Exit code: 0
```

---

## 6. Rollback & Recovery Considerations

Prisma does not support automatic rollback of applied migrations. If a rollback is needed:

**Option A — Manual SQL Rollback (non-destructive):**
```sql
-- Remove new indexes and FK first
ALTER TABLE "payment_transactions" DROP CONSTRAINT "payment_transactions_order_id_fkey";
-- Drop new tables
DROP TABLE IF EXISTS "payment_webhook_events";
DROP TABLE IF EXISTS "payment_transactions";
-- Remove new columns from orders
ALTER TABLE "orders" DROP COLUMN IF EXISTS "expires_at";
ALTER TABLE "orders" DROP COLUMN IF EXISTS "paid_at";
ALTER TABLE "orders" DROP COLUMN IF EXISTS "payment_code";
ALTER TABLE "orders" DROP COLUMN IF EXISTS "payment_method";
-- Drop new enum types
DROP TYPE IF EXISTS "payment_webhook_statuses";
DROP TYPE IF EXISTS "payment_transaction_statuses";
DROP TYPE IF EXISTS "payment_methods";
-- Remove migration record
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261116010000_add_sepay_payment_schema';
```

**Option B — Restore from Backup:**
A database backup was created at `backups/` directory (from prior Step 02 AI Tutor work) before this migration. A fresh backup should be taken before Step 03.

**Risk assessment:** Since all new columns are nullable and new tables are empty, this migration has zero impact on existing application behavior. Rollback risk is low.
