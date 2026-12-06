# STEP 05 — Implementation report

Date: 2026-11-16. Status: IMPLEMENTED AND LOCALLY VERIFIED — OWNER ACCEPTANCE PENDING.
External reconciliation: NOT_CONFIGURED / NOT LIVE-VERIFIED. STEP 06: NOT STARTED.

## 1. Objective and scope

Strengthened the existing payment system through read-only internal reconciliation,
an optional typed SePay v2 read adapter, administrative diagnostics, expiration-policy
verification, failure/recovery/concurrency tests and resolution of Prisma generation
EPERM. Existing settlement, webhook API Key provenance, durable inbox and worker are
reused. No financial repair, auto-backfill, refund, schema change, new migration,
dependency, external scheduler, deployment or Next.js implementation was introduced.

## 2. Files and source inspected

Reviewed AGENTS.md; STEP 01 audit/architecture/plan; STEP 02 schema/migration/test/report;
STEP 03 design/implementation/tests/run guide; STEP 04 architecture/implementation/
tests/run guide; current API contract/draft and sepay-guide.md. Inspected actual Prisma
schema/migration history/singleton, payment/order/coupon/enrollment models/services/
functional repositories, webhook/checkout/status controllers/routes/validators, worker,
HTTP service, Express factory/startup and existing regression suites/logs. Checked
the current official SePay v2 list/auth/environment/identifier documentation linked
in STEP_05_RECONCILIATION_DESIGN.md. Findings and intended scope were documented there
before implementation.

## 3. Files created

| File | Purpose |
| --- | --- |
| src/repositories/paymentReconciliation.repository.ts | Functional read projections, consistent audit snapshot and aggregate diagnostics |
| src/services/paymentReconciliation.service.ts | Derived anomalies, conservative correlation and admin read services |
| src/services/sepayReconciliationClient.service.ts | Optional bounded SePay v2 read client |
| src/services/paymentDiagnostics.service.ts | Fixed-field ingestion logs and process-local timing counters |
| scripts/test_step05_payment_reliability.ts | Actual Express/PostgreSQL integration, recovery, audit and fake-provider tests |
| scripts/tsconfig.step05.json | Strict checking of the dedicated test source |
| api/payment/SEPAY_RECONCILIATION_API.md | Admin contract, outcomes, credentials and limitations |
| docs/payment/STEP_05_RECONCILIATION_DESIGN.md | Pre/post implementation design and identity-gap decision |
| docs/payment/STEP_05_RELIABILITY_TEST_REPORT.md | Actual commands/results and evidence |
| docs/payment/STEP_05_IMPLEMENTATION_REPORT.md | This report |
| docs/payment/STEP_05_RUN_GUIDE.md | Windows operations, mock tests and safe recovery |
| docs/payment/logs/STEP_05_reliability.log | STEP 05 actual output |
| docs/payment/logs/STEP_05_typecheck.log | Actual source/test diagnostics |
| docs/payment/logs/STEP_05_step03_regression.log | Core regression output |
| docs/payment/logs/STEP_05_step04_regression.log | HTTP/worker regression output |
| docs/payment/logs/STEP_05_order_regression.log | Existing Order regression output |
| docs/payment/logs/STEP_05_prisma_checks.log | Validate/generate/status and safe configuration metadata |
| docs/payment/logs/STEP_05_baseline_counts.log | Read-only all-history cohort counts after cleanup |

## 4. Files modified in this step

- src/models/payment.model.ts: runtime query/window/finding/provider/config schemas and
  their inferred types, reusing the existing payment Application Model.
- src/services/paymentHttp.service.ts: shared persisted-admin check, sanitized timing
  hook and SePay-only derived expiration. Original financial orchestration is unchanged.
- src/controller/payment.controller.ts: thin read-only admin adapters.
- src/middlewares/payment.middleware.ts: reconciliation query syntax validation only.
- src/routes/payment.route.ts: two JWT-protected admin GET registrations.
- .env.example: separate optional v2 credential and bounded client defaults.
- api/payment/SEPAY_PAYMENT_API.md and SEPAY_PAYMENT_API_DRAFT.md: current routes,
  expiration/reconciliation semantics and implemented/proposed distinctions.

Pre-existing worktree changes from earlier migration/AI/payment tasks were preserved.
An untracked STEP 03/04 file was not automatically treated as newly created by STEP 05.
The real .env, inbound key, package files, physical schema and migrations were unchanged.

## 5. Internal reconciliation

Added GET /api/payments/admin/reconciliation. It derives findings from one consistent
read-only transaction using a bounded inclusive time window and per-cohort row budget.
It checks completed SePay purchases without payment/enrollment evidence, successful
ledger/order discrepancies, amount mismatches, distinct duplicate receipts, unmatched/
manual-review payments, expired pending attempts, late bank times, stalled/terminal
inbox work and linked invalid coupon capacity. Associated evidence is checked without
assuming that a truncated primary transaction list proves absence.

Manual/null-method paid and free orders are separate excluded cohorts, not false
SePay missing-payment findings. Results expose safe record IDs and fixed codes, never
raw payloads, arbitrary notes, bank account numbers or secrets. Scans over their budget
are explicitly incomplete; absence-dependent external findings are suppressed.

## 6. External v2 and identity decisions

The new adapter is optional, off by default and uses only
SEPAY_RECONCILIATION_API_TOKEN, never SEPAY_API_KEY fallback. The real environment's
dedicated-token presence check returned false. Internal audit works without it.
Sandbox/production choose fixed HTTPS origins with redirects refused. Provider models,
whole-VND amounts, offsets and pagination are validated. Fetch/body reads have bounded
timeouts and 1 MiB limits; requests are paced, with three attempts/page and capped
Retry-After waits. All tests use fake transport, including production-origin selection.

Each fixed-window scan requests ascending dates, keeps one UUID since_id across all
pages and returns a next cursor only on complete, consistent traversal. Incomplete,
duplicate, inconsistent, out-of-order or over-budget pages do not advance the cursor.
There is no automatic incremental polling/cursor persistence or provider write.

v2 UUID identity is not compatible with the existing numeric webhook BIGINT. The
current schema has no durable environment/UUID mapping, so exact cross-version identity
is unsupported. Unique full-tuple correlation is HIGH_CONFIDENCE_CANDIDATE, not an
authoritative payment identity. Code/amount alone, multiple candidates or incomplete
internal scans are ambiguous. Missing/duplicate/mismatched evidence is reported only;
no reconciliation result enters the authenticated settlement pipeline.

An isolated provider/environment/UUID evidence mapping table is proposed only if
durable correlation is later approved. External-only automatic fulfillment also needs
an explicitly approved UUID-capable settlement identity; inventing a numeric ID is
not acceptable. No such migration or automatic repair was performed.

## 7. Recovery and expiration

STEP 04 startup recovery, finite retries, stale-claim fencing and reviewed admin retry
are reused. Tests verify recovery without redelivery, simultaneous recovery, terminal
state preservation, one extra authorized attempt and complete rollback. A real test
disconnect terminates only its own PostgreSQL transaction session using
pg_terminate_backend(pg_backend_pid()); other sessions/server/data are untouched.

Expiry stays derived: an uncompleted SePay attempt is expired at the settlement
decision time, not automatically REJECTED. No new EXPIRED enum or expiry writer is
introduced. Lock/conditional-completion checks prevent a payment delayed past expiry
from racing into fulfillment. Codes, orders and transfer records are retained; new
attempts remain supported. Late/under/overpaid receipts stay in manual review. Manual
orders with a historical expiry timestamp are no longer mislabeled as SePay-expired;
their data and manual approval path are preserved.

## 8. Monitoring and security

Added GET /api/payments/admin/diagnostics with persisted ACTIVE/ADMIN authorization,
independent of JWT role claims. Both admin GETs perform only reads. Metrics include
durable inbox counts, pending/exhausted work, manual/unmatched receipts, oldest pending
age and persisted final-attempt processing latency. Authenticated-ingestion timing is
explicitly process-local, resets on restart and is null before samples; no historical
request-start column or latency is fabricated.

Structured ingestion logs contain fixed component/event/outcome and numeric duration.
No credential, account, payment code, user ID, raw body or high-cardinality label is
logged. Existing webhook method/body-size/API Key/opaque capability protections,
trusted totals, persisted ownership, atomic enrollment/coupon handling and false-ACK
prevention remain verified. Provider error bodies are discarded, never reflected.

## 9. Architecture/model audit

Kept Router → Middleware → Controller → Service → Functional Repository → singleton.
No Prisma query was put in a middleware/controller. Reused payment.model.ts runtime
schemas and inferred types, existing Order input/public serialization and UUID/JWT/
validation/error utilities. New reconciliation contracts describe genuinely new
derived/provider/config data; no parallel Order/Coupon/Enrollment entity was created.
Read projections use Prisma.*GetPayload and satisfies Prisma.*Select. SQL aggregate
types describe their exact scalar projection. Relevant schemas are integrated at
query/config/provider/output boundaries, not imported unused or parsed at every layer.
No new any, double-cast bypass, BaseRepository or separate Prisma Client was introduced.

## 10. Actual database/process operations

Only isolated fixture DML plus read queries and one self-session disconnect were used.
No reset/truncate/database file deletion, schema edit or new migration occurred.
Finally cleanup targets exact generated identities; original Orders/Coupons/Enrollments/
PaymentTransactions/PaymentWebhookEvents hashes match. Existing financial/manual and
approved historical exception records were preserved.

Windows inspection confirmed project backend PID 27292 held the exact project engine
DLL. Its verified watcher/backend chain (11964/6456/27292) was stopped; unrelated Node
applications were preserved. Prisma generation succeeded afterward as 6.4.1. The
project's npm dev watcher/backend was restored hidden on configured PORT 3002 (launcher
PID 13432), with the new anonymous admin route returning expected HTTP 401.

## 11. Actual test results and audit findings

- STEP 05 reliability: 52 passed, 0 failed.
- STEP 03 core: 44 passed, 0 failed.
- STEP 04 HTTP/worker: 53 passed, 0 failed.
- Existing Order regression: 29 passed, 0 failed.
- Total final unique cases: 178 passed, 0 failed.
- Prisma validate/generate/migrate status: PASS; client 6.4.1, 17 migrations up to date.
- Dedicated test/project checking: unchanged 16 known TypeScript diagnostics; no new
  payment/test errors. Overall TypeScript check remains FAIL on that baseline.

Post-cleanup window audit: zero findings, complete scan, zero SePay orders/ledger/
unresolved inbox rows in that window; external NOT_CONFIGURED. Separate read-only
all-history counts: 32 orders, 0 SePay orders, 15 free orders, 0 payment transactions,
0 webhook events, 3 coupons and 595 enrollments. Thus this environment has no live
SePay financial history to externally confirm; fixture anomalies were separately
detected and cleaned, not reported as real customer discrepancies.

## 12. Limitations and STEP 06 readiness

External v2 is NOT_CONFIGURED and LIVE VERIFICATION INCOMPLETE; only mock contract,
pagination, rate, timeout and matching behavior is verified. Durable UUID association
and auto-backfill are intentionally unsupported without approved schema/identity work.
Provider backdating/concurrent changes require overlapping rescans; no provider-wide
snapshot guarantee is assumed. Pacing is per client; concurrent operators may still
encounter provider rate limits. Latency samples are not a production SLA.

Existing TypeScript baseline and broader legacy manual-transition debt remain outside
scope. Realtime push delivery, actual SePay webhook/tunnel delivery, deployment and
production reliability are NOT VERIFIED. Student polling contracts are ready for
STEP 06 review; owner acceptance is pending. No Next.js or STEP 06 work was started.
