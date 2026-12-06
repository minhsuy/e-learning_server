# STEP 09.1 — Database Implementation Specification

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Schema File:** `prisma/schema.prisma`  
**Additive Migration:** `prisma/migrations/20261120194500_add_commission_foundation/migration.sql`  
**Status:** Implemented and verified on isolated local PostgreSQL databases; NOT applied to shared development database `tmdemy`.

---

## 1. Implemented Prisma Enums (Strict STEP 09 Scope)

| Prisma Enum | PostgreSQL Type (`@@map`) | Mapped Values (`@map`) | Deferred Future Values (Excluded) |
|---|---|---|---|
| `ECommissionPolicyStatus` | `commission_policy_statuses` | `active`, `superseded` | `draft` (not needed; create-and-activate-only) |
| `ECommissionCompletionSource` | `commission_completion_sources` | `sepay_webhook` | None |
| `ETeacherEarningStatus` | `teacher_earning_statuses` | `pending`, `available` | `reversed` (future refund phase) |
| `ETeacherLedgerEntryType` | `teacher_ledger_entry_types` | `earning_recognized`, `earning_released` | `withdrawal_reserved`, `withdrawal_released`, `payout_completed`, `earning_reversal`, `authorized_adjustment` (STEP 10 / Refund) |

---

## 2. Implemented Models & Entity-Relationship Diagram

```mermaid
erDiagram
    User ||--o{ CommissionActivationWindow : "changedBy (Restrict)"
    User ||--o{ CommissionPolicy : "createdBy (Restrict)"
    User ||--o{ TeacherEarning : "teacher (Restrict)"
    User ||--o{ TeacherLedgerEntry : "teacher (Restrict)"
    User ||--o{ TeacherLedgerEntry : "createdBy (Restrict)"

    Course ||--o{ TeacherEarning : "course (SetNull)"
    Order ||--o| TeacherEarning : "order (Restrict, UNIQUE)"
    PaymentTransaction ||--o| TeacherEarning : "paymentTransaction (Restrict, UNIQUE)"
    CommissionPolicy ||--o{ TeacherEarning : "commissionPolicy (Restrict)"
    TeacherEarning ||--o{ TeacherLedgerEntry : "composite FK (id, teacher_id) (Restrict)"
```

### 2.1 `CommissionActivationWindow` (`commission_activation_windows`)
- Durable multi-instance feature activation audit log using half-open intervals `[effective_from, effective_until)`.
- Columns: `id` (`UUID PK`), `enabled` (`Boolean`), `effective_from` (`TIMESTAMP(3)`), `effective_until` (`TIMESTAMP(3)?`), `changed_by_id` (`UUID FK -> users.id RESTRICT`), `reason` (`TEXT`), `created_at` (`TIMESTAMP(3) DEFAULT now()`).

### 2.2 `CommissionPolicy` (`commission_policies`)
- Versioned global split & holding-period rules.
- Columns: `id` (`UUID PK`), `version` (`INTEGER UNIQUE`), `name` (`VARCHAR(120)`), `teacher_rate_bps` (`INTEGER`), `platform_rate_bps` (`INTEGER`), `holding_period_days` (`INTEGER DEFAULT 7`), `status` (`commission_policy_statuses DEFAULT 'active'`), `effective_from` (`TIMESTAMP(3)`), `effective_until` (`TIMESTAMP(3)?`), `notes` (`TEXT?`), `created_by_id` (`UUID FK -> users.id RESTRICT`), `created_at` (`TIMESTAMP(3) DEFAULT now()`).

### 2.3 `TeacherEarning` (`teacher_earnings`)
- 1:1 immutable financial, policy, seller, and SePay settlement evidence snapshot per eligible order (`UNIQUE(order_id)`, `UNIQUE(payment_transaction_id)`), plus composite unique target `UNIQUE(id, teacher_id)`.
- Monetary columns (`DECIMAL(12,2)` with whole-VND `CHECK`s): `gross_amount`, `discount_amount`, `commission_base`, `teacher_amount`, `platform_amount`.
- Snapshot columns: `teacher_id`, `course_id` (nullable `ON DELETE SET NULL`), `original_course_id` (immutable `NOT NULL`), `course_title_snapshot`, `commission_policy_id`, `commission_policy_version`, `holding_period_days_snapshot`, `completion_source`, `payment_method_snapshot`, `currency` (`'VND'`), `teacher_rate_bps`, `platform_rate_bps`.
- Bounded lifecycle columns: `status` (`pending | available`), `recognized_at`, `available_at`, `released_at`, `created_at`, `updated_at`.

### 2.4 `TeacherLedgerEntry` (`teacher_ledger_entries`)
- Append-only multi-bucket event ledger (authoritative balance source of truth).
- Columns: `id` (`UUID PK`), `teacher_id` (`UUID FK -> users.id RESTRICT`), `earning_id` (`UUID`), `entry_type` (`teacher_ledger_entry_types`), `currency` (`VARCHAR(10) DEFAULT 'VND'`), `pending_delta` (`DECIMAL(12,2)`), `available_delta` (`DECIMAL(12,2)`), `reserved_delta` (`DECIMAL(12,2) DEFAULT 0`), `paid_out_delta` (`DECIMAL(12,2) DEFAULT 0`), `idempotency_key` (`VARCHAR(160) UNIQUE`), `reason` (`TEXT?`), `created_by_id` (`UUID? FK -> users.id RESTRICT`), `created_at` (`TIMESTAMP(3) DEFAULT now()`).
- Composite Ownership Foreign Key: `FOREIGN KEY ("earning_id", "teacher_id") REFERENCES "teacher_earnings"("id", "teacher_id") ON DELETE RESTRICT ON UPDATE CASCADE`.

---

## 3. Existing Model Relation Backfields & Behavioral Impact

| Existing Model | Added Prisma Relation Fields | Physical Columns Added to Existing Table | Behavioral Deletion Impact Once Commission Rows Exist |
|---|---|---:|---|
| `User` | `createdCommissionPolicies`, `commissionActivationChanges`, `teacherEarnings`, `teacherLedgerEntries`, `createdTeacherLedgerEntries` | **0** | Hard-deleting a `User` referenced by any commission policy, activation window, earning, or ledger entry is blocked (`ON DELETE RESTRICT`). |
| `Course` | `teacherEarnings` | **0** | Hard-deleting a `Course` succeeds and sets `teacher_earnings.course_id = NULL` (`ON DELETE SET NULL`), preserving `original_course_id` and `course_title_snapshot`. |
| `Order` | `teacherEarning` | **0** | Hard-deleting an `Order` with an associated `TeacherEarning` is blocked (`ON DELETE RESTRICT`). |
| `PaymentTransaction` | `teacherEarning` | **0** | Hard-deleting a `PaymentTransaction` with an associated `TeacherEarning` is blocked (`ON DELETE RESTRICT`). |

---

## 4. Constraints, Partial Unique Indexes & Query Indexes

### 4.1 Partial Unique Indexes
1. `uq_commission_policies_single_active`: `ON commission_policies (status) WHERE status = 'active'::commission_policy_statuses`
2. `uq_commission_activation_single_current`: `ON commission_activation_windows ((effective_until IS NULL)) WHERE effective_until IS NULL`
3. `uq_teacher_ledger_earning_event`: `ON teacher_ledger_entries (earning_id, entry_type) WHERE entry_type IN ('earning_recognized', 'earning_released')`

### 4.2 Standard Unique & Query Indexes
- `commission_activation_windows_effective_from_effective_unti_idx`
- `commission_policies_version_key` (UNIQUE), `commission_policies_status_effective_from_idx`
- `teacher_earnings_order_id_key` (UNIQUE), `teacher_earnings_payment_transaction_id_key` (UNIQUE), `teacher_earnings_id_teacher_id_key` (UNIQUE composite FK target), `teacher_earnings_teacher_id_status_recognized_at_idx`, `teacher_earnings_status_available_at_id_idx`, `teacher_earnings_course_id_idx`, `teacher_earnings_commission_policy_id_idx`, `teacher_earnings_recognized_at_idx`
- `teacher_ledger_entries_idempotency_key_key` (UNIQUE), `teacher_ledger_entries_teacher_id_created_at_id_idx`, `teacher_ledger_entries_earning_id_idx`, `teacher_ledger_entries_entry_type_created_at_idx`

### 4.3 CHECK Constraints (20 Total)
- **`commission_activation_windows` (2)**: `chk_commission_activation_window_order`, `chk_commission_activation_reason_nonempty`.
- **`commission_policies` (5)**: `chk_commission_policy_version_pos`, `chk_commission_policy_name_nonempty`, `chk_commission_policy_bps_sum`, `chk_commission_policy_holding_days`, `chk_commission_policy_effective_window`.
- **`teacher_earnings` (9)**: `chk_teacher_earning_currency_vnd`, `chk_teacher_earning_payment_method_sepay`, `chk_teacher_earning_policy_version_pos`, `chk_teacher_earning_holding_days`, `chk_teacher_earning_bps_sum`, `chk_teacher_earning_gross_discount_base`, `chk_teacher_earning_exact_formula`, `chk_teacher_earning_whole_vnd`, `chk_teacher_earning_lifecycle_consistency`.
- **`teacher_ledger_entries` (4)**: `chk_teacher_ledger_currency_vnd`, `chk_teacher_ledger_idempotency_nonempty`, `chk_teacher_ledger_whole_vnd`, `chk_teacher_ledger_step09_event_shapes`.

---

## 5. Hardening Additions Beyond Minimum STEP 09.0.1 Snippets (Justified)

All 4 Prisma models and enums match `docs/commission/STEP_09_0_DATABASE_DESIGN.md` verbatim. The following additive SQL integrity protections were strengthened in `migration.sql` to satisfy STEP 09.1 Sections 12, 13, 15, 16, and 17 without altering the Prisma schema:
1. **`trg_teacher_earnings_validate_insert`** (`BEFORE INSERT` on `teacher_earnings`): Enforces cross-table settlement evidence consistency (`PaymentTransaction.order_id = NEW.order_id`, `PaymentTransaction.status = 'success'`, `PaymentTransaction.transfer_amount = NEW.commission_base`, `Order.status = 'completed'`, `Order.payment_method = 'sepay_bank_transfer'`, exact `Order` amount/discount/total match, exact `CommissionPolicy` snapshot match, and `course_id = original_course_id`).
2. **`trg_commission_activation_windows_protect` & `trg_commission_policies_protect`**: Added half-open interval overlap detection (`23P01`) in pure PL/pgSQL (zero extra Postgres extensions) plus closed-window rewrite protection.
3. **`BEFORE TRUNCATE` triggers** (`fn_forbid_commission_truncate`): Extended from `teacher_ledger_entries` to also cover `teacher_earnings`, `commission_policies`, and `commission_activation_windows` (blocks even `TRUNCATE ... CASCADE`).
4. **Premature release & holding-period guards**: Added `holding_period_days_snapshot > 0` check in `chk_teacher_earning_lifecycle_consistency` Case 2 and `status = 'available' AND released_at >= available_at` check in `fn_validate_teacher_ledger_against_earning` for `earning_released`.
