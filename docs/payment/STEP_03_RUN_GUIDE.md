# Step 03 — Developer run guide

These are internal services. Public payment endpoints are PROPOSED — NOT IMPLEMENTED.
Use a local development/test PostgreSQL database with the existing Step 02 migration.
Do not run the fixture suite in production. It explicitly rejects production mode and
non-local database hosts. No real bank transfer, SePay API, tunnel or HTTP server is needed.

## Configuration

Keep .env private. Set SEPAY_BANK_ACCOUNT, SEPAY_BANK_BIN, SEPAY_BANK_ACCOUNT_NAME and
SEPAY_WEBHOOK_SECRET for authenticated development ingress. Configure prefix DH with
an exactly eight-digit numeric suffix in SePay's payment-code settings. Defaults are
SEPAY_PAYMENT_CODE_PREFIX=DH and SEPAY_PAYMENT_EXPIRY_MINUTES=30. SEPAY_QR_TEMPLATE
defaults to compact2 for development; production needs a merchant-owned template per
[official Quick Link docs](https://www.vietqr.io/qr-dong). BANK_BIN accepts a bank BIN
or documented bank identifier. Account identifier is alphanumeric, at most 19 chars.

Configuration is lazy: unchanged manual/free API startup requires no bank credentials.
Free opt-in checkout also works without bank configuration. No fallback webhook secret
exists. Never include the secret in frontend data, raw logs or committed configuration.
The test suite sets synthetic account/config and an ephemeral secret in its own process;
it does not modify .env.

## Commands

Run from the repository root. Windows PowerShell may block npx.ps1; use npx.cmd.

```powershell
npx.cmd --no-install prisma validate
npx.cmd --no-install prisma generate
npx.cmd --no-install prisma migrate status
npx.cmd --no-install tsx scripts/test_step03_sepay_payment_core.ts
npx.cmd --no-install tsx scripts/test_order_eligibility.ts
npx.cmd --no-install tsc --noEmit
npx.cmd --no-install tsc --noEmit -p scripts/tsconfig.step03.json
```

The existing order regression script assumes its historical local fixture IDs exist.
The new core suite creates every purchase fixture itself. The project typecheck has
16 known baseline errors detailed in STEP_03_TEST_REPORT.md; do not count new errors
as baseline. No install or version update is required.

## Simulate success or an amount mismatch

The core suite is the safe, executable example: purchase() creates isolated user/course
fixtures, incoming() constructs a synthetic provider payload, signed() signs original
bytes with an ephemeral test secret, and finally removes only that run's identities.
TC-09 simulates success; TC-10 and TC-11 simulate underpayment and overpayment.
TC-20 and TC-38 test the final coupon slot; TC-26 tests persisted-inbox retry after failure.

For an existing **isolated fixture** in a development harness, the essential calls are:

```typescript
import { createHmac } from 'node:crypto'
import { createSepayOrderService } from '../../src/services/sepayOrder.service'
import { authenticateSepayPayment } from '../../src/services/sepay.service'
import { processAuthenticatedSepayEvent } from '../../src/services/payment.service'

// fixtureUserId/fixtureCourseId belong to this harness; never use a real customer's purchase.
const checkout = await createSepayOrderService(fixtureUserId, { courseId: fixtureCourseId })
const raw = Buffer.from(JSON.stringify({
  id: fixtureProviderTransactionId.toString(), // unique positive signed-BIGINT-compatible ID
  gateway: 'TESTBANK',
  transactionDate: '2026-11-16 12:00:00',
  accountNumber: process.env.SEPAY_BANK_ACCOUNT,
  code: checkout.order.paymentCode,
  content: checkout.order.paymentCode,
  transferType: 'in',
  transferAmount: checkout.order.total
}))
const timestamp = Math.floor(Date.now() / 1000).toString()
const secret = process.env.SEPAY_WEBHOOK_SECRET
if (!secret) throw new Error('Configure a local test secret')
const signature = 'sha256=' + createHmac('sha256', secret)
  .update(`${timestamp}.`).update(raw).digest('hex')
const authenticated = authenticateSepayPayment(raw, signature, timestamp, secret)
await processAuthenticatedSepayEvent(authenticated)
```

To simulate a mismatch, construct a **new** transaction ID and sign a new raw payload
with total - 1 or total + 1. Expect PENDING_MANUAL_REVIEW and no enrollment activation.
Do not edit bytes after signing. Replaying the same provider ID is a duplicate, not a
new payment. Never mark a transaction SUCCESS manually as part of a simulation.

## Inspect results and inbox

Use existing Prisma singleton/read helpers in the local harness:

```typescript
import { prisma } from '../../src/config/prisma'
import { findOrderPaymentTransactions, findWebhookEvent } from '../../src/repositories/payment.repository'
import { processStoredSepayEvent } from '../../src/services/payment.service'

const order = await prisma.order.findUnique({ where: { id: fixtureOrderId } })
const transactions = await findOrderPaymentTransactions(fixtureOrderId)
const inbox = await findWebhookEvent(fixtureProviderTransactionId)
// When FAILED.nextRetryAt is due, retry using only the trusted durable inbox ID:
await processStoredSepayEvent(fixtureProviderTransactionId)
```

Success means order COMPLETED + paidAt, exactly one active enrollment, one sold count
increase, one coupon consumption if applicable and transaction SUCCESS. Inbox PROCESSED
also includes manual-review/ignored outcomes; inspect the financial status and notes.
Check attemptCount, processingStartedAt, nextRetryAt, lastError and processedAt when
diagnosing retries. PROCESSING claims older than two minutes are eligible for recovery;
attemptCount fences stale writers. No background process invokes these helpers yet.

## Diagnosis and cleanup

Authentication failure: check original Buffer, sha256 hex encoding, configured secret
and host clock. No unauthenticated inbox insert should occur. Code mismatch: check
dashboard prefix/suffix and payload.code; arbitrary content is not regex-matched here.
Manual review: inspect notes, stored order amount/expiry and coupon eligibility. A
coupon becoming unavailable never changes the charged total or discards the transfer.

Expected P2002/P2034 and the deliberate P2003 failure appear in core-test logs and are
asserted, not hidden. Standalone legacy notifications log Socket.IO-not-initialized;
notification persistence is still verified. Full production socket delivery is untested.

The dedicated suite cleans up in finally in dependency order, using only generated
UUIDs and recorded synthetic provider IDs. It verifies the full original Orders,
Coupons and Enrollments snapshot and absence of its financial/inbox/user fixtures.
If interrupted externally, inspect the generated fixture identities in that run's
harness/debugger and remove only those exact records in dependency order. Never use
TRUNCATE, reset, prefix-wide deletion, historical IDs or production cleanup. Do not
reuse the older Step 02 verifier against historical orders: its DELETE probe is not
needed for this step. Core TC-19 exercises an invalid FK only on isolated fixtures.
