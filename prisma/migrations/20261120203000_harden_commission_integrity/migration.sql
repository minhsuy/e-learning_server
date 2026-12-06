-- =====================================================================
-- STEP 09.1.1: Additive Commission Financial Integrity Hardening
-- =====================================================================
-- Preserves 20261120194500_add_commission_foundation untouched.
-- Adds three database-level protections identified in Section 6 review:
--   1. Concurrency-safe GiST tsrange EXCLUDE constraints on
--      commission_activation_windows & commission_policies (core PG,
--      zero extensions required; closes READ COMMITTED write-skew races).
--   2. Course-ownership attribution check inside
--      fn_validate_teacher_earning_insert (verifies order.course_id =
--      original_course_id and courses.author_id = teacher_id).
--   3. DEFERRABLE INITIALLY DEFERRED constraint trigger preventing a
--      positive PENDING TeacherEarning from committing a transition to
--      AVAILABLE without a matching EARNING_RELEASED ledger entry.
-- =====================================================================

-- 1. Concurrency-safe half-open interval overlap exclusion constraints
--    (uses built-in core PostgreSQL tsrange GiST operator class; no extensions)
ALTER TABLE "commission_activation_windows"
    ADD CONSTRAINT "excl_commission_activation_no_overlap"
    EXCLUDE USING gist (tsrange("effective_from", "effective_until", '[)') WITH &&);

ALTER TABLE "commission_policies"
    ADD CONSTRAINT "excl_commission_policies_no_overlap"
    EXCLUDE USING gist (tsrange("effective_from", "effective_until", '[)') WITH &&);

-- 2. Harden TeacherEarning insert trigger to enforce Course & Author attribution
CREATE OR REPLACE FUNCTION fn_validate_teacher_earning_insert() RETURNS trigger AS $$
DECLARE
    v_order RECORD;
    v_payment RECORD;
    v_policy RECORD;
    v_course_author_id UUID;
BEGIN
    IF NEW.course_id IS NOT NULL AND NEW.course_id <> NEW.original_course_id THEN
        RAISE EXCEPTION 'TeacherEarning.course_id must match original_course_id on creation' USING ERRCODE = '23514';
    END IF;

    SELECT id, status, payment_method, amount, discount, total, course_id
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

    IF v_order.course_id IS NULL OR v_order.course_id <> NEW.original_course_id THEN
        RAISE EXCEPTION 'TeacherEarning.original_course_id must match Order.course_id' USING ERRCODE = '23514';
    END IF;

    SELECT author_id
      INTO v_course_author_id
      FROM "courses"
     WHERE id = NEW.original_course_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'TeacherEarning references missing Course for original_course_id' USING ERRCODE = '23503';
    END IF;

    IF v_course_author_id <> NEW.teacher_id THEN
        RAISE EXCEPTION 'TeacherEarning.teacher_id must match the Course author at recognition time' USING ERRCODE = '23514';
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

-- 3. Deferred constraint trigger preventing silent PENDING -> AVAILABLE without EARNING_RELEASED ledger entry
CREATE OR REPLACE FUNCTION fn_verify_teacher_earning_release_ledger() RETURNS trigger AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
          FROM "teacher_ledger_entries"
         WHERE earning_id = NEW.id
           AND teacher_id = NEW.teacher_id
           AND entry_type = 'earning_released'::"teacher_ledger_entry_types"
    ) THEN
        RAISE EXCEPTION 'Positive TeacherEarning cannot transition PENDING -> AVAILABLE without a matching EARNING_RELEASED ledger entry'
            USING ERRCODE = '23514';
    END IF;

    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER trg_teacher_earnings_require_release_ledger
    AFTER UPDATE OF "status" ON "teacher_earnings"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW
    WHEN (
        OLD.status = 'pending'::"teacher_earning_statuses"
        AND NEW.status = 'available'::"teacher_earning_statuses"
        AND NEW.teacher_amount > 0
    )
    EXECUTE FUNCTION fn_verify_teacher_earning_release_ledger();
