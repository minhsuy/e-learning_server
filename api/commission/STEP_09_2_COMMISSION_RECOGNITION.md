# TMdemy — STEP 09.2 Commission Recognition & Payment Settlement Contract

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Status:** **INTERNAL ENGINE IMPLEMENTED & VERIFIED IN ISOLATED ENVIRONMENTS — PRODUCTION ACTIVATION SEPARATELY AUTHORIZED**  
**Public Commission HTTP Endpoints:** **NONE MOUNTED IN STEP 09.2** *(see `api/commission/PROPOSED_TEACHER_COMMISSION_EARNINGS_API.md` — `PROPOSED CONTRACT — NOT IMPLEMENTED` for deferred STEP 09.4 APIs).*

---

## 1. Backward Compatibility of Existing Public Payment APIs

STEP 09.2 does **NOT** change any existing public URL, HTTP method, request payload, response JSON schema, or status code on:
- `POST /api/payments/checkout`
- `POST /api/payments/sepay/webhook`
- `GET /api/payments/orders/:orderId/status`
- `GET /api/payments/orders/:orderId/instructions`
- `POST /api/orders/`
- `/api/admin/statistics/*` and `/api/teacher/statistics/*` (continue representing canonical commercial sales `Order.total`, NOT commission earnings).

Frontend runtime synchronization is **not** required for STEP 09.2.

---

## 2. Automatic Commission Recognition Eligibility (SePay-Only)

Commission recognition runs **exclusively inside the existing successful SePay settlement `SERIALIZABLE` transaction** (`processAuthenticatedPaymentData` in `src/services/payment.service.ts`) after `Order` transitions `PENDING -> COMPLETED`, `Enrollment` / `Coupon` / `Course.sold` are updated, and `PaymentTransaction (SUCCESS)` is persisted.

### Eligible Criteria (All Required)
- `Order.paymentMethod = SEPAY_BANK_TRANSFER`, `Order.status = COMPLETED`, `Order.total > 0`
- Matching `PaymentTransaction` (`status = SUCCESS`, `orderId = Order.id`, `transferAmount = Order.total`)
- Whole-integer VND monetary invariants (`amount`, `discount`, `total` integers; `amount - discount = total`)
- Valid `Course` with valid seller owner (`authorId !== Order.userId`; inactive teacher accounts retain rightful financial obligations)
- Authoritative `settledAt` falls inside an enabled `CommissionActivationWindow` (`[effectiveFrom, effectiveUntil)`)
- Unique valid `CommissionPolicy` covers `settledAt` (`[effectiveFrom, effectiveUntil)`)

### Excluded Business Cases (Payment Completes Normally; Zero Earnings Created)
- Commission disabled (`NO_ACTIVATION_HISTORY`, `BEFORE_ACTIVATION`, or `enabled = false` window)
- Manual bank-transfer Orders & Admin/Teacher manual approvals
- `FREE` Orders / zero-total Orders (`100%` or clamped over-discount coupons)
- Underpayment, overpayment, unmatched bank transfers, expired orders (`PENDING_MANUAL_REVIEW` / `IGNORED`)
- Historical completed Orders replayed via duplicate webhook after activation (no backfill)

---

## 3. Allocation Formula, Lifecycle Cases & Examples (Whole VND)

$$\text{teacherAmount} = \left\lfloor \frac{\text{Order.total} \times \text{teacherRateBps}}{10000} \right\rfloor, \qquad \text{platformAmount} = \text{Order.total} - \text{teacherAmount}$$

| Scenario | Gross | Discount | Base (`Order.total`) | Policy | Teacher Share | Platform Share | Initial Earning Status | Recognition Ledger Entry |
|---|---:|---:|---:|---|---:|---:|---|---|
| Standard 7-day holding | `500,000` | `100,000` | `400,000` | `7000/3000`, `7d` | `280,000` | `120,000` | `PENDING` (`availableAt = +7d`) | `pendingDelta = +280,000`, `availableDelta = 0` |
| Immediate 0-day holding | `200,000` | `0` | `200,000` | `8000/2000`, `0d` | `160,000` | `40,000` | `AVAILABLE` (`releasedAt = settledAt`) | `pendingDelta = 0`, `availableDelta = +160,000` |
| Zero teacher share (`1 VND`) | `1` | `0` | `1` | `7000/3000`, `7d` | `0` | `1` | `AVAILABLE` (`releasedAt = settledAt`) | **None (0 ledger rows)** |

**No bank transfer to Teachers occurs during recognition.** Payouts and withdrawals are deferred to STEP 10.

---

## 4. Transactional Failure & Durable Webhook Recovery Semantics

| Configuration State | Settlement Transaction Outcome | Durable `PaymentWebhookEvent` Inbox Outcome |
|---|---|---|
| **Disabled** (`enabled = false` or no window) | Commits Order + Enrollment + `PaymentTransaction (SUCCESS)`; skips commission | `PROCESSED` |
| **Enabled + Valid Policy** | Atomically commits Order + Enrollment + `PaymentTransaction (SUCCESS)` + `TeacherEarning` + `TeacherLedgerEntry` (if `teacherAmount > 0`) | `PROCESSED` |
| **Enabled + Missing/Invalid Policy** (`CommissionConfigurationError`) | Rolls back entire settlement transaction (no partial Order/Enrollment/PaymentTransaction/Earning) | Preserved as `FAILED` (`lastError`: redacted `'Commission configuration unavailable; safe to retry'`, exponential-backoff `nextRetryAt`); replays idempotently once valid policy is restored |

> **Important Operational Reality:** A database rollback never reverses an external bank transfer that already occurred. Preserving the durable `PaymentWebhookEvent` inbox row guarantees every transferred payment remains traceable and recoverable.
