# STEP 09.3 — Financial Reconciliation & Acceptance Dataset Report

> **Phase:** STEP 09.3 — Ledger, Wallet Balance & Holding Period Release Worker  
> **Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
> **Implementation:** [commissionReconciliation.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/commissionReconciliation.service.ts)

---

## 1. Strictly Read-Only Snapshot Architecture

- `runCommissionReconciliationService` executes inside a single PostgreSQL **`RepeatableRead`** transaction with **`SET TRANSACTION READ ONLY`**.
- Physically incapable of creating missing earnings, mutating ledger entries, changing order/payment statuses, or modifying policy/activation windows (`automaticRepair: false`).
- All monetary arithmetic uses exact `BigInt` parsed from PostgreSQL `numeric::text` / `Prisma.Decimal` without floating-point `Number` drift.

---

## 2. Historical Eligibility Classification Semantics

Orders without a `TeacherEarning` are evaluated strictly at their historical `order.paidAt` against historical `CommissionActivationWindow` and `CommissionPolicy` histories — **never** against current activation status or latest policy:

| Classification | Semantics | Anomaly Emitted? |
|---|---|---|
| `RECOGNIZED_VALID` | Order has valid `TeacherEarning` passing all formula, snapshot, window, payment, and ledger invariants. | No |
| `CONFIRMED_MISSING_EARNING` | Completed SePay order (`total > 0`, whole-VND, non-self-purchase) with matching `SUCCESS` `PaymentTransaction`, known historical seller (`Course.authorId`), and `paidAt` covered by an `enabled = true` activation window + valid policy, yet missing `TeacherEarning`. | **Yes (`CRITICAL`)** |
| `CONFIRMED_INELIGIBLE` | Non-completed order, `FREE` / `0 VND` order, `MANUAL_BANK_TRANSFER`, pre-activation order (`paidAt < initialActivationAt`), or self-purchase. | No |
| `INTENTIONALLY_EXCLUDED_FEATURE_DISABLED` | Completed SePay order whose `paidAt` falls inside an `enabled = false` activation window. | No |
| `INSUFFICIENT_HISTORICAL_EVIDENCE` | Completed SePay order missing `paidAt`, missing `Course`/`authorId` (`courseId = null`), missing matching `SUCCESS` `PaymentTransaction`, or ambiguous window/policy coverage — **never** falsely invents a Teacher liability. | **Yes (`WARNING`)** |
| `INVALID_EARNING` | Existing `TeacherEarning` violating formula, currency, policy snapshot/interval, activation interval, payment evidence, ownership, or ledger lifecycle rules. | **Yes (`CRITICAL`)** |

---

## 3. Earning-to-Ledger Lifecycle Verification & Per-Teacher Discrepancies

Every scanned `TeacherEarning` is verified across all 4 STEP 09 lifecycle cases:
1. **Positive `PENDING` (`holding > 0`):** `1` `EARNING_RECOGNIZED` (`pending = +T, available = 0`), `0` `EARNING_RELEASED`, `releasedAt = null`; emits `OVERDUE_UNRELEASED_EARNING (MEDIUM)` when `asOf - availableAt > overdueThresholdMs` (`5m`).
2. **Positive Immediate `AVAILABLE` (`holding = 0`):** `1` `EARNING_RECOGNIZED` (`pending = 0, available = +T`), `0` `EARNING_RELEASED`, `availableAt = releasedAt = recognizedAt`.
3. **Positive Released `AVAILABLE` (`holding > 0`):** `1` `EARNING_RECOGNIZED` (`pending = +T`) + `1` `EARNING_RELEASED` (`pending = -T, available = +T`), `releasedAt >= availableAt`.
4. **Zero-Share (`T = 0`):** `status = AVAILABLE`, `0` ledger rows (`UNEXPECTED_ZERO_SHARE_LEDGER_ENTRY` if any exist).

### Non-Cancelling Per-Teacher Discrepancy Detection
Using a single SQL `FULL OUTER JOIN` grouped by `teacher_id` (`aggregatePerTeacherReconciliationBuckets`), reconciliation compares `expectedPending`/`expectedAvailable` (from `teacher_earnings`) against `actualPending`/`actualAvailable`/`actualReserved`/`actualPaidOut` (from `teacher_ledger_entries`) per Teacher:
- Computes both **`signedAmount`** (`SUM(drift)`) and **`absoluteAmount`** (`SUM(|drift|)`).
- Proven in disposable corruption test `GC1`: `+1000 VND` drift on Teacher 1 and `-1000 VND` drift on Teacher 2 yields `signedAmount = "0"`, `absoluteAmount = "2000"`, `affectedTeachers = 2`, and `status = "INCONSISTENT"`.
- **Completeness Discipline:** Truncated scans (`scannedOrders < totalOrdersInScope || scannedEarnings < totalEarningsInScope`) set `truncated = true`, `complete = false`, and NEVER return `status = "CONSISTENT"` (returns `"INCOMPLETE"` if 0 anomalies found, or `"INCONSISTENT"` if anomalies exist). Bounded `maxAnomalies` caps returned detail rows while reporting exact `anomaliesTotal` and `anomaliesTruncated`.

---

## 4. Section 28 Financial Acceptance Dataset (6-Stage Lifecycle Verification)

Verified end-to-end in `FA-09.3` on isolated PostgreSQL 16.11:

| Stage | Action | Global Pending | Global Available | Teacher 1 (Pend / Avail) | Teacher 2 (Pend / Avail) | Ledger Rows (Rec / Rel) | Status |
|---|---|---:|---:|---:|---:|---:|---|
| **Initial** | Orders A (`400k -> 280k/120k`), B (`300k -> 210k/90k`), C (`200k @ 80/20 0d -> 160k/40k`), D (`1 -> 0/1`) | `490,000` | `160,000` | `490,000 / 0` | `0 / 160,000` | `3 / 0` (`3` total) | Exact |
| **Stage 1** | Sweep with no due earnings | `490,000` | `160,000` | `490,000 / 0` | `0 / 160,000` | `3 / 0` (`3` total) | `NOT_DUE` (`0` releases) |
| **Stage 2** | Order A matures & releases (`+280,000` to Available) | `210,000` | `440,000` | `210,000 / 280,000` | `0 / 160,000` | `3 / 1` (`4` total) | `RELEASED` |
| **Stage 5** | Commission disabled via `setCommissionActivationStateService(false)` | `210,000` | `440,000` | `210,000 / 280,000` | `0 / 160,000` | `3 / 1` (`4` total) | Existing balances intact |
| **Stage 3** | Order B matures & releases while Commission disabled (`+210,000` to Available) | **`0`** | **`650,000`** | **`0 / 490,000`** | **`0 / 160,000`** | **`3 / 2` (`5` total)** | `RELEASED` |
| **Stage 4** | Reprocess A, B, C, D (duplicate release check) | **`0`** | **`650,000`** | **`0 / 490,000`** | **`0 / 160,000`** | **`3 / 2` (`5` total)** | `ALREADY_RELEASED` / `IMMEDIATELY_AVAILABLE` / `ZERO_SHARE` |
| **Stage 6** | Full read-only reconciliation + canonical sales check | **`0`** | **`650,000`** | Reserved=`0`, PaidOut=`0` | Base=`900,001`, Teacher=`650,000`, Platform=`250,001` | Signed=`0`, Abs=`0`, Anomalies=`0` | **`CONSISTENT`** |

Canonical Teacher & Admin commerce analytics remained completely isolated from release events (`faT1` sales revenue = `1,000,000 VND` including manual order; releases never create new revenue).
