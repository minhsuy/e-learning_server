# TMdemy — SePay Payment Integration: Step 02 Implementation Report
**Document Reference:** `docs/payment/STEP_02_REPORT.md`  
**Phase:** Step 02 — Database Schema & Prisma Migration  
**Date:** 2026-11-15  
**Status:** ✅ COMPLETE — PENDING STEP 03 APPROVAL  

---

## 1. Objective

Implement the database foundation for the SePay VietQR Bank Transfer Payment integration on the TMdemy E-Learning Backend. Extend the existing PostgreSQL schema with payment-specific models, enums, and constraints without modifying any existing business logic, breaking any existing API contracts, or deleting any existing data.

---

## 2. Scope

**In-scope (Step 02 only):**
- Prisma schema modifications
- Database migration generation and application
- Prisma Client regeneration
- Application model (Zod) additions for payment domain
- TypeScript enum additions in `src/types/enum.ts`
- Database verification testing
- Full documentation suite

**Explicitly out-of-scope:**
- SePay webhook handler / HMAC signature verification
- VietQR code generation
- Payment controllers, routes, services, repositories
- Existing order/coupon/enrollment business logic changes
- Express middleware modifications
- Frontend changes

---

## 3. Source Files Inspected

| File | Purpose |
| :--- | :--- |
| `docs/payment/STEP_01_EXISTING_SYSTEM_AUDIT.md` | Architecture audit baseline |
| `docs/payment/STEP_01_SEPAY_ARCHITECTURE.md` | Schema design proposals |
| `docs/payment/STEP_01_IMPLEMENTATION_PLAN.md` | Roadmap and file inventory |
| `api/payment/SEPAY_PAYMENT_API_DRAFT.md` | API contract reference |
| `prisma/schema.prisma` | Full existing schema read |
| `prisma/migrations/` | 16 existing migration files reviewed |
| `src/models/order.model.ts` | Existing Zod schema structure |
| `src/repositories/order.repository.ts` | Existing `createOrder` function signature |
| `src/services/order.service.ts` | Full order service review (580 lines) |
| `src/types/enum.ts` | Existing enum definitions |
| `sepay-guide.md` | SePay webhook payload specification |
| `src/config/prisma.ts` | Prisma singleton pattern |

---

## 4. Files Created and Modified

### Created (New Files)
| File | Type | Description |
| :--- | :--- | :--- |
| `prisma/migrations/20261116010000_add_sepay_payment_schema/migration.sql` | SQL Migration | Complete DDL for all payment schema changes |
| `src/models/payment.model.ts` | Zod Application Model | Runtime validation schemas for `PaymentTransaction`, `PaymentWebhookEvent`, and SePay incoming webhook payload |
| `scripts/verify_step02_payment_database.ts` | Verification Script | 7-test automated database constraint and compatibility verification suite |
| `docs/payment/STEP_02_SCHEMA_DESIGN.md` | Documentation | Final schema design specification |
| `docs/payment/STEP_02_MIGRATION_REPORT.md` | Documentation | Migration execution report |
| `docs/payment/STEP_02_TEST_REPORT.md` | Documentation | Test results report |
| `docs/payment/STEP_02_REPORT.md` | Documentation | This mandatory implementation report |

### Modified (Existing Files)
| File | Modification |
| :--- | :--- |
| `prisma/schema.prisma` | +3 enums, +4 Order fields, +1 Order relation, +2 Order indexes, +2 new models |
| `src/types/enum.ts` | +3 new TypeScript enums: `EPaymentMethod`, `EPaymentTransactionStatus`, `EPaymentWebhookStatus` |
| `src/models/order.model.ts` | +`EPaymentMethod` import, +4 nullable fields to `orderBaseSchema` |
| `api/payment/SEPAY_PAYMENT_API_DRAFT.md` | Updated to reflect finalised database field names (all endpoints remain `PROPOSED — NOT IMPLEMENTED`) |

---

## 5. Implementation Details

### 5.1 Schema Changes Summary

**3 new Prisma enums:**
- `EPaymentMethod` (3 values) → `payment_methods` PostgreSQL type
- `EPaymentTransactionStatus` (4 values) → `payment_transaction_statuses` PostgreSQL type
- `EPaymentWebhookStatus` (4 values) → `payment_webhook_statuses` PostgreSQL type

**Order model extensions (4 nullable backward-compatible columns):**
- `payment_method EPaymentMethod?` — nullable, no default; avoids misclassifying 32 historical orders
- `payment_code VARCHAR(50) UNIQUE` — nullable, unique; PostgreSQL permits multiple NULLs in unique index
- `paid_at TIMESTAMP(3)?` — nullable; records confirmed payment time
- `expires_at TIMESTAMP(3)?` — nullable; records 30-minute payment window for future orders

**New table: `payment_transactions`** (20 columns)
- `sepay_transaction_id BIGINT UNIQUE` — idempotency primary key
- `order_id UUID NULLABLE FK → orders.id ON DELETE RESTRICT` — financial records cannot be cascade-deleted
- `transfer_amount DECIMAL(12,2)` — exact monetary precision
- `raw_payload JSONB` — full audit trail of every bank notification

**New table: `payment_webhook_events`** (11 columns)
- `provider_transaction_id BIGINT UNIQUE` — prevents duplicate inbox persistence
- `status EPaymentWebhookStatus` — supports worker retry and crash recovery
- `next_retry_at`, `processing_started_at`, `attemptCount` — retry infrastructure fields

### 5.2 Referential Integrity Design

```
Order ──(FK: ON DELETE RESTRICT)──→ PaymentTransaction
```
An Order with linked `PaymentTransaction` rows cannot be deleted without first nullifying or migrating those FK references. This ensures financial audit records survive any Order lifecycle changes.

`PaymentWebhookEvent` has no FK to `PaymentTransaction` — they communicate via `providerTransactionId` lookup, preserving independence.

### 5.3 Migration Workflow Used

`npx prisma migrate dev` requires an interactive terminal and was unavailable. The equivalent safe workflow was:
1. `prisma migrate diff --from-schema-datasource --to-schema-datamodel --script` → Generate exact SQL
2. Manual review and creation of `migration.sql`
3. `prisma migrate deploy` → Apply forward-only to `tmdemy` local dev database

This correctly updates the `_prisma_migrations` table and sets `migration_lock` as expected.

---

## 6. Architectural Decisions

| Decision | Rationale |
| :--- | :--- |
| All new Order fields are **nullable, no default** | Zero risk of misclassifying 32 historical orders |
| `BigInt` for SePay transaction IDs | SePay IDs are large integers; JavaScript `Number` would lose precision above 2^53 |
| `DECIMAL(12,2)` for all monetary fields | Consistent with existing Order schema; no floating-point imprecision risk |
| `onDelete: Restrict` on PaymentTransaction → Order FK | Financial records must survive Order lifecycle changes |
| `@unique` on `paymentCode` in Order | Guarantees one-to-one payment code → order mapping for webhook matching |
| Separate `PaymentWebhookEvent` model | Cleanly separates delivery artifact (webhook) from business artifact (transaction) |
| **No `PaymentWebhookEvent` FK to `PaymentTransaction`** | Preserves independence; avoids circular dependency |
| `EPaymentTransactionStatus.RECEIVED` as default | Explicitly states that receipt ≠ success; business outcome recorded after processing |
| Zod `payment.model.ts` created separately | Follows project's model-per-domain convention established by `order.model.ts`, `user.model.ts` |

---

## 7. Database Migration Results

| Metric | Result |
| :--- | :--- |
| Migration name | `20261116010000_add_sepay_payment_schema` |
| `prisma validate` | ✅ PASS |
| `prisma generate` | ✅ PASS (v6.4.1) |
| `prisma migrate deploy` | ✅ PASS — "All migrations have been successfully applied" |
| `prisma migrate status` | ✅ PASS — "Database schema is up to date!" |
| Total migrations in history | 17 (16 pre-existing + 1 new) |

---

## 8. Test Results

| Test | Result |
| :--- | :--- |
| Existing Orders Compatibility (32 rows) | ✅ PASS |
| Coupons & Enrollments Intact (3 coupons, 595 enrollments) | ✅ PASS |
| PaymentTransaction CRUD — BigInt & Decimal types | ✅ PASS |
| `sepayTransactionId` Unique Constraint (P2002) | ✅ PASS |
| `PaymentWebhookEvent` Deduplication (P2002) | ✅ PASS |
| `onDelete: Restrict` Referential Integrity (P2003) | ✅ PASS |
| Verification Cleanup | ✅ PASS |
| TypeScript pre-existing errors | ⚠️ 16 pre-existing errors confirmed as baseline — not introduced by Step 02 |

---

## 9. Existing System Compatibility

**Zero regressions confirmed:**
- 32 existing orders retain all original field values; new columns default to `NULL`
- `createOrder(data, tx?)` repository function signature unchanged
- `formatOrderResponse()` in `order.service.ts` unchanged
- All existing API endpoints (`GET /api/orders`, `POST /api/orders`, `PUT /api/orders/:id`) continue to function without modification
- Existing `EOrderStatus` values (`PENDING`, `COMPLETED`, `REJECTED`) untouched
- Coupon and enrollment schemas and business logic untouched
- MongoDB/Mongoose connection and legacy models untouched

---

## 10. Issues and Limitations

| Issue | Severity | Resolution |
| :--- | :--- | :--- |
| `npx prisma migrate dev` requires interactive terminal | Low | Used `migrate diff` + manual SQL file + `migrate deploy` — equivalent result |
| `prisma generate` initial `EPERM` failure | Low | Caused by orphaned `tsx ./src/index.ts` process locking the DLL. Stopped safely; generate succeeded |
| Pre-existing TypeScript compilation errors (16 errors) | Low (baseline) | Confirmed as pre-existing baseline, not introduced by Step 02 |

---

## 11. Outstanding Work (Next Steps)

| Step | Scope | Description |
| :--- | :--- | :--- |
| **Step 03** | Core Services & Repositories | `payment.repository.ts`, `sepay.service.ts` (HMAC-SHA256 verification, VietQR URL builder), `payment.service.ts` (atomic fulfillment); update `order.service.ts` to generate `paymentCode` and `expiresAt` |
| **Step 04** | Webhook Endpoint & Controller | Configure raw body buffer in `express.json`, implement `payment.middleware.ts` (signature validation), `payment.controller.ts`, `payment.route.ts` |
| **Step 05** | Automated Testing & Regression | Execute 18-case test matrix; Postman regression; reconciliation cron job |
| **Coupon concurrency** | Step 03 | Atomic conditional increment strategy for `coupon.used` during order creation |
| **Order expiration worker** | Step 05 | Background job to mark stale `PENDING` orders with `expiresAt` in the past |

---

## 12. Readiness for Step 03

**✅ Step 02 is complete and Step 03 can proceed when approved.**

Pre-conditions met:
- ✅ All 3 payment enums defined in Prisma schema and `src/types/enum.ts`
- ✅ `PaymentTransaction` and `PaymentWebhookEvent` tables live in PostgreSQL
- ✅ Prisma Client v6.4.1 regenerated with full type support for new models
- ✅ `payment.model.ts` Zod schemas ready for use in services and controllers
- ✅ `Order.paymentCode` unique index ready for webhook-to-order matching
- ✅ `Order.expiresAt` column ready for 30-minute payment window logic
- ✅ All 7 database constraint tests pass
- ✅ Zero existing business logic modified

> **MANDATORY APPROVAL GATE**: Per project rules, Step 03 implementation will not begin until explicit approval is received from the project owner.
