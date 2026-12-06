# TMdemy — Step 01: Audit of Existing Order, Enrollment & Coupon System

**Document Version:** 1.0.0  
**Phase:** Step 01 — Analysis & Architecture Design (SePay VietQR & Webhook Integration)  
**Status:** **AUDIT COMPLETED — NO CODE MODIFICATION (ANALYSIS ONLY)**  
**Date:** November 15, 2026  
**Target Systems:** `e-learning_server/` (Node.js, Express, TypeScript, PostgreSQL 16.11, Prisma ORM v6.4.1)  

---

## 1. Executive Summary

This audit examines the existing commerce and student entitlement architecture in the TMdemy E-Learning Backend to prepare for integrating **SePay Bank Transfer Payments via VietQR and Authenticated Webhooks**.

Currently, the TMdemy backend operates a semi-manual order processing workflow:
1. When an order has `total === 0` (free course or 100% coupon discount), it is immediately marked `COMPLETED` and the student is enrolled automatically.
2. When an order has `total > 0` (paid course), it is persisted with status `PENDING`.
3. **Crucial Finding:** The existing system possesses **zero automated payment gateway integrations**. A paid order currently remains in `PENDING` indefinitely until an instructor (`TEACHER`) or administrator (`ADMIN`) manually updates the order status to `COMPLETED` via `PUT /api/orders/:id`.
4. There are currently **no database models or columns** for payment methods, transaction references, payment gateway identifiers, payment codes, or order expiration timestamps.
5. While the order creation logic utilizes PostgreSQL transactions for free courses, several **race conditions, coupon limit leaks, and concurrency hazards** exist under high traffic.

---

## 2. Existing Database Model Analysis (Prisma Schema)

Source file: [`prisma/schema.prisma`](file:///d:/e-learning-project/e-learning_server/prisma/schema.prisma)

### 2.1 The `Order` Model (`orders` table)

```prisma
model Order {
  id             String       @id @default(uuid()) @db.Uuid
  code           String       @unique @db.VarChar(50)
  amount         Decimal      @db.Decimal(12, 2)
  discount       Decimal      @default(0) @db.Decimal(12, 2)
  total          Decimal      @db.Decimal(12, 2)
  couponId       String?      @map("coupon_id") @db.Uuid
  courseId       String?      @map("course_id") @db.Uuid
  userId         String       @map("user_id") @db.Uuid
  status         EOrderStatus @default(PENDING)
  rejectedReason String?      @map("rejected_reason") @db.Text
  rejectedAt     DateTime?    @map("rejected_at")
  createdAt      DateTime     @default(now()) @map("created_at")
  updatedAt      DateTime     @updatedAt @map("updated_at")

  coupon Coupon? @relation(fields: [couponId], references: [id], onDelete: SetNull)
  course Course? @relation(fields: [courseId], references: [id], onDelete: SetNull)
  user   User    @relation(fields: [userId], references: [id], onDelete: Restrict)

  @@index([userId, courseId, status])
  @@index([courseId])
  @@map("orders")
}
```

#### Detailed Attribute Audit:
- **`id` (UUID):** Primary key generated via RFC 4122 v4 UUID (`@default(uuid())`).
- **`code` (VarChar(50)):** Unique business order identifier (`@unique`). Generated in `src/services/order.service.ts` line 183 as ``DH-${Date.now().toString().slice(6)}``.
  - *Identified Vulnerability:* The suffix is truncated from `Date.now()`, creating a high risk of collisions under concurrent order creation within identical millisecond windows. Furthermore, the hyphen `-` is problematic for bank transfer content parsing if the SePay payment code extractor expects pure alphanumeric characters (e.g. `DH102938`).
- **`amount`, `discount`, `total` (Decimal(12, 2)):** Monetary fields stored as exact precision decimals in PostgreSQL.
  - `amount`: Base price of the course (`course.price`).
  - `discount`: Calculated discount amount from coupon.
  - `total`: Final payable amount (`Math.max(amount - discount, 0)`).
- **`status` (`EOrderStatus` Enum):**
  ```prisma
  enum EOrderStatus {
    PENDING   @map("pending")
    COMPLETED @map("completed")
    REJECTED  @map("rejected")
  }
  ```
  Transitions:
  - `PENDING -> COMPLETED` (manual by Teacher/Admin, or automatic for `total === 0`).
  - `PENDING -> REJECTED` (manual cancellation by Teacher/Admin).
  - `COMPLETED -> REJECTED` (refund/cancellation rollback: decrements `course.sold`, deletes `Enrollment`, decrements `coupon.used`).
- **Foreign Keys & Relations:**
  - `userId`: References `users(id)` with `onDelete: Restrict` (prevents deleting users who have order records).
  - `courseId`: References `courses(id)` with `onDelete: SetNull` (nullable to accommodate legacy orphan orders where courses were deleted).
  - `couponId`: References `coupons(id)` with `onDelete: SetNull` (nullable when no coupon is applied).
- **Payment Attributes Currently Missing:**
  - No `paymentMethod` (e.g., `SEPAY_BANK_TRANSFER`, `FREE_REGISTRATION`).
  - No `paymentGateway` or `sepayTransactionId`.
  - No `paidAt` timestamp.
  - No `expiresAt` timestamp (orders remain `PENDING` forever).
  - No `paymentCode` dedicated for VietQR content matching.

---

### 2.2 The `Enrollment` Model (`enrollments` table)

```prisma
model Enrollment {
  id          String            @id @default(uuid()) @db.Uuid
  userId      String            @map("user_id") @db.Uuid
  courseId    String            @map("course_id") @db.Uuid
  progress    Int               @default(0)
  status      EEnrollmentStatus @default(ACTIVE)
  enrolledAt  DateTime          @default(now()) @map("enrolled_at")
  completedAt DateTime?         @map("completed_at")
  createdAt   DateTime          @default(now()) @map("created_at")
  updatedAt   DateTime          @updatedAt @map("updated_at")

  user   User   @relation(fields: [userId], references: [id], onDelete: Restrict)
  course Course @relation(fields: [courseId], references: [id], onDelete: Cascade)

  @@unique([userId, courseId])
  @@index([courseId])
  @@map("enrollments")
}
```

#### Detailed Attribute Audit:
- **`status` (`EEnrollmentStatus` Enum):**
  ```prisma
  enum EEnrollmentStatus {
    ACTIVE    @map("active")
    COMPLETED @map("completed")
    CANCELED  @map("canceled")
  }
  ```
- **Composite Unique Constraint:** `@@unique([userId, courseId])` guarantees that a student can only have **one** enrollment record per course in PostgreSQL.
- **Link to Order:** There is **no direct foreign key** linking `Enrollment` to `Order`. Enrollment is keyed purely on `(userId, courseId)`.
- **How Enrollment is Activated:**
  - Created exclusively via `upsertEnrollment(userId, courseId, { progress: 0, status: 'ACTIVE' }, tx)`.
  - For free courses: Triggered synchronously during `createOrderService` inside `prisma.$transaction`.
  - For paid courses: Triggered during `updateOrderStatusService` when transitioning to `EOrderStatus.COMPLETED`.
- **Access Authorization Dependency:**
  - Across the application (e.g. `aiTutorChat.service.ts`, `progress.service.ts`, `lesson.service.ts`), a student is authorized to access lesson videos and course materials if:
    $$\text{canAccess} = (\text{isDemo} \lor \text{isAdmin} \lor \text{isAuthor} \lor \text{isFree} \lor (\text{enrollment} \land \text{enrollment.status} == \text{'ACTIVE'}))$$
  - Consequently, successful payment confirmation must directly trigger `upsertEnrollment` with `status: ACTIVE`.

---

### 2.3 The `Coupon` & `CouponCourse` Models

```prisma
model Coupon {
  id        String      @id @default(uuid()) @db.Uuid
  title     String      @db.VarChar(255)
  code      String      @unique @db.VarChar(100)
  type      ECouponType @default(PERCENTAGE)
  value     Decimal     @db.Decimal(12, 2)
  limit     Int?
  used      Int         @default(0)
  startDate DateTime?   @map("start_date")
  endDate   DateTime?   @map("end_date")
  active    Boolean     @default(false)
  authorId  String?     @map("author_id") @db.Uuid
  createdAt DateTime    @default(now()) @map("created_at")
  updatedAt DateTime    @updatedAt @map("updated_at")

  author  User?          @relation("CouponAuthor", fields: [authorId], references: [id], onDelete: SetNull)
  orders  Order[]
  courses CouponCourse[]

  @@index([authorId])
  @@map("coupons")
}

model CouponCourse {
  couponId String @map("coupon_id") @db.Uuid
  courseId String @map("course_id") @db.Uuid

  coupon Coupon @relation(fields: [couponId], references: [id], onDelete: Cascade)
  course Course @relation(fields: [courseId], references: [id], onDelete: Cascade)

  @@id([couponId, courseId])
  @@map("coupon_courses")
}
```

#### Detailed Attribute Audit:
- **`type` (`ECouponType` Enum):**
  ```prisma
  enum ECouponType {
    PERCENTAGE @map("percentage")
    NUMBER     @map("number")     // Represents fixed amount in VND
  }
  ```
- **Validation Rules (enforced in `coupon.service.ts` & `order.service.ts`):**
  1. `coupon.active === true`
  2. `coupon.startDate <= now <= coupon.endDate`
  3. `coupon.limit === null || coupon.used < coupon.limit`
  4. Eligibility: If `coupon.courses.length > 0`, the target `courseId` must match one of the `CouponCourse` entries.
- **Critical Concurrency & Leakage Risk:**
  - In `createOrderService`, when a paid course order is placed, `coupon.used` is **not incremented**.
  - `incrementCouponUsed(couponId, 1, tx)` is deferred until the order becomes `COMPLETED`.
  - **Hazard:** If a coupon has `limit = 1`, multiple users can generate multiple `PENDING` orders with the coupon discount at the same time. If both users pay via SePay bank transfer, both orders will transition to `COMPLETED`, causing `coupon.used` to exceed `coupon.limit`.
  - **Solution for SePay Integration:** Introduce order expiration (`expiresAt` e.g., 15-30 minutes) and atomic coupon validation during webhook payment settlement.

---

## 3. Existing API Endpoint Inventory

| HTTP Method | Route | Auth / Roles | Controller Location | Service Location | Repositories Used | Existing Payload / Params | Response Structure | Side Effects |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `POST` | `/api/orders` | `Bearer JWT` (All roles) | [`order.controller.ts:10`](file:///d:/e-learning-project/e-learning_server/src/controller/order.controller.ts#L10) | [`order.service.ts:84`](file:///d:/e-learning-project/e-learning_server/src/services/order.service.ts#L84) | `order.repository`, `course.repository`, `coupon.repository`, `enrollment.repository` | Body: `{ courseId: UUID, couponCode?: string }` | `{ success: true, statusCode: 201, data: OrderDto }` | If free: creates `Order`, creates `Enrollment`, increments `course.sold`, joins chat, sends notification. If paid: creates `Order` (status: `PENDING`), sends notification to author. |
| `GET` | `/api/orders/my` | `Bearer JWT` (All roles) | [`order.controller.ts:23`](file:///d:/e-learning-project/e-learning_server/src/controller/order.controller.ts#L23) | [`order.service.ts:239`](file:///d:/e-learning-project/e-learning_server/src/services/order.service.ts#L239) | `order.repository` | Query: `?page=1&limit=10&status=pending` | `{ success: true, data: { orders: [], pagination: {} } }` | None (read-only). |
| `PUT` | `/api/orders/:id` | `Bearer JWT` (`TEACHER`, `ADMIN`) | [`order.controller.ts:39`](file:///d:/e-learning-project/e-learning_server/src/controller/order.controller.ts#L39) | [`order.service.ts:288`](file:///d:/e-learning-project/e-learning_server/src/services/order.service.ts#L288) | `order.repository`, `course.repository`, `enrollment.repository`, `coupon.repository`, `conversation.repository` | Params: `:id` (UUID), Body: `{ status: "completed" \| "rejected", rejectedReason?: string }` | `{ success: true, data: OrderDto }` | If `COMPLETED`: upserts `Enrollment`, increments `course.sold`, increments `coupon.used`, joins course chat, sends student notification. If `REJECTED`: rollbacks enrollment/sold if was completed. |
| `GET` | `/api/orders` | `Bearer JWT` (`TEACHER`, `ADMIN`) | [`order.controller.ts:57`](file:///d:/e-learning-project/e-learning_server/src/controller/order.controller.ts#L57) | [`order.service.ts:522`](file:///d:/e-learning-project/e-learning_server/src/services/order.service.ts#L522) | `order.repository` | Query: `?page=1&limit=10&status=&search=&sortBy=` | `{ success: true, data: { orders: [], pagination: {} } }` | Scoped to Teacher's authored courses if non-admin. |
| `POST` | `/api/coupons/use` | `Bearer JWT` (All roles) | [`coupon.controller.ts:25`](file:///d:/e-learning-project/e-learning_server/src/controller/coupon.controller.ts#L25) | [`coupon.service.ts:283`](file:///d:/e-learning-project/e-learning_server/src/services/coupon.service.ts#L283) | `coupon.repository`, `course.repository` | Body: `{ code: string, courseId: UUID }` | `{ success: true, data: { courseId, coursePrice, discount, finalPrice, coupon: {} } }` | Read-only calculation; does not mutate coupon or order. |
| `GET` | `/api/enrollments/my` | `Bearer JWT` (All roles) | [`enrollment.controller.ts:13`](file:///d:/e-learning-project/e-learning_server/src/controller/enrollment.controller.ts#L13) | [`enrollment.service.ts:33`](file:///d:/e-learning-project/e-learning_server/src/services/enrollment.service.ts#L33) | `enrollment.repository` | Query: None | `{ success: true, data: [EnrollmentDto] }` | Returns user's active/completed enrolled courses. |

---

## 4. Current Purchase Lifecycle & Scenario Analysis

### Scenario A — Paid Course Purchase
1. **Student action:** `POST /api/orders` with `{ courseId }`.
2. **Backend execution:**
   - Validates user, course existence, not destroyed, not pending approval, not own course.
   - Checks `checkExistingCompletedOrder` (rejects with 400 if already enrolled).
   - Checks `checkExistingPendingOrder` (rejects with 400 if user has an existing pending order).
   - Calculates `total = course.price`. Since `total > 0`, `status = PENDING`.
   - Generates code `DH-${Date.now().toString().slice(6)}`.
   - Inserts order in PostgreSQL via `createOrder`.
   - Sends notification to course author.
3. **Current Missing Functionality:**
   - No payment instructions or bank account details returned to student.
   - No QR code data or VietQR deep link.
   - Student cannot complete payment automatically.
   - Order remains in `PENDING` indefinitely unless teacher manually approves via `PUT /api/orders/:id`.

### Scenario B — Free Course Enrollment
1. **Student action:** `POST /api/orders` with `{ courseId }` where `course.price === 0`.
2. **Backend execution:**
   - Same validation as Scenario A.
   - Calculates `total = 0`.
   - Sets `status = EOrderStatus.COMPLETED`.
   - Inside `prisma.$transaction`:
     - Creates order record (`status: COMPLETED`).
     - Calls `incrementCourseSoldCount(courseId, 1, tx)`.
     - Calls `upsertEnrollment(userId, courseId, { progress: 0, status: 'ACTIVE' }, tx)`.
   - Outside transaction: joins course group chat and pushes author notification.
3. **Assessment:** Clean, atomic, and functional. No payment gateway needed for `total === 0`.

### Scenario C — Coupon Applied Purchase
1. **Student action:** `POST /api/orders` with `{ courseId, couponCode: "SALE50" }`.
2. **Backend execution:**
   - Finds coupon via `findCouponWithCoursesByCode`.
   - Checks date window, limit, and course eligibility.
   - Computes `discount` (percentage or flat amount).
   - Computes `total = Math.max(coursePrice - discount, 0)`.
   - If `total === 0` (100% discount): Sets `status = COMPLETED`, increments `coupon.used`, activates enrollment.
   - If `total > 0`: Sets `status = PENDING`, associates `couponId`, but **does NOT increment `coupon.used`**.

### Scenario D — Duplicate Purchase
1. **Completed duplicate:** `checkExistingCompletedOrder` queries `orders` where `userId`, `courseId`, and `status = COMPLETED`. If found, returns 400: *"You already enrolled in this course"*.
2. **Pending duplicate:** `checkExistingPendingOrder` queries `orders` where `userId`, `courseId`, and `status = PENDING`. If found, returns 400: *"You already have a pending order for this course"*, returning the existing pending order data.
3. **Vulnerability:** If an order was cancelled (`REJECTED`), student can place a new order. However, if a student enrolled via an admin bypass or non-order pathway, `checkExistingCompletedOrder` only checks the `orders` table, NOT the `enrollments` table! It is possible to have an active `Enrollment` record without a completed `Order` record, allowing a student to buy an already-enrolled course.

### Scenario E — Concurrent Requests & Concurrency Hazards
1. **Double Order Race Condition:** Two simultaneous `POST /api/orders` requests for the same course will both execute `checkExistingPendingOrder` concurrently. Both see no pending order, and both proceed to insert into `orders`. Since there is no database-level unique constraint on `(userId, courseId, status)`, **both orders are saved**.
2. **Coupon Limit Race Condition:** Two students applying a single-use coupon (`limit: 1`) simultaneously will both see `used: 0` and both succeed in creating pending orders.
3. **Webhook Duplicate Delivery:** In SePay, webhooks may be delivered multiple times (automatic retry on transient failure or admin replay). If the webhook endpoint is not strictly idempotent, it could credit multiple enrollments or trigger duplicate notifications.

---

## 5. Technical Risks & Deficiencies Summary

| Area | Current Behavior | Deficiencies / Risks | Required SePay Fix |
| :--- | :--- | :--- | :--- |
| **Order Code** | `DH-${Date.now().toString().slice(6)}` | Truncated timestamp creates collision risk; hyphen `-` may not match SePay transfer code regex. | Generate clean, collision-resistant code format: `DH` + 6-8 digits/characters (e.g. `DH` + nanoid or incremental sequence). |
| **Payment Status** | `PENDING`, `COMPLETED`, `REJECTED` | No distinction between pending payment, processing webhook, or expired. | Keep `EOrderStatus` or add `PaymentTransaction` with statuses `PENDING`, `SUCCESS`, `FAILED`, `CANCELLED`. |
| **Order Expiration** | No expiration | Orders stay `PENDING` indefinitely, cluttering database and locking course/coupon. | Add `expiresAt` (e.g. 15-30 minutes) to `Order` and implement automated expiry / cancellation sweep. |
| **Payment Model** | No payment model | Zero record of bank account, gateway transaction ID, bank reference, or raw webhook payload. | Create dedicated `PaymentTransaction` and `PaymentWebhookEvent` tables. |
| **Enrollment Link** | No FK to Order | Enrollment is detached from the specific order that paid for it. | Add optional `orderId` or trace through `PaymentTransaction` for financial auditing. |
| **Webhook Raw Body** | `express.json()` discards raw buffer | Cannot compute HMAC-SHA256 signature against original request bytes. | Capture `req.rawBody` buffer in Express middleware for `/api/payment/sepay-webhook`. |
