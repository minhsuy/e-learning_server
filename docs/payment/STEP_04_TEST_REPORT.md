# STEP 04 — Actual HTTP/worker and regression test report

Date: 2026-11-16. Local HTTP/payment/worker verification: PASSED.
Owner acceptance pending. External SePay delivery and production reliability: NOT VERIFIED.
Auxiliary Prisma regeneration: BLOCKED / INCOMPLETE (Windows engine DLL EPERM).

## Commands and actual results

| Command | Result |
| --- | --- |
| node node_modules/tsx/dist/cli.mjs scripts/test_step04_sepay_webhook.ts | 53 passed, 0 failed; exit 0 |
| node node_modules/tsx/dist/cli.mjs scripts/test_step03_sepay_payment_core.ts | 44 passed, 0 failed; exit 0 |
| node node_modules/tsx/dist/cli.mjs scripts/test_order_eligibility.ts | 29 passed, 0 failed; exit 0 |
| npx.cmd --no-install tsc --noEmit | Same 16 baseline diagnostics before/after implementation; nonzero exit |
| npx.cmd --no-install tsc --noEmit -p scripts/tsconfig.step04.json | Same 16 baseline diagnostics including dedicated test source; nonzero exit |
| npx.cmd --no-install prisma validate | PASS; exit 0 |
| npx.cmd --no-install prisma migrate status | PASS; 17 migrations, database up to date; exit 0 |
| npx.cmd --no-install prisma generate | BLOCKED; EPERM replacing query_engine-windows.dll.node; exit 1, also failed outside sandbox |

Total successful executed cases across the three final suites: **126 passed, 0 failed**.
No PASS count is hardcoded in the runners. Final STEP 04 suite logs 01–50, then 52/53,
then cleanup case 51; its reported total is 53. Actual logs:

- [HTTP/worker](logs/STEP_04_http_worker.log)
- [STEP 03 core](logs/STEP_04_step03_regression.log)
- [Order regression](logs/STEP_04_order_regression.log)
- [TypeScript](logs/STEP_04_typecheck.log)
- [Prisma](logs/STEP_04_prisma_checks.log)

## STEP 04 case inventory — all 53 passed

| IDs | Executed scenarios |
| --- | --- |
| 01–07 | Correct/missing/wrong/empty API Key, wrong scheme, missing server key, unauthenticated capability/payload rejection and retained HMAC authentication |
| 08–09 | Inbox commit confirmed before response; no synchronous fulfillment; exact HTTP 200 {"success":true} JSON/content type |
| 10–12 | Invalid JSON, malformed/unsafe IDs and simultaneous duplicate delivery |
| 13–16 | One financial transaction after duplicate delivery; injected persistence outage returns 503; actual SQL lock blocks fulfillment while ACK succeeds; malformed/oversized body rejected |
| 17–18 | Exact payment completes order and activates enrollment/sold once |
| 19–24 | Underpayment, overpayment, unknown code, wrong recipient, outgoing transfer and expired order never activate enrollment |
| 25–26 | Repeated provider ID and a different transfer on an already completed order cannot double-fulfill |
| 27–29 | Automatic RECEIVED processing, new runner startup recovery and reclaim of stale PROCESSING with incremented attempt fencing |
| 30–34 | Transient database failure recovery without redelivery; business mismatch finishes once; two runner instances; clean polling stop; terminal PROCESSED retained |
| 35–40 | JWT checkout, anonymous rejection, client amount/recipient/identity override rejection, public owner status, IDOR rejection and committed enrollment/access with read-only GET |
| 41–45 | Duplicate raw headers/comma-joined headers, HTTP method/media type limits, exact quoted BIGINT maximum vs unsafe number, free checkout without bank config and existing manual Order HTTP compatibility |
| 46–50 | Finite retries + authorized admin maintenance, stale exhausted claims terminalized, JWT/UUID status validation, persisted admin role vs forged JWT role claim, safe checkout reuse |
| 51 | Finally cleanup restores baseline snapshot and removes all generated financial/inbox/user fixtures |
| 52–53 | Stalled persistence returns sanitized 503 after ten-second watchdog; shutdown waits for an active financial SQL transaction |

## Authentication and response evidence

Tests send real HTTP requests to createApp on an ephemeral loopback port. The same
factory is used by src/index.ts, so routing/parser ordering is exercised rather than
calling controllers directly. Only process-local synthetic credentials are used;
.env/real SEPAY_API_KEY is not changed or printed. Duplicate raw Authorization headers
are sent through Node's HTTP client with a valid Host header, not just mocked Request
objects. Invalid JSON without credentials returns 401 before parsing. Missing server
configuration returns sanitized 503; wrong key/scheme returns 401. Invalid JSON/IDs
and oversized/non-JSON bodies return the documented 400/413/415. GET webhook is 405.
Unauthenticated data cannot enter the trusted inbox or create enrollment.

TC-14 injects a process-local Prisma transaction failure and verifies no inbox row and
no success acknowledgment. TC-15 holds a real transaction advisory lock while the
worker is processing and verifies ingestion returns 200 independently of settlement.
TC-52 stalls the persistence promise and verifies 503 before the client's 15-second
timeout, with no false success. These are local guarantees, not production latency SLA.

## Durable worker, concurrency and recovery evidence

The financial/inbox store is actual local PostgreSQL tmdemy, not an in-memory queue.
Each test runner is restricted to the exact synthetic provider IDs registered by
that test; historical inbox events cannot be swept by the test workers.

TC-27 demonstrates automatic processing without another inbound request. TC-28 stops
a runner, persists an event and starts a fresh runner; its startup sweep processes it.
TC-29 seeds a stale PROCESSING fixture and verifies a new claim/attempt. These simulate
restart/crash state in PostgreSQL; the suite does not kill the full OS/Telegram server.
TC-30 injects a temporary claim-time database failure; after restoration the same
persisted event completes via scheduled discovery, without redelivery.

TC-32 starts two independent runner instances against one event and verifies one
SUCCESS financial record and one enrollment. Actual serialization conflicts are
observed and handled by existing bounded STEP 03 retries. TC-46 creates a deliberately
conflicting RECEIVED financial fixture: processing fails after claim, rolls back
enrollment, persists FAILED/backoff, then exhausts two configured attempts. It verifies
nextRetryAt=null and stable attemptCount across further polls. A non-admin cannot
recover it; an active persisted ADMIN gets one further attempt after the fixture is
repaired, with attemptCount increasing to three. TC-47 terminalizes exhausted stale
claims without fulfillment. Business mismatches remain PROCESSED with one attempt.
TC-53 blocks an actual in-flight financial transaction and verifies stop() remains
pending until it is released/committed, then polling is stopped.

## Regression and database compatibility

STEP 03: 44/44 PASS, including HMAC, opaque capability rejection, shared coupon capacity,
simultaneous payments, unique enrollment, rollback, durable retry/fencing, free and
manual compatibility. Existing Order regression: 29/29 PASS, including eligibility,
100% coupon, manual/free flows, orphan authorization and cleanup counts.

Existing database counts before/after regression: 32 orders, 3 coupons, 3 coupon-course
links and 595 enrollments. STEP 04 also hashes whole sorted Orders/Coupons/Enrollments
snapshots before fixtures and after finally cleanup. Hashes match. Generated payment
events/transactions/users are absent afterward. No historical record was deleted or
modified. No reset, truncate, new migration or live provider request was executed.
Prisma schema validates and 17 migrations remain up to date.

## TypeScript baseline

Before implementation and after final implementation: 16 diagnostics, with no new
diagnostic in payment HTTP/services/worker or test source:

- admin.controller.ts: five TS2322 errors (29, 45, 76, 84, 98).
- category.controller.ts: TS2322 (29).
- chapter.controller.ts: four TS2322 errors (16, 29, 39, 49).
- course.controller.ts: TS2322 (9).
- teacher.controller.ts: two TS2322 errors (22, 39).
- comment.controller.ts: TS2459 (11), updateCommentContent not exported.
- category.service.ts: two TS2339 errors (219, 220), _destroy mismatch.

The overall TypeScript check remains FAIL on this existing baseline; it is not
reported as passing. Dedicated test configuration includes test code excluded by the
normal src-only tsconfig.

## Initial test/environment failures and remaining issues

The first managed-sandbox tsx attempt failed in uv_os_get_passwd before tests ran;
running the authorized local suite outside that sandbox resolved this environment
issue. The first HTTP suite then had 48 PASS / 3 FAIL caused by harness assumptions:
node:test mock.method could not inspect Prisma's Proxy method descriptor and a raw
duplicate-header request omitted Host. The harness now uses a typed process-local
transaction override restored in finally, and sends a valid raw HTTP Host. Subsequent
51-case and final 53-case runs passed; no assertion was weakened to hide failures.

Prisma generation failed with Windows EPERM renaming the native query-engine DLL,
including a retry outside sandbox. Its exact lock/permission cause is NOT VERIFIED.
No unrelated process was terminated or dependency changed. Regeneration is BLOCKED /
INCOMPLETE; the existing generated Client 6.4.1 successfully ran all tests, and no
schema change needs new client types. Resolve the local DLL replacement error and
rerun generate independently when possible. Validation/migration status passed.

Expected logs include deliberate Prisma unique/serialization/FK failures, sanitized
worker failure messages, standalone legacy Socket.IO-not-initialized warnings and a
dependency punycode deprecation warning. None is hidden or classified as a new payment
failure. Live SePay dashboard delivery, tunnel/HTTPS timing, production throughput,
full-server OS crash behavior, realtime socket delivery and Next.js remain NOT VERIFIED.
