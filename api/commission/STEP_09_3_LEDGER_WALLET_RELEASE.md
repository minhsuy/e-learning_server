  # TMdemy — STEP 09.3 Ledger, Wallet Balance & Holding-Period Release Contract

  > **Phase:** STEP 09.3 — Ledger, Wallet Balance & Holding Period Release Worker  
  > **Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
  > **Public HTTP Endpoints Mounted in STEP 09.3:** **NONE** *(Deferred to STEP 09.4 — see [PROPOSED_TEACHER_COMMISSION_EARNINGS_API.md](file:///D:/e-learning-project/e-learning_server/api/commission/PROPOSED_TEACHER_COMMISSION_EARNINGS_API.md) which remains `PROPOSED CONTRACT — NOT IMPLEMENTED`)*

  ---

  ## 1. Authoritative Ledger-Derived Wallet Semantics

  TMdemy does **NOT** maintain a writable `TeacherWallet` table or mutable wallet columns on `User` or `TeacherEarning`. All wallet balances are derived directly from exact PostgreSQL SQL aggregations over the append-only `teacher_ledger_entries` table inside a `RepeatableRead` + `SET TRANSACTION READ ONLY` transaction:

  - `pendingBalance = SUM(pending_delta)`
  - `availableBalance = SUM(available_delta)`
  - `reservedBalance = SUM(reserved_delta)` *(always `"0"` in STEP 09)*
  - `paidOutBalance = SUM(paid_out_delta)` *(always `"0"` in STEP 09)*
  - `lifetimeRecognizedEarnings = SUM(teacher_earnings.teacher_amount)` *(independent cross-check source)*
  - `outstandingLiability = pendingBalance + availableBalance + reservedBalance`

  ### Exact Monetary Serialization Policy
  - Every monetary field in internal DTOs is serialized as a **canonical whole-VND decimal string** (e.g., `"490000"`, `"0"`, `"-280000"`) via `formatWholeVndString` / `formatSignedVndDeltaString` backed by exact `BigInt` parsing (supporting arbitrary totals beyond `Number.MAX_SAFE_INTEGER`).
  - Raw `BigInt` is never returned in JSON payloads.
  - Floating-point JavaScript `Number` arithmetic is strictly prohibited for financial balances.

  ---

  ## 2. Internal Wallet DTO (`TeacherWalletBalance`)

  ```ts
  type TeacherWalletBalance = {
    currency: 'VND'
    pendingBalance: string              // e.g. "210000"
    availableBalance: string            // e.g. "280000"
    reservedBalance: '0'                // Reserved for STEP 10 payouts
    paidOutBalance: '0'                 // Reserved for STEP 10 payouts
    lifetimeRecognizedEarnings: string  // e.g. "490000"
    outstandingLiability: string        // e.g. "490000"
    asOf: string                        // ISO-8601 UTC from PostgreSQL clock_timestamp()
    counts: {
      totalEarnings: number
      pendingEarnings: number
      availableEarnings: number
      ledgerEntries: number
    }
  }
  ```

  ### Read-Only Purity & Error Contracts
  - Wallet and ledger queries perform **zero writes** and **never** trigger lazy holding-period release.
  - Existing `TEACHER` (including `INACTIVE` accounts) with zero earnings returns exact `"0"` balances.
  - Missing user throws `CommissionNotFoundError ('TEACHER_NOT_FOUND')`.
  - Any negative balance, non-zero `reserved`/`paidOut` movement in STEP 09, or ledger-vs-earning drift throws `CommissionIntegrityError` and emits a structured `wallet_integrity_discrepancy` diagnostic (never masked with `Math.max(0, ...)`).

  ---

  ## 3. Ledger Query Service Contract

  - Internal functions: `queryTeacherLedgerEntriesService(input)` and `getTeacherLedgerEntriesByEarningService(earningId, options)` in [teacherLedger.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/teacherLedger.service.ts).
  - Deterministic ordering: `createdAt DESC, id DESC` backed by `teacher_ledger_entries_teacher_id_created_at_id_idx`.
  - Validated filters: `teacherId` (UUID), `earningId` (UUID), `entryType` (`EARNING_RECOGNIZED | EARNING_RELEASED`), `from`/`to` (`from <= to`), `page` (`1..100000`), `limit` (`1..100`).
  - Zero payment credentials, zero raw webhook payloads, zero PII exposed.

  ---

  ## 4. Holding-Period Release Semantics & Worker Schedule

  - **Eligibility:** `TeacherEarning.status = PENDING`, `teacherAmount > 0`, `holdingPeriodDaysSnapshot > 0`, `releasedAt = null`, valid `EARNING_RECOGNIZED` ledger row, and `availableAt <= clock_timestamp()`.
  - **Snapshot Independence:** Release uses **only** the immutable `TeacherEarning` snapshot (`holdingPeriodDaysSnapshot`, `availableAt`, `teacherAmount`) — never the current `CommissionPolicy` and never requires Commission to remain currently enabled.
  - **Atomic Transition (`SERIALIZABLE`, earning-level lock `earning-release:<id>` + `FOR UPDATE`):**
    1. Updates `TeacherEarning`: `status = AVAILABLE`, `releasedAt = clock_timestamp()` (`releasedAt >= availableAt`).
    2. Appends `TeacherLedgerEntry`: `entryType = EARNING_RELEASED`, `pendingDelta = -teacherAmount`, `availableDelta = +teacherAmount`, `reservedDelta = 0`, `paidOutDelta = 0`, `idempotencyKey = "earning:<earningId>:released"`.
    3. Protected at `COMMIT` by Migration #19 deferred trigger `trg_teacher_earnings_require_release_ledger`.
  - **Periodic Worker Defaults (`COMMISSION_RELEASE_WORKER_*`):**
    - `enabled = true` (operational runner only; never activates Commission or recognizes new earnings)
    - `pollIntervalMs = 60000` (non-overlapping `setTimeout` + `timer.unref()`)
    - `batchSize = 50`, `concurrency = 2`, `failureCooldownMs = 300000` (5m), `overdueAlertThresholdMs = 300000` (5m)
    - Graceful shutdown drains any in-flight sweep before disconnect.

  ---

  ## 5. Internal Reconciliation Result Contract

  - Internal function: `runCommissionReconciliationService(input?)` in [commissionReconciliation.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/commissionReconciliation.service.ts).
  - Strictly read-only (`RepeatableRead` + `SET TRANSACTION READ ONLY`, `automaticRepair: false`).
  - Returns `{ asOf, currency: 'VND', automaticRepair: false, status: 'CONSISTENT' | 'INCONSISTENT' | 'INCOMPLETE', window, completeness, classificationCounts, totals, discrepancies: { signedAmount, absoluteAmount, affectedTeachers, affectedEarnings, affectedOrders }, anomalies }`.
  - Truncated scans (`scannedOrders < totalOrdersInScope || scannedEarnings < totalEarningsInScope`) NEVER return `'CONSISTENT'`.
  - Opposite-sign per-teacher discrepancies never cancel (`signedAmount = "0"`, `absoluteAmount > "0"` -> `'INCONSISTENT'`).

  ---

  ## 6. Future STEP 09.4 HTTP Integration Requirements

  When STEP 09.4 mounts public routes from `PROPOSED_TEACHER_COMMISSION_EARNINGS_API.md`:
  - Teacher routes must derive `teacherId` solely from verified JWT + persisted `ACTIVE` `TEACHER` DB check (rejecting caller-supplied `teacherId` query params with `400`).
  - Admin routes must enforce persisted `ACTIVE` `ADMIN` check.
  - All financial `GET` routes must set `Cache-Control: no-store` and mount static paths before parameterized `/:id`.
