# STEP 08.2 — Teacher Analytics Report

Date: 2026-11-19 (`Asia/Ho_Chi_Minh`)
Scope: Audit & Upgrade of All Six Existing Teacher Statistics Endpoints

---

## 1. All Six Existing Teacher Endpoints Audited & Reused

| # | Route | Controller / Service / Repository | STEP 08.2 Status |
|---|---|---|---|
| 1 | `GET /api/teacher/statistics/overview` | `getTeacherOverviewController` / `getTeacherOverviewService` / `getTeacherOverviewMetrics` | **Upgraded** (historical revenue retained, `paidOrders`/`freeOrders`, persisted ACTIVE TEACHER check, `no-store`) |
| 2 | `GET /api/teacher/statistics/revenue` | `getTeacherRevenueController` / `getTeacherRevenueService` / `getTeacherRevenueStats` | **Upgraded** (`timeBasis`, `timezone`, UTC-safe SQL, zero-filled timeline, `methodBreakdown`, `paidOrders`/`freeOrders`, soft-deleted course history retained, `no-store`) |
| 3 | `GET /api/teacher/statistics/courses` | `getTeacherCoursesStatsController` / `getTeacherCoursesStatsService` / `getTeacherCoursesStats` | **Upgraded** (subqueries scoped to `c_sub.author_id = teacherId`, tie-breaker `, c.id ASC`, `paidOrders`/`freeOrders`, >100 course scale verified, `no-store`) |
| 4 | `GET /api/teacher/statistics/enrollments` | `getTeacherEnrollmentStatsController` / `getTeacherEnrollmentStatsService` / `getTeacherEnrollmentStats` | **Upgraded** (Vietnam timezone alignment, UTC-safe SQL predicate, `c.is_destroyed = false` cohort consistency, persisted ACTIVE TEACHER check, `no-store`) |
| 5 | `GET /api/teacher/statistics/learning` | `getTeacherLearningStatsController` / `getTeacherLearningStatsService` / `getTeacherLearningStats` | **Audited & Hardened** (persisted ACTIVE TEACHER check, `no-store`; learning metrics preserved intact) |
| 6 | `GET /api/teacher/statistics/course-performance/:courseId` | `getCoursePerformanceController` / `getCoursePerformanceService` / `getCoursePerformanceStats` | **Upgraded** (early existence/ownership check BEFORE 9 parallel aggregations, `paidOrders`/`freeOrders` in `overview.revenue`, persisted ACTIVE TEACHER check, `no-store`) |

---

## 2. Before vs After Revenue & Query Behavior

| Area | Before (Pre-STEP 08.2) | After (STEP 08.2) |
|---|---|---|
| **Soft-deleted Courses (`isDestroyed = true`)** | `getTeacherOverviewMetrics` and `getTeacherRevenueStats` filtered `course.isDestroyed = false`, silently erasing historical revenue when a course was soft-deleted. | Order revenue queries filter strictly by `course.authorId = teacherId` (retaining historical completed sales), while catalog counts (`courses.total/approved/pending/rejected`) remain filtered by `isDestroyed = false`. |
| **Revenue Date Basis & Timezone** | Used `o.created_at` with host-local JS `setDate` (producing 8 days for `7days`, 31 days for `30days`) and raw `DATE_TRUNC` without timezone conversion. | Uses `resolveAnalyticsDateRange` (`Asia/Ho_Chi_Minh` default, exact calendar ranges, `[start, end)` UTC instants), wraps SQL columns with `AT TIME ZONE 'UTC'`, supports `timeBasis` (`createdAt`, `recognizedAt`, `paidAt`) and `timezone`, and zero-fills continuous timelines. |
| **Payment Method & Free Order Clarity** | Combined SePay, manual, free, and legacy null methods into a single `totalRevenue` / `totalOrders`. | Adds `paidOrders`, `freeOrders` across overview/revenue/courses/course-performance and `methodBreakdown[]` (`sepay_bank_transfer`, `manual_bank_transfer`, `free`, `legacy_unknown`) + `reporting` metadata on `/revenue`. |
| **Course Ranking Subquery Performance** | `getTeacherCoursesStats` scanned the entire platform's `enrollments`, `orders`, and `ratings` tables inside `LEFT JOIN` subqueries before filtering `c.author_id` externally. | All three aggregation subqueries (`e_agg`, `o_agg`, `r_agg`) join `courses c_sub` and filter `WHERE c_sub.author_id = ${teacherId}::uuid`, plus deterministic tie-breaker `, c.id ASC`. |
| **Course Performance Authorization Order** | Executed all 9 parallel DB aggregations first, then checked `result.course.authorId !== teacherId`. | Verifies persisted `ACTIVE` `TEACHER` and checks `findCourseById(courseId)` (`404`/`403`) **before** launching the 9 heavy aggregations. |
| **Persisted Account Verification** | Relied on JWT `role: 'teacher'` claim alone. | All 6 services verify persisted `actor.status === 'ACTIVE' && actor.role === 'TEACHER'` via `findPaymentBuyer(teacherId, tx ?? prisma)`. |

---

## 3. Teacher Ownership Isolation & Legacy Handling

- **Strict Isolation**: Every endpoint derives `teacherId` solely from verified JWT `req.user.userId`, rechecks persisted `ACTIVE` `TEACHER` status in PostgreSQL, and filters all SQL/Prisma queries by `Course.authorId = teacherId`.
- **Cross-Teacher Access Blocked**: Foreign `courseId` on `/revenue`, `/enrollments`, `/learning`, and `/course-performance/:courseId` returns `403 Forbidden`.
- **Order Detail Integration (`GET /api/orders/:id`)**: Teachers can inspect details only for orders belonging to courses they author; `referenceCode`, `rawPayload`, `accountNumber`, and bank credentials are never exposed to teachers.
- **Scale Beyond 100 Courses**: Verified with 105 courses for Teacher B; revenue on course #105 is aggregated in both `/overview` and `/courses` without truncation.
- **Non-Commission Guarantee**: Teacher revenue represents sales attribution only; no commission, salary, or payout balance is calculated.

---

## 4. Verification Summary

- Verified in isolated database (`test_step08_2_financial_analytics.ts`):
  - Exact revenue totals across SePay, manual, coupon-discounted, free, legacy null, revoked-enrollment, and soft-deleted course fixtures.
  - `INACTIVE` teacher (`403`), forged `teacher` JWT (`403`), cross-teacher access (`403`), empty-data teacher (`200` with zero metrics, no `NaN`), >100 courses pagination (`105` total).
- Verified existing `test_teacher_statistics_suite.ts` (102/102 assertions passed after seeding the zero-data fixture teacher as an `ACTIVE` `TEACHER` row to satisfy the strengthened persisted-actor check).
