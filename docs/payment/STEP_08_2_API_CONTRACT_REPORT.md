# STEP 08.2 — API Contract & Compatibility Report

Date: 2026-11-19 (`Asia/Ho_Chi_Minh`)
Scope: Backend Analytics & Read-Only Order Detail Contracts, Compatibility Analysis & Frontend Handoff

---

## 1. Exact Mounted Routes Inventory

| Method | Route | Change Type | Auth / Role | Cache Policy |
|---|---|---|---|---|
| `GET` | `/api/admin/statistics/financial` | Extended (additive query params & DTO fields) | JWT + Persisted `ACTIVE` `ADMIN` | `Cache-Control: no-store` |
| `GET` | `/api/admin/statistics/sales` | **New** (minimal read-only course/teacher breakdown) | JWT + Persisted `ACTIVE` `ADMIN` | `Cache-Control: no-store` |
| `GET` | `/api/admin/dashboard/summary` | Extended (additive pending split & `paymentTasks`) | JWT + Persisted `ACTIVE` `ADMIN` | `Cache-Control: no-store` |
| `GET` | `/api/coupons/admin/statistics` | Hardened (persisted `ACTIVE` `ADMIN`, `no-store`) | JWT + Persisted `ACTIVE` `ADMIN` | `Cache-Control: no-store` |
| `GET` | `/api/admin/coupons/statistics` | Hardened (alias of above) | JWT + Persisted `ACTIVE` `ADMIN` | `Cache-Control: no-store` |
| `GET` | `/api/teacher/statistics/overview` | Extended (`paidOrders`, `freeOrders`, historical retention) | JWT + Persisted `ACTIVE` `TEACHER` | `Cache-Control: no-store` |
| `GET` | `/api/teacher/statistics/revenue` | Extended (`timeBasis`, `timezone`, `methodBreakdown`, `reporting`, zero-filled timeline) | JWT + Persisted `ACTIVE` `TEACHER` | `Cache-Control: no-store` |
| `GET` | `/api/teacher/statistics/courses` | Extended (`paidOrders`, `freeOrders`, tie-breaker sorting) | JWT + Persisted `ACTIVE` `TEACHER` | `Cache-Control: no-store` |
| `GET` | `/api/teacher/statistics/enrollments` | Refined (VN timezone alignment, cohort consistency) | JWT + Persisted `ACTIVE` `TEACHER` | `Cache-Control: no-store` |
| `GET` | `/api/teacher/statistics/learning` | Hardened (persisted `ACTIVE` `TEACHER`, `no-store`) | JWT + Persisted `ACTIVE` `TEACHER` | `Cache-Control: no-store` |
| `GET` | `/api/teacher/statistics/course-performance/:courseId` | Extended (`paidOrders`, `freeOrders`, early ownership check) | JWT + Persisted `ACTIVE` `TEACHER` (course author) | `Cache-Control: no-store` |
| `GET` | `/api/orders/:id` | **New** (read-only order detail with payment summary & sanitized transactions) | JWT + Persisted `ACTIVE` (`ADMIN` / owning `TEACHER` / owning `USER`) | `Cache-Control: no-store` |

---

## 2. Backward Compatibility Decisions

1. **Zero Breaking Changes to Existing Frontend Consumers**:
   - Audited Frontend read-only (`D:\e-learning-project\e-learning\src\types\admin-dashboard.ts`, `teacher-statistics.ts`, `src\services\admin-dashboard.service.ts`, `teacher-statistics.service.ts`).
   - All existing response envelopes (`{ success, message, data }`), existing property names, and existing numeric types (`Number`) are 100% preserved.
   - Default `timeBasis` remains `createdAt`, default Admin `timeRange` remains `all`, and default Teacher `period` remains `30days` so existing charts and KPIs do not silently shift behavior before Frontend STEP 08.3 opts into `timeBasis=recognizedAt` or `paidAt`.
2. **Additive Extensions Only**:
   - Admin Financial: adds `paidOrders`, `freeOrders`, `totalDiscount`, `reporting`, `methodBreakdown`, `revenueTimeline`.
   - Admin Summary: adds `counts.manualPendingOrders`, `counts.sepayPendingOrders`, `paymentTasks`.
   - Teacher Overview/Revenue/Courses/Performance: adds `paidOrders`, `freeOrders`, `methodBreakdown`, `reporting`.
3. **No Frontend Source Code Modified**:
   - Because all extensions are strictly backward-compatible and additive, no Frontend TypeScript source files or UI components were altered in STEP 08.2. Existing Frontend dashboards continue operating with zero regression.
4. **No Financial Mutation Endpoints Created**:
   - Every new or modified endpoint is `GET` (strictly read-only). SePay checkout, webhook ingestion, reconciliation, and STEP 08.1 order/enrollment mutation contracts remain completely untouched.

---

## 3. API Documentation Synchronization

Updated Backend documentation and synchronized copies to Frontend `api/` directory:

- Backend:
  - `docs/api/ADMIN_API.md` (Section 4 updated with STEP 08.2 params, DTOs, `GET /api/admin/statistics/sales`, security & caching rules)
  - `docs/api/TEACHER_STATISTICS_API.md` (updated auth policy, `paidOrders`/`freeOrders`, `timeBasis`/`timezone`, `methodBreakdown`, zero-filled timeline)
  - `docs/api/ORDER_API.md` & `api/ORDER_API.md` (Section 5 added for `GET /api/orders/:id`)
  - `api/payment/STEP_08_2_FINANCIAL_ANALYTICS_API.md` (new consolidated financial analytics specification)
- Frontend Copied Docs Synchronized:
  - `../e-learning/api/ADMIN_API.md`
  - `../e-learning/api/TEACHER_STATISTICS_API.md`
  - `../e-learning/api/ORDER_API.md`
  - `../e-learning/api/payment/STEP_08_2_FINANCIAL_ANALYTICS_API.md`

---

## 4. Frontend Handoff Notes for STEP 08.3 / 08.4

- Existing dashboards work immediately without code changes.
- In STEP 08.3, Frontend Admin & Teacher portals can opt in to:
  - Passing `timeBasis=recognizedAt` (or `paidAt`) and `timezone=Asia/Ho_Chi_Minh` to `/api/admin/statistics/financial` and `/api/teacher/statistics/revenue`.
  - Displaying `methodBreakdown`, `paidOrders` vs `freeOrders`, and `reporting.legacyEstimatedOrders` notices.
  - Calling `GET /api/admin/statistics/sales?groupBy=course|teacher` for Top Courses / Teacher Sales tables (clearly labeled as *Course Sales*, never *Payout/Commission*).
  - Calling `GET /api/orders/:id` in Order detail drawers to show `paymentSummary` and sanitized `transactions` (respecting role visibility of `referenceCode`).
  - Surfacing `counts.manualPendingOrders`, `counts.sepayPendingOrders`, and `paymentTasks.reviewCount` in Admin Dashboard operational widgets.
