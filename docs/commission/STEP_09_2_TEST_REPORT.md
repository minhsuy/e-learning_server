# STEP 09.2 — Automated Verification & Regression Test Report

> **Phase:** STEP 09.2 — Commission Engine & Payment Lifecycle Integration  
> **Repository:** `D:\e-learning-project\e-learning_server`  
> **Execution Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
> **Database Isolation Guarantee:** Every automated suite ran on newly created ephemeral PostgreSQL 16.11 databases (`tmdemy_step092_*`, `tmdemy_step091_*`, `tmdemy_step072_*`, `tmdemy_step082_*`, `tmdemy_step085_*`) and dropped all 8 temporary databases in `finally`. Local development database `tmdemy` remained **100% untouched** (19 migrations deployed; Migration #20 pending).

---

## 1. Executive Summary of Newly Executed Automated Checks

All counts below are **newly executed** during the final STEP 09.2 orchestrator run ([run_step09_2_isolated_suite.ts](file:///D:/e-learning-project/e-learning_server/scripts/run_step09_2_isolated_suite.ts)) with zero double-counting and zero copied historical counts:

| Category | Suites / Flows | Passed | Failed | Status |
|---|---:|---:|---:|---|
| **STEP 09.2 Commission Engine, Concurrency, Recovery & Financial Dataset** | 1 suite (`1` DB + `10` Integration + `5` Concurrency + `1` Recovery) | **17** | **0** | **PASS** |
| **Migration Upgrade Path (19 -> 20)** | 1 flow (`deploy 19 -> deploy 20 -> status`) | **PASS** | **0** | **PASS** |
| **STEP 09.1 & STEP 09.1.1 Commission Regressions (on 20-Migration Schema)** | 3 suites (`48` + `6` + `17`) | **71** | **0** | **PASS** |
| **Existing Payment, Commerce & Analytics Regressions (on 20-Migration Schema)** | 11 suites | **412** | **0** | **PASS** |
| **GRAND TOTAL (Automated Checks)** | **15 test suites + 2 upgrade flows** | **500** | **0** | **100% PASS** |

---

## 2. Full 19-Row Automated Verification Matrix

| # | Check / Suite | Scope & Isolation | Result | Raw Log Evidence |
|---:|---|---|---|---|
| 1 | `prisma validate` | Schema syntax & relation check (20 models/migrations) | **PASS (`exit=0`)** | Console verified |
| 2 | `tsc --noEmit` | Full TypeScript strict typecheck across entire backend | **PASS (`exit=0`)** | Console verified |
| 3 | `eslint` (STEP 09.2 production `src/` files) | 7 new/modified `src/` commission & payment files | **PASS (`0` errors, `0` warnings)** | Console verified |
| 4 | `test_step09_2_commission_recognition.ts` | Clean 20-migration DB: Groups A–J, Section 25 Dataset (`FA1`), Section 28 Latency | **17 / 17 PASS** | [STEP_09_2_commission_recognition_suite.log](file:///D:/e-learning-project/e-learning_server/docs/commission/logs/STEP_09_2_commission_recognition_suite.log) |
| 5 | Upgrade Migration 19 -> 20 | Deploy 19 migrations -> deploy Migration #20 -> `migrate status` | **PASS (`exit=0`)** | [STEP_09_2_upg19_status_20.log](file:///D:/e-learning-project/e-learning_server/docs/commission/logs/STEP_09_2_upg19_status_20.log) |
| 6 | `test_step09_1_commission_foundation.ts` | Isolated 20-migration DB (17 unit + 23 DB + 8 integration) | **48 / 48 PASS** | [STEP_09_2_reg_test_step09_1_commission_foundation.log](file:///D:/e-learning-project/e-learning_server/docs/commission/logs/STEP_09_2_reg_test_step09_1_commission_foundation.log) |
| 7 | `test_step09_1_upgrade_preservation.ts` | Upgrade 17 -> 20 preservation & zero-mutation check | **6 / 6 PASS** | [STEP_09_2_reg_test_step09_1_upgrade_preservation.log](file:///D:/e-learning-project/e-learning_server/docs/commission/logs/STEP_09_2_reg_test_step09_1_upgrade_preservation.log) |
| 8 | `test_step09_1_1_monetary_hardening.ts` | Isolated 20-migration DB (6 unit + 5 DB + 6 integration) | **17 / 17 PASS** | [STEP_09_2_reg_test_step09_1_1_monetary_hardening.log](file:///D:/e-learning-project/e-learning_server/docs/commission/logs/STEP_09_2_reg_test_step09_1_1_monetary_hardening.log) |
| 9 | `test_step03_sepay_payment_core.ts` | Isolated 20-migration DB | **44 / 44 PASS** | [STEP_09_2_reg_test_step03_sepay_payment_core.log](file:///D:/e-learning-project/e-learning_server/docs/commission/logs/STEP_09_2_reg_test_step03_sepay_payment_core.log) |
| 10 | `test_step04_sepay_webhook.ts` | Isolated 20-migration DB | **53 / 53 PASS** | [STEP_09_2_reg_test_step04_sepay_webhook.log](file:///D:/e-learning-project/e-learning_server/docs/commission/logs/STEP_09_2_reg_test_step04_sepay_webhook.log) |
| 11 | `test_step05_payment_reliability.ts` | Isolated 20-migration DB | **52 / 52 PASS** | [STEP_09_2_reg_test_step05_payment_reliability.log](file:///D:/e-learning-project/e-learning_server/docs/commission/logs/STEP_09_2_reg_test_step05_payment_reliability.log) |
| 12 | `test_order_eligibility.ts` | Isolated 20-migration DB | **29 / 29 PASS** | [STEP_09_2_reg_test_order_eligibility.log](file:///D:/e-learning-project/e-learning_server/docs/commission/logs/STEP_09_2_reg_test_order_eligibility.log) |
| 13 | `test_step07_2_payment_instructions.ts` | Isolated 20-migration DB | **12 / 12 PASS** | [STEP_09_2_reg_test_step07_2_payment_instructions.log](file:///D:/e-learning-project/e-learning_server/docs/commission/logs/STEP_09_2_reg_test_step07_2_payment_instructions.log) |
| 14 | `test_step07_3_acceptance.ts` | Isolated 20-migration DB | **8 / 8 PASS** | [STEP_09_2_reg_test_step07_3_acceptance.log](file:///D:/e-learning-project/e-learning_server/docs/commission/logs/STEP_09_2_reg_test_step07_3_acceptance.log) |
| 15 | `test_step08_1_commerce.ts` | Isolated 20-migration DB | **19 / 19 PASS** | [STEP_09_2_reg_test_step08_1_commerce.log](file:///D:/e-learning-project/e-learning_server/docs/commission/logs/STEP_09_2_reg_test_step08_1_commerce.log) |
| 16 | `test_step08_1_admin_http.ts` | Isolated 20-migration DB | **66 / 66 PASS** | [STEP_09_2_reg_test_step08_1_admin_http.log](file:///D:/e-learning-project/e-learning_server/docs/commission/logs/STEP_09_2_reg_test_step08_1_admin_http.log) |
| 17 | `test_teacher_statistics_suite.ts` | Isolated 20-migration DB | **102 / 102 PASS** | [STEP_09_2_reg_test_teacher_statistics_suite.log](file:///D:/e-learning-project/e-learning_server/docs/commission/logs/STEP_09_2_reg_test_teacher_statistics_suite.log) |
| 18 | `test_step08_2_financial_analytics.ts` | Isolated 20-migration DB | **13 / 13 PASS** | [STEP_09_2_reg_test_step08_2_financial_analytics.log](file:///D:/e-learning-project/e-learning_server/docs/commission/logs/STEP_09_2_reg_test_step08_2_financial_analytics.log) |
| 19 | `test_step08_5_acceptance_reconciliation.ts` | Isolated 20-migration DB | **14 / 14 PASS** | [STEP_09_2_reg_test_step08_5_acceptance_reconciliation.log](file:///D:/e-learning-project/e-learning_server/docs/commission/logs/STEP_09_2_reg_test_step08_5_acceptance_reconciliation.log) |

---

## 3. Detailed Breakdown of STEP 09.2 Test Suite (`17 / 17` PASS)

Executed in [test_step09_2_commission_recognition.ts](file:///D:/e-learning-project/e-learning_server/scripts/test_step09_2_commission_recognition.ts):

- **Group A — Disabled / Pre-Activation Safety (`2` integration checks):**
  - `A1`: No activation history -> SePay settlement succeeds normally, `0` earnings, `0` ledger rows.
  - `A2`: Explicit disabled window -> SePay settlement succeeds normally; no retroactive backfill when activated later.
- **Group B — Three Core Recognition Lifecycle Cases (`3` integration checks):**
  - `B1`: Standard positive holding (`70/30`, `7d`) -> `PENDING` earning + `1` `EARNING_RECOGNIZED` ledger entry (`pendingDelta = +280,000`, `availableDelta = 0`).
  - `B2`: Immediate `0`-day holding (`80/20`, `0d`) -> `AVAILABLE` earning (`releasedAt = settledAt`) + `1` `EARNING_RECOGNIZED` ledger entry (`pendingDelta = 0`, `availableDelta = +160,000`, `0` `EARNING_RELEASED` rows).
  - `B3`: Zero-share floor (`1 VND` @ `70/30`, `7d`) -> `AVAILABLE` earning (`teacherAmount = 0`, `platformAmount = 1`) + `0` ledger entries.
- **Group C — Excluded Business Paths (`1` integration check):**
  - `C1`: Manual bank transfer completion, FREE `0 VND` checkout, over-discount `100%` clamped coupon, underpayment, overpayment, and expired late transfer -> `0` earnings, `0` ledger rows, existing payment/manual-review flows intact.
- **Group D/E/F — Policy Versioning, Ownership Snapshot & Strict Idempotency (`2` integration checks):**
  - `D1`: Policy replacement (`v1 -> v2`) preserves old snapshots immutably; post-recognition course author transfer preserves historical `teacherId`; inactive teacher account still receives earned commission; duplicate webhook replay short-circuits cleanly without duplicates.
  - `F1`: Direct idempotent re-invocation of `recognizeOrderCommissionTx` verifies existing earning + ledger completeness (`ALREADY_RECOGNIZED`) and never swallows conflicting/corrupted state.
- **Group G — Real Two-Connection PostgreSQL `SERIALIZABLE` Concurrency Races (`5` concurrency checks):**
  - `G1`: **Empty-table first activation** racing concurrent SePay settlement -> `commission_config_state` forces deterministic `40001` retry -> fresh post-commit snapshot recognizes earning cleanly (`0` silent misses).
  - `G2`: **4 simultaneous SePay settlements for the SAME course** -> `courses FOR NO KEY UPDATE` eliminates `40P01` lock-upgrade deadlocks -> all 4 commit cleanly with `4` earnings, `4` ledger rows, exact `Course.sold += 4`.
  - `G3`: **Concurrent policy replacement (`v1 -> v2`)** racing SePay settlement -> deterministic serialization; settled earning matches the exact policy covering its committed `recognizedAt`.
  - `G4`: **Concurrent deactivation & reactivation** racing SePay settlements -> zero cross-boundary mismatch between `recognizedAt` and activation window.
  - `G5`: **Concurrent Course author ownership transfer** racing SePay settlement -> `FOR NO KEY UPDATE` serializes cleanly; `TeacherEarning.teacherId` matches the exact `courses.author_id` visible at recognition time.
- **Group H — Failure Recovery (`1` recovery check):**
  - `H1`: Commission enabled with missing active policy -> atomic full rollback (`Order = PENDING`, `0` `PaymentTransaction`, `0` `Enrollment`, `0` `TeacherEarning`, `0` `TeacherLedgerEntry`), durable `PaymentWebhookEvent` preserved with redacted `lastError`; restoring policy + replaying event completes cleanly with `1` earning and `1` ledger entry.
- **Group I — Mid-Transaction Fault Injection (`1` integration check):**
  - `I1`: Injected fault (`NODE_ENV === 'test'`) strictly after `TeacherEarning` insert and before `TeacherLedgerEntry` insert rolls back entire settlement atomically; retry after clearing fault succeeds cleanly.
- **Group J — Migration #20 DB-Level Invariant Triggers (`1` DB check):**
  - `J1`: Verifies `trg_teacher_earnings_require_recognized_ledger` rejects positive `TeacherEarning` commits lacking `EARNING_RECOGNIZED` ledger entry, and hardened `fn_validate_teacher_earning_insert` rejects `recognized_at` outside referenced `CommissionPolicy` interval or inside a disabled `CommissionActivationWindow`.
- **Section 25 — Financial Acceptance Dataset (`1` integration check):**
  - `FA1`: Exact `1,000,001 / 100,000 / 900,001 / 650,000 / 250,001 / 0 VND` conservation, `Pending = 490,000`, `Available = 160,000`, `4` earnings, `3` recognition ledger entries, `0` release ledger entries, and canonical Teacher/Admin commerce analytics preserved (`finTeacher1` sales `1,300,000 VND`).
- **Section 28 — Representative Local Latency Benchmark (Local PostgreSQL 16.11, `n=5` each):**
  - `disabled_avg = 25.88 ms`
  - `enabled_recognition_avg = 28.04 ms` (`+2.16 ms` average local overhead)

---

## 4. Transparent Disclosure of Regression Fixture Adaptations for Migration #20

Because Migration #20 tightened PostgreSQL database invariants (`trg_teacher_earnings_require_recognized_ledger` requires an `EARNING_RECOGNIZED` ledger row before any positive `TeacherEarning` commits, and `fn_validate_teacher_earning_insert` requires `recognized_at` to fall inside the referenced `CommissionPolicy` and an enabled `CommissionActivationWindow`), three existing test fixtures required minor updates to remain valid against the stricter 20-migration schema. **Zero assertions were weakened:**

1. [test_step09_1_commission_foundation.ts](file:///D:/e-learning-project/e-learning_server/scripts/test_step09_1_commission_foundation.ts):
   - Paired valid positive `TeacherEarning` fixture inserts with their matching `EARNING_RECOGNIZED` ledger insert inside the same transaction so they satisfy Migration #20's deferred constraint trigger.
   - Aligned `D3` test timestamps (`2026-11-06T10:00:00.000Z`) inside `policyV1` (`[2026-11-01, 2026-11-10)`) and an enabled activation window so `D3` tests reach their intended duplicate/manual/FK rejections instead of tripping the new policy-window trigger first.
   - Updated `D3`'s invalid-teacher regex to accept Migration #19/#20's earlier `BEFORE INSERT` course-author check (`teacher_id must match the Course author`) alongside the `AFTER INSERT` FK error.
2. [test_step09_1_upgrade_preservation.ts](file:///D:/e-learning-project/e-learning_server/scripts/test_step09_1_upgrade_preservation.ts):
   - Updated expected post-upgrade migration/table count assertions to reflect 20 migrations and the new `commission_config_state` singleton table.
3. [test_step09_1_1_monetary_hardening.ts](file:///D:/e-learning-project/e-learning_server/scripts/test_step09_1_1_monetary_hardening.ts):
   - Seeded an active policy + enabled activation window and paired positive `TeacherEarning` fixture inserts with `EARNING_RECOGNIZED` ledger entries to satisfy Migration #20's deferred trigger.
   - Updated `D5` `releasedAt` from a hardcoded UTC string (`2026-11-27T14:00:00.000Z`) to `new Date(pendingEarning.availableAt.getTime() + 60_000)` so it is always `>= availableAt` regardless of execution wall-clock time.

---

## 5. Honest Operational Gaps / NOT VERIFIED Items

| Item | Status | Reason / Required Owner Action |
|---|---|---|
| `prisma generate` on local machine | **BLOCKED (Windows DLL Lock `EPERM`)** | User-owned running `nodemon` / `prisma studio` processes hold `node_modules/.prisma/client/query_engine-windows.dll.node`. Not terminated without permission. All STEP 09.2 runtime access to `commission_config_state` uses `tx.$queryRaw` so runtime & `tsc --noEmit` succeed cleanly; owner should stop `nodemon` + `prisma studio` and run `npx prisma generate` before deploying Migration #20. |
| Deploying Migration #20 to `tmdemy` | **PENDING (Intentionally Not Executed)** | Local dev DB `tmdemy` remains at 19 migrations (`20261120210000_commission_recognition_coordination_and_invariants` pending). |
| Pre-deployment database backup of `tmdemy` | **NOT INDEPENDENTLY VERIFIED** | Owner must take and verify a PostgreSQL backup before running `prisma migrate deploy`. |
| Commission activation & policy bootstrap on `tmdemy` | **DISABLED / PENDING SEPARATE AUTHORIZATION** | Zero rows in `commission_policies` and `commission_activation_windows` on `tmdemy`. |
| Live SePay sandbox / production bank webhook delivery | **NOT VERIFIED** | Verified strictly with authenticated isolated SePay webhook/worker suites; no live bank transfers were executed. |
