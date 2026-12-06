# STEP 09.1 — Pre-Implementation Source & Schema Audit

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Workspace:** `D:\e-learning-project\e-learning_server` (Frontend `D:\e-learning-project\e-learning` strictly read-only)  
**Scope:** Pre-implementation verification of existing schema, transaction infrastructure, deletion semantics, monetary types, and fractional-VND coupon compatibility prior to implementing the STEP 09.1 Commission Policy & Earnings Database Foundation.

---

## 1. Pre-Step Repository & Migration Baseline

- **Existing Prisma Migrations:** Exactly **17** applied migrations in `prisma/migrations/` (latest prior migration: `20261116010000_add_sepay_payment_schema`).
- **Pre-Step Verification (`tmdemy` dev DB):** `npx --no-install prisma migrate status` confirmed 17 migrations applied, database up to date.
- **Pre-Existing Commission Infrastructure:** Verified **zero** existing `CommissionPolicy`, `CommissionActivationWindow`, `TeacherEarning`, or `TeacherLedgerEntry` models, tables, repositories, services, routes, or calculators existed in `prisma/schema.prisma` or `src/`.
- **Pre-Step Working Tree:** Contained pre-existing uncommitted STEP 02–08.5 payment/analytics changes (`git status --short`). All unrelated modifications were preserved untouched.

---

## 2. Actual Existing Prisma Schema Findings (`prisma/schema.prisma`)

### 2.1 Existing Target Parent Models
| Model | Table | Key Columns Inspected | Monetary Types | Existing Delete Behavior |
|---|---|---|---|---|
| `User` | `users` | `id` (`UUID`), `role` (`UserRole`), `status` (`UserStatus`) | N/A | `Course.author` (`Restrict`), `Order.user` (`Restrict`) |
| `Course` | `courses` | `id` (`UUID`), `title` (`VarChar(255)`), `price`, `oldPrice`, `authorId`, `isDestroyed`, `status` | `Decimal(12, 2)` | `Order.course` (`SetNull`), soft-delete by Admin, hard-delete `PENDING` by Teacher |
| `Order` | `orders` | `id` (`UUID`), `code` (`UNIQUE`), `amount`, `discount`, `total`, `status`, `paymentMethod`, `paymentCode` (`UNIQUE`), `paidAt`, `expiresAt`, `courseId`, `couponId`, `userId` | `Decimal(12, 2)` | `PaymentTransaction.order` (`Restrict`) |
| `Coupon` | `coupons` | `id` (`UUID`), `code` (`UNIQUE`), `type` (`ECouponType`), `value`, `limit`, `used`, `active`, `startDate`, `endDate` | `Decimal(12, 2)` | `Order.coupon` (`SetNull`) |
| `PaymentTransaction` | `payment_transactions` | `id` (`UUID`), `sepayTransactionId` (`BigInt UNIQUE`), `orderId`, `transferAmount`, `status`, `processedAt` | `Decimal(12, 2)` | `Order` FK (`Restrict`) |

### 2.2 Critical PostgreSQL Mapped Enum Verification
Raw SQL in migrations MUST match actual PostgreSQL enum type names and lowercase mapped labels:
- `EOrderStatus` (no `@@map`): PostgreSQL type `"EOrderStatus"`, labels `'pending'`, `'completed'`, `'rejected'`.
- `EPaymentMethod` (`@@map("payment_methods")`): PostgreSQL type `"payment_methods"`, labels `'free'`, `'sepay_bank_transfer'`, `'manual_bank_transfer'`.
- `EPaymentTransactionStatus` (`@@map("payment_transaction_statuses")`): PostgreSQL type `"payment_transaction_statuses"`, labels `'received'`, `'success'`, `'pending_manual_review'`, `'ignored'`.
- New STEP 09.1 enums use explicit lowercase `@map` and `@@map` names (`commission_policy_statuses`, `commission_completion_sources`, `teacher_earning_statuses`, `teacher_ledger_entry_types`), avoiding the historical uppercase-vs-mapped-enum mismatch.

---

## 3. Existing Reusable Infrastructure Audited

1. **Prisma Client Singleton (`src/config/prisma.ts`)**:
   - Exports `prisma` singleton and `PrismaTransactionClient`. Reused by `src/repositories/commission.repository.ts` without creating a second client instance.
2. **Serializable Transaction Helper (`src/services/payment.service.ts:14–39`)**:
   - `runPaymentTransaction<T>(work)` executes `prisma.$transaction(work, { isolationLevel: Serializable, maxWait: 10000, timeout: 20000 })` with up to 4 retries on `P2034` / `P2002` and error mapping via `src/utils/prismaError.ts`.
3. **Advisory Locking (`src/repositories/payment.repository.ts:52–54`)**:
   - `lockPaymentKey(key, tx)` executes `SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`.
   - Extended additively in STEP 09.1 with `lockPaymentKeyShared(key, tx)` using `pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))::text` — identical canonical hash derivation, zero change to existing `lockPaymentKey` semantics.
4. **UUID Utilities (`src/utils/uuid.ts`)**:
   - `normalizeUUID`, `isValidUUID`, `withCompatId` reused directly; no duplicate UUID utilities created.
5. **Existing Deletion Services**:
   - `deleteCourseByAdminService` (`src/services/admin.service.ts:406–422`): soft-deletes (`isDestroyed = true`).
   - `deleteCoursesByTeacherService` (`src/services/teacher.service.ts:76–102`): hard-deletes only `PENDING` courses.
   - `deleteUserByAdminService` (`src/services/admin.service.ts:246–278`): hard-deletes user; already blocked by `RESTRICT` FKs when `Course` or `Order` references exist.
   - **Impact of STEP 09.1 FKs**: `teacher_earnings` adds `ON DELETE RESTRICT` on `order_id`, `payment_transaction_id`, `teacher_id`, `commission_policy_id`, and `ON DELETE SET NULL` on `course_id` (explicitly compatible with `trg_teacher_earnings_protect_snapshot`, while `original_course_id` and `course_title_snapshot` remain immutable). `teacher_ledger_entries` adds `ON DELETE RESTRICT` on `teacher_id`, `(earning_id, teacher_id)`, and `created_by_id`.

---

## 4. Section 10 — Fractional-VND Coupon Compatibility Audit (CRITICAL FINDING)

### 4.1 Source Code Inspection
1. **`prisma/schema.prisma`**:
   - `Course.price`: `Decimal(12, 2)` (allows 2 fractional digits).
   - `Coupon.value`: `Decimal(12, 2)` (allows 2 fractional digits).
   - `Order.amount`, `Order.discount`, `Order.total`: `Decimal(12, 2)` (no whole-VND DB `CHECK`).
2. **HTTP & Zod Validation**:
   - `src/middlewares/course.middleware.ts:24`: `body('price').isFloat({ min: 0 })` (accepts decimals like `100000.50`).
   - `src/models/course.model.ts:62`: `price: z.number().min(0)` (not `.int()`).
   - `src/middlewares/coupon.middleware.ts:10,33`: `body('value').isFloat({ min: 1 })` / `isFloat({ min: 0 })` (accepts decimals like `10000.50`).
   - `src/models/coupon.model.ts:68`: `value: z.number().positive()` (not `.int()`).
3. **SePay Checkout (`src/services/sepayOrder.service.ts:50–55`)**:
   ```ts
   const amount = new Prisma.Decimal(course.price)
   const discount = coupon
     ? (coupon.type === 'PERCENTAGE' ? amount.mul(coupon.value).div(100) : coupon.value).toDecimalPlaces(2)
     : new Prisma.Decimal(0)
   const total = Prisma.Decimal.max(amount.minus(discount), 0).toDecimalPlaces(2)
   if (!total.isInteger()) throw new Error('SePay requires whole VND amounts')
   ```
   - **Notice**: `sepayOrder.service.ts` validates ONLY `total.isInteger()`, NOT `amount.isInteger()` and NOT `discount.isInteger()`!
4. **SePay Settlement (`src/services/payment.service.ts:129`)**:
   - Validates `order.total.eq(payload.transferAmount)`. Does NOT check whether `order.amount` or `order.discount` are whole integers.
5. **Legacy Manual Checkout (`src/services/order.service.ts:165–178`)**:
   - Uses floating-point JS `(coursePrice * couponValue) / 100` with no integer check; however, `MANUAL_BANK_TRANSFER` orders are excluded from commission by policy.

### 4.2 Proven Scenarios (Verified in Isolated Test `H3`)
| Scenario | Inputs | `Order.amount` | `Order.discount` | `Order.total` | Reaches SePay Checkout? | Settles via SePay? | Accepted by `teacher_earnings`? |
|---|---|---:|---:|---:|---|---|---|
| **Case 1** | Integer course `100001` + `10%` coupon | `100001.00` | `10000.10` | `90000.90` | **NO** (`SePay requires whole VND amounts`) | **NO** | N/A |
| **Case 2** | Fractional course `100000.50` + fixed `NUMBER` coupon `10000.50` | `100000.50` | `10000.50` | `90000.00` | **YES** (`total.isInteger() === true`) | **YES** (`COMPLETED` + `SUCCESS`) | **NO — REJECTED** by `chk_teacher_earning_whole_vnd` & `validateOrderMonetaryInvariants` |

### 4.3 Integration Impact Verdict (STEP 09.2 Blocker)
- **Confirmed Blocker for STEP 09.2**: Because `sepayOrder.service.ts` checks only `total.isInteger()`, a valid existing SePay order with fractional `course.price` and compensating fractional `discount` (e.g., `100000.50 - 10000.50 = 90000.00`) **can legally pass SePay checkout and settle**. If STEP 09.2 inserts `TeacherEarning` inside the same `Serializable` settlement transaction using `order.amount` and `order.discount`, PostgreSQL `chk_teacher_earning_whole_vnd` will **reject the insert and roll back a legitimately paid bank transfer**.
- **STEP 09.1 Policy Compliance**: STEP 09.1 did **NOT** silently mutate existing checkout behavior and did **NOT** weaken `chk_teacher_earning_whole_vnd`.
- **Separately Reviewable Pre-STEP-09.2 Normalization Proposal**:
  1. Enforce whole-VND `amount.isInteger() && discount.isInteger() && total.isInteger()` at SePay checkout (`sepayOrder.service.ts`) — and optionally standardize `PERCENTAGE` discount rounding to whole VND (`FLOOR`) if owner approves integer-only VND pricing.
  2. Enforce integer VND validation on `Course.price` and fixed `NUMBER` `Coupon.value` inputs (for future paid courses/coupons) after verifying existing production/dev catalog rows contain zero fractional VND prices.
  3. Require explicit owner sign-off before enabling STEP 09.2 settlement integration.

---

## 5. Implementation Decisions Grounded in Source Audit

1. **Architecture Layout**: Follow actual repository structure (`src/models/commission.model.ts`, `src/utils/commissionMoney.ts`, `src/utils/commissionCalculator.ts`, `src/repositories/commission.repository.ts`, `src/services/commissionBootstrap.service.ts`, `scripts/bootstrap_commission_policy_v1.ts`) rather than introducing an inconsistent `src/modules/` layout.
2. **No Extra PostgreSQL Extensions**: Overlap prevention on `commission_activation_windows` and `commission_policies` is enforced via pure PL/pgSQL `BEFORE INSERT OR UPDATE` triggers raising SQLSTATE `23P01` (`exclusion_violation`), avoiding unnecessary `btree_gist` dependency.
3. **Monetary Column Precision**: `DECIMAL(12,2)` matching existing `Order` and `PaymentTransaction` columns, paired with explicit `TRUNC(col) = col` whole-VND `CHECK` constraints and upper bound `commission_base <= 9999999999` (exact arbitrary-precision PostgreSQL `numeric` math prevents overflow on `commission_base * teacher_rate_bps`).
