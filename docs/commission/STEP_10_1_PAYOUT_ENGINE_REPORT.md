# TMdemy — PHASE 10 / STEP 10.1: Payout Schema, Ledger Extension & Atomic Payout Engine Report

**Status:** `COMPLETE — ALL STEP 10.1 & CROSS-PHASE REGRESSION CHECKS PASS (538 / 538)`  
**Date:** `2026-11-21`  
**Backend Repository:** `D:\e-learning-project\e-learning_server` (Express 5.1.0, Prisma 6.4.1, PostgreSQL 16.11, TypeScript 5.8.3 strict)  
**Frontend Repository:** `D:\e-learning-project\e-learning` (Strictly read-only — `0` files modified)  
**Migration Deployed:** `#21` (`20261121220000_add_teacher_payouts_and_ledger_extension`) — `prisma migrate status`: `21 migrations found`, `Database schema is up to date!`  
**HTTP Routes Scope:** No public payout HTTP routes mounted in STEP 10.1 (deferred to STEP 10.2).

---

## 1. Executive Summary

STEP 10.1 establishes the database foundation, append-only ledger extension, wallet & reconciliation updates, and transactional Atomic Payout Engine for TMdemy Teacher Withdrawals & Admin Payouts:

1. **Forward Migration `#21`** (`prisma/migrations/20261121220000_add_teacher_payouts_and_ledger_extension/migration.sql`) adds `teacher_payouts`, `teacher_payout_statuses`, extends `teacher_ledger_entry_types` atomically (`payout_requested`, `payout_released`, `payout_paid`), extends `teacher_ledger_entries` with nullable `earning_id` + nullable `payout_id` (composite FK `(payout_id, teacher_id)`), and enforces all lifecycle, evidence, immutability, conservation, and overdraft invariants at the PostgreSQL database level.
2. **Wallet & Reconciliation Services** (`src/services/teacherWallet.service.ts`, `src/services/teacherLedger.service.ts`, `src/services/commissionReconciliation.service.ts`) cleanly lift the STEP 09 `reserved === 0 && paidOut === 0` restriction while enforcing strict non-negative invariants across all four buckets (`pending`, `available`, `reserved`, `paidOut`), exact conservation (`lifetimeRecognizedEarnings === pending + available + reserved + paidOut` and `outstandingLiability === pending + available + reserved`), and cross-table payout-to-ledger reconciliation.
3. **Atomic Payout Engine** (`src/services/teacherPayout.service.ts` + `src/repositories/teacherPayout.repository.ts`) implements `requestTeacherPayoutService`, `cancelTeacherPayoutService`, `approveTeacherPayoutService`, `rejectTeacherPayoutService`, and `markTeacherPayoutPaidService` under `SERIALIZABLE` isolation with per-teacher advisory locking (`pg_advisory_xact_lock(hashtextextended('teacher-wallet:' || teacherId, 0))`).
4. **Full Verification:** `538 / 538` automated checks passed (`0` failures) across **22 suites** spanning STEP 10.1 (including `#20 -> #21` upgrade preservation, 5-way concurrent double-withdrawal defense, and payout ledger corruption detection) and all 19 prior Backend regression suites (`STEP 03` through `STEP 09.6`), executed across 14 isolated ephemeral PostgreSQL 16.11 databases (all cleanly dropped on exit).

---

## 2. Database Schema & Migration `#21` Architecture

### 2.1 `teacher_payouts` (`TeacherPayout`)
- **Primary & Business Keys:** `id` (`UUID` PK), `code` (`VARCHAR(32)` UNIQUE, format `PO-YYYYMMDD-XXXXXX`), composite unique `(id, teacher_id)` for ledger ownership FK.
- **Monetary Fields:** `currency` (`VARCHAR(3)` default `'VND'`, CHECK `= 'VND'`), `amount` (`BIGINT`, CHECK `> 0 AND <= 9999999999` preventing any `DECIMAL(12,2)` overflow in `teacher_ledger_entries`). Configurable minimum withdrawal defaults to `100,000 VND` (`PAYOUT_MIN_AMOUNT_VND`, overrideable via `COMMISSION_MIN_PAYOUT_VND` or service options).
- **Immutable Bank Destination Snapshot:** `bank_name`, `bank_account_number`, `bank_account_holder`, `bank_branch?` — protected against post-creation modification by `trg_teacher_payouts_protect`.
- **Lifecycle Enum (`teacher_payout_statuses`):** `requested`, `approved`, `paid`, `rejected`, `canceled`.
- **External Bank Transfer Evidence (Mandatory for `paid`):**
  - `payment_reference` (`VARCHAR(128)` UNIQUE + case-insensitive trimmed partial unique index `uq_teacher_payouts_payment_reference_norm` on `upper(btrim(payment_reference)) WHERE payment_reference IS NOT NULL`).
  - `payment_proof_url` (`TEXT?`), `paid_at` (`TIMESTAMPTZ(3)?`), `paid_by_admin_id` (`UUID?` FK -> `users(id)` `ON DELETE RESTRICT`).
  - `chk_teacher_payout_paid_evidence`: enforces `status = 'paid' <=> payment_reference IS NOT NULL AND length(btrim(payment_reference)) > 0 AND paid_at IS NOT NULL AND paid_by_admin_id IS NOT NULL`.
- **Review / Rejection / Cancellation Audit Metadata:** `teacher_note`, `admin_note`, `rejection_reason` (CHECK mandatory when `rejected`), `reviewed_at`, `reviewed_by_admin_id`, `canceled_at` (CHECK mandatory when `canceled`), `created_at`, `updated_at`.

### 2.2 `teacher_ledger_entries` Extension (`TeacherLedgerEntry`)
- **Atomic Enum Upgrade:** Swaps `teacher_ledger_entry_types` inside a single migration transaction to add `payout_requested`, `payout_released`, `payout_paid` without triggering PostgreSQL `55P04` (`unsafe use of new value of enum type`), preserving 100% of existing PHASE 09 ledger rows.
- **Nullable Reference XOR:** `earning_id` is now nullable; `payout_id` (`UUID?`) added with index `teacher_ledger_entries_payout_id_idx` and composite ownership FK `FOREIGN KEY ("payout_id", "teacher_id") REFERENCES "teacher_payouts"("id", "teacher_id") ON DELETE RESTRICT`. Enforced mutually exclusive by `chk_teacher_ledger_reference_xor`.
- **Event Conservation & Deterministic Idempotency Keys (`chk_teacher_ledger_step09_event_shapes`):**
  - `payout_requested`: `pending=0, available=-amount, reserved=+amount, paid_out=0`, `idempotency_key = 'payout:' || payout_id || ':requested'`, sum `= 0`.
  - `payout_released`: `pending=0, available=+amount, reserved=-amount, paid_out=0`, `idempotency_key = 'payout:' || payout_id || ':released'`, sum `= 0`.
  - `payout_paid`: `pending=0, available=0, reserved=-amount, paid_out=+amount`, `idempotency_key = 'payout:' || payout_id || ':paid'`, sum `= 0`.
- **Single-Terminal Guarantee:** Partial unique indexes `uq_teacher_ledger_payout_event` and `uq_teacher_ledger_payout_single_terminal` physically prevent duplicate lifecycle entries and forbid a payout from ever having both `payout_released` and `payout_paid`.

### 2.3 Database Triggers Installed in Migration `#21`
| Trigger | Table | Timing | Purpose |
| --- | --- | --- | --- |
| `trg_teacher_payouts_protect` | `teacher_payouts` | `BEFORE UPDATE OR DELETE` | Blocks `DELETE`, locks immutable snapshot columns (`amount`, bank details, `teacher_id`, `code`), enforces strict state machine (`requested -> approved/paid/rejected/canceled`, `approved -> paid/rejected`, terminal states immutable). |
| `trg_teacher_payouts_no_truncate` | `teacher_payouts` | `BEFORE TRUNCATE` | Blocks `TRUNCATE` (`ERRCODE = 42501`). |
| `trg_teacher_payouts_require_requested_ledger` | `teacher_payouts` | `AFTER INSERT` (`DEFERRABLE INITIALLY DEFERRED`) | Prevents committing any `TeacherPayout` without a matching `PAYOUT_REQUESTED` ledger entry. |
| `trg_teacher_payouts_require_paid_ledger` | `teacher_payouts` | `AFTER INSERT OR UPDATE OF status` (`DEFERRABLE INITIALLY DEFERRED`) | Prevents committing `status = 'paid'` without non-empty `payment_reference` and matching `PAYOUT_PAID` ledger entry. |
| `trg_teacher_payouts_require_released_ledger` | `teacher_payouts` | `AFTER INSERT OR UPDATE OF status` (`DEFERRABLE INITIALLY DEFERRED`) | Prevents committing `status IN ('rejected', 'canceled')` without a matching `PAYOUT_RELEASED` ledger entry. |
| `trg_teacher_ledger_validate_insert` (extended) | `teacher_ledger_entries` | `BEFORE INSERT` | Preserves all STEP 09 earning checks + validates payout entry amounts, parent payout status, prior `PAYOUT_REQUESTED` entry, and DB-level non-negative `available_delta` / `reserved_delta` overdraft protection. |

### 2.4 Chosen Concurrency Rule (Documented)
- **Rule:** Teachers are permitted to have multiple concurrent open payouts (`REQUESTED` / `APPROVED`) **strictly bounded by their authoritative ledger-derived `availableBalance`** (rather than an arbitrary single-request cap).
- **Enforcement Mechanism:**
  1. Every payout creation and state transition runs inside a PostgreSQL `SERIALIZABLE` transaction acquiring `pg_advisory_xact_lock(hashtextextended('teacher-wallet:' || teacherId, 0))` (canonical lock order: teacher wallet advisory lock -> payout row `FOR UPDATE`).
  2. Authoritative `availableBalance` is computed inside the lock via `getTeacherWalletBalanceTx(teacherId, tx)`.
  3. Serialization conflicts (`P2034` / PG `40001` / `40P01`) automatically retry with fresh snapshots (up to 12 attempts), guaranteeing that concurrent double-withdrawal attempts see committed reservations and fail deterministically with `400 CommissionValidationError('INSUFFICIENT_AVAILABLE_BALANCE')`.
  4. Backed by DB-level `BEFORE INSERT` available/reserved overdraft checks inside `fn_validate_teacher_ledger_against_earning()`.

---

## 3. Code Changes Inventory

| File | Change Summary |
| --- | --- |
| `prisma/schema.prisma` | Added `ETeacherPayoutStatus`, extended `ETeacherLedgerEntryType`, added `TeacherPayout` model & `User` relations, extended `TeacherLedgerEntry` with nullable `earningId` & `payoutId`. |
| `prisma/migrations/20261121220000_add_teacher_payouts_and_ledger_extension/migration.sql` | Additive forward Migration `#21` with schema, constraints, unique indexes, immutability triggers, deferred payout-ledger triggers, and overdraft checks. |
| `src/models/commission.model.ts` | Added `PAYOUT_MIN_AMOUNT_VND`, `PAYOUT_MAX_AMOUNT_VND`, `TEACHER_WALLET_LOCK_PREFIX`; updated `teacherWalletBalanceSchema`, `teacherLedgerEntrySerializedSchema`, `teacherLedgerQuerySchema`, `strictLedgerEntryTypeSchema`; added Zod input/output schemas for Payout Engine. |
| `src/repositories/teacherPayout.repository.ts` | New pure Functional Repository for `TeacherPayout` locking, CRUD, normalized `paymentReference` lookup, exact SQL aggregates, and bounded reconciliation scans. |
| `src/repositories/commission.repository.ts` | Added `payoutId` to `TEACHER_LEDGER_ENTRY_SELECT` & `queryTeacherLedgerEntries`; updated `aggregatePerTeacherReconciliationBuckets` & `countReconciliationUniverse` to incorporate `teacher_payouts`. |
| `src/services/teacherWallet.service.ts` | Lifted STEP 09 `reserved/paidOut === 0` restriction; enforced non-negative 4-bucket invariants and exact conservation against both `teacher_earnings` and `teacher_payouts`. |
| `src/services/teacherLedger.service.ts` | Serialized `payoutId`, `reservedDelta`, and `paidOutDelta` cleanly without STEP 09 zero-bucket rejection. |
| `src/services/commissionEarningsApi.service.ts` | Exposed `payoutId` and full 5-type `entryType` filter on `getTeacherTransactionsApiService`. |
| `src/services/commissionReconciliation.service.ts` | Added Section 2f reconciling every `TeacherPayout` against `teacher_ledger_entries` and extended Section 4 per-teacher drift checks for `reservedBalance` & `paidOutBalance`. |
| `src/services/commissionDiagnostics.service.ts` | Added structured redacted payout diagnostic events (`payout_requested`, `payout_approved`, `payout_canceled`, `payout_rejected`, `payout_paid`, `payout_transaction_retry`, `payout_retry_exhausted`) without logging bank account numbers. |
| `src/services/teacherPayout.service.ts` | New Atomic Payout Engine (`requestTeacherPayoutService`, `cancelTeacherPayoutService`, `approveTeacherPayoutService`, `rejectTeacherPayoutService`, `markTeacherPayoutPaidService`). |
| `scripts/test_step10_1_payout_engine.ts` | New automated test suite covering `#20 -> #21` upgrade preservation, DB triggers, 5-way concurrent double-withdrawal, all payout lifecycles, `INACTIVE` teacher guard, reconciliation, and payout corruption detection. |
| `scripts/run_step10_1_isolated_suite.ts` | Isolated DB orchestrator executing STEP 10.1 + all 19 Backend regression suites across 14 ephemeral PostgreSQL 16.11 databases. |
| `scripts/test_step09_1_commission_foundation.ts` | Updated test `A2` enum label list to include the approved STEP 10.1 `teacher_ledger_entry_types` values (`payout_requested`, `payout_released`, `payout_paid`). |

---

## 4. Verification & Test Evidence

### 4.1 Static Quality & Migration Gates
- `npx prisma validate`: **PASS (`exit=0`)**
- `npx tsc --noEmit`: **PASS (`exit=0`, `0` errors)**
- `npx eslint` (all 9 modified/created Commission & Payout `src/` files): **PASS (`exit=0`, `0` errors, `0` warnings)**
- `npx prisma migrate deploy` (local `tmdemy`): **PASS (`exit=0`, `20261121220000_add_teacher_payouts_and_ledger_extension` applied cleanly with `0` data mutation)**
- `npx prisma migrate status`: **PASS (`exit=0`, `21 migrations found`, `Database schema is up to date!`)**

### 4.2 STEP 10.1 Automated Suites & Full Cross-Phase Regression Matrix
All 22 suites executed on 14 isolated ephemeral PostgreSQL 16.11 databases (dropped on exit); raw logs persisted under `docs/commission/logs/STEP_10_1_*.log`:

| Suite | Passed | Failed | Raw Log |
| --- | ---: | ---: | --- |
| STEP 10.1 Migration `#20 -> #21` Upgrade Preservation (SHA-256 bit-for-bit identical, `0` data loss) | 1 | 0 | `logs/STEP_10_1_upg20_verify_21.log` |
| STEP 10.1 Atomic Payout Engine (DB triggers, 5x200k vs 300k concurrency race, CANCELED/APPROVED/REJECTED/PAID lifecycles, duplicate `paymentReference` 409, INACTIVE teacher 403, mixed reconciliation) | 7 | 0 | `logs/STEP_10_1_payout_engine.log` |
| STEP 10.1 Payout Corruption Reconciliation (detects missing `PAYOUT_PAID` / `PAYOUT_RELEASED`, tampered `reserved_delta`, `10` anomalies, `590,000 VND` absolute drift) | 1 | 0 | `logs/STEP_10_1_payout_corruption.log` |
| STEP 09.6 Final E2E Acceptance | 5 | 0 | `logs/STEP_10_1_reg_test_step09_6_final_acceptance.log` |
| STEP 09.4 Teacher & Admin Earnings APIs | 7 | 0 | `logs/STEP_10_1_reg_test_step09_4_earnings_apis.log` |
| STEP 09.3 Ledger, Wallet & Release Worker | 15 | 0 | `logs/STEP_10_1_reg_test_step09_3_ledger_wallet_release.log` |
| STEP 09.3 Corruption Reconciliation | 2 | 0 | `logs/STEP_10_1_reg_test_step09_3_corruption.log` |
| STEP 09.2 Commission Recognition & Settlement | 17 | 0 | `logs/STEP_10_1_reg_test_step09_2_commission_recognition.log` |
| STEP 09.1 Commission Foundation | 48 | 0 | `logs/STEP_10_1_reg_test_step09_1_commission_foundation.log` |
| STEP 09.1 Upgrade Preservation (`#17 -> #21`) | 6 | 0 | `logs/STEP_10_1_reg_test_step09_1_upgrade_preservation.log` |
| STEP 09.1.1 Monetary Hardening | 17 | 0 | `logs/STEP_10_1_reg_test_step09_1_1_monetary_hardening.log` |
| STEP 08.5 Acceptance & Reconciliation | 14 | 0 | `logs/STEP_10_1_reg_test_step08_5_acceptance_reconciliation.log` |
| STEP 08.2 Financial Analytics | 13 | 0 | `logs/STEP_10_1_reg_test_step08_2_financial_analytics.log` |
| STEP 08.1 Admin HTTP | 66 | 0 | `logs/STEP_10_1_reg_test_step08_1_admin_http.log` |
| STEP 08.1 Commerce | 19 | 0 | `logs/STEP_10_1_reg_test_step08_1_commerce.log` |
| STEP 07.3 Acceptance | 8 | 0 | `logs/STEP_10_1_reg_test_step07_3_acceptance.log` |
| STEP 07.2 Payment Instructions | 12 | 0 | `logs/STEP_10_1_reg_test_step07_2_payment_instructions.log` |
| Order Eligibility | 29 | 0 | `logs/STEP_10_1_reg_test_order_eligibility.log` |
| STEP 05 Payment Reliability | 52 | 0 | `logs/STEP_10_1_reg_test_step05_payment_reliability.log` |
| STEP 04 SePay Webhook | 53 | 0 | `logs/STEP_10_1_reg_test_step04_sepay_webhook.log` |
| STEP 03 SePay Payment Core | 44 | 0 | `logs/STEP_10_1_reg_test_step03_sepay_payment_core.log` |
| Teacher Statistics Suite | 102 | 0 | `logs/STEP_10_1_reg_test_teacher_statistics_suite.log` |
| **TOTAL (22 Suites)** | **538** | **0** | **`100% PASS`** |

---

## 5. Next Step Readiness (STEP 10.2)
All database foundations, ledger invariants, wallet derivations, reconciliation checks, and atomic payout engine primitives are verified and ready for **STEP 10.2 (Teacher & Admin Payout HTTP APIs, Validators, Controllers, and API Contract Documentation)**.
