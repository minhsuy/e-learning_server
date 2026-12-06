# STEP 09.0 — Proposed Database Architecture & Schema Design
*(Refined in STEP 09.0.1 — 2026-11-20)*

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Status:** **PROPOSED DESIGN ONLY — `prisma/schema.prisma` NOT MODIFIED**

---

## 1. Final Proposed Entity Set (3 Core Tables + 1 Minimal Activation Audit Table)

1. **`CommissionPolicy` (`commission_policies`)** — Versioned global split rate & holding-period rules (`0..30` days).
2. **`CommissionActivationWindow` (`commission_activation_windows`)** — Minimal 7-column durable activation/deactivation audit log *(explicitly justified by Findings 07, 09, 11)*: separates durable `commissionActivationAt` from policy version swaps, eliminates multi-instance `.env` drift, and provides auditable historical proof for reconciliation when the feature was enabled vs intentionally disabled.
3. **`TeacherEarning` (`teacher_earnings`)** — 1:1 immutable financial, policy, seller, and SePay settlement evidence snapshot per eligible Order (`UNIQUE(order_id)`, `UNIQUE(payment_transaction_id)`), plus bounded lifecycle state (`PENDING | AVAILABLE`).
4. **`TeacherLedgerEntry` (`teacher_ledger_entries`)** — Strictly append-only single-entry multi-bucket event ledger (**Authoritative Balance Source of Truth**), with DB-enforced ownership consistency (`FOREIGN KEY (earning_id, teacher_id)`), per-earning event uniqueness, exact event-shape `CHECK`s, and immutability triggers.

**Explicitly Deferred to STEP 10 / Future Refund Phase (NOT in STEP 09.1)**:
- `TeacherWallet` table (ledger-derived balances eliminate independent projection drift; optional future optimization only if measured benchmarks require it).
- `TeacherPayout` table & `payoutId` column (deferred to STEP 10; keeps STEP 09 schema free of unused writable payout state).
- `REVERSED` earning status & `WITHDRAWAL_*` / `PAYOUT_COMPLETED` / `EARNING_REVERSAL` / `AUTHORIZED_ADJUSTMENT` ledger enum values (deferred to STEP 10 / Future Refund additive `ALTER TYPE ... ADD VALUE` migrations so STEP 09 physically cannot emit unimplemented event types!).

---

## 2. Entity-Relationship Diagram

```mermaid
erDiagram
    User ||--o{ CommissionPolicy : "creates (Restrict)"
    User ||--o{ CommissionActivationWindow : "toggles (Restrict)"
    User ||--o{ TeacherEarning : "earns (Restrict)"
    User ||--o{ TeacherLedgerEntry : "owns ledger (Restrict)"

    Course ||--o{ TeacherEarning : "linked catalog ref (SetNull)"
    Order ||--o| TeacherEarning : "0..1 commission (Restrict)"
    PaymentTransaction ||--o| TeacherEarning : "0..1 settlement proof (Restrict)"
    CommissionPolicy ||--o{ TeacherEarning : "governs (Restrict)"
    TeacherEarning ||--o{ TeacherLedgerEntry : "emits 0..2 events via (id, teacherId) FK (Restrict)"

    CommissionActivationWindow {
        uuid id PK
        boolean enabled
        timestamp effectiveFrom
        timestamp effectiveUntil
        uuid changedById FK
        text reason
        timestamp createdAt
    }

    CommissionPolicy {
        uuid id PK
        int version UK
        varchar name
        int teacherRateBps
        int platformRateBps
        int holdingPeriodDays
        enum status
        timestamp effectiveFrom
        timestamp effectiveUntil
        text notes
        uuid createdById FK
        timestamp createdAt
    }

    TeacherEarning {
        uuid id PK
        uuid orderId UK_FK
        uuid paymentTransactionId UK_FK
        uuid teacherId FK
        uuid courseId FK
        uuid originalCourseId
        varchar courseTitleSnapshot
        uuid commissionPolicyId FK
        int commissionPolicyVersion
        int holdingPeriodDaysSnapshot
        enum completionSource
        enum paymentMethodSnapshot
        varchar currency
        decimal grossAmount
        decimal discountAmount
        decimal commissionBase
        int teacherRateBps
        int platformRateBps
        decimal teacherAmount
        decimal platformAmount
        enum status
        timestamp recognizedAt
        timestamp availableAt
        timestamp releasedAt
        timestamp createdAt
        timestamp updatedAt
    }

    TeacherLedgerEntry {
        uuid id PK
        uuid teacherId FK
        uuid earningId FK
        enum entryType
        varchar currency
        decimal pendingDelta
        decimal availableDelta
        decimal reservedDelta
        decimal paidOutDelta
        varchar idempotencyKey UK
        text reason
        uuid createdById FK
        timestamp createdAt
    }
```

---

## 3. Final Proposed Prisma Schema Snippets (Markdown Only — STEP 09.1)

```prisma
// ==========================================
// PROPOSED COMMISSION & EARNINGS ENUMS (STEP 09.1 — STRICT MVP SCOPE)
// ==========================================

enum ECommissionPolicyStatus {
  ACTIVE     @map("active")
  SUPERSEDED @map("superseded")

  @@map("commission_policy_statuses")
}

enum ECommissionCompletionSource {
  SEPAY_WEBHOOK @map("sepay_webhook")

  @@map("commission_completion_sources")
}

enum ETeacherEarningStatus {
  PENDING   @map("pending")
  AVAILABLE @map("available")

  @@map("teacher_earning_statuses")
}

enum ETeacherLedgerEntryType {
  EARNING_RECOGNIZED @map("earning_recognized")
  EARNING_RELEASED   @map("earning_released")

  @@map("teacher_ledger_entry_types")
}

// ==========================================
// PROPOSED MODELS (STEP 09.1)
// ==========================================

model CommissionActivationWindow {
  id             String    @id @default(uuid()) @db.Uuid
  enabled        Boolean
  effectiveFrom  DateTime  @map("effective_from")
  effectiveUntil DateTime? @map("effective_until")
  changedById    String    @map("changed_by_id") @db.Uuid
  reason         String    @db.Text
  createdAt      DateTime  @default(now()) @map("created_at")

  changedBy User @relation("CommissionActivationChangedBy", fields: [changedById], references: [id], onDelete: Restrict)

  @@index([effectiveFrom, effectiveUntil])
  @@map("commission_activation_windows")
}

model CommissionPolicy {
  id                String                  @id @default(uuid()) @db.Uuid
  version           Int                     @unique
  name              String                  @db.VarChar(120)
  teacherRateBps    Int                     @map("teacher_rate_bps")
  platformRateBps   Int                     @map("platform_rate_bps")
  holdingPeriodDays Int                     @default(7) @map("holding_period_days")
  status            ECommissionPolicyStatus @default(ACTIVE)
  effectiveFrom     DateTime                @map("effective_from")
  effectiveUntil    DateTime?               @map("effective_until")
  notes             String?                 @db.Text
  createdById       String                  @map("created_by_id") @db.Uuid
  createdAt         DateTime                @default(now()) @map("created_at")

  createdBy User             @relation("CommissionPolicyCreatedBy", fields: [createdById], references: [id], onDelete: Restrict)
  earnings  TeacherEarning[]

  @@index([status, effectiveFrom])
  @@map("commission_policies")
}

model TeacherEarning {
  id                        String                      @id @default(uuid()) @db.Uuid
  orderId                   String                      @unique @map("order_id") @db.Uuid
  paymentTransactionId      String                      @unique @map("payment_transaction_id") @db.Uuid
  teacherId                 String                      @map("teacher_id") @db.Uuid
  courseId                  String?                     @map("course_id") @db.Uuid
  originalCourseId          String                      @map("original_course_id") @db.Uuid
  courseTitleSnapshot       String                      @map("course_title_snapshot") @db.VarChar(255)
  commissionPolicyId        String                      @map("commission_policy_id") @db.Uuid
  commissionPolicyVersion   Int                         @map("commission_policy_version")
  holdingPeriodDaysSnapshot Int                         @map("holding_period_days_snapshot")
  completionSource          ECommissionCompletionSource @map("completion_source")
  paymentMethodSnapshot     EPaymentMethod              @map("payment_method_snapshot")
  currency                  String                      @default("VND") @db.VarChar(10)

  // Immutable whole-integer VND monetary snapshot
  grossAmount               Decimal                     @map("gross_amount") @db.Decimal(12, 2)
  discountAmount            Decimal                     @map("discount_amount") @db.Decimal(12, 2)
  commissionBase            Decimal                     @map("commission_base") @db.Decimal(12, 2)
  teacherRateBps            Int                         @map("teacher_rate_bps")
  platformRateBps           Int                         @map("platform_rate_bps")
  teacherAmount             Decimal                     @map("teacher_amount") @db.Decimal(12, 2)
  platformAmount            Decimal                     @map("platform_amount") @db.Decimal(12, 2)

  // Bounded lifecycle fields (ONLY status pending->available and releasedAt may change)
  status                    ETeacherEarningStatus       @default(PENDING)
  recognizedAt              DateTime                    @map("recognized_at")
  availableAt               DateTime                    @map("available_at")
  releasedAt                DateTime?                   @map("released_at")
  createdAt                 DateTime                    @default(now()) @map("created_at")
  updatedAt                 DateTime                    @updatedAt @map("updated_at")

  order              Order                @relation(fields: [orderId], references: [id], onDelete: Restrict)
  paymentTransaction PaymentTransaction   @relation(fields: [paymentTransactionId], references: [id], onDelete: Restrict)
  teacher            User                 @relation("TeacherEarnings", fields: [teacherId], references: [id], onDelete: Restrict)
  course             Course?              @relation(fields: [courseId], references: [id], onDelete: SetNull)
  commissionPolicy   CommissionPolicy     @relation(fields: [commissionPolicyId], references: [id], onDelete: Restrict)
  ledgerEntries      TeacherLedgerEntry[]

  @@unique([id, teacherId]) // Required target for composite ownership FK from TeacherLedgerEntry
  @@index([teacherId, status, recognizedAt])
  @@index([status, availableAt, id])
  @@index([courseId])
  @@index([commissionPolicyId])
  @@index([recognizedAt])
  @@map("teacher_earnings")
}

model TeacherLedgerEntry {
  id             String                  @id @default(uuid()) @db.Uuid
  teacherId      String                  @map("teacher_id") @db.Uuid
  earningId      String                  @map("earning_id") @db.Uuid
  entryType      ETeacherLedgerEntryType @map("entry_type")
  currency       String                  @default("VND") @db.VarChar(10)

  // Signed bucket deltas (append-only; reservedDelta & paidOutDelta constrained to 0 in STEP 09)
  pendingDelta   Decimal                 @default(0) @map("pending_delta") @db.Decimal(12, 2)
  availableDelta Decimal                 @default(0) @map("available_delta") @db.Decimal(12, 2)
  reservedDelta  Decimal                 @default(0) @map("reserved_delta") @db.Decimal(12, 2)
  paidOutDelta   Decimal                 @default(0) @map("paid_out_delta") @db.Decimal(12, 2)

  idempotencyKey String                  @unique @map("idempotency_key") @db.VarChar(160)
  reason         String?                 @db.Text
  createdById    String?                 @map("created_by_id") @db.Uuid
  createdAt      DateTime                @default(now()) @map("created_at")

  teacher   User           @relation("TeacherLedgerOwner", fields: [teacherId], references: [id], onDelete: Restrict)
  earning   TeacherEarning @relation(fields: [earningId, teacherId], references: [id, teacherId], onDelete: Restrict)
  createdBy User?          @relation("TeacherLedgerCreatedBy", fields: [createdById], references: [id], onDelete: Restrict)

  @@index([teacherId, createdAt, id])
  @@index([earningId])
  @@index([entryType, createdAt])
  @@map("teacher_ledger_entries")
}
```

### Required Prisma Relation Backfields on Existing Models (Prisma Metadata Only — Zero Physical Column Changes)
Adding these Prisma relation fields alters **Prisma client metadata only** (adds zero physical columns to `users`, `courses`, `orders`, or `payment_transactions`), though the new child FKs add PostgreSQL `ON DELETE RESTRICT` / `SET NULL` referential checks on parent deletions:
- `model User`: `createdCommissionPolicies CommissionPolicy[] @relation("CommissionPolicyCreatedBy")`, `commissionActivationChanges CommissionActivationWindow[] @relation("CommissionActivationChangedBy")`, `teacherEarnings TeacherEarning[] @relation("TeacherEarnings")`, `teacherLedgerEntries TeacherLedgerEntry[] @relation("TeacherLedgerOwner")`, `createdTeacherLedgerEntries TeacherLedgerEntry[] @relation("TeacherLedgerCreatedBy")`
- `model Course`: `teacherEarnings TeacherEarning[]`
- `model Order`: `teacherEarning TeacherEarning?`
- `model PaymentTransaction`: `teacherEarning TeacherEarning?`

---

## 4. Exact PostgreSQL Constraints, Unique Indexes & Immutability Triggers (STEP 09.1 Raw SQL)

```sql
-- =====================================================================
-- 1. PARTIAL UNIQUE INDEXES (LOWERCASE MAPPED POSTGRESQL ENUM LABELS!)
-- =====================================================================
-- At most ONE active global CommissionPolicy
CREATE UNIQUE INDEX uq_commission_policies_single_active
  ON commission_policies (status)
  WHERE status = 'active'::commission_policy_statuses;

-- At most ONE currently open activation window (effective_until IS NULL)
CREATE UNIQUE INDEX uq_commission_activation_single_current
  ON commission_activation_windows ((effective_until IS NULL))
  WHERE effective_until IS NULL;

-- Physically prevent a second EARNING_RECOGNIZED or EARNING_RELEASED row for the same earning
-- even if a caller passes a different idempotency_key!
CREATE UNIQUE INDEX uq_teacher_ledger_earning_event
  ON teacher_ledger_entries (earning_id, entry_type)
  WHERE entry_type IN ('earning_recognized'::teacher_ledger_entry_types, 'earning_released'::teacher_ledger_entry_types);

-- =====================================================================
-- 2. CHECK CONSTRAINTS (EXACT FINANCIAL FORMULAS & LIFECYCLE INVARIANTS)
-- =====================================================================
ALTER TABLE commission_activation_windows
  ADD CONSTRAINT chk_commission_activation_window_order
    CHECK (effective_until IS NULL OR effective_until > effective_from);

ALTER TABLE commission_policies
  ADD CONSTRAINT chk_commission_policy_version_pos
    CHECK (version >= 1),
  ADD CONSTRAINT chk_commission_policy_bps_sum
    CHECK (teacher_rate_bps >= 0 AND platform_rate_bps >= 0 AND teacher_rate_bps + platform_rate_bps = 10000),
  ADD CONSTRAINT chk_commission_policy_holding_days
    CHECK (holding_period_days >= 0 AND holding_period_days <= 30),
  ADD CONSTRAINT chk_commission_policy_effective_window
    CHECK (
      (status = 'active'::commission_policy_statuses AND effective_until IS NULL)
      OR (status = 'superseded'::commission_policy_statuses AND effective_until IS NOT NULL AND effective_until >= effective_from)
    );

ALTER TABLE teacher_earnings
  ADD CONSTRAINT chk_teacher_earning_currency_vnd
    CHECK (currency = 'VND'),
  ADD CONSTRAINT chk_teacher_earning_payment_method_sepay
    CHECK (payment_method_snapshot = 'sepay_bank_transfer'::payment_methods),
  ADD CONSTRAINT chk_teacher_earning_holding_days
    CHECK (holding_period_days_snapshot >= 0 AND holding_period_days_snapshot <= 30),
  ADD CONSTRAINT chk_teacher_earning_bps_sum
    CHECK (teacher_rate_bps >= 0 AND platform_rate_bps >= 0 AND teacher_rate_bps + platform_rate_bps = 10000),
  ADD CONSTRAINT chk_teacher_earning_gross_discount_base
    CHECK (
      gross_amount >= 0
      AND discount_amount >= 0
      AND discount_amount <= gross_amount
      AND commission_base > 0
      AND commission_base <= 9999999999
      AND gross_amount - discount_amount = commission_base
    ),
  ADD CONSTRAINT chk_teacher_earning_exact_formula
    CHECK (
      teacher_amount >= 0
      AND platform_amount >= 0
      AND teacher_amount = FLOOR((commission_base * teacher_rate_bps) / 10000::numeric)
      AND platform_amount = commission_base - teacher_amount
    ),
  ADD CONSTRAINT chk_teacher_earning_whole_vnd
    CHECK (
      gross_amount = TRUNC(gross_amount)
      AND discount_amount = TRUNC(discount_amount)
      AND commission_base = TRUNC(commission_base)
      AND teacher_amount = TRUNC(teacher_amount)
      AND platform_amount = TRUNC(platform_amount)
    ),
  ADD CONSTRAINT chk_teacher_earning_lifecycle_consistency
    CHECK (
      -- Case 1: Zero teacher share -> immediately finalized AVAILABLE, no release queue
      (teacher_amount = 0 AND status = 'available'::teacher_earning_statuses AND available_at = recognized_at AND released_at = recognized_at)
      -- Case 2: Positive share in holding period -> PENDING, availableAt > recognizedAt, releasedAt NULL
      OR (teacher_amount > 0 AND status = 'pending'::teacher_earning_statuses AND available_at > recognized_at AND released_at IS NULL)
      -- Case 3: Positive share released or immediate (holding=0) -> AVAILABLE, releasedAt >= availableAt >= recognizedAt
      OR (teacher_amount > 0 AND status = 'available'::teacher_earning_statuses AND available_at >= recognized_at AND released_at IS NOT NULL AND released_at >= available_at)
    );

ALTER TABLE teacher_ledger_entries
  ADD CONSTRAINT chk_teacher_ledger_currency_vnd
    CHECK (currency = 'VND'),
  ADD CONSTRAINT chk_teacher_ledger_whole_vnd
    CHECK (
      pending_delta = TRUNC(pending_delta)
      AND available_delta = TRUNC(available_delta)
      AND reserved_delta = TRUNC(reserved_delta)
      AND paid_out_delta = TRUNC(paid_out_delta)
    ),
  ADD CONSTRAINT chk_teacher_ledger_step09_event_shapes
    CHECK (
      reserved_delta = 0
      AND paid_out_delta = 0
      AND (
        -- EARNING_RECOGNIZED: strictly positive credit into pending OR available (never both, never zero)
        (entry_type = 'earning_recognized'::teacher_ledger_entry_types
          AND ((pending_delta > 0 AND available_delta = 0) OR (pending_delta = 0 AND available_delta > 0)))
        -- EARNING_RELEASED: strictly exact transfer pending -> available (zero net sum)
        OR (entry_type = 'earning_released'::teacher_ledger_entry_types
          AND pending_delta < 0 AND available_delta > 0 AND pending_delta + available_delta = 0)
      )
    );

-- =====================================================================
-- 3. DATABASE-ENFORCED IMMUTABILITY & CROSS-TABLE INTEGRITY TRIGGERS
-- =====================================================================

-- A. Append-only protection on teacher_ledger_entries (UPDATE / DELETE / TRUNCATE blocked)
CREATE OR REPLACE FUNCTION fn_forbid_teacher_ledger_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'teacher_ledger_entries is append-only; % is prohibited', TG_OP USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_teacher_ledger_entries_no_update_delete
  BEFORE UPDATE OR DELETE ON teacher_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION fn_forbid_teacher_ledger_mutation();

CREATE TRIGGER trg_teacher_ledger_entries_no_truncate
  BEFORE TRUNCATE ON teacher_ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION fn_forbid_teacher_ledger_mutation();

-- B. Cross-table ledger amount & recognition-before-release validation
CREATE OR REPLACE FUNCTION fn_validate_teacher_ledger_against_earning() RETURNS trigger AS $$
DECLARE
  v_earning RECORD;
  v_recognized_pending NUMERIC(12, 2);
BEGIN
  SELECT teacher_amount, status, holding_period_days_snapshot
    INTO v_earning
    FROM teacher_earnings
   WHERE id = NEW.earning_id AND teacher_id = NEW.teacher_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ledger entry references missing or mismatched TeacherEarning' USING ERRCODE = '23503';
  END IF;

  IF v_earning.teacher_amount <= 0 THEN
    RAISE EXCEPTION 'Zero-share TeacherEarning must not generate ledger entries' USING ERRCODE = '23514';
  END IF;

  IF NEW.entry_type = 'earning_recognized'::teacher_ledger_entry_types THEN
    IF (NEW.pending_delta + NEW.available_delta) <> v_earning.teacher_amount THEN
      RAISE EXCEPTION 'EARNING_RECOGNIZED delta must equal TeacherEarning.teacher_amount' USING ERRCODE = '23514';
    END IF;
    IF v_earning.holding_period_days_snapshot > 0 AND NEW.pending_delta <> v_earning.teacher_amount THEN
      RAISE EXCEPTION 'Holding-period earning must credit pending_delta' USING ERRCODE = '23514';
    END IF;
    IF v_earning.holding_period_days_snapshot = 0 AND NEW.available_delta <> v_earning.teacher_amount THEN
      RAISE EXCEPTION 'Immediate earning must credit available_delta' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.entry_type = 'earning_released'::teacher_ledger_entry_types THEN
    IF NEW.available_delta <> v_earning.teacher_amount OR NEW.pending_delta <> -v_earning.teacher_amount THEN
      RAISE EXCEPTION 'EARNING_RELEASED delta must match TeacherEarning.teacher_amount' USING ERRCODE = '23514';
    END IF;
    SELECT pending_delta INTO v_recognized_pending
      FROM teacher_ledger_entries
     WHERE earning_id = NEW.earning_id
       AND entry_type = 'earning_recognized'::teacher_ledger_entry_types;
    IF NOT FOUND OR v_recognized_pending <> v_earning.teacher_amount THEN
      RAISE EXCEPTION 'EARNING_RELEASED requires prior pending EARNING_RECOGNIZED entry' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_teacher_ledger_validate_insert
  BEFORE INSERT ON teacher_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION fn_validate_teacher_ledger_against_earning();

-- C. Immutable snapshot protection on teacher_earnings (permits ONLY pending->available + FK course_id->NULL)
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
    IF NOT (OLD.status = 'pending'::teacher_earning_statuses AND NEW.status = 'available'::teacher_earning_statuses) THEN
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
  BEFORE UPDATE OR DELETE ON teacher_earnings
  FOR EACH ROW EXECUTE FUNCTION fn_protect_teacher_earning_snapshot();

-- D. Lifecycle-bounded protection on commission_policies (immutable rates; permits ONLY active->superseded + effective_until)
CREATE OR REPLACE FUNCTION fn_protect_commission_policy() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'commission_policies records cannot be deleted' USING ERRCODE = '42501';
  END IF;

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

  IF NOT (OLD.status = 'active'::commission_policy_statuses AND NEW.status = 'superseded'::commission_policy_statuses
          AND OLD.effective_until IS NULL AND NEW.effective_until IS NOT NULL) THEN
    RAISE EXCEPTION 'CommissionPolicy only allows active -> superseded transition setting effective_until once' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_commission_policies_protect
  BEFORE UPDATE OR DELETE ON commission_policies
  FOR EACH ROW EXECUTE FUNCTION fn_protect_commission_policy();
```

---

## 5. Field-Level Mutation Matrix (Finding 03)

| Table | Immutable After Creation | Mutably Bounded Fields | Deletion Policy |
|---|---|---|---|
| `commission_policies` | `id`, `version`, `name`, `teacher_rate_bps`, `platform_rate_bps`, `holding_period_days`, `effective_from`, `created_by_id`, `created_at` | `status` (`active -> superseded` once), `effective_until` (`NULL -> timestamp` once), `notes` (optional) | **Prohibited** (trigger + `onDelete: Restrict`) |
| `commission_activation_windows` | `id`, `enabled`, `effective_from`, `changed_by_id`, `reason`, `created_at` | `effective_until` (`NULL -> timestamp` once when closing current window) | **Prohibited** |
| `teacher_earnings` | `id`, `order_id`, `payment_transaction_id`, `teacher_id`, `original_course_id`, `course_title_snapshot`, `commission_policy_id`, `commission_policy_version`, `holding_period_days_snapshot`, `completion_source`, `payment_method_snapshot`, `currency`, `gross_amount`, `discount_amount`, `commission_base`, `teacher_rate_bps`, `platform_rate_bps`, `teacher_amount`, `platform_amount`, `recognized_at`, `available_at`, `created_at` | `status` (`pending -> available` once), `released_at` (`NULL -> timestamp` once), `updated_at`, `course_id` (`-> NULL` only via FK `SetNull`) | **Prohibited** (trigger + `onDelete: Restrict`) |
| `teacher_ledger_entries` | **ALL columns (100% append-only)** | **NONE** | **Prohibited** (`UPDATE`, `DELETE`, `TRUNCATE` blocked by triggers) |

### Honest Immutability Limitation
PostgreSQL triggers and least-privilege runtime database roles protect against application bugs, SQL misuse, and non-privileged runtime connections. However, a PostgreSQL **superuser** or table owner can disable triggers (`ALTER TABLE ... DISABLE TRIGGER`) or alter roles. Production deployment should therefore run the Node.js application under a **non-superuser runtime role** (`SELECT, INSERT` on `teacher_ledger_entries`; no `UPDATE/DELETE/TRUNCATE`) separate from the migration owner role.

---

## 6. Impact on Existing Tables & Safe Migration Ordering

- **Physical Existing Table Impact**: Zero columns added or modified on `orders`, `courses`, `users`, or `payment_transactions`. However, new `ON DELETE RESTRICT` foreign keys on `teacher_earnings` and `teacher_ledger_entries` mean existing `Order`, `PaymentTransaction`, and `User` rows that have commission records **cannot be hard-deleted** (consistent with existing `payment_transactions.order_id` `RESTRICT` and `orders.user_id` `RESTRICT`).
- **Additive Migration Order (STEP 09.1)**:
  1. Create enums (`commission_policy_statuses`, `commission_completion_sources`, `teacher_earning_statuses`, `teacher_ledger_entry_types`).
  2. Create tables (`commission_activation_windows`, `commission_policies`, `teacher_earnings`, `teacher_ledger_entries`) with FKs and indexes.
  3. Add partial unique indexes, `CHECK` constraints, and immutability/validation triggers.
  4. Zero historical backfill.
- **Rollback & Recovery**: To pause commission recognition safely without dropping financial data, insert a `commission_activation_windows` row (`enabled = false`, `reason = '...'`). Never `DROP TABLE` or `TRUNCATE` once production commission rows exist.
