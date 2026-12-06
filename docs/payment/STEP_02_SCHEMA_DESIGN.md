# TMdemy — SePay Payment Integration: Step 02 Schema Design
**Document Reference:** `docs/payment/STEP_02_SCHEMA_DESIGN.md`  
**Phase:** Step 02 — Database Schema & Prisma Migration  
**Date:** 2026-11-15  
**Status:** IMPLEMENTED — Migration Applied & Verified  

---

## 1. Overview

This document is the authoritative schema design specification for Step 02 of the SePay VietQR payment integration. It records all Prisma model additions, field decisions, constraint choices, and differences from the Step 01 architecture proposals.

---

## 2. New Enums

All new enums follow the project's established convention: Prisma name in `PascalCase`, database mapping in `snake_case`.

### 2.1. `EPaymentMethod`
**Database type name:** `payment_methods`

Attached as a nullable field to `Order`. Historical orders carry `null` — they were created before this integration existed and cannot be reliably backfilled.

| Prisma Value | DB Map | Meaning |
| :--- | :--- | :--- |
| `FREE` | `free` | Course had `total = 0`; no bank transfer occurred |
| `SEPAY_BANK_TRANSFER` | `sepay_bank_transfer` | Student paid via VietQR through SePay |
| `MANUAL_BANK_TRANSFER` | `manual_bank_transfer` | Staff confirmed payment manually via admin API |

**Migration strategy for existing data:** `paymentMethod` is `nullable` with no default. All 32 existing orders carry `NULL`. This avoids misclassifying historical admin-approved paid orders as `MANUAL_BANK_TRANSFER` or misclassifying legacy free orders as `FREE`.

### 2.2. `EPaymentTransactionStatus`
**Database type name:** `payment_transaction_statuses`

Represents the **business outcome** of processing a bank transfer notification from SePay. These are not delivery states — they describe what happened after the system analysed the transfer.

| Prisma Value | DB Map | Meaning |
| :--- | :--- | :--- |
| `RECEIVED` | `received` | Webhook body persisted; business processing not yet started or in-flight |
| `SUCCESS` | `success` | Transfer matched order exactly (amount ≥ order total, code matched, order was PENDING); enrollment activated |
| `PENDING_MANUAL_REVIEW` | `pending_manual_review` | Underpayment, overpayment beyond tolerance, unmatched code, or expired order — requires staff action |
| `IGNORED` | `ignored` | Outbound transfer (`transferType: "out"`), wrong account number, or already-completed order |

> **Important**: A transaction is `SUCCESS` only when the full business pipeline completes: order → COMPLETED, enrollment → ACTIVE, coupon incremented. Receiving the webhook alone does not qualify.

### 2.3. `EPaymentWebhookStatus`
**Database type name:** `payment_webhook_statuses`

Represents the **inbox processing state** of a webhook delivery. This is separate from transaction status because a webhook can be received but fail during processing.

| Prisma Value | DB Map | Meaning |
| :--- | :--- | :--- |
| `RECEIVED` | `received` | Payload persisted; awaiting worker pickup |
| `PROCESSING` | `processing` | Worker has claimed the event and processing is in-flight |
| `PROCESSED` | `processed` | Worker completed successfully (business outcome recorded in `PaymentTransaction`) |
| `FAILED` | `failed` | Worker exhausted all retries; event requires manual intervention |

---

## 3. Extended Order Model

The existing `Order` model received four nullable backward-compatible columns. No existing columns were removed, renamed, or type-changed.

### 3.1. Final Order Model Schema

```prisma
model Order {
  id             String          @id @default(uuid()) @db.Uuid
  code           String          @unique @db.VarChar(50)
  amount         Decimal         @db.Decimal(12, 2)
  discount       Decimal         @default(0) @db.Decimal(12, 2)
  total          Decimal         @db.Decimal(12, 2)
  couponId       String?         @map("coupon_id") @db.Uuid
  courseId       String?         @map("course_id") @db.Uuid
  userId         String          @map("user_id") @db.Uuid
  status         EOrderStatus    @default(PENDING)
  rejectedReason String?         @map("rejected_reason") @db.Text
  rejectedAt     DateTime?       @map("rejected_at")

  // --- STEP 02 Payment Integration Fields ---
  paymentMethod  EPaymentMethod? @map("payment_method")
  paymentCode    String?         @unique @map("payment_code") @db.VarChar(50)
  paidAt         DateTime?       @map("paid_at")
  expiresAt      DateTime?       @map("expires_at")

  createdAt      DateTime        @default(now()) @map("created_at")
  updatedAt      DateTime        @updatedAt @map("updated_at")

  coupon               Coupon?              @relation(fields: [couponId], references: [id], onDelete: SetNull)
  course               Course?              @relation(fields: [courseId], references: [id], onDelete: SetNull)
  user                 User                 @relation(fields: [userId], references: [id], onDelete: Restrict)
  paymentTransactions  PaymentTransaction[]

  @@index([userId, courseId, status])
  @@index([courseId])
  @@index([paymentCode])
  @@index([expiresAt])
  @@map("orders")
}
```

### 3.2. `paymentCode` Unique Constraint & NULL Handling

`paymentCode` is defined as `@unique`. **PostgreSQL treats each `NULL` value as distinct** in a unique index, so multiple rows with `paymentCode = NULL` are permitted simultaneously. This is ANSI SQL standard behaviour. All 32 existing historical orders correctly carry `paymentCode = NULL` without constraint violations.

**Planned format:** `DH` (SePay prefix) + 6–8 digits (e.g., `DH849201`). The hyphen in existing `order.code` (`DH-3472365`) is intentionally absent from `paymentCode` — SePay's regex extractor requires alphanumeric characters only.

### 3.3. `paymentMethod` Field — Nullable Strategy

Adding with no default value ensures PostgreSQL does not assign an incorrect `payment_methods` label to any historical order. Future `createOrderService` updates (Step 03 scope) will populate this field on new orders.

### 3.4. `paidAt` and `expiresAt` Timestamps

Both are nullable `DateTime` with no default. Historical orders are unaffected. `expiresAt` for new paid orders will be set to `createdAt + 30 minutes` by the payment service (Step 03). No background expiration worker is implemented yet.

---

## 4. New Model: `PaymentTransaction`

```prisma
model PaymentTransaction {
  id                 String                    @id @default(uuid()) @db.Uuid
  provider           String                    @default("sepay") @db.VarChar(50)
  sepayTransactionId BigInt                    @unique @map("sepay_transaction_id")
  orderId            String?                   @map("order_id") @db.Uuid
  gateway            String?                   @db.VarChar(50)
  transactionDate    DateTime?                 @map("transaction_date")
  accountNumber      String                    @map("account_number") @db.VarChar(50)
  subAccount         String?                   @map("sub_account") @db.VarChar(50)
  transferType       String                    @map("transfer_type") @db.VarChar(10)
  transferAmount     Decimal                   @map("transfer_amount") @db.Decimal(12, 2)
  accumulated        Decimal?                  @db.Decimal(14, 2)
  paymentCode        String?                   @map("payment_code") @db.VarChar(50)
  content            String                    @db.Text
  referenceCode      String?                   @map("reference_code") @db.VarChar(100)
  description        String?                   @db.Text
  status             EPaymentTransactionStatus @default(RECEIVED)
  notes              String?                   @db.Text
  rawPayload         Json                      @map("raw_payload") @db.JsonB
  createdAt          DateTime                  @default(now()) @map("created_at")
  processedAt        DateTime?                 @map("processed_at")

  order Order? @relation(fields: [orderId], references: [id], onDelete: Restrict)

  @@index([orderId])
  @@index([sepayTransactionId])
  @@index([paymentCode])
  @@index([accountNumber])
  @@index([status])
  @@index([createdAt])
  @@map("payment_transactions")
}
```

### Design Decisions

| Decision | Rationale |
| :--- | :--- |
| `BigInt` for `sepayTransactionId` | SePay docs show integers up to 8+ digits (e.g., 92704). BigInt ensures no overflow risk in long-running production. |
| `@unique` on `sepayTransactionId` alone | SePay guarantees globally unique IDs per transaction. A compound `(provider, sepayTransactionId)` is unnecessary overhead for a single-provider system; still future-proof via `provider` column. |
| `Decimal(12, 2)` for `transferAmount` | Vietnamese VND is an integer currency (no sub-unit), but `Decimal(12, 2)` maintains consistency with `Order.total` and prevents floating-point precision errors if international currencies are added later. |
| `Decimal(14, 2)` for `accumulated` | Running account balance may exceed course prices; wider precision. |
| `rawPayload Json @db.JsonB` | Stores exact SePay webhook bytes for audit and dispute resolution. JSONB indexed by PostgreSQL. |
| `onDelete: Restrict` on `orderId` FK | Prevents accidental cascade-delete of financial audit records if an Order is deleted. Order deletion must be explicitly unlinked first. |
| `orderId` nullable | Unmatched transfers (wrong code, unrecognised account) are still persisted for reconciliation. |
| `notes` text field | Human-readable explanation for non-SUCCESS statuses (e.g., "Underpayment: 200000 < 450000"). |

---

## 5. New Model: `PaymentWebhookEvent`

```prisma
model PaymentWebhookEvent {
  id                    String                @id @default(uuid()) @db.Uuid
  provider              String                @default("sepay") @db.VarChar(50)
  providerTransactionId BigInt                @unique @map("provider_transaction_id")
  payload               Json                  @db.JsonB
  status                EPaymentWebhookStatus @default(RECEIVED)
  receivedAt            DateTime              @default(now()) @map("received_at")
  processingStartedAt   DateTime?             @map("processing_started_at")
  processedAt           DateTime?             @map("processed_at")
  attemptCount          Int                   @default(0) @map("attempt_count")
  lastError             String?               @map("last_error") @db.Text
  nextRetryAt           DateTime?             @map("next_retry_at")

  @@index([providerTransactionId])
  @@index([status])
  @@index([receivedAt])
  @@index([nextRetryAt])
  @@map("payment_webhook_events")
}
```

### Design Decisions

| Decision | Rationale |
| :--- | :--- |
| **Separate from `PaymentTransaction`** | A webhook event is a delivery artifact; a transaction is a business artifact. One webhook may fail to produce a transaction (e.g., business logic error); separating them keeps concerns clean. |
| `@unique` on `providerTransactionId` | Prevents duplicate webhook events at the database level. When SePay retries, `INSERT` fails with `P2002` and the duplicate is ignored. |
| **No delivery-log sub-table** | For the current scale (graduation project), retry metadata (`attemptCount`, `lastError`, `nextRetryAt`) in the same row is sufficient. A separate `WebhookDeliveryLog` can be introduced if multi-attempt history becomes necessary. |
| `processingStartedAt` | Enables worker crash detection. If `status = PROCESSING` and `processingStartedAt` is > 2 minutes ago, a watchdog can re-enqueue. |
| No direct FK to `PaymentTransaction` | The relationship is by `providerTransactionId` lookup, not FK. This preserves independence and avoids circular constraints. |
| **Security note for Step 03** | Only cryptographically verified (HMAC-SHA256 validated) webhook payloads should be inserted here. Rejected requests must NOT be persisted in this table — they may be logged in a separate sanitized security log. |

---

## 6. Relationship Summary

```
User ──────────────────────────── Order (1:N via userId, onDelete: Restrict on Order)
Course ─────────────────────────── Order (1:N via courseId, onDelete: SetNull on Order)
Coupon ─────────────────────────── Order (1:N via couponId, onDelete: SetNull on Order)
Order ──────────────────────────── PaymentTransaction (1:N, onDelete: Restrict on PaymentTransaction)
Enrollment ─────────────────────── [Activated by Order fulfillment; no direct FK to Order]
PaymentWebhookEvent ──────────────  [Standalone inbox; linked by providerTransactionId lookup, no FK]
```

**No unnecessary direct foreign keys** were added between `PaymentWebhookEvent` and `PaymentTransaction` — they communicate by shared `providerTransactionId` values, which preserves independence.

---

## 7. Monetary Precision Decision

| Field | Type | Precision | Rationale |
| :--- | :--- | :--- | :--- |
| `Order.amount` | `Decimal(12, 2)` | Pre-existing | Existing constraint |
| `Order.discount` | `Decimal(12, 2)` | Pre-existing | Existing constraint |
| `Order.total` | `Decimal(12, 2)` | Pre-existing | Existing constraint |
| `PaymentTransaction.transferAmount` | `Decimal(12, 2)` | ≤ 999,999,999,999.99 | Matches Order precision; well above realistic VND course prices |
| `PaymentTransaction.accumulated` | `Decimal(14, 2)` | ≤ 99,999,999,999,999.99 | Running bank balance may be much larger |

**Floating point types (`Float`, `Double`) are strictly prohibited** for all monetary values per AGENTS.md financial constraints.

---

## 8. Indexes Summary

| Table | Index Columns | Type | Purpose |
| :--- | :--- | :--- | :--- |
| `orders` | `(payment_code)` | Unique B-tree | Webhook-to-order matching via `paymentCode` |
| `orders` | `(expires_at)` | B-tree | Future cron job expiring stale orders |
| `payment_transactions` | `(sepay_transaction_id)` | Unique B-tree | Primary idempotency guard |
| `payment_transactions` | `(order_id)` | B-tree | Order → transactions join |
| `payment_transactions` | `(payment_code)` | B-tree | Code-based lookup |
| `payment_transactions` | `(account_number)` | B-tree | Multi-account reconciliation |
| `payment_transactions` | `(status)` | B-tree | Filtering PENDING_MANUAL_REVIEW for admin |
| `payment_transactions` | `(created_at)` | B-tree | Time-based audit queries |
| `payment_webhook_events` | `(provider_transaction_id)` | Unique B-tree | Deduplication |
| `payment_webhook_events` | `(status)` | B-tree | Worker queue polling |
| `payment_webhook_events` | `(received_at)` | B-tree | Chronological audit |
| `payment_webhook_events` | `(next_retry_at)` | B-tree | Retry scheduler |

---

## 9. Coupon Concurrency Risk (Documented, Not Resolved)

### Identified Scenario

In `createOrderService`, the coupon `used` counter is incremented only when an order transitions to `COMPLETED`, not at order creation time. This means:

1. User A creates Order #1 with coupon `SAVE50` (limit: 1). Order is `PENDING`. `coupon.used = 0`.
2. User B creates Order #2 with coupon `SAVE50` before User A pays. `coupon.used` is still 0, so the validation passes. Order is `PENDING`.
3. Both users pay via bank transfer. Both webhooks arrive. Both orders get fulfilled with the discount — the coupon is redeemed twice.

### Recommended Future Strategy (Step 03/06 scope)

**Option A — Atomic Conditional Increment at Order Creation (Recommended):**
```sql
UPDATE coupons 
SET used = used + 1
WHERE id = $1 AND (limit IS NULL OR used < limit)
```
Wrap in a Prisma transaction during `createOrderService`. Reject if no rows updated. This prevents over-reservation at creation time.

**Option B — Revalidation at Payment Fulfillment:**
During webhook processing, re-check coupon validity before activating enrollment. If coupon is now exhausted, mark transaction as `PENDING_MANUAL_REVIEW` and do not activate.

**Option C — Coupon Reservation Table:**
Introduce a `CouponReservation` model that holds a time-limited claim. Unnecessary overhead for current scale — not recommended until usage volume justifies it.

**Decision: Options A + B in combination** will be implemented in Step 03 (order service changes) and Step 04 (webhook handler). No schema changes are required.

---

## 10. Differences from Step 01 Architecture Proposal

| Step 01 Proposal | Step 02 Actual Decision | Reason |
| :--- | :--- | :--- |
| `@db.Timestamptz(6)` for timestamps | `TIMESTAMP(3)` (Prisma default) | Prisma uses `TIMESTAMP(3)` by default; `Timestamptz` requires `@db.Timestamptz(6)`. Existing schema uses `TIMESTAMP(3)` for consistency. UTC-awareness handled at application layer. |
| `EPaymentTransactionStatus.SUCCESS` triggered by webhook receipt | Explicitly documented: `SUCCESS` requires full business pipeline completion | Corrects the Step 01 description to prevent premature success classification. |
| Compound `(provider, sepayTransactionId)` unique constraint | Single `@unique` on `sepayTransactionId` | SePay IDs are globally unique; compound key is redundant. `provider` column retained for future multi-provider extensibility. |
| `Order.paymentMethod` with default `SEPAY_BANK_TRANSFER` | Nullable, no default | Prevents misclassification of 32 historical orders. |
