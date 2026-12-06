# TMdemy AI E-Learning Platform — Step 01 Audit & Architecture Report: SePay Payment Integration
**Document Reference:** `docs/payment/STEP_01_REPORT.md`  
**Phase:** Step 01 — Audit Existing Order System & SePay Payment Integration Design  
**Date:** November 15, 2026  
**Status:** COMPLETE (ANALYSIS ONLY — NO CODE MODIFIED)  
**Lead Engineer:** Senior Backend Engineer & Software Architect  

---

## 1. Executive Summary

This engineering report delivers the completed technical analysis, system audit, and architectural design for integrating automated **SePay VietQR Bank Transfer Payments** into the **TMdemy E-Learning Backend**.

In accordance with strict project rules:
- **Zero source code was modified.**
- **`prisma/schema.prisma` was frozen and untouched.**
- **Zero database migrations or CLI migration commands were executed.**
- **Zero external packages were installed.**
- **All credentials and environment variables were strictly protected.**

The audit established that while the platform possesses solid relational schemas for `Order`, `Enrollment`, `Coupon`, and `Course`, the current system completely lacks an automated payment gateway. Paid courses remain indefinitely in `PENDING` state until manually approved by administrative staff. This architectural deliverable establishes the blueprint to replace this manual bottleneck with a real-time, bank-synced, cryptographically verified payment pipeline using VietQR and SePay webhooks.

---

## 2. Source Files Inspected & Audited

The audit inspected and traced the full call graph across the database, repository, service, controller, and routing layers:

1. **Database & Migrations**:
   - `prisma/schema.prisma` (Models: `Order`, `Coupon`, `Enrollment`, `Course`, `User`, Enums: `EOrderStatus`, `ECouponType`, `EEnrollmentStatus`)
   - `prisma/migrations/20260320073000_phase6_order_coupon_enrollment/migration.sql`
   - `prisma/migrations/20261106143000_add_ai_tutor_models/migration.sql`
2. **Order Domain**:
   - `src/routes/order.route.ts`
   - `src/controller/order.controller.ts`
   - `src/services/order.service.ts`
   - `src/repositories/order.repository.ts`
   - `src/models/order.model.ts`
   - `src/middlewares/order.middleware.ts`
3. **Enrollment Domain**:
   - `src/routes/enrollment.route.ts`
   - `src/controller/enrollment.controller.ts`
   - `src/services/enrollment.service.ts`
   - `src/repositories/enrollment.repository.ts`
4. **Coupon Domain**:
   - `src/routes/coupon.route.ts`
   - `src/services/coupon.service.ts`
   - `src/repositories/coupon.repository.ts`
5. **Runtime Server & Global Pipeline**:
   - `src/index.ts` (Express middlewares, body parsing, router mounting)
   - `src/config/prisma.ts` (Prisma singleton client)
   - `docs/api/ORDER_API.md` (Existing API specifications)
   - `sepay-guide.md` (Official SePay webhook documentation)

---

## 3. Key Findings & Deficiencies in the Existing Codebase

| Area | Current Implementation | Identified Risk / Technical Deficiency | Recommended Architectural Fix |
| :--- | :--- | :--- | :--- |
| **Payment Gateway** | No gateway exists. Paid orders stay `PENDING`. | Instructors/admins must manually verify bank statements and call `PUT /api/orders/:id`. Impossible to scale. | Integrate SePay webhook for sub-3-second automated verification. |
| **Order Code Format** | Generates `DH-${Date.now().toString().slice(6)}` with a hyphen (`-`). | SePay's payment code extractor uses regex matching configured prefix (e.g., `DH`) followed by digits/alphanumeric. Hyphens cause pattern match failure. | Add dedicated `paymentCode` field without hyphens (e.g. `DH849201`) while preserving `code`. |
| **Coupon Concurrency** | In `createOrderService`, `coupon.used` is only incremented when an order is `COMPLETED`. | For a coupon with `limit = 1`, multiple users can generate `PENDING` orders with the discount simultaneously and pay via bank transfer. | Serialize coupon checkout via Prisma transactions and order expiration timers. |
| **Express Raw Body** | In `src/index.ts`, `app.use(express.json())` discards the raw body buffer. | SePay calculates HMAC-SHA256 signatures on the raw byte stream. Re-serializing parsed JSON causes signature mismatch. | Add `verify` callback to `express.json` to store `req.rawBody` buffer. |
| **Enrollment Linkage** | `Enrollment` table has no foreign key to `Order`. | Audit trail between payments and active student access relies solely on `userId` + `courseId` timestamp correlation. | Maintain `Enrollment` unique compound key while recording `orderId` in `PaymentTransaction`. |
| **Order Expiration** | Orders have no expiration date. | A `PENDING` order created 6 months ago could theoretically be paid at old price or expired coupon terms. | Introduce `expiresAt` (default: 30 minutes) on orders. |

---

## 4. Deliverables Produced in Step 01

The following formal documentation and architecture specifications have been created in the workspace:

1. **Existing System Audit Document**:
   [docs/payment/STEP_01_EXISTING_SYSTEM_AUDIT.md](file:///D:/e-learning-project/e-learning_server/docs/payment/STEP_01_EXISTING_SYSTEM_AUDIT.md)
   *Comprehensive audit of data models, existing endpoints, 5 purchase lifecycle workflows, and 5 identified technical deficiencies.*

2. **SePay Integration Architecture Document**:
   [docs/payment/STEP_01_SEPAY_ARCHITECTURE.md](file:///D:/e-learning-project/e-learning_server/docs/payment/STEP_01_SEPAY_ARCHITECTURE.md)
   *Detailed architectural blueprints: proposed Prisma schema additions (`PaymentTransaction`, `PaymentWebhookEvent`, `Order` fields), VietQR dynamic rendering, raw buffer HMAC-SHA256 verification pipeline, atomic Prisma transactions, and edge-case resolution matrix.*

3. **Implementation Plan & Test Matrix**:
   [docs/payment/STEP_01_IMPLEMENTATION_PLAN.md](file:///D:/e-learning-project/e-learning_server/docs/payment/STEP_01_IMPLEMENTATION_PLAN.md)
   *Sequential execution plan (Steps 02 to 05), inventory of all files to be modified/created, 18-case test matrix, environment variables, and non-functional requirements.*

4. **Proposed API Contract Specification**:
   [api/payment/SEPAY_PAYMENT_API_DRAFT.md](file:///D:/e-learning-project/e-learning_server/api/payment/SEPAY_PAYMENT_API_DRAFT.md)
   *Strictly drafted API contracts for `POST /api/orders` (extended), `GET /api/orders/:id/payment`, `GET /api/orders/:id/status`, `POST /api/payment/sepay-webhook`, `GET /api/payment/transactions`, and `POST /api/payment/reconcile`.*

---

## 5. Risk Assessment & Mitigations

| Risk | Impact | Likelihood | Mitigation Strategy |
| :--- | :---: | :---: | :--- |
| **Webhook Signature Forgery** | High | Low | Reject requests lacking `X-SePay-Signature` or `X-SePay-Timestamp`. Calculate HMAC-SHA256 using `crypto.timingSafeEqual` against raw buffer. |
| **Replay Attacks** | High | Low | Reject any webhook with timestamp differing from server time by > 300 seconds (5 minutes). |
| **Duplicate Fulfillment on Retries** | Medium | High | Enforce database-level idempotency via `@unique` constraint on `PaymentTransaction.sepayTransactionId`. Check `order.status === 'COMPLETED'`. |
| **Underpayment by User** | Medium | Medium | Reject automatic enrollment if `transferAmount < order.total`. Mark transaction `PENDING_MANUAL_REVIEW` and keep order `PENDING`. |
| **SePay 30-Second Timeout** | High | Low | Complete atomic transaction and return `{"success": true}` within < 300ms. Defer long-running tasks (e.g. email delivery) to background jobs. |
| **Express Middleware Disruption** | High | Low | Ensure `express.json({ verify: ... })` does not mutate payload structure or alter existing routes. |

---

## 6. Readiness Criteria & Step 02 Approval Gate

Step 01 is now **100% complete**. All analysis and design artifacts have been finalized.

### Pre-conditions for Step 02 (Database Schema & Migrations):
1. Project Owner review and sign-off on the proposed schema additions (`PaymentTransaction`, `PaymentWebhookEvent`, `Order` fields).
2. Project Owner confirmation of SePay configuration parameters:
   - Bank name (e.g., `MBBank`)
   - Merchant account number
   - Payment code prefix (`DH`)
3. Authorization to proceed to Step 02 implementation.

> [!IMPORTANT]
> **MANDATORY APPROVAL GATE**: In compliance with project rules, work has halted at the conclusion of Step 01. No database changes or code modifications will be executed until explicit approval is received.
