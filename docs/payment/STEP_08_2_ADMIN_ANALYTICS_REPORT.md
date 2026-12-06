# STEP 08.2 — Admin Analytics Report

Date: 2026-11-19 (`Asia/Ho_Chi_Minh`)
Scope: Existing Admin Financial, Dashboard, Coupon Analytics & New Read-Only Sales Breakdown

---

## 1. Reused Existing Admin Endpoints

All existing mounted Admin analytics endpoints were audited and reused in place (no duplicate controllers/services or dashboard rebuilds):

1. `GET /api/admin/statistics/financial` (`getAdminFinancialStatsController` -> `getAdminFinancialStatsService` -> `getAdminFinancialStatsRepo`)
2. `GET /api/admin/dashboard/summary` (`getAdminDashboardSummaryController` -> `getAdminDashboardSummaryService` -> `getAdminDashboardSummaryRepo`)
3. `GET /api/coupons/admin/statistics` & alias `GET /api/admin/coupons/statistics` (`getAdminCouponStatsController` -> `getAdminCouponStatsService` -> `getAdminCouponStatsRepo`)

---

## 2. Confirmed Defects Corrected

1. **Creation-Only Time Basis**: Financial revenue stats previously filtered and grouped exclusively by `Order.createdAt`. Added optional `timeBasis` (`createdAt` default for compatibility, `recognizedAt` = `COALESCE(paid_at, created_at)` with `legacyEstimatedOrders`, `paidAt` strict with `undatedLegacyOrders`).
2. **Host/UTC Timezone Misalignment**: Raw SQL `DATE_TRUNC` and range predicates lacked explicit timezone handling (`Asia/Ho_Chi_Minh`) and failed to interpret UTC `TIMESTAMP WITHOUT TIME ZONE` columns via `AT TIME ZONE 'UTC'`, causing 7-hour boundary shifts on UTC+07:00 hosts. Fixed in both predicates and `DATE_TRUNC` projections.
3. **ISO Timestamp Over-Expansion & Weak Date Validation**: Exact ISO-8601 `endDate` values previously had `+1 day` blindly appended, and invalid calendar dates (`2026-02-31`) or unbounded multi-decade custom ranges were not rejected. Fixed via `src/utils/dateAnalytics.ts` and validated in the service layer (HTTP `400`).
4. **Mixed Pending Task Counts**: `GET /api/admin/dashboard/summary` previously reported all `PENDING` orders (including automated SePay checkout orders awaiting bank transfer) as manual `order_fulfillment` tasks and had no visibility into `PENDING_MANUAL_REVIEW` payment transactions or `FAILED` webhook events. Split into `manualPendingOrders`, `sepayPendingOrders`, and `paymentTasks: { reviewCount, retryExhaustedCount }`.
5. **Missing Method & Paid/Free Decomposition**: Financial stats mixed SePay, manual, free, and null legacy methods into one opaque total. Added `paidOrders`, `freeOrders`, `totalDiscount`, `methodBreakdown[]`, and zero-filled `revenueTimeline[]`.
6. **JWT-Only Role Trust & Missing Cache Headers**: Admin analytics relied solely on JWT role claims without verifying persisted `ACTIVE` `ADMIN` state in PostgreSQL, and did not emit `Cache-Control: no-store`. Added persisted actor verification via `findPaymentBuyer` and `Cache-Control: no-store` across all Admin analytics controllers.

---

## 3. Justified New Read-Only Endpoint

### `GET /api/admin/statistics/sales`
- **Justification**: STEP 08.0 identified that Admin lacked DB-aggregated top-selling courses and sales-by-teacher reporting over selectable time windows (relying on `Course.sold` is invalid for time-bounded commercial revenue). Extending `/statistics/financial` with paginated multi-group tables would bloat the KPI summary payload; therefore one minimal, read-only breakdown endpoint was mounted on `adminRouter` following the existing `/api/admin/statistics/*` convention.
- **Capabilities**:
  - `groupBy=course` (with teacher attribution and explicit orphan order row `id: null` counted accurately via `COUNT(DISTINCT COALESCE(o.course_id::text, '__ORPHAN__'))`).
  - `groupBy=teacher` (aggregated across authored courses with `courseCount`, `revenue`, `grossSales`, `discount`, `completedOrders`, `paidOrders`, `freeOrders`).
  - Deterministic pagination (`page`, `limit <= 100`) and tie-break sorting (`sortBy`, `order`, `, "id" ASC NULLS LAST`).
  - Supports `timeRange`, `startDate`, `endDate`, `timeBasis`, `timezone`, and `paymentMethod`.

---

## 4. Query, Aggregation & DTO Changes

- **Files Modified**:
  - `src/utils/dateAnalytics.ts` (new shared utility)
  - `src/repositories/adminStatistic.repository.ts`
  - `src/services/adminStatistic.service.ts`
  - `src/controller/adminStatistic.controller.ts`
  - `src/middlewares/admin.middleware.ts`
  - `src/routes/admin.route.ts`
- **Backward Compatibility**: All existing DTO fields (`grossRevenue`, `netRevenue`, `totalOrders`, `completedOrders`, `pendingOrders`, `rejectedOrders`, `averageOrderValue`, `revenueByMonth`, `counts`, `financials`, `pendingTasks`, `recentUsers`) remain unchanged in name, type, and default semantics. Every new field is strictly additive.
- **Zero Schema Changes**: No Prisma models, columns, or indexes were altered.

---

## 5. Authorization & Verification Summary

- Verified via real HTTP requests against isolated PostgreSQL test database (`scripts/test_step08_2_financial_analytics.ts`):
  - Active `ADMIN`: `200 OK` + `Cache-Control: no-store` + exact mathematical totals.
  - Unauthenticated: `401 Unauthorized`.
  - Regular `USER`: `403 Forbidden`.
  - `INACTIVE` `ADMIN`: `403 Forbidden`.
  - Forged `ADMIN` JWT (real DB `USER` signed with `role: 'admin'`): `403 Forbidden`.
  - Invalid calendar dates, reversed dates, spans > 5 years, bad UUIDs: `400 Bad Request`.
  - Existing Admin HTTP regression suite (`test_step08_1_admin_http.ts`): verified in isolated regression DB.
