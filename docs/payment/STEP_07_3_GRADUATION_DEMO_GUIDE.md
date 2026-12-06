# STEP 07.3 — Graduation demo guide (Windows)

Date: 2026-11-18. Local demo accepted; independent live provider E2E remains NOT VERIFIED.
This guide describes an owner-operated Test Mode demonstration. The acceptance run did
not send an authenticated external provider simulation or transfer real funds.

## Preparation and startup

Use PostgreSQL, Node/npm, Edge/Chrome and ngrok. Use existing installed dependencies.
Keep credentials in ignored local environment files/private password storage only.
Confirm the normal development DB before startup; never point demo at production.
Do not carry STEP072_TEST_DATABASE/DATABASE_URL overrides from a test shell to the app.
The regression runner sets child-only overrides; a new ordinary terminal is easiest.

Check existing services before starting duplicates:

```powershell
Get-NetTCPConnection -LocalPort 3000,3002,4040 -State Listen -ErrorAction SilentlyContinue |
  Select-Object LocalPort,OwningProcess
```

Backend terminal:

```powershell
Set-Location D:\e-learning-project\e-learning_server
npx.cmd --no-install prisma validate
npx.cmd --no-install prisma migrate status
$env:PORT = '3002'
npm.cmd run dev
```

Expect existing 17 migrations applied, backend listening 3002 and durable payment
worker enabled by existing local configuration. Do not run reset/push or alter records.
If Prisma generate reports a locked DLL, identify the exact project process holding
the engine before stopping it; do not kill all Node processes or delete history.

Frontend terminal (fresh build when source changed):

```powershell
Set-Location D:\e-learning-project\e-learning
npm.cmd run build
npm.cmd run start -- -p 3000
```

Existing frontend API base must resolve to http://localhost:3002 using the project's
current configuration. Open http://localhost:3000. Port 3100 is temporary acceptance
QA, not required for the evaluator. Port 3001 may be an existing development preview.
When rebuilding, stop/restart only the identified frontend instance; do not start a
second listener on the same port. Preserve unrelated running applications.

ngrok terminal, only if a suitable tunnel is not already running:

```powershell
ngrok http 3002
```

Use the current HTTPS origin shown by ngrok (it may change). Inspect locally at
http://127.0.0.1:4040. Dashboard webhook destination is that HTTPS origin plus
`/api/payments/sepay/webhook`, POST JSON, existing API Key authentication mode. Copy
the exact header scheme from api/payment/SEPAY_PAYMENT_API.md and configure it privately;
never put the key in a URL, frontend variable, slide, screenshot or report.
Do not replay/resend a stored request automatically.

## Private dashboard/config checklist

Before an owner initiates a simulation, explicitly verify the SePay dashboard is in
Test Mode, not a real-bank transfer screen. Current code has no independent runtime
mode signal proving that setting. Confirm bank BIN, receiving base account and account
name match existing backend configuration and the pending instructions. Do not replace
the confirmed base account with a virtual account. Exact receiving account matching is
intentional. Inbound webhook key and optional API v2 reconciliation token are different
credentials; absence of API v2 does not justify using the webhook key as a provider token.

Rotate any still-active credentials previously exposed in chat, including optional
API v2 tokens, through the owner-controlled provider/config workflow before public use.
Do not reveal values on the projector. Retest privately after a rotation. This task did
not rotate, revoke or modify .env. Production setup needs its own acceptance.

## Evaluator walkthrough

1. Use a verified ACTIVE student and an APPROVED non-destroyed paid course not already
   owned by that student. Have a real published lesson for the access demonstration.
   Use your private test login; do not publish the temporary automation fixture password.
2. Introduce the course/title/price. Open course details, click Buy and submit once.
   Inspect real checkout HTTP 201 (fresh) or 200 (eligible pending reuse).
3. Show order summary, backend amount, correct recipient, unique DH + eight-digit
   transfer code, VietQR and countdown. Never substitute code/amount in the browser.
4. Press F5. Show the same Order ID, code, amount, recipient and QR. The deadline is
   unchanged and remaining time decreases; network shows GET instructions/status,
   no new checkout POST. Explain that payment authority stays on the server.
5. Check the Order is still PENDING with enough time remaining. If expired, use the
   normal checkout flow for a fresh Order; old code remains auditable and cannot be
   recycled. Previously recorded acceptance Order 64670e90-3260-4b6f-b5bc-a64624eba70e
   is historical test evidence, not a reusable future pending demo.
6. Only if the owner chooses/authorizes a provider demonstration, use the dashboard's
   actual Test Mode simulation control for the fresh code, exact integer VND amount,
   incoming direction and matching receiving account. Do not execute a bank transfer.
   If the dashboard does not clearly offer Test Mode, stop this provider portion.
7. Save a sanitized provider-owned delivery reference/time/status and provider transaction
   ID. Correlate ngrok ingress and PaymentWebhookEvent. Explain ACK 200 means durable
   ingestion; inspect PROCESSED plus financial state before declaring success.
8. In read-only Prisma Studio/database inspection, filter that provider transaction ID:
   PaymentWebhookEvent PROCESSED; PaymentTransaction SUCCESS linked to intended Order;
   Order COMPLETED with paidAt; one ACTIVE Enrollment for intended student/course.
   Hide payload/credentials/accounts. Use an existing Studio instance if present;
   otherwise `npx.cmd --no-install prisma studio --port 6268` in a private terminal.
9. Observe real status polling update the payment UI automatically. Success requires
   backend state plus entitlement, not just dashboard HTTP 200. QR disappears and
   terminal polling stops. Refresh success; no stale QR/new checkout.
10. Click Bắt đầu học, show actual `/learn/:slug` and paid lesson. Open `/orders` and
    show the course with ĐÃ HOÀN THÀNH. Contrast with a different unpaid student who
    cannot fetch the paid content; public syllabus metadata/demo remain intentional.
11. Explain unique provider IDs, locked/serializable settlement and idempotent side
    effects. Show the passing isolated duplicate/concurrency tests, rather than
    resending a real provider event during the talk without explicit authorization.

Capture provider record, inbox/ledger/Order/enrollment and browser result for the same
fresh transaction to close the current independent-provider evidence gap. Do not call
local synthetic results live SePay/bank acceptance.

## Troubleshooting and safe fallback

| Symptom | Action |
| --- | --- |
| Checkout sanitized 503 | Privately check required SePay bank config/key, backend port and local startup. Do not expose environment values or guess recipient. |
| Webhook 401 | Verify current endpoint and documented API Key scheme privately. A missing-key 401 is expected; do not disable auth. |
| 200 ACK but pending UI | Inspect durable inbox/worker retries, exact code/account/amount/direction/expiry. Do not directly mark Order paid. |
| Manual review | Show honest manual-review UI. Wrong/late/duplicate payment must not be converted to success for the demo. |
| QR fails | Check internet/VietQR. Accurate recipient/transfer text remains; do not display a fake QR. |
| F5 redirects/login expired | Sign in again as the owner; never use another student's Order or bypass JWT. |
| Tunnel URL changed | Owner updates dashboard destination privately; verify 3002 upstream. |
| Provider unavailable | Present retained correlated records as historical evidence; provider attribution remains unverified unless provider-owned proof exists. |

For a deterministic local fallback, run existing guarded regressions plus the real
isolated browser scenario. Start a built frontend on 3100 first:

```powershell
# Frontend terminal
Set-Location D:\e-learning-project\e-learning
npm.cmd run start -- -p 3100
# Separate backend test terminal
Set-Location D:\e-learning-project\e-learning_server
$env:STEP072_TEST_DATABASE = 'tmdemy_step072_test_3c3113fd0a24'
$env:PAYMENT_TEST_LOG_PREFIX = 'STEP_07_3'
$env:STEP073_ACCEPTANCE = 'true'
$env:STEP073_BROWSER_E2E = 'true'
npx.cmd --no-install tsx scripts/run_step07_2_isolated_regressions.ts
```

State clearly: **synthetic localhost webhook, real local frontend/backend/worker/DB,
separate test database; no provider transaction**. The script authenticates privately,
uses temporary local secrets, asserts one fulfillment and cleans only its own IDs.
Do not run the isolated test script directly against the main development DB. Do not
rename screenshots or QR TEST ONLY fixtures as real bank proof. Preserve financial
history, stop temporary QA processes when finished, and stop after STEP 07.3.
