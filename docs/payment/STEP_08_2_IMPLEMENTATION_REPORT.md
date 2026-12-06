# STEP 08.2 — Financial Analytics Backend Implementation Report

Date: 2026-11-19 (`Asia/Ho_Chi_Minh`)
Status: **COMPLETE (ALL CRITERIA PASS)**
Backend Workspace: `D:\e-learning-project\e-learning_server`
Frontend Workspace (Read-Only Audit + Copied Docs Sync): `D:\e-learning-project\e-learning`

---

## 1. Objective

Audit, correct, and extend TMdemy's existing Admin and Teacher Backend Analytics capabilities to accurately support the SePay bank-transfer payment integration, enforce explicit financial reporting semantics and timezone/date boundaries, strengthen persisted-role isolation, and provide justified minimal read-only capabilities without rebuilding existing dashboards or mutating historical financial data.

---

## 2. Source Audit Summary

- Inspected `AGENTS.md`, `docs/payment/STEP_08_0_*.md`, `api/payment/STEP_08_1_COMMERCE_API.md`, `prisma/schema.prisma`, Admin/Teacher/Order routes, controllers, services, functional repositories, and middlewares.
- Inspected Frontend analytics contracts in read-only mode (`src/types/admin-dashboard.ts`, `src/types/teacher-statistics.ts`, `src/services/admin-dashboard.service.ts`, `src/services/teacher-statistics.service.ts`) confirming 100% additive backward compatibility.

---

## 3. STEP 08.1 Prerequisite Verification

Verified against source code, `api/payment/STEP_08_1_COMMERCE_API.md`, and live isolated execution of `scripts/test_step08_1_commerce.ts` (19/19 PASS) and `scripts/test_step08_1_admin_http.ts` (66/66 PASS):

1. **Manual Order Transitions**: Serializable conditional transitions in `transitionPendingManualOrder`; SePay orders blocked (`400`); completed/rejected orders cannot reopen (`409`). **VERIFIED.**
2. **Enrollment Revocation**: `DELETE /api/enrollments/course/:id/:userId` retains Enrollment with `status = CANCELED` and preserves Orders, PaymentTransactions, Coupons, and Course.sold. **VERIFIED.**
3. **Order Metadata (`paymentMethod`, `paidAt`, `paymentCode`, `expiresAt`)**: Exposed cleanly on Order responses; legacy `null` methods remain `null` without inference. **VERIFIED.**
4. **Teacher Scope & Course Status Filter**: `GET /api/orders` uses relational `course.authorId` without the 100-course cap; Teacher course status raw SQL uses mapped lowercase `"CourseStatus"`. **VERIFIED.**
5. **Baseline Health**: `npx tsc --noEmit`, `npx prisma validate`, and `npx prisma migrate status` all exit `0`.

---

## 4. Confirmed Defects Fixed

1. **Creation-Only Date Attribution**: Revenue analytics previously used only `Order.createdAt`. Added opt-in `timeBasis` (`createdAt`, `recognizedAt`, `paidAt`) with explicit `legacyEstimatedOrders` and `undatedLegacyOrders` reconciliation.
2. **Timezone & PostgreSQL Session-TZ Shift**: Fixed host-local JS date arithmetic (`7days` returning 8 days, `30days` returning 31 days), exact ISO `endDate` over-expansion, and raw SQL `TIMESTAMP WITHOUT TIME ZONE` UTC interpretation (`AT TIME ZONE 'UTC'`), defaulting to `Asia/Ho_Chi_Minh` with zero-filled timelines.
3. **Soft-Deleted Course Revenue Loss**: Removed `course.isDestroyed = false` from Teacher order revenue aggregations so historical completed sales are never silently erased.
4. **Opaque Payment Method & Free Order Mixing**: Added `paidOrders`, `freeOrders`, `totalDiscount`, and `methodBreakdown[]` (`sepay_bank_transfer`, `manual_bank_transfer`, `free`, `legacy_unknown`) across Admin & Teacher analytics.
5. **Admin Dashboard Pending Task Conflation**: Separated `manualPendingOrders` from `sepayPendingOrders` and added `paymentTasks: { reviewCount, retryExhaustedCount }`.
6. **Platform-Wide Subquery Scans in Teacher Course Ranking**: Scoped `e_agg`, `o_agg`, and `r_agg` in `getTeacherCoursesStats` to `c_sub.author_id = teacherId` and added deterministic tie-breaker `, c.id ASC`.
7. **Late Authorization on Course Performance**: Moved `findCourseById` existence/ownership checks ahead of the 9 parallel aggregations in `getCoursePerformanceService`.
8. **JWT-Only Role Trust & Missing `no-store` Cache Policy**: Enforced persisted `ACTIVE` user + role verification via `findPaymentBuyer` across Admin Statistics, Teacher Statistics, and `GET /api/orders/:id`, and added `Cache-Control: no-store` headers on all financial reporting responses.

---

## 5. Financial Semantics Decisions

See [STEP_08_2_REVENUE_SEMANTICS.md](./STEP_08_2_REVENUE_SEMANTICS.md) for full policy and worked examples:
- Canonical revenue = `SUM(Order.total)` on `orders.status = COMPLETED` (never summed from `payment_transactions`).
- Duplicate webhooks, overpayments (`PENDING_MANUAL_REVIEW`), pending, expired, and rejected orders are strictly excluded from revenue.
- Free orders (`total = 0`) contribute `0 VND` and are separated as `freeOrders` vs `paidOrders`.
- Revoked enrollments (`CANCELED`) and soft-deleted courses (`isDestroyed = true`) retain historical sales.
- Teacher revenue = course sales attribution only (not commission/salary/payout).

---

## 6. Files Created & Modified

### Created
- `src/utils/dateAnalytics.ts`
- `scripts/test_step08_2_financial_analytics.ts`
- `scripts/run_step08_2_isolated_suite.ts`
- `api/payment/STEP_08_2_FINANCIAL_ANALYTICS_API.md` (and synced copy in `../e-learning/api/payment/`)
- `docs/payment/STEP_08_2_REVENUE_SEMANTICS.md`
- `docs/payment/STEP_08_2_ADMIN_ANALYTICS_REPORT.md`
- `docs/payment/STEP_08_2_TEACHER_ANALYTICS_REPORT.md`
- `docs/payment/STEP_08_2_API_CONTRACT_REPORT.md`
- `docs/payment/STEP_08_2_TEST_REPORT.md`
- `docs/payment/STEP_08_2_IMPLEMENTATION_REPORT.md`

### Modified
- `src/repositories/adminStatistic.repository.ts`
- `src/services/adminStatistic.service.ts`
- `src/controller/adminStatistic.controller.ts`
- `src/middlewares/admin.middleware.ts`
- `src/routes/admin.route.ts`
- `src/repositories/teacherStatistic.repository.ts`
- `src/services/teacherStatistic.service.ts`
- `src/controller/teacherStatistic.controller.ts`
- `src/middlewares/teacherStatistic.middleware.ts`
- `src/repositories/order.repository.ts`
- `src/services/order.service.ts`
- `src/controller/order.controller.ts`
- `src/routes/order.route.ts`
- `scripts/test_teacher_statistics_suite.ts` (1-line fixture exclusion for isolated zero-data teacher ID)
- `docs/api/ADMIN_API.md`, `docs/api/TEACHER_STATISTICS_API.md`, `docs/api/ORDER_API.md`, `api/ORDER_API.md` (and synced copies in `../e-learning/api/`)

---

## 7. Admin Analytics Changes

- Extended `GET /api/admin/statistics/financial` with `timeBasis`, `timezone`, `paymentMethod`, `granularity`, `teacherId`, `courseId`, `paidOrders`, `freeOrders`, `totalDiscount`, `reporting`, `methodBreakdown`, and zero-filled `revenueTimeline`.
- Mounted minimal read-only `GET /api/admin/statistics/sales` (`groupBy=course|teacher`, orphan-safe pagination, deterministic sorting).
- Extended `GET /api/admin/dashboard/summary` with `manualPendingOrders`, `sepayPendingOrders`, and `paymentTasks` (`reviewCount`, `retryExhaustedCount`).
- Hardened all 4 Admin analytics endpoints with persisted `ACTIVE` `ADMIN` verification and `Cache-Control: no-store`.

---

## 8. Teacher Analytics Changes

- Audited and upgraded all 6 existing `/api/teacher/statistics/*` endpoints (`overview`, `revenue`, `courses`, `enrollments`, `learning`, `course-performance/:courseId`) with persisted `ACTIVE` `TEACHER` checks, `Cache-Control: no-store`, historical soft-deleted course sales retention, `paidOrders`/`freeOrders`, `methodBreakdown`, `timeBasis`/`timezone`, zero-filled timelines, scoped subqueries, deterministic sorting, and early course-performance ownership enforcement.

---

## 9. New & Extended API Contracts

- **New Read-Only Routes**:
  - `GET /api/admin/statistics/sales`
  - `GET /api/orders/:id` (Admin / owning Teacher / owning Student with sanitized transactions and Admin-only `referenceCode`)
- **Extended Existing Routes**: `GET /api/admin/statistics/financial`, `GET /api/admin/dashboard/summary`, `GET /api/teacher/statistics/overview`, `GET /api/teacher/statistics/revenue`, `GET /api/teacher/statistics/courses`, `GET /api/teacher/statistics/course-performance/:courseId`.

---

## 10. Security & Data Integrity

- **Persisted Role & Status Verification**: Inactive users and forged JWT roles are rejected (`403`) on all Admin analytics, Teacher analytics, and Order detail endpoints.
- **No Sensitive Leakage**: `rawPayload`, `accountNumber`, `subAccount`, and webhook secrets are excluded from every projection; `referenceCode` is restricted exclusively to `ADMIN`.
- **No-Store Caching**: `Cache-Control: no-store` applied to every financial reporting and order detail response.
- **Read-Only Immutability**: Verified via bit-for-bit SHA-256 snapshot comparison across all financial tables before and after analytics calls.

---

## 11. Database / Schema Changes

**None.** Zero Prisma schema modifications and zero new database migrations were required.

---

## 12. Test Results

- `npx tsc --noEmit`: **EXIT 0** (0 errors)
- `npx prisma validate` & `npx prisma migrate status`: **EXIT 0** (17 migrations up to date)
- **Isolated STEP 08.2 Suite** (`tmdemy_step082_test_16d0839207fc`): **13/13 PASS (0 failed)**
- **Isolated Regressions** (`tmdemy_step072_test_daf1436eb375`): **377/377 PASS (0 failed)** across 8 suites (`test_teacher_statistics_suite` 102/102, `test_step08_1_commerce` 19/19, `test_step08_1_admin_http` 66/66, `test_step03_sepay_payment_core` 44/44, `test_step04_sepay_webhook` 53/53, `test_step05_payment_reliability` 52/52, `test_order_eligibility` 29/29, `test_step07_2_payment_instructions` 12/12).
- **Combined Total**: **390/390 PASS, 0 FAIL**.

---

## 13. Backward Compatibility

100% backward compatible with all existing Frontend Admin and Teacher dashboards. No existing field names, response shapes, or default query semantics were broken. No Frontend code changes were required.

---

## 14. Unresolved Risks & Explicit Limitations

1. **Refunds & Chargebacks**: Not modeled in current schema; revoking an enrollment does not create a negative revenue adjustment.
2. **Teacher Commission & Payouts**: Explicitly out of scope; teacher revenue reflects course sales attribution only.
3. **Historical Seller Attribution**: Orders do not store a historical seller snapshot; teacher attribution reflects current `Course.authorId`.
4. **High-Volume Indexing**: No new composite `(status, paid_at)` index was added (schema freeze); monitor query plans if order count scales into tens of thousands.

---

## 15. Readiness for STEP 08.3

**READY.** Backend financial analytics semantics, timezone/date handling, role isolation, order detail inspection, API documentation, and synchronized Frontend API docs are verified and ready for Frontend STEP 08.3 integration.
