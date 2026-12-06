# STEP 09.0 — Source Code & Commerce Architecture Audit
*(Refined in STEP 09.0.1 — 2026-11-20)*

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Phase:** STEP 09.0 / 09.0.1 — Teacher Commission & Earnings Architecture Design (**Audit & Design Only — Zero Code/Schema Mutations**)  
**Backend Workspace:** `D:\e-learning-project\e-learning_server`  
**Frontend Workspace (Read-Only):** `D:\e-learning-project\e-learning`

---

## 1. Executive Audit Findings

1. **No Existing Commission / Wallet / Payout Infrastructure**: Exhaustive grep across `prisma/schema.prisma`, `src/`, and `../e-learning/src/` confirmed **zero existing models, tables, repositories, services, or routes** for `CommissionPolicy`, `TeacherEarning`, `TeacherLedgerEntry`, `TeacherWallet`, or `TeacherPayout`. The only mentions of "payout" or "earning" in the codebase are comment disclaimers in `src/telegram/middleware/privateChat.middleware.ts:12` and `src/services/courseSpecificAnalytics.service.ts:27`.
2. **Verified STEP 08.5 Baseline**: Backend `412/412` checks, Frontend `171/171` tests, Browser E2E `9/9` flows (`592/592` total), `0 VND` reconciliation discrepancy, `17/17` Prisma migrations up to date. Live external SePay provider acceptance remains **NOT VERIFIED** (all webhook verification uses local simulated webhooks).
3. **One-Order-One-Course Cardinality Confirmed**: `model Order` (`prisma/schema.prisma:561-593`) holds a single nullable `courseId String? @db.Uuid`. There is no `OrderItem` line-item table. Therefore, a `UNIQUE` constraint on `TeacherEarning.orderId` maps 1:1 to every commissionable Order.
4. **Coupon Funding & Discount Arithmetic Audit (STEP 09.0.1 Finding 04)**:
   - `model Coupon` (`prisma/schema.prisma:595-616`) stores `authorId String? @db.Uuid` but has **no `fundingSource` column** (`PLATFORM_FUNDED` vs `TEACHER_FUNDED`).
   - In `src/services/sepayOrder.service.ts:50-55` and `src/services/order.service.ts:165-177`:
     - `discount` is NOT clamped to `amount` (e.g., `amount = 300,000`, `coupon.value = 500,000` yields `discount = 500,000` and `total = max(amount - discount, 0) = 0`).
     - However, for every **commission-eligible positive-total Order (`total > 0`)**, `amount - discount > 0` strictly implies `discount < amount`, so `grossAmount - discountAmount = commissionBase` holds.
     - **Fractional Precision Edge Case**: `sepayOrder.service.ts:52-55` rounds `discount` to 2 decimal places (`toDecimalPlaces(2)`) and enforces `total.isInteger()`, but does NOT explicitly check `amount.isInteger()` or `discount.isInteger()`. If a course price or percentage coupon ever produced `amount = 100000.50` and `discount = 0.50`, `total = 100000` would be integer while `amount`/`discount` were fractional. Commission recognition MUST validate integer VND on `amount`, `discount`, and `total` explicitly before persisting `TeacherEarning`.
5. **Order Settlement Timestamp Semantics (STEP 09.0.1 Finding 07)**:
   - In `src/services/payment.service.ts:113,145,155-157,199`: `Order.paidAt` and `PaymentTransaction.processedAt` are both set to `now` (server-side settlement completion time in UTC), whereas `PaymentTransaction.transactionDate` stores the provider's Vietnam wall-clock timestamp (`+07:00`). `Order.paidAt` therefore represents **server-side settlement time**, NOT bank transfer initiation time.
6. **Intra-Transaction Fulfillment & External Side-Effect Audit (STEP 09.0.1 Finding 10)**:
   - Inspected `fulfillPaymentEnrollment` (`src/services/payment.service.ts:42-64`): it executes **database-only writes inside `tx`** (`upsertEnrollment`, `incrementCourseSoldCount`, `lockPaymentKey`, `findCourseGroupConversation`/`addParticipant`/`createConversationWithParticipants`, `createNotification`). It performs **zero external HTTP, email, or Socket.IO calls**.
   - In `processAuthenticatedPaymentData` (`src/services/payment.service.ts:145-204`), `PaymentTransaction` (`SUCCESS`) is currently written on lines `169-202` *after* `fulfillPaymentEnrollment` (line `147`). Because STEP 09.0.1 requires `TeacherEarning.paymentTransactionId` to reference the persisted `SUCCESS` `PaymentTransaction`, `PaymentTransaction` MUST be persisted *before* `recognizeOrderCommissionTx` within the same `Serializable` transaction.
   - External non-transactional side effects (such as `dispatchOrderCompletionAfterCommit` in `order.service.ts:396`) occur strictly post-commit and remain separate from database atomicity.
7. **Course, Order & User Deletion Compatibility Audit (STEP 09.0.1 Finding 19)**:
   - `deleteCourseByAdminService` (`src/services/admin.service.ts:406-422`) performs soft-delete (`isDestroyed = true`) — fully compatible with new FKs.
   - `deleteCoursesByTeacherService` (`src/services/teacher.service.ts:76-102`) physically deletes ONLY `PENDING` courses (`course.status === CourseStatus.PENDING`). Because SePay checkout and settlement reject non-`APPROVED` courses (`sepayOrder.service.ts:30`, `payment.service.ts:133`), a `PENDING` course cannot have SePay `TeacherEarning` rows, and `TeacherEarning.courseId` uses `onDelete: SetNull` alongside immutable `originalCourseId` + `courseTitleSnapshot` as defense-in-depth.
   - `deleteUserByAdminService` (`src/services/admin.service.ts:246-278`) calls `deleteUser(id, tx)`. Existing `Order.user` (`onDelete: Restrict`) and `Course.author` (`onDelete: Restrict`) already block deleting users who own orders or courses; adding `onDelete: Restrict` on `TeacherEarning.teacherId`, `TeacherLedgerEntry.teacherId`, `CommissionPolicy.createdById`, and `CommissionActivationWindow.changedById` follows the exact same protection pattern (admins should deactivate users via `status = INACTIVE` instead of hard-deleting).

---

## 2. Existing Database Schema Inventory (`prisma/schema.prisma`)

| Model | File Lines | Monetary / Key Columns | Foreign Keys & `onDelete` | Key Indexes / Uniques |
|---|---|---|---|---|
| `User` | `228–293` | `id (Uuid)`, `role (ADMIN/TEACHER/USER)`, `status (ACTIVE/INACTIVE)` | Referenced by `Course`, `Order`, `Enrollment`, `Coupon` | `@unique(email)`, `@@index([role])`, `@@index([status])` |
| `Course` | `326–374` | `price Decimal(12,2)`, `oldPrice Decimal(12,2)`, `sold Int`, `authorId Uuid`, `isDestroyed Boolean`, `status CourseStatus` | `author -> User (Restrict)`, `category -> Category (SetNull)` | `@unique(slug)`, `@@index([authorId])`, `@@index([status, isDestroyed])` |
| `Order` | `561–593` | `amount Decimal(12,2)`, `discount Decimal(12,2)`, `total Decimal(12,2)`, `status EOrderStatus`, `paymentMethod EPaymentMethod?`, `paymentCode String?`, `paidAt DateTime?`, `expiresAt DateTime?` | `user -> User (Restrict)`, `course -> Course (SetNull)`, `coupon -> Coupon (SetNull)` | `@unique(code)`, `@unique(paymentCode)`, `@@index([userId, courseId, status])`, `@@index([courseId])`, `@@index([expiresAt])` |
| `Coupon` | `595–616` | `type ECouponType (PERCENTAGE/NUMBER)`, `value Decimal(12,2)`, `limit Int?`, `used Int`, `active Boolean`, `authorId Uuid?` | `author -> User (SetNull)` | `@unique(code)`, `@@index([authorId])` |
| `Enrollment` | `629–646` | `status EEnrollmentStatus (ACTIVE/COMPLETED/CANCELED)`, `progress Int`, `enrolledAt DateTime` | `user -> User (Restrict)`, `course -> Course (Cascade)` | `@@unique([userId, courseId])`, `@@index([courseId])` |
| `PaymentTransaction` | `1199–1230` | `sepayTransactionId BigInt`, `transferAmount Decimal(12,2)`, `accumulated Decimal(14,2)?`, `status EPaymentTransactionStatus`, `rawPayload JsonB` | `order -> Order (Restrict)` | `@unique(sepayTransactionId)`, `@@index([orderId])`, `@@index([status])`, `@@index([createdAt])` |
| `PaymentWebhookEvent` | `1232–1250` | `providerTransactionId BigInt`, `status EPaymentWebhookStatus`, `attemptCount Int`, `nextRetryAt DateTime?`, `payload JsonB` | None (durable inbox) | `@unique(providerTransactionId)`, `@@index([status])`, `@@index([receivedAt])`, `@@index([nextRetryAt])` |

**Relevant Enums (`prisma/schema.prisma:25–88`)**:
- `EOrderStatus`: `PENDING`, `COMPLETED`, `REJECTED` (DB mapped lowercase: `'pending'`, `'completed'`, `'rejected'`)
- `EPaymentMethod` (`@@map("payment_methods")`): `FREE` (`'free'`), `SEPAY_BANK_TRANSFER` (`'sepay_bank_transfer'`), `MANUAL_BANK_TRANSFER` (`'manual_bank_transfer'`)
- `EPaymentTransactionStatus` (`@@map("payment_transaction_statuses")`): `RECEIVED` (`'received'`), `SUCCESS` (`'success'`), `PENDING_MANUAL_REVIEW` (`'pending_manual_review'`), `IGNORED` (`'ignored'`)
- `EPaymentWebhookStatus` (`@@map("payment_webhook_statuses")`): `RECEIVED` (`'received'`), `PROCESSING` (`'processing'`), `PROCESSED` (`'processed'`), `FAILED` (`'failed'`)
- `UserRole`: `ADMIN`, `USER`, `TEACHER` (no `EXPERT` role)
- `UserStatus`: `ACTIVE`, `INACTIVE`

---

## 3. Complete Order Creation & `COMPLETED` Transition Path Inventory

| # | Path | Source File & Function | Lines | Transaction & Isolation | Advisory Locks | Existing Side Effects | MVP Commission Eligibility (SePay-Only) |
|---|---|---|---|---|---|---|---|
| **1** | **SePay Webhook Settlement** | `src/services/payment.service.ts` -> `processAuthenticatedPaymentData` (via `processStoredSepayEvent` / `sepayWebhookWorker.service.ts`) | `73–206` | `runPaymentTransaction`: **`Serializable`**, `maxWait: 10s`, `timeout: 20s`, 4 retries on `P2034`/`P2002` | 1. `sepay-transaction:<payload.id>`<br>2. `purchase:<userId>:<courseId>`<br>3. `payment-chat:<courseId>` | Consumes coupon, transitions `Order` `PENDING -> COMPLETED` + sets `paidAt = now`, calls `fulfillPaymentEnrollment` (DB-only), inserts/updates `PaymentTransaction (SUCCESS)`, marks `PaymentWebhookEvent` `PROCESSED`. | **ELIGIBLE** (only eligible path in MVP when `total > 0` and settled inside an active commission window). |
| **2** | **Manual Order Approval** | `src/services/order.service.ts` -> `updateOrderStatusService` (`PUT /api/orders/:id`) | `301–399` | `runPaymentTransaction`: **`Serializable`**, 4 retries | 1. `purchase:<userId>:<courseId>` (or `order:<orderId>`)<br>2. `payment-chat:<courseId>` | Verifies persisted `ACTIVE` `ADMIN`/owning `TEACHER`, rejects SePay (`400`) & terminal/FREE (`409`), transitions manual `PENDING -> COMPLETED` + sets `paidAt`, increments `Coupon.used`, calls `fulfillPaymentEnrollment`, post-commit socket notification. | **NOT ELIGIBLE IN SEPAY-ONLY MVP** (closes Threat T3 teacher self-approval abuse; remains active in commerce & sales analytics). |
| **3** | **SePay Checkout — Free / 100% Discount** | `src/services/sepayOrder.service.ts` -> `createSepayOrderService` (`POST /api/payments/checkout`) | `22–115` | `runPaymentTransaction`: **`Serializable`**, 4 retries | 1. `purchase:<userId>:<courseId>`<br>2. `payment-chat:<courseId>` | If `total.isZero()`: creates `Order` directly as `COMPLETED` (`FREE`), consumes coupon, calls `fulfillPaymentEnrollment`, notifies teacher. If `total > 0`: creates `PENDING` `SEPAY_BANK_TRANSFER` order (completes via Path 1). | **NOT ELIGIBLE** (`total = 0`). |
| **4** | **Legacy Direct Order Creation** | `src/services/order.service.ts` -> `createOrderService` (`POST /api/orders`) | `80–245` | `runPaymentTransaction`: **`Serializable`**, 4 retries | `purchase:<userId>:<courseId>` | If `total === 0`: creates `COMPLETED` (`paymentMethod = null`). If `total > 0`: creates `PENDING` (`paymentMethod = null`; completes via Path 2). | **NOT ELIGIBLE** (`total = 0` or manual). |
| **5** | **Unmounted Legacy Repo Helpers** | `src/repositories/order.repository.ts` -> `updateOrderStatus`, `updateOrderStatusWithDetails` | `390–421` | Caller-managed | None | Exported but NOT mounted on any active HTTP route. | **FORBIDDEN** for financial transitions. |

---

## 4. Existing Reusable Infrastructure

| Component | Source Location | Reusable Capability |
|---|---|---|
| Serializable Transaction Runner | `src/services/payment.service.ts:14–39` (`runPaymentTransaction`) | Automatic retry (up to 5 total attempts) on `P2034`/`P2002`, safe Prisma error mapping. |
| Transaction-Scoped Advisory Locks | `src/repositories/payment.repository.ts:52–54` (`lockPaymentKey`) | `pg_advisory_xact_lock(hashtextextended(key, 0))` — plus proposed companion `lockPaymentKeyShared` (`pg_advisory_xact_lock_shared`) for policy reads. |
| Durable Background Worker Pattern | `src/services/sepayWebhookWorker.service.ts:14–102` (`createSepayWebhookWorker`) | Non-overlapping `setTimeout` sweep loop with `unref()`, startup sweep, graceful `stop()`, and in-flight drain. |
| Persisted Actor Verification | `src/repositories/payment.repository.ts:60–61` (`findPaymentBuyer`), `src/services/paymentHttp.service.ts:45–51` (`requireActivePaymentAdmin`) | Persisted `status = ACTIVE` and DB `role` check blocking inactive users and forged JWTs. |
| Read-Only Reconciliation Pattern | `src/services/paymentReconciliation.service.ts:19–96` (`deriveInternalPaymentFindings`) | Read-only finding derivation with `complete`, `limit`, `scanned`, `excluded`, and `automaticRepair: false`. |
| Date / Timezone Utilities | `src/utils/dateAnalytics.ts:1–337` | `Asia/Ho_Chi_Minh` (`+07:00`) half-open `[start, end)` UTC conversion, strict calendar validation, bounded spans. |
| Shared Error & UUID Utilities | `src/utils/prismaError.ts`, `src/utils/uuid.ts` | Standardized error mapping and RFC-4122 UUID validation. |

---

## 5. Existing Analytics & Frontend Navigation Reference

- **Commercial Analytics Untouched**: `src/repositories/adminStatistic.repository.ts` and `src/repositories/teacherStatistic.repository.ts` aggregate `Order.total` on `COMPLETED` orders for course sales attribution. STEP 09 MUST NOT alter `revenue.totalRevenue` or `netRevenue`.
- **Frontend Sidebars (Read-Only)**:
  - Teacher (`../e-learning/src/components/teacher/teacher-sidebar.tsx:22–30`): insertion point for `/teacher/earnings` (*Thu nhập của tôi*).
  - Admin (`../e-learning/src/components/admin/admin-sidebar.tsx:37–92`): insertion point for `/admin/commissions` (*Hoa hồng & Thu nhập*).
- **Mounted Backend Prefixes** (`src/routes/index.route.ts:28–56`): `/api/teacher/*`, `/api/admin/*`, `/api/payments/*`, `/api/orders/*`.
