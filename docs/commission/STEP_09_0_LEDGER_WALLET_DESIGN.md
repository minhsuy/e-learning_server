# STEP 09.0 — Earnings Lifecycle, Append-Only Ledger & Balance Architecture
*(Refined in STEP 09.0.1 — 2026-11-20)*

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Status:** **PROPOSED DESIGN ONLY — NO PRODUCTION CODE MODIFIED**

---

## 1. Accounting Model Classification

The proposed `TeacherLedgerEntry` table is a **strictly append-only, single-entry multi-bucket event ledger** (NOT a full multi-account general ledger / double-entry accounting system).
- **STEP 09 Scope**: Only two ledger event types exist in STEP 09.1–09.6: `EARNING_RECOGNIZED` and `EARNING_RELEASED`. Future STEP 10 (`WITHDRAWAL_RESERVED`, `WITHDRAWAL_RELEASED`, `PAYOUT_COMPLETED`) and future refund (`EARNING_REVERSAL`, `AUTHORIZED_ADJUSTMENT`) enum values are deferred until those phases are approved so STEP 09 code physically cannot emit unimplemented event types.
- **Database-Enforced Integrity (Findings 03 & 05)**:
  - Append-only triggers block `UPDATE`, `DELETE`, and `TRUNCATE` on `teacher_ledger_entries`.
  - Composite FK `FOREIGN KEY (earning_id, teacher_id) REFERENCES teacher_earnings(id, teacher_id)` prevents crediting Teacher B from Teacher A's earning.
  - Partial unique index `UNIQUE(earning_id, entry_type)` prevents duplicate `EARNING_RECOGNIZED` or `EARNING_RELEASED` rows even with distinct `idempotencyKey` values.
  - `BEFORE INSERT` trigger validates delta amounts against `teacher_earnings.teacher_amount`, rejects zero-share earnings (`teacher_amount = 0`), and enforces that `EARNING_RELEASED` cannot exist without a prior pending `EARNING_RECOGNIZED` row.

---

## 2. Authoritative Source of Truth & Wallet Strategy (Finding 15)

| Strategy | Balance Derivation | Expected Characteristics & Trade-Offs |
|---|---|---|
| **A. Ledger-Derived Balance (RECOMMENDED for STEP 09)** | `SELECT COALESCE(SUM(pending_delta),0), COALESCE(SUM(available_delta),0), COALESCE(SUM(reserved_delta),0), COALESCE(SUM(paid_out_delta),0) FROM teacher_ledger_entries WHERE teacher_id = $1` | Single authoritative source of truth; eliminates independent wallet-projection drift (note: incorrect ledger *writes* could still cause incorrect balances, which DB constraints, triggers, and reconciliation guard against). Avoids contended wallet row updates during concurrent course purchases. Query latency to be benchmarked in isolated STEP 09.3 tests (not claimed pre-benchmark). |
| **B. Earnings-Derived Balance** | Sum `TeacherEarning.teacherAmount` by `status`. | **Rejected** as balance source: cannot support future partial withdrawals, reservations, or partial reversals. |
| **C. Materialized `TeacherWallet` + Authoritative Ledger** | Cached balance row updated alongside ledger inserts. | **Deferred to STEP 10+** only if measured ledger aggregation benchmarks justify a cached projection; if ever added, must remain subordinate to `TeacherLedgerEntry` with continuous drift reconciliation. |

---

## 3. STEP 09 vs Future Ledger Event Shapes

### 3.1 Implemented in STEP 09 (`reserved_delta = 0`, `paid_out_delta = 0` DB-Enforced)
| `entryType` | Precondition | `pendingDelta` | `availableDelta` | `reservedDelta` | `paidOutDelta` | Net Sum |
|---|---|---:|---:|---:|---:|---:|
| `EARNING_RECOGNIZED` (holding `1..30d`, `T > 0`) | Valid positive SePay `TeacherEarning` | `+T` | `0` | `0` | `0` | **`+T`** |
| `EARNING_RECOGNIZED` (holding `0d`, `T > 0`) | Valid positive SePay `TeacherEarning` | `0` | `+T` | `0` | `0` | **`+T`** |
| `EARNING_RELEASED` (`T > 0`) | Prior pending `EARNING_RECOGNIZED` + `availableAt <= now` | `-T` | `+T` | `0` | `0` | **`0`** |
| *(Zero-share earning `T = 0`)* | `TeacherEarning` finalized `AVAILABLE` directly | **NO LEDGER ROW CREATED** | — | — | — | — |

### 3.2 Deferred Future Events (STEP 10 Payouts & Future Refund Phase — NOT in STEP 09)
- `WITHDRAWAL_RESERVED`: `availableDelta = -W, reservedDelta = +W` (`0 < W <= availableBalance`).
- `WITHDRAWAL_RELEASED`: `availableDelta = +W, reservedDelta = -W`.
- `PAYOUT_COMPLETED`: `reservedDelta = -W, paidOutDelta = +W` (settled disbursement — NOT an unpaid liability).
- `EARNING_REVERSAL`: compensating negative delta on `pendingDelta` or `availableDelta` for verified monetary refunds.
- `AUTHORIZED_ADJUSTMENT`: audited Admin correction with mandatory reason and idempotency key.

---

## 4. Balance Accounting Invariants (Finding 12 — Current vs Future Boundaries)

### 4.1 STEP 09 Enforceable Accounting Identities
Because payouts, reversals, and adjustments are **NOT implemented in STEP 09**:
1. **Per-Order Exact Formula**:
   ```text
   grossAmount - discountAmount === commissionBase === Order.total
   teacherAmount === FLOOR(commissionBase * teacherRateBps / 10000)
   platformAmount === commissionBase - teacherAmount
   teacherAmount + platformAmount === commissionBase
   ```
2. **STEP 09 Master Balance Conservation**:
   ```text
   lifetimeRecognized === pendingBalance + availableBalance
   reservedBalance === 0
   paidOutBalance === 0
   ```
3. **STEP 09 Cross-Table Pending Consistency** *(explicitly valid ONLY under STEP 09's no-partial-reversal model)*:
   ```text
   SUM(TeacherEarning.teacherAmount WHERE teacherId = t AND status = 'PENDING') === pendingBalance(t)
   SUM(TeacherEarning.teacherAmount WHERE teacherId = t) === lifetimeRecognized(t)
   ```
   *(Note: Zero-share earnings contribute `0` to both sides and have `status = 'AVAILABLE'`, preserving both equations cleanly.)*

### 4.2 Future Extended Identities (STEP 10+ / Future Refund Phase)
```text
lifetimeRecognized - totalReversals + totalAdjustments
  === pendingBalance + availableBalance + reservedBalance + paidOutBalance
```
- **Partial Reversal Caveat (Finding 12)**: When a future refund architecture introduces partial reversals while keeping original `TeacherEarning.teacherAmount` immutable, the simple equation `SUM(TeacherEarning.teacherAmount WHERE status = 'PENDING') === pendingBalance` **will no longer hold** and MUST be replaced by a **net remaining entitlement** calculation (`teacherAmount - SUM(reversals for earningId)`). Refund arithmetic, cumulative rounding, negative debt recovery, and payout interaction are deferred to a separate future design.
- **Revocation Rule**: Enrollment revocation (`CANCELED`) is **NEVER** an automatic financial reversal.

---

## 5. Earnings Lifecycle & Robust Release Worker (Finding 13)

### 5.1 Lifecycle State Diagram (STEP 09 Scope)
```mermaid
stateDiagram-v2
    [*] --> PENDING : SePay settled (T > 0, holding 1..30d)\n[Ledger: EARNING_RECOGNIZED, pending +T]
    [*] --> AVAILABLE : SePay settled (T > 0, holding = 0d)\n[Ledger: EARNING_RECOGNIZED, available +T]
    [*] --> AVAILABLE : SePay settled (T = 0 zero-share)\n[NO ledger entry; releasedAt = recognizedAt]
    PENDING --> AVAILABLE : Release worker (availableAt <= now)\n[Ledger: EARNING_RELEASED, pending -T, available +T]
```

### 5.2 Timestamp Distinction
- **`availableAt`**: Earliest UTC eligibility threshold (`recognizedAt + holdingPeriodDays * 86,400,000 ms`).
- **`releasedAt`**: Actual UTC timestamp when the periodic release worker commits the `PENDING -> AVAILABLE` transition (`releasedAt >= availableAt`). Because processing is periodic (60-second poll interval), availability is eventual after `availableAt`, never promised at the exact millisecond.

### 5.3 Release Worker Design (Fault-Isolated & Starvation-Proof)
- **Schedule**: Non-overlapping `setTimeout` loop (`pollIntervalMs = 60_000`, `batchSize = 50`, `timer.unref()`, immediate startup sweep `schedule(0)`, graceful `stop()` draining in-flight promise).
- **Deterministic Candidate Selection**:
  ```sql
  SELECT id, available_at
    FROM teacher_earnings
   WHERE status = 'pending'::teacher_earning_statuses
     AND teacher_amount > 0
     AND available_at <= $1
     AND id <> ALL($2::uuid[]) -- skip IDs in short failure cooldown during current cycle
   ORDER BY available_at ASC, id ASC
   LIMIT 50;
  ```
- **Per-Earning Fault Isolation & Starvation Prevention**:
  - Each `earningId` executes in its own `runPaymentTransaction` (`Serializable`, `lockPaymentKey('earning-release:' + earningId, tx)`).
  - Re-reads current earning state inside the transaction, executes conditional `UPDATE teacher_earnings SET status = 'available', released_at = $now WHERE id = $id AND status = 'pending' AND teacher_amount > 0 AND available_at <= $now`, and appends `EARNING_RELEASED` (`idempotencyKey = 'earning:release:' + earningId`). If ledger insert fails, the entire transaction rolls back cleanly.
  - If one row fails repeatedly (poison row), `catch` records it in a short-lived failure cooldown map (e.g., 5 min backoff) and logs sanitized diagnostics (`failedCount`, `lastErrorAt`, `earningId`) so the remaining 49 matured earnings in the batch still release without queue starvation!
  - Any matured row still `PENDING` beyond `availableAt + 5 minutes` triggers `OVERDUE_UNRELEASED_EARNING` in Admin reconciliation & diagnostics.
- **Strict Read Purity**: `GET /api/teacher/earnings/*` and `GET /api/admin/earnings/*` NEVER trigger hidden release writes.

---

## 6. Read-Only Commission Reconciliation Design (Finding 11 & 14.6)

Reconciliation reuses the **shared domain historical eligibility evaluator** (`evaluateHistoricalCommissionEligibility`) rather than naively applying the current policy to all orders, and returns explicit scan completeness metadata (`automaticRepair: false`).

### 6.1 Order Eligibility Classifications
1. `RECOGNIZED_VALID`: Eligible SePay order has matching valid `TeacherEarning` + valid ledger entries (or valid zero-share exemption with 0 ledger rows and `AVAILABLE` status).
2. `CONFIRMED_MISSING_EARNING` (**CRITICAL**): SePay `COMPLETED` order with `SUCCESS` `PaymentTransaction`, `total > 0`, `paidAt` inside an `enabled = true` `CommissionActivationWindow`, and valid teacher ownership, yet no `TeacherEarning` exists.
3. `CONFIRMED_INELIGIBLE`: Free order (`total = 0`), manual order excluded in SePay-only MVP, non-completed order, or pre-activation order (`paidAt < commissionActivationAt`).
4. `INTENTIONALLY_EXCLUDED_FEATURE_DISABLED`: Order settled while `CommissionActivationWindow.enabled === false`.
5. `INSUFFICIENT_HISTORICAL_EVIDENCE`: Completed order missing `paidAt`, `paymentMethod`, or with `courseId = null` and no earning (cannot prove historical seller/eligibility definitively — reported distinctly, never falsely flagged as `CONFIRMED_MISSING_EARNING`).
6. `INVALID_EARNING` (**CRITICAL**): Any earning violating formula, ownership, ledger presence/absence, zero-share rules, or lifecycle constraints.

### 6.2 Reconciliation Finding Codes
- `CONFIRMED_MISSING_EARNING` (CRITICAL)
- `INSUFFICIENT_HISTORICAL_EVIDENCE` (INFO / WARNING)
- `EARNING_FOR_INELIGIBLE_ORDER` (CRITICAL)
- `COMMISSION_CALCULATION_MISMATCH` (CRITICAL)
- `MISSING_RECOGNIZED_LEDGER_ENTRY` (CRITICAL — positive `teacherAmount > 0` only!)
- `UNEXPECTED_ZERO_SHARE_LEDGER_ENTRY` (CRITICAL — `teacherAmount = 0` must have 0 ledger rows and `status = AVAILABLE`!)
- `MISSING_RELEASED_LEDGER_ENTRY` (CRITICAL — `status = AVAILABLE` with `holdingPeriodDaysSnapshot > 0` and `teacherAmount > 0`)
- `BALANCE_CONSERVATION_MISMATCH` (CRITICAL — `lifetimeRecognized !== pendingBalance + availableBalance` or non-zero `reserved`/`paidOut` in STEP 09)
- `PENDING_BALANCE_DRIFT` (HIGH)
- `OVERDUE_UNRELEASED_EARNING` (MEDIUM — `status = PENDING`, `teacherAmount > 0`, `availableAt < now - 5m`)
- `INVALID_ACTIVE_POLICY_STATE` (HIGH — feature enabled without valid active policy)

### 6.3 Completeness & Discrepancy Reporting Rules
- Reconciliation response MUST include `{ complete, limit, scanned, excluded, checkedOrders, checkedEarnings, checkedTeachers, window, generatedAt, automaticRepair: false }`.
- A partial scan (`complete: false`) MUST NOT be presented as global financial consistency.
- Reports both **`totalAbsoluteDiscrepancyVnd`** (`SUM(|expected - actual|)`) and **`netSignedDiscrepancyVnd`** (`SUM(actual - expected)`) so opposite-sign errors can never cancel to `0`.
