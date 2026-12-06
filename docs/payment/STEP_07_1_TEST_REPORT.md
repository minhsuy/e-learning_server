# STEP 07.1 — Actual integration test report

Date: 2026-11-17 (Asia/Saigon).

**Achieved: FRONTEND-BACKEND VERIFIED for pending checkout/reuse/QR/polling.**
**FULL END-TO-END VERIFIED: BLOCKED.** No owner-initiated SePay Test Mode delivery
or public HTTPS tunnel evidence was available. No real transfer was made.

## Actual commands and results

Backend cwd: `D:\e-learning-project\e-learning_server`. Installed tools only.

| Command | Actual result / category |
| --- | --- |
| `npx.cmd --no-install tsx scripts/test_step03_sepay_payment_core.ts` | 44 passed, 0 failed; exit 0; LOCAL UNIT VERIFIED (includes local DB/service integration) |
| `npx.cmd --no-install tsx scripts/test_step04_sepay_webhook.ts` | 53 passed, 0 failed; exit 0; LOCAL HTTP VERIFIED with synthetic payloads |
| `npx.cmd --no-install tsx scripts/test_step05_payment_reliability.ts` | 52 passed, 0 failed; exit 0; LOCAL HTTP VERIFIED with synthetic/provider-mock fixtures |
| `npx.cmd --no-install tsx scripts/test_order_eligibility.ts` | 29 passed, 0 failed; exit 0; LOCAL UNIT VERIFIED |
| `npx.cmd --no-install prisma validate` | PASS; exit 0 |
| `npx.cmd --no-install prisma migrate status` | PASS; exit 0; 17 migrations, up to date |
| `npx.cmd --no-install tsc --noEmit` | FAIL; exit 2; same 16 diagnostic lines as STEP_06_3 baseline |
| `npx.cmd --no-install tsc --noEmit -p scripts/tsconfig.step07_1.json` | FAIL; same baseline after diagnostic-script correction; see final log |
| `npx.cmd --no-install tsx scripts/verify_step07_1_environment.ts` | PASS; real DB/config and missing-key route; exit 0 |
| `npx.cmd --no-install tsx scripts/verify_step07_1_checkout.ts` | PASS; actual password login 200, initial checkout 201, reuse 200; exit 0 |
| Same checkout diagnostic, recheck | PASS; 200/200 same Order; cross-student status 403 and student diagnostics 403 |
| `node.exe scripts/verify_step07_1_browser.mjs` | PASS; actual installed Edge + running Next/Express; exit 0; FRONTEND-BACKEND VERIFIED (pending flow) |
| `npx.cmd --no-install tsx scripts/verify_step07_1_checkout.ts --inspect` | Read-only exact fixture settlement snapshot; exit 0 |

Backend regressions: **178 passed, 0 failed**. They ran sequentially with confirmed
normal backend runtime/worker stopped, following STEP 05 guide. Exact-ID fixture cleanup
and original snapshots passed; existing history was preserved. Backend was restored.
TypeScript remains failing; baseline equivalence does not turn a nonzero exit into PASS.

Frontend cwd: `D:\e-learning-project\e-learning`. Rerun after targeted navigation fix:

| Command | Actual result |
| --- | --- |
| `npm.cmd test` | 108 passed, 0 failed; exit 0; LOCAL UNIT VERIFIED; includes fixtures/mocked API |
| `npx.cmd --no-install tsc --noEmit` | PASS; exit 0 |
| `npm.cmd run lint` | PASS; exit 0; 0 errors, 46 existing warnings (not warning-free) |
| `npm.cmd run build` | PASS; exit 0 |

Logs are `logs/STEP_07_1_*.log`. Browser log records only API paths/statuses, no tokens,
Authorization headers, recipient account or QR URL. Frontend tests are not provider proof.

## Exact local test flow

| Item | Observed evidence |
| --- | --- |
| Buyer | Generated verified ACTIVE local fixture; password login HTTP 200; browser `/api/users/me` 200 |
| Course | `c1a32577-50f6-4568-bd21-e09c69521d01`; generated approved paid fixture |
| Order | `a1589b34-ffa5-4ff4-b019-aba8c5da280a` |
| paymentCode | `DH43976139` matches `^DH[0-9]{8}$`; original code preserved across reuse |
| Total | 100000 VND, calculated by backend and identical to persisted Order/QR |
| Method/status | SEPAY_BANK_TRANSFER / PENDING |
| Expiry | `2026-11-17T13:54:32.310Z` = 20:54:32.310 Asia/Saigon; exactly 30 minutes after creation |
| Recipient | QR path and decoded accountName exactly match configured base recipient; full details redacted |
| QR | Actual browser used exact backend URL and external image loaded successfully |
| Transfer content | Exactly DH43976139 |
| Duplicate checkout | 201 then 200; later Node/browser calls 200; one purchase Order |
| Before payment | No Enrollment; paidAt null; sold 0; no student completion notification |

The fixture Order/users/course are intentionally retained for owner provider testing.
Credentials stay in an OS-temp manifest and were not printed. No synthetic financial
event was sent to the restored normal backend. Expiry is time-sensitive: never simulate
this code after its deadline or replace it silently with an unrelated historical code.

## Connectivity and financial evidence matrix

| Criterion | Category and outcome |
| --- | --- |
| PostgreSQL/config/schema/migrations | LOCAL HTTP VERIFIED / local checks PASS |
| Correct Express route on 3002 | LOCAL HTTP VERIFIED: missing-key POST 401 with safe Unauthorized envelope |
| Missing-key inbox/ledger writes | LOCAL HTTP VERIFIED: both row counts unchanged |
| Worker discovery/restart/concurrency | LOCAL HTTP VERIFIED in isolated exact-ID suites; normal worker restored enabled |
| Public HTTPS path | BLOCKED: no active tunnel URL or ngrok inspection API |
| Dashboard Test Mode/base account/active webhook/incoming/JSON/API Key/retry/code/VA filters | BLOCKED: OWNER VERIFICATION REQUIRED |
| Actual provider timestamp/transaction ID/status/ACK | NOT TESTED: no actual SePay delivery evidence |
| Actual provider inbox durability/deduplication | NOT TESTED; synthetic local versions pass |
| Exact fixture PaymentTransaction | No matching row at inspection; successful provider settlement BLOCKED |
| Exact fixture inbox | No matching code/provider row at inspection |
| Exact fixture Order | PENDING, paidAt null, amount/code preserved |
| Exact fixture Enrollment | Zero; expected before payment |
| Exact fixture sold/notification | 0 / 0; no completion effects |
| PROVIDER TEST MODE VERIFIED | NOT ACHIEVED |
| FULL END-TO-END VERIFIED | BLOCKED |

One earlier completed SePay Order and one earlier inbox/ledger pair existed before
tests. STEP 05's local audit scanned one Order/transaction with zero findings and
externalStatus NOT_CONFIGURED. Those rows were preserved; without provider provenance
they are not evidence for this exact run or the earlier reported 249000 VND simulation.

## Actual browser observations

Authenticated course detail, course/enrollment/order APIs returned real responses.
The missing paymentMethod in the real order list reproduced the pending-link bug.
After the fix, real status lookup restored the exact payment link. Opening the existing
checkout entry point and clicking VietQR safely reused the intended Order with HTTP 200.
Backend QR/code/amount/countdown rendered. Five status responses for the exact Order
returned 200; pending/no-access state exposed no learning link. Hard refresh restored
status/summary and reproduced the documented absence of QR restoration. No unexpected
runtime exception occurred. An unrelated similar-course recommendation request returned
404; this did not block payment and was left outside payment scope.

The browser uses a real password-login response placed into the app's normal token
storage; it does not automate typing the login form. API fetches are not intercepted.
The first fresh checkout 201 was verified over real HTTP; browser verified reuse 200.
Provider completion, stopping polling after actual receipt, success UI, enrollment
refresh and actual purchased learning access remain BLOCKED, not inferred from mocks.

## Required negative/reliability coverage

| Scenario | Current evidence |
| --- | --- |
| Duplicate delivery/fulfillment | STEP 04 12–13/25, STEP 05 02; synthetic local HTTP/DB PASS |
| Wrong amount / underpayment / overpayment | STEP 04 19–20, STEP 05 04–08; PASS; no enrollment |
| Invalid/unknown payment code | STEP 04 21, STEP 05 04–08; PASS |
| Wrong recipient/outgoing direction | STEP 04 22–23, STEP 05 04–08; PASS |
| Expired Order | STEP 04 24, STEP 05 09/20; PASS including lock-wait expiry |
| Unauthorized/malformed delivery | STEP 04 01–12/16, STEP 05 18/46; PASS; no trusted insertion |
| Worker restart/recovery | STEP 05 12–15; PASS, real DB claim/recovery with synthetic events |
| Concurrent processing | STEP 05 10–11/15; PASS, no duplicate completion/enrollment |
| Repeated checkout | Core 08; real 201/200 and browser 200; PASS |
| No enrollment without success | Core/HTTP negative cases and exact real pending fixture; PASS |
| Polling network failure | Existing frontend fixture tests PASS; actual outage in live browser NOT TESTED |
| Admin-only authorization | STEP 05 40/41 PASS; real student diagnostics 403; forged admin-claim restriction tested in suite |
| Course sold/coupon/notification/chat once | Core/STEP 04/05 synthetic settlement PASS; exact provider event NOT TESTED |
| XP/streak/leaderboard duplicate mutation | No new payment gamification added; actual provider case NOT TESTED |

## Failures encountered and resolved/retained

- Sandbox process inspection was denied; reviewed elevated read identified exact
  project PIDs. Sandbox tsx hit `uv_os_get_passwd ENOMEM`; elevated same command passed.
- Initial frontend build hit generated-cache unlink EPERM; elevated build passed.
- Browser diagnostic initially selected OPTIONS 204 as checkout response; corrected
  diagnostic to exclude CDP Preflight events. No app routing/auth was changed for it.
- Real Course Detail pending-link failure: fixed by existing status API fallback.
- Diagnostic-inclusive tsc found one nullable JsonFilter input in the new inspector;
  explicit paymentCode assertion corrects it. Final baseline comparison is in logs.
- Backend's 16 existing TypeScript errors and hard-refresh QR contract gap remain.
