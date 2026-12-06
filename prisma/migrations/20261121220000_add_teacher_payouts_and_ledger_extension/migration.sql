-- =====================================================================
-- STEP 10.1: Teacher Payouts Schema, Ledger Extension & Integrity Guards
-- =====================================================================
-- Strictly additive & backward-compatible forward migration (#21).
-- Preserves migrations #18, #19, and #20 completely untouched and retains
-- 100% of existing TeacherEarning & TeacherLedgerEntry rows intact.
--
-- Additions:
--   1. New enum `teacher_payout_statuses` ('requested', 'approved', 'paid', 'rejected', 'canceled').
--   2. Atomic upgrade of `teacher_ledger_entry_types` enum adding
--      'payout_requested', 'payout_released', 'payout_paid' (using safe
--      type-swap so CHECK constraints & partial unique indexes referencing
--      the new enum values commit cleanly inside one transaction without
--      PostgreSQL SQLSTATE 55P04).
--   3. New table `teacher_payouts` with immutable bank destination snapshot,
--      external bank transfer evidence constraints (mandatory unique
--      payment_reference on PAID), audit timestamps, composite (id, teacher_id)
--      unique key, immutability/state-machine trigger, and deferred ledger triggers.
--   4. Extension of `teacher_ledger_entries`: nullable `earning_id`, nullable
--      `payout_id` with composite FK (payout_id, teacher_id), XOR reference
--      constraint, deterministic idempotency-key & zero-sum conservation checks,
--      single-terminal payout ledger uniqueness, and hardened BEFORE INSERT
--      validation trigger with DB-level non-negative bucket overdraft protection.
-- =====================================================================

-- 1. CreateEnum: teacher_payout_statuses
CREATE TYPE "teacher_payout_statuses" AS ENUM (
    'requested',
    'approved',
    'paid',
    'rejected',
    'canceled'
);

-- 2. CreateTable: teacher_payouts
CREATE TABLE "teacher_payouts" (
    "id" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "teacher_id" UUID NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'VND',
    "amount" BIGINT NOT NULL,

    -- Immutable bank destination snapshot captured at request time
    "bank_name" VARCHAR(120) NOT NULL,
    "bank_account_number" VARCHAR(50) NOT NULL,
    "bank_account_holder" VARCHAR(120) NOT NULL,
    "bank_branch" VARCHAR(120),

    "status" "teacher_payout_statuses" NOT NULL DEFAULT 'requested',

    -- External bank transfer evidence (mandatory for PAID)
    "payment_reference" VARCHAR(128),
    "payment_proof_url" TEXT,
    "paid_at" TIMESTAMPTZ(3),
    "paid_by_admin_id" UUID,

    -- Review / rejection / cancellation metadata
    "teacher_note" VARCHAR(500),
    "admin_note" VARCHAR(500),
    "rejection_reason" VARCHAR(500),
    "reviewed_at" TIMESTAMPTZ(3),
    "reviewed_by_admin_id" UUID,
    "canceled_at" TIMESTAMPTZ(3),

    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "teacher_payouts_pkey" PRIMARY KEY ("id")
);

-- 3. Indexes, Unique Constraints & Foreign Keys on teacher_payouts
CREATE UNIQUE INDEX "teacher_payouts_code_key"
    ON "teacher_payouts"("code");

CREATE UNIQUE INDEX "teacher_payouts_payment_reference_key"
    ON "teacher_payouts"("payment_reference");

-- Case-insensitive trimmed uniqueness on payment_reference (prevents "FT-1" vs " ft-1 ")
CREATE UNIQUE INDEX "uq_teacher_payouts_payment_reference_norm"
    ON "teacher_payouts" (upper(btrim("payment_reference")))
    WHERE "payment_reference" IS NOT NULL;

CREATE UNIQUE INDEX "teacher_payouts_id_teacher_id_key"
    ON "teacher_payouts"("id", "teacher_id");

CREATE INDEX "teacher_payouts_teacher_id_status_created_at_idx"
    ON "teacher_payouts"("teacher_id", "status", "created_at");

CREATE INDEX "teacher_payouts_status_created_at_idx"
    ON "teacher_payouts"("status", "created_at");

CREATE INDEX "teacher_payouts_paid_by_admin_id_idx"
    ON "teacher_payouts"("paid_by_admin_id");

CREATE INDEX "teacher_payouts_reviewed_by_admin_id_idx"
    ON "teacher_payouts"("reviewed_by_admin_id");

ALTER TABLE "teacher_payouts"
    ADD CONSTRAINT "teacher_payouts_teacher_id_fkey"
    FOREIGN KEY ("teacher_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "teacher_payouts"
    ADD CONSTRAINT "teacher_payouts_paid_by_admin_id_fkey"
    FOREIGN KEY ("paid_by_admin_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "teacher_payouts"
    ADD CONSTRAINT "teacher_payouts_reviewed_by_admin_id_fkey"
    FOREIGN KEY ("reviewed_by_admin_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 4. CHECK Constraints on teacher_payouts
ALTER TABLE "teacher_payouts"
    ADD CONSTRAINT "chk_teacher_payout_currency_vnd"
        CHECK ("currency" = 'VND'),
    ADD CONSTRAINT "chk_teacher_payout_code_nonempty"
        CHECK (length(btrim("code")) > 0),
    ADD CONSTRAINT "chk_teacher_payout_amount_pos"
        CHECK ("amount" > 0 AND "amount" <= 9999999999),
    ADD CONSTRAINT "chk_teacher_payout_bank_snapshot_nonempty"
        CHECK (
            length(btrim("bank_name")) > 0
            AND length(btrim("bank_account_number")) > 0
            AND length(btrim("bank_account_holder")) > 0
        ),
    ADD CONSTRAINT "chk_teacher_payout_paid_evidence"
        CHECK (
            (
                "status" = 'paid'::"teacher_payout_statuses"
                AND "payment_reference" IS NOT NULL
                AND length(btrim("payment_reference")) > 0
                AND "paid_at" IS NOT NULL
                AND "paid_by_admin_id" IS NOT NULL
            )
            OR (
                "status" <> 'paid'::"teacher_payout_statuses"
                AND "payment_reference" IS NULL
                AND "paid_at" IS NULL
                AND "paid_by_admin_id" IS NULL
            )
        ),
    ADD CONSTRAINT "chk_teacher_payout_rejection_evidence"
        CHECK (
            (
                "status" = 'rejected'::"teacher_payout_statuses"
                AND "rejection_reason" IS NOT NULL
                AND length(btrim("rejection_reason")) > 0
                AND "reviewed_at" IS NOT NULL
                AND "reviewed_by_admin_id" IS NOT NULL
            )
            OR (
                "status" <> 'rejected'::"teacher_payout_statuses"
                AND "rejection_reason" IS NULL
            )
        ),
    ADD CONSTRAINT "chk_teacher_payout_canceled_evidence"
        CHECK (
            (
                "status" = 'canceled'::"teacher_payout_statuses"
                AND "canceled_at" IS NOT NULL
            )
            OR (
                "status" <> 'canceled'::"teacher_payout_statuses"
                AND "canceled_at" IS NULL
            )
        );

-- 5. Atomically upgrade `teacher_ledger_entry_types` enum & extend `teacher_ledger_entries`
--    Drop dependent partial index & check constraint before swapping enum type; recreate immediately.
DROP INDEX IF EXISTS "uq_teacher_ledger_earning_event";
ALTER TABLE "teacher_ledger_entries"
    DROP CONSTRAINT IF EXISTS "chk_teacher_ledger_step09_event_shapes";

CREATE TYPE "teacher_ledger_entry_types_new" AS ENUM (
    'earning_recognized',
    'earning_released',
    'payout_requested',
    'payout_released',
    'payout_paid'
);

ALTER TABLE "teacher_ledger_entries"
    ALTER COLUMN "entry_type" TYPE "teacher_ledger_entry_types_new"
    USING ("entry_type"::text::"teacher_ledger_entry_types_new");

DROP TYPE "teacher_ledger_entry_types";
ALTER TYPE "teacher_ledger_entry_types_new" RENAME TO "teacher_ledger_entry_types";

-- Make earning_id nullable and add payout_id + index + composite ownership FK
ALTER TABLE "teacher_ledger_entries"
    ALTER COLUMN "earning_id" DROP NOT NULL,
    ADD COLUMN "payout_id" UUID;

CREATE INDEX "teacher_ledger_entries_payout_id_idx"
    ON "teacher_ledger_entries"("payout_id");

ALTER TABLE "teacher_ledger_entries"
    ADD CONSTRAINT "teacher_ledger_entries_payout_id_teacher_id_fkey"
    FOREIGN KEY ("payout_id", "teacher_id") REFERENCES "teacher_payouts"("id", "teacher_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Recreate earning partial unique index + add payout partial unique indexes
CREATE UNIQUE INDEX "uq_teacher_ledger_earning_event"
    ON "teacher_ledger_entries" ("earning_id", "entry_type")
    WHERE "earning_id" IS NOT NULL
      AND "entry_type" IN (
        'earning_recognized'::"teacher_ledger_entry_types",
        'earning_released'::"teacher_ledger_entry_types"
    );

CREATE UNIQUE INDEX "uq_teacher_ledger_payout_event"
    ON "teacher_ledger_entries" ("payout_id", "entry_type")
    WHERE "payout_id" IS NOT NULL
      AND "entry_type" IN (
        'payout_requested'::"teacher_ledger_entry_types",
        'payout_released'::"teacher_ledger_entry_types",
        'payout_paid'::"teacher_ledger_entry_types"
    );

-- A single TeacherPayout can NEVER have both PAYOUT_RELEASED and PAYOUT_PAID
CREATE UNIQUE INDEX "uq_teacher_ledger_payout_single_terminal"
    ON "teacher_ledger_entries" ("payout_id")
    WHERE "payout_id" IS NOT NULL
      AND "entry_type" IN (
        'payout_released'::"teacher_ledger_entry_types",
        'payout_paid'::"teacher_ledger_entry_types"
    );

-- Recreate event-shape constraint (retaining name for STEP 09.1 backward compatibility)
-- and add explicit XOR reference constraint + exact payout conservation & idempotency key checks.
ALTER TABLE "teacher_ledger_entries"
    ADD CONSTRAINT "chk_teacher_ledger_reference_xor"
        CHECK (
            ("earning_id" IS NOT NULL AND "payout_id" IS NULL)
            OR ("earning_id" IS NULL AND "payout_id" IS NOT NULL)
        ),
    ADD CONSTRAINT "chk_teacher_ledger_step09_event_shapes"
        CHECK (
            (
                "entry_type" = 'earning_recognized'::"teacher_ledger_entry_types"
                AND "earning_id" IS NOT NULL
                AND "payout_id" IS NULL
                AND "reserved_delta" = 0
                AND "paid_out_delta" = 0
                AND (("pending_delta" > 0 AND "available_delta" = 0) OR ("pending_delta" = 0 AND "available_delta" > 0))
            )
            OR (
                "entry_type" = 'earning_released'::"teacher_ledger_entry_types"
                AND "earning_id" IS NOT NULL
                AND "payout_id" IS NULL
                AND "reserved_delta" = 0
                AND "paid_out_delta" = 0
                AND "pending_delta" < 0
                AND "available_delta" > 0
                AND "pending_delta" + "available_delta" = 0
            )
            OR (
                "entry_type" = 'payout_requested'::"teacher_ledger_entry_types"
                AND "earning_id" IS NULL
                AND "payout_id" IS NOT NULL
                AND "pending_delta" = 0
                AND "available_delta" < 0
                AND "reserved_delta" > 0
                AND "paid_out_delta" = 0
                AND ("pending_delta" + "available_delta" + "reserved_delta" + "paid_out_delta") = 0
                AND "idempotency_key" = ('payout:' || "payout_id"::text || ':requested')
            )
            OR (
                "entry_type" = 'payout_released'::"teacher_ledger_entry_types"
                AND "earning_id" IS NULL
                AND "payout_id" IS NOT NULL
                AND "pending_delta" = 0
                AND "available_delta" > 0
                AND "reserved_delta" < 0
                AND "paid_out_delta" = 0
                AND ("pending_delta" + "available_delta" + "reserved_delta" + "paid_out_delta") = 0
                AND "idempotency_key" = ('payout:' || "payout_id"::text || ':released')
            )
            OR (
                "entry_type" = 'payout_paid'::"teacher_ledger_entry_types"
                AND "earning_id" IS NULL
                AND "payout_id" IS NOT NULL
                AND "pending_delta" = 0
                AND "available_delta" = 0
                AND "reserved_delta" < 0
                AND "paid_out_delta" > 0
                AND ("pending_delta" + "available_delta" + "reserved_delta" + "paid_out_delta") = 0
                AND "idempotency_key" = ('payout:' || "payout_id"::text || ':paid')
            )
        );

-- =====================================================================
-- 6. IMMUTABILITY, STATE-MACHINE & CROSS-TABLE INTEGRITY TRIGGERS
-- =====================================================================

-- A. Protect TeacherPayout snapshot immutability & strict lifecycle transitions
CREATE OR REPLACE FUNCTION fn_protect_teacher_payout() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'teacher_payouts records cannot be deleted' USING ERRCODE = '42501';
    END IF;

    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.code IS DISTINCT FROM OLD.code
       OR NEW.teacher_id IS DISTINCT FROM OLD.teacher_id
       OR NEW.currency IS DISTINCT FROM OLD.currency
       OR NEW.amount IS DISTINCT FROM OLD.amount
       OR NEW.bank_name IS DISTINCT FROM OLD.bank_name
       OR NEW.bank_account_number IS DISTINCT FROM OLD.bank_account_number
       OR NEW.bank_account_holder IS DISTINCT FROM OLD.bank_account_holder
       OR NEW.bank_branch IS DISTINCT FROM OLD.bank_branch
       OR NEW.teacher_note IS DISTINCT FROM OLD.teacher_note
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'Immutable TeacherPayout snapshot columns cannot be modified' USING ERRCODE = '42501';
    END IF;

    -- Terminal states cannot be mutated at all
    IF OLD.status IN (
        'paid'::"teacher_payout_statuses",
        'rejected'::"teacher_payout_statuses",
        'canceled'::"teacher_payout_statuses"
    ) THEN
        RAISE EXCEPTION 'Terminal TeacherPayout (%) cannot be modified', OLD.status USING ERRCODE = '42501';
    END IF;

    -- Allowed transitions:
    --   requested -> approved | paid | rejected | canceled
    --   approved  -> paid | rejected
    IF NEW.status IS DISTINCT FROM OLD.status THEN
        IF OLD.status = 'requested'::"teacher_payout_statuses" THEN
            IF NEW.status NOT IN (
                'approved'::"teacher_payout_statuses",
                'paid'::"teacher_payout_statuses",
                'rejected'::"teacher_payout_statuses",
                'canceled'::"teacher_payout_statuses"
            ) THEN
                RAISE EXCEPTION 'Invalid TeacherPayout status transition % -> %', OLD.status, NEW.status USING ERRCODE = '42501';
            END IF;
        ELSIF OLD.status = 'approved'::"teacher_payout_statuses" THEN
            IF NEW.status NOT IN (
                'paid'::"teacher_payout_statuses",
                'rejected'::"teacher_payout_statuses"
            ) THEN
                RAISE EXCEPTION 'Invalid TeacherPayout status transition % -> %', OLD.status, NEW.status USING ERRCODE = '42501';
            END IF;
        ELSE
            RAISE EXCEPTION 'Invalid TeacherPayout status transition % -> %', OLD.status, NEW.status USING ERRCODE = '42501';
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_teacher_payouts_protect
    BEFORE UPDATE OR DELETE ON "teacher_payouts"
    FOR EACH ROW EXECUTE FUNCTION fn_protect_teacher_payout();

CREATE TRIGGER trg_teacher_payouts_no_truncate
    BEFORE TRUNCATE ON "teacher_payouts"
    FOR EACH STATEMENT EXECUTE FUNCTION fn_forbid_commission_truncate();

-- B. Deferred constraint triggers guaranteeing atomic payout <-> ledger pairing
CREATE OR REPLACE FUNCTION fn_verify_teacher_payout_requested_ledger() RETURNS trigger AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
          FROM "teacher_ledger_entries"
         WHERE payout_id = NEW.id
           AND teacher_id = NEW.teacher_id
           AND entry_type = 'payout_requested'::"teacher_ledger_entry_types"
           AND available_delta = -(NEW.amount::numeric)
           AND reserved_delta = (NEW.amount::numeric)
    ) THEN
        RAISE EXCEPTION 'TeacherPayout cannot commit without a matching PAYOUT_REQUESTED ledger entry'
            USING ERRCODE = '23514';
    END IF;

    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER trg_teacher_payouts_require_requested_ledger
    AFTER INSERT ON "teacher_payouts"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW
    EXECUTE FUNCTION fn_verify_teacher_payout_requested_ledger();

CREATE OR REPLACE FUNCTION fn_verify_teacher_payout_paid_ledger() RETURNS trigger AS $$
BEGIN
    IF NEW.payment_reference IS NULL OR length(btrim(NEW.payment_reference)) = 0 THEN
        RAISE EXCEPTION 'TeacherPayout cannot commit as PAID without non-empty payment_reference'
            USING ERRCODE = '23514';
    END IF;

    IF NOT EXISTS (
        SELECT 1
          FROM "teacher_ledger_entries"
         WHERE payout_id = NEW.id
           AND teacher_id = NEW.teacher_id
           AND entry_type = 'payout_paid'::"teacher_ledger_entry_types"
           AND reserved_delta = -(NEW.amount::numeric)
           AND paid_out_delta = (NEW.amount::numeric)
    ) THEN
        RAISE EXCEPTION 'TeacherPayout cannot commit with status=paid without a matching PAYOUT_PAID ledger entry'
            USING ERRCODE = '23514';
    END IF;

    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER trg_teacher_payouts_require_paid_ledger
    AFTER INSERT OR UPDATE OF "status" ON "teacher_payouts"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW
    WHEN (NEW.status = 'paid'::"teacher_payout_statuses")
    EXECUTE FUNCTION fn_verify_teacher_payout_paid_ledger();

CREATE OR REPLACE FUNCTION fn_verify_teacher_payout_released_ledger() RETURNS trigger AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
          FROM "teacher_ledger_entries"
         WHERE payout_id = NEW.id
           AND teacher_id = NEW.teacher_id
           AND entry_type = 'payout_released'::"teacher_ledger_entry_types"
           AND reserved_delta = -(NEW.amount::numeric)
           AND available_delta = (NEW.amount::numeric)
    ) THEN
        RAISE EXCEPTION 'TeacherPayout cannot commit with status=% without a matching PAYOUT_RELEASED ledger entry', NEW.status
            USING ERRCODE = '23514';
    END IF;

    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER trg_teacher_payouts_require_released_ledger
    AFTER INSERT OR UPDATE OF "status" ON "teacher_payouts"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW
    WHEN (NEW.status IN ('rejected'::"teacher_payout_statuses", 'canceled'::"teacher_payout_statuses"))
    EXECUTE FUNCTION fn_verify_teacher_payout_released_ledger();

-- C. Extend `fn_validate_teacher_ledger_against_earning()` to validate BOTH earning & payout entries
CREATE OR REPLACE FUNCTION fn_validate_teacher_ledger_against_earning() RETURNS trigger AS $$
DECLARE
    v_earning RECORD;
    v_recognized_pending NUMERIC(12, 2);
    v_payout RECORD;
    v_requested_reserved NUMERIC(12, 2);
    v_current_available NUMERIC(18, 2);
    v_current_reserved NUMERIC(18, 2);
BEGIN
    -- Branch 1: Earning lifecycle ledger entries (STEP 09 invariants preserved verbatim)
    IF NEW.entry_type IN (
        'earning_recognized'::"teacher_ledger_entry_types",
        'earning_released'::"teacher_ledger_entry_types"
    ) THEN
        IF NEW.earning_id IS NULL OR NEW.payout_id IS NOT NULL THEN
            RAISE EXCEPTION 'Earning ledger entry requires earning_id and null payout_id' USING ERRCODE = '23514';
        END IF;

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
    END IF;

    -- Branch 2: Payout lifecycle ledger entries (STEP 10.1)
    IF NEW.payout_id IS NULL OR NEW.earning_id IS NOT NULL THEN
        RAISE EXCEPTION 'Payout ledger entry requires payout_id and null earning_id' USING ERRCODE = '23514';
    END IF;

    SELECT id, teacher_id, currency, amount, status, payment_reference
      INTO v_payout
      FROM "teacher_payouts"
     WHERE id = NEW.payout_id AND teacher_id = NEW.teacher_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Ledger entry references missing or mismatched TeacherPayout' USING ERRCODE = '23503';
    END IF;

    IF NEW.currency <> v_payout.currency THEN
        RAISE EXCEPTION 'Ledger entry currency must match TeacherPayout currency' USING ERRCODE = '23514';
    END IF;

    IF NEW.entry_type = 'payout_requested'::"teacher_ledger_entry_types" THEN
        IF NEW.pending_delta <> 0
           OR NEW.available_delta <> -(v_payout.amount::numeric)
           OR NEW.reserved_delta <> (v_payout.amount::numeric)
           OR NEW.paid_out_delta <> 0 THEN
            RAISE EXCEPTION 'PAYOUT_REQUESTED deltas must match TeacherPayout.amount exactly' USING ERRCODE = '23514';
        END IF;

        SELECT COALESCE(SUM(available_delta), 0)
          INTO v_current_available
          FROM "teacher_ledger_entries"
         WHERE teacher_id = NEW.teacher_id;

        IF v_current_available + NEW.available_delta < 0 THEN
            RAISE EXCEPTION 'Insufficient available balance for PAYOUT_REQUESTED' USING ERRCODE = '23514';
        END IF;

    ELSIF NEW.entry_type = 'payout_released'::"teacher_ledger_entry_types" THEN
        IF v_payout.status NOT IN ('rejected'::"teacher_payout_statuses", 'canceled'::"teacher_payout_statuses") THEN
            RAISE EXCEPTION 'PAYOUT_RELEASED requires REJECTED or CANCELED TeacherPayout' USING ERRCODE = '23514';
        END IF;

        IF NEW.pending_delta <> 0
           OR NEW.available_delta <> (v_payout.amount::numeric)
           OR NEW.reserved_delta <> -(v_payout.amount::numeric)
           OR NEW.paid_out_delta <> 0 THEN
            RAISE EXCEPTION 'PAYOUT_RELEASED deltas must match TeacherPayout.amount exactly' USING ERRCODE = '23514';
        END IF;

        SELECT reserved_delta INTO v_requested_reserved
          FROM "teacher_ledger_entries"
         WHERE payout_id = NEW.payout_id
           AND entry_type = 'payout_requested'::"teacher_ledger_entry_types";

        IF NOT FOUND OR v_requested_reserved <> (v_payout.amount::numeric) THEN
            RAISE EXCEPTION 'PAYOUT_RELEASED requires prior PAYOUT_REQUESTED ledger entry' USING ERRCODE = '23514';
        END IF;

        SELECT COALESCE(SUM(reserved_delta), 0)
          INTO v_current_reserved
          FROM "teacher_ledger_entries"
         WHERE teacher_id = NEW.teacher_id;

        IF v_current_reserved + NEW.reserved_delta < 0 THEN
            RAISE EXCEPTION 'Insufficient reserved balance for PAYOUT_RELEASED' USING ERRCODE = '23514';
        END IF;

    ELSIF NEW.entry_type = 'payout_paid'::"teacher_ledger_entry_types" THEN
        IF v_payout.status <> 'paid'::"teacher_payout_statuses"
           OR v_payout.payment_reference IS NULL
           OR length(btrim(v_payout.payment_reference)) = 0 THEN
            RAISE EXCEPTION 'PAYOUT_PAID requires PAID TeacherPayout with non-empty payment_reference' USING ERRCODE = '23514';
        END IF;

        IF NEW.pending_delta <> 0
           OR NEW.available_delta <> 0
           OR NEW.reserved_delta <> -(v_payout.amount::numeric)
           OR NEW.paid_out_delta <> (v_payout.amount::numeric) THEN
            RAISE EXCEPTION 'PAYOUT_PAID deltas must match TeacherPayout.amount exactly' USING ERRCODE = '23514';
        END IF;

        SELECT reserved_delta INTO v_requested_reserved
          FROM "teacher_ledger_entries"
         WHERE payout_id = NEW.payout_id
           AND entry_type = 'payout_requested'::"teacher_ledger_entry_types";

        IF NOT FOUND OR v_requested_reserved <> (v_payout.amount::numeric) THEN
            RAISE EXCEPTION 'PAYOUT_PAID requires prior PAYOUT_REQUESTED ledger entry' USING ERRCODE = '23514';
        END IF;

        SELECT COALESCE(SUM(reserved_delta), 0)
          INTO v_current_reserved
          FROM "teacher_ledger_entries"
         WHERE teacher_id = NEW.teacher_id;

        IF v_current_reserved + NEW.reserved_delta < 0 THEN
            RAISE EXCEPTION 'Insufficient reserved balance for PAYOUT_PAID' USING ERRCODE = '23514';
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
