# STEP 09.1 — Comprehensive Implementation Report: Commission Policy & Earnings Database Foundation

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Workspace:** `D:\e-learning-project\e-learning_server`  
**Status:** **STEP 09.1 FOUNDATION COMPLETE — STEP 09.2 BLOCKED BY DOCUMENTED INTEGRATION ISSUE**  
*(All 28 STEP 09.1 database-foundation acceptance criteria met with 468/468 automated checks passing; STEP 09.2 settlement integration is explicitly gated on resolving the proven Section 10 fractional-VND checkout compatibility issue before activating same-transaction recognition.)*

---

## 1. Executive Summary

STEP 09.1 implemented and verified the complete PostgreSQL/Prisma database foundation for TMdemy's Teacher Commission & Earnings subsystem following the refined STEP 09.0.1 architecture. Four new Prisma models (`CommissionActivationWindow`, `CommissionPolicy`, `TeacherEarning`, `TeacherLedgerEntry`), four strict STEP 09 enums, an additive SQL migration (`20261120194500_add_commission_foundation`) containing 20 `CHECK` constraints, 3 partial unique indexes, 10 foreign keys (including composite ownership FK `(earning_id, teacher_id)`), and 10 integrity/immutability triggers were created and verified on isolated local PostgreSQL databases. Pure exact commission arithmetic, whole-VND decimal-string serialization, a minimal Functional Repository, a safe idempotent v1 policy bootstrap, and shared/exclusive advisory locking were implemented without altering existing payment settlement or commerce API contracts.

All **468/468** newly executed checks passed (56 new STEP 09.1 checks + 412 existing payment and analytics regression checks on 18-migration isolated databases). The shared development database `tmdemy` remained untouched. Per Section 10, an isolated end-to-end proof confirmed a concrete **STEP 09.2 integration blocker**: valid existing SePay orders with fractional `Order.amount` and compensating fractional `Order.discount` can produce an integer `Order.total`, settle via SePay, and then fail `chk_teacher_earning_whole_vnd`.

---

## 2. Scope

- **In Scope (Completed)**: 4 Prisma models & enums, required relation backfields on existing models, additive migration SQL, DB constraints & triggers, fractional-VND compatibility audit & isolated test, pure exact calculator, whole-VND serialization utility, minimal Functional Repository, safe idempotent v1 policy bootstrap + CLI, shared/exclusive canonical advisory locking, isolated clean/upgrade/regression test suites, and 6 mandatory Markdown reports.
- **Strictly Out of Scope (Preserved Untouched)**: No SePay settlement integration (`payment.service.ts` untouched), no manual order commission (`order.service.ts` untouched), no Commission HTTP routes/controllers, no Release Worker, no `TeacherWallet`/`TeacherPayout`, no historical backfill, no production activation, no Frontend edits, and no `tmdemy` dev DB deployment.

---

## 3. Refined Architecture Baseline

Implements the STEP 09.0.1 refined baseline requested for STEP 09.1: `7000/3000` BPS (`10000` total), `Order.total` post-discount commission base, whole-integer `VND`, teacher share floored (`FLOOR`), platform receives exact remainder, SePay-only eligibility, manual & free orders excluded, forward-only activation (`CommissionActivationWindow`), zero historical backfill, `0..30` integer holding days (default `7`), append-only ledger-derived balances, no writable `TeacherWallet`, no refund/payout models or enum values. *(Recorded as requested STEP 09.1 implementation baseline; does not authorize production activation.)*

---

## 4. Actual Source Findings

Full details in `docs/commission/STEP_09_1_SOURCE_AUDIT.md`. Key findings:
- Pre-step baseline had exactly **17** migrations and **0** pre-existing commission tables/services.
- Existing `EOrderStatus` has no `@@map` (PostgreSQL type `"EOrderStatus"`, label `'completed'`), while `EPaymentMethod` maps to `"payment_methods"` (`'sepay_bank_transfer'`) and `EPaymentTransactionStatus` maps to `"payment_transaction_statuses"` (`'success'`).
- Existing `Course.price` (`isFloat({ min: 0 })`), `Coupon.value` (`isFloat({ min: 1 })`), and `sepayOrder.service.ts:55` (`if (!total.isInteger())`) allow fractional `Order.amount` and `Order.discount` whenever their difference `total` is an integer.

---

## 5. Implemented Functionality

1. **Database Schema & Additive Migration**: 4 models, 4 enums, relation backfields, 20 `CHECK` constraints, 3 partial unique indexes, 10 FKs, 6 trigger functions / 10 triggers.
2. **Domain Models & Typed Errors**: `src/models/commission.model.ts` (`CommissionValidationError`, `CommissionConfigurationError`, `CommissionIntegrityError`, Zod schemas).
3. **Exact Commission Arithmetic**: `src/utils/commissionCalculator.ts` (`calculateCommissionSplit`, `validateOrderMonetaryInvariants`).
4. **Exact Whole-VND Serialization**: `src/utils/commissionMoney.ts` (`parseWholeVndBigInt`, `parseSignedWholeVndBigInt`, `formatWholeVndString`, `formatSignedVndDeltaString`, `wholeVndBigIntToDecimal`).
5. **Minimal Functional Repository**: `src/repositories/commission.repository.ts` (pure async functions, append/read-only ledger, canonical shared/exclusive policy locking).
6. **Concurrency Lock Primitive**: `lockPaymentKeyShared` added to `src/repositories/payment.repository.ts`.
7. **Safe Idempotent Policy Bootstrap**: `src/services/commissionBootstrap.service.ts` + fail-closed CLI `scripts/bootstrap_commission_policy_v1.ts`.
8. **Isolated Verification Harnesses**: Clean foundation suite, 17->18 upgrade preservation suite, and 5-stage master isolated orchestrator.

---

## 6. Files Created

| File Path | Purpose |
|---|---|
| `prisma/migrations/20261120194500_add_commission_foundation/migration.sql` | Additive STEP 09.1 DDL, indexes, FKs, CHECKs, and triggers |
| `src/models/commission.model.ts` | Zod domain schemas, constants, and typed domain errors |
| `src/utils/commissionMoney.ts` | Pure whole-VND parsing & canonical decimal-string serialization |
| `src/utils/commissionCalculator.ts` | Pure exact `BigInt`/`Decimal` commission calculator & order invariant checker |
| `src/repositories/commission.repository.ts` | Minimal Functional Repository (read/create + append-only ledger + policy locks) |
| `src/services/commissionBootstrap.service.ts` | Safe, explicit, idempotent v1 policy bootstrap service |
| `scripts/bootstrap_commission_policy_v1.ts` | Fail-closed CLI bootstrap wrapper (`--confirm-db` + admin verification) |
| `scripts/test_step09_1_commission_foundation.ts` | Isolated Groups A–H foundation & direct SQL constraint/trigger test suite |
| `scripts/test_step09_1_upgrade_preservation.ts` | Isolated 17->18 upgrade SHA-256 & analytics preservation verifier |
| `scripts/run_step09_1_isolated_suite.ts` | Master 5-stage isolated DB orchestrator (clean, CLI, upgrade, 11 regressions) |
| `docs/commission/STEP_09_1_SOURCE_AUDIT.md` | Pre-implementation source & fractional-VND compatibility audit |
| `docs/commission/STEP_09_1_DATABASE_IMPLEMENTATION.md` | Implemented schema, ER diagram, constraints, indexes, and hardening notes |
| `docs/commission/STEP_09_1_MIGRATION_REPORT.md` | Migration SQL inventory, isolated DB runs, SHA-256 proof, deployment & rollback |
| `docs/commission/STEP_09_1_FINANCIAL_INTEGRITY_REPORT.md` | Exact math, zero-share, triggers, DB-vs-app matrix, DBA limits, concurrency |
| `docs/commission/STEP_09_1_TEST_REPORT.md` | Exact executed test counts, commands, exit codes, and regression matrix |
| `docs/commission/STEP_09_1_IMPLEMENTATION_REPORT.md` | This comprehensive 25-section implementation report |
| `docs/commission/logs/STEP_09_1_*.log` | Raw execution logs for every isolated migration, test, and regression run |

---

## 7. Files Modified

| File Path | Summary of Changes |
|---|---|
| `prisma/schema.prisma` | Added 4 enums, 4 models, and Prisma relation backfields on `User`, `Course`, `Order`, `PaymentTransaction` (0 physical columns altered on existing tables) |
| `src/repositories/payment.repository.ts` | Added `lockPaymentKeyShared(key, tx)` using identical `hashtextextended(${key}, 0)` derivation (`lockPaymentKey` untouched) |

---

## 8. Prisma Models and Relationships

- `CommissionActivationWindow` (`commission_activation_windows`): `changedBy -> User (Restrict)`.
- `CommissionPolicy` (`commission_policies`): `createdBy -> User (Restrict)`, `earnings -> TeacherEarning[]`.
- `TeacherEarning` (`teacher_earnings`): `order -> Order (Restrict, UNIQUE)`, `paymentTransaction -> PaymentTransaction (Restrict, UNIQUE)`, `teacher -> User (Restrict)`, `course -> Course? (SetNull)`, `commissionPolicy -> CommissionPolicy (Restrict)`, `@@unique([id, teacherId])`, `ledgerEntries -> TeacherLedgerEntry[]`.
- `TeacherLedgerEntry` (`teacher_ledger_entries`): `teacher -> User (Restrict)`, `earning -> TeacherEarning([id, teacherId], Restrict)`, `createdBy -> User? (Restrict)`.
- Full ER diagram and field specifications in `docs/commission/STEP_09_1_DATABASE_IMPLEMENTATION.md`.

---

## 9. Migration Details

- Created: `prisma/migrations/20261120194500_add_commission_foundation/migration.sql` (29,822 bytes).
- Total repository migrations: **18** (17 baseline + 1 STEP 09.1 additive migration).
- Verified both **clean install (0 -> 18)** on `tmdemy_step091_test_4987000e755a` and **upgrade (17 -> 18)** on `tmdemy_step091_upg_3613c4e76af7`.
- Shared development database `tmdemy`: **NOT DEPLOYED** (1 pending migration verified via `prisma migrate status`).

---

## 10. PostgreSQL Constraints

- **3 Partial Unique Indexes**: `uq_commission_policies_single_active`, `uq_commission_activation_single_current`, `uq_teacher_ledger_earning_event`.
- **20 CHECK Constraints**: Monetary formula (`FLOOR((commission_base * teacher_rate_bps) / 10000::numeric)`), conservation (`platform_amount = commission_base - teacher_amount`), whole-VND (`TRUNC`), `currency = 'VND'`, BPS sum `= 10000`, holding period `0..30`, 3-case earning lifecycle (including zero-share), and strict STEP 09 ledger shapes (`reserved_delta = 0 AND paid_out_delta = 0`).
- **Composite Ownership FK**: `teacher_ledger_entries(earning_id, teacher_id) -> teacher_earnings(id, teacher_id)`.

---

## 11. PostgreSQL Triggers

10 enabled triggers (`tgenabled = 'O'`) across 6 PL/pgSQL functions (zero external Postgres extensions):
- `trg_commission_activation_windows_protect` & `trg_commission_activation_windows_no_truncate`
- `trg_commission_policies_protect` & `trg_commission_policies_no_truncate`
- `trg_teacher_earnings_validate_insert`, `trg_teacher_earnings_protect_snapshot`, & `trg_teacher_earnings_no_truncate`
- `trg_teacher_ledger_entries_no_update_delete`, `trg_teacher_ledger_entries_no_truncate`, & `trg_teacher_ledger_validate_insert`

---

## 12. Exact Commission Arithmetic

`calculateCommissionSplit` (`src/utils/commissionCalculator.ts`) computes exact `BigInt` floor division `(base * teacherRateBps) / 10000n` and remainder `base - teacherAmount`, returning `Prisma.Decimal`, exact `bigint`, and serialized whole-VND strings, with strict typed validation (`CommissionValidationError`) and defensive conservation assertions (`CommissionIntegrityError`). Verified across all 9 mandatory table cases, negative/invalid inputs, and 2,500+ deterministic bounded pairs.

---

## 13. Monetary Serialization

`src/utils/commissionMoney.ts` formats non-negative amounts (`formatWholeVndString`) and signed ledger deltas (`formatSignedVndDeltaString`) as plain whole-VND decimal strings (`"0"`, `"400000"`, `"-280000"`, `"90071992547409930000"`), rejecting fractional VND, scientific notation, unsafe JS numbers, and raw `BigInt` JSON serialization while leaving existing commerce endpoints untouched.

---

## 14. Repository Foundation

`src/repositories/commission.repository.ts` implements pure exported async functions using the `src/config/prisma.ts` singleton and explicit `PrismaTransactionClient` propagation (`tx` required on all multi-record writes). Ledger methods are strictly append/read-only (`appendTeacherLedgerEntry`, `findTeacherLedgerEntriesByEarning`, `findTeacherLedgerEntriesByTeacher`); no update, delete, or wallet balance overwrite functions exist.

---

## 15. Initial Policy Bootstrap

`bootstrapInitialCommissionPolicyService` (`src/services/commissionBootstrap.service.ts`) and `scripts/bootstrap_commission_policy_v1.ts` create v1 (`TMdemy Standard Commission`, `7000/3000`, `7` days) using a verified persisted `ACTIVE` `ADMIN` actor under `lockCommissionPolicyExclusive(tx)`, detect conflicting existing v1 or active policies (`CommissionConfigurationError`), stay idempotent (`ALREADY_EXISTS`), never hardcode any Admin UUID, and never activate `CommissionActivationWindow` (`commissionActivated: false`). Executed exclusively against isolated test databases.

---

## 16. Transaction and Locking Foundation

- `lockPaymentKey` (exclusive) and `lockPaymentKeyShared` (shared) in `src/repositories/payment.repository.ts` share the exact canonical `hashtextextended(${key}, 0)` hash derivation.
- `lockCommissionPolicyShared` and `lockCommissionPolicyExclusive` delegate to `'commission:global-policy'`.
- Verified shared compatibility, exclusive blocking, commit/rollback automatic release, `runPaymentTransaction` compatibility, and empirically documented PostgreSQL 16.11 `SERIALIZABLE` snapshot behavior in Test `H7` (`seenByA = v4, seenByC = v4`, proving an in-transaction advisory lock inside `SERIALIZABLE` does NOT refresh a snapshot established at statement start — STEP 09.2/09.4 must handle concurrent policy swaps via `P2034` retry or pre-snapshot coordination).

---

## 17. Database Safety Verification

- Every mutation test verified `SELECT current_database()` against strict isolated DB regexes (`/^tmdemy_step091_test_[a-f0-9]{12}$/` and `/^tmdemy_step091_upg_[a-f0-9]{12}$/`) and failed closed otherwise.
- 6 isolated test DBs created and cleanly dropped after verification.
- Shared dev DB `tmdemy` verified untouched via `prisma migrate status`.
- Zero real SePay calls, zero bank transfers, zero `prisma migrate reset`, zero historical backfill.

---

## 18. Existing Data Preservation

On isolated upgrade DB `tmdemy_step091_upg_3613c4e76af7` (17 -> 18 migrations):
- All seeded `User`, `Course`, `Coupon`, `Order`, `Enrollment`, `PaymentTransaction`, and `PaymentWebhookEvent` rows preserved identically (`tablesSha256 = 11566d4d4046fdeee0fff172ede292c8d514bb8022b0ac576e82edb24a677219`).
- All Admin & Teacher Analytics outputs preserved identically (`analyticsSha256 = 8be5ccb544bf100f14bc564482610b81257da5d06cf7cccc963ddf42505fe59b`).
- Zero automatic `CommissionActivationWindow`, `CommissionPolicy`, `TeacherEarning`, or `TeacherLedgerEntry` rows generated.

---

## 19. Actual Automated Test Results

- **Unit Tests**: **17/17 PASS**
- **DB Constraints, Triggers & Introspection**: **23/23 PASS**
- **Integration Scenarios (Foundation H + Upgrade 17->18 + CLI Bootstrap)**: **16/16 PASS**
- **Existing Payment & Analytics Regressions (11 suites)**: **412/412 PASS**
- **Total**: **468/468 PASS**, **0 FAILED**, **0 BLOCKED**. Full breakdown in `docs/commission/STEP_09_1_TEST_REPORT.md`.

---

## 20. Existing Payment Regression Status

All 11 existing suites (`test_step03_sepay_payment_core`, `test_step04_sepay_webhook`, `test_step05_payment_reliability`, `test_order_eligibility`, `test_step07_2_payment_instructions`, `test_step07_3_acceptance`, `test_step08_1_commerce`, `test_step08_1_admin_http`, `test_teacher_statistics_suite`, `test_step08_2_financial_analytics`, `test_step08_5_acceptance_reconciliation`) passed **412/412** (`exit=0`) on fresh 18-migration isolated databases, proving zero regression from the new schema, FKs, or triggers.

---

## 21. API Documentation Status

- `api/commission/PROPOSED_TEACHER_COMMISSION_EARNINGS_API.md` remains **PROPOSED CONTRACT — NOT IMPLEMENTED** and stays fully aligned with the implemented STEP 09.1 schema and whole-VND decimal-string serialization contract (no contract edits required).
- **Zero** new Commission HTTP endpoints were mounted in Express.
- **Zero** existing stable Commerce/Analytics API contracts were modified.
- Frontend (`D:\e-learning-project\e-learning`) remains strictly read-only; synchronization is not required until STEP 09.4+.

---

## 22. Known Limitations

1. **DBA / Superuser Privilege Boundary**: PostgreSQL triggers cannot prevent a superuser or table owner from running `ALTER TABLE ... DISABLE TRIGGER`. Production must separate migration-owner and non-superuser application runtime DB roles.
2. **Windows Local `prisma generate` DLL Lock**: Running local `nodemon`/`prisma studio` processes hold `query_engine-windows.dll.node` open on Windows; `prisma generate` must be run with Node processes stopped during deployment.
3. **`SERIALIZABLE` Advisory Lock Snapshot Behavior**: Measured in Test `H7` — acquiring `pg_advisory_xact_lock_shared` inside a `SERIALIZABLE` transaction does not refresh an already-taken snapshot; STEP 09.2/09.4 must account for this explicitly.
4. **Live SePay Provider Acceptance**: Remains **NOT VERIFIED** (out of scope for STEP 09.1).

---

## 23. Fractional-VND Compatibility Assessment

**Confirmed STEP 09.2 Integration Blocker (Proven in Isolated Test `H3`)**:
- While integer-price courses with fractional percentage coupons (e.g., `100,001 VND` with `10%` -> `total = 90,000.90`) are already blocked at checkout by `sepayOrder.service.ts:55` (`!total.isInteger()`), existing validation (`Course.price Decimal(12,2)` / `isFloat({ min: 0 })` and `Coupon.value Decimal(12,2)` / `isFloat({ min: 1 })`) allows fractional course prices and compensating fractional discounts (e.g., `amount = 100,000.50`, `discount = 10,000.50`, `total = 90,000.00`).
- Such orders **pass `createSepayOrderService`** and **settle successfully via `processSepayPayment`**, but are **rejected by `chk_teacher_earning_whole_vnd` (`23514`)** and `validateOrderMonetaryInvariants`.
- Integrating STEP 09.2 without first normalizing SePay checkout monetary validation would cause legitimate settled SePay webhooks to roll back inside the `Serializable` settlement transaction.
- **Recommended Pre-STEP-09.2 Fix (Awaiting Owner Approval)**: Enforce `amount.isInteger() && discount.isInteger() && total.isInteger()` in `sepayOrder.service.ts` (plus owner decision on whole-VND validation for `Course.price` / `Coupon.value` and percentage coupon rounding) after verifying zero fractional prices in existing catalog data.

---

## 24. Deferred STEP 09.2 Work

- Pre-STEP-09.2 fractional-VND checkout normalization (owner approval required).
- Integrating commission recognition into SePay settlement (`payment.service.ts`) inside the same `Serializable` transaction with proper concurrent policy-swap handling.
- Activation-window gating at settlement time (settlement-based eligibility for pre-activation pending orders settled post-activation).
- Holding-period Release Worker (STEP 09.3) and Teacher/Admin HTTP APIs (STEP 09.4).

---

## 25. Readiness for STEP 09.2

- **Database Foundation Readiness**: **100% COMPLETE & VERIFIED** (all 28 STEP 09.1 acceptance criteria satisfied, 468/468 automated checks passing).
- **STEP 09.2 Settlement Integration Readiness**: **BLOCKED** pending owner review and resolution of (1) the proven Section 10 fractional-VND checkout compatibility issue and (2) explicit authorization to deploy `20261120194500_add_commission_foundation` to target environments.
