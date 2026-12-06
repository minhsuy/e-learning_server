# STEP 09.1.1 — Checkout Compatibility & Existing Pending Order Preservation Report

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Shared Monetary Utility:** `src/utils/checkoutMoney.ts`  
**Status:** Implemented and verified on isolated PostgreSQL databases; zero existing pending or historical orders mutated.

---

## 1. Unified Exact Checkout Calculation (`src/utils/checkoutMoney.ts`)

All three previously divergent monetary calculation paths now delegate to a single exact `Prisma.Decimal` function `calculateCheckoutMonetaryBreakdown(...)` with zero IEEE-754 floating-point math:

1. **Coupon Preview**: `src/services/coupon.service.ts` (`checkCouponService`)
2. **Manual Checkout**: `src/services/order.service.ts` (`createOrderService`)
3. **SePay Checkout**: `src/services/sepayOrder.service.ts` (`createSepayOrderService`) + HTTP error mapping in `src/services/paymentHttp.service.ts` (`createPaymentCheckoutService` maps `CommissionValidationError` -> `400 Bad Request: SePay requires whole VND amounts`)

### Concrete Calculation Examples (Verified in Unit & Integration Tests)
| Course Price (VND) | Coupon Type | Coupon Value | Raw Discount | Applied Discount (`FLOOR` & Clamped) | Final Total (VND) | Teacher Share (`7000 bps`) | Platform Share (`3000 bps`) |
|---:|---|---:|---:|---:|---:|---:|---:|
| `99,999` | `PERCENTAGE` | `10%` | `9,999.90` | `9,999` | `90,000` | `63,000` | `27,000` |
| `100,001` | `PERCENTAGE` | `10%` | `10,000.10` | `10,000` | `90,001` | `63,000` | `27,001` |
| `100,000` | `PERCENTAGE` | `12.5%` | `12,500.00` | `12,500` | `87,500` | `61,250` | `26,250` |
| `99,999` | `PERCENTAGE` | `12.55%` | `12,549.8745` | `12,549` | `87,450` | `61,215` | `26,235` |
| `1` | `PERCENTAGE` | `10%` | `0.10` | `0` | `1` | `0` *(zero-share)* | `1` |
| `100,000` | `NUMBER` | `250,000` | `250,000` | `100,000` *(clamped)* | `0` *(FREE)* | N/A *(excluded)* | N/A *(excluded)* |
| `499,999` | `PERCENTAGE` | `100%` | `499,999` | `499,999` | `0` *(FREE)* | N/A *(excluded)* | N/A *(excluded)* |
| `0` *(FREE)* | None | — | `0` | `0` | `0` *(FREE)* | N/A *(excluded)* | N/A *(excluded)* |
| `100,000.50` | `NUMBER` | `10,000.50` | **REJECTED** | **REJECTED (`400`)** | **REJECTED** | Never created | Never created |

---

## 2. H3 Blocker Resolution Proof

- **Before STEP 09.1.1**: A course with `price = 100,000.50` and fixed coupon `10,000.50` passed `createSepayOrderService` (`total = 90,000.00` was integer), settled via `processSepayPayment`, and then failed `chk_teacher_earning_whole_vnd` (`23514`).
- **After STEP 09.1.1**:
  - **Catalog Write Gate**: `course.middleware.ts`, `course.model.ts`, `course.service.ts`, `teacher.service.ts`, and `admin.service.ts` reject fractional course prices (`400`). `coupon.middleware.ts`, `coupon.model.ts`, and `coupon.service.ts` reject fractional fixed `NUMBER` coupons (`400`) including type-switches from decimal `PERCENTAGE` to `NUMBER`.
  - **Checkout Write Gate**: Even if a legacy fractional course or coupon already exists in DB, `calculateCheckoutMonetaryBreakdown` rejects creating any new SePay or manual order (`400`), preventing any new incompatible order from entering the payment lifecycle (verified in Test `I3`).
  - **End-to-End Positive Proof**: `99,999 VND` + `10%` coupon (`discount = 9,999`, `total = 90,000`) passes `createSepayOrderService`, settles via `processSepayPayment`, and cleanly satisfies all 19-migration `teacher_earnings` and `teacher_ledger_entries` constraints (`63,000 / 27,000`) (verified in Test `I4`).

---

## 3. Existing Pending Order Preservation & Pre-Activation Remediation Gate (Section 5)

### 3.1 Preservation Guarantee (Verified in Test `I6`)
- `sepayOrder.service.ts` checks for and returns an existing unexpired pending SePay order (lines 37–46) **BEFORE** calling `calculateCheckoutMonetaryBreakdown`.
- Therefore, pre-existing pending orders are **never mutated**:
  - Stored `Order.amount`, `Order.discount`, and `Order.total` remain bit-for-bit unchanged.
  - Regenerated VietQR instructions (`buildVietQRPaymentInfo`) continue using the stored `order.total`.
  - Incoming bank transfers matching the original VietQR amount (`processSepayPayment`) still settle cleanly into `COMPLETED` + `PaymentTransaction SUCCESS` so legitimately transferred student funds are **never lost or orphaned**.

### 3.2 Pre-Activation Remediation Protocol (Required Before Enabling STEP 09.2 in Any Environment)
- **Current `tmdemy` Audit**: `pendingSepayIncompatibleCount = 0` (zero incompatible pending SePay orders exist!).
- **Production / Staging Go-Live Gate**: Before activating commission (`CommissionActivationWindow.enabled = true`) in any target environment, operators MUST run the read-only incompatible pending-order query:
  ```sql
  SELECT id, code, amount, discount, total, expires_at
    FROM orders
   WHERE status = 'pending'::"EOrderStatus"
     AND payment_method = 'sepay_bank_transfer'::payment_methods
     AND (amount <> TRUNC(amount) OR discount <> TRUNC(discount) OR total <> TRUNC(total)
          OR discount < 0 OR discount > amount OR total <= 0 OR (amount - discount) <> total);
  ```
- If `count > 0`, **DO NOT activate commission** until either (a) those pending orders expire naturally (`expires_at <= NOW()`) and settle/close under pre-activation mode, or (b) an owner-approved manual reconciliation/expiry window completes. Never rewrite stored amounts on active pending orders.

---

## 4. API & Frontend Contract Synchronization Notes

- **Backend API Docs Updated**:
  - `api/payment/SEPAY_PAYMENT_API.md` (added STEP 09.1.1 whole-VND & floor-rounding precision contract note under `POST /api/payments/checkout`).
  - `api/ORDER_API.md` (updated Business Rule 3 with exact `Prisma.Decimal` whole-VND & floor-rounding specification).
- **Frontend (`D:\e-learning-project\e-learning`) — Read-Only in STEP 09.1.1 (Future Sync Notes Only)**:
  - No frontend runtime code was modified during STEP 09.1.1.
  - When synchronizing Frontend forms later:
    1. Course creation/edit forms (`price`, `old_price`) should use integer VND input step (`step="1"`, `min="0"`) and display validation feedback if a decimal is entered.
    2. Coupon creation/edit forms should enforce integer step (`step="1"`) when `type === "number"` and allow up to 2 decimal places (`step="0.01"`, `max="100"`) when `type === "percentage"`.
    3. Checkout discount preview should rely on backend `POST /api/coupons/check` (already exact floored VND) or apply `Math.floor` consistently if showing client-side estimates.
