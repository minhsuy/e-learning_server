# STEP 09.1 — Financial Integrity & Concurrency Foundation Report

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Scope:** Exact monetary formulas, pure commission calculator, whole-VND serialization, zero-share lifecycle, database-enforced ownership & immutability, enforcement boundary matrix, DBA privilege limitations, and concurrency/advisory-lock foundation.

---

## 1. Exact Monetary Formulas & Commission Calculator (`src/utils/commissionCalculator.ts`)

### 1.1 Approved Formula (Whole-Integer VND, Basis Points)
$$\text{teacherAmount} = \left\lfloor \frac{\text{commissionBase} \times \text{teacherRateBps}}{10000} \right\rfloor$$
$$\text{platformAmount} = \text{commissionBase} - \text{teacherAmount}$$
$$\text{teacherAmount} + \text{platformAmount} = \text{commissionBase}, \quad \text{teacherRateBps} + \text{platformRateBps} = 10000$$

### 1.2 Pure Implementation Guarantees
- **Exact Arithmetic**: Uses `BigInt` integer floor division `(baseBigInt * BigInt(teacherRateBps)) / 10000n` (exact mathematical floor for non-negative integers) and converts to `Prisma.Decimal` / canonical decimal strings. Zero IEEE-754 floating-point math.
- **Strict Input Validation (`CommissionValidationError`)**:
  - `commissionBase`: strictly positive whole-integer VND (`1 <= commissionBase <= 9999999999`).
  - `teacherRateBps`, `platformRateBps`: finite integers in `[0, 10000]` summing to exactly `10000`.
  - Rejects `NaN`, `Infinity`, `-Infinity`, fractional VND, negative values, unsafe JS numbers (`> Number.MAX_SAFE_INTEGER`), scientific notation (`"1e5"`), separators (`"100,000"`), and malformed strings.
- **Defensive Conservation Assertions (`CommissionIntegrityError`)**: Asserts `teacherAmount >= 0`, `platformAmount >= 0`, `teacherAmount + platformAmount === commissionBase`, and `teacherAmount * 10000 <= commissionBase * teacherRateBps`.
- **Zero Side Effects**: No database, Prisma runtime client, HTTP, or SePay imports inside `commissionCalculator.ts` or `commissionMoney.ts`.
- **Order Monetary Snapshot Validator (`validateOrderMonetaryInvariants`)**: Verifies whole-VND `grossAmount >= 0`, `discountAmount >= 0`, `discountAmount <= grossAmount`, `commissionBase > 0`, and `grossAmount - discountAmount === commissionBase` without silently rounding or coercing fractional commerce values.

---

## 2. Whole-VND Financial Serialization (`src/utils/commissionMoney.ts`)

- Produces canonical integer decimal strings (`"0"`, `"400000"`, `"-280000"`, `"90071992547409930000"`).
- Normalizes `-0` / `"-0"` / `"0.00"` consistently to `"0"`.
- Never emits scientific notation (`1e+21`) and never serializes raw `BigInt` into JSON.
- Supports arbitrary-precision aggregate totals beyond `Number.MAX_SAFE_INTEGER` (`2^53 - 1 = 9,007,199,254,740,991`).
- Keeps existing commerce API serialization untouched (no existing endpoints modified).

---

## 3. Zero Teacher Share Lifecycle Semantics

- Example: `commissionBase = 1 VND`, `teacherRateBps = 7000`, `platformRateBps = 3000` -> `teacherAmount = 0 VND`, `platformAmount = 1 VND`.
- Distinct from a `FREE` order (`Order.total = 0`), which is never commission-eligible (`commission_base > 0` enforced by `chk_teacher_earning_gross_discount_base`).
- **Database Enforcement**:
  - `chk_teacher_earning_lifecycle_consistency` Case 1 requires `teacher_amount = 0` earnings to be immediately finalized: `status = 'available'`, `available_at = recognized_at`, `released_at = recognized_at` (never enters `PENDING` release queue).
  - `fn_validate_teacher_ledger_against_earning` rejects ANY `teacher_ledger_entries` row referencing a `teacher_earnings` row with `teacher_amount <= 0` (`ERRCODE = '23514'`).

---

## 4. Database-Enforced Ownership, Ledger & Snapshot Protections

### 4.1 Ownership Consistency
- `teacher_earnings` declares `UNIQUE (id, teacher_id)` (`teacher_earnings_id_teacher_id_key`).
- `teacher_ledger_entries` declares composite FK `FOREIGN KEY (earning_id, teacher_id) REFERENCES teacher_earnings (id, teacher_id) ON DELETE RESTRICT`.
- Additionally verified inside `fn_validate_teacher_ledger_against_earning`. Even raw SQL bypassing the application repository cannot credit Teacher B for Teacher A's earning.

### 4.2 Ledger Event Integrity & Append-Only Enforcement
- **Partial Unique Index `uq_teacher_ledger_earning_event`**: Physically guarantees at most ONE `earning_recognized` and at most ONE `earning_released` row per `earning_id` even if a caller supplies a distinct `idempotency_key`.
- **Event Shape CHECK (`chk_teacher_ledger_step09_event_shapes`)**:
  - Forces `reserved_delta = 0 AND paid_out_delta = 0` throughout STEP 09.
  - `earning_recognized`: strictly positive credit into `pending_delta` OR `available_delta` (never both, never zero).
  - `earning_released`: strictly `pending_delta < 0 AND available_delta > 0 AND pending_delta + available_delta = 0`.
- **Cross-Table Insert Trigger (`trg_teacher_ledger_validate_insert`)**:
  - Verifies exact delta equality against `teacher_earnings.teacher_amount` and currency match.
  - Holding-period (`holding_period_days_snapshot > 0`) recognition MUST credit `pending_delta` on a `PENDING` earning; immediate (`holding = 0`) recognition MUST credit `available_delta` on an `AVAILABLE` earning.
  - `earning_released` requires a matured `AVAILABLE` earning (`released_at IS NOT NULL AND released_at >= available_at`) AND a prior pending `earning_recognized` ledger entry (blocks premature release and blocks releasing immediate-available earnings).
- **Append-Only Triggers**: `trg_teacher_ledger_entries_no_update_delete` and `trg_teacher_ledger_entries_no_truncate` reject `UPDATE`, `DELETE`, and `TRUNCATE` with SQLSTATE `42501`.
- **Repository Surface (`src/repositories/commission.repository.ts`)**: Exposes ONLY `appendTeacherLedgerEntry` (requiring explicit parent `tx`) and read queries. Zero mutable ledger functions exist.

### 4.3 TeacherEarning Immutability & Course Deletion Compatibility
- `trg_teacher_earnings_validate_insert` (`BEFORE INSERT`): Enforces `Order.status = 'completed'`, `Order.payment_method = 'sepay_bank_transfer'`, exact `Order` amount/discount/total match, `PaymentTransaction.order_id = NEW.order_id`, `PaymentTransaction.status = 'success'`, `PaymentTransaction.transfer_amount = NEW.commission_base`, exact `CommissionPolicy` snapshot match, and `course_id = original_course_id`.
- `trg_teacher_earnings_protect_snapshot` (`BEFORE UPDATE OR DELETE`) + `trg_teacher_earnings_no_truncate`: Blocks `DELETE`, `TRUNCATE`, and mutation of all 22 immutable snapshot attributes; permits ONLY `status: pending -> available` (never `available -> pending`), setting `released_at` once, and `course_id -> NULL` (compatible with FK `ON DELETE SET NULL` when a `Course` is hard-deleted, while keeping `original_course_id` and `course_title_snapshot` intact and forbidding reassignment to another Course UUID).

### 4.4 CommissionPolicy & Activation Window Integrity
- **`commission_policies`**: `uq_commission_policies_single_active` guarantees at most one `ACTIVE` policy; `chk_commission_policy_bps_sum`, `chk_commission_policy_holding_days` (`0..30`), `chk_commission_policy_effective_window` enforce value bounds; `trg_commission_policies_protect` blocks overlapping intervals (`23P01`), blocks `DELETE`, and blocks mutating any financial attribute (permitting ONLY `active -> superseded` setting `effective_until` once); `trg_commission_policies_no_truncate` blocks `TRUNCATE`.
- **`commission_activation_windows`**: `uq_commission_activation_single_current` guarantees at most one open window (`effective_until IS NULL`); `chk_commission_activation_window_order` enforces `effective_until > effective_from`; `trg_commission_activation_windows_protect` blocks overlapping half-open intervals (`23P01`), blocks `DELETE`, and blocks rewriting closed historical windows (permitting ONLY closing the currently open window); `trg_commission_activation_windows_no_truncate` blocks `TRUNCATE`.

---

## 5. Database-vs-Application Enforcement Matrix

| Financial Invariant | Database-Enforced (STEP 09.1) | Application-Enforced (STEP 09.1 / Future STEP 09.2–09.4) |
|---|---|---|
| BPS sum = 10000, range `0..10000`, holding `0..30` | **YES** (`CHECK` on policies & earnings) | **YES** (Zod schemas + `calculateCommissionSplit`) |
| Exact `FLOOR(base * rate / 10000)` & conservation | **YES** (`chk_teacher_earning_exact_formula`) | **YES** (`calculateCommissionSplit` + defensive assertions) |
| Whole-integer VND, `currency = 'VND'` | **YES** (`CHECK` on earnings & ledger) | **YES** (`commissionMoney.ts` + `validateOrderMonetaryInvariants`) |
| Single `ACTIVE` policy & non-overlapping windows | **YES** (partial unique index + trigger `23P01`) | STEP 09.4 admin policy transition service |
| Single open activation window & non-overlapping history | **YES** (partial unique index + trigger `23P01`) | STEP 09.4 admin activation toggle service |
| 1:1 earning per `Order` and per `PaymentTransaction` | **YES** (`UNIQUE(order_id)`, `UNIQUE(payment_transaction_id)`) | STEP 09.2 settlement orchestration |
| Earning matches completed SePay `Order` & `SUCCESS` `PaymentTransaction` | **YES** (`trg_teacher_earnings_validate_insert`) | STEP 09.2 settlement eligibility gate |
| Ledger teacher matches earning teacher | **YES** (composite FK `(earning_id, teacher_id)` + trigger) | `appendTeacherLedgerEntry` caller contract |
| Max 1 recognition & 1 release per earning | **YES** (`uq_teacher_ledger_earning_event` + `idempotency_key`) | STEP 09.2 / STEP 09.3 idempotency keys |
| Append-only ledger (`UPDATE`/`DELETE`/`TRUNCATE` blocked) | **YES** (triggers `42501`) | Repository omits all update/delete methods |
| Feature activation check (`enabled` at settlement time) | Schema/storage only (`commission_activation_windows`) | **STEP 09.2** runtime settlement orchestration |
| Whole-VND checkout enforcement (`amount`, `discount`, `total`) | **NOT YET** on legacy `orders` table (blocker!) | **Pre-STEP-09.2** normalization required (see Source Audit §4) |
| Holding-period maturity sweep (`NOW() >= available_at`) | Release requires `released_at >= available_at` | **STEP 09.3** Release Worker |

---

## 6. Known DBA & Privilege Limitations

PostgreSQL triggers, `CHECK` constraints, and foreign keys protect against application bugs, ORM misuse, and non-privileged SQL writes, **not** against a PostgreSQL **superuser** or table owner (`ALTER TABLE ... DISABLE TRIGGER`, `DROP TRIGGER`, or modifying role privileges). For production deployment:
1. Run migrations under a dedicated migration-owner role.
2. Run the Node.js Express runtime under a separate **non-superuser** PostgreSQL role granted only `SELECT, INSERT` on `teacher_ledger_entries` (no `UPDATE`, `DELETE`, or `TRUNCATE` privileges) and minimal required privileges on `teacher_earnings`, `commission_policies`, and `commission_activation_windows`.

---

## 7. Concurrency & Advisory Lock Foundation (Section 23)

- **Shared & Exclusive Canonical Derivation**:
  - `lockPaymentKey(key, tx)` (`src/repositories/payment.repository.ts`): `pg_advisory_xact_lock(hashtextextended(key, 0))`
  - `lockPaymentKeyShared(key, tx)` (`src/repositories/payment.repository.ts`): `pg_advisory_xact_lock_shared(hashtextextended(key, 0))`
  - `lockCommissionPolicyShared(tx)` / `lockCommissionPolicyExclusive(tx)` (`src/repositories/commission.repository.ts`) both delegate to the single canonical key `'commission:global-policy'`.
- **Empirically Verified PostgreSQL 16.11 Behavior (Test `H6` & `H7`)**:
  - Shared locks are mutually compatible (run concurrently without blocking).
  - Exclusive lock blocks shared lock until transaction commit or rollback (proves identical canonical hash derivation and automatic transaction-scoped release).
  - **CRITICAL `SERIALIZABLE` Snapshot Caveat (Measured in Test `H7`)**: In PostgreSQL 16.11 under `SERIALIZABLE` isolation, **both** running a query before `lockCommissionPolicyShared` (`seenByA = v4`) **and** executing `SELECT pg_advisory_xact_lock_shared(...)` as the very first SQL statement (`seenByC = v4`) established the transaction snapshot *before* blocking on Tx B's exclusive lock, so after Tx B committed `v5`, neither Tx A nor Tx C observed `v5` inside that snapshot (only a transaction starting after Tx B committed observed `v5`).
  - **STEP 09.2 / STEP 09.4 Design Requirement**: Do **NOT** rely on an in-transaction advisory lock inside `SERIALIZABLE` to guarantee reading a concurrently committed policy swap! In STEP 09.2 / STEP 09.4, either (a) acquire the advisory lock inside `READ COMMITTED` before reading or use `SERIALIZABLE` conflict detection (`P2034` retry via `runPaymentTransaction`) when a settlement's policy read conflicts with a policy supersession write, and verify concurrent policy-swap vs settlement races explicitly in STEP 09.2 / STEP 09.4 integration tests.
