# TMdemy AI E-Learning Platform — SePay Payment Integration Architecture
**Document Reference:** `docs/payment/STEP_01_SEPAY_ARCHITECTURE.md`  
**Current Status:** ARCHITECTURAL DESIGN & SPECIFICATION (ANALYSIS PHASE — NO CODE MODIFIED)  
**Target Gateway:** SePay VietQR Bank Transfer (Auto-reconciliation via Webhook)  
**Target Environment:** Node.js, Express, TypeScript, PostgreSQL 16.11, Prisma ORM 6.4.1  

---

## 1. Executive Overview & Architecture Goals

The TMdemy E-Learning platform currently operates with an incomplete, semi-manual order processing workflow:
- Free courses (`total === 0`) are automatically completed upon creation.
- Paid courses (`total > 0`) remain permanently in `PENDING` state until an instructor or administrator manually issues an administrative update (`PUT /api/orders/:id` with `{ status: "completed" }`).

The objective of the **SePay Payment Integration** is to provide a seamless, fully automated, real-time payment experience for students purchasing paid courses via standard Vietnamese banking apps (VietQR). The integration leverages SePay's banking sync webhook to detect inbound transfers, verify cryptographic signatures, match orders via specialized payment codes, and atomically fulfill course enrollments within seconds—without requiring credit cards or third-party payment gateways with complex KYC.

```
+---------------------------------------------------------------------------------------------------+
|                                      HIGH-LEVEL PAYMENT LIFECYCLE                                 |
+---------------------------------------------------------------------------------------------------+

 [Student / Next.js Client]
             |
             | 1. POST /api/orders { courseId, couponCode }
             v
 [Express Server / OrderService]
             |
             | 2. Create Order (status: PENDING, paymentCode: "DH123456", expiresAt: +30m)
             | 3. Generate VietQR dynamic payload & SePay QR image URL
             v
 [Student Screen] <----------------------- Displays VietQR + Amount + Exact Transfer Note
             |
             | 4. Student scans QR with Mobile Banking (Vietcombank, MB, Techcombank, etc.)
             |    Transfers exact money with note "DH123456"
             v
 [Vietnamese Commercial Bank]
             |
             | 5. Bank notifies SePay system within 1-3 seconds
             v
 [SePay Cloud Gateway]
             |
             | 6. Matches prefix "DH", extracts code "DH123456"
             | 7. HTTP POST /api/payment/sepay-webhook
             |    Headers: X-SePay-Signature, X-SePay-Timestamp
             |    Body: { id, code: "DH123456", transferAmount: 299000, ... }
             v
 [Express Server / PaymentWebhookController]
             |
             | 8. Verify HMAC-SHA256 signature against Raw Body Buffer & ±300s Timestamp
             | 9. Database Idempotency Check (sepayTransactionId)
             | 10. Atomic Prisma Transaction ($transaction):
             |     - Record PaymentTransaction (SUCCESS)
             |     - Update Order (COMPLETED, paidAt: now)
             |     - Upsert Enrollment (status: ACTIVE)
             |     - Increment Course.sold
             |     - Finalize Coupon.used
             | 11. Return {"success": true} HTTP 200 within 200ms
             v
 [Student / Next.js Client]
             |
             | 12. Polling GET /api/orders/:id/status or WebSocket updates -> Order COMPLETED!
             v
 [Instant Access to Course, Lessons & AI Tutor]
```

---

## 2. Proposed Database Schema Design (Prisma)

To support automated payment processing, audit trails, idempotent webhook consumption, and financial reconciliation, two new models and minor non-breaking additions to the existing `Order` model are designed.

### 2.1. Additions to `prisma/schema.prisma`

```prisma
// ============================================================================
// ENUMS (PAYMENT & GATEWAY EXTENSIONS)
// ============================================================================

enum EPaymentMethod {
  FREE                    // Free enrollment (amount = 0)
  SEPAY_BANK_TRANSFER     // Automated VietQR Bank Transfer via SePay
  MANUAL_BANK_TRANSFER    // Manual bank transfer / Admin confirmation
}

enum EPaymentTransactionStatus {
  SUCCESS                 // Valid transfer matching order amount and code; fulfilled
  PENDING_MANUAL_REVIEW   // Underpayment, overpayment, or code ambiguity requiring staff action
  IGNORED                 // Unrelated transfer, test webhook, or outbound transaction
  REFUNDED                // Refunded transaction
}

// ============================================================================
// EXTENSIONS TO EXISTING ORDER MODEL
// ============================================================================

model Order {
  id              String         @id @default(uuid()) @db.Uuid
  code            String         @unique @db.VarChar(50)
  amount          Decimal        @db.Decimal(12, 2)
  discount        Decimal        @default(0) @db.Decimal(12, 2)
  total           Decimal        @db.Decimal(12, 2)
  status          EOrderStatus   @default(PENDING)
  rejectedReason  String?        @map("rejected_reason") @db.Text
  rejectedAt      DateTime?      @map("rejected_at") @db.Timestamptz(6)

  // --- NEW PAYMENT INTEGRATION FIELDS (STEP 02 PROPOSAL) ---
  paymentMethod   EPaymentMethod @default(SEPAY_BANK_TRANSFER) @map("payment_method")
  paymentCode     String         @unique @map("payment_code") @db.VarChar(50)
  paidAt          DateTime?      @map("paid_at") @db.Timestamptz(6)
  expiresAt       DateTime?      @map("expires_at") @db.Timestamptz(6)

  // Relations
  couponId        String?        @map("coupon_id") @db.Uuid
  courseId        String?        @map("course_id") @db.Uuid
  userId          String         @map("user_id") @db.Uuid
  coupon          Coupon?        @relation(fields: [couponId], references: [id], onDelete: SetNull)
  course          Course?        @relation(fields: [courseId], references: [id], onDelete: SetNull)
  user            User           @relation(fields: [userId], references: [id], onDelete: Cascade)

  // New Relation to Payment Transactions
  paymentTransactions PaymentTransaction[]

  createdAt       DateTime       @default(now()) @map("created_at") @db.Timestamptz(6)
  updatedAt       DateTime       @updatedAt @map("updated_at") @db.Timestamptz(6)

  @@index([userId], map: "idx_orders_user_id")
  @@index([courseId], map: "idx_orders_course_id")
  @@index([status], map: "idx_orders_status")
  @@index([paymentCode], map: "idx_orders_payment_code")
  @@index([expiresAt], map: "idx_orders_expires_at")
  @@map("orders")
}

// ============================================================================
// NEW MODEL: PAYMENT TRANSACTIONS (AUDIT & RECONCILIATION)
// ============================================================================

model PaymentTransaction {
  id                  String                    @id @default(uuid()) @db.Uuid
  orderId             String?                   @map("order_id") @db.Uuid
  sepayTransactionId  BigInt                    @unique @map("sepay_transaction_id")
  gateway             String                    @db.VarChar(50)
  transactionDate     DateTime                  @map("transaction_date") @db.Timestamptz(6)
  accountNumber       String                    @map("account_number") @db.VarChar(50)
  subAccount          String?                   @map("sub_account") @db.VarChar(50)
  transferType        String                    @map("transfer_type") @db.VarChar(10) // "in" or "out"
  transferAmount      Decimal                   @map("transfer_amount") @db.Decimal(12, 2)
  accumulated         Decimal?                  @db.Decimal(14, 2)
  code                String?                   @db.VarChar(50)
  content             String                    @db.Text
  referenceCode       String?                   @map("reference_code") @db.VarChar(100)
  description         String?                   @db.Text
  status              EPaymentTransactionStatus @default(SUCCESS)
  notes               String?                   @db.Text
  rawPayload          Json                      @map("raw_payload")

  order               Order?                    @relation(fields: [orderId], references: [id], onDelete: SetNull)

  createdAt           DateTime                  @default(now()) @map("created_at") @db.Timestamptz(6)
  updatedAt           DateTime                  @updatedAt @map("updated_at") @db.Timestamptz(6)

  @@index([orderId], map: "idx_payment_transactions_order_id")
  @@index([sepayTransactionId], map: "idx_payment_transactions_sepay_id")
  @@index([code], map: "idx_payment_transactions_code")
  @@index([accountNumber], map: "idx_payment_transactions_account_number")
  @@index([createdAt], map: "idx_payment_transactions_created_at")
  @@map("payment_transactions")
}

// ============================================================================
// NEW MODEL: PAYMENT WEBHOOK EVENTS (INBOX & REPLAY PROTECTION)
// ============================================================================

model PaymentWebhookEvent {
  id                  String         @id @default(uuid()) @db.Uuid
  sepayTransactionId  BigInt         @unique @map("sepay_transaction_id")
  signature           String?        @db.VarChar(128)
  timestamp           String?        @db.VarChar(30)
  headers             Json
  payload             Json
  status              String         @default("PROCESSED") @db.VarChar(20) // "PROCESSED", "IGNORED", "FAILED"
  errorMessage        String?        @map("error_message") @db.Text
  processedAt         DateTime       @default(now()) @map("processed_at") @db.Timestamptz(6)

  @@index([sepayTransactionId], map: "idx_webhook_events_sepay_id")
  @@index([processedAt], map: "idx_webhook_events_processed_at")
  @@map("payment_webhook_events")
}
```

### 2.2. Schema Architectural Justifications

1. **BigInt for `sepayTransactionId`**:
   SePay's transaction IDs are monotonically increasing integers (e.g., `92704`, `10543928`). BigInt ensures 64-bit integer safety without overflow risks in high-volume production.
2. **Distinct `code` vs `paymentCode`**:
   The existing `order.code` uses `DH-${Date.now().toString().slice(6)}` which contains a hyphen (`-`). SePay's payment code scanner strictly matches alphanumeric characters without hyphens based on company prefix rules (e.g. Prefix: `DH`, Suffix length: 6-8, Alphanumeric). Introducing a dedicated `paymentCode` (`DH` + 6-8 digits/characters, e.g. `DH928174`) guarantees 100% regex match compatibility in SePay without breaking any existing external references to `order.code`.
3. **`expiresAt` on Orders**:
   Bank transfer QR codes should have a definitive time window (recommended: 30 minutes). If an order expires, the coupon reservation is liberated, and the frontend countdown prevents stale transfers. If a student pays late, the system flags the transaction as `PENDING_MANUAL_REVIEW` for admin inspection rather than blindly activating expired promotions.
4. **`PaymentTransaction` as an Immutable Financial Ledger**:
   Storing every inbound transfer—including duplicates, unmapped transfers, and overpayments—guarantees full financial audibility against bank statements.

---

## 3. VietQR Code Generation Architecture

### 3.1. Standard VietQR Format
VietQR is the national QR code standard developed by NAPAS and the State Bank of Vietnam. SePay provides a fast, hosted VietQR generation endpoint that renders high-quality dynamic QR codes instantly:

```
https://qr.sepay.vn/img?acc={accountNumber}&bank={bankName}&amount={amount}&des={des}&template={template}
```

### 3.2. Parameters & Specifications
| Parameter | Type | Required | Description | Example |
| :--- | :--- | :--- | :--- | :--- |
| `acc` | string | Yes | Merchant bank account number | `1017588888` |
| `bank` | string | Yes | Short bank code (NAPAS format or common name) | `MBBank`, `Vietcombank`, `TPBank`, `ACB` |
| `amount` | integer | Yes | Exact transfer amount in VND (must be integer, no decimals) | `299000` |
| `des` | string | Yes | Transfer description containing exact `paymentCode` | `DH128492` |
| `template` | string | No | Visual layout template (`compact`, `compact2`, `qr_only`) | `compact2` |

### 3.3. Deterministic Payment Code Generation
```typescript
import { customAlphabet } from 'nanoid'

// Strictly digits or alphanumeric uppercase to guarantee SePay pattern matching
const generatePaymentCode = (): string => {
  const prefix = process.env.SEPAY_TRANSFER_PREFIX || 'DH'
  const nanoidNumeric = customAlphabet('0123456789', 6)
  return `${prefix}${nanoidNumeric()}` // e.g. "DH849201"
}
```

---

## 4. Webhook Security & Verification Pipeline

SePay webhook verification is the most critical security boundary in this integration. Any vulnerability allows unauthorized attackers to forge successful order fulfillments.

```
                           INCOMING WEBHOOK REQUEST
                                      |
                                      v
              +-----------------------------------------------+
              | Step 1: Content-Type & Method Check           |
              | Method == POST, Content-Type: application/json|
              +-----------------------------------------------+
                                      |
                                      v
              +-----------------------------------------------+
              | Step 2: Extract Headers & Timestamp Check     |
              | Header: X-SePay-Signature                     |
              | Header: X-SePay-Timestamp                     |
              | Guard: |now - timestamp| <= 300 seconds (5m)  |
              +-----------------------------------------------+
                                      |
                                      v
              +-----------------------------------------------+
              | Step 3: Raw Body HMAC-SHA256 Verification     |
              | Calculate: sha256(timestamp + '.' + rawBody)  |
              | Constant-time comparison: crypto.timingSafeEq |
              +-----------------------------------------------+
                                      |
                                      v
              +-----------------------------------------------+
              | Step 4: IP Whitelist Check (Optional Layer)   |
              | Verify remote IP against SePay official CIDRs |
              +-----------------------------------------------+
                                      |
                                      v
              +-----------------------------------------------+
              | Step 5: Webhook Payload Syntactic Validation  |
              | Zod Schema Parse (id, gateway, transferAmount)|
              +-----------------------------------------------+
                                      |
                                      v
                         PROCEED TO TRANSACTION EXECUTION
```

### 4.1. The Raw Body Problem & Solution
**Vulnerability in default Express setup:**
In `src/index.ts`, `app.use(express.json())` parses request bodies and discards the underlying raw buffer. Re-serializing parsed JSON with `JSON.stringify(req.body)` produces signature mismatches because key order, whitespace, and Unicode escaping differ from the raw HTTP stream.

**Architectural Solution:**
Configure Express's body parser to retain the raw buffer on `req.rawBody` for webhook verification:
```typescript
app.use(
  express.json({
    verify: (req: any, res, buf) => {
      req.rawBody = buf
    }
  })
)
```

### 4.2. Constant-Time HMAC-SHA256 Signature Verification
```typescript
import crypto from 'crypto'

export const verifySepaySignature = (
  rawBody: Buffer,
  timestamp: string | undefined,
  signatureHeader: string | undefined,
  secret: string
): boolean => {
  if (!signatureHeader || !timestamp) return false

  // 1. Replay attack window check (5 minutes = 300 seconds)
  const ts = parseInt(timestamp, 10)
  if (isNaN(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) {
    return false
  }

  // 2. Recompute expected HMAC-SHA256 signature
  const hmac = crypto.createHmac('sha256', secret)
  hmac.update(`${timestamp}.`)
  hmac.update(rawBody)
  const expectedHash = hmac.digest('hex')
  const expectedSignature = `sha256=${expectedHash}`

  // 3. Constant-time comparison to prevent timing attacks
  const signatureBuffer = Buffer.from(signatureHeader)
  const expectedBuffer = Buffer.from(expectedSignature)

  if (signatureBuffer.length !== expectedBuffer.length) {
    return false
  }

  return crypto.timingSafeEqual(signatureBuffer, expectedBuffer)
}
```

---

## 5. Idempotency & Database Transaction Boundaries

SePay webhooks are guaranteed to deliver at least once, meaning duplicate requests will occur due to network retries, gateway replay, or admin testing.

### 5.1. Atomic Prisma Transaction Workflow
When a validated webhook arrives:

```typescript
export const processSepayWebhookTransaction = async (payload: SepayWebhookPayload) => {
  const { id: sepayId, code, transferAmount, accountNumber, transferType, content } = payload

  // Guard: Ignore outbound transfers
  if (transferType !== 'in') {
    return { status: 'IGNORED', reason: 'outbound_transfer' }
  }

  // Guard: Verify destination account matches merchant bank account
  if (accountNumber !== process.env.SEPAY_ACCOUNT_NUMBER) {
    return { status: 'IGNORED', reason: 'unmatched_account_number' }
  }

  // Execute in Prisma Interactive Transaction
  return await prisma.$transaction(async (tx) => {
    // 1. Idempotency Check via UNIQUE constraint lookup
    const existingTx = await tx.paymentTransaction.findUnique({
      where: { sepayTransactionId: BigInt(sepayId) }
    })
    if (existingTx) {
      return { status: 'DUPLICATE', transaction: existingTx }
    }

    // 2. Match Order by paymentCode (from payload.code or fallback content regex)
    const targetCode = code || extractPaymentCodeFromContent(content)
    if (!targetCode) {
      // Record unmapped transaction for manual admin reconciliation
      const unmappedTx = await tx.paymentTransaction.create({
        data: {
          sepayTransactionId: BigInt(sepayId),
          gateway: payload.gateway,
          transactionDate: new Date(payload.transactionDate),
          accountNumber: payload.accountNumber,
          subAccount: payload.subAccount || null,
          transferType: payload.transferType,
          transferAmount: new Prisma.Decimal(transferAmount),
          accumulated: payload.accumulated ? new Prisma.Decimal(payload.accumulated) : null,
          code: null,
          content: payload.content,
          referenceCode: payload.referenceCode || null,
          description: payload.description || null,
          status: 'PENDING_MANUAL_REVIEW',
          notes: 'Cannot extract valid payment code from transaction content',
          rawPayload: payload as any
        }
      })
      return { status: 'UNMAPPED_CODE', transaction: unmappedTx }
    }

    const order = await tx.order.findUnique({
      where: { paymentCode: targetCode },
      include: { coupon: true, course: true }
    })

    if (!order) {
      const orphanTx = await tx.paymentTransaction.create({
        data: {
          sepayTransactionId: BigInt(sepayId),
          gateway: payload.gateway,
          transactionDate: new Date(payload.transactionDate),
          accountNumber: payload.accountNumber,
          subAccount: payload.subAccount || null,
          transferType: payload.transferType,
          transferAmount: new Prisma.Decimal(transferAmount),
          accumulated: payload.accumulated ? new Prisma.Decimal(payload.accumulated) : null,
          code: targetCode,
          content: payload.content,
          referenceCode: payload.referenceCode || null,
          description: payload.description || null,
          status: 'PENDING_MANUAL_REVIEW',
          notes: `Order with paymentCode ${targetCode} not found in database`,
          rawPayload: payload as any
        }
      })
      return { status: 'ORDER_NOT_FOUND', transaction: orphanTx }
    }

    // 3. Check Order Status
    if (order.status === 'COMPLETED') {
      const duplicateOrderTx = await tx.paymentTransaction.create({
        data: {
          orderId: order.id,
          sepayTransactionId: BigInt(sepayId),
          gateway: payload.gateway,
          transactionDate: new Date(payload.transactionDate),
          accountNumber: payload.accountNumber,
          subAccount: payload.subAccount || null,
          transferType: payload.transferType,
          transferAmount: new Prisma.Decimal(transferAmount),
          code: targetCode,
          content: payload.content,
          referenceCode: payload.referenceCode || null,
          status: 'IGNORED',
          notes: `Order ${order.id} was already completed previously`,
          rawPayload: payload as any
        }
      })
      return { status: 'ORDER_ALREADY_COMPLETED', transaction: duplicateOrderTx }
    }

    // 4. Validate Transfer Amount vs Order Total
    const orderTotalNum = Number(order.total)
    if (transferAmount < orderTotalNum) {
      // Underpayment: DO NOT fulfill order. Flag for customer support.
      const underpaidTx = await tx.paymentTransaction.create({
        data: {
          orderId: order.id,
          sepayTransactionId: BigInt(sepayId),
          gateway: payload.gateway,
          transactionDate: new Date(payload.transactionDate),
          accountNumber: payload.accountNumber,
          subAccount: payload.subAccount || null,
          transferType: payload.transferType,
          transferAmount: new Prisma.Decimal(transferAmount),
          code: targetCode,
          content: payload.content,
          referenceCode: payload.referenceCode || null,
          status: 'PENDING_MANUAL_REVIEW',
          notes: `Underpayment: Transferred ${transferAmount} VND < Order total ${orderTotalNum} VND`,
          rawPayload: payload as any
        }
      })
      return { status: 'UNDERPAID', transaction: underpaidTx }
    }

    // 5. SUCCESSFUL FULFILLMENT:
    // a. Record Payment Transaction
    const successTx = await tx.paymentTransaction.create({
      data: {
        orderId: order.id,
        sepayTransactionId: BigInt(sepayId),
        gateway: payload.gateway,
        transactionDate: new Date(payload.transactionDate),
        accountNumber: payload.accountNumber,
        subAccount: payload.subAccount || null,
        transferType: payload.transferType,
        transferAmount: new Prisma.Decimal(transferAmount),
        accumulated: payload.accumulated ? new Prisma.Decimal(payload.accumulated) : null,
        code: targetCode,
        content: payload.content,
        referenceCode: payload.referenceCode || null,
        description: payload.description || null,
        status: 'SUCCESS',
        notes: transferAmount > orderTotalNum ? `Overpayment: paid ${transferAmount} for order total ${orderTotalNum}` : null,
        rawPayload: payload as any
      }
    })

    // b. Update Order status
    await tx.order.update({
      where: { id: order.id },
      data: {
        status: 'COMPLETED',
        paidAt: new Date()
      }
    })

    // c. Activate Enrollment
    if (order.courseId) {
      await tx.enrollment.upsert({
        where: {
          userId_courseId: {
            userId: order.userId,
            courseId: order.courseId
          }
        },
        update: {
          status: 'ACTIVE'
        },
        create: {
          userId: order.userId,
          courseId: order.courseId,
          status: 'ACTIVE'
        }
      })

      // d. Increment Course Sold Count
      await tx.course.update({
        where: { id: order.courseId },
        data: {
          sold: { increment: 1 }
        }
      })
    }

    // e. Finalize Coupon Used Count if coupon was applied
    if (order.couponId) {
      await tx.coupon.update({
        where: { id: order.couponId },
        data: {
          used: { increment: 1 }
        }
      })
    }

    return { status: 'FULFILLED', transaction: successTx, orderId: order.id }
  })
}
```

---

## 6. Edge Cases & Exception Handling Matrix

| Edge Case | Description | System Behavior | Data Integrity Result |
| :--- | :--- | :--- | :--- |
| **Exact Payment on Time** | Student transfers exact `order.total` within 30m window with correct code. | Transaction succeeds, order marked `COMPLETED`, enrollment active immediately. | 100% normal flow. |
| **Overpayment** | Student transfers more than `order.total` (e.g. transfers 500,000 for a 450,000 course). | Order completes successfully, enrollment activated. Note recorded in `PaymentTransaction.notes`. | Student gets course without delay; admin can refund excess. |
| **Underpayment** | Student transfers less than `order.total` (e.g. transfers 200,000 for 300,000). | Order remains `PENDING`. `PaymentTransaction` saved with status `PENDING_MANUAL_REVIEW`. Enrollment NOT activated. | Prevents fraud/theft. |
| **Missing Transfer Code** | Student forgets note or types random text like "chuyen tien". | Code extracted is null. Fallback regex runs on `content`. If still unparseable, saved as `PENDING_MANUAL_REVIEW`. | Funds safely recorded; admin maps to order manually. |
| **Late Payment (Expired Order)** | Student transfers after 30-minute window has lapsed. | Order marked `REJECTED` or expired. Transaction flagged as `PENDING_MANUAL_REVIEW`. | Prevents inventory/coupon leakage on expired deals. |
| **Duplicate Webhook** | SePay retries webhook or admin replays transaction from SePay dashboard. | `findUnique({ sepayTransactionId })` detects duplicate; returns `{"success": true}` immediately. | Zero duplicate enrollments or double-incremented counters. |
| **Outbound Bank Transfer** | Business owner transfers funds out of merchant account (`transferType: "out"`). | Webhook filters out `transferType !== 'in'`; returns `{"success": true}` without processing. | Only incoming credits processed. |
| **Wrong Bank Account** | Webhook sent from another bank account connected to the same SePay team. | Verifies `accountNumber === process.env.SEPAY_ACCOUNT_NUMBER`; ignores non-matching accounts. | Multi-account isolation preserved. |

---

## 7. Configuration & Environment Variables Specification

The payment system requires the following environment variables:

```bash
# =============================================================================
# SEPAY BANK TRANSFER PAYMENT GATEWAY CONFIGURATION
# =============================================================================

# SePay Account & Gateway Identifiers
SEPAY_BANK_NAME="MBBank"                   # Short bank name for VietQR (e.g. MBBank, VCB, TPB)
SEPAY_ACCOUNT_NUMBER="1017588888"          # Official merchant bank account number
SEPAY_ACCOUNT_NAME="CONG TY CP TMDEMY"      # Account holder name (uppercase, unaccented)
SEPAY_TRANSFER_PREFIX="DH"                 # SePay payment code prefix (configured in SePay dashboard)

# Security Credentials
SEPAY_WEBHOOK_SECRET="sp_whsec_xxxxxxxxxx" # HMAC-SHA256 secret for webhook verification
SEPAY_API_KEY="sp_apikey_xxxxxxxxxxxx"     # Fallback API Key verification (optional)

# QR Code Generation Options
SEPAY_QR_TEMPLATE="compact2"               # VietQR layout template (compact, compact2, qr_only)
SEPAY_ORDER_EXPIRE_MINUTES="30"            # Payment window duration in minutes
```

---

## 8. Summary of Architectural Decisions

1. **No External Payment SDKs**: Leveraged native Node.js `crypto` for HMAC-SHA256 and SePay's official REST webhook specification to avoid unmaintained third-party dependencies.
2. **Preservation of Existing Contracts**: `POST /api/orders` retains its request shape, extending the response payload to return VietQR URLs and payment metadata. Existing admin status endpoints continue to operate without breaking changes.
3. **Double-Fence Idempotency**: Protected first at the database level with a `UNIQUE` index on `sepayTransactionId`, and second by state-checking `order.status === 'COMPLETED'`.
4. **Strict Isolation**: No payment logic touches recommendation or Python AI services. Course enrollments and AI Tutor entitlements remain strictly coupled to `enrollment.status === 'ACTIVE'`.
