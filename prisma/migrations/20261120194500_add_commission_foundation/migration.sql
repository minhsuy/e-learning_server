-- =====================================================================
-- STEP 09.1: Commission Policy & Earnings Database Foundation (Additive)
-- =====================================================================
-- Strictly additive migration. No existing business tables or rows are
-- modified or backfilled. Existing parent models gain referential FKs
-- from the new commission tables (ON DELETE RESTRICT / SET NULL).
-- =====================================================================

-- 1. CreateEnum (STEP 09 strict scope — no payout or refund enums)
CREATE TYPE "commission_policy_statuses" AS ENUM ('active', 'superseded');
CREATE TYPE "commission_completion_sources" AS ENUM ('sepay_webhook');
CREATE TYPE "teacher_earning_statuses" AS ENUM ('pending', 'available');
CREATE TYPE "teacher_ledger_entry_types" AS ENUM ('earning_recognized', 'earning_released');

-- 2. CreateTable: commission_activation_windows
CREATE TABLE "commission_activation_windows" (
    "id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "effective_from" TIMESTAMP(3) NOT NULL,
    "effective_until" TIMESTAMP(3),
    "changed_by_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commission_activation_windows_pkey" PRIMARY KEY ("id")
);

-- 3. CreateTable: commission_policies
CREATE TABLE "commission_policies" (
    "id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "teacher_rate_bps" INTEGER NOT NULL,
    "platform_rate_bps" INTEGER NOT NULL,
    "holding_period_days" INTEGER NOT NULL DEFAULT 7,
    "status" "commission_policy_statuses" NOT NULL DEFAULT 'active',
    "effective_from" TIMESTAMP(3) NOT NULL,
    "effective_until" TIMESTAMP(3),
    "notes" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commission_policies_pkey" PRIMARY KEY ("id")
);

-- 4. CreateTable: teacher_earnings
CREATE TABLE "teacher_earnings" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "payment_transaction_id" UUID NOT NULL,
    "teacher_id" UUID NOT NULL,
    "course_id" UUID,
    "original_course_id" UUID NOT NULL,
    "course_title_snapshot" VARCHAR(255) NOT NULL,
    "commission_policy_id" UUID NOT NULL,
    "commission_policy_version" INTEGER NOT NULL,
    "holding_period_days_snapshot" INTEGER NOT NULL,
    "completion_source" "commission_completion_sources" NOT NULL,
    "payment_method_snapshot" "payment_methods" NOT NULL,
    "currency" VARCHAR(10) NOT NULL DEFAULT 'VND',
    "gross_amount" DECIMAL(12,2) NOT NULL,
    "discount_amount" DECIMAL(12,2) NOT NULL,
    "commission_base" DECIMAL(12,2) NOT NULL,
    "teacher_rate_bps" INTEGER NOT NULL,
    "platform_rate_bps" INTEGER NOT NULL,
    "teacher_amount" DECIMAL(12,2) NOT NULL,
    "platform_amount" DECIMAL(12,2) NOT NULL,
    "status" "teacher_earning_statuses" NOT NULL DEFAULT 'pending',
    "recognized_at" TIMESTAMP(3) NOT NULL,
    "available_at" TIMESTAMP(3) NOT NULL,
    "released_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "teacher_earnings_pkey" PRIMARY KEY ("id")
);

-- 5. CreateTable: teacher_ledger_entries
CREATE TABLE "teacher_ledger_entries" (
    "id" UUID NOT NULL,
    "teacher_id" UUID NOT NULL,
    "earning_id" UUID NOT NULL,
    "entry_type" "teacher_ledger_entry_types" NOT NULL,
    "currency" VARCHAR(10) NOT NULL DEFAULT 'VND',
    "pending_delta" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "available_delta" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "reserved_delta" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "paid_out_delta" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "idempotency_key" VARCHAR(160) NOT NULL,
    "reason" TEXT,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "teacher_ledger_entries_pkey" PRIMARY KEY ("id")
);

-- 6. Standard Indexes & Unique Constraints
CREATE INDEX "commission_activation_windows_effective_from_effective_unti_idx"
    ON "commission_activation_windows"("effective_from", "effective_until");

CREATE UNIQUE INDEX "commission_policies_version_key"
    ON "commission_policies"("version");

CREATE INDEX "commission_policies_status_effective_from_idx"
    ON "commission_policies"("status", "effective_from");

CREATE UNIQUE INDEX "teacher_earnings_order_id_key"
    ON "teacher_earnings"("order_id");

CREATE UNIQUE INDEX "teacher_earnings_payment_transaction_id_key"
    ON "teacher_earnings"("payment_transaction_id");

CREATE INDEX "teacher_earnings_teacher_id_status_recognized_at_idx"
    ON "teacher_earnings"("teacher_id", "status", "recognized_at");

CREATE INDEX "teacher_earnings_status_available_at_id_idx"
    ON "teacher_earnings"("status", "available_at", "id");

CREATE INDEX "teacher_earnings_course_id_idx"
    ON "teacher_earnings"("course_id");

CREATE INDEX "teacher_earnings_commission_policy_id_idx"
    ON "teacher_earnings"("commission_policy_id");

CREATE INDEX "teacher_earnings_recognized_at_idx"
    ON "teacher_earnings"("recognized_at");

CREATE UNIQUE INDEX "teacher_earnings_id_teacher_id_key"
    ON "teacher_earnings"("id", "teacher_id");

CREATE UNIQUE INDEX "teacher_ledger_entries_idempotency_key_key"
    ON "teacher_ledger_entries"("idempotency_key");

CREATE INDEX "teacher_ledger_entries_teacher_id_created_at_id_idx"
    ON "teacher_ledger_entries"("teacher_id", "created_at", "id");

CREATE INDEX "teacher_ledger_entries_earning_id_idx"
    ON "teacher_ledger_entries"("earning_id");

CREATE INDEX "teacher_ledger_entries_entry_type_created_at_idx"
    ON "teacher_ledger_entries"("entry_type", "created_at");

-- 7. Foreign Keys (including composite ownership FK on teacher_ledger_entries)
ALTER TABLE "commission_activation_windows"
    ADD CONSTRAINT "commission_activation_windows_changed_by_id_fkey"
    FOREIGN KEY ("changed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "commission_policies"
    ADD CONSTRAINT "commission_policies_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "teacher_earnings"
    ADD CONSTRAINT "teacher_earnings_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "teacher_earnings"
    ADD CONSTRAINT "teacher_earnings_payment_transaction_id_fkey"
    FOREIGN KEY ("payment_transaction_id") REFERENCES "payment_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "teacher_earnings"
    ADD CONSTRAINT "teacher_earnings_teacher_id_fkey"
    FOREIGN KEY ("teacher_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "teacher_earnings"
    ADD CONSTRAINT "teacher_earnings_course_id_fkey"
    FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "teacher_earnings"
    ADD CONSTRAINT "teacher_earnings_commission_policy_id_fkey"
    FOREIGN KEY ("commission_policy_id") REFERENCES "commission_policies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "teacher_ledger_entries"
    ADD CONSTRAINT "teacher_ledger_entries_teacher_id_fkey"
    FOREIGN KEY ("teacher_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "teacher_ledger_entries"
    ADD CONSTRAINT "teacher_ledger_entries_earning_id_teacher_id_fkey"
    FOREIGN KEY ("earning_id", "teacher_id") REFERENCES "teacher_earnings"("id", "teacher_id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "teacher_ledger_entries"
    ADD CONSTRAINT "teacher_ledger_entries_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =====================================================================
-- 8. PARTIAL UNIQUE INDEXES (LOWERCASE MAPPED POSTGRESQL ENUM LABELS)
-- =====================================================================

-- At most ONE active global CommissionPolicy
CREATE UNIQUE INDEX "uq_commission_policies_single_active"
    ON "commission_policies" ("status")
    WHERE "status" = 'active'::"commission_policy_statuses";

-- At most ONE currently open activation window (effective_until IS NULL)
CREATE UNIQUE INDEX "uq_commission_activation_single_current"
    ON "commission_activation_windows" (("effective_until" IS NULL))
    WHERE "effective_until" IS NULL;

-- Physically prevent duplicate EARNING_RECOGNIZED or EARNING_RELEASED rows for the same earning
CREATE UNIQUE INDEX "uq_teacher_ledger_earning_event"
    ON "teacher_ledger_entries" ("earning_id", "entry_type")
    WHERE "entry_type" IN (
        'earning_recognized'::"teacher_ledger_entry_types",
        'earning_released'::"teacher_ledger_entry_types"
    );

-- =====================================================================
-- 9. CHECK CONSTRAINTS (EXACT MONETARY FORMULAS & LIFECYCLE INVARIANTS)
-- =====================================================================

ALTER TABLE "commission_activation_windows"
    ADD CONSTRAINT "chk_commission_activation_window_order"
        CHECK ("effective_until" IS NULL OR "effective_until" > "effective_from"),
    ADD CONSTRAINT "chk_commission_activation_reason_nonempty"
        CHECK (length(btrim("reason")) > 0);

ALTER TABLE "commission_policies"
    ADD CONSTRAINT "chk_commission_policy_version_pos"
        CHECK ("version" >= 1),
    ADD CONSTRAINT "chk_commission_policy_name_nonempty"
        CHECK (length(btrim("name")) > 0),
    ADD CONSTRAINT "chk_commission_policy_bps_sum"
        CHECK ("teacher_rate_bps" >= 0 AND "platform_rate_bps" >= 0 AND "teacher_rate_bps" + "platform_rate_bps" = 10000),
    ADD CONSTRAINT "chk_commission_policy_holding_days"
        CHECK ("holding_period_days" >= 0 AND "holding_period_days" <= 30),
    ADD CONSTRAINT "chk_commission_policy_effective_window"
        CHECK (
            ("status" = 'active'::"commission_policy_statuses" AND "effective_until" IS NULL)
            OR ("status" = 'superseded'::"commission_policy_statuses" AND "effective_until" IS NOT NULL AND "effective_until" >= "effective_from")
        );

ALTER TABLE "teacher_earnings"
    ADD CONSTRAINT "chk_teacher_earning_currency_vnd"
        CHECK ("currency" = 'VND'),
    ADD CONSTRAINT "chk_teacher_earning_payment_method_sepay"
        CHECK ("payment_method_snapshot" = 'sepay_bank_transfer'::"payment_methods"),
    ADD CONSTRAINT "chk_teacher_earning_policy_version_pos"
        CHECK ("commission_policy_version" >= 1),
    ADD CONSTRAINT "chk_teacher_earning_holding_days"
        CHECK ("holding_period_days_snapshot" >= 0 AND "holding_period_days_snapshot" <= 30),
    ADD CONSTRAINT "chk_teacher_earning_bps_sum"
        CHECK ("teacher_rate_bps" >= 0 AND "platform_rate_bps" >= 0 AND "teacher_rate_bps" + "platform_rate_bps" = 10000),
    ADD CONSTRAINT "chk_teacher_earning_gross_discount_base"
        CHECK (
            "gross_amount" >= 0
            AND "discount_amount" >= 0
            AND "discount_amount" <= "gross_amount"
            AND "commission_base" > 0
            AND "commission_base" <= 9999999999
            AND "gross_amount" - "discount_amount" = "commission_base"
        ),
    ADD CONSTRAINT "chk_teacher_earning_exact_formula"
        CHECK (
            "teacher_amount" >= 0
            AND "platform_amount" >= 0
            AND "teacher_amount" = FLOOR(("commission_base" * "teacher_rate_bps") / 10000::numeric)
            AND "platform_amount" = "commission_base" - "teacher_amount"
        ),
    ADD CONSTRAINT "chk_teacher_earning_whole_vnd"
        CHECK (
            "gross_amount" = TRUNC("gross_amount")
            AND "discount_amount" = TRUNC("discount_amount")
            AND "commission_base" = TRUNC("commission_base")
            AND "teacher_amount" = TRUNC("teacher_amount")
            AND "platform_amount" = TRUNC("platform_amount")
        ),
    ADD CONSTRAINT "chk_teacher_earning_lifecycle_consistency"
        CHECK (
            -- Case 1: Zero teacher share -> immediately finalized AVAILABLE, no release queue
            ("teacher_amount" = 0 AND "status" = 'available'::"teacher_earning_statuses" AND "available_at" = "recognized_at" AND "released_at" = "recognized_at")
            -- Case 2: Positive share in holding period -> PENDING, holding > 0, available_at > recognized_at, released_at NULL
            OR ("teacher_amount" > 0 AND "status" = 'pending'::"teacher_earning_statuses" AND "holding_period_days_snapshot" > 0 AND "available_at" > "recognized_at" AND "released_at" IS NULL)
            -- Case 3: Positive share released or immediate (holding = 0) -> AVAILABLE, released_at >= available_at >= recognized_at
            OR ("teacher_amount" > 0 AND "status" = 'available'::"teacher_earning_statuses" AND "available_at" >= "recognized_at" AND "released_at" IS NOT NULL AND "released_at" >= "available_at")
        );

ALTER TABLE "teacher_ledger_entries"
    ADD CONSTRAINT "chk_teacher_ledger_currency_vnd"
        CHECK ("currency" = 'VND'),
    ADD CONSTRAINT "chk_teacher_ledger_idempotency_nonempty"
        CHECK (length(btrim("idempotency_key")) > 0),
    ADD CONSTRAINT "chk_teacher_ledger_whole_vnd"
        CHECK (
            "pending_delta" = TRUNC("pending_delta")
            AND "available_delta" = TRUNC("available_delta")
            AND "reserved_delta" = TRUNC("reserved_delta")
            AND "paid_out_delta" = TRUNC("paid_out_delta")
        ),
    ADD CONSTRAINT "chk_teacher_ledger_step09_event_shapes"
        CHECK (
            "reserved_delta" = 0
            AND "paid_out_delta" = 0
            AND (
                ("entry_type" = 'earning_recognized'::"teacher_ledger_entry_types"
                    AND (("pending_delta" > 0 AND "available_delta" = 0) OR ("pending_delta" = 0 AND "available_delta" > 0)))
                OR ("entry_type" = 'earning_released'::"teacher_ledger_entry_types"
                    AND "pending_delta" < 0 AND "available_delta" > 0 AND "pending_delta" + "available_delta" = 0)
            )
        );

-- =====================================================================
-- 10. DATABASE-ENFORCED IMMUTABILITY & CROSS-TABLE INTEGRITY TRIGGERS
-- =====================================================================

-- Shared TRUNCATE blocker for immutable financial tables
CREATE OR REPLACE FUNCTION fn_forbid_commission_truncate() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION '% cannot be truncated; financial audit history is immutable', TG_TABLE_NAME
        USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

-- A. Activation window non-overlap & historical immutability protection
CREATE OR REPLACE FUNCTION fn_protect_commission_activation_window() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'commission_activation_windows records cannot be deleted' USING ERRCODE = '42501';
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NEW.id IS DISTINCT FROM OLD.id
           OR NEW.enabled IS DISTINCT FROM OLD.enabled
           OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
           OR NEW.changed_by_id IS DISTINCT FROM OLD.changed_by_id
           OR NEW.reason IS DISTINCT FROM OLD.reason
           OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
            RAISE EXCEPTION 'Immutable CommissionActivationWindow attributes cannot be modified' USING ERRCODE = '42501';
        END IF;

        IF NOT (OLD.effective_until IS NULL AND NEW.effective_until IS NOT NULL AND NEW.effective_until > OLD.effective_from) THEN
            RAISE EXCEPTION 'Closed CommissionActivationWindow history cannot be rewritten' USING ERRCODE = '42501';
        END IF;
    END IF;

    -- Prevent overlapping half-open intervals [effective_from, effective_until)
    IF EXISTS (
        SELECT 1
          FROM "commission_activation_windows" w
         WHERE w.id <> NEW.id
           AND w.effective_from < COALESCE(NEW.effective_until, 'infinity'::timestamp)
           AND NEW.effective_from < COALESCE(w.effective_until, 'infinity'::timestamp)
    ) THEN
        RAISE EXCEPTION 'Overlapping CommissionActivationWindow interval is prohibited' USING ERRCODE = '23P01';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_commission_activation_windows_protect
    BEFORE INSERT OR UPDATE OR DELETE ON "commission_activation_windows"
    FOR EACH ROW EXECUTE FUNCTION fn_protect_commission_activation_window();

CREATE TRIGGER trg_commission_activation_windows_no_truncate
    BEFORE TRUNCATE ON "commission_activation_windows"
    FOR EACH STATEMENT EXECUTE FUNCTION fn_forbid_commission_truncate();

-- B. Commission policy lifecycle protection & non-overlapping effective intervals
CREATE OR REPLACE FUNCTION fn_protect_commission_policy() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'commission_policies records cannot be deleted' USING ERRCODE = '42501';
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NEW.id IS DISTINCT FROM OLD.id
           OR NEW.version IS DISTINCT FROM OLD.version
           OR NEW.name IS DISTINCT FROM OLD.name
           OR NEW.teacher_rate_bps IS DISTINCT FROM OLD.teacher_rate_bps
           OR NEW.platform_rate_bps IS DISTINCT FROM OLD.platform_rate_bps
           OR NEW.holding_period_days IS DISTINCT FROM OLD.holding_period_days
           OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
           OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id
           OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
            RAISE EXCEPTION 'Immutable CommissionPolicy financial attributes cannot be modified' USING ERRCODE = '42501';
        END IF;

        IF NOT (
            OLD.status = 'active'::"commission_policy_statuses"
            AND NEW.status = 'superseded'::"commission_policy_statuses"
            AND OLD.effective_until IS NULL
            AND NEW.effective_until IS NOT NULL
        ) THEN
            RAISE EXCEPTION 'CommissionPolicy only allows active -> superseded transition setting effective_until once'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    -- Prevent overlapping half-open policy effective windows [effective_from, effective_until)
    IF EXISTS (
        SELECT 1
          FROM "commission_policies" p
         WHERE p.id <> NEW.id
           AND p.effective_from < COALESCE(NEW.effective_until, 'infinity'::timestamp)
           AND NEW.effective_from < COALESCE(p.effective_until, 'infinity'::timestamp)
    ) THEN
        RAISE EXCEPTION 'Overlapping CommissionPolicy effective interval is prohibited' USING ERRCODE = '23P01';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_commission_policies_protect
    BEFORE INSERT OR UPDATE OR DELETE ON "commission_policies"
    FOR EACH ROW EXECUTE FUNCTION fn_protect_commission_policy();

CREATE TRIGGER trg_commission_policies_no_truncate
    BEFORE TRUNCATE ON "commission_policies"
    FOR EACH STATEMENT EXECUTE FUNCTION fn_forbid_commission_truncate();

-- C. TeacherEarning cross-table settlement & policy evidence validation on INSERT
CREATE OR REPLACE FUNCTION fn_validate_teacher_earning_insert() RETURNS trigger AS $$
DECLARE
    v_order RECORD;
    v_payment RECORD;
    v_policy RECORD;
BEGIN
    IF NEW.course_id IS NOT NULL AND NEW.course_id <> NEW.original_course_id THEN
        RAISE EXCEPTION 'TeacherEarning.course_id must match original_course_id on creation' USING ERRCODE = '23514';
    END IF;

    SELECT id, status, payment_method, amount, discount, total
      INTO v_order
      FROM "orders"
     WHERE id = NEW.order_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'TeacherEarning references missing Order' USING ERRCODE = '23503';
    END IF;

    IF v_order.status <> 'completed'::"EOrderStatus" THEN
        RAISE EXCEPTION 'TeacherEarning requires COMPLETED Order' USING ERRCODE = '23514';
    END IF;

    IF v_order.payment_method IS DISTINCT FROM 'sepay_bank_transfer'::"payment_methods" THEN
        RAISE EXCEPTION 'TeacherEarning requires SEPAY_BANK_TRANSFER Order' USING ERRCODE = '23514';
    END IF;

    IF v_order.amount <> NEW.gross_amount
       OR v_order.discount <> NEW.discount_amount
       OR v_order.total <> NEW.commission_base THEN
        RAISE EXCEPTION 'TeacherEarning monetary snapshot must match Order amounts exactly' USING ERRCODE = '23514';
    END IF;

    SELECT id, order_id, status, transfer_amount
      INTO v_payment
      FROM "payment_transactions"
     WHERE id = NEW.payment_transaction_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'TeacherEarning references missing PaymentTransaction' USING ERRCODE = '23503';
    END IF;

    IF v_payment.order_id IS DISTINCT FROM NEW.order_id THEN
        RAISE EXCEPTION 'PaymentTransaction must belong to the same Order as TeacherEarning' USING ERRCODE = '23514';
    END IF;

    IF v_payment.status <> 'success'::"payment_transaction_statuses" THEN
        RAISE EXCEPTION 'TeacherEarning requires SUCCESS PaymentTransaction evidence' USING ERRCODE = '23514';
    END IF;

    IF v_payment.transfer_amount <> NEW.commission_base THEN
        RAISE EXCEPTION 'PaymentTransaction transfer_amount must equal TeacherEarning.commission_base' USING ERRCODE = '23514';
    END IF;

    SELECT id, version, teacher_rate_bps, platform_rate_bps, holding_period_days
      INTO v_policy
      FROM "commission_policies"
     WHERE id = NEW.commission_policy_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'TeacherEarning references missing CommissionPolicy' USING ERRCODE = '23503';
    END IF;

    IF v_policy.version <> NEW.commission_policy_version
       OR v_policy.teacher_rate_bps <> NEW.teacher_rate_bps
       OR v_policy.platform_rate_bps <> NEW.platform_rate_bps
       OR v_policy.holding_period_days <> NEW.holding_period_days_snapshot THEN
        RAISE EXCEPTION 'TeacherEarning policy snapshot must match referenced CommissionPolicy' USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_teacher_earnings_validate_insert
    BEFORE INSERT ON "teacher_earnings"
    FOR EACH ROW EXECUTE FUNCTION fn_validate_teacher_earning_insert();

-- D. Immutable snapshot protection on teacher_earnings (permits ONLY pending->available + FK course_id->NULL)
CREATE OR REPLACE FUNCTION fn_protect_teacher_earning_snapshot() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'teacher_earnings records cannot be deleted' USING ERRCODE = '42501';
    END IF;

    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.order_id IS DISTINCT FROM OLD.order_id
       OR NEW.payment_transaction_id IS DISTINCT FROM OLD.payment_transaction_id
       OR NEW.teacher_id IS DISTINCT FROM OLD.teacher_id
       OR NEW.original_course_id IS DISTINCT FROM OLD.original_course_id
       OR NEW.course_title_snapshot IS DISTINCT FROM OLD.course_title_snapshot
       OR NEW.commission_policy_id IS DISTINCT FROM OLD.commission_policy_id
       OR NEW.commission_policy_version IS DISTINCT FROM OLD.commission_policy_version
       OR NEW.holding_period_days_snapshot IS DISTINCT FROM OLD.holding_period_days_snapshot
       OR NEW.completion_source IS DISTINCT FROM OLD.completion_source
       OR NEW.payment_method_snapshot IS DISTINCT FROM OLD.payment_method_snapshot
       OR NEW.currency IS DISTINCT FROM OLD.currency
       OR NEW.gross_amount IS DISTINCT FROM OLD.gross_amount
       OR NEW.discount_amount IS DISTINCT FROM OLD.discount_amount
       OR NEW.commission_base IS DISTINCT FROM OLD.commission_base
       OR NEW.teacher_rate_bps IS DISTINCT FROM OLD.teacher_rate_bps
       OR NEW.platform_rate_bps IS DISTINCT FROM OLD.platform_rate_bps
       OR NEW.teacher_amount IS DISTINCT FROM OLD.teacher_amount
       OR NEW.platform_amount IS DISTINCT FROM OLD.platform_amount
       OR NEW.recognized_at IS DISTINCT FROM OLD.recognized_at
       OR NEW.available_at IS DISTINCT FROM OLD.available_at
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'Immutable TeacherEarning snapshot columns cannot be modified' USING ERRCODE = '42501';
    END IF;

    -- Only allow course_id -> NULL (FK ON DELETE SET NULL)
    IF NEW.course_id IS DISTINCT FROM OLD.course_id AND NEW.course_id IS NOT NULL THEN
        RAISE EXCEPTION 'TeacherEarning.course_id cannot be reassigned' USING ERRCODE = '42501';
    END IF;

    -- Only allow status: pending -> available (never available -> pending)
    IF NEW.status IS DISTINCT FROM OLD.status THEN
        IF NOT (
            OLD.status = 'pending'::"teacher_earning_statuses"
            AND NEW.status = 'available'::"teacher_earning_statuses"
        ) THEN
            RAISE EXCEPTION 'Invalid TeacherEarning status transition % -> %', OLD.status, NEW.status USING ERRCODE = '42501';
        END IF;
    END IF;

    IF OLD.released_at IS NOT NULL AND NEW.released_at IS DISTINCT FROM OLD.released_at THEN
        RAISE EXCEPTION 'TeacherEarning.released_at is immutable once set' USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_teacher_earnings_protect_snapshot
    BEFORE UPDATE OR DELETE ON "teacher_earnings"
    FOR EACH ROW EXECUTE FUNCTION fn_protect_teacher_earning_snapshot();

CREATE TRIGGER trg_teacher_earnings_no_truncate
    BEFORE TRUNCATE ON "teacher_earnings"
    FOR EACH STATEMENT EXECUTE FUNCTION fn_forbid_commission_truncate();

-- E. Append-only protection on teacher_ledger_entries (UPDATE / DELETE / TRUNCATE blocked)
CREATE OR REPLACE FUNCTION fn_forbid_teacher_ledger_mutation() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'teacher_ledger_entries is append-only; % is prohibited', TG_OP USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_teacher_ledger_entries_no_update_delete
    BEFORE UPDATE OR DELETE ON "teacher_ledger_entries"
    FOR EACH ROW EXECUTE FUNCTION fn_forbid_teacher_ledger_mutation();

CREATE TRIGGER trg_teacher_ledger_entries_no_truncate
    BEFORE TRUNCATE ON "teacher_ledger_entries"
    FOR EACH STATEMENT EXECUTE FUNCTION fn_forbid_teacher_ledger_mutation();

-- F. Cross-table ledger amount, ownership, lifecycle & recognition-before-release validation
CREATE OR REPLACE FUNCTION fn_validate_teacher_ledger_against_earning() RETURNS trigger AS $$
DECLARE
    v_earning RECORD;
    v_recognized_pending NUMERIC(12, 2);
BEGIN
    SELECT teacher_amount, status, holding_period_days_snapshot, currency, available_at, released_at
      INTO v_earning
      FROM "teacher_earnings"
     WHERE id = NEW.earning_id AND teacher_id = NEW.teacher_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Ledger entry references missing or mismatched TeacherEarning' USING ERRCODE = '23503';
    END IF;

    IF NEW.currency <> v_earning.currency THEN
        RAISE EXCEPTION 'Ledger entry currency must match TeacherEarning currency' USING ERRCODE = '23514';
    END IF;

    IF v_earning.teacher_amount <= 0 THEN
        RAISE EXCEPTION 'Zero-share TeacherEarning must not generate ledger entries' USING ERRCODE = '23514';
    END IF;

    IF NEW.entry_type = 'earning_recognized'::"teacher_ledger_entry_types" THEN
        IF (NEW.pending_delta + NEW.available_delta) <> v_earning.teacher_amount THEN
            RAISE EXCEPTION 'EARNING_RECOGNIZED delta must equal TeacherEarning.teacher_amount' USING ERRCODE = '23514';
        END IF;

        IF v_earning.holding_period_days_snapshot > 0 THEN
            IF NEW.pending_delta <> v_earning.teacher_amount OR NEW.available_delta <> 0 THEN
                RAISE EXCEPTION 'Holding-period earning must credit pending_delta' USING ERRCODE = '23514';
            END IF;
            IF v_earning.status <> 'pending'::"teacher_earning_statuses" THEN
                RAISE EXCEPTION 'Holding-period EARNING_RECOGNIZED requires PENDING TeacherEarning' USING ERRCODE = '23514';
            END IF;
        ELSE
            IF NEW.available_delta <> v_earning.teacher_amount OR NEW.pending_delta <> 0 THEN
                RAISE EXCEPTION 'Immediate earning must credit available_delta' USING ERRCODE = '23514';
            END IF;
            IF v_earning.status <> 'available'::"teacher_earning_statuses" THEN
                RAISE EXCEPTION 'Immediate EARNING_RECOGNIZED requires AVAILABLE TeacherEarning' USING ERRCODE = '23514';
            END IF;
        END IF;
    ELSIF NEW.entry_type = 'earning_released'::"teacher_ledger_entry_types" THEN
        IF NEW.available_delta <> v_earning.teacher_amount OR NEW.pending_delta <> -v_earning.teacher_amount THEN
            RAISE EXCEPTION 'EARNING_RELEASED delta must match TeacherEarning.teacher_amount' USING ERRCODE = '23514';
        END IF;

        IF v_earning.status <> 'available'::"teacher_earning_statuses"
           OR v_earning.released_at IS NULL
           OR v_earning.released_at < v_earning.available_at THEN
            RAISE EXCEPTION 'EARNING_RELEASED requires matured AVAILABLE TeacherEarning with released_at >= available_at'
                USING ERRCODE = '23514';
        END IF;

        SELECT pending_delta INTO v_recognized_pending
          FROM "teacher_ledger_entries"
         WHERE earning_id = NEW.earning_id
           AND entry_type = 'earning_recognized'::"teacher_ledger_entry_types";

        IF NOT FOUND OR v_recognized_pending <> v_earning.teacher_amount THEN
            RAISE EXCEPTION 'EARNING_RELEASED requires prior pending EARNING_RECOGNIZED entry' USING ERRCODE = '23514';
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_teacher_ledger_validate_insert
    BEFORE INSERT ON "teacher_ledger_entries"
    FOR EACH ROW EXECUTE FUNCTION fn_validate_teacher_ledger_against_earning();
