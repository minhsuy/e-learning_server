# STEP 05 — Windows operational and test guide

Use local development data and synthetic transactions. Automated tests must never
send real transfers or modify production databases. No SePay production/sandbox API
request is required for the test suites; provider behavior is faked explicitly.

## Start/backend status

The maintenance run restored this project's npm dev watcher/backend hidden on the
configured PORT **3002**. The anonymous admin diagnostic route returns expected 401.
Avoid starting a second instance. For a normal owner-controlled development terminal:

```powershell
Get-NetTCPConnection -LocalPort 3002 -State Listen -ErrorAction SilentlyContinue
npm.cmd run dev
```

Use your current .env PORT/startup console if changed. Existing inbound SEPAY_API_KEY,
bank account/BIN/name, JWT and DATABASE_URL were not replaced. No frontend/deployment
was added. Original checkout/webhook/status URLs remain in SEPAY_PAYMENT_API.md.

## Run local tests and checks

Stop only your confirmed project backend/watcher before fixture suites so its global
payment runner cannot consume synthetic audit anomalies. Do not stop unrelated Node
apps. Tests reject NODE_ENV=production and non-local database hosts. Run sequentially:

```powershell
npx.cmd --no-install tsx scripts/test_step05_payment_reliability.ts
npx.cmd --no-install tsx scripts/test_step03_sepay_payment_core.ts
npx.cmd --no-install tsx scripts/test_step04_sepay_webhook.ts
npx.cmd --no-install tsx scripts/test_order_eligibility.ts
npx.cmd --no-install prisma validate
npx.cmd --no-install prisma generate
npx.cmd --no-install prisma migrate status
npx.cmd --no-install tsc --noEmit
npx.cmd --no-install tsc --noEmit -p scripts/tsconfig.step05.json
```

npx.cmd avoids PowerShell's npx.ps1 execution-policy issue; no install is needed.
STEP 05 computes 52 cases, followed by 44/53/29 regression cases. Existing Order tests
depend on historical local fixture IDs. The known 16 project TypeScript errors remain
documented; new payment/test diagnostics must not be classified as baseline.

Tests use their own Express loopback port, generated users/courses/coupons/orders and
exact-ID scoped workers. Credentials are synthetic in the child process only. TC-13
disconnects only its own SQL transaction session to verify rollback, not the server or
another PID. Do not adapt that experiment to production. After checking, restart the
normal project backend so accepted real development events can resume processing.

## Read-only reconciliation and diagnostics

Require an existing JWT for an ACTIVE database ADMIN. These routes do not accept a
webhook API Key, and an ADMIN JWT role claim alone grants no access. Obtain a token
through the application's existing authenticated flow; never paste it into docs/logs.
An optional secure PowerShell prompt avoids putting it in command history:

```powershell
$baseUrl = 'http://localhost:3002'
$paymentSecureToken = Read-Host 'Existing admin access JWT' -AsSecureString
$paymentAccessToken = [System.Net.NetworkCredential]::new('', $paymentSecureToken).Password
try {
  $paymentHeaders = @{ Authorization = "Bearer $paymentAccessToken" }
  Invoke-RestMethod -Headers $paymentHeaders -Uri "$baseUrl/api/payments/admin/reconciliation?limit=100"
  Invoke-RestMethod -Headers $paymentHeaders -Uri "$baseUrl/api/payments/admin/diagnostics"
} finally {
  Remove-Variable paymentAccessToken, paymentSecureToken, paymentHeaders -ErrorAction SilentlyContinue
}
```

Set from/to ISO query values for a bounded inclusive window up to 31 days (whole-second
precision). limit is 1–200 per cohort, default 100. If internal.complete=false, narrow
the window or increase the bounded limit; do not interpret a partial scan as proof
of absence. Free/manual cohorts are excluded from missing-SePay-evidence findings.
Current baseline has no SePay financial history; deliberate fixture anomalies are
covered by the suite, not presented as real customer discrepancies.

## Inspect transactions and inbox safely

Use exact fixture/order/provider IDs in trusted server tooling or local Prisma Studio:

```powershell
npx.cmd --no-install prisma studio
```

Inspect PaymentTransaction status/orderId/referenceCode/amount/processedAt and
PaymentWebhookEvent status/attemptCount/processingStartedAt/nextRetryAt/processedAt.
Keep raw payloads/account details inside authorized local tooling, not browser logs
or screenshots. The public admin summaries intentionally omit them. PROCESSED inbox
means a recorded business outcome, including manual review; it does not imply SUCCESS.

Trusted server-side read example using existing imports:

```typescript
import { findWebhookEvent, findPaymentTransaction, findOrderPaymentTransactions } from './src/repositories/payment.repository'
await findWebhookEvent(BigInt(reviewedNumericWebhookId))
await findPaymentTransaction(BigInt(reviewedNumericWebhookId))
await findOrderPaymentTransactions(reviewedOrderUuid)
```

v2 provider UUIDs must NOT be passed to BigInt. Their read-only candidate report is
separate and cannot automatically settle a missed payment with the current identity
schema. No arbitrary numeric ID may be invented as a workaround.

## Simulate missed events, failures and recovery

Use STEP 05 TC-12/15 to persist an acknowledged event while the worker is stopped,
then start a fresh runner or seed a stale claim. Recovery needs no provider redelivery.
TC-13 verifies real session loss/rollback. TC-14 verifies partial-effect rollback,
finite budget and authorized recovery. TC-25/27 simulate no credentials/missing
external evidence without live APIs or unsafe inbox backfill.

Ordinary due FAILED events are picked up by the existing runner; PROCESSING claims
stale for two minutes are reclaimed with a higher attemptCount. If the database is
unavailable when failure metadata is saved, the durable claim remains recoverable by
staleness. Terminal FAILED.nextRetryAt=null requires explicit owner/admin review, not
repeated webhook delivery or a GET request.

For reviewed terminal recovery, pause the worker during maintenance, inspect/fix the
exact event and call the existing internal helper from trusted server tooling:

```typescript
import { retryFailedSepayEventAsAdmin } from './src/services/paymentHttp.service'
await retryFailedSepayEventAsAdmin(reviewedActiveAdminId, BigInt(reviewedNumericWebhookId))
```

It verifies persisted role and grants one additional attempt without resetting the
monotonic fence. Verify the outcome and re-enable normal polling. Never directly set
SUCCESS/COMPLETED, alter the amount, reset attemptCount or expose a public repair API.

## Expired orders and manual review

Student status returns paymentState=expired only for an expired PENDING SePay attempt;
a recorded review outcome takes precedence. There is no EXPIRED database enum or
expiration rejection/deletion job. New eligible checkout attempts preserve the old
code/history. Late processing/receipts remain recorded for human review and never
change the original price or imply that no transfer happened. EXPIRED_UNPAID audit
kind means no successful settlement, not absence of received funds.

Use audit kinds MANUAL_REVIEW, UNMATCHED_INCOMING, LATE_TRANSFER, EXPIRED_UNPAID,
DUPLICATE_INCOMING and RETRY_EXHAUSTED to locate exact records. A second receipt may
require investigation/refund later; it is not another enrollment. Partial receipts
are not automatically aggregated and overpayments are not automatically refunded.

## Optional external SePay v2 configuration

Internal reconciliation, checkout/webhook and the worker require no v2 token. Current
adapter is NOT_CONFIGURED. If the owner authorizes a separate API v2 token, set:

```dotenv
SEPAY_RECONCILIATION_ENABLED=true
SEPAY_RECONCILIATION_ENVIRONMENT=sandbox
SEPAY_RECONCILIATION_API_TOKEN=
SEPAY_RECONCILIATION_TIMEOUT_MS=5000
SEPAY_RECONCILIATION_MAX_PAGES=10
```

Put the authorized token privately in .env; the blank above is intentional. Never copy
SEPAY_API_KEY automatically or send either credential to Next.js. Select production
only after separate authorization/verification. Add external=true to the admin audit
query to request an explicit scan. No scheduled provider polling runs on startup.
AVAILABLE means only a completed read scan; UNAVAILABLE returns a sanitized reason
and no cursor advance. RATE_LIMITED may require waiting before another reviewed run.

The internal client supports a distinct UUID sinceId, full ascending pagination and
complete-only next cursor, but no persistent incremental cursor exists. UUID mapping
and automatic backfill require separately approved schema/settlement design. Candidate
MATCHED is not exact identity or payment success; ambiguous/missing/mismatched evidence
must remain read-only findings. True external integration has not been verified here.

## Prisma EPERM and safe cleanup

The error was resolved by identifying the exact project DLL holder, verifying its
watcher/launcher ancestry, stopping only that project chain and generating Client
6.4.1 successfully before restart. Runtime processes can legitimately hold the DLL.
For later generation, identify/stop your own confirmed project watcher/backend safely,
run validate/generate/status, then restart it. Do not kill all Node processes, reinstall
dependencies, delete database files or reset migrations to work around a file lock.

Each suite cleans only its generated UUID/provider identities in finally and verifies
original business/financial/inbox snapshots. If externally interrupted, inspect its
exact recorded fixture IDs before a reviewed cleanup; never use broad prefix cleanup,
TRUNCATE, migration reset or historical IDs. Generation and typecheck logs are in
docs/payment/logs; the existing 17 migrations and historical exceptions remain intact.

No real transfer, external delivery claim, production modification or STEP 06 frontend
work is part of this guide.
