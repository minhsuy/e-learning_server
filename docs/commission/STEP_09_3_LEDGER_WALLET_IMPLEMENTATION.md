# STEP 09.3 — Ledger-Derived Wallet & Query Implementation Report

> **Phase:** STEP 09.3 — Ledger, Wallet Balance & Holding Period Release Worker  
> **Files:** [commission.model.ts](file:///D:/e-learning-project/e-learning_server/src/models/commission.model.ts), [commission.repository.ts](file:///D:/e-learning-project/e-learning_server/src/repositories/commission.repository.ts), [teacherWallet.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/teacherWallet.service.ts), [teacherLedger.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/teacherLedger.service.ts)

---

## 1. Wallet Balance Architecture (Strictly Ledger-Derived)

- **No Writable Wallet Table:** Zero `TeacherWallet` table or mutable balance columns on `User`/`TeacherEarning` were created.
- **Single Consistent Snapshot:** `getTeacherWalletBalanceService` and `getPlatformTeacherLiabilitiesService` execute inside PostgreSQL `RepeatableRead` + `SET TRANSACTION READ ONLY` transactions so `asOf`, ledger bucket sums, and earning totals are read from one atomic database instant with zero writes.
- **Authoritative Aggregation Formulas (Indexed SQL `COALESCE(SUM(...), 0)::text`):**
  - `pendingBalance = SUM(teacher_ledger_entries.pending_delta)`
  - `availableBalance = SUM(teacher_ledger_entries.available_delta)`
  - `reservedBalance = SUM(teacher_ledger_entries.reserved_delta)` *(enforced `=== "0"` in STEP 09)*
  - `paidOutBalance = SUM(teacher_ledger_entries.paid_out_delta)` *(enforced `=== "0"` in STEP 09)*
  - `lifetimeRecognizedEarnings = SUM(teacher_earnings.teacher_amount)` *(independent cross-check)*
  - `outstandingLiability = pendingBalance + availableBalance + reservedBalance`

---

## 2. Functional Repository & Internal Service Signatures

### Repository Primitives (`src/repositories/commission.repository.ts`)
- `aggregateTeacherLedgerBalances(teacherId, tx?)`
- `aggregateTeacherEarningSummary(teacherId, tx?)`
- `aggregatePlatformLedgerLiabilities(tx?)`
- `aggregatePlatformEarningTotals(tx?)`
- `aggregatePerTeacherReconciliationBuckets(tx?)`
- `queryTeacherLedgerEntries(filter, tx?)`

### Internal Services
- `getTeacherWalletBalanceTx(teacherId, tx): Promise<TeacherWalletBalance>`
- `getTeacherWalletBalanceService(teacherId): Promise<TeacherWalletBalance>`
- `getPlatformTeacherLiabilitiesService(): Promise<PlatformTeacherLiabilities>`
- `queryTeacherLedgerEntriesTx(input, tx): Promise<PaginatedTeacherLedgerResult>`
- `queryTeacherLedgerEntriesService(input): Promise<PaginatedTeacherLedgerResult>`
- `getTeacherLedgerEntriesByEarningService(earningId, options?): Promise<TeacherLedgerEntrySerialized[]>`

---

## 3. Exact Money Serialization & STEP 09 Invariant Enforcement

- PostgreSQL returns arbitrary-precision `numeric::text` strings from `SUM(...)`, parsed into native `BigInt` via `parseSignedWholeVndBigInt` and formatted via `formatWholeVndString` / `formatSignedVndDeltaString` — handling aggregates beyond `Number.MAX_SAFE_INTEGER` with zero floating-point loss and zero raw `BigInt` JSON output.
- **No Silent Masking:** If `pending < 0n || available < 0n`, `reserved !== 0n || paidOut !== 0n`, or `lifetimeRecognized !== pending + available` (or `earningPending !== pending` / `earningAvailable !== available`), the service emits `wallet_integrity_discrepancy` and throws `CommissionIntegrityError`.
- **Teacher Isolation & Account States:**
  - Missing `User` -> `CommissionNotFoundError ('TEACHER_NOT_FOUND')`.
  - Valid `TEACHER` with 0 earnings -> exact `"0"` balances.
  - `INACTIVE` Teacher with existing earnings -> legitimate financial obligations preserved cleanly.
- **Deterministic Ledger Pagination:** Ordered by `createdAt DESC, id DESC` (using `teacher_ledger_entries_teacher_id_created_at_id_idx`), validated by `teacherLedgerQuerySchema` (`page` `1..100000`, `limit` `1..100`, `from <= to`). Strictly read-only with zero update/delete primitives.
