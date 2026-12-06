# STEP 09.1.1 — Monetary Precision & Existing Data Audit

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Workspace:** `D:\e-learning-project\e-learning_server` (Frontend strictly read-only)  
**Scope:** Source audit of duplicated monetary calculation/validation logic, read-only audit of `tmdemy` development data, approved monetary rounding policy & customer impact, and Section 6/7 commission foundation safety review.

---

## 1. Source Audit Findings (Pre-Hardening State)

### 1.1 Duplicated Monetary Calculation Paths (3 Divergent Formulas)
| Path | Source File & Lines | Pre-Hardening Behavior | Defects Identified |
|---|---|---|---|
| Coupon Preview | `src/services/coupon.service.ts:323–334` (`checkCouponService`) | `discount = (coursePrice * couponValue) / 100`; `finalPrice = Math.max(coursePrice - discount, 0)` | Raw IEEE-754 floating-point math; did not floor to whole VND; did not clamp `discount <= coursePrice`; diverged from SePay checkout. |
| Manual Checkout | `src/services/order.service.ts:165–178` (`createOrderService`) | `discount = (coursePrice * couponValue) / 100`; `total = Math.max(coursePrice - discount, 0)` | Raw IEEE-754 floating-point math; allowed fractional VND orders; did not clamp `discount <= gross`. |
| SePay Checkout | `src/services/sepayOrder.service.ts:50–55` (`createSepayOrderService`) | `discount = (...).toDecimalPlaces(2)`; `total = max(amount - discount, 0).toDecimalPlaces(2)`; `if (!total.isInteger()) throw ...` | Validated ONLY `total.isInteger()`, NOT `amount.isInteger()` or `discount.isInteger()` (**H3 blocker**); blocked valid integer courses with fractional percentage discounts (e.g., `99,999 VND` + `10%`); did not clamp `discount <= amount`. |

### 1.2 Input Validation Gaps
| Surface | Source File & Lines | Pre-Hardening Validation | Defect |
|---|---|---|---|
| Course Create / Update (HTTP) | `src/middlewares/course.middleware.ts:24–25, 122–124, 184–186` | `isFloat({ min: 0 })` | Allowed fractional VND course prices (e.g., `100000.50`). |
| Course Domain Model | `src/models/course.model.ts:62–63` | `z.number().min(0)` | Did not enforce `.int()` or `DECIMAL(12,2)` whole-VND max (`9999999999`). |
| Course Create / Update Services | `src/services/course.service.ts:211–212`, `teacher.service.ts:53–54`, `admin.service.ts:382–383` | `Number(price)` | No service-level whole-VND validation. |
| Coupon Create / Update (HTTP) | `src/middlewares/coupon.middleware.ts:10, 33` | `isFloat({ min: 1 })` / `isFloat({ min: 0 })` | Allowed fractional fixed `NUMBER` coupons (e.g., `10000.50`) and unbounded `PERCENTAGE` values (`> 100%`). |
| Coupon Domain Model & Services | `src/models/coupon.model.ts:68, 83`, `src/services/coupon.service.ts:87–98, 155–165` | `z.number().positive()` / `Number(value)` | No type-aware validation; switching `PERCENTAGE` (e.g., `12.5`) -> `NUMBER` left fractional VND fixed coupon persisted. |
| SePay Settlement | `src/services/payment.service.ts:129` | `order.total.eq(payload.transferAmount)` | Correctly settles exact transferred whole VND; must NOT mutate pre-existing pending order totals. |

---

## 2. Read-Only Existing Data Audit (`tmdemy` Development Database)

Executed strictly read-only SQL queries against PostgreSQL database `tmdemy` (zero rows modified, zero credentials or webhook payloads exposed):

| Entity / Check | Total Rows | Incompatible / Fractional Count | Exact Findings |
|---|---:|---:|---|
| `courses` (`price <> TRUNC(price)` or `old_price <> TRUNC(old_price)`) | 653 | **0** | All 653 courses already store whole-integer VND prices. |
| `coupons` — fixed `NUMBER` (`value <> TRUNC(value)`) | 0 (of 3 total) | **0** | Zero fractional fixed-amount coupons exist. |
| `coupons` — `PERCENTAGE` (`value <> TRUNC(value)`) | 3 (of 3 total) | **0** | All 3 percentage coupons have integer percentage values within `(0, 100]`. |
| `coupons` — `PERCENTAGE` out of `(0, 100]` | 3 | **0** | Zero invalid percentage coupons. |
| `orders` — **Pending SePay Orders** with incompatible monetary fields | 3 pending SePay (11 pending total) | **0** | **ZERO incompatible pending SePay orders exist in `tmdemy`.** |
| `orders` — `(amount - discount) <> total` or `discount > amount` | 42 total | **0** | Zero conservation or over-discount anomalies exist. |
| `orders` — **Completed Historical Orders** with fractional snapshots | 31 completed | **3** | 3 pre-SePay legacy migrated MongoDB orders (`payment_method = NULL`: `DH-2464723`, `DH-5196135`, `DH-1412271`, each `amount = 199.99, discount = 0.00, total = 199.99`). Excluded from forward-only SePay commission; **preserved untouched**. |

---

## 3. Monetary Policy, Rounding Rule & Customer-Facing Impact

### 3.1 Policy Specification (`src/utils/checkoutMoney.ts`)
- **Course `price` / `old_price`**: Non-negative whole-integer VND (`0 .. 9,999,999,999`).
- **Fixed-amount (`NUMBER`) coupon**: Whole-integer VND (`1 .. 9,999,999,999` on create; `0 .. 9,999,999,999` on update).
- **Percentage (`PERCENTAGE`) coupon**: Exact `Prisma.Decimal` up to 2 decimal places (`0 < value <= 100` on create; `0 <= value <= 100` on update).
- **Percentage Discount Formula**: `discount = MIN(FLOOR(grossAmount * rate / 100), grossAmount)` using exact `Prisma.Decimal` arithmetic (zero floating-point).
- **Fixed Discount Formula**: `discount = MIN(couponValue, grossAmount)`.
- **Checkout Total**: `finalTotal = grossAmount - discount` (always exact whole-integer VND, `0 <= discount <= grossAmount`).
- **Teacher Commission Split**: Retains exact `FLOOR(commissionBase * teacherRateBps / 10000)` with platform receiving `commissionBase - teacherAmount`.

### 3.2 Customer-Facing Impact (Requires Owner Approval Before Production Rollout)
- When a percentage coupon produces a fractional VND discount (e.g., `99,999 VND * 10% = 9,999.90 VND`), rounding the discount **DOWN (`FLOOR`)** gives the buyer `9,999 VND` off (`finalTotal = 90,000 VND`) instead of `9,999.90 VND` off (`89,999.10 VND`) — a maximum difference of **0.99 VND** per order in favor of the seller/platform.
- Previously, SePay checkout **completely failed** (`400: SePay requires whole VND amounts`) on `99,999 VND @ 10%` because VietQR bank transfers require integer VND. Under this policy, such checkouts now succeed cleanly with deterministic whole-VND totals matching across coupon preview (`checkCouponService`), manual checkout (`createOrderService`), SePay checkout (`createSepayOrderService`), and `TeacherEarning` constraints.
- Historical completed orders (including the 3 legacy `199.99` orders) are **never rewritten**.

---

## 4. Section 6 — Commission Foundation Safety Review & Additive Corrective Migration

Reviewing `prisma/migrations/20261120194500_add_commission_foundation/migration.sql` against the 6 Section 6 invariants uncovered **three material database-level gaps**, all resolved in additive corrective migration #19 (`prisma/migrations/20261120203000_harden_commission_integrity/migration.sql`, preserving migration #18 untouched):

| # | Section 6 Invariant | Finding in STEP 09.1 Migration #18 | Hardening Applied in Migration #19 (`20261120203000_harden_commission_integrity`) | Enforcement Boundary |
|---|---|---|---|---|
| 1 | Concurrent activation-window overlap prevention | `BEFORE INSERT OR UPDATE` trigger `IF EXISTS` check is vulnerable to `READ COMMITTED` write-skew when two transactions concurrently insert overlapping closed intervals before either commits. | Added core PostgreSQL GiST exclusion constraint `excl_commission_activation_no_overlap`: `EXCLUDE USING gist (tsrange(effective_from, effective_until, '[)') WITH &&)` (**zero extensions required**). | **Database-enforced** (verified under concurrent `READ COMMITTED` race in Test `D2`). |
| 2 | Concurrent `CommissionPolicy` overlap prevention | Same `READ COMMITTED` trigger write-skew window for overlapping closed policy intervals. | Added core PostgreSQL GiST exclusion constraint `excl_commission_policies_no_overlap`: `EXCLUDE USING gist (tsrange(effective_from, effective_until, '[)') WITH &&)` (**zero extensions required**). | **Database-enforced** (verified under concurrent `READ COMMITTED` race in Test `D3`). |
| 3 | Teacher attribution matches actual Course owner | `fn_validate_teacher_earning_insert` checked `Order`, `PaymentTransaction`, and `CommissionPolicy`, but did **not** verify `orders.course_id = NEW.original_course_id` or `courses.author_id = NEW.teacher_id`. | Hardened `fn_validate_teacher_earning_insert()` to verify `v_order.course_id = NEW.original_course_id` AND `courses.author_id = NEW.teacher_id` (`23514`). | **Database-enforced** (verified in Test `D4`). |
| 4 | Policy & activation timestamp validation | DB `CHECK`s enforce interval order (`effective_until > effective_from` / `>=`). Application bootstrap validates finite `Date`. | Full admin policy/activation API input validation remains scheduled for STEP 09.4. | **DB (interval order) + Application (STEP 09.4 API boundary)**. |
| 5 | Positive `PENDING -> AVAILABLE` requires `EARNING_RELEASED` ledger entry | `fn_validate_teacher_ledger_against_earning` blocked premature ledger inserts, but a buggy service could update `teacher_earnings.status = 'available'` alone and commit without emitting `EARNING_RELEASED`. | Added `DEFERRABLE INITIALLY DEFERRED` constraint trigger `trg_teacher_earnings_require_release_ledger` on `AFTER UPDATE OF status` (`pending -> available`, `teacher_amount > 0`), aborting `COMMIT` (`23514`) unless a matching `earning_released` ledger row exists in the transaction! | **Database-enforced at `COMMIT`** (verified in Test `D5`). |
| 6 | No duplicate recognition/release with distinct `idempotency_key` | Already enforced by partial unique index `uq_teacher_ledger_earning_event` on `(earning_id, entry_type)`. | Preserved intact (verified in STEP 09.1 Tests `E1`, `E3`). | **Database-enforced**. |

---

## 5. Section 7 — Serializable Snapshot Follow-Up & STEP 09.2 Integration Requirement

In STEP 09.1 Test `H7`, we empirically measured PostgreSQL 16.11 `SERIALIZABLE` behavior when `Tx B` holds `lockCommissionPolicyExclusive` and supersedes policy `v4 -> v5`:
- Both `Tx A` (query before lock) and `Tx C` (`SELECT pg_advisory_xact_lock_shared(...)` as the very first SQL statement) froze their `SERIALIZABLE` transaction snapshot *before* blocking on `Tx B`, so both read stale `v4` after `Tx B` committed `v5`.
- Furthermore, in PostgreSQL `SERIALIZABLE`, a stale read **does not automatically throw `40001` / `P2034`** unless a dangerous read-write dependency cycle (`rw-antidependency`) occurs!

### Mandatory STEP 09.2 / STEP 09.4 Coordination Strategy
1. **Do NOT assume `pg_advisory_xact_lock_shared` inside `SERIALIZABLE` refreshes the snapshot** or guarantees seeing a concurrently committed policy swap.
2. **Authoritative Policy-Selection Protocol for STEP 09.2**:
   - **Option A (Recommended — Pre-Transaction Lock / Version Re-Verification)**: Do NOT hold a single long `SERIALIZABLE` snapshot across lock acquisition. Inside `runPaymentTransaction` (`SERIALIZABLE`), **read** `activePolicy` and `currentActivationWindow`, and perform a lightweight `SELECT ... FOR KEY SHARE` on the active `commission_policies` row (and current `commission_activation_windows` row if present)! Because `SELECT ... FOR KEY SHARE` acquires a tuple-level row lock on the active policy row, if a concurrent Admin policy supersession (`UPDATE commission_policies SET status = 'superseded', effective_until = ...`) is modifying that exact same row, PostgreSQL's `SERIALIZABLE` isolation **deterministically triggers a serialization failure (`40001` / Prisma `P2034`)**, causing `runPaymentTransaction` to automatically retry with a fresh post-commit snapshot that sees the new `v(N+1)` policy!
   - **Option B (Alternative)**: Acquire the shared advisory lock in a short `READ COMMITTED` pre-step or re-check policy validity timestamp (`effectiveFrom <= settledAt && (effectiveUntil === null || settledAt < effectiveUntil)`), retrying on conflict.
3. **Mandatory STEP 09.2 / STEP 09.4 Verification**: Implement an explicit two-connection concurrent race test proving that a settlement racing with a policy supersession deterministically serializes (either commits cleanly under `vN` with `recognizedAt < vN.effectiveUntil`, or retries via `P2034` and commits cleanly under `v(N+1)` — never producing a cross-window mismatch).
