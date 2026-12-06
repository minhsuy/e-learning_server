# TMdemy AI E-Learning Platform — SePay Payment Integration Implementation Plan
**Document Reference:** `docs/payment/STEP_01_IMPLEMENTATION_PLAN.md`  
**Current Status:** IMPLEMENTATION ROADMAP & TEST MATRIX (ANALYSIS PHASE — NO CODE MODIFIED)  
**Target Gateway:** SePay VietQR Bank Transfer  
**Target Environment:** Node.js, Express, TypeScript, PostgreSQL 16.11, Prisma ORM 6.4.1  

---

## 1. Phased Implementation Roadmap

The SePay Payment integration will be executed across four distinct, sequential steps following the TMdemy architecture standards and approval gates.

```
+-------------------------------------------------------------------------------------------------------+
|                                    SEPAY INTEGRATION PHASES                                           |
+-------------------------------------------------------------------------------------------------------+

  STEP 01: Audit Existing Order System & SePay Payment Integration Design
  [CURRENT STEP - ANALYSIS ONLY - NO CODE MODIFIED]
     |
     v
  STEP 02: Database Schema, Enums & Prisma Migrations
     - Update `prisma/schema.prisma` (Order extensions, PaymentTransaction, PaymentWebhookEvent, Enums)
     - Generate & apply SQL migration safely via `prisma migrate dev`
     - Update Zod Application Models in `src/models/`
     - Database integrity & constraint verification
     |
     v
  STEP 03: Core Payment Service, QR Generation & Functional Repositories
     - Create `src/repositories/payment.repository.ts` (pure functional, Prisma payload types)
     - Create `src/services/sepay.service.ts` (VietQR URL builder, HMAC verification, code generator)
     - Create `src/services/payment.service.ts` (atomic fulfillment transaction, under/overpayment handling)
     - Update `src/services/order.service.ts` (attach payment instructions to order creation)
     |
     v
  STEP 04: Webhook Endpoint, Raw Buffer Middleware & REST Controllers
     - Update `src/index.ts` to capture raw body buffer safely without breaking existing routes
     - Create `src/middlewares/payment.middleware.ts` (HMAC-SHA256 signature & timestamp validation)
     - Create `src/controller/payment.controller.ts` (webhook handler returning {"success": true})
     - Create `src/routes/payment.route.ts` mounted under `/api/payment`
     - Add order payment status polling endpoint: `GET /api/orders/:id/status`
     |
     v
  STEP 05: Comprehensive Automated Testing, Reconciliation & Regression Audit
     - Execute 18-case automated test suite (mock webhooks, signature forgery, idempotency, race conditions)
     - Verify API regression with existing Postman collection
     - Prepare optional background reconciliation cron job
     - Produce Final Implementation Report & Release Signoff
```

---

## 2. Inventory of Files to be Created / Modified

### 2.1. New Files to be Created in Steps 02–05
| File Path | Type | Architectural Responsibility |
| :--- | :--- | :--- |
| `prisma/migrations/20261116000000_add_sepay_payment_models/migration.sql` | SQL Migration | Creates `payment_transactions`, `payment_webhook_events`, enums, and alters `orders` table. |
| `src/models/payment.model.ts` | Zod Model | Runtime validation schemas & TypeScript types for SePay webhook payloads, QR query, and transactions. |
| `src/repositories/payment.repository.ts` | Repository | Functional PostgreSQL data access for `PaymentTransaction` and `PaymentWebhookEvent`. |
| `src/services/sepay.service.ts` | Service | VietQR URL rendering, payment code generation, and HMAC-SHA256 cryptographic verification. |
| `src/services/payment.service.ts` | Service | Core payment fulfillment orchestrator and atomic `$transaction` business rules. |
| `src/middlewares/payment.middleware.ts` | Middleware | Signature validation, replay attack check, and IP whitelisting. |
| `src/controller/payment.controller.ts` | Controller | Handles HTTP webhook requests, returns `{"success": true}`, and exposes payment status APIs. |
| `src/routes/payment.route.ts` | Router | Mounts `/api/payment/sepay-webhook`, `/api/payment/transactions`, and `/api/payment/reconcile`. |
| `tests/payment/sepay-webhook.test.ts` | Test Suite | Comprehensive Jest/Supertest suite verifying signatures, idempotency, amounts, and enrollments. |
| `scripts/test-sepay-webhook.ts` | Dev Tool | CLI utility to simulate SePay webhook deliveries with valid/invalid signatures in local development. |

### 2.2. Existing Files to be Modified in Steps 02–05
| File Path | Modification Scope | Architectural Guardrail |
| :--- | :--- | :--- |
| `prisma/schema.prisma` | Add `EPaymentMethod`, `EPaymentTransactionStatus`, `PaymentTransaction`, `PaymentWebhookEvent`, and 4 fields to `Order`. | Frozen in Step 01. Modified only in Step 02. |
| `src/index.ts` | Configure `express.json({ verify: ... })` to capture `req.rawBody` for webhook verification; mount payment routes. | Preserves all existing middleware behavior and global error handlers. |
| `src/models/order.model.ts` | Add `paymentMethod`, `paymentCode`, `paidAt`, `expiresAt` to Order schemas. | Backward compatible with existing zod parsers. |
| `src/repositories/order.repository.ts` | Add `findOrderByPaymentCode` and include payment status projection. | Pure functional async exports, supports `tx?: PrismaTransactionClient`. |
| `src/services/order.service.ts` | In `createOrderService`, generate `paymentCode`, `expiresAt`, and append payment instructions/VietQR link to response. | Preserves existing free course auto-completion and coupon calculation logic. |
| `src/controller/order.controller.ts` | Add `getOrderPaymentStatus` and `getOrderPaymentDetails` controller handlers. | Keeps existing CRUD methods intact. |
| `src/routes/order.route.ts` | Mount `GET /api/orders/:id/status` and `GET /api/orders/:id/payment`. | Preserves existing route paths and authentication middlewares. |

---

## 3. Comprehensive 18-Case Test Matrix

This test matrix covers all functional, cryptographic, security, concurrency, and financial edge cases required to certify the payment gateway for production.

| Test ID | Test Scenario | Current Support (Step 01) | Planned Support (Step 05) | Expected Behavior / Verification Criteria |
| :---: | :--- | :---: | :---: | :--- |
| **TC-01** | Free Course Order Creation (`total === 0`) | YES | YES | Order created with `status: COMPLETED`, `paymentMethod: FREE`, instant active enrollment. No QR generated. |
| **TC-02** | Paid Course Order Creation (`total > 0`) | YES (Partial) | YES | Order created with `status: PENDING`, `paymentMethod: SEPAY_BANK_TRANSFER`, dedicated `paymentCode`, VietQR URL, and 30m `expiresAt`. |
| **TC-03** | Webhook HMAC-SHA256 Valid Signature | NO | YES | Computes `sha256(timestamp + '.' + rawBody, secret)`; verifies constant-time equality; allows request. |
| **TC-04** | Webhook HMAC-SHA256 Invalid/Forged Signature | NO | YES | Rejects with HTTP 401 Unauthorized; logs security warning; no database changes. |
| **TC-05** | Webhook Missing Signature or Timestamp Header | NO | YES | Rejects with HTTP 401 Unauthorized; returns `{ success: false, message: 'Missing signature' }`. |
| **TC-06** | Webhook Replay Attack Check (Timestamp > 300s) | NO | YES | Rejects with HTTP 401 Unauthorized; rejects timestamps older than 5 minutes or in future. |
| **TC-07** | Webhook Fast Response Time (< 30s) | NO | YES | API returns `{"success": true}` with HTTP 200 within < 300ms to guarantee zero SePay timeouts. |
| **TC-08** | Webhook Idempotency (Duplicate Delivery) | NO | YES | Second webhook with identical `sepayTransactionId` is detected; returns `{"success": true}` immediately without duplicate fulfillment. |
| **TC-09** | Order Exact Amount Payment & Fulfillment | NO | YES | Inbound transfer matching `order.total` and `order.paymentCode`: order marked `COMPLETED`, enrollment activated, course sold incremented, coupon count finalized. |
| **TC-10** | Overpayment Handling (`transferAmount > total`) | NO | YES | Order marked `COMPLETED`, enrollment activated, note logged in `PaymentTransaction.notes` for accounting review. |
| **TC-11** | Underpayment Fraud Prevention (`transferAmount < total`) | NO | YES | Order remains `PENDING`, enrollment NOT activated, transaction recorded with status `PENDING_MANUAL_REVIEW`. |
| **TC-12** | Missing Payment Code in Content (Fallback Regex) | NO | YES | Regex scans raw transfer `content` for pattern `DH[0-9]{6,8}`; matches order if present. |
| **TC-13** | Unparseable Payment Code / Unmatched Transfer | NO | YES | Transaction saved with status `PENDING_MANUAL_REVIEW` and `orderId: null` for manual admin reconciliation. |
| **TC-14** | Payment for Already Completed Order | NO | YES | Transaction saved with status `IGNORED`; returns `{"success": true}`; does not re-increment course sold count. |
| **TC-15** | Payment for Expired Order (> 30 minutes) | NO | YES | Flagged as `PENDING_MANUAL_REVIEW` if order expired; prevents automatic redemption of expired discount deals. |
| **TC-16** | Outbound Bank Transfer Filter (`transferType: "out"`) | NO | YES | Webhook logs transaction as `IGNORED`; returns `{"success": true}`; no business logic triggered. |
| **TC-17** | Wrong Bank Account Filter | NO | YES | If `accountNumber` does not match `process.env.SEPAY_ACCOUNT_NUMBER`, transaction is rejected or ignored. |
| **TC-18** | High Concurrency Coupon Redemption Protection | NO | YES | Two simultaneous transfers attempting to redeem the last available coupon slot: atomic transaction serializes checkout and handles race condition gracefully. |

---

## 4. Dependencies & Technical Prerequisites

### 4.1. Runtime Dependencies
No heavy external SDKs or third-party payment wrappers are required:
- **`crypto`**: Built-in Node.js module used for `createHmac`, `timingSafeEqual`.
- **`nanoid`** or **`crypto.randomBytes`**: Used for deterministic alphanumeric payment code generation.
- **`express` & `express.json`**: Built-in middleware configured to expose raw buffer via `verify` callback.
- **`@prisma/client`**: Existing Prisma 6.4.1 client used for all database queries and `$transaction` workflows.

### 4.2. Operational & Environment Prerequisites
1. **Registered SePay Account**:
   - Access to `my.sepay.vn`.
   - Linked corporate/individual bank account (e.g. MBBank, Vietcombank).
2. **SePay Dashboard Configuration**:
   - Webhook URL: `https://<public-domain>/api/payment/sepay-webhook`.
   - Webhook Security: Select `HMAC-SHA256` and generate Secret Key.
   - Payment Code Configuration: Prefix `DH`, Suffix 6–8 characters, Numeric or Alphanumeric.
   - Filter Settings: Enable "Chỉ gửi khi có mã thanh toán" (optional) or let server handle all incoming credits.
3. **Local Testing Infrastructure**:
   - Cloudflare Tunnel (`cloudflared`) or ngrok for tunneling local Express server (`localhost:5000`) to a public HTTPS URL during end-to-end webhook testing.

---

## 5. Architectural Quality Attributes & Non-Functional Requirements

- **Zero API Regression**: Existing `POST /api/orders`, `GET /api/orders`, and `PUT /api/orders/:id` endpoints will maintain 100% backward compatibility for all existing clients.
- **Sub-Second Response Latency**: The webhook endpoint will complete database persistence and return `{"success": true}` in under 300ms, well within SePay's 30-second timeout threshold.
- **Financial Traceability**: Every transaction reported by the bank—regardless of whether it successfully matches an order—is permanently recorded in `payment_transactions` for reconciliation.
- **Strict TypeScript Strictness**: 0 new `any` declarations; all repository outputs will use `Prisma.PaymentTransactionGetPayload` and Zod inferred types.
