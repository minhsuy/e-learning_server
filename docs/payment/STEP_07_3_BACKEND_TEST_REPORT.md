# STEP 07.3 — Backend acceptance tests

Date: 2026-11-18 (Asia/Saigon). Final result: PASS for local functional/security scope.

## Commands and actual results

From D:\e-learning-project\e-learning_server:

```powershell
npx.cmd --no-install tsc --noEmit
npx.cmd --no-install tsc --noEmit -p scripts/tsconfig.step07_3.json
npx.cmd --no-install prisma validate
npx.cmd --no-install prisma migrate status
$env:STEP072_TEST_DATABASE = 'tmdemy_step072_test_3c3113fd0a24'
$env:PAYMENT_TEST_LOG_PREFIX = 'STEP_07_3'
$env:STEP073_ACCEPTANCE = 'true'
$env:STEP073_BROWSER_E2E = 'true'
npx.cmd --no-install tsx scripts/run_step07_2_isolated_regressions.ts
```

The runner executes existing scripts under a child-process DATABASE_URL targeting
the dedicated localhost DB, rather than running payment scripts on the development DB.

| Check | Observed result | Log under docs/payment/logs/ |
| --- | --- | --- |
| Source TypeScript | exit 0, 0 diagnostics (before: exit 2, 16) | STEP_07_3_typecheck_after.log |
| Diagnostic scripts + source TypeScript | exit 0, 0 diagnostics | STEP_07_3_diagnostic_typecheck.log |
| Prisma validate | exit 0 | STEP_07_3_prisma_validate.log |
| Prisma migrate status | exit 0, 17 applied, up to date | STEP_07_3_prisma_status.log |
| test_step03_sepay_payment_core.ts | 44 passed, 0 failed | STEP_07_3_test_step03_sepay_payment_core_isolated.log |
| test_step04_sepay_webhook.ts | 53 passed, 0 failed | STEP_07_3_test_step04_sepay_webhook_isolated.log |
| test_step05_payment_reliability.ts | 52 passed, 0 failed | STEP_07_3_test_step05_payment_reliability_isolated.log |
| test_order_eligibility.ts | 29 passed, 0 failed | STEP_07_3_test_order_eligibility_isolated.log |
| test_step07_2_payment_instructions.ts | 12 passed, 0 failed | STEP_07_3_test_step07_2_payment_instructions_isolated.log |
| New acceptance suite | 8 groups passed | STEP_07_3_test_step07_3_acceptance_isolated.log |
| Real browser/API/worker/DB scenario | PASS; synthetic local duplicate receipt | STEP_07_3_test_step07_3_browser_e2e_isolated.log |

Established total: **190 passed, zero failed**. The eight new groups and single full
browser scenario are reported separately to avoid inflating the existing case count.
Combined runner exit 0: STEP_07_3_isolated_runner_FINAL.log. Final order-history browser
extension is recorded separately in STEP_07_3_e2e_history_runner.log.

## New coverage and financial integrity

Actual HTTP covers exact CORS origin rules; all six payment routes' unauthenticated
no-store failures; invalid/expired JWT, inactive actor, owner/other owner/admin/forged
role, invalid/missing Order; read-only financial snapshot; category normalized deletion;
typed public/admin/teacher course/category/user updates; chapter CRUD and comment edit
ownership. Paid lesson list/detail/AI reads reject forged or unpaid access. Free-coupon
checkout grants real entitlement; COMPLETED remains entitled; canceled enrollment
redacts again. Demo lesson behavior stays available.

The original suites cover duplicate/concurrent delivery, provider identity, wrong amount,
account/direction/code, expiry/late payment, simultaneous coupon use, retry exhaustion,
worker stale-claim recovery, fresh-worker durable inbox recovery, database disconnect
rollback, serializable race safety and sanitized diagnostics. Provider API transport
pagination/retries use mocks, not an actual optional API v2 credential.

The new browser scenario uses real password login, frontend checkout/reuse, instructions,
F5, polling, two identical localhost synthetic receipts, real durable inbox and worker,
committed SUCCESS/COMPLETED/paidAt/ACTIVE, stopped polling, completed F5 and actual paid
TEXT lesson. One enrollment, one sold increment, one notification despite duplicate.
CDP redirects only API transport to an ephemeral local Express server; responses are
real. Socket traffic is blocked in isolated mode. This is not SePay-origin evidence.

## Isolation and data safety

Existing guarded runner verifies local/nonproduction DB and dedicated name, deploys
existing migrations only, and seeds safe fixture IDs. No drop/reset/TRUNCATE. Tests
delete only their synthetic IDs and compare original financial/business snapshots.
Both acceptance and E2E cleanup snapshots pass. The ordinary development worker uses
the development DATABASE_URL and cannot see fixture events. Existing development
provider history was retained; no record was edited to force success.

## Real development HTTP and retained provider evidence

verify_step07_3_checkout.ts: real login 200, fresh checkout 201, repeated checkout 200
same Order, instructions 200/no-store, other-student requests 403, no early enrollment.
Order 64670e90-3260-4b6f-b5bc-a64624eba70e was a fresh 100000 VND pending fixture at test
time. It is time-sensitive and must not be reused as a future valid demo Order.
verify_step07_3_browser.mjs: real configured recipient and VietQR loaded, five real
status polls, hard refresh restored original amount/code/recipient/QR/deadline without
additional checkout POST. Logs: STEP_07_3_real_checkout.log and STEP_07_3_real_browser.log.

audit_step07_3_evidence.ts performs sanitized read-only DB/ngrok inspection and a missing-key
public request (401/no-store/no inbox insertion). Initially six retained ledger records
and five public ingress deliveries correlated. Final refresh additionally found 51287
(399000 VND, SUCCESS/COMPLETED/ACTIVE), totaling seven ledger rows and six correlated
HTTP 200 public deliveries. See STEP_07_3_retained_evidence_FINAL.log.
No independent provider dashboard record or contemporaneous completed browser capture
was available. HTTP 200 and a ledger row alone do not prove provider origin. Provider
acceptance remains BLOCKED / NOT VERIFIED; no external simulation was initiated.

## Failed attempts retained

- acceptance_attempt1/2_FAILED: synthetic fixture username contained spaces and correctly
  failed existing validation. Corrected fixture to Updated_acceptance_student; validators unchanged.
- diagnostic_attempt1_FAILED: two new evidence-script inference errors; corrected Promise.all inference.
- browser_attempt1_FAILED: one generic runtime exception in initial fixture run. Not reproducible
  in two instrumented clean reruns; root cause unconfirmed, failed log retained.
- e2e_attempt1_FAILED: navigation canceled a CDP interception. Catch only the specific
  Invalid InterceptionId cancellation; other transport failures remain asserted.
- e2e_attempt2_FAILED: assertion expected individual lesson GET, while learning uses chapter
  list. Investigation confirmed the paid-content leak, fixed server authorization and
  authenticated frontend read, then asserted the actual returned lesson body.
- runner_attempt1_FAILED records the initial failed combined run. All final suites reran clean.

These failures are not presented as successful attempts. See final logs for current result.

Git diff --check: frontend clean; backend reports a pre-existing blank line at EOF in
prisma/schema.prisma. This unrelated dirty schema was preserved, not silently fixed.
This whitespace check is not reported as passing for the whole backend worktree.
