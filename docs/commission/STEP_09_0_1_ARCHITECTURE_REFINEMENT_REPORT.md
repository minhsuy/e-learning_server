# STEP 09.0.1 — Commission Architecture Refinement & Financial Safety Review Report

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Status:** **ARCHITECTURE REFINED — READY FOR OWNER APPROVAL**  
**Implementation Status:** **NOT STARTED** *(Zero Production Code, Schema, Migration, or Financial Database Changes)*  
**Primary Backend:** `D:\e-learning-project\e-learning_server`  
**Frontend Reference (Read-Only):** `D:\e-learning-project\e-learning`

---

## 1. Executive Summary

A comprehensive 15-finding financial systems, PostgreSQL integrity, concurrency, security, and API-contract review was executed against the STEP 09.0 Teacher Commission & Earnings design. All **15/15 findings** (5 CRITICAL, 8 HIGH, 2 MEDIUM) have been completely resolved and synchronized across all 10 architecture & proposed API documents plus the consolidated decision register (`STEP_09_0_1_FINAL_POLICY_DECISIONS.md`). No production code, Prisma schema, migration, or database record was modified.

---

## 2. Existing STEP 09.0 Baseline

Accepted core foundation preserved without unnecessary redesign:
- Versioned global `CommissionPolicy`
- Immutable 1:1 `TeacherEarning` snapshot per eligible Order
- Append-only multi-bucket `TeacherLedgerEntry`
- Ledger-derived balances (no independent writable `TeacherWallet` in STEP 09)
- Same `Serializable` database transaction (`runPaymentTransaction`) for eligible Order settlement and commission recognition
- Payout implementation deferred to STEP 10

---

## 3. Master Resolution Matrix — All 15 Architecture Findings

| Finding | Severity | Previous Design | Revised Design | Affected Documents | Status |
|---|---|---|---|---|---|
| **F01: Holding Period Range** | MEDIUM | Business Rules stated `0–30d`, while DB `CHECK` & Admin API allowed `0–90d`. | Standardized strictly to integer **`0–30` days** (default `7` days) across Business Rules, DB `CHECK`, pseudocode, API validation, and boundary tests (`-1, 0, 7, 30, 31, 7.5`). | Business Rules, DB Design, Engine, API, Test Strategy, Decisions | **RESOLVED** |
| **F02: Zero Teacher Share vs Non-Noop Ledger** | HIGH | `Order.total = 1 VND` at `7000 bps` yielded `teacherAmount = 0`, yet pseudocode inserted a zero-delta ledger row rejected by non-noop `CHECK`. | Positive orders with `teacherAmount = 0` still create `TeacherEarning` (preserving `platformAmount`), finalize immediately as `AVAILABLE` (`availableAt = releasedAt = recognizedAt`), emit **0 ledger rows**, and are explicitly exempted in reconciliation. | Business Rules, DB Design, Engine, Ledger, Test Strategy, Decisions | **RESOLVED** |
| **F03: DB-Enforced Immutability** | HIGH | Relied only on `CHECK`s/unique indexes; policy rows described as fully immutable despite `status`/`effectiveUntil` updates. | Added PostgreSQL `BEFORE UPDATE/DELETE/TRUNCATE` triggers on `teacher_ledger_entries`, snapshot-protection trigger on `teacher_earnings`, lifecycle-bounded trigger on `commission_policies`, field-level mutation matrix, and honest DBA-superuser caveat + runtime DB role guidance. | DB Design, Ledger, Security, Test Strategy, Decisions | **RESOLVED** |
| **F04: Strengthened Monetary Formula `CHECK`s** | CRITICAL | Checked `teacher + platform = base` only; did not enforce `gross - discount = base`, `FLOOR(base * bps / 10000)`, currency `'VND'`, or lifecycle timestamp consistency. | Audited `sepayOrder.service.ts:50-55` (reported fractional-discount edge case); added SQL `CHECK`s enforcing `gross - discount = base`, `discount <= gross`, `currency = 'VND'`, whole-VND `TRUNC`, exact `FLOOR((commission_base * teacher_rate_bps) / 10000::numeric)`, and 3-case lifecycle consistency. | Source Audit, Business Rules, DB Design, Engine, Test Strategy | **RESOLVED** |
| **F05: Ledger Ownership & Event-Shape Integrity** | CRITICAL | Single-column `earningId` FK allowed crediting Teacher B from Teacher A's earning; different `idempotencyKey` could duplicate events; unused STEP 10/refund enums & `payoutId` were pre-exposed. | Added `UNIQUE(id, teacher_id)` + composite FK `(earning_id, teacher_id)` on `teacher_ledger_entries`, partial `UNIQUE(earning_id, entry_type)`, strict STEP 09 enum scope (`EARNING_RECOGNIZED`, `EARNING_RELEASED` only; deferred `payoutId` & payout/reversal enums to STEP 10/Refund), event-shape `CHECK`s, and cross-table `BEFORE INSERT` validation trigger. | DB Design, Ledger, Security, Test Strategy, Roadmap | **RESOLVED** |
| **F06: Manual Order Commission Abuse (Threat T3)** | CRITICAL | Allowed manual orders (`PUT /api/orders/:id`) by default, exposing Teacher self-approval fake-commission abuse. | Recommended **SePay-only MVP eligibility** (`SEPAY_BANK_TRANSFER` + `SUCCESS` `PaymentTransaction`). Both Teacher-approved & Admin-approved manual orders excluded in MVP (still work in commerce & sales analytics). Documented strict future Admin-verified evidence design. | Source Audit, Business Rules, DB Design, Engine, Security, API, Test Strategy, Decisions | **RESOLVED** |
| **F07: Global Activation vs Policy Version Timestamps** | CRITICAL | Used `activePolicy.effectiveFrom` for both global feature activation and policy version start (resetting activation when Policy v2 deployed). | Separated all 7 timestamps (`commissionActivationAt`, `policy.effectiveFrom/Until`, `settledAt`, `Order.paidAt`, `recognizedAt`, `availableAt`) and introduced minimal durable `CommissionActivationWindow` (`commission_activation_windows`) table (no multi-instance `.env` drift). | Source Audit, Business Rules, DB Design, Engine, Test Strategy, Decisions | **RESOLVED** |
| **F08: Policy Activation vs Settlement Concurrency** | HIGH | Relied solely on `Serializable` snapshot order without explicit business serialization between policy swap and settlement; raw SQL risked enum casing mismatches. | Adopted **`pg_advisory_xact_lock_shared('commission-policy:global')`** in settlement vs exclusive **`pg_advisory_xact_lock('commission-policy:global')`** in Admin policy swap + half-open `[effectiveFrom, effectiveUntil)` + strict lowercase mapped PG enum literals (`'active'`, `'superseded'`, `'pending'`, `'available'`). | DB Design, Engine, Test Strategy, Decisions | **RESOLVED** |
| **F09: Feature Activation Failure Semantics** | CRITICAL | Prose required fail-fast when enabled without policy, but pseudocode silently returned `skippedReason` for both disabled and misconfigured states. | Defined 3 explicit states: State A (disabled -> skip cleanly), State B (enabled + valid policy -> atomic commit), State C (enabled + missing/invalid policy -> throw `CommissionConfigurationError`, rollback, rely on durable `PaymentWebhookEvent` inbox retries & diagnostics; explicitly noted rollback does not reverse external bank transfer). Added activation preflight check. | Business Rules, Engine, Security, Test Strategy, Decisions | **RESOLVED** |
| **F10: Immutable Recognition Evidence & Tx Ordering** | HIGH | `TeacherEarning` lacked `paymentTransactionId` FK & policy/course snapshots; sequence diagram wrote `PaymentTransaction (SUCCESS)` *after* commission recognition. | Added `paymentTransactionId` (`@unique`, `Restrict`), `completionSource`, `paymentMethodSnapshot`, `commissionPolicyVersion`, `holdingPeriodDaysSnapshot`, `originalCourseId`, `courseTitleSnapshot`; reordered settlement tx to persist `PaymentTransaction (SUCCESS)` *before* `recognizeOrderCommissionTx`; verified `fulfillPaymentEnrollment` is DB-only. | Source Audit, DB Design, Engine, API, Test Strategy | **RESOLVED** |
| **F11: Historically Accurate Reconciliation** | CRITICAL | Naively checked `COMPLETED` + `total > 0` + current `Course.authorId`, causing false positives on manual orders, disabled windows, legacy orders, and zero-share earnings. | Designed shared `evaluateHistoricalCommissionEligibility` classifying 6 explicit outcomes (`RECOGNIZED_VALID`, `CONFIRMED_MISSING_EARNING`, `CONFIRMED_INELIGIBLE`, `INTENTIONALLY_EXCLUDED_FEATURE_DISABLED`, `INSUFFICIENT_HISTORICAL_EVIDENCE`, `INVALID_EARNING`) + zero-share exemption. | Ledger, API, Test Strategy, Roadmap | **RESOLVED** |
| **F12: Ledger Conservation & Future Reversal Boundaries** | HIGH | Mixed STEP 09 enforceable identities with future partial-reversal formulas that break `SUM(PENDING earning) = pendingBalance`. | Separated STEP 09 enforceable identity (`lifetimeRecognized = pending + available`, `reserved = 0`, `paidOut = 0`) from future extended identity; explicitly documented partial-reversal net-entitlement requirement for future refund phase. | Ledger, Decisions | **RESOLVED** |
| **F13: Release Worker Robustness** | HIGH | Lacked zero-share exclusion, ID tie-breaker, per-row fault isolation, and poison-row starvation prevention. | Updated sweep query (`status = 'pending' AND teacher_amount > 0 AND available_at <= $now ORDER BY available_at ASC, id ASC LIMIT 50`), isolated per-row `Serializable` tx + short failure cooldown preventing queue starvation, overdue alert (>5m), startup sweep, graceful shutdown, and zero hidden release writes on reads. | Engine, Ledger, Test Strategy, Roadmap | **RESOLVED** |
| **F14: Proposed API Safety & Contracts** | HIGH | Static vs `:id` route precedence unspecified; silently ignored `teacherId` param; mixed period/lifetime totals & paid-out vs unpaid liabilities; JSON `Number` aggregates; ambiguous `activateImmediately: false`; incomplete reconciliation metadata; non-atomic multi-query GETs. | Fixed all 8 sub-items: static routes strictly before `/:id`, `.strict()` rejecting `teacherId`, separated `periodSummary`/`currentBalances`/`outstandingLiabilities`/`settledDisbursements`, whole-VND decimal-string serialization (`"280000"`), create-and-activate-only policy API with `expectedCurrentVersion`, reconciliation completeness + absolute/signed discrepancy totals, `RepeatableRead` read snapshots, and external-proof requirement for future payouts. | Security, API, Test Strategy, Roadmap, Decisions | **RESOLVED** |
| **F15: Unverified Performance & Safety Claims** | MEDIUM | Claimed `< 3 ms` overhead, `< 1 ms` ledger `SUM`, `0% drift`, `zero deadlocks`, and `zero contention` before implementation/benchmarking. | Removed all unverified claims across every document; reclassified as *Design Goals* / *Expected Characteristics* / *Database-Enforced Invariants*, and added a 10k-row isolated benchmark plan (`EXPLAIN ANALYZE`, p50/p95) to STEP 09.3 & Test Strategy. | Engine, Ledger, Test Strategy, Roadmap | **RESOLVED** |

---

## 4. Summary of Final Architecture (Synchronized Across All Documents)

- **Final Proposed Schema (4 Tables in STEP 09.1, Zero Physical Changes to Existing Tables)**: `CommissionActivationWindow`, `CommissionPolicy`, `TeacherEarning`, `TeacherLedgerEntry`. `TeacherWallet` and `TeacherPayout` remain deferred out of STEP 09.1.
- **Final Recognition Eligibility**: SePay-only verified settlement (`SEPAY_BANK_TRANSFER` + `SUCCESS` `PaymentTransaction` + `total > 0` integer VND + `userId != course.authorId` + settled inside `enabled = true` window at `settledAt >= commissionActivationAt`).
- **Final Activation & Policy Timing**: Durable `commissionActivationAt` from `commission_activation_windows`; versioned `[effectiveFrom, effectiveUntil)` on `commission_policies`; `settledAt = Order.paidAt = recognizedAt`; `availableAt = recognizedAt + holdingPeriodDays * 86,400,000 ms` (or `recognizedAt` for `0d` or zero-share).
- **Final Ledger Invariants**: Append-only via DB triggers; composite FK `(earning_id, teacher_id)`; unique `(earning_id, entry_type)`; `lifetimeRecognized = pendingBalance + availableBalance`; `reservedBalance = 0`, `paidOutBalance = 0` in STEP 09.
- **Final Transaction & Concurrency Design**: Same `Serializable` transaction (`PaymentTransaction (SUCCESS)` persisted BEFORE `recognizeOrderCommissionTx`); `pg_advisory_xact_lock_shared('commission-policy:global')` in settlement vs exclusive lock in Admin policy swap; State C rolls back to durable webhook inbox retry.
- **Final Proposed APIs**: 5 Teacher endpoints + 9 Admin endpoints (including `/commissions/activation`), static routes before `/:id`, whole-VND decimal strings, `RepeatableRead` snapshots, `Cache-Control: no-store`.
- **Revised Test Strategy**: Expanded from 31 to **55 planned scenarios** (all marked `PLANNED / NOT IMPLEMENTED`; includes 10k-row isolated benchmark).

---

## 5. Documents Updated & Created

**Updated (10 Existing STEP 09.0 Documents Synchronized):**
1. `docs/commission/STEP_09_0_SOURCE_AUDIT.md`
2. `docs/commission/STEP_09_0_BUSINESS_RULES.md`
3. `docs/commission/STEP_09_0_DATABASE_DESIGN.md`
4. `docs/commission/STEP_09_0_COMMISSION_ENGINE_DESIGN.md`
5. `docs/commission/STEP_09_0_LEDGER_WALLET_DESIGN.md`
6. `docs/commission/STEP_09_0_SECURITY_DESIGN.md`
7. `docs/commission/STEP_09_0_TEST_STRATEGY.md`
8. `docs/commission/STEP_09_0_IMPLEMENTATION_ROADMAP.md`
9. `docs/commission/STEP_09_0_IMPLEMENTATION_REPORT.md`
10. `api/commission/PROPOSED_TEACHER_COMMISSION_EARNINGS_API.md`

**Created (2 New STEP 09.0.1 Deliverables):**
11. `docs/commission/STEP_09_0_1_ARCHITECTURE_REFINEMENT_REPORT.md` *(this document)*
12. `docs/commission/STEP_09_0_1_FINAL_POLICY_DECISIONS.md`

---

## 6. Non-Mutating Verification Commands & Results

Executed safely without mutating any schema, production code, or database rows:
- `git status --short`: **exit 0** (pre-existing worktree untouched; only `docs/commission/` and `api/commission/` Markdown files present)
- `git diff --stat -- prisma/schema.prisma`: **exit 0** (identical to pre-STEP-09 baseline; 0 changes made during STEP 09.0 / 09.0.1)
- `npx --no-install tsc --noEmit`: **exit 0** (0 errors)
- `npx --no-install prisma validate`: **exit 0** (valid)
- `npx --no-install prisma migrate status`: **exit 0** (17/17 migrations up to date)
- Cross-document grep consistency audit: verified zero stale references to `0–90` days, default manual commission, unconditional zero-value ledger rows, `activePolicy.effectiveFrom` as global activation boundary, or unverified sub-millisecond claims.

---

## 7. Explicit Confirmations & STEP 09.1 Readiness

- **No Production Code Changes:** Confirmed (`src/` untouched).
- **No Prisma Schema / Migration Changes:** Confirmed (`prisma/schema.prisma` and `prisma/migrations/` untouched).
- **No Financial Database Mutations:** Confirmed (`tmdemy` untouched; zero commission tests executed).
- **STEP 09.1 Readiness:** **ARCHITECTURE REFINED — READY FOR OWNER APPROVAL.** Implementation remains **NOT STARTED** pending explicit owner approval of [STEP_09_0_1_FINAL_POLICY_DECISIONS.md](./STEP_09_0_1_FINAL_POLICY_DECISIONS.md).
