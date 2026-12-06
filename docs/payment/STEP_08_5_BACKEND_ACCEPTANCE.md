# STEP 08.5 — Backend Payment & Analytics Acceptance Report

**Date:** 2026-11-19 (`Asia/Ho_Chi_Minh`)  
**Workspace:** `D:\e-learning-project\e-learning_server`  
**Overall Backend Acceptance Status:** **PASS (Isolated DB + HTTP + Regression + Security Verified; Live External SePay Provider NOT VERIFIED)**

---

## 1. Test Environment & Financial Safety Verification

Pre-flight verification performed before any mutation test:
- **Configured Dev Database Target:** `localhost:5432/tmdemy` (`NODE_ENV` unset, Express dev server active on port `3002` with live PostgreSQL connections and background SePay webhook worker).
- **Payment Environment State (Sanitized):** `SEPAY_API_KEY` configured (`true`); `SEPAY_USER_API_TOKEN` not configured (`NOT_CONFIGURED` for live v2 reconciliation); no raw keys, passwords, bank numbers, or JWT secrets printed or logged.
- **Database Protection Enforcement:**
  - Zero mutating commands (`prisma migrate reset`, `TRUNCATE`, destructive seeds, or mass `DELETE`) were executed against `/tmdemy`.
  - All automated mutation and integration tests ran exclusively against dedicated ephemeral PostgreSQL databases created on localhost:
    - `tmdemy_step082_test_faa18fbf8b93` (isolated STEP 08.2 financial analytics verification)
    - `tmdemy_step072_test_f5e2c2f17a1f` (isolated regression suite database)
    - `tmdemy_step085_test_15a5d787f6af` (isolated STEP 08.5 cross-layer acceptance + browser E2E database, dropped automatically upon completion)
  - Read-only financial immutability was verified via SHA-256 database snapshot comparison across `orders`, `enrollments`, `coupons`, `payment_transactions`, and `payment_webhook_events` before and after all analytics, diagnostics, reconciliation, and unauthorized security probes.

---

## 2. Current Mounted Payment & Analytics API Inventory

Verified directly against mounted routers (`src/app.ts`, `src/routes/payment.route.ts`, `src/routes/order.route.ts`, `src/routes/enrollment.route.ts`, `src/routes/admin.route.ts`, `src/routes/teacher.route.ts`):

| Method | Mounted Route | Authentication | Authorized Roles (Persisted DB Check) | Key Request Params / Body | Response DTO Highlights | Financial Side Effects | Test Coverage |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `POST` | `/api/payments/checkout` | Bearer JWT | Active `USER` / `TEACHER` / `ADMIN` (not course author) | `{ courseId, couponCode? }` | `{ order, reused, payment (VietQR / null for FREE) }` + `no-store` | Creates `PENDING` SePay order (or `COMPLETED` `FREE` order + `ACTIVE` Enrollment) | Isolated HTTP + DB + Browser E2E |
| `GET` | `/api/payments/orders/:orderId/status` | Bearer JWT | Order owner (`ACTIVE`) or persisted `ACTIVE` `ADMIN` | `:orderId` (UUID) | `{ orderId, status, paymentState, paymentMethod, paymentCode, paidAt, expiresAt, courseAccessGranted }` + `no-store` | None (read-only) | Isolated HTTP + DB + Browser E2E |
| `GET` | `/api/payments/orders/:orderId/instructions` | Bearer JWT | Order owner (`ACTIVE`) or persisted `ACTIVE` `ADMIN` | `:orderId` (UUID) | `{ status, order, payment (VietQR if pending & valid, else null) }` + `no-store` | None (read-only recovery) | Isolated HTTP + DB + Browser E2E |
| `POST` | `/api/payments/sepay/webhook` | `Authorization: Apikey <key>` (no JWT) | SePay webhook key holder (constant-time compare) | Raw JSON (<= 64 KiB, uncompressed) | `{ success: true }` + `no-store` | Persists durable `PaymentWebhookEvent` inbox row; worker atomically settles `Order` / `PaymentTransaction` / `Enrollment` / `Coupon.used` / `Course.sold` | Simulated local HTTP + DB + Worker + Browser E2E |
| `GET` | `/api/payments/admin/reconciliation` | Bearer JWT | Persisted `ACTIVE` `ADMIN` only | `from?`, `to?` (<=31d), `limit?` (1–200), `external?` (`false` default) | `{ generatedAt, window, internal: { complete, limit, scanned, excluded }, external, automaticRepair: false, findings[] }` + `no-store` | None (strictly read-only; `automaticRepair: false`) | Isolated HTTP + DB + Browser E2E |
| `GET` | `/api/payments/admin/diagnostics` | Bearer JWT | Persisted `ACTIVE` `ADMIN` only | None | `{ generatedAt, inbox, manualReviewTransactions, unmatchedIncomingTransactions, oldestPendingAgeMs, processingLatency, ingestionLatency }` + `no-store` | None (strictly read-only) | Isolated HTTP + DB + Browser E2E |
| `POST` | `/api/orders` | Bearer JWT | Active authenticated user (not course author) | `{ courseId, couponCode? }` | Legacy manual Order DTO (`PENDING` or `COMPLETED` if free) | Creates manual Order (`paymentMethod = null`) or instant free enrollment | Isolated HTTP + DB |
| `GET` | `/api/orders/my` | Bearer JWT | Authenticated owner | `page`, `limit`, `status` | `{ orders[], pagination }` | None | Isolated HTTP + DB |
| `GET` | `/api/orders` | Bearer JWT | `ADMIN` (all) or `TEACHER` (owned courses via relational `course.authorId`) | `page`, `limit`, `status`, `paymentMethod`, `search`, `sortBy`, `sortOrder` | `{ orders[], pagination }` | None | Isolated HTTP + DB + Browser E2E |
| `GET` | `/api/orders/:id` | Bearer JWT | Persisted `ACTIVE` `ADMIN`, owning `TEACHER`, or owning `USER` | `:id` (UUID) | `{ order, paymentSummary, transactions[] }` (`referenceCode` Admin-only; no `rawPayload`/`accountNumber`) + `no-store` | None (read-only) | Isolated HTTP + DB + Browser E2E |
| `PUT` | `/api/orders/:id` | Bearer JWT | Persisted `ACTIVE` `ADMIN` or owning `TEACHER` | `{ status: 'completed' \| 'rejected', rejectedReason? }` | Updated Order DTO | Atomic transition for eligible manual/legacy `PENDING` orders only; blocks SePay (`400`) and reopen (`409`) | Isolated HTTP + DB |
| `DELETE` | `/api/enrollments/course/:id/:userId` | Bearer JWT | `ADMIN` or owning `TEACHER` | `:id` (courseId), `:userId` | Revoked enrollment confirmation | Sets `Enrollment.status = CANCELED` (retains row & all historical Orders/Transactions/Course.sold) | Isolated HTTP + DB |
| `GET` | `/api/admin/dashboard/summary` | Bearer JWT | Persisted `ACTIVE` `ADMIN` only | None | `{ counts (manualPendingOrders, sepayPendingOrders), financials, pendingTasks, paymentTasks }` + `no-store` | None | Isolated HTTP + DB + Browser E2E |
| `GET` | `/api/admin/statistics/financial` | Bearer JWT | Persisted `ACTIVE` `ADMIN` only | `timeRange`, `startDate`, `endDate`, `timeBasis`, `timezone`, `paymentMethod`, `granularity`, `teacherId`, `courseId` | `{ grossRevenue, netRevenue, totalDiscount, completedOrders, paidOrders, freeOrders, averageOrderValue, reporting, methodBreakdown[], revenueTimeline[] }` + `no-store` | None | Isolated HTTP + DB + Browser E2E |
| `GET` | `/api/admin/statistics/sales` | Bearer JWT | Persisted `ACTIVE` `ADMIN` only | `groupBy` (`course\|teacher`), `timeRange`, `startDate`, `endDate`, `timeBasis`, `timezone`, `paymentMethod`, `page`, `limit`, `sortBy`, `order` | `{ reporting, rows[] (orphan-safe), pagination }` + `no-store` | None | Isolated HTTP + DB + Browser E2E |
| `GET` | `/api/admin/coupons/statistics` | Bearer JWT | Persisted `ACTIVE` `ADMIN` only | None | `{ totalCoupons, activeCoupons, expiredCoupons, disabledCoupons, totalUsageCount, totalDiscountAmount }` + `no-store` | None | Isolated HTTP + DB |
| `GET` | `/api/teacher/statistics/overview` | Bearer JWT | Persisted `ACTIVE` `TEACHER` only | None (`teacherId` derived strictly from JWT) | `{ revenue (paidOrders/freeOrders), students, courses, rating }` + `no-store` | None | Isolated HTTP + DB + Browser E2E |
| `GET` | `/api/teacher/statistics/revenue` | Bearer JWT | Persisted `ACTIVE` `TEACHER` only | `period`, `startDate`, `endDate`, `timeBasis`, `timezone`, `courseId` | `{ summary, timeline[], methodBreakdown[], reporting }` + `no-store` | None | Isolated HTTP + DB + Browser E2E |
| `GET` | `/api/teacher/statistics/courses` | Bearer JWT | Persisted `ACTIVE` `TEACHER` only | `page`, `limit`, `status`, `sortBy`, `order` | `{ courses[] (completedOrders/paidOrders/freeOrders), pagination }` + `no-store` | None | Isolated HTTP + DB + Browser E2E |
| `GET` | `/api/teacher/statistics/enrollments` | Bearer JWT | Persisted `ACTIVE` `TEACHER` only | `period` (`7days\|30days\|12months`), `courseId` | `{ summary (active/completed/canceled), timeline[] }` + `no-store` | None | Isolated HTTP + DB + Browser E2E |
| `GET` | `/api/teacher/statistics/learning` | Bearer JWT | Persisted `ACTIVE` `TEACHER` only | `courseId` | `{ averageProgress, completionRate, certificateIssueRate, quizStats }` + `no-store` | None | Isolated HTTP + DB + Browser E2E |
| `GET` | `/api/teacher/statistics/course-performance/:courseId` | Bearer JWT | Persisted `ACTIVE` `TEACHER` (course owner only) | `:courseId` (UUID) | `{ course, overview, curriculum, lessonsFunnel, quizzes }` + `no-store` | None | Isolated HTTP + DB + Browser E2E |

---

## 3. Webhook Reliability, Atomicity & Idempotency Verification (Simulated Local Tests)

All webhook tests were executed against isolated PostgreSQL test databases (labeled explicitly as **simulated local webhook tests**, NOT live external SePay provider acceptance):

- **Valid Exact-Amount Payment:** `POST /api/payments/sepay/webhook` persists durable `PaymentWebhookEvent` and returns HTTP `200 { success: true }`. Worker transitions `Order` `PENDING -> COMPLETED`, persists `PaymentTransaction (SUCCESS)`, grants `Enrollment (ACTIVE)`, increments `Course.sold` and `Coupon.used` atomically inside a single `Serializable` transaction with advisory key locking.
- **Duplicate & Concurrent Delivery:** Re-delivering the identical provider event ID, identical transfer reference, and concurrent parallel webhooks produces **0 duplicate Orders, 0 duplicate Enrollments, 0 inflated Course.sold, and 0 duplicate revenue** (verified in `test_step04_sepay_webhook.ts` 53/53 PASS and `test_step08_5_acceptance_reconciliation.ts` check 02 PASS).
- **Abnormal Financial Events:**
  - **Overpayment / Underpayment / Amount Mismatch:** Persists `PaymentTransaction (PENDING_MANUAL_REVIEW)`, keeps `Order` in `PENDING`, grants NO course access, contributes `0 VND` revenue, and surfaces in `GET /api/payments/admin/reconciliation` (`kind: MANUAL_REVIEW`) and `GET /api/admin/dashboard/summary` (`paymentTasks.reviewCount`).
  - **Unknown Payment Code / Unmatched Transfer / Expired Order / Already Completed Order:** Preserved cleanly as `PENDING_MANUAL_REVIEW` or ignored without mutating completed orders or granting unauthorized entitlements.
  - **Authentication & Payload Hardening:** Missing/invalid `Apikey` header returns `401` before body parsing; malformed JSON, non-JSON, compressed bodies, >64 KiB payloads, and unsafe >`MAX_SAFE_INTEGER` numeric IDs return `400`; non-POST methods return `405`.
  - **Worker Failure, Retry & Exhaustion:** Transient DB outages schedule exponential backoff (`nextRetryAt`); exhaustion terminalizes `FAILED` (`nextRetryAt = null`) and surfaces in `inbox.retryExhausted` and reconciliation `RETRY_EXHAUSTED` findings (verified in `test_step05_payment_reliability.ts` 52/52 PASS).

---

## 4. Order, Enrollment & Financial Invariant Verification

Verified in `test_step08_1_commerce.ts` (19/19), `test_step08_2_financial_analytics.ts` (13/13), and `test_step08_5_acceptance_reconciliation.ts` (14/14):
1. Manual `PUT /api/orders/:id` transitions eligible manual/legacy `PENDING` orders atomically; SePay orders are strictly rejected (`400`); `COMPLETED`/`REJECTED`/`FREE` orders cannot be reopened (`409`).
2. `DELETE /api/enrollments/course/:id/:userId` transitions `Enrollment.status = CANCELED` while retaining the enrollment row and preserving `Order`, `PaymentTransaction`, `Coupon.used`, and `Course.sold`. Historical completed sales remain included in Admin and Teacher analytics.
3. Soft-deleted courses (`Course.isDestroyed = true`) retain historical completed sales across both Admin and Teacher analytics.
4. Repeated `GET /status`, `GET /instructions`, analytics, diagnostics, and reconciliation calls produce zero financial state mutations (SHA-256 snapshot bit-for-bit identical).

---

## 5. Static Checks & Executed Automated Test Evidence

| Verification Command | Category | Result |
| :--- | :--- | :--- |
| `npx --no-install tsc --noEmit` | Static TypeScript Check | **PASS** (0 errors) |
| `npx --no-install prisma validate` | Schema Validation | **PASS** (valid) |
| `npx --no-install prisma migrate status` | Migration Integrity | **PASS** (17/17 migrations up to date) |
| `scripts/test_step08_2_financial_analytics.ts` | Isolated DB + HTTP Integration | **13/13 PASS** |
| `scripts/test_teacher_statistics_suite.ts` | Isolated DB + HTTP Integration | **102/102 PASS** |
| `scripts/test_step08_1_commerce.ts` | Isolated DB + HTTP Integration | **19/19 PASS** |
| `scripts/test_step08_1_admin_http.ts` | Isolated DB + HTTP Integration | **66/66 PASS** |
| `scripts/test_step03_sepay_payment_core.ts` | Isolated DB Unit/Integration | **44/44 PASS** |
| `scripts/test_step04_sepay_webhook.ts` | Isolated DB + HTTP + Worker | **53/53 PASS** |
| `scripts/test_step05_payment_reliability.ts` | Isolated DB + Reconciliation | **52/52 PASS** |
| `scripts/test_order_eligibility.ts` | Isolated DB Integration | **29/29 PASS** |
| `scripts/test_step07_2_payment_instructions.ts` | Isolated DB + HTTP Integration | **12/12 PASS** |
| `scripts/test_step07_3_acceptance.ts` | Isolated DB + HTTP Acceptance | **8/8 PASS** |
| `scripts/test_step08_5_acceptance_reconciliation.ts` | Isolated Cross-Layer Acceptance & Reconciliation | **14/14 PASS** |
| **Total Backend Executed Checks** | | **412/412 PASS, 0 FAIL** |
