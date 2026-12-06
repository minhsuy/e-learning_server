# STEP 09.1.1 — Comprehensive Implementation Report: Monetary Precision & Checkout Compatibility Hardening

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Workspace:** `D:\e-learning-project\e-learning_server` (Frontend strictly read-only)  
**Monetary & DB Integrity Status:** **RESOLVED & VERIFIED (429/429 Automated Checks PASS)**  
**STEP 09.2 Readiness Verdict:** **CODE & SCHEMA HARDENED — AWAITING OPERATIONAL `prisma generate` CLEAN EXIT (`nodemon` LOCK) & OWNER APPROVAL OF ROUNDING POLICY / MIGRATION DEPLOYMENT**

---

## 1. Root Cause

In STEP 09.1 isolated Test `H3`, we proved that existing catalog validation (`Course.price` via `isFloat({ min: 0 })`, `Coupon.value` via `isFloat({ min: 1 })`) and SePay checkout (`sepayOrder.service.ts:55`, checking ONLY `total.isInteger()`) allowed a fractional course price (`100,000.50 VND`) paired with a compensating fractional fixed coupon (`10,000.50 VND`) to produce an integer `Order.total` (`90,000.00 VND`), pass SePay checkout, and settle cleanly — while violating `chk_teacher_earning_whole_vnd` (`gross_amount = TRUNC(gross_amount) AND discount_amount = TRUNC(discount_amount)`). Additionally, three separate checkout/preview paths (`checkCouponService`, `createOrderService`, `createSepayOrderService`) used divergent formulas (two using raw IEEE-754 floating-point math, none clamping `discount <= gross`, and SePay blocking valid integer courses whenever a percentage coupon yielded a fractional discount such as `99,999 VND @ 10%`).

---

## 2. Actual Source Findings

Full breakdown in `docs/commission/STEP_09_1_1_MONETARY_AUDIT.md`.
- **3 divergent discount calculation sites**: `src/services/coupon.service.ts:323–334`, `src/services/order.service.ts:165–178`, `src/services/sepayOrder.service.ts:50–55`.
- **Course price float validators**: `src/middlewares/course.middleware.ts` (3 validators), `src/models/course.model.ts`, `src/services/course.service.ts`, `src/services/teacher.service.ts`, `src/services/admin.service.ts`.
- **Coupon value unguarded validators**: `src/middlewares/coupon.middleware.ts`, `src/models/coupon.model.ts`, `src/services/coupon.service.ts` (allowed fractional `NUMBER` coupons, percentage `> 100`, and type-switching `PERCENTAGE -> NUMBER` without whole-VND check).
- **HTTP checkout error mapping**: `src/services/paymentHttp.service.ts:62–75` previously mapped unrecognized `Error` subclasses to `503` instead of `400`.
- **Legacy manual regression compatibility**: Existing acceptance suite `scripts/test_order_eligibility.ts` Test 7 directly seeds a legacy manual course with `price: 99.99` and expects manual `createOrderService` (excluded from commission) to create a `PENDING` order. Preserved cleanly via `allowLegacyFractionalCoursePrice: true` on manual checkout only, while strict whole-VND is unconditionally enforced on SePay checkout and all new/updated catalog records.

---

## 3. Existing Data Audit Results (`tmdemy` — Strictly Read-Only)

- `courses` (653 total): **0** fractional `price` or `old_price`.
- `coupons` (3 total: 0 `NUMBER`, 3 `PERCENTAGE`): **0** fractional fixed coupons, **0** fractional percentage coupons, **0** out-of-range percentage coupons.
- `orders` (42 total; 31 completed, 11 pending, 3 pending SePay):
  - **0** incompatible pending SePay orders (`pendingSepayIncompatibleCount = 0`).
  - **0** orders with `(amount - discount) <> total` or `discount > amount`.
  - **3** historical completed legacy migrated MongoDB orders (`payment_method = NULL`: `DH-2464723`, `DH-5196135`, `DH-1412271`, each `199.99 / 0.00 / 199.99`) — excluded from forward-only commission and preserved untouched.

---

## 4. Approved / Implemented Monetary Policy (Awaiting Owner Production Sign-Off)

Implemented in single source of truth `src/utils/checkoutMoney.ts`:
- Course prices: non-negative whole-integer VND (`0 .. 9,999,999,999`).
- Fixed-amount (`NUMBER`) coupon values: whole-integer VND (`1 .. 9,999,999,999` on create; `0 .. 9,999,999,999` on update).
- Percentage (`PERCENTAGE`) coupon rates: exact `Prisma.Decimal` up to 2 decimal places (`0 < value <= 100` on create; `0 <= value <= 100` on update).
- Percentage discount: exact `Prisma.Decimal` `grossAmount * rate / 100` rounded **DOWN (`FLOOR`)** to whole VND, clamped `<= grossAmount`.
- Final total: `grossAmount - discountAmount` (exact whole VND). Zero floating-point arithmetic.
- Customer-facing impact: buyer discount is rounded down by at most **0.99 VND** (e.g., `99,999 VND @ 10%` -> `9,999 VND` off, `90,000 VND` total; previously SePay rejected checkout completely).

---

## 5. Changed & Created Files

- **Created (7)**:
  - `src/utils/checkoutMoney.ts`
  - `prisma/migrations/20261120203000_harden_commission_integrity/migration.sql`
  - `scripts/test_step09_1_1_monetary_hardening.ts`
  - `scripts/run_step09_1_1_isolated_suite.ts`
  - `docs/commission/STEP_09_1_1_MONETARY_AUDIT.md`
  - `docs/commission/STEP_09_1_1_CHECKOUT_COMPATIBILITY_REPORT.md`
  - `docs/commission/STEP_09_1_1_TEST_REPORT.md`
  - `docs/commission/STEP_09_1_1_IMPLEMENTATION_REPORT.md`
- **Modified (15)**:
  - `src/middlewares/course.middleware.ts`, `src/middlewares/coupon.middleware.ts`
  - `src/models/course.model.ts`, `src/models/coupon.model.ts`
  - `src/repositories/order.repository.ts`, `src/repositories/coupon.repository.ts` (`Prisma.Decimal | number` support)
  - `src/services/course.service.ts`, `src/services/teacher.service.ts`, `src/services/admin.service.ts`
  - `src/services/coupon.service.ts`, `src/services/order.service.ts`, `src/services/sepayOrder.service.ts`, `src/services/paymentHttp.service.ts`
  - `api/payment/SEPAY_PAYMENT_API.md`, `api/ORDER_API.md`

---

## 6. Calculation Examples

Verified in `test_step09_1_1_monetary_hardening.ts` (`U5`, `U6`, `I2`, `I4`, `I5`):
- `99,999 VND @ 10%` -> `discount = 9,999`, `total = 90,000` -> `7000/3000 bps` split: `63,000` teacher / `27,000` platform.
- `100,001 VND @ 10%` -> `discount = 10,000`, `total = 90,001`.
- `99,999 VND @ 12.55%` -> `raw = 12,549.8745` -> `discount = 12,549`, `total = 87,450`.
- `100,000 VND @ NUMBER 250,000` -> clamped `discount = 100,000`, `total = 0` (`COMPLETED` `FREE`).
- `100,000.50 VND @ NUMBER 10,000.50` -> **REJECTED (`400`)** at course/coupon creation AND at SePay checkout.

---

## 7. Database Integrity Findings & Additive Corrective Migration (#19)

Preserved `20261120194500_add_commission_foundation` untouched and added migration #19 (`20261120203000_harden_commission_integrity`):
1. **Concurrent Overlap Prevention**: Core PostgreSQL GiST `tsrange` `EXCLUDE` constraints (`excl_commission_activation_no_overlap`, `excl_commission_policies_no_overlap` — zero extensions) close `READ COMMITTED` trigger write-skew races (verified under concurrent two-tx races in `D2`, `D3`).
2. **Course Owner Attribution Guard**: Hardened `fn_validate_teacher_earning_insert()` verifies `orders.course_id = NEW.original_course_id` and `courses.author_id = NEW.teacher_id` (`D4`).
3. **Deferred Release Ledger Guard**: `DEFERRABLE INITIALLY DEFERRED` constraint trigger `trg_teacher_earnings_require_release_ledger` aborts `COMMIT` if a positive `PENDING -> AVAILABLE` update lacks a matching `EARNING_RELEASED` ledger row (`D5`).
4. **Serializable Snapshot Strategy (Section 7)**: Documented in `STEP_09_1_1_MONETARY_AUDIT.md §5` — STEP 09.2 must NOT rely on `pg_advisory_xact_lock_shared` inside `SERIALIZABLE` to refresh a frozen snapshot; use `SELECT ... FOR KEY SHARE` on the active policy row inside `runPaymentTransaction` so concurrent policy supersession deterministically raises `P2034` and triggers automatic retry on a fresh post-commit snapshot.

---

## 8. Actual Test Results

- **New STEP 09.1.1 Suite (`test_step09_1_1_monetary_hardening.ts`)**: **17/17 PASS** (`6` Unit, `5` DB Hardening/Concurrency, `6` Integration).
- **Existing Payment & Analytics Regressions (11 suites on 19-migration isolated DBs)**: **412/412 PASS** (`exit=0`), including `test_order_eligibility.ts` (29/29), `test_step03_sepay_payment_core.ts` (44/44), `test_step04_sepay_webhook.ts` (53/53), `test_step05_payment_reliability.ts` (52/52), `test_step07_2_payment_instructions.ts` (12/12), `test_step07_3_acceptance.ts` (8/8), `test_step08_1_commerce.ts` (19/19), `test_step08_1_admin_http.ts` (66/66), `test_teacher_statistics_suite.ts` (102/102), `test_step08_2_financial_analytics.ts` (13/13), `test_step08_5_acceptance_reconciliation.ts` (14/14).
- **Combined Executed Total**: **429/429 PASS**, **0 FAILED**, **0 BLOCKED**.
- **Static Checks**: `tsc --noEmit` exit `0`; ESLint exit `0` (0 errors, 0 warnings on STEP 09.1.1 files).

---

## 9. Existing Order Preservation

Verified in Test `I6`: pre-existing pending SePay orders are reused untouched (`amount`, `discount`, `total`, VietQR amount preserved) and settle cleanly without losing transferred student funds. Pre-existing completed historical orders (including the 3 legacy `199.99` rows in `tmdemy`) are never modified.

---

## 10. Prisma Generation Status (Section 8 Operational Blocker)

- Executed `npx.cmd --no-install prisma generate` -> **exit code `1` (`EPERM`)** renaming `query_engine-windows.dll.node` because user-owned local dev server processes are currently holding the DLL open:
  - `PID 27928` & `PID 21092`: `nodemon`
  - `PID 26588` & `PID 29740`: `tsx ./src/index.ts`
- Per Section 8, user-owned processes were **NOT** terminated without permission and no manual client patching was performed. Note that `prisma/schema.prisma` did not change during STEP 09.1.1 (migration #19 adds SQL constraints/triggers only). Stopping the local `npm run dev` (`nodemon`) terminal and running `npx prisma generate` will produce a clean exit code `0`.

---

## 11. Migration Status

- Total repository migrations: **19** (17 baseline + `20261120194500_add_commission_foundation` + `20261120203000_harden_commission_integrity`).
- Isolated verification DBs (`tmdemy_step0911_test_0e87a278be0d`, `tmdemy_step072_test_fbe16687cf60`, `tmdemy_step082_test_3496c4a5c5bc`, `tmdemy_step085_test_d3e76cb71827`): **19/19 applied cleanly** and all dropped on exit.
- Shared development DB `tmdemy`: **UNTOUCHED** (`2` pending commission migrations confirmed via `prisma migrate status`).

---

## 12. Remaining Risks & Blockers Before STEP 09.2

1. **Operational Blocker (`prisma generate` exit `0`)**: Owner must stop local `nodemon` (`PID 27928`, `21092`, `26588`, `29740`) and verify `npx prisma generate` exits `0` before deploying or starting STEP 09.2.
2. **Owner Approval Required**: Explicit owner approval of (a) the percentage coupon `FLOOR` rounding policy (max 0.99 VND customer-facing difference) and (b) applying migrations #18 and #19 to `tmdemy` / staging / production.
3. **Pre-Activation Pending Order Check**: Must confirm `pendingSepayIncompatibleCount = 0` on any target environment before enabling `CommissionActivationWindow` (already `0` on `tmdemy`).
4. **Live External SePay Verification**: Remains `NOT VERIFIED` (outside STEP 09.1.1 scope).

---

## 13. STEP 09.2 Readiness

- **Technical Monetary & DB Foundation Readiness**: **RESOLVED & READY** — the H3 fractional-VND blocker and all three Section 6 database integrity gaps are closed and proven across **429/429** automated tests.
- **Formal Gate to Begin STEP 09.2**: Proceed to STEP 09.2 once the owner (1) approves the percentage coupon `FLOOR` rounding policy, (2) stops local `nodemon` to confirm `npx prisma generate` exits `0`, and (3) authorizes migration deployment when ready.
