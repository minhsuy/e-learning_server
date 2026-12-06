# STEP 05 — Reliability test report

Date: 2026-11-16. Local acceptance: PASSED; owner review pending.
External SePay: NOT_CONFIGURED / NOT LIVE-VERIFIED. No real transfer or deployment.

## Commands and actual results

| Command | Actual result |
| --- | --- |
| node node_modules/tsx/dist/cli.mjs scripts/test_step05_payment_reliability.ts | 52 PASS, 0 FAIL, exit 0 |
| node node_modules/tsx/dist/cli.mjs scripts/test_step03_sepay_payment_core.ts | 44 PASS, 0 FAIL, exit 0 |
| node node_modules/tsx/dist/cli.mjs scripts/test_step04_sepay_webhook.ts | 53 PASS, 0 FAIL, exit 0 |
| node node_modules/tsx/dist/cli.mjs scripts/test_order_eligibility.ts | 29 PASS, 0 FAIL, exit 0 |
| npx.cmd --no-install tsc --noEmit -p scripts/tsconfig.step05.json | 16 known baseline diagnostics, no new errors; nonzero exit |
| npx.cmd --no-install tsc --noEmit | Same 16 baseline diagnostics before/after source changes; nonzero exit |
| npx.cmd --no-install prisma validate | PASS, exit 0 |
| npx.cmd --no-install prisma generate | PASS after confirmed project DLL holder stopped; Client 6.4.1, exit 0 |
| npx.cmd --no-install prisma migrate status | PASS, 17 migrations, database up to date, exit 0 |

Final suite total: **178 passed, 0 failed**. Counts are computed by actual runners,
not preset PASS output. STEP 05 first ran 48/48, then added four specific pagination/
body-limit/capacity/transport tests and final run passed 52/52. Cleanup case 48 runs
after cases 49–52. Database suites ran sequentially, not against overlapping fixtures.

Logs: [STEP 05](logs/STEP_05_reliability.log), [core](logs/STEP_05_step03_regression.log),
[HTTP/worker](logs/STEP_05_step04_regression.log), [Order](logs/STEP_05_order_regression.log),
[types](logs/STEP_05_typecheck.log), [Prisma](logs/STEP_05_prisma_checks.log),
[baseline counts](logs/STEP_05_baseline_counts.log).

## STEP 05 executed cases — all passed

| Cases | Coverage |
| --- | --- |
| 01 | Actual JWT checkout → authenticated webhook → durable inbox → worker → order/enrollment → persisted status |
| 02–03 | Repeated delivery creates one enrollment/sold/student notification; distinct receipts are audited as duplicate payments |
| 04–08 | Underpayment, overpayment, unknown code, wrong recipient and outgoing transfer never activate enrollment |
| 09 | Derived expiry preserves codes/PENDING history, permits a new attempt and retains late receipt for review |
| 10–11 | Two payments competing for final coupon slot and simultaneous payments on one order remain atomic/effectively once |
| 12 | Stop/fresh-runner startup recovers an already acknowledged event without redelivery |
| 13 | Real disconnect of only the current test SQL session rolls back critical writes; later payment succeeds |
| 14 | Mid-processing failure rolls back enrollment/sold/notification, exhausts budget and allows only persisted ADMIN reviewed retry |
| 15 | Two runners reclaim one stale PROCESSING claim; completed event cannot be reset by delivery |
| 16–17 | Manual approval and free HTTP checkout remain compatible and are excluded from SePay missing-evidence findings |
| 18–19 | Missing/wrong webhook key, cross-user status and client price override rejected |
| 20 | Expiry while waiting on the actual purchase lock cannot race into automatic completion |
| 21–24 | Completed-without-evidence/enrollment, SUCCESS/non-completed, amount discrepancy, stalled/exhausted/unmatched, late and expired-pending anomalies detected |
| 25 | Separate token absent: valid-format inbound key is not reused, fake transport remains uncalled, internal audit works |
| 26–32 | Full-tuple candidate correlation, missing internal evidence without backfill, weak/multiple ambiguity, amount mismatch, duplicate UUID candidates and complete-scan-only missing confirmation |
| 33 | Two ascending provider pages, stable separate UUID cursor, documented date format and correct Bearer transport |
| 34–36 | Retry-After honored, excessive wait aborts without early retry, provider failures/timeouts bounded |
| 37–39 | Malformed provider IDs/dates/direction, page budget/duplicates and provider failure abort safely without cursor advance or false missing-confirmation claims |
| 40–42 | ADMIN checked in database, student/teacher/stale role claims denied, GETs read-only, actual aggregate counts and latency scope verified |
| 43–47 | Structured log redaction, explicit truncation/query bounds, account/reference conflicts, malformed webhook identity and manual-expiry separation |
| 48 | Full business/financial/inbox snapshot equality after finally cleanup |
| 49–52 | Invalid coupon capacity detected without repair, inconsistent page metadata fails closed, oversized/stalled bodies bounded, production-origin/redirect settings tested with fake transport only |

## Real HTTP, SQL and concurrency evidence

Used the same createApp factory as src/index.ts on an ephemeral local HTTP port and
actual PostgreSQL tmdemy. Synthetic process-only JWT/webhook/provider credentials were
used; .env/real credential values were not modified or logged. Workers were restricted
to exact fixture provider IDs. The real project backend/watcher was paused during
fixture work to prevent its unrestricted runner from consuming test audit anomalies.

TC-10 observed real serialization/coupon contention and proved one successful order,
one manual review and coupon.used=1. TC-11 and TC-15 verified single entitlement under
distinct-payments/multiple-worker recovery. TC-02 verifies one student notification,
not merely a unique enrollment constraint. TC-20 holds the purchase advisory lock
until after the fixture deadline, then verifies manual review and no enrollment.

TC-13 updates order/enrollment in the normal transaction helper, then executes only
pg_terminate_backend(pg_backend_pid()) on that same connection. PostgreSQL reports
57P01/connection reset; prior writes are rolled back and the pool recovers for later
settlement. No other session/server is terminated. TC-14 additionally tests failure
after normal fulfillment work with a deliberately conflicting financial fixture,
verifies no partial effects and performs an authorized monotonic-attempt retry.

Restart/stale tests create fresh runner instances and persisted stale claims. They do
not claim an OS crash test of all Telegram/AI services. STEP 04 regression separately
verifies database persistence failure cannot ACK success, the ten-second ingestion
deadline and graceful stop waiting for an actual blocked financial transaction.

## External adapter and reconciliation evidence

All external transports are fake adapters; even the production-origin test sends no
request to production. Fixtures follow the current official v2 contract. Tests verify
UUID preservation, response validation, full ascending pagination, fixed since_id,
complete-only next cursor, duplicate/metadata/body protections, timeout cancellation,
bounded 429/503 retry and error-body redaction. A failed/partial scan produces no
missing-provider-confirmation assertions and no cursor advance.

Matcher tests explicitly distinguish HIGH_CONFIDENCE_CANDIDATE from exact identity.
Code/amount alone and multiple/truncated candidates remain ambiguous. Mismatched
account/reference cannot become identity. Comparison never inserts financial rows
or fulfills orders; external-only rows remain findings. There is no durable UUID
mapping in the current schema, and no unsafe numeric substitution or migration.

The real dedicated v2-token presence check was false. Consequently actual external
status is NOT_CONFIGURED, not verified success. The post-cleanup window report was:

```json
{"findings":0,"complete":true,"scanned":{"orders":0,"transactions":0,"unresolvedEvents":0},"excluded":{"legacyPaid":0,"free":0},"externalStatus":"NOT_CONFIGURED"}
```

This window had no SePay data; it is not a claim that all historical free/manual
orders fell inside that window. Separate all-history read-only counts confirmed 32
orders (0 SePay; 15 free), 0 payment transactions, 0 webhook events, 3 coupons and 595
enrollments. Fixture anomalies were positive-test evidence, not real customer findings.

## Data safety and regression

Original sorted Orders/Coupons/Enrollments/PaymentTransactions/PaymentWebhookEvents
snapshots are SHA-256 identical after finally cleanup. Only generated UUID/provider
identities are removed; original data and historical exceptions are retained. No
production connection, destructive reset/truncate, database file deletion, dependency
installation or schema/migration change was performed.

Core regression 44/44 retained HMAC/provenance, atomic rollback, bounded retry/fencing,
coupon capacity, manual/free and uniqueness checks. HTTP/worker regression 53/53
retained all security/ACK/body/recovery/ownership/shutdown checks. Existing Order
regression 29/29 retained legacy eligibility/approval/free/coupon/orphan behavior and
reported identical baseline counts: orders=32, coupons=3, coupon_courses=3,
enrollments=595. Existing Socket.IO-not-initialized/punycode and deliberate Prisma
failure messages remain visible as expected test evidence, not hidden failures.

## Prisma EPERM resolution and TypeScript baseline

Windows inspection positively identified the exact project native engine in backend
PID 27292. Verified ancestry tied it to watcher 11964 and launcher 6456. Only those
confirmed project processes were stopped. Client generation then passed as 6.4.1,
and validate/status passed with the existing 17 migrations. Backend/watch mode was
restored hidden on the real configured PORT 3002; anonymous admin access returned 401.
No unrelated Node app was stopped, dependency reinstalled or database reset.

Before/after TypeScript diagnostics remain 16: admin controller TS2322 at 29/45/76/84/98;
category controller at 29; chapter at 16/29/39/49; course at 9; teacher at 22/39;
comment controller TS2459 at 11; category service TS2339 at 219/220. None is in new
payment/test code. Overall typecheck still FAILS on this known baseline; it is not
reported as PASS or used to hide a newly introduced diagnostic.

## Remaining verification limits

Live provider credentials/delivery, tunnel/HTTPS timing, true provider pagination under
concurrent/backdated changes, durable UUID mapping, production load/reliability,
realtime notification delivery and Next.js are NOT VERIFIED. Ingestion averages are
process-local measurements, not historical metrics or a production latency SLA.
STEP 06 may be reviewed against the tested contracts; it has not been implemented.
