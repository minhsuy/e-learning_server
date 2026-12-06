# STEP 04 — Windows development run guide

Implemented URLs:
- POST /api/payments/sepay/webhook — inbound API Key
- POST /api/payments/checkout — existing access JWT
- GET /api/payments/orders/:orderId/status — access JWT plus owner/admin check

No deployment, external delivery, bank transfer or Next.js implementation was performed.

## 1. PostgreSQL and configuration

The verified local database is PostgreSQL at localhost:5432, database tmdemy, with the
existing 17 migrations. If your service is stopped, find its installed Windows name:

```powershell
Get-Service -Name 'postgresql*'
# Only if needed, use the exact installed service name (an elevated terminal may be required):
Start-Service -Name '<installed-postgresql-service-name>'
npx.cmd --no-install prisma validate
npx.cmd --no-install prisma migrate status
```

Do not reset databases, create migrations or reinstall PostgreSQL for this step.
The existing .env and SEPAY_API_KEY value were not modified. Reuse that inbound key
in the dashboard's API Key webhook configuration. It may be distinct from REST API
credentials. Never display/log it or put it in a frontend variable.

Required paid-checkout/settlement configuration: SEPAY_BANK_ACCOUNT, SEPAY_BANK_BIN,
SEPAY_BANK_ACCOUNT_NAME. Optional defaults: SEPAY_PAYMENT_CODE_PREFIX=DH,
SEPAY_PAYMENT_EXPIRY_MINUTES=30, SEPAY_QR_TEMPLATE=compact2. Production Quick Link
requires a merchant-owned template. Configure the SePay code extractor with your
prefix and exactly eight numeric suffix digits. HMAC's SEPAY_WEBHOOK_SECRET is optional
and is not required by this API Key route.

Worker defaults:

```dotenv
SEPAY_WEBHOOK_WORKER_ENABLED=true
SEPAY_WEBHOOK_POLL_INTERVAL_MS=1000
SEPAY_WEBHOOK_BATCH_SIZE=20
SEPAY_WEBHOOK_CONCURRENCY=2
SEPAY_WEBHOOK_MAX_ATTEMPTS=8
```

Use consistent retry settings across application instances. A disabled worker leaves
accepted events durably queued until processing is re-enabled. Invalid worker settings
log a sanitized startup message and disable its startup; check these variables if
events remain RECEIVED. Account/template values must be configured, not guessed.

## 2. Start the backend

```powershell
npm.cmd run dev
```

The actual port is the application's PORT environment variable; use the startup
console URL. No running public URL is implied. If a development port must be selected
explicitly, choose an available one for that PowerShell session, for example:

```powershell
$env:PORT = '3001'
npm.cmd run dev
```

Then the local base URL for that session is http://localhost:3001. Preserve your
existing .env choices. Startup begins inbox recovery and subsequent polling. Ctrl+C
stops new worker work and waits for in-flight work before closing Prisma. Importing
createApp in tests starts neither cron jobs nor Telegram polling.

## 3. Automated local tests (recommended)

```powershell
npx.cmd --no-install tsx scripts/test_step04_sepay_webhook.ts
npx.cmd --no-install tsx scripts/test_step03_sepay_payment_core.ts
npx.cmd --no-install tsx scripts/test_order_eligibility.ts
npx.cmd --no-install tsc --noEmit
npx.cmd --no-install tsc --noEmit -p scripts/tsconfig.step04.json
```

PowerShell may block npx.ps1; npx.cmd uses the same installed CLI without changing
execution policy. No dependency installation is needed. Tests use local Express on
an ephemeral loopback port and isolated PostgreSQL fixtures. They reject production
mode and remote database hosts. STEP 04 uses synthetic credentials only inside its
child process; it never changes .env or calls a live SePay/bank API. Do not run parallel
database suites against this same fixture database, because snapshot checks are global.
The existing order regression suite depends on historical local IDs; the new suite
generates its own users/courses and restricts workers to its own exact provider IDs.

Prisma generation is not needed for unchanged STEP 04 schema, but an optional
`npx.cmd --no-install prisma generate` check currently fails with Windows EPERM when
replacing its native engine DLL. The existing generated 6.4.1 client passes all tests.
Close only a development process you own that is holding that DLL, if identified,
then retry generation. Do not terminate unrelated Node/IDE processes or change package
versions to force this check. The exact lock/permission cause remains unverified.

TC-17/18 verify Order completion and exactly one enrollment. TC-19–24 verify wrong
amount/code/account/direction/expiry outcomes. TC-14/30 inject a process-local database
outage; TC-46 fails after claim, verifies rollback/retry exhaustion and exercises admin
recovery. TC-28/29 simulate restart and stale claims. TC-52 checks stalled-persistence
503 before SePay's 30-second deadline; TC-53 verifies shutdown drains active work.
No real transfer or initialized Socket.IO server is needed for these tests.

## 4. Optional synthetic HTTP request

Use a local development/test server only. Prefer the automated suite because it also
cleans its fixtures. This manual example intentionally uses an unmatched synthetic
code/account, so it cannot authorize a real student's purchase. It creates an audit
record; retain it for inspection or remove only that exact fixture under owner review.
Read the existing dashboard key securely rather than putting it in shell history:

```powershell
$baseUrl = 'http://localhost:3001' # Replace with the actual running port.
$secureWebhookKey = Read-Host 'Current SePay webhook API Key' -AsSecureString
$webhookCredential = [System.Net.NetworkCredential]::new('', $secureWebhookKey).Password
$providerFixtureId = (Get-Random -Minimum 800000000000000 -Maximum 899999999999999).ToString()
$payload = @{
  id = $providerFixtureId
  gateway = 'LOCALTEST'
  transactionDate = '2026-11-16 12:00:00'
  accountNumber = 'SYNTHETICACCOUNT'
  code = 'DH00000000'
  content = 'Local fixture only'
  transferType = 'in'
  transferAmount = 199000
  accumulated = 199000
  referenceCode = 'MANUAL-LOCAL-FIXTURE'
} | ConvertTo-Json -Compress
try {
  Invoke-RestMethod -Method Post -Uri "$baseUrl/api/payments/sepay/webhook" `
    -ContentType 'application/json' -Headers @{ Authorization = "Apikey $webhookCredential" } -Body $payload
} finally {
  Remove-Variable webhookCredential, secureWebhookKey
}
```

Expected ingestion body: {"success":true}, status 200. This is not a successful
payment. With the real recipient configuration, this synthetic recipient is IGNORED;
unknown codes on the configured recipient are PENDING_MANUAL_REVIEW. Check the stored
outcome rather than assuming success from the HTTP response.

Incorrect-key test, using the same synthetic payload:

```powershell
Invoke-RestMethod -Method Post -Uri "$baseUrl/api/payments/sepay/webhook" `
  -ContentType 'application/json' -Headers @{ Authorization = 'Apikey deliberately-invalid-test-key' } -Body $payload
```

Expect 401, with no new trusted inbox row for that unauthorized request. Do not print
headers, trace the real credential or include the key in screenshots. For full valid
checkout/settlement simulation use the automated fixture suite, not real orders.

## 5. Inspect inbox, outcomes and access

In a trusted local TypeScript harness/server console, use the existing singleton and
repository helpers; always target the exact synthetic provider/order IDs:

```typescript
const inbox = await findWebhookEvent(BigInt(providerFixtureId))
const transaction = await findPaymentTransaction(BigInt(providerFixtureId))
const order = await prisma.order.findUnique({ where: { id: fixtureOrderId } })
const enrollment = await prisma.enrollment.findUnique({
  where: { userId_courseId: { userId: fixtureUserId, courseId: fixtureCourseId } }
})
```

Import findWebhookEvent/findPaymentTransaction from src/repositories/payment.repository
and prisma from src/config/prisma. Inspect status, attemptCount, processingStartedAt,
nextRetryAt, processedAt and sanitized lastError. Financial SUCCESS must accompany
COMPLETED/paidAt, active enrollment, one sold increment and one applicable coupon
consumption. PROCESSED inbox may instead contain a review/ignored financial outcome.
Never manually set transaction status to SUCCESS to simulate settlement.

## 6. Retry, restart and authorized terminal recovery

For deterministic failure/recovery, run TC-30 and TC-46. They inject controlled errors
without altering historical data or a live bank connection. A processing error rolls
back fulfillment, records FAILED and schedules exponential retry (first retry about
two seconds, capped at one hour). Startup recovers RECEIVED, due FAILED and claims
stale for at least two minutes, preserving monotonic attemptCount fencing.

At the configured attempt budget, FAILED.nextRetryAt=null is terminal. Stale exhausted
claims also become terminal FAILED. Repeated webhook delivery does not reset them.
Do not repeatedly toggle statuses, reset attemptCount or depend on provider redelivery.

An owner/admin must inspect the exact event, fix its cause and approve one targeted
recovery. Pause the worker for maintenance (SEPAY_WEBHOOK_WORKER_ENABLED=false on
restart), then invoke the internal authorized primitive from trusted server tooling:

```typescript
import { retryFailedSepayEventAsAdmin } from './src/services/paymentHttp.service'
await retryFailedSepayEventAsAdmin(reviewedAdminUserId, BigInt(reviewedProviderId))
```

The actor must be ACTIVE/ADMIN in PostgreSQL. This grants one additional attempt,
keeps attemptCount increasing and applies all existing settlement checks. There is
no public maintenance/reconciliation HTTP route. Verify the result/claim and re-enable
normal polling after maintenance. If the process stops before recovery runs, inspect
the row and repeat the reviewed procedure; no money or completed outcome is discarded.

## 7. Optional ngrok / SePay Test Mode later

This step does not start a tunnel or claim an external delivery test. If ngrok is
already installed, with the example session above:

```powershell
ngrok http 3001
```

Replace 3001 if the actual PORT differs. On the SePay dashboard select API Key, use
the current SEPAY_API_KEY as the inbound credential and configure the tunnel HTTPS
origin plus **/api/payments/sepay/webhook**. Example only, not an active URL:
https://example.ngrok-free.app/api/payments/sepay/webhook . Use Test Mode and synthetic
events first. No VPS, paid domain or real transfer is required for local verification.

## 8. Troubleshooting and cleanup

- 401: verify one Apikey header, correct scheme and the configured inbound key;
  Bearer is for checkout/status only. Never log the provided/expected key.
- 400: invalid JSON/required fields/unsafe numeric ID, invalid UUID, or checkout override.
- 413/415: body bound, JSON content type and uncompressed request are required.
- 503: check server key presence, account configuration, PostgreSQL availability and
  ingestion deadline; no success acknowledgment was issued for unconfirmed persistence.
- 500: generic unexpected error; inspect sanitized service diagnostics and database
  connectivity locally. Do not add credential/body logging.
- RECEIVED remains queued: check worker enabled/configuration and startup diagnostics.
- FAILED with nextRetryAt: wait for due retry or use fixture tests to diagnose safely.
- FAILED with null nextRetryAt: reviewed admin recovery is required.
- Review outcome: inspect stored notes, order total/expiry and coupon eligibility;
  never change the stored total after receiving money.

The automated suite stops its workers/server and cleans only generated IDs in finally,
then compares the original Orders/Coupons/Enrollments snapshot. Do not delete historical
records, reset/truncate tables or run broad prefix cleanup. STEP 03 baseline TypeScript
errors and standalone legacy Socket.IO warnings are documented in the test report.
