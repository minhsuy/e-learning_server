# STEP 09.2 — Pre-Implementation Source & Read-Only Operational Audit

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Workspace:** `D:\e-learning-project\e-learning_server` (Frontend strictly read-only)  
**Scope:** Actual payment call graph, transaction boundaries, read-only local `tmdemy` verification, reused vs newly created components, and integration risks.

---

## 1. Actual Payment Call Graph & Transaction Boundaries

### 1.1 SePay Settlement Entry Points (`src/services/payment.service.ts`)
- **HTTP Webhook Ingress (`POST /api/payments/sepay/webhook`)**:
  - `ingestSepayWebhookService` (`src/services/paymentHttp.service.ts`) → verifies `Apikey` → `ingestAuthenticatedSepayEvent` (`payment.service.ts`) persists durable `PaymentWebhookEvent (status = RECEIVED)` inside its own `runPaymentTransaction`.
- **Durable Worker & Direct Settlement**:
  - `createSepayWebhookWorker` (`src/services/sepayWebhookWorker.service.ts`) polls eligible `PaymentWebhookEvent` rows → `processStoredSepayEvent(providerTransactionId, maxAttempts)` claims row (`PROCESSING`, `attemptCount++`) → `processAuthenticatedPaymentData({ payload, rawPayload }, current)`.
  - Direct caller path: `processSepayPayment(authenticated)` → `processAuthenticatedPaymentData(...)`.

### 1.2 Exact Transactional Operations Inside `processAuthenticatedPaymentData` (`runPaymentTransaction` — `SERIALIZABLE`)
1. `lockPaymentKey('sepay-transaction:' + payload.id, tx)`
2. Verify inbox claim (if worker-driven) & check duplicate `PaymentTransaction` (`status !== 'RECEIVED'`).
3. `lockPaymentKey('purchase:' + order.userId + ':' + order.courseId, tx)` + re-read `order`.
4. **STEP 09.2 Coordination Gate** (for candidate pending `SEPAY_BANK_TRANSFER` inbound trusted transfers):
   - `lockCourseForCommissionSettlement(order.courseId, tx)` (`SELECT ... FROM courses WHERE id = $1 FOR NO KEY UPDATE`)
   - `lockAndReadCommissionConfigVersion(tx)` (`pg_advisory_xact_lock_shared('commission:global-policy')` + `SELECT config_version FROM commission_config_state WHERE id = 1 FOR SHARE`)
   - Capture single authoritative `settledAt = await getDbAuthoritativeTimestamp(tx)` (`SELECT clock_timestamp() AS now`).
5. Validate expiry (`order.expiresAt > settledAt`), exact amount (`order.total.eq(transferAmount)`), course availability, enrollment, consume coupon (`consumePaymentCoupon`).
6. `completePaymentOrder(order.id, settledAt, tx)` → `Order.status = COMPLETED`, `Order.paidAt = settledAt`.
7. `fulfillPaymentEnrollment(order, tx)` → `upsertEnrollment(ACTIVE)`, `incrementCourseSoldCount(+1)`, `lockPaymentKey('payment-chat:' + courseId)`, group chat participant, DB notification row (verified **100% DB-only**, zero external I/O!).
8. Persist/update `PaymentTransaction` (`status = SUCCESS`, `processedAt = settledAt`).
9. **STEP 09.2 Hook** (invoked ONLY when `status === 'SUCCESS'`): `recognizeOrderCommissionTx({ orderId: order.id, paymentTransactionId: transaction.id, settledAt, tx, skipCoordinationLock: true })`.
10. `finishInbox()` (`PaymentWebhookEvent -> PROCESSED`) → `COMMIT`.
11. Post-commit structured commission diagnostics (`emitCommissionDiagnostic`) strictly AFTER `runPaymentTransaction` resolves.

### 1.3 Paths That MUST NEVER Invoke Commission Recognition
- `createSepayOrderService` (checkout / VietQR generation)
- `createOrderService` & `updateOrderStatusService` (manual bank transfer creation & Admin/Teacher manual approval)
- `FREE` / zero-total orders (`paymentMethod = FREE` or `total = 0`)
- Payment status polling / instructions read endpoints (`GET /api/payments/orders/:orderId/status|instructions`)
- Non-`SUCCESS` webhooks (`IGNORED`, `PENDING_MANUAL_REVIEW`, expired orders, underpayment, overpayment, unmatched transfers)
- Duplicate already-terminal webhooks (`duplicate: true`)
- Admin/Teacher analytics read paths

---

## 2. Read-Only Local `tmdemy` Operational Verification Addendum (Section 6)

Because no separate `STEP_09_1_1_FINAL_ACCEPTANCE_REPORT.md` existed, a strictly read-only SQL audit was executed against `tmdemy` (`SELECT current_database() = 'tmdemy'`; zero mutations, zero credentials exposed):

| Verification Item | Observed Actual State on `tmdemy` |
|---|---|
| Applied Migrations | **19** (`...`, `20261116010000_add_sepay_payment_schema`, `20261120194500_add_commission_foundation`, `20261120203000_harden_commission_integrity`) |
| Commission Tables Present | All 4 (`commission_activation_windows`, `commission_policies`, `teacher_earnings`, `teacher_ledger_entries`) |
| Exact Row Counts | `commission_policies = 0`, `commission_activation_windows = 0`, `teacher_earnings = 0`, `teacher_ledger_entries = 0`, `orders = 42`, `payment_transactions = 7` |
| Constraints Installed | **20** `CHECK` constraints, **2** GiST `EXCLUDE` constraints (`excl_commission_activation_no_overlap`, `excl_commission_policies_no_overlap`), **10** foreign keys including composite ownership FK `teacher_ledger_entries_earning_id_teacher_id_fkey` |
| Triggers Installed | **11** enabled triggers (`tgenabled = 'O'`), including deferred `trg_teacher_earnings_require_release_ledger` |
| Incompatible Pending SePay Orders | **0** |
| Pre-Deployment Backup Evidence | **NOT INDEPENDENTLY VERIFIED** (owner terminal confirmed local deploy only; no backup artifact hash invented) |
| Operational Lock Note | User-owned `nodemon` (`PID 27928`) & `prisma studio` (`PID 22392`, `PID 16024`) were observed running; NOT terminated without permission. |

---

## 3. Reused vs Newly Implemented Components

- **Reused Without Duplication**: `src/utils/commissionCalculator.ts`, `src/utils/commissionMoney.ts`, `src/utils/checkoutMoney.ts`, `src/models/commission.model.ts`, `src/repositories/payment.repository.ts` (`lockPaymentKey`, `lockPaymentKeyShared`), `src/services/commissionBootstrap.service.ts`, `src/services/sepayWebhookWorker.service.ts`.
- **Newly Implemented**:
  - `src/services/commissionDiagnostics.service.ts`
  - `src/services/commissionConfig.service.ts`
  - `src/services/commissionEligibility.service.ts`
  - `src/services/commissionRecognition.service.ts`
  - Additive Migration #20: `prisma/migrations/20261120210000_commission_recognition_coordination_and_invariants/migration.sql`
- **Extended**: `src/repositories/commission.repository.ts`, `src/services/commissionBootstrap.service.ts`, `src/services/payment.service.ts`, `prisma/schema.prisma` (`CommissionConfigState`).
