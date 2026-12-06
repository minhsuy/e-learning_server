# STEP 09.2 — Payment Lifecycle Integration Report

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Integration Point:** `processAuthenticatedPaymentData` in `src/services/payment.service.ts`

---

## 1. Before vs After SePay Settlement Lifecycle

```mermaid
sequenceDiagram
    autonumber
    participant W as SePay Webhook / Worker
    participant PS as payment.service.ts (SERIALIZABLE)
    participant CR as commissionRecognition.service.ts
    participant DB as PostgreSQL

    W->>PS: processAuthenticatedPaymentData(payload)
    PS->>DB: lockPaymentKey('sepay-transaction:' + id)
    PS->>DB: Check duplicate PaymentTransaction (return early if terminal)
    PS->>DB: lockPaymentKey('purchase:' + userId + ':' + courseId)
    PS->>DB: lockCourseForCommissionSettlement(courseId) [FOR NO KEY UPDATE]
    PS->>DB: lockAndReadCommissionConfigVersion() [SHARED advisory + config_state FOR SHARE]
    PS->>DB: settledAt = SELECT clock_timestamp() [Single Authoritative UTC Timestamp]
    PS->>DB: Validate expiry, amount, course, enrollment, consume coupon
    PS->>DB: completePaymentOrder(orderId, settledAt) [Order.status=COMPLETED, paidAt=settledAt]
    PS->>DB: fulfillPaymentEnrollment(order) [Enrollment ACTIVE, Course.sold++, Chat, Notification]
    PS->>DB: INSERT/UPDATE PaymentTransaction (status=SUCCESS, processedAt=settledAt)
    PS->>CR: recognizeOrderCommissionTx({ orderId, paymentTransactionId, settledAt, tx })
    CR->>DB: Evaluate activation + policy at settledAt -> INSERT TeacherEarning + EARNING_RECOGNIZED
    PS->>DB: finishInbox() [PaymentWebhookEvent -> PROCESSED]
    PS->>DB: COMMIT (Deferred trigger trg_teacher_earnings_require_recognized_ledger fires!)
    PS->>PS: emitCommissionDiagnostic(...) [Strictly POST-COMMIT]
```

---

## 2. Authoritative Settlement Timestamp Semantics (Section 8)

- **Capture Point**: Captured once per transaction attempt via PostgreSQL `SELECT clock_timestamp() AS now` **strictly AFTER** acquiring `lockCourseForCommissionSettlement` and `lockAndReadCommissionConfigVersion`.
- **Single Timestamp Guarantee**: The exact same `settledAt` value is written to `Order.paidAt`, `PaymentTransaction.processedAt`, `TeacherEarning.recognizedAt`, and used for activation window lookup (`[effectiveFrom, effectiveUntil)`), policy lookup (`[effectiveFrom, effectiveUntil)`), and `availableAt = settledAt + holdingPeriodDays * 86400000ms`.
- **Retry Consistency**: If a `SERIALIZABLE` retry occurs (`P2034` / `40001`), the rolled-back attempt's timestamp is discarded and a fresh post-lock `clock_timestamp()` is captured on the retry attempt so `settledAt` always aligns with the committed policy/activation boundary.
- **Late Webhooks**: Provider wall-clock `transactionDate` is stored for audit on `PaymentTransaction.transactionDate`, never substituted for internal `settledAt`. Expired orders still resolve to `PENDING_MANUAL_REVIEW (ORDER_EXPIRED)` with zero commission recognition and zero lost payment evidence.

---

## 3. Atomic Rollback & Public Contract Preservation

- **All-or-Nothing Settlement**: `Order`, `Enrollment`, `Coupon.used`, `Course.sold`, `PaymentTransaction (SUCCESS)`, `TeacherEarning`, `TeacherLedgerEntry`, and `PaymentWebhookEvent (PROCESSED)` commit in a single `SERIALIZABLE` transaction. Any failure (fault before earning, after earning before ledger, during ledger, missing policy, or deferred DB constraint failure) rolls back ALL 7 tables cleanly while preserving the durable pre-ingested `PaymentWebhookEvent` inbox row.
- **Unchanged Public APIs**: Return shape of `processSepayPayment` (`{ transaction, duplicate }`) and `processStoredSepayEvent` (`{ claimed, transaction, duplicate }`) and all HTTP endpoints remain 100% backward-compatible. Manual approval (`order.service.ts`) and FREE orders never invoke commission recognition.
