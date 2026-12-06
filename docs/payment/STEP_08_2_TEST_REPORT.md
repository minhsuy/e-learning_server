# STEP 08.2 — Financial Analytics & Regression Test Report

Date: 2026-11-19 (`Asia/Ho_Chi_Minh`)
Workspace: `D:\e-learning-project\e-learning_server`

---

## 1. Execution Environment & Isolation Policy

- **Development Database (`tmdemy`)**: Completely untouched by write/fixture suites; zero resets, zero drops, zero historical row modifications.
- **Dedicated Isolated Test Databases Created & Retained**:
  1. `tmdemy_step082_test_16d0839207fc` — Clean empty PostgreSQL database (migrated via `prisma migrate deploy`) used exclusively for `scripts/test_step08_2_financial_analytics.ts` so exact VND monetary totals start from zero rows.
  2. `tmdemy_step072_test_daf1436eb375` — Clean PostgreSQL database (migrated + seeded via isolated runner) used to execute all 8 existing regression suites.
- **Retained Execution Logs**: `docs/payment/logs/STEP_08_2_*.log`.

---

## 2. Actual Executed Commands & Exit Codes

| Command | Exit Code | Duration | Result | Log File |
|---|---:|---:|---|---|
| `npx tsc --noEmit` | `0` | — | 0 TypeScript errors | — |
| `npx prisma validate` | `0` | — | Schema valid | — |
| `npx prisma migrate status` | `0` | — | 17 migrations up to date | — |
| `npx tsx scripts/run_step08_2_isolated_suite.ts` | `0` | ~68s | **All 9 isolated suites passed (390/390)** | See below |
| ↳ `prisma migrate deploy` (analytics DB) | `0` | 2,713ms | 17 migrations applied | `STEP_08_2_analytics_migrations.log` |
| ↳ `tsx scripts/test_step08_2_financial_analytics.ts` | `0` | 5,605ms | **13 passed; 0 failed** | `STEP_08_2_financial_analytics.log` |
| ↳ `prisma migrate deploy` (regression DB) | `0` | 2,646ms | 17 migrations applied | `STEP_08_2_regression_migrations.log` |
| ↳ `tsx scripts/run_step07_2_isolated_regressions.ts --seed` | `0` | 1,637ms | Seeded isolated regression fixtures | `STEP_08_2_regression_seed.log` |
| ↳ `tsx scripts/run_step08_2_isolated_suite.ts --seed-zero-teacher` | `0` | 1,994ms | Seeded persisted active zero-data teacher | `STEP_08_2_regression_seed_zero_teacher.log` |
| ↳ `tsx scripts/test_teacher_statistics_suite.ts` | `0` | 6,232ms | **102/102 passed** | `STEP_08_2_test_teacher_statistics_suite.log` |
| ↳ `tsx scripts/test_step08_1_commerce.ts` | `0` | 6,801ms | **19/19 passed** | `STEP_08_2_test_step08_1_commerce.log` |
| ↳ `tsx scripts/test_step08_1_admin_http.ts` | `0` | 7,723ms | **66/66 passed** | `STEP_08_2_test_step08_1_admin_http.log` |
| ↳ `tsx scripts/test_step03_sepay_payment_core.ts` | `0` | 3,629ms | **44/44 passed** | `STEP_08_2_test_step03_sepay_payment_core.log` |
| ↳ `tsx scripts/test_step04_sepay_webhook.ts` | `0` | 16,847ms | **53/53 passed** | `STEP_08_2_test_step04_sepay_webhook.log` |
| ↳ `tsx scripts/test_step05_payment_reliability.ts` | `0` | 8,083ms | **52/52 passed** | `STEP_08_2_test_step05_payment_reliability.log` |
| ↳ `tsx scripts/test_order_eligibility.ts` | `0` | 2,341ms | **29/29 passed** | `STEP_08_2_test_order_eligibility.log` |
| ↳ `tsx scripts/test_step07_2_payment_instructions.ts` | `0` | 4,540ms | **12/12 passed** | `STEP_08_2_test_step07_2_payment_instructions.log` |

---

## 3. Fixture Design & Expected vs Actual Financial Totals

In `tmdemy_step082_test_16d0839207fc`, 13 orders covering all 15 Section 13.1 scenarios (plus 3 payment transactions, 3 webhook events, 1 revoked enrollment, 1 soft-deleted course, 1 orphan order, and 105 courses for Teacher B) were executed against a real Express HTTP server (`createApp()`):

| Metric | Expected | Actual | Status |
|---|---:|---:|---|
| Platform `netRevenue` (All-time) | `1,390,000` | `1,390,000` | PASS |
| Platform `grossRevenue` (All-time) | `1,740,000` | `1,740,000` | PASS |
| Platform `totalDiscount` (Completed) | `350,000` | `350,000` | PASS |
| `totalOrders` / `completedOrders` / `paidOrders` / `freeOrders` | `13 / 10 / 8 / 2` | `13 / 10 / 8 / 2` | PASS |
| `pendingOrders` (`manualPendingOrders` / `sepayPendingOrders`) | `2 (1 / 1)` | `2 (1 / 1)` | PASS |
| `rejectedOrders` | `1` | `1` | PASS |
| `paymentTasks.reviewCount` / `retryExhaustedCount` | `2 / 1` | `2 / 1` | PASS |
| Method: `sepay_bank_transfer` (5 orders) | `980,000` | `980,000` | PASS |
| Method: `manual_bank_transfer` (1 order) | `200,000` | `200,000` | PASS |
| Method: `free` (2 orders) | `0` | `0` | PASS |
| Method: `legacy_unknown` (2 orders, `paymentMethod = null`) | `210,000` | `210,000` | PASS |
| Teacher A Revenue (includes revoked O14 + soft-deleted O15) | `1,200,000` | `1,200,000` | PASS |
| Teacher B Revenue (course #105 of 105 courses) | `100,000` | `100,000` | PASS |
| Orphan Order Sales Row (`id: null`) | `90,000` | `90,000` | PASS |
| Reconciliation (`Teacher A + Teacher B + Orphan`) | `1,390,000` | `1,390,000` | PASS |

---

## 4. Date, Timezone & Boundary Cases Verified

- **Created-Early, Paid-Later (`O1`: created `2026-11-10`, paid `2026-11-18`)**:
  - Query `2026-11-18` VN with `timeBasis=createdAt` -> `450,000 VND` (excludes `O1`).
  - Query `2026-11-18` VN with `timeBasis=recognizedAt` -> `750,000 VND` (includes `O1`).
- **Strict `paidAt` vs `recognizedAt` All-Time Reconciliation**:
  - `timeBasis=paidAt` -> `1,180,000 VND` (`8` orders), `reporting.undatedLegacyOrders = 2` (`210,000 VND` undated).
  - `timeBasis=recognizedAt` -> `1,390,000 VND` (`10` orders), `reporting.legacyEstimatedOrders = 2`.
- **Midnight VN vs UTC (`2026-11-17T17:00:00Z` = `2026-11-18 00:00:00 VN`)**:
  - `2026-11-17` VN = `210,000` (`O12 + O17` only); `2026-11-17` UTC = `410,000` (includes `O2`).
- **Month & Year Boundaries**:
  - `2025-12-31T17:30:00Z` (`O14`, `180k`) -> bucketed in `2026-01` under `Asia/Ho_Chi_Minh`, `2025-12` under `UTC`.
  - `2026-01-31T17:30:00Z` (`O7`, `250k`) -> bucketed in `2026-02` under `Asia/Ho_Chi_Minh`, `2026-01` under `UTC`.
- **Zero-Filled Buckets, Exact ISO End Timestamp & Error Rejection**:
  - 5-day custom span returned 5 contiguous daily buckets with `0` on empty days.
  - Exact ISO `endDate=2026-11-17T17:00:00.000Z` excluded `17:00:00Z` (did NOT add `+1 day`).
  - Invalid calendar date (`2026-02-31`), reversed range, and >5-year range all returned HTTP `400`.

---

## 5. Real HTTP RBAC, Security & Snapshot Immutability

- **HTTP Authorization**:
  - Unauthenticated -> `401` on all analytics & order detail routes.
  - Regular `USER` -> `403` on Admin/Teacher analytics; `200` on own order; `403` on foreign order.
  - `INACTIVE` `ADMIN` & `INACTIVE` `TEACHER` -> `403 Forbidden`.
  - Forged `ADMIN` JWT & Forged `TEACHER` JWT (signed for real `USER` ID) -> `403 Forbidden`.
  - Cross-Teacher access (Teacher A -> Teacher B `courseId` / `course-performance` / `GET /api/orders/:id`) -> `403 Forbidden`.
  - `GET /api/orders/:id`: `referenceCode` visible ONLY to `ADMIN`; stripped for `TEACHER` and `USER`; `rawPayload` and `accountNumber` NEVER exposed.
  - `Cache-Control: no-store` verified on Admin, Teacher, and Order detail HTTP responses.
- **Data Integrity (Section 14)**:
  - SHA-256 snapshot of all rows across `orders`, `payment_transactions`, `payment_webhook_events`, `enrollments`, `coupons`, and `courses(sold, isDestroyed)` matched bit-for-bit before and after all analytics HTTP calls (`6.1 PASS`).

---

## 6. Failures Diagnosed & Resolved During Verification

1. **PostgreSQL Session Timezone Shift in `$queryRaw` WHERE Clauses**:
   - *Failure*: Test `4.1` returned `1,020,000` instead of `1,200,000` when querying `startDate=2026-01-01` VN for `O14` (`2025-12-31T17:30:00Z`).
   - *Root Cause*: `o.paid_at` / `o.created_at` are `TIMESTAMP WITHOUT TIME ZONE` stored in UTC; comparing directly to a JS `Date` parameter in `$queryRaw` caused PostgreSQL on a UTC+07 host to interpret the column in local time (+7h shift).
   - *Fix*: Wrapped all raw SQL date predicates with `AT TIME ZONE 'UTC'` (`(${targetDateCol} AT TIME ZONE 'UTC') >= ${startDate} AND (${targetDateCol} AT TIME ZONE 'UTC') < ${endDate}`). Re-run passed `1,200,000` exact!
2. **Legacy Teacher Test Fixture Used Non-Existent Teacher UUID**:
   - *Failure*: `test_teacher_statistics_suite.ts` Requirement 12 tested zero-data metrics with an unpersisted UUID (`00000000-0000-4000-8000-000000000001`), which our new persisted `ACTIVE` `TEACHER` check legitimately rejected with `403`.
   - *Resolution*: Preserved strict production security; seeded `00000000-0000-4000-8000-000000000001` as an `ACTIVE` `TEACHER` in the isolated regression DB and excluded it from Teacher A/B discovery in `scripts/test_teacher_statistics_suite.ts`. All 102/102 tests passed!

---

## 7. Remaining Limitations

- Frontend tests / build were not run because **zero Frontend source code files were modified** (only copied markdown API documentation in `../e-learning/api/` was synchronized).
- No production-scale multi-million-row `EXPLAIN ANALYZE` benchmark was conducted; composite reporting index `(status, paid_at)` remains a future optional migration if order volume grows significantly.
