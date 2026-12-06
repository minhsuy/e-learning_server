-- =====================================================================
-- STEP 09.2: Commission Recognition Coordination & Database Invariants
-- =====================================================================
-- Strictly additive migration (#20). Preserves migrations #18 and #19
-- completely untouched. Zero existing business rows modified or backfilled.
--
-- Additions:
--   1. Singleton coordination table `commission_config_state` (id = 1)
--      providing deterministic PostgreSQL SERIALIZABLE stale-snapshot
--      detection (FOR SHARE in settlement vs UPDATE config_version + 1
--      in policy/activation writers, including empty-table first activation).
--   2. DEFERRABLE INITIALLY DEFERRED constraint trigger
--      `trg_teacher_earnings_require_recognized_ledger` enforcing that
--      every positive TeacherEarning commits with a matching
--      EARNING_RECOGNIZED ledger entry (zero-share earnings need none).
--   3. Hardened `fn_validate_teacher_earning_insert()` additionally
--      verifying that the snapshotted CommissionPolicy effective window
--      AND an enabled CommissionActivationWindow cover `recognized_at`.
-- =====================================================================

-- 1. Singleton coordination table for SERIALIZABLE config synchronization
CREATE TABLE "commission_config_state" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "config_version" BIGINT NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commission_config_state_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chk_commission_config_state_singleton" CHECK ("id" = 1),
    CONSTRAINT "chk_commission_config_state_version_pos" CHECK ("config_version" >= 1)
);

INSERT INTO "commission_config_state" ("id", "config_version", "updated_at")
VALUES (1, 1, CURRENT_TIMESTAMP);

CREATE OR REPLACE FUNCTION fn_protect_commission_config_state() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'commission_config_state singleton row cannot be deleted' USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'UPDATE' AND (NEW.id <> 1 OR NEW.config_version <= OLD.config_version) THEN
        RAISE EXCEPTION 'commission_config_state.config_version must strictly increase on singleton id=1'
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_commission_config_state_protect
    BEFORE UPDATE OR DELETE ON "commission_config_state"
    FOR EACH ROW EXECUTE FUNCTION fn_protect_commission_config_state();

CREATE TRIGGER trg_commission_config_state_no_truncate
    BEFORE TRUNCATE ON "commission_config_state"
    FOR EACH STATEMENT EXECUTE FUNCTION fn_forbid_commission_truncate();

-- 2. Deferred constraint trigger requiring EARNING_RECOGNIZED on positive TeacherEarning INSERT
CREATE OR REPLACE FUNCTION fn_verify_teacher_earning_recognized_ledger() RETURNS trigger AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
          FROM "teacher_ledger_entries"
         WHERE earning_id = NEW.id
           AND teacher_id = NEW.teacher_id
           AND entry_type = 'earning_recognized'::"teacher_ledger_entry_types"
    ) THEN
        RAISE EXCEPTION 'Positive TeacherEarning cannot commit without a matching EARNING_RECOGNIZED ledger entry'
            USING ERRCODE = '23514';
    END IF;

    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER trg_teacher_earnings_require_recognized_ledger
    AFTER INSERT ON "teacher_earnings"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW
    WHEN (NEW.teacher_amount > 0)
    EXECUTE FUNCTION fn_verify_teacher_earning_recognized_ledger();

-- 3. Harden TeacherEarning insert trigger to also verify policy & activation effective windows cover recognized_at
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

    SELECT id, version, teacher_rate_bps, platform_rate_bps, holding_period_days, effective_from, effective_until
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

    IF NOT (
        v_policy.effective_from <= NEW.recognized_at
        AND (v_policy.effective_until IS NULL OR NEW.recognized_at < v_policy.effective_until)
    ) THEN
        RAISE EXCEPTION 'TeacherEarning.recognized_at falls outside referenced CommissionPolicy effective interval'
            USING ERRCODE = '23514';
    END IF;

    IF NOT EXISTS (
        SELECT 1
          FROM "commission_activation_windows" w
         WHERE w.enabled = TRUE
           AND w.effective_from <= NEW.recognized_at
           AND (w.effective_until IS NULL OR NEW.recognized_at < w.effective_until)
    ) THEN
        RAISE EXCEPTION 'TeacherEarning.recognized_at requires an enabled CommissionActivationWindow'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
