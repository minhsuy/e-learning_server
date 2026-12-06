# STEP 09.1.1 — Automated Verification & Regression Test Report

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Master Orchestrator:** `scripts/run_step09_1_1_isolated_suite.ts`  
**Execution Logs:** `docs/commission/logs/STEP_09_1_1_*.log`  
**Database Safety:** All mutating and migration tests ran exclusively against 4 freshly created local isolated PostgreSQL test databases verified via `SELECT current_database()` and automatically dropped on exit. Shared development database `tmdemy` remained untouched.

---

## 1. Executive Test Totals (Actual Newly Executed Checks)

| Category | Executed | Passed | Failed | Blocked / Not Run |
|---|---:|---:|---:|---:|
| **New STEP 09.1.1 Unit Tests** (`U1`–`U6`: prices, coupons, `FLOOR`, clamping, calculator compat) | 6 | **6** | 0 | 0 |
| **New STEP 09.1.1 DB Hardening & Concurrency Assertions** (`D1`–`D5`: Migration #19) | 5 | **5** | 0 | 0 |
| **New STEP 09.1.1 Integration Scenarios** (`I1`–`I6`: services, H3 resolution, pending order preservation) | 6 | **6** | 0 | 0 |
| **Existing Payment & Analytics Regressions** (11 suites on 19-migration schema) | 412 | **412** | 0 | 0 |
| **COMBINED STEP 09.1.1 EXECUTED TOTAL** | **429** | **429** | **0** | **0** |

---

## 2. Static & Operational Verification Results

| Check | Exact Command | Exit Code | Result / Notes |
|---|---|---:|---|
| TypeScript Strict Typecheck | `npx.cmd --no-install tsc --noEmit` | **0** | 0 errors across entire repository |
| ESLint on STEP 09.1.1 Files | `npx.cmd --no-install eslint src/utils/checkoutMoney.ts src/middlewares/coupon.middleware.ts src/middlewares/course.middleware.ts src/models/coupon.model.ts src/models/course.model.ts src/services/sepayOrder.service.ts src/services/paymentHttp.service.ts` | **0** | 0 errors, 0 warnings |
| Isolated Migration Status | `npx.cmd --no-install prisma migrate status` (`tmdemy_step0911_test_0e87a278be0d`) | **0** | `19 migrations found in prisma/migrations — Database schema is up to date!` |
| Shared Dev DB Protection | `npx.cmd --no-install prisma migrate status` (`tmdemy`) | 1 (Expected pending) | Confirms `20261120194500_add_commission_foundation` and `20261120203000_harden_commission_integrity` are NOT applied to `tmdemy`. |
| Prisma Client Generation | `npx.cmd --no-install prisma generate` | **1 (Operational Blocker)** | Windows `EPERM` renaming `query_engine-windows.dll.node` held open by user-owned running dev processes (`PID 27928`, `PID 21092` `nodemon`; `PID 26588`, `PID 29740` `tsx ./src/index.ts`). User processes were NOT terminated without permission; `prisma/schema.prisma` was unchanged in STEP 09.1.1. |

---

## 3. New STEP 09.1.1 Hardening Suite Breakdown (`17/17 PASS`, DB: `tmdemy_step0911_test_0e87a278be0d`, exit `0`, 3,043ms)

- **Unit Tests (`6/6 PASS`)**:
  - `U1`: Integer course prices (`0`, `1`, `99999`, `500000`, `9999999999`, canonical strings, `Prisma.Decimal(".00")`) accepted.
  - `U2`: Fractional (`100000.5`, `"100000.50"`, `0.01`), negative, overflow (`10000000000`), `NaN`, `Infinity`, scientific notation (`"1e5"`), empty string rejected by `validateCoursePriceVnd` and `courseSchema`.
  - `U3`: Fixed `NUMBER` whole-VND coupons accepted; fractional (`0.5`, `10000.50`, `99.99`), `0` on create, negative, overflow rejected by `validateCouponValue` and `createCouponInputSchema`.
  - `U4`: `PERCENTAGE` decimal coupons (`10`, `12.5`, `"12.55"`, `100`) accepted; `0`, `-5`, `100.01`, `12.345` (>2 dp), `NaN`, `Infinity`, `"1e1"` rejected.
  - `U5`: Exact `FLOOR` rounding verified for `99,999 VND @ 10%` (`discount = 9,999`, `total = 90,000`), `100,001 @ 10%` (`10,000` / `90,001`), `100,000 @ 12.5%` (`12,500` / `87,500`), `99,999 @ 12.55%` (`12,549` / `87,450`), `1 @ 10%` (`0` / `1`).
  - `U6`: Over-discount fixed coupon clamped (`discount = gross`, `total = 0`), `100%` full-discount order (`total = 0`), free course (`0`), and exact `calculateCommissionSplit` compatibility (`90,000 @ 7000/3000 -> 63,000 / 27,000`).
- **Integration Tests (`6/6 PASS`)**:
  - `I1`: `createCourseService`, `updateCourseByTeacherService`, `updateCourseByAdminService` reject fractional `price`/`old_price` (`400`) and accept integer VND.
  - `I2`: `createCouponService` & `updateCouponService` reject fractional `NUMBER` coupons and reject type-switch `PERCENTAGE (12.5) -> NUMBER` (`400`); `checkCouponService` matches `99,999 @ 10% -> discount 9,999, finalPrice 90,000`.
  - `I3`: **H3 Blocker Resolution** — legacy fractional course (`100000.50`) & legacy fractional fixed coupon (`10000.50`) rejected by `createSepayOrderService`, `createPaymentCheckoutService` (`400`), and manual coupon checkout (`400`); manual checkout on integer `99,999 @ 10%` matches exact `FLOOR` (`9,999 / 90,000`).
  - `I4`: End-to-end SePay checkout + settlement (`99,999 @ 10% -> 90,000`) cleanly creates valid `TeacherEarning` (`63,000 / 27,000`) + `EARNING_RECOGNIZED` ledger entry passing all 19-migration constraints/triggers.
  - `I5`: Full-discount clamped SePay & manual orders create `COMPLETED` `FREE` orders with `discount === amount` and `total === 0`.
  - `I6`: **Existing Pending Order Preservation** — pre-existing pending fractional SePay order (`100000.50 - 10000.50 = 90000.00`) is reused untouched (same amounts & VietQR `"90000"`) and settles cleanly via `processSepayPayment` without losing transferred funds.
- **Database Hardening & Concurrency Tests — Migration #19 (`5/5 PASS`)**:
  - `D1`: `excl_commission_activation_no_overlap`, `excl_commission_policies_no_overlap` (GiST `contype = 'x'`), and deferred `trg_teacher_earnings_require_release_ledger` (`tgdeferrable = true, tginitdeferred = true`) verified in `pg_constraint`/`pg_trigger`.
  - `D2`: Concurrent `READ COMMITTED` overlapping `CommissionActivationWindow` inserts -> GiST exclusion constraint allows exactly 1 winner and rejects 1 with `23P01`.
  - `D3`: Concurrent `READ COMMITTED` overlapping `CommissionPolicy` inserts -> GiST exclusion constraint allows exactly 1 winner and rejects 1 with `23P01`.
  - `D4`: Hardened `fn_validate_teacher_earning_insert` rejects misattributed `teacher_id` (`Teacher B` for `Teacher A`'s course) and mismatched `original_course_id` (`23514`).
  - `D5`: Deferred constraint trigger `trg_teacher_earnings_require_release_ledger` aborts `COMMIT` when a positive `PENDING` earning is updated to `AVAILABLE` without an `EARNING_RELEASED` ledger row (`23514`), and commits cleanly when both execute in the same transaction.

---

## 4. Existing Payment & Analytics Regression Suites on 19-Migration Schema (`412/412 PASS`)

| # | Regression Script | Isolated DB | Exit Code | Passed | Log File |
|---:|---|---|---:|---:|---|
| 1 | `scripts/test_step03_sepay_payment_core.ts` | `tmdemy_step072_test_fbe16687cf60` | **0** | **44/44** | `STEP_09_1_1_reg_test_step03_sepay_payment_core.log` |
| 2 | `scripts/test_step04_sepay_webhook.ts` | `tmdemy_step072_test_fbe16687cf60` | **0** | **53/53** | `STEP_09_1_1_reg_test_step04_sepay_webhook.log` |
| 3 | `scripts/test_step05_payment_reliability.ts` | `tmdemy_step072_test_fbe16687cf60` | **0** | **52/52** | `STEP_09_1_1_reg_test_step05_payment_reliability.log` |
| 4 | `scripts/test_order_eligibility.ts` | `tmdemy_step072_test_fbe16687cf60` | **0** | **29/29** | `STEP_09_1_1_reg_test_order_eligibility.log` |
| 5 | `scripts/test_step07_2_payment_instructions.ts` | `tmdemy_step072_test_fbe16687cf60` | **0** | **12/12** | `STEP_09_1_1_reg_test_step07_2_payment_instructions.log` |
| 6 | `scripts/test_step07_3_acceptance.ts` | `tmdemy_step072_test_fbe16687cf60` | **0** | **8/8** | `STEP_09_1_1_reg_test_step07_3_acceptance.log` |
| 7 | `scripts/test_step08_1_commerce.ts` | `tmdemy_step072_test_fbe16687cf60` | **0** | **19/19** | `STEP_09_1_1_reg_test_step08_1_commerce.log` |
| 8 | `scripts/test_step08_1_admin_http.ts` | `tmdemy_step072_test_fbe16687cf60` | **0** | **66/66** | `STEP_09_1_1_reg_test_step08_1_admin_http.log` |
| 9 | `scripts/test_teacher_statistics_suite.ts` | `tmdemy_step072_test_fbe16687cf60` | **0** | **102/102** | `STEP_09_1_1_reg_test_teacher_statistics_suite.log` |
| 10 | `scripts/test_step08_2_financial_analytics.ts` | `tmdemy_step082_test_3496c4a5c5bc` | **0** | **13/13** | `STEP_09_1_1_reg_test_step08_2_financial_analytics.log` |
| 11 | `scripts/test_step08_5_acceptance_reconciliation.ts` | `tmdemy_step085_test_d3e76cb71827` | **0** | **14/14** | `STEP_09_1_1_reg_test_step08_5_acceptance_reconciliation.log` |
| | **TOTAL REGRESSION CHECKS** | | **0** | **412/412** | |
