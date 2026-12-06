# STEP 09.0 — Teacher Commission Business Rules & Financial Policy
*(Refined in STEP 09.0.1 — 2026-11-20)*

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Status:** **PROPOSED DESIGN — PENDING BUSINESS-OWNER APPROVAL**

---

## 1. Domain Separation: Commercial Sales vs Commission Accounting

TMdemy maintains strict conceptual and API separation across ten distinct financial quantities:

| # | Financial Quantity | Authoritative Source | Definition |
|---|---|---|---|
| 1 | **Gross Course Sales** | `SUM(Order.amount)` (`COMPLETED`) | Pre-discount catalog value of completed orders. |
| 2 | **Net Course Sales (Recognized Revenue)** | `SUM(Order.total)` (`COMPLETED`) | Post-discount commercial order value (existing Admin/Teacher Analytics). |
| 3 | **Teacher Earnings (Recognized)** | `SUM(TeacherEarning.teacherAmount)` | Teacher's contractual revenue share on commission-eligible SePay orders. |
| 4 | **Platform Revenue Share** | `SUM(TeacherEarning.platformAmount)` | Platform's contractual share (`commissionBase - teacherAmount`). **Not accounting net profit** (excludes bank fees, hosting, taxes, support). |
| 5 | **Pending Earnings** | `SUM(TeacherLedgerEntry.pendingDelta)` | Positive recognized teacher earnings inside the holding window (`status = PENDING`). Not yet withdrawable. |
| 6 | **Available Earnings** | `SUM(TeacherLedgerEntry.availableDelta)` | Released teacher earnings eligible for future STEP 10 withdrawal (`status = AVAILABLE`). |
| 7 | **Reserved Withdrawal Balance** | `0` in STEP 09 *(STEP 10: `SUM(reservedDelta)`)* | Available funds locked by an in-flight STEP 10 payout request. |
| 8 | **Paid-Out Earnings** | `0` in STEP 09 *(STEP 10: `SUM(paidOutDelta)`)* | Cumulative funds already disbursed (settled disbursements — **never grouped into unpaid liabilities**). |
| 9 | **Reversals / Refund Adjustments** | Not implemented in STEP 09 *(Future)* | Compensating debits for verified monetary refunds or bank chargebacks. |
| 10 | **Bank Cash Receipts** | `SUM(PaymentTransaction.transferAmount)` (`SUCCESS`) | Confirmed incoming SePay bank transfers. |

> **Invariant Rule**: Existing `GET /api/admin/statistics/financial` and `GET /api/teacher/statistics/*` **MUST NOT** be altered to return Teacher Earnings in `revenue.totalRevenue`.

---

## 2. Revenue-Sharing Ratio, Commission Base & Exact VND Arithmetic

### 2.1 Provisional Split Ratio (Integer Basis Points)
- **Teacher Share**: `7000 bps` (`70.00%`)
- **Platform Share**: `3000 bps` (`30.00%`)
- **Database Constraint**: `CHECK (teacher_rate_bps >= 0 AND platform_rate_bps >= 0 AND teacher_rate_bps + platform_rate_bps = 10000)`
- **No Floating Point**: Floating-point percentages (`0.7`, `0.3`) are strictly forbidden in commission calculations.

### 2.2 Commission Calculation Base & Discount Trade-Offs
- **Recommended MVP Policy**: `commissionBase = Order.total` (shared post-discount allocation).
- **Source Audit Confirmation (Finding 04)**: For every positive-total order (`Order.total > 0`), `Order.discount < Order.amount` and `Order.amount - Order.discount = Order.total`. Commission recognition additionally validates that `amount`, `discount`, and `total` are whole-integer VND (`isInteger()`), rejecting fractional-VND anomalies rather than silently truncating.
- **Worked Example**: `Order.amount = 500,000`, `Order.discount = 100,000`, `Order.total = 400,000` -> `teacherAmount = 280,000 VND`, `platformAmount = 120,000 VND` (`280,000 + 120,000 = 400,000`).
- **Discount Funding Alternatives (Deferred)**: Platform-funded discounts risk negative platform share when coupon discount > 30%; teacher-funded and hybrid attribution require a `Coupon.fundingSource` model not present in `prisma/schema.prisma`.

### 2.3 VND Precision, Rounding & Zero Teacher Share (Finding 02)
- **Storage & Currency**: `Decimal(12, 2)` with `currency = 'VND'` and whole-integer VND enforcement (`amount = TRUNC(amount)`), upper bound `9,999,999,999 VND` per order.
- **Exact Formula (Decimal / BigInt Integer Math — No IEEE-754 Float)**:
  ```text
  teacherAmount  = FLOOR((commissionBase * teacherRateBps) / 10000)
  platformAmount = commissionBase - teacherAmount
  ```
- **Zero-Value Teacher Share Rule (Finding 02 — Critical Distinction)**:
  - **Free Order (`Order.total = 0`)**: **Not commission-eligible** -> creates **0** `TeacherEarning` rows and **0** `TeacherLedgerEntry` rows.
  - **Positive-Value Order with `teacherAmount = 0`** (e.g., `Order.total = 1 VND` at `7000 bps` -> `teacherAmount = 0, platformAmount = 1`, OR a valid policy with `teacherRateBps = 0`):
    1. **Creates a valid `TeacherEarning`** preserving exact `platformAmount = commissionBase` and immutable allocation snapshot.
    2. **Immediately finalizes lifecycle**: `status = 'AVAILABLE'`, `availableAt = recognizedAt`, `releasedAt = recognizedAt` (never enters `PENDING` release queue!).
    3. **Creates ZERO `TeacherLedgerEntry` rows** (neither `EARNING_RECOGNIZED` nor `EARNING_RELEASED`), preserving the append-only non-noop ledger invariant cleanly!
    4. Reconciliation explicitly recognizes `teacherAmount = 0` earnings as valid without ledger rows (and flags an anomaly if a zero-share earning ever has a ledger row or `PENDING` status).

---

## 3. Global Feature Activation vs Policy Versioning Timestamps (Findings 07 & 09)

The global commission feature activation boundary and individual policy version intervals are **separate concepts** and MUST NEVER share `activePolicy.effectiveFrom`:

| # | Timestamp Concept | Source / Storage | Authoritative Meaning |
|---|---|---|---|
| 1 | **`commissionActivationAt`** | `MIN(effectiveFrom)` of first `enabled = true` row in `commission_activation_windows` | Stable initial feature activation timestamp. **Never resets** when Policy v2 supersedes Policy v1. |
| 2 | **`policy.effectiveFrom`** | `commission_policies.effective_from` | Inclusive start of an individual policy version `[effectiveFrom, effectiveUntil)`. |
| 3 | **`policy.effectiveUntil`** | `commission_policies.effective_until` | Exclusive end of a superseded policy version (`NULL` while `ACTIVE`). |
| 4 | **`settledAt`** | Single UTC `now` captured inside `processAuthenticatedPaymentData` (`payment.service.ts:113`) | Authoritative server-side settlement decision timestamp. Determines forward-only activation check, policy version resolution, and start of holding period. |
| 5 | **`Order.paidAt`** | `orders.paid_at` | Existing server-side settlement completion timestamp (`= settledAt` for SePay settlements). Distinct from provider bank wall-clock `PaymentTransaction.transactionDate`. |
| 6 | **`TeacherEarning.recognizedAt`** | `teacher_earnings.recognized_at` | Set equal to `settledAt` (`Order.paidAt`) inside the committing settlement transaction. |
| 7 | **`TeacherEarning.availableAt`** | `teacher_earnings.available_at` | Holding maturity threshold: `recognizedAt + holdingPeriodDays * 86,400,000 ms` (or `recognizedAt` if `holdingPeriodDays = 0` or `teacherAmount = 0`). |

### Three Explicit Feature Activation States (Finding 09)
- **State A — Commission Intentionally Disabled** (no `enabled = true` window active at `settledAt`): SePay settlement commits normally; commission is skipped cleanly (`FEATURE_DISABLED`). No error.
- **State B — Commission Enabled + Valid Active Policy**: SePay settlement and commission recognition commit atomically in the same `Serializable` transaction.
- **State C — Commission Enabled + Missing/Invalid Policy**: **Fail fast** (`CommissionConfigurationError`); transaction rolls back atomically so an eligible Order is NEVER silently completed without its required commission. The already-persisted `PaymentWebhookEvent` inbox row schedules retry and surfaces diagnostics until Admin corrects the policy. (Preflight check prevents activating the feature without an active policy.)
- **Disabling After Activation**: Permitted only via an audited `commission_activation_windows` row (`enabled = false`, `changedById`, mandatory `reason`), preserving durable evidence of intentionally excluded windows so obligations are never silently erased.

### Policy & Seller Snapshot Timing
- **Policy Snapshot Timing**: **Recommended MVP — Resolve active global policy at successful SePay settlement (`settledAt`)** (Option B). Zero modifications to `orders` table or checkout endpoints; delayed webhooks and retried inbox events settle deterministically under the active policy at commit time; policy snapshot is permanently frozen once recognized.
- **Seller Ownership Snapshot Timing**: Capture `Course.authorId` at `settledAt` into immutable `TeacherEarning.teacherId` (`onDelete: Restrict`), alongside `originalCourseId` (immutable UUID), `courseId` (`onDelete: SetNull`), and `courseTitleSnapshot`. Later ownership transfers, soft-deletes, hard-deletes, or teacher deactivation never alter historical earning ownership or visibility.

---

## 4. Commission Eligibility Matrix (SePay-Only MVP — Finding 06)

To close **Threat T3** (owning Teachers approving unpaid manual orders via `PUT /api/orders/:id` to self-mint withdrawable commission), **recommended MVP eligibility is strictly SePay-only**:

| Order / Event Case | MVP Eligible? | Reason Code / Disposition |
|---|---|---|
| Verified SePay Order (`SEPAY_BANK_TRANSFER`) transitioning `PENDING -> COMPLETED` via `processAuthenticatedPaymentData` with `PaymentTransaction (SUCCESS)`, `total > 0` (whole VND), valid `course.authorId != order.userId`, settled inside an `enabled = true` window | **YES** | Create `TeacherEarning` (+ `EARNING_RECOGNIZED` ledger row if `teacherAmount > 0`). |
| Teacher-approved Manual Order (`PUT /api/orders/:id`) | **NO** | `MANUAL_ORDER_EXCLUDED_IN_MVP` — stays in Commercial Sales Analytics only. |
| Admin-approved Manual Order (`PUT /api/orders/:id`) | **NO** | `MANUAL_ORDER_EXCLUDED_IN_MVP` — future extension requires verified payment evidence (not Admin click alone). |
| `PENDING` / `REJECTED` / Expired unpaid SePay Order | **NO** | `ORDER_NOT_COMPLETED` |
| `FREE` Order or 100%-discounted Order (`total = 0`) | **NO** | `ZERO_MONETARY_TOTAL` |
| Duplicate SePay webhook delivery | **NO** | Idempotently rejected before settlement + `UNIQUE(order_id)` & `UNIQUE(payment_transaction_id)`. |
| Underpayment / Overpayment / Unmatched `PaymentTransaction (PENDING_MANUAL_REVIEW)` | **NO** | No verified completion; extra cash is never commissionable revenue. |
| `PaymentWebhookEvent (FAILED)` | **NO** | No settlement committed. |
| Orphan Order (`courseId = null` or missing `course.authorId`) | **NO** | `MISSING_TEACHER_OWNERSHIP` |
| Self-purchase (`order.userId === course.authorId`) | **NO** | `SELF_PURCHASE_PROHIBITED` (defense-in-depth). |
| Historical pre-activation Order (`settledAt < commissionActivationAt`) | **NO** | `PRE_ACTIVATION_HISTORICAL_ORDER` (Forward-Only strategy). |
| Pre-activation `PENDING` SePay Order settled **after** activation | **YES** | Verified settlement occurred post-activation (`settledAt >= commissionActivationAt`). *(Alternative: strict `order.createdAt >= commissionActivationAt` available for owner selection.)* |
| Completed Order settled during an `enabled = false` window | **NO** | `FEATURE_DISABLED` (auditable via `commission_activation_windows`). |
| Completed Order with revoked `Enrollment (CANCELED)` | **RETAINED** | Revocation is NOT a refund; existing `TeacherEarning` is untouched. |
| Completed Order whose `Course` is later soft-deleted or hard-deleted | **RETAINED** | Preserved via immutable `teacherId`, `originalCourseId`, and `courseTitleSnapshot`. |
| Teacher account becomes `INACTIVE` after completion | **RETAINED** | Existing liabilities preserved; teacher API access/withdrawals blocked (`403`). |

### Future Admin-Verified Manual Commission Extension (Deferred — Not in MVP)
If later approved, manual-order commission MUST require:
1. Persisted `ACTIVE` `ADMIN` actor (`approvedById`, never `TEACHER`).
2. Explicit durable payment confirmation evidence (bank statement reference + verified amount + transfer timestamp — **never** a bare client boolean like `paymentVerified: true`).
3. Duplicate payment-reference uniqueness guard preventing the same bank slip from backing two orders.
4. Explicit versioned eligibility policy enabling Admin-verified manual commissions.

---

## 5. Standardized Holding Period Policy (Finding 01)

- **Allowed Range**: Integer **`0` to `30` days** inclusive (`0 <= holdingPeriodDays <= 30`).
- **Default**: **`7` days**.
- **Boundaries**: `-1` rejected, `0` accepted (immediate availability), `7` accepted, `30` accepted, `31` rejected, non-integer (`7.5`) rejected.
- **Zero-Share Exception**: When `teacherAmount = 0`, earning bypasses the holding queue regardless of `holdingPeriodDays` (`status = AVAILABLE`, `availableAt = recognizedAt`, `releasedAt = recognizedAt`).
- **Disclaimer**: The holding period is an administrative review buffer, NOT a refund or chargeback mechanism.

---

## 6. Historical Order Activation Strategy

- **Recommended MVP — Strategy A (Forward-Only Activation)**: Zero automatic backfill of pre-activation completed orders (dev DB contains 24 undated legacy `paymentMethod = null` orders without bank proof). Historical sales remain visible in Commercial Analytics.
- **Strategy B (Backfill)** and **Strategy C (Informational Estimates)** are deferred unless explicitly approved via a separate reconciled migration plan.
