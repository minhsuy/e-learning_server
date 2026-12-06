# STEP 09.1 — Automated Verification & Regression Test Report

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Master Orchestrator:** `scripts/run_step09_1_isolated_suite.ts`  
**Execution Logs:** `docs/commission/logs/STEP_09_1_*.log`  
**Database Safety:** All mutation and migration tests executed exclusively against 6 freshly created local isolated PostgreSQL test databases (verified via `SELECT current_database()` and dropped automatically on exit). Shared dev database `tmdemy` remained untouched.

---

## 1. Executive Test Totals (Actual Newly Executed Checks)

| Category | Executed | Passed | Failed | Blocked / Not Run |
|---|---:|---:|---:|---:|
| **New STEP 09.1 Unit Tests** (Group G — Calculator, Serialization, Zod) | 17 | **17** | 0 | 0 |
| **New STEP 09.1 DB Constraint, Trigger & Schema Assertions** (Groups A–F) | 23 | **23** | 0 | 0 |
| **New STEP 09.1 Integration Scenarios** (Group H + Upgrade 17->18 + CLI Bootstrap) | 16 | **16** | 0 | 0 |
| **Existing Payment & Analytics Regression Suites** (11 suites on 18-migration schema) | 412 | **412** | 0 | 0 |
| **COMBINED TOTAL EXECUTED** | **468** | **468** | **0** | **0** |

---

## 2. Static Verification Commands & Results

| Verification Check | Exact Command | Exit Code | Summary |
|---|---|---:|---|
| Prisma Schema Validation | `npx.cmd --no-install prisma validate` | **0** | `The schema at prisma\schema.prisma is valid` |
| Prisma Client Generation | `npx.cmd --no-install prisma generate` | 1 (Windows DLL lock*) | Regenerated `index.js`, `index.d.ts`, `edge.js`, `wasm.js`, `package.json`; Windows `EPERM` on locked identical `query_engine-windows.dll.node` held by running `nodemon`/`prisma studio`; `node_modules/.prisma/client/schema.prisma` synced cleanly. |
| Isolated Migration Status | `npx.cmd --no-install prisma migrate status` (on `tmdemy_step091_test_4987000e755a`) | **0** | `18 migrations found in prisma/migrations — Database schema is up to date!` |
| Shared Dev DB Protection Check | `npx.cmd --no-install prisma migrate status` (on `tmdemy`) | 1 (Expected pending) | Confirms `20261120194500_add_commission_foundation` is NOT applied to `tmdemy`. |
| TypeScript Strict Typecheck | `npx.cmd --no-install tsc --noEmit` | **0** | 0 type errors across entire repository including new models, utils, repos, services, and test scripts. |
| ESLint on STEP 09.1 Files | `npx.cmd --no-install eslint src/models/commission.model.ts src/utils/commissionMoney.ts src/utils/commissionCalculator.ts src/repositories/commission.repository.ts src/repositories/payment.repository.ts src/services/commissionBootstrap.service.ts` | **0** | 0 errors, 0 warnings after `--fix`. |

---

## 3. New STEP 09.1 Test Breakdown (`56/56 PASS`)

### 3.1 Clean Foundation Suite (`scripts/test_step09_1_commission_foundation.ts`, DB: `tmdemy_step091_test_4987000e755a`, exit `0`, 2,749ms)
- **Group G — Pure Unit Tests (`17/17 PASS`)**:
  - All 9 required calculator table cases (`500000`, `400000`, `250000`, `1`, `99999`, `100001@8000/2000`, `100000@0/10000`, `100000@10000/0`, `9999999999`).
  - Exact input forms (`BigInt`, canonical strings, `Prisma.Decimal(".00")`).
  - Invalid BPS rejections (`sum != 10000`, negative, `>10000`, fractional, `NaN`, `Infinity`).
  - Invalid `commissionBase` rejections (`<=0`, fractional, `>9999999999`, `NaN`, `Infinity`, unsafe JS integer `Number.MAX_SAFE_INTEGER + 1`, scientific notation `"1e5"`, separators `"100,000"`, whitespace/empty).
  - Deterministic exhaustive bounded property check across **2,500+** `(base, rate)` pairs verifying `teacher >= 0`, `platform >= 0`, exact sum conservation, and exact floor boundary.
  - `validateOrderMonetaryInvariants` valid and invalid cases (including fractional rejection).
  - Whole-VND serialization (`0`, `-0 -> "0"`, signed deltas `"-280000"`, arbitrary-precision `"90071992547409930000"` beyond `Number.MAX_SAFE_INTEGER`, JSON round-trip without raw `BigInt` or scientific notation) and invalid input rejections.
  - Zod domain schema validation (`holdingPeriodDays` integer `0..30`, rejecting `-1`, `31`, `7.5`).
- **Group A — Schema & Migration Introspection (`5/5 PASS`)**: Verified 4 tables, 4 mapped enums (exact lowercase labels), 3 partial unique indexes + 5 unique constraints, 16+ named `CHECK` constraints + composite FK, and all 10 triggers enabled (`tgenabled = 'O'`).
- **Group B — CommissionPolicy Integrity (`5/5 PASS`)**: Repository lookups, direct SQL rejection of invalid BPS/negative BPS/duplicate version (`23505`), conflicting second `ACTIVE` policy, holding period `-1` & `31` rejected while `0`, `7`, `30` accepted via valid supersession, invalid interval, overlapping interval (`23P01`), and illegal mutations (`UPDATE` rates/holding, reopen superseded, `DELETE`, `TRUNCATE ... CASCADE` -> `42501`).
- **Group C — Activation Window Integrity (`1/1 PASS`, 9 sub-assertions)**: Adjacent half-open disabled/enabled windows accepted, initial activation boundary unchanged after superseding policy `v3 -> v4`, conflicting open window rejected, overlapping history rejected (`23P01`), zero-length interval rejected, rewriting closed window rejected (`42501`), `DELETE` and `TRUNCATE` rejected (`42501`).
- **Group D — TeacherEarning Monetary, Zero-Share, Evidence & Snapshot Integrity (`5/5 PASS`)**: Valid 7000/3000 earning + serializer DTO check; direct SQL bypass rejections for bad `gross - discount != base`, wrong `teacherAmount` even when summing to `base`, wrong `platformAmount`, negative, fractional VND, USD currency, invalid BPS, invalid lifecycle timestamps; duplicate `orderId`, duplicate `paymentTransactionId`, cross-order `PaymentTransaction` mismatch, manual order spoof, invalid FK; zero-share `1 VND` earning (`teacher=0, platform=1`, `AVAILABLE`, no ledger) accepted while ledger entry for zero-share rejected; immutable snapshot mutation (`teacher_amount`, `course_title_snapshot`, `course_id` reassignment, `DELETE`, `TRUNCATE ... CASCADE`) rejected (`42501`).
- **Group E — Ledger Integrity & Append-Only Enforcement (`4/4 PASS`)**: Valid pending & immediate `EARNING_RECOGNIZED` accepted; duplicate `idempotencyKey` and duplicate event with distinct `idempotencyKey` (`uq_teacher_ledger_earning_event`) rejected; wrong teacher ownership rejected by composite FK + trigger; zero-value, bad shape, nonzero `reserved_delta`/`paid_out_delta`, unsupported enum `'withdrawal_reserved'`, premature release while `PENDING`, wrong release amount (verified rollback of earning status!), duplicate `EARNING_RELEASED` with distinct key, and release on immediate earning all rejected; `UPDATE`, `DELETE`, and `TRUNCATE` all rejected (`42501`).
- **Group F — Referential Integrity & Lifecycle (`3/3 PASS`)**: Deletion of referenced `Order`, `Teacher`, `Policy`, and `PaymentTransaction` blocked; hard-deleting `Course` succeeds setting `course_id = NULL` (compatible with snapshot trigger!) while preserving `original_course_id` and `course_title_snapshot`; reverse `AVAILABLE -> PENDING` rejected (`42501`).
- **Group H — Bootstrap, Fractional-VND Audit & Concurrency Foundation (`8/8 PASS`)**:
  - `H1–H2, H8`: Bootstrap actor verification, idempotency, `commissionActivated: false`, conflict class/detection.
  - `H3` (**Section 10 Proof**): Integer course `100001` + `10%` coupon rejected at SePay checkout; fractional course `100000.50` + fixed `NUMBER` coupon `10000.50` **passed** `createSepayOrderService` (`total=90000`) and **settled** via `processSepayPayment`, then was **rejected** by both `validateOrderMonetaryInvariants` and PostgreSQL `chk_teacher_earning_whole_vnd`!
  - `H4–H5`: Atomic multi-record rollback leaves zero partial rows; concurrent duplicate earning inserts allow exactly 1 winner and 1 rejection.
  - `H6–H7`: Shared lock compatibility, exclusive-vs-shared blocking on identical canonical hash, commit & rollback release, and empirical verification of the PostgreSQL 16.11 `SERIALIZABLE` snapshot caveat (`seenByA=v4, seenByC=v4` while fresh post-commit tx saw `v5`).

### 3.2 CLI Bootstrap Smoke Test (`scripts/bootstrap_commission_policy_v1.ts`, DB: `tmdemy_step091_test_3ec7189c8206`, `2/2 PASS`)
- First invocation (`exit=0`): `"status": "CREATED"`, `"commissionActivated": false`, `version: 1`, `7000/3000`, `7` days.
- Second invocation (`exit=0`): `"status": "ALREADY_EXISTS"`, identical `policy.id`, `"commissionActivated": false`.

### 3.3 Upgrade Migration Data Preservation (`scripts/test_step09_1_upgrade_preservation.ts`, DB: `tmdemy_step091_upg_3613c4e76af7`, `6/6 PASS`)
- 17 baseline migrations -> seeded fixtures -> upgraded cleanly to 18 migrations (`exit=0`).
- Row counts identical; canonical business tables SHA-256 identical (`11566d4d4046fdeee0fff172ede292c8d514bb8022b0ac576e82edb24a677219`); Admin & Teacher Analytics SHA-256 identical (`8be5ccb544bf100f14bc564482610b81257da5d06cf7cccc963ddf42505fe59b`); 0 rows in all 4 new commission tables; live DB bootstrap conflict detection rejected mismatched existing v1 (`CommissionConfigurationError`).

---

## 4. Existing Payment & Analytics Regression Suites (`412/412 PASS` on 18-Migration Schema)

| # | Regression Script | Isolated DB | Exit Code | Actual Checks Passed | Log File |
|---:|---|---|---:|---:|---|
| 1 | `scripts/test_step03_sepay_payment_core.ts` | `tmdemy_step072_test_ace70652f27d` | **0** | **44/44** | `STEP_09_1_reg_test_step03_sepay_payment_core.log` |
| 2 | `scripts/test_step04_sepay_webhook.ts` | `tmdemy_step072_test_ace70652f27d` | **0** | **53/53** | `STEP_09_1_reg_test_step04_sepay_webhook.log` |
| 3 | `scripts/test_step05_payment_reliability.ts` | `tmdemy_step072_test_ace70652f27d` | **0** | **52/52** | `STEP_09_1_reg_test_step05_payment_reliability.log` |
| 4 | `scripts/test_order_eligibility.ts` | `tmdemy_step072_test_ace70652f27d` | **0** | **29/29** | `STEP_09_1_reg_test_order_eligibility.log` |
| 5 | `scripts/test_step07_2_payment_instructions.ts` | `tmdemy_step072_test_ace70652f27d` | **0** | **12/12** | `STEP_09_1_reg_test_step07_2_payment_instructions.log` |
| 6 | `scripts/test_step07_3_acceptance.ts` | `tmdemy_step072_test_ace70652f27d` | **0** | **8/8** | `STEP_09_1_reg_test_step07_3_acceptance.log` |
| 7 | `scripts/test_step08_1_commerce.ts` | `tmdemy_step072_test_ace70652f27d` | **0** | **19/19** | `STEP_09_1_reg_test_step08_1_commerce.log` |
| 8 | `scripts/test_step08_1_admin_http.ts` | `tmdemy_step072_test_ace70652f27d` | **0** | **66/66** | `STEP_09_1_reg_test_step08_1_admin_http.log` |
| 9 | `scripts/test_teacher_statistics_suite.ts` | `tmdemy_step072_test_ace70652f27d` | **0** | **102/102** | `STEP_09_1_reg_test_teacher_statistics_suite.log` |
| 10 | `scripts/test_step08_2_financial_analytics.ts` | `tmdemy_step082_test_9e45091d5e1f` | **0** | **13/13** | `STEP_09_1_reg_test_step08_2_financial_analytics.log` |
| 11 | `scripts/test_step08_5_acceptance_reconciliation.ts` | `tmdemy_step085_test_0dcacfd702be` | **0** | **14/14** | `STEP_09_1_reg_test_step08_5_acceptance_reconciliation.log` |
| | **TOTAL REGRESSION CHECKS** | | **0** | **412/412** | |

---

## 5. Remaining Failures & Deferred Tests

- **Remaining Failures**: **0** across all 468 executed checks.
- **Deferred Tests (Explicitly Out of Scope for STEP 09.1)**:
  - STEP 09.2: Automatic commission recognition inside SePay settlement transaction, concurrent settlement vs policy swap races, activation toggle enforcement at settlement time.
  - STEP 09.3: Holding-period Release Worker sweeps & concurrency.
  - STEP 09.4: Teacher/Admin Earnings & Policy Management HTTP API endpoints.
  - Live external SePay provider acceptance: remains **NOT VERIFIED**.
