# Step 03 — Actual test report

Date: 2026-11-16. Status: LOCAL VERIFICATION PASSED WITH DOCUMENTED TYPECHECK BASELINE.
No public webhook/controller tests or live payments were performed.

## Commands and results

| Command | Actual result |
| --- | --- |
| node node_modules/tsx/dist/cli.mjs scripts/test_step03_sepay_payment_core.ts | 44 passed, 0 failed; exit 0 |
| node node_modules/tsx/dist/cli.mjs scripts/test_order_eligibility.ts | 29 passed, 0 failed; exit 0 |
| npx.cmd --no-install prisma validate | PASS; exit 0 |
| npx.cmd --no-install prisma generate | PASS; Prisma Client 6.4.1; exit 0 |
| npx.cmd --no-install prisma migrate status | PASS; 17 migrations, database up to date; exit 0 |
| npx.cmd --no-install tsc --noEmit | 16 baseline diagnostics; nonzero exit |
| npx.cmd --no-install tsc --noEmit -p scripts/tsconfig.step03.json | Same 16 baseline diagnostics including test source; no added errors; nonzero exit |

The initial npx PowerShell invocation was blocked by execution policy; npx.cmd ran the
same locally installed CLIs without changing policy or installing packages. Prisma's
upgrade notice was informational; no upgrade was performed.

Raw output: [core tests](logs/STEP_03_core_tests.log),
[existing regression](logs/STEP_03_order_regression.log),
[typecheck](logs/STEP_03_typecheck.log), [Prisma checks](logs/STEP_03_prisma_checks.log).

## Core test inventory — all 44 passed

| IDs | Executed cases |
| --- | --- |
| 01–04 | Paid pending order/code without entitlement; P2002 whole-unit retry; separate unchanged business code; exact 30-minute expiry |
| 05–08 | Free checkout without bank config; existing manual paid/free paths; concurrent reuse; backend coupon discount without reservation |
| 09 | Exact amount completes order, enrollment, sold count, durable notification and chat membership |
| 10–15 | Underpayment, overpayment, unknown code, wrong account, outgoing transfer and expiry never activate enrollment |
| 16–18 | Duplicate provider ID; distinct transfer on completed order; simultaneous duplicate/distinct fulfillment completes once |
| 19–20 | Real PostgreSQL FK failure rolls back writes; simultaneous last-coupon-slot payments allow one success and one review |
| 21–24 | Correct HMAC; changed raw body; malformed/stale/future timestamps; missing/malformed signatures and empty secret |
| 25–27 | Concurrent inbox insertion; sanitized failure metadata and durable due retry; terminal inbox state retained on duplicate delivery |
| 28–30 | Forged authentication capability rejected; exact BIGINT precision and overflow rejection; official VietQR URL parameters |
| 31–35 | New attempt after expiry; manual pending order preserved; existing enrollment/progress retained; stale-attempt fencing; bounded five-attempt collision budget |
| 36 | Finally cleanup restores original data snapshot and removes generated financial/inbox/user fixtures |
| 37–40 | Historical manual approval; SePay manual bypass blocked; mixed legacy/SePay coupon capacity; multi-unit increment bounds; mixed creation race |
| 41–44 | Non-owner remains 403; coupon eligibility rechecked; coupon increment rolls back on later failure; canceled enrollment reactivated without losing progress |

TC-36 runs last because it verifies cleanup, so log numbering is intentionally not
strictly sequential. Counts come from actual assertions, not preset PASS text.

## Concurrency and rollback evidence

The suite ran against PostgreSQL tmdemy on localhost:5432, not a mocked transaction
store. Three concurrent opt-in requests yielded one order. Concurrent distinct and
duplicate transfer processing yielded one successful financial ID, one enrollment and
one sold increment. Two transfers using the last coupon slot yielded one SUCCESS,
one COUPON_UNAVAILABLE review and coupon.used=1. Mixed manual/SePay completion also
left one completed order/enrollment and one consumed slot. Expired lease attempt 1
could not overwrite attempt 2. Expected serialization conflicts and unique violations
were actually observed and retried as complete transactions.

TC-19 writes order completion, enrollment and sold count, then induces a real invalid
foreign key; all preceding writes roll back. TC-26 forces a financial-payload conflict
after fulfillment work, verifies no completed order/enrollment/sold/chat/notification,
checks FAILED metadata and recovers via stored inbox ID on a due retry. TC-43 separately
verifies the coupon increment rolls back with the financial failure. No partial
financial success was committed.

## Regression and data safety

Existing order eligibility suite: 29/29 PASS. It covers destroyed/pending courses,
paid/free/100%-coupon flows, duplicate completed purchase, self-purchase, orphan-order
authorization and cleanup invariants. Its initial and final counts were identical:
32 orders, 3 coupons, 3 coupon-course links and 595 enrollments. The dedicated core
suite additionally compares whole sorted Orders/Coupons/Enrollments snapshots by hash.
Fixture IDs are random and tracked before insertion; finally cleanup is scoped to
those identities. No historical order/coupon/enrollment was modified or deleted.

Legacy Socket.IO dispatch warnings are expected in standalone service tests: no
Socket.IO server is initialized. Durable notification persistence succeeds. Prisma
error logs for deliberate P2002/P2034/P2003 cases are expected test evidence.

## TypeScript baseline comparison

Measured before implementation and again after implementation: 16 diagnostics.

- admin.controller.ts: TS2322 at lines 29, 45, 76, 84, 98.
- category.controller.ts: TS2322 at line 29.
- chapter.controller.ts: TS2322 at lines 16, 29, 49, 65.
- course.controller.ts: TS2322 at line 9.
- teacher.controller.ts: TS2322 at lines 22, 39.
- comment.controller.ts: TS2459 at line 11 (non-exported updateCommentContent).
- category.service.ts: TS2339 at lines 219, 220 (_destroy field mismatch).

No diagnostic is from the new/modified payment implementation or its dedicated test
source. Full project typecheck remains FAIL on this baseline; it is not reported as PASS.

## Not verified / remaining limits

HTTP/Postman payment regression, raw-body Express capture, production webhook ingress,
worker scheduling, provider delivery timing, realtime socket delivery, production load
and frontend integration are NOT VERIFIED and remain outside Step 03. No live SePay
API or real transfer was used. No new migration or schema change was needed. Step 03
is ready for owner review; Step 04 remains unstarted pending approval.
