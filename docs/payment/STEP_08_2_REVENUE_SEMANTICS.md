# STEP 08.2 — Financial Reporting & Revenue Semantics

Date: 2026-11-19 (`Asia/Ho_Chi_Minh`)
Scope: TMdemy E-Learning Backend (`D:\e-learning-project\e-learning_server`)

---

## 1. Current vs Target Revenue Definitions

| Metric / Concept | Legacy Behavior (Pre-STEP 08.2) | STEP 08.2 Implemented Policy |
|---|---|---|
| **Admin `grossRevenue`** | `SUM(Order.amount)` for `status = COMPLETED` (fallback `total`) | Retained for compatibility; explicitly defined as **pre-discount completed commercial sales**, never bank cash receipts. |
| **Admin `netRevenue` & Dashboard `totalRevenue`** | `SUM(Order.total)` for `status = COMPLETED`, unseparated by method | Retained as **discount-adjusted recognized course sales** (`SUM(Order.total)` on `COMPLETED`). Explicitly separated into `paidOrders` (`total > 0`), `freeOrders` (`total = 0`), `totalDiscount`, and `methodBreakdown[]`. Not net of bank fees, taxes, refunds, or teacher payouts. |
| **Teacher Revenue (`overview`, `revenue`, `courses`, `course-performance`)** | `SUM(Order.total)` for `COMPLETED`, with `course.isDestroyed = false` on overview & revenue | **Removed `isDestroyed = false`** from order revenue aggregates so soft-deleted courses never erase historical completed sales. Added `paidOrders`, `freeOrders`, and `methodBreakdown[]`. Explicitly defined as **sales attribution**, NOT teacher commission or withdrawable balance. |
| **Free Enrollments / Zero-Total Orders** | Mixed into `completedOrders`, lowering AOV without visibility | Explicitly broken out as `freeOrders` (`total = 0`) vs `paidOrders` (`total > 0`), where `paidOrders + freeOrders === completedOrders`. Contributes `0 VND` to monetary revenue. |
| **Payment Cash Receipts vs Order Revenue** | Risk of conflating `PaymentTransaction.transferAmount` with sales | **Canonical source is `orders` (`status = COMPLETED`)**, NEVER an unconstrained join on `payment_transactions`. Duplicate webhooks, overpayment manual-review rows (`PENDING_MANUAL_REVIEW`), and multi-transaction orders count **exactly once** at `Order.total`. |
| **Pending Orders (Admin Dashboard)** | Single `pendingOrders` count mixed manual & SePay pending orders | Preserved `pendingOrders` for compatibility; added `manualPendingOrders` (`MANUAL_BANK_TRANSFER` or `NULL`) and `sepayPendingOrders` (`SEPAY_BANK_TRANSFER`). `pendingTasks.order_fulfillment` now counts only actionable `manualPendingOrders`, while `paymentTasks` surfaces `reviewCount` (`PENDING_MANUAL_REVIEW`) and `retryExhaustedCount` (`PaymentWebhookEvent.status = FAILED`). |

---

## 2. Source Tables & Authoritative Fields

| Table | Authoritative Fields Used | Role in Financial Analytics |
|---|---|---|
| `orders` | `id`, `amount`, `discount`, `total`, `status`, `payment_method`, `paid_at`, `created_at`, `course_id`, `user_id`, `coupon_id` | **Single canonical source of truth** for recognized course sales, discounts, order status counts, and method breakdowns. |
| `courses` | `id`, `title`, `author_id`, `is_destroyed`, `status` | Author attribution (`author_id`) and course titles. `is_destroyed` is applied ONLY to active catalog counts, NEVER to historical completed order revenue. |
| `payment_transactions` | `id`, `order_id`, `status`, `transfer_amount`, `provider`, `gateway`, `transaction_date`, `transfer_type`, `payment_code`, `reference_code`, `created_at`, `processed_at` | Read-only audit detail (`GET /api/orders/:id`) and `PENDING_MANUAL_REVIEW` operational task count. **Never summed directly for commercial revenue.** |
| `payment_webhook_events` | `status` | Operational monitoring (`FAILED` webhook count in `paymentTasks.retryExhaustedCount`). Never counted as sales. |
| `coupons` | `active`, `end_date`, `used` | Coupon catalog status & operational usage counters (`GET /api/coupons/admin/statistics`). Discount value (`totalDiscountAmount`) is aggregated from `orders.discount` on `COMPLETED` orders. |
| `enrollments` | `status`, `progress`, `enrolled_at` | Learning engagement & student counts only. **Never used as a proxy for monetary revenue.** |

---

## 3. Payment Method Categories

| Reporting Key | Database Predicate (`orders.payment_method`) | Semantics |
|---|---|---|
| `sepay_bank_transfer` | `EPaymentMethod.SEPAY_BANK_TRANSFER` (`'sepay_bank_transfer'`) | Completed orders fulfilled via SePay VietQR bank transfer flow. |
| `manual_bank_transfer` | `EPaymentMethod.MANUAL_BANK_TRANSFER` (`'manual_bank_transfer'`) | Explicitly marked manual bank transfer orders approved by Admin/Teacher. |
| `free` | `EPaymentMethod.FREE` (`'free'`) | Explicit free course enrollments or 100%-discounted zero-total orders. |
| `legacy_unknown` | `IS NULL` | Historical pre-SePay orders with null `payment_method`. **Never relabeled as SePay or inferred retroactively.** |

---

## 4. Revenue Date Recognition Basis (`timeBasis`)

Existing TMdemy orders include both modern SePay/STEP-08.1 orders (with persisted `paid_at`) and historical legacy completed orders (with `paid_at IS NULL`).

| `timeBasis` Value | SQL / Prisma Expression | Behavior & Reconciliation |
|---|---|---|
| `createdAt` *(Default)* | `o.created_at` | Preserves 100% backward compatibility with existing Admin and Teacher dashboards (order creation cohort). |
| `recognizedAt` | `COALESCE(o.paid_at, o.created_at)` | Uses verified `paid_at` when available and falls back to `created_at` for legacy completed orders with `paid_at IS NULL`. Explicitly reports the fallback count in `reporting.legacyEstimatedOrders` so approximate legacy rows are transparent. |
| `paidAt` | `o.paid_at` (`WHERE o.paid_at IS NOT NULL`) | Strict payment-date basis. Excludes undated historical rows from date buckets and explicitly reports their count in `reporting.undatedLegacyOrders` so `paidAt` totals + undated legacy orders reconcile transparently. |

> **Forbidden Behavior**: `Order.updatedAt` is **never** used as a payment timestamp, and historical `paid_at = NULL` records are **never** backfilled or mutated.

---

## 5. Timezone & Boundary Policy

- **Default Reporting Timezone**: `Asia/Ho_Chi_Minh` (`UTC+07:00`, no Daylight Saving Time). `UTC` is also supported via `timezone=UTC`.
- **Half-Open Boundaries `[start, end)`**:
  - Date-only inputs (`YYYY-MM-DD`) convert to exact UTC instants representing `00:00:00` of `startDate` through `00:00:00` of `endDate + 1 day` in the selected timezone.
  - Example: `2026-11-18` in `Asia/Ho_Chi_Minh` maps to `[2026-11-17T17:00:00.000Z, 2026-11-18T17:00:00.000Z)`.
  - Exact ISO-8601 timestamp inputs (containing `T`) preserve their exact UTC instant and do **not** add `+1 day`.
- **PostgreSQL Session-Timezone Independence**:
  - Prisma stores `DateTime` columns as `TIMESTAMP WITHOUT TIME ZONE` in UTC.
  - All raw SQL predicates and `DATE_TRUNC` expressions wrap date columns with `AT TIME ZONE 'UTC'` first:
    - Predicate: `(${targetDateCol} AT TIME ZONE 'UTC') >= ${startDate} AND (${targetDateCol} AT TIME ZONE 'UTC') < ${endDate}`
    - Bucketing: `DATE_TRUNC('day' | 'month', (${targetDateCol} AT TIME ZONE 'UTC') AT TIME ZONE ${tz})`
  - This prevents a 7-hour shift when PostgreSQL runs on a UTC+07:00 host.
- **Validation & Safety**:
  - Strict calendar validation rejects impossible dates (`2026-02-31`), reversed ranges (`startDate > endDate`), single-sided custom dates, and spans exceeding 5 years (`1826` days) with HTTP `400`.
  - Continuous timelines are zero-filled (`zeroFillTimeline`) for day and month granularities so charts never exhibit silent date gaps.

---

## 6. Revocation, Refunds & Commission Boundaries

- **Enrollment Revocation (`Enrollment.status = CANCELED`)**: Per STEP 08.1, revoking a student's access transitions their enrollment to `CANCELED` while retaining the completed `Order` and `PaymentTransaction`. Analytics **retains** the completed order revenue because access revocation is not a bank refund.
- **Refunds & Reversals**: Explicit monetary refunds / chargebacks are **not modeled** in the current schema and are therefore not subtracted from revenue.
- **Teacher Commission / Payouts**: Teacher analytics report **course sales attribution** (`SUM(Order.total)` across authored courses). Commission percentages, platform fees, tax withholding, and withdrawable payout balances are explicitly out of scope and are not computed or displayed.
- **Orphan & Historical Attribution**: Historical completed orders with `course_id IS NULL` (orphan orders) are preserved in platform-wide Admin totals and grouped under `id: null, label: "(Đơn hàng không gắn khóa học)"` in `GET /api/admin/statistics/sales?groupBy=course`. Teacher attribution reflects current `Course.authorId` because no historical seller-snapshot column exists on `orders`.

---

## 7. Worked Examples (Verified in Isolated Test Suite)

1. **Coupon-Discounted Order**:
   - Course price = `300,000 VND`, Coupon discount = `50,000 VND`, Persisted `Order.total` = `250,000 VND`.
   - `grossRevenue` += `300,000`, `totalDiscount` += `50,000`, `netRevenue` += `250,000`, `paidOrders` += `1`.
2. **100% Discounted / Free Order**:
   - Course price = `300,000 VND`, Coupon discount = `300,000 VND`, Persisted `Order.total` = `0 VND`, `paymentMethod = FREE`.
   - `netRevenue` += `0`, `freeOrders` += `1`, `completedOrders` += `1`, `paidOrders` += `0`.
3. **Completed SePay Order with Duplicate Webhook & Overpayment Review Transaction**:
   - Order `O1`: `total = 300,000 VND`, `status = COMPLETED`.
   - Linked `PaymentTransaction` #1: `SUCCESS`, `300,000 VND`.
   - Linked `PaymentTransaction` #2: `PENDING_MANUAL_REVIEW`, `999,999 VND` (duplicate/overpayment).
   - Recognized revenue = **`300,000 VND`** (counted once); `paymentTasks.reviewCount` includes transaction #2 separately.
4. **Vietnam Midnight & Year Boundary**:
   - Order `O14` completed at `2025-12-31T17:30:00.000Z`:
     - Under `timezone=Asia/Ho_Chi_Minh`: bucketed in **`2026-01`** (`2026-01-01 00:30:00 +07:00`).
     - Under `timezone=UTC`: bucketed in **`2025-12`**.
5. **Created-Early, Paid-Later Order**:
   - Order `O1` created `2026-11-10`, paid `2026-11-18`:
     - Querying `2026-11-18` with `timeBasis=createdAt`: excludes `O1`.
     - Querying `2026-11-18` with `timeBasis=recognizedAt` or `paidAt`: includes `O1` (`+300,000 VND`).
