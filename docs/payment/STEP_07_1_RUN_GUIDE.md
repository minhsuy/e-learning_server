# STEP 07.1 — Windows integration run guide

Date: 2026-11-17. Use only the owner's configured **SePay Test Mode base account**.
No real bank transfer is authorized. No automatic provider simulation/resend is part
of these diagnostics. Preserve genuine provider events and existing financial history.

## 1. Check services and ports

```powershell
Set-Location D:\e-learning-project\e-learning_server
Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
  Where-Object { $_.LocalPort -in 3000,3002,4040 } |
  Select-Object LocalAddress,LocalPort,OwningProcess
```

Current task restored Backend on 3002 with payment worker and started the built
Frontend on 3000. Inspect listeners before starting duplicates. Process/PID values
change; identify exact runtime paths/ancestry before stopping a project process.
Never stop all Node processes. Prisma Studio may also be running and is unrelated.

If absent, use separate owner-controlled terminals:

```powershell
Set-Location D:\e-learning-project\e-learning_server
$env:PORT = '3002'
npm.cmd run dev
```

```powershell
Set-Location D:\e-learning-project\e-learning
npm.cmd run dev -- --port 3000
# Or, after a successful build: npm.cmd run start -- --port 3000
```

Frontend public API origin must be `http://localhost:3002` (existing default).
If changing NEXT_PUBLIC_API_URL, restart/rebuild as appropriate. Keep inbound webhook
credentials out of frontend environment. Checkout has no provider sandbox switch;
the recipient's Test Mode identity requires Dashboard verification.

## 2. Verify local route and configuration

```powershell
Set-Location D:\e-learning-project\e-learning_server
npx.cmd --no-install tsx scripts/verify_step07_1_environment.ts
curl.exe -sS -i -X POST 'http://127.0.0.1:3002/api/payments/sepay/webhook' `
  -H 'Content-Type: application/json' --data '{}'
```

Expected HTTP 401 with Unauthorized; no event/ledger insertion. The diagnostic also
checks local nonproduction DB, config schema and exact before/after row counts.
An absent header is rejected before loading the key: 401 alone does not prove a key
exists or equals the provider key. The diagnostic reports key presence, not its value.
Do not paste Authorization, bank recipient, .env, raw payloads or tokens into logs.

## 3. Owner starts tunnel and verifies public URL — MANUAL

No tunnel URL was available in this run. In a separate terminal, if ngrok is installed
and already configured by the owner:

```powershell
ngrok http 3002
```

Copy the **actual HTTPS forwarding origin** displayed by ngrok. Do not put localhost,
the Next.js port or a guessed ngrok example in SePay. In a PowerShell terminal:

```powershell
$paymentTunnelOrigin = (Read-Host 'Actual ngrok HTTPS forwarding origin').TrimEnd('/')
if (([Uri]$paymentTunnelOrigin).Scheme -ne 'https') { throw 'HTTPS origin required' }
$paymentWebhookUrl = "$paymentTunnelOrigin/api/payments/sepay/webhook"
Write-Output $paymentWebhookUrl
curl.exe -sS -i -X POST $paymentWebhookUrl -H 'Content-Type: application/json' --data '{}'
```

Expected same 401 envelope as local. This establishes route/auth rejection only,
not successful provider key authentication. Share the non-secret exact URL and HTTP
result for evidence. No automated authenticated public request is needed here.

## 4. Owner verifies Test Mode webhook configuration — MANUAL

1. At my.sepay.vn, turn on **Test mode** in the sidebar and confirm its orange state.
2. Open **Test mode → Tích hợp Webhook**; edit the intended webhook (or Thêm webhook).
3. Select delivery to your URL and paste `$paymentWebhookUrl` from step 3, ending
   exactly `/api/payments/sepay/webhook`. Confirm webhook is active.
4. Select incoming transfers, JSON/application-json and retry on server errors.
5. Select the intended MB Bank Test Mode **base account**, with main-account events
   enabled; do not enable a VA-only selection/filter for this first test.
6. Select **API Key**. Privately compare Dashboard's Test Mode key with backend
   `SEPAY_API_KEY`. Do not select HMAC unless a separately authorized implementation
   changes the route. Do not use the optional reconciliation API token as this key.
7. In Test Mode payment-code configuration, enable DH with **eight numeric suffix
   digits**. Ensure active filters accept the exact fixture code and incoming direction.

The current provider UI and API Key behavior were checked against official
[Test Mode webhook configuration](https://developer.sepay.vn/vi/tien-ich-khac/test-mode/tao-webhook).
These are instructions, not proof of the owner's saved configuration.

## 5. Prepare/reuse the exact pending local test Order

```powershell
Set-Location D:\e-learning-project\e-learning_server
npx.cmd --no-install tsx scripts/verify_step07_1_checkout.ts
npx.cmd --no-install tsx scripts/verify_step07_1_checkout.ts --inspect
```

The diagnostic rejects production/non-local targets, creates generated fixture identities
only on its first invocation, performs real password login, and calls actual checkout
with a course UUID. Subsequent invocations reuse its OS-temp manifest and same pending
Order. It prints non-secret code/amount/UUID/checkout URL, never JWT/password/account.
It verifies price/QR/expiry/one Order/no enrollment and real 403 authorization checks.
An expired or completed fixture causes the pending-checkout diagnostic to fail safely;
it does not silently generate another payable Order or alter financial statuses.

Retained fixture from this run:

| Field | Value |
| --- | --- |
| Order UUID | a1589b34-ffa5-4ff4-b019-aba8c5da280a |
| Course UUID | c1a32577-50f6-4568-bd21-e09c69521d01 |
| Payment content | **DH43976139** |
| Exact amount | **100000 VND** |
| Deadline | **2026-11-17 20:54:32.310 Asia/Saigon** |
| Checkout | http://localhost:3000/checkout?course=step07-1-c1a32577-50f6-4568-bd21-e09c69521d01 |

Reinspect immediately before owner approval. If deadline passed, stop and prepare a
separately reviewed fresh fixture through normal checkout; do not change this Order's
code/deadline/status or send a late receipt expecting success. Do not use the old
249000 VND simulation or an existing student's Order as a substitute.

The private fixture login is in `$env:TEMP\tmdemy-step07-1-local.json`. Keep it in
trusted local tooling; do not dump the manifest to a shared console or repository.
For an interactive owner browser, the owner may privately read its email/password
and sign in at `/login`, then open the exact checkout URL. That account belongs only
to this local fixture. A normal owner's different account does not own this Order.

## 6. Owner approves and initiates one simulation — MANUAL

Approval must identify the exact Order, amount, paymentCode and Test Mode base account.
The pending fixture does not authorize an agent to initiate or replay provider events.

1. In Test Mode sidebar open **Mô phỏng giao dịch** and open its transaction form.
2. Select the configured MB Bank base test account. Leave VA unselected.
3. Choose incoming/tiền vào; enter **100000** VND and content **DH43976139**, but only
   while the exact retained Order above is still pending and unexpired.
4. Confirm the recognized payment-code chip matches exactly. Do not generate another
   Order/paymentCode inside SePay.
5. After explicitly approving this exact test, the owner clicks **Gửi giao dịch thử**.
6. Observe whether the webhook is queued or skipped; inspect any filter reason.
7. Open the transaction detail/delivery log (or Giao dịch → Webhook badge), capture
   timestamp, numeric provider transaction ID, exact endpoint, HTTP response status
   and sanitized response. Expected ACK: HTTP 200, `{"success":true}`.

These steps follow the official
[simulation and delivery-log guide](https://developer.sepay.vn/vi/tien-ich-khac/test-mode/mo-phong-giao-dich).
Queue acceptance is not delivery; HTTP 200 is not financial settlement. Never click
**Phát lại**/resend without separate approval of that exact duplicate test. If a duplicate
is approved, compare the same provider ID, one inbox/ledger row and unchanged single
fulfillment; otherwise actual provider duplicate test remains NOT TESTED.

## 7. Inspect ingestion and settlement without writing statuses

```powershell
npx.cmd --no-install tsx scripts/verify_step07_1_checkout.ts --inspect
# Optional trusted local GUI, keep raw records private:
npx.cmd --no-install prisma studio
```

The inspector queries only the retained exact Order and related ledger/events/enrollment,
including inbox code matches before a ledger row exists. It prints sanitized financial
identity, statuses, attempts, timestamps, account/code/amount comparison booleans,
enrollment status, sold count and student-notification count. It performs no writes.

In Studio, filter **Order.id** by the exact UUID; verify code/amount unchanged,
COMPLETED and paidAt. Filter **PaymentTransaction.orderId** by that UUID and verify
the provider ID equals Dashboard's **numeric webhook ID**, SUCCESS, incoming, exact
amount/code/account. Do not cast a v2 UUID to BIGINT. Filter **PaymentWebhookEvent**
by that numeric providerTransactionId; expect exactly one durable row and PROCESSED.
Filter **Enrollment** by the fixture buyerId/courseId from the private manifest;
expect one ACTIVE row. Confirm sold increments once, one student completion notification,
one chat membership, and coupon usage only if a coupon was actually used (none here).

Inspect existing backend logs privately for matching ingress/processing time; current
task startup output is in OS-temp `tmdemy-step07-backend.*.log`. Do not publish these
raw logs or request headers. Log metric `accepted` alone lacks transaction correlation;
match Dashboard ID/times with durable records before claiming provider provenance.
Retain provider events/audit data; never run synthetic fixture cleanup on them.

## 8. Verify real browser completion — MANUAL after provider delivery

For the pending-only automated browser check, with both applications running:

```powershell
node.exe scripts/verify_step07_1_browser.mjs
```

This uses installed Edge and real HTTP; no fetch mocks. It is intended for an unexpired
PENDING fixture and deliberately fails if the expected pending state no longer holds.
It verifies pending-link recovery, reuse, actual QR image, amount/code/countdown,
correct-ID polling and hard-refresh contract gap. It clears tokens on success.

For settlement, keep an **interactive** owner browser signed in as the fixture student:
open its checkout link, continue to VietQR, confirm the exact code, and leave payment
page open **before** step 6. In Network tools filter `/api/payments/orders/`; do not
export headers/tokens. After owner simulation verify a real status response contains
`paymentState: completed`, `courseAccessGranted: true`, then automatic pending polling
stops, success UI appears, `/api/enrollments/my` refreshes and learning link opens
`/learn/step07-1-c1a32577-50f6-4568-bd21-e09c69521d01`. This fixture has no lessons;
verify ownership/access boundary and route, not nonexistent learning content.
Capture sanitized path/status/timing evidence. Confirm another fixture student gets
403 for this payment status (local HTTP check and suites already cover this).
Hard refresh currently restores status/summary without QR; full QR restoration is a
documented contract gap. Reopening eligible checkout before payment safely reuses
instructions, while completed purchases should navigate through ownership UI.

## 9. Regression execution and troubleshooting

Before fixture suites, run the environment guard above, stop only confirmed backend
runtime/watcher and verify port 3002 stays free. Follow `STEP_05_RUN_GUIDE.md` for
exact-ID worker isolation; never run with the normal worker consuming synthetic events.

```powershell
npx.cmd --no-install tsx scripts/test_step03_sepay_payment_core.ts
npx.cmd --no-install tsx scripts/test_step04_sepay_webhook.ts
npx.cmd --no-install tsx scripts/test_step05_payment_reliability.ts
npx.cmd --no-install tsx scripts/test_order_eligibility.ts
npx.cmd --no-install prisma validate
npx.cmd --no-install prisma migrate status
npx.cmd --no-install tsc --noEmit
npx.cmd --no-install tsc --noEmit -p scripts/tsconfig.step07_1.json
```

Restart backend/worker afterwards. Use no reset/TRUNCATE/broad cleanup. Production
targets are prohibited; the older Order suite itself is not a standalone production
safety gate, so retain the verified local environment and guide isolation requirements.

| Symptom | Check |
| --- | --- |
| Local/public 404 | Actual tunnel upstream port 3002, exact plural path and POST; don't route to Next.js |
| Missing-key 401 | Expected routing result; no inbox insert; does not confirm Dashboard key equality |
| Provider 401 | API Key mode, private Test Mode key equality, one Authorization header and correct scheme |
| 503 | Configured valid server key if header supplied; database availability/durable persistence; inspect sanitized logs |
| 200 but no access | Inspect inbox and ledger, worker due/stale/terminal state; ACK is not settlement |
| PENDING_MANUAL_REVIEW | Read notes: UNDERPAYMENT/OVERPAYMENT/UNKNOWN_PAYMENT_CODE/ORDER_EXPIRED/COURSE_UNAVAILABLE/COUPON_UNAVAILABLE etc. |
| IGNORED | Check outgoing direction, accountNumber and nonempty differing subAccount/VA |
| No delivery log | Active webhook, incoming filter, code recognition, selected base account and no blocking VA filter |
| Event FAILED | Inspect attempts/nextRetryAt and worker recovery; terminal retry requires reviewed admin action in STEP 05 guide |
| Browser network error | Correct public API origin, running ports, local CORS; fixture test is desktop localhost only |
| QR missing after refresh | Existing contract gap; status can recover without full instructions; don't create duplicate Orders blindly |

All unresolved provider settings stay OWNER VERIFICATION REQUIRED. Do not force
SUCCESS, COMPLETED or ACTIVE, weaken keys, overwrite identities or send real funds.
STEP 07.2/07.3 and deployment require separate authorization.
