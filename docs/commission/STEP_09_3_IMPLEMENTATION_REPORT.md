# STEP 09.3 — Comprehensive Implementation Report: Ledger, Wallet Balance & Holding-Period Release Worker

> **Phase:** STEP 09.3 — Ledger, Wallet Balance & Holding Period Release Worker  
> **Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
> **Repository:** `D:\e-learning-project\e-learning_server` (Frontend `D:\e-learning-project\e-learning` strictly read-only)  
> **Final Verdict:** **`STEP 09.3 IMPLEMENTATION COMPLETE — OPERATIONAL ACTIVATION BLOCKERS REMAIN`**

---

## 1. Executive Summary

STEP 09.3 delivers TMdemy's ledger-derived Teacher Wallet balance service, paginated read-only Ledger Query service, atomic holding-period Earnings Release Engine, periodic non-overlapping Release Worker with graceful shutdown, strictly read-only Financial Reconciliation Engine, extended structured diagnostics, 10,000-earning `EXPLAIN (ANALYZE, BUFFERS)` performance benchmark, and targeted STEP 09.2 safety follow-up verification. All **518 / 518** newly executed automated checks across 18 suites passed (`0` failures) with **zero new database migrations** and **zero mutations** to local `tmdemy`.

---

## 2. Scope

- **Implemented:** Ledger-derived single-Teacher & platform-wide liabilities, deterministic paginated ledger reads, transactional earning release (`PENDING -> AVAILABLE` + `EARNING_RELEASED`), periodic release worker integrated into `src/index.ts`, strictly read-only historical/earning/per-teacher reconciliation, 14 structured diagnostic events, 10k-row perf verification, STEP 09.2 safety follow-up (`S1`–`S8`), API doc, and 8 reports.
- **Strictly Excluded:** Writable `TeacherWallet` table, `TeacherPayout` table, withdrawals, payouts, bank transfers, refunds, reversals, auto-repair, public Teacher/Admin Earnings HTTP routes (deferred to STEP 09.4), frontend pages, and unapproved Commission activation.

---

## 3. Existing Baseline

Verified against `tmdemy` (`PostgreSQL 16.11`): `20` deployed migrations (`#18` foundation, `#19` hardening + GiST exclusions + deferred `EARNING_RELEASED` trigger, `#20` `CommissionConfigState` singleton + deferred `EARNING_RECOGNIZED` trigger + window validation), `0` policies, `0` activation windows (Commission **DISABLED**), `0` earnings, `0` ledger entries, `42` orders, `7` payment transactions, `0` incompatible pending SePay orders.

---

## 4. Actual Source Audit

Full audit in [STEP_09_3_SOURCE_AUDIT.md](file:///D:/e-learning-project/e-learning_server/docs/commission/STEP_09_3_SOURCE_AUDIT.md). Reused existing `teacher_earnings_status_available_at_id_idx`, `teacher_ledger_entries_teacher_id_created_at_id_idx`, `commissionMoney.ts`, `commissionCalculator.ts`, `commissionDiagnostics.service.ts`, and `sepayWebhookWorker.service.ts` lifecycle architecture without duplication.

---

## 5. STEP 09.2 Outstanding Safety Verification

Executed deterministically in Group I (`S1`–`S8`, `5/5` checks passed, reported separately from STEP 09.3 core):
- **`S1` (Durable retry after deactivation):** Reproduced deterministically — attempt 1 rolls back on missing policy; after Admin disables Commission, attempt 2 commits at retry-time `clock_timestamp()` as `FEATURE_DISABLED` (`0` earning).
- **`S2` (Durable retry after policy replacement):** Rolled-back attempt 1 retried after `v1 (70/30) -> v2 (80/20)` swap commits under `v2 (80/20)` at commit-time `clock_timestamp()`.
- **`S3` (Activation between failed attempt and retry):** Retried settlement settling after activation recognizes earning under active policy.
- **`S4` (Durable retry after Order expiration):** Retried event after `order.expiresAt` routes to `PENDING_MANUAL_REVIEW (ORDER_EXPIRED)` (money preserved, zero auto-enrollment/commission).
- **`S5`–`S8`:** Verified notification rollback atomicity (`0` duplicate notifications), duplicate webhook early return + direct `recognizeOrderCommissionTx` verification, all 3 config writers bumping `commission_config_state.config_version`, and test hooks strictly ignored when `NODE_ENV !== 'test'`.
- **Owner Policy Decision Retained as Activation Blocker:** Did **not** silently alter `settledAt` semantics. Owner must decide prior to live financial activation whether durable worker retry eligibility should remain anchored to commit-time `clock_timestamp()` or anchor to webhook receipt/provider transfer time.

---

## 6. Files Created

- [src/services/teacherWallet.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/teacherWallet.service.ts)
- [src/services/teacherLedger.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/teacherLedger.service.ts)
- [src/services/commissionRelease.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/commissionRelease.service.ts)
- [src/services/commissionReleaseWorker.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/commissionReleaseWorker.service.ts)
- [src/services/commissionReconciliation.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/commissionReconciliation.service.ts)
- [scripts/test_step09_3_ledger_wallet_release.ts](file:///D:/e-learning-project/e-learning_server/scripts/test_step09_3_ledger_wallet_release.ts)
- [scripts/test_step09_3_perf_benchmark.ts](file:///D:/e-learning-project/e-learning_server/scripts/test_step09_3_perf_benchmark.ts)
- [scripts/run_step09_3_isolated_suite.ts](file:///D:/e-learning-project/e-learning_server/scripts/run_step09_3_isolated_suite.ts)
- [api/commission/STEP_09_3_LEDGER_WALLET_RELEASE.md](file:///D:/e-learning-project/e-learning_server/api/commission/STEP_09_3_LEDGER_WALLET_RELEASE.md)
- 8 mandatory reports under `docs/commission/STEP_09_3_*.md`

---

## 7. Files Modified

- [src/models/commission.model.ts](file:///D:/e-learning-project/e-learning_server/src/models/commission.model.ts) — added `CommissionNotFoundError`, `teacherWalletBalanceSchema`, `teacherLedgerQuerySchema`, `commissionReleaseWorkerConfigSchema`.
- [src/repositories/commission.repository.ts](file:///D:/e-learning-project/e-learning_server/src/repositories/commission.repository.ts) — added pure functional read-only SQL wallet/platform/per-teacher aggregations, ledger pagination, earning-level release lock/update/candidate/backlog queries, and `500`-row chunked reconciliation read queries.
- [src/services/commissionDiagnostics.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/commissionDiagnostics.service.ts) — extended with 14 STEP 09.3 operational diagnostic event types.
- [src/index.ts](file:///D:/e-learning-project/e-learning_server/src/index.ts) — integrated `startCommissionReleaseWorker()` and `stopCommissionReleaseWorker()` cleanly.
- [.env.example](file:///D:/e-learning-project/e-learning_server/.env.example) — documented `COMMISSION_RELEASE_*` worker settings.
- [api/commission/PROPOSED_TEACHER_COMMISSION_EARNINGS_API.md](file:///D:/e-learning-project/e-learning_server/api/commission/PROPOSED_TEACHER_COMMISSION_EARNINGS_API.md) — updated status note while preserving `PROPOSED CONTRACT — NOT IMPLEMENTED`.

---

## 8. Database Changes

**NONE.** Zero Prisma schema changes and zero new migrations. All 20 existing migrations (including `#18`, `#19`, `#20`) remain untouched and fully sufficient.

---

## 9. Wallet Balance Architecture

Detailed in [STEP_09_3_LEDGER_WALLET_IMPLEMENTATION.md](file:///D:/e-learning-project/e-learning_server/docs/commission/STEP_09_3_LEDGER_WALLET_IMPLEMENTATION.md). Balances are derived from exact SQL sums on `teacher_ledger_entries` inside a `RepeatableRead` `READ ONLY` snapshot and cross-checked against `teacher_earnings` (`pending >= 0`, `available >= 0`, `reserved === 0`, `paidOut === 0`, `lifetimeRecognized === pending + available`). Never masks negative balances or drift.

---

## 10. Ledger Query Implementation

`queryTeacherLedgerEntriesService` and `getTeacherLedgerEntriesByEarningService` provide bounded pagination (`limit` `1..100`), deterministic sorting (`createdAt DESC, id DESC`), date/type/teacher/earning filters, ownership isolation, and zero write operations.

---

## 11. Exact Monetary Aggregation

PostgreSQL `SUM(...)::text` returns exact `numeric` decimal strings parsed into `BigInt` via `parseSignedWholeVndBigInt` and serialized via `formatWholeVndString` / `formatSignedVndDeltaString`, eliminating IEEE-754 precision risk even beyond `Number.MAX_SAFE_INTEGER`.

---

## 12. Release Eligibility

`releaseTeacherEarningTx` evaluates strictly against the immutable `TeacherEarning` snapshot (`holdingPeriodDaysSnapshot > 0`, `teacherAmount > 0`, `status === 'PENDING'`, `releasedAt === null`, `availableAt <= cutoff <= dbNow`, valid `1` `EARNING_RECOGNIZED` ledger row). Independent of current activation status, current policy, and Teacher account active/inactive status.

---

## 13. Release Transaction Sequence

Inside `SERIALIZABLE` tx: acquire `earning-release:<id>` advisory lock + `SELECT ... FOR UPDATE` -> read `clock_timestamp()` -> revalidate snapshot & ledger -> conditional `UPDATE teacher_earnings SET status = 'available', released_at = dbNow` -> append `EARNING_RELEASED` (`-T` pending, `+T` available, `0` reserved/paidOut) -> `COMMIT` verified by Migration #19 deferred trigger `trg_teacher_earnings_require_release_ledger`.

---

## 14. Release Timestamp Semantics

Authoritative PostgreSQL `clock_timestamp()` captured strictly after lock acquisition. Distinguishes scheduled `availableAt`, sweep `cutoffAt`, and actual `releasedAt` (`releasedAt >= availableAt`), recording `releaseDelayMs` in post-commit diagnostics. Caller-supplied future `cutoffAt` values are capped by `dbNow`.

---

## 15. Release Idempotency

Deterministic `idempotencyKey = "earning:<earningId>:released"` backed by `UNIQUE(idempotency_key)` and `uq_teacher_ledger_earning_event (earning_id, entry_type)`. Already-available earnings return `ALREADY_RELEASED`, `IMMEDIATELY_AVAILABLE`, or `ZERO_SHARE` only after validating full ledger consistency; contradictions throw `CommissionIntegrityError`.

---

## 16. Worker Architecture

Detailed in [STEP_09_3_RELEASE_WORKER_IMPLEMENTATION.md](file:///D:/e-learning-project/e-learning_server/docs/commission/STEP_09_3_RELEASE_WORKER_IMPLEMENTATION.md). Non-overlapping `setTimeout` + `timer.unref()`, `pollIntervalMs = 60000`, `batchSize = 50`, `concurrency = 2`, `failureCooldownMs = 300000`, `overdueAlertThresholdMs = 300000`.

---

## 17. Startup and Shutdown

Wired into [src/index.ts](file:///D:/e-learning-project/e-learning_server/src/index.ts) via singleton `startCommissionReleaseWorker()` (prevents duplicates, immediate bounded `schedule(0)`, never activates Commission) and `stopCommissionReleaseWorker()` (clears timer and awaits `inFlight` before `prisma.$disconnect()`).

---

## 18. Failure Isolation

Per-earning failure isolation + bounded in-memory cooldown map (`MAX_COOLDOWN_ENTRIES = 2000`, `1x..4x` exponential backoff) ensures poison rows never starve remaining healthy candidates. Verified in `F1`.

---

## 19. Concurrency Protocol

Detailed in [STEP_09_3_CONCURRENCY_RECOVERY_REPORT.md](file:///D:/e-learning-project/e-learning_server/docs/commission/STEP_09_3_CONCURRENCY_RECOVERY_REPORT.md). Advisory candidate discovery + earning-level transactional lock (`earning-release:<id>` + `FOR UPDATE`) + `SERIALIZABLE` retry (`P2034`/`40001`/`40P01`, max 4 attempts). Zero global lock across Teachers. Verified across 6-way simultaneous multi-connection release + 2 competing worker instances (`E1`, `E2`).

---

## 20. Reconciliation Architecture

Detailed in [STEP_09_3_FINANCIAL_RECONCILIATION_REPORT.md](file:///D:/e-learning-project/e-learning_server/docs/commission/STEP_09_3_FINANCIAL_RECONCILIATION_REPORT.md). Single `RepeatableRead` + `SET TRANSACTION READ ONLY` transaction (`automaticRepair: false`), `500`-row chunked scans, explicit `completeness` (`truncated` scans return `'INCOMPLETE'`, never `'CONSISTENT'`), and non-cancelling per-Teacher `signedAmount` vs `absoluteAmount`.

---

## 21. Historical Eligibility Classification

Classifies Orders strictly at historical `order.paidAt` into `RECOGNIZED_VALID`, `CONFIRMED_MISSING_EARNING`, `CONFIRMED_INELIGIBLE`, `INTENTIONALLY_EXCLUDED_FEATURE_DISABLED`, `INSUFFICIENT_HISTORICAL_EVIDENCE`, and `INVALID_EARNING` without inventing Teacher liabilities when historical seller evidence is missing.

---

## 22. Financial Reconciliation Dataset (Section 28)

Verified all 6 stages (`FA-09.3`): Commission Base `900,001 VND`, Teacher Allocations `650,000 VND`, Platform Allocations `250,001 VND`; Initial Pending `490,000` / Available `160,000` -> Stage 2 Pending `210,000` / Available `440,000` -> Stage 3/5 (after deactivation) Pending `0` / Available `650,000` -> Stage 4 duplicate release `0` movement -> Stage 6 full reconciliation `0` signed discrepancy, `0` absolute discrepancy, `0` anomalies, `3` recognition + `2` release ledger rows (`5` total).

---

## 23. Financial Diagnostics

Extended [commissionDiagnostics.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/commissionDiagnostics.service.ts) with 14 redacted JSON events (`release_worker_started/stopped`, `release_sweep_started/completed`, `earning_released/already_released/not_due`, `release_transaction_retry/failed/retry_exhausted`, `overdue_earning_detected`, `wallet_integrity_discrepancy`, `reconciliation_completed/anomaly_detected`). Idle empty sweeps emit zero noise.

---

## 24. Performance Measurements (10,000-Earning Isolated Fixture)

Full `EXPLAIN (ANALYZE, BUFFERS)` plans in [STEP_09_3_PERFORMANCE_REPORT.md](file:///D:/e-learning-project/e-learning_server/docs/commission/STEP_09_3_PERFORMANCE_REPORT.md):
- Single-Teacher Wallet SQL: **`1.119 ms`** (`Bitmap Index Scan` on `teacher_ledger_entries_teacher_id_created_at_id_idx`); end-to-end service: **`12.32 ms`**.
- Platform Liabilities SQL: **`4.506 ms`**; end-to-end service: **`10.33 ms`**.
- Due Candidate Lookup (`LIMIT 50`): **`0.656 ms`** (`Index Scan` on `teacher_earnings_status_available_at_id_idx`).
- Batch Release Sweep (`50` rows, `concurrency=4`): **`181.97 ms`**.
- Full `10,000`-Row Reconciliation (`500`-row chunked): **`4,143.76 ms`**.

---

## 25. Security Review

Zero public HTTP endpoints exposed; zero writable wallet endpoints; zero lazy release on read; zero caller-supplied allocations; zero raw payment payloads or secrets in logs; all test fault hooks strictly gated by `NODE_ENV === 'test'`. Privileged PostgreSQL superuser actions can bypass triggers at the DB level (explicitly documented; mitigated by reconciliation corruption detection proven in `GC1`/`GC2`).

---

## 26. Automated Verification

Full breakdown in [STEP_09_3_TEST_REPORT.md](file:///D:/e-learning-project/e-learning_server/docs/commission/STEP_09_3_TEST_REPORT.md):
- STEP 09.3 Core + Corruption + 10k Benchmark: **`13 / 13` PASS**
- STEP 09.2 Safety Follow-Up (separate): **`5 / 5` PASS**
- `prisma validate` (`0`), `tsc --noEmit` (`0`), `eslint` (`0` errors, `0` warnings).

---

## 27. Existing Regression Results

All 15 existing suites re-executed cleanly on isolated 20-migration databases:
- 4 Commission suites (`09.1`, `09.1 Upgrade 17->20`, `09.1.1`, `09.2`): **`88 / 88` PASS**
- 11 Payment, Commerce & Analytics suites (`step03`..`step08.5`): **`412 / 412` PASS**
- **Grand Total:** **`518 / 518` PASS (`0` failed)**.

---

## 28. API Documentation Status

- Created [api/commission/STEP_09_3_LEDGER_WALLET_RELEASE.md](file:///D:/e-learning-project/e-learning_server/api/commission/STEP_09_3_LEDGER_WALLET_RELEASE.md).
- Updated [api/commission/PROPOSED_TEACHER_COMMISSION_EARNINGS_API.md](file:///D:/e-learning-project/e-learning_server/api/commission/PROPOSED_TEACHER_COMMISSION_EARNINGS_API.md) preserving `PROPOSED CONTRACT — NOT IMPLEMENTED`.
- Zero public API contracts altered; frontend synchronization not required.

---

## 29. Local Database Safety

Verified post-run: `tmdemy` remains at `20` deployed migrations, `0` policies, `0` activation windows, `0` earnings, `0` ledger entries, `42` orders, `7` payment transactions. All 10 ephemeral test DBs were dropped cleanly.

---

## 30. Migration Status

`20` migrations total, all `20` deployed and up to date on `tmdemy`. Zero new migrations created in STEP 09.3.

---

## 31. Known Limitations

1. In-memory worker failure cooldown resets on process restart and is process-local across multi-instance nodes (safe under DB locks).
2. Local 10k benchmark reflects warm-cache single-host PostgreSQL 16.11 timings, not multi-node production load telemetry.
3. Privileged DBA direct SQL writes can bypass triggers (detectable via `runCommissionReconciliationService`).
4. Live external SePay delivery remains **NOT VERIFIED**.

---

## 32. Operational Prerequisites (Before Any Financial Activation)

1. **Owner Policy Decision (Section 6 Blocker):** Confirm durable worker retry settlement timestamp policy (`S1`/`S2`/`S4`: commit-time `clock_timestamp()` vs webhook-receipt / transfer-time anchoring).
2. Take and verify a full PostgreSQL backup of `tmdemy` / production DB.
3. Execute explicit owner-authorized Policy v1 bootstrap and Commission activation (separate from STEP 09.3).
4. Complete live external SePay webhook acceptance testing in staging/sandbox.

---

## 33. Deferred STEP 09.4 Work

Public Teacher Earnings endpoints (`/api/teacher/earnings/*`), Admin Commission/Policy/Activation/Reconciliation endpoints (`/api/admin/commissions/*`, `/api/admin/earnings/*`), route precedence, strict JWT + persisted DB role ownership enforcement, and `Cache-Control: no-store` HTTP wrappers.

---

## 34. Final Readiness Verdict

**`STEP 09.3 IMPLEMENTATION COMPLETE — OPERATIONAL ACTIVATION BLOCKERS REMAIN`**

- **Engineering Readiness for STEP 09.4:** All STEP 09.3 Ledger, Wallet, Release Engine, Release Worker, Reconciliation Engine, 10k-row performance, and 15-suite regression requirements are **100% implemented and verified (`518 / 518` PASS)**.
- **Operational Financial Activation Status:** Remains **BLOCKED** pending owner resolution of the Section 6 durable-retry policy decision (`S1`/`S2`/`S4`), verified DB backup, live external SePay acceptance verification, and explicit activation authorization.

**Work stops cleanly after STEP 09.3.**
