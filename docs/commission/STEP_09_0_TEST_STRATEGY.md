# STEP 09.0 — Future Commission & Earnings Test Strategy
*(Refined in STEP 09.0.1 — 2026-11-20)*

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Status:** **PLANNED / NOT IMPLEMENTED — ZERO COMMISSION TESTS EXECUTED IN STEP 09.0 / 09.0.1**

> **Honesty Rule**: The commission subsystem is not yet implemented. Every test case below is **PLANNED** for STEP 09.1–09.6 and STEP 10. All future financial mutation tests MUST execute strictly against dedicated ephemeral local PostgreSQL databases (`tmdemy_step09x_test_<hex>`), never modifying `tmdemy`.

---

## 1. Comprehensive Planned Test Matrix (55 Scenarios)

### Group A — Monetary Math, Rounding & Constraints (Unit + Isolated DB — STEP 09.1)
| # | Scenario | Layer | Expected Result | Status |
|---|---|---|---|---|
| 1 | Default 70/30 split (`400,000 VND`) | Unit + DB | `teacherAmount = 280,000`, `platformAmount = 120,000`, sum `= 400,000`. | PLANNED |
| 2 | Coupon-discounted order (`amount 500k, discount 100k, total 400k`) | Unit + DB | `gross - discount = base = 400k`, `teacher = 280k`, `platform = 120k`. | PLANNED |
| 3 | Small odd-VND rounding (`1`, `3`, `99,999 VND` at `7000/3000` & `3333/6667`) | Unit | `teacher = floor(base * bps / 10000)`, `platform = base - teacher`, exact conservation. | PLANNED |
| 4 | Zero Teacher share (`Order.total = 1 VND` at `7000 bps`) | Unit + DB | Valid `TeacherEarning` (`teacher=0, platform=1, status=AVAILABLE, releasedAt=recognizedAt`), **0 ledger rows**. | PLANNED |
| 5 | `teacherRateBps = 0` (`platformRateBps = 10000`, `total = 300k`) | Unit + DB | Valid `TeacherEarning` (`teacher=0, platform=300k, status=AVAILABLE`), **0 ledger rows**, exact platform conservation. | PLANNED |
| 6 | `teacherRateBps = 10000` (`platformRateBps = 0`, `total = 300k`) | Unit + DB | Valid `TeacherEarning` (`teacher=300k, platform=0`), positive ledger row created. | PLANNED |
| 7 | Large monetary amounts (`9,999,999,999 VND` accepted; `10,000,000,000` rejected) | Unit + DB | Zero overflow within bounds; out-of-range rejected by utility & DB `CHECK`. | PLANNED |
| 8 | Holding period boundaries (`-1`, `0`, `7`, `30`, `31`, `7.5`) | Unit + DB + HTTP | `0`, `7`, `30` accepted; `-1`, `31`, `7.5` rejected by Zod, utility, and DB `CHECK (0..30)`. | PLANNED |
| 9 | Invalid commission BPS (`7000+3001`, negative, float) | Unit + DB | Rejected by Zod, math helper, and DB `CHECK (sum = 10000)`. | PLANNED |
| 10 | Wrong split with correct sum (`base=100k, bps=7000, teacher=75k, platform=25k`) | DB `CHECK` | Physically rejected by `chk_teacher_earning_exact_formula`! | PLANNED |
| 11 | Gross/discount/base mismatch (`gross=500k, discount=100k, base=450k` or `discount > gross`) | DB `CHECK` | Physically rejected by `chk_teacher_earning_gross_discount_base`! | PLANNED |
| 12 | Fractional VND (`100000.50`) | Unit + DB `CHECK` | Rejected by `isInteger()` and `chk_teacher_earning_whole_vnd`! | PLANNED |
| 13 | Unsupported currency (`'USD'`) | DB `CHECK` | Rejected by `chk_teacher_earning_currency_vnd` (`currency = 'VND'`). | PLANNED |

### Group B — Database Immutability, Ownership & Event Integrity (Isolated DB — STEP 09.1)
| # | Scenario | Layer | Expected Result | Status |
|---|---|---|---|---|
| 14 | Zero-value ledger row insert (`all deltas = 0`) | DB `CHECK` + Trigger | Rejected by `chk_teacher_ledger_step09_event_shapes` & insert trigger. | PLANNED |
| 15 | Ledger insert referencing zero-share `TeacherEarning` | DB Trigger | Rejected by `fn_validate_teacher_ledger_against_earning`. | PLANNED |
| 16 | Ledger ownership mismatch (`Teacher B` ledger row pointing to `Teacher A` earning) | DB Composite FK | Rejected by `FOREIGN KEY (earning_id, teacher_id)` (`23503`). | PLANNED |
| 17 | Duplicate `EARNING_RECOGNIZED` with a **different** `idempotencyKey` | DB Unique Index | Rejected by `uq_teacher_ledger_earning_event (earning_id, entry_type)`. | PLANNED |
| 18 | Duplicate `EARNING_RELEASED` with a **different** `idempotencyKey` | DB Unique Index | Rejected by `uq_teacher_ledger_earning_event (earning_id, entry_type)`. | PLANNED |
| 19 | Illegal `UPDATE` / `DELETE` / `TRUNCATE` on `teacher_ledger_entries` | DB Triggers | Blocked with `ERRCODE 42501` (`append-only`). | PLANNED |
| 20 | Illegal mutation of immutable `teacher_earnings` snapshot columns or `DELETE` | DB Trigger | Blocked with `ERRCODE 42501` (`status available -> pending` also blocked). | PLANNED |
| 21 | Illegal mutation of `commission_policies` rate/holding columns or `DELETE` | DB Trigger | Blocked with `ERRCODE 42501`; only `active -> superseded` setting `effective_until` succeeds. | PLANNED |
| 22 | Invalid event bucket shape (e.g., `EARNING_RECOGNIZED` setting both `pending` & `available`, or non-zero `reserved`/`paidOut`) | DB `CHECK` | Rejected by `chk_teacher_ledger_step09_event_shapes`. | PLANNED |
| 23 | `EARNING_RELEASED` without prior pending `EARNING_RECOGNIZED` | DB Trigger | Rejected by `fn_validate_teacher_ledger_against_earning`. | PLANNED |
| 24 | `EARNING_RELEASED` amount mismatch (differs from `teacher_amount`) | DB Trigger | Rejected by `fn_validate_teacher_ledger_against_earning`. | PLANNED |

### Group C — Eligibility, Payment Integration, Activation & Concurrency (Isolated DB + Worker — STEP 09.2)
| # | Scenario | Layer | Expected Result | Status |
|---|---|---|---|---|
| 25 | SePay exact payment completion (`holding = 7d` vs `holding = 0d`) | Isolated DB + Worker | Single tx commits Order, Enrollment, `PaymentTransaction (SUCCESS)`, `TeacherEarning` (with `paymentTransactionId`), and ledger entry. | PLANNED |
| 26 | Zero-VND Free Order (`POST /api/payments/checkout` with 100% coupon / free course) | Isolated DB + HTTP | `0` `TeacherEarning`, `0` ledger entries. | PLANNED |
| 27 | Teacher-approved manual Order (`PUT /api/orders/:id`) | Isolated DB + HTTP | Excluded in SePay-only MVP (`0` earnings); commercial sales analytics unchanged. | PLANNED |
| 28 | Admin-approved manual Order (`PUT /api/orders/:id`) | Isolated DB + HTTP | Excluded in SePay-only MVP (`0` earnings); commercial sales analytics unchanged. | PLANNED |
| 29 | Missing/mismatched SePay `PaymentTransaction` evidence | Isolated DB | Throws `CommissionIntegrityError`; rolls back cleanly. | PLANNED |
| 30 | Duplicate SePay webhook (sequential & concurrent `Promise.all`) | Concurrency | Exactly `1` earning, `1` ledger entry, `0` balance inflation. | PLANNED |
| 31 | Concurrent Order completion & worker retry replay | Concurrency | Advisory lock + `Serializable` + unique guards -> exactly `1` earning. | PLANNED |
| 32 | Conflicting existing earning on `orderId` (different `paymentTransactionId`/`teacherId`) | Isolated DB | Throws `CommissionIntegrityError` (never swallowed as idempotent!). | PLANNED |
| 33 | State A — Commission intentionally disabled (`enabled = false` window) | Isolated DB + Worker | SePay settlement commits normally; `0` earnings; reconciliation classifies `INTENTIONALLY_EXCLUDED_FEATURE_DISABLED`. | PLANNED |
| 34 | State C — Commission enabled with missing active policy | Isolated DB + Worker | Throws `CommissionConfigurationError`; entire tx rolls back; `PaymentWebhookEvent` retries; after Admin fixes policy, durable replay commits cleanly with 0 duplicates! | PLANNED |
| 35 | Policy version swap (`v1 70/30` -> `v2 80/20`) & historical immutability | Isolated DB + HTTP | `v1` superseded; `v2` sole `ACTIVE`; existing `v1` earnings remain `70/30`. | PLANNED |
| 36 | Concurrent policy activation (`v1 -> v2`) racing with SePay settlement | Concurrency | Shared/exclusive `commission-policy:global` lock ensures earning uses strictly all-v1 or all-v2 fields (never hybrid!). | PLANNED |
| 37 | Delayed webhook & pre-activation `PENDING` SePay order settled post-activation | Isolated DB | Settled under policy active at `settledAt`; eligible under forward-only `settledAt >= commissionActivationAt`. | PLANNED |
| 38 | Pre-activation historical `COMPLETED` order & legacy missing `paidAt` | Isolated DB | Forward-only cutoff creates `0` earnings; no backfill. | PLANNED |
| 39 | Course ownership change (before vs after SePay settlement) | Isolated DB | Before: credits new author. After: `TeacherEarning.teacherId` immutable on original seller; new owner cannot view old earning (`403`). | PLANNED |
| 40 | Failed commission insertion & downstream rollback (after earning insert) | Isolated DB | Full atomic rollback: Order stays `PENDING`, Enrollment not created, 0 orphan earnings/ledger rows. | PLANNED |
| 41 | Soft-deleted course, hard-deleted course (`SetNull`), orphan order, revoked enrollment (`CANCELED`) | Isolated DB + HTTP | Soft/hard-deleted courses preserve `TeacherEarning` via `teacherId` + `originalCourseId` + `courseTitleSnapshot`; orphan skipped; revoked enrollment retains earning. | PLANNED |

### Group D — Release Worker, Reconciliation & Performance Benchmarks (Isolated DB — STEP 09.3)
| # | Scenario | Layer | Expected Result | Status |
|---|---|---|---|---|
| 42 | Concurrent release worker sweeps on same matured earning | Concurrency | Conditional update + unique index -> exactly `1` `EARNING_RELEASED` row (`pending=-T, available=+T`). | PLANNED |
| 43 | Release worker starvation prevention (1 poison row + 10 healthy matured rows) | Isolated DB | Poison row isolated into cooldown; all 10 healthy rows release in same sweep; overdue alert raised. | PLANNED |
| 44 | Release worker restart recovery & future-dated exclusion | Isolated DB | Startup sweep releases overdue matured rows; future `availableAt > now` rows untouched; zero-share rows skipped. | PLANNED |
| 45 | Reconciliation: clean state, injected missing earning, zero-share valid/invalid, disabled window, insufficient historical evidence, partial scan completeness | Isolated DB + HTTP | `0` discrepancies on clean data; accurate classification of all 6 categories; `complete: false` reported when `limit` reached; `totalAbsoluteDiscrepancyVnd` != `0` when `+100k` and `-100k` exist; `automaticRepair: false`. | PLANNED |
| 46 | Isolated query performance benchmark (realistic dataset: 10k orders, 10k earnings, 20k ledger entries) | Isolated Benchmark | Measure p50/p95 for SePay settlement + commission tx, ledger balance `SUM`, release sweep, and paginated lists; verify index usage via `EXPLAIN ANALYZE`. | PLANNED |

### Group E — HTTP API Contracts, RBAC, Snapshots & Regressions (STEP 09.4–09.6 & STEP 10)
| # | Scenario | Layer | Expected Result | Status |
|---|---|---|---|---|
| 47 | Static route precedence (`/earnings/overview`, `/statistics`, `/transactions`, `/reconciliation` vs `/:id`) | HTTP Integration | Static routes resolve to intended handlers (not captured as invalid UUID `:id`). | PLANNED |
| 48 | Strict Teacher identity & rejected `teacherId` query param | HTTP Integration | Passing `?teacherId=...` on `/api/teacher/earnings/*` returns `400`; foreign `:id` returns `403`. | PLANNED |
| 49 | Forged JWT role & `INACTIVE` Teacher/Admin accounts | HTTP Integration | `403 Forbidden`; `Cache-Control: no-store`; Active Admin can still view inactive Teacher's preserved liabilities. | PLANNED |
| 50 | Consistent multi-aggregate financial read snapshot (`RepeatableRead`) | HTTP + Concurrency | `periodSummary` vs `currentBalances` (`balanceAsOf`) consistent during concurrent recognition/release; read endpoints cause zero writes. | PLANNED |
| 51 | Monetary decimal-string serialization (large aggregate > `MAX_SAFE_INTEGER` safe handling) | Unit + HTTP | All monetary amounts serialized as exact integer-VND strings (`"280000"`); BPS/counts as integers. | PLANNED |
| 52 | Full STEP 03–08.5 backend (412+), frontend (171+), and browser E2E regressions | Regression | 100% PASS; existing `revenue.totalRevenue` & `netRevenue` untouched. | PLANNED |
| 53 | *(STEP 10 Future)* Concurrent withdrawal requests (5x parallel full balance) | Concurrency | Per-teacher advisory lock allows 1 reservation; 4 fail `409`; `availableBalance >= 0`. | PLANNED (STEP 10) |
| 54 | *(STEP 10 Future)* Partial withdrawal + failed/rejected payout release | Isolated DB | Exact `WITHDRAWAL_RELEASED` restores `reserved -> available`; `paidOutBalance` excluded from unpaid liabilities. | PLANNED (STEP 10) |
| 55 | *(Future Refund Phase)* Refund reversal (pending / available / post-withdrawal) | Unit + Isolated DB | Compensating `EARNING_REVERSAL`; original earning immutable; post-withdrawal blocked for manual review. | PLANNED (FUTURE) |
