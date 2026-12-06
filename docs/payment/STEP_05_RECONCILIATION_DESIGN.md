# STEP 05 — Reconciliation and reliability design

Date: 2026-11-16. Pre-implementation audit and authorized scope.

Reviewed STEP 01–04 payment architecture/audit/schema/migration/test/implementation/run
documents and API contract, sepay-guide.md, AGENTS.md, current payment/order/coupon/
enrollment models/repositories/services, Express routing/JWT middleware/startup,
durable worker and regression tests/logs. Current financial settlement remains the
STEP 03 SERIALIZABLE transaction; STEP 04 supplies durable authenticated ingestion,
bounded polling, finite retries and attempt fencing. No new settlement architecture,
dependency, physical schema or automatic repair is justified for this step.

## Intended changes and reuse

Add a functional read-only reconciliation repository, a service deriving audit results,
a typed optional SePay v2 client, aggregate diagnostics and ADMIN-only read endpoints.
Extend payment.model.ts for genuinely new audit/provider/configuration contracts;
reuse existing order/payment schemas, generated Prisma payloads, auth/UUID/HTTP
conventions and STEP 03/04 processing. Add isolated local HTTP/worker/reconciliation
tests and rerun the existing 126-case baseline. Inspect/resolve Windows generation
EPERM only through confirmed project-owned processes; never stop unrelated Node apps.

## Internal database audit

Use a consistent read-only transaction with bounded windows/row budgets. Restrict
SePay order anomalies to SEPAY_BANK_TRANSFER paid orders. Manual/null-method and free
orders are excluded from missing-SePay-evidence classifications. Inspect completed
orders without successful payment evidence or valid enrollment, SUCCESS linked to a
non-completed/missing order or wrong amount, duplicate distinct incoming payments,
unmatched/manual-review records, overdue inbox events, terminal failures, late transfers
and invalid coupon capacity. Report deterministic reason codes and safe record IDs;
do not expose raw payloads, account numbers, keys or arbitrary notes.

Cutoffs must be explicit: capped results are marked incomplete and cannot establish
missing-provider confirmation. Relation counts for evidence/duplicates must include
all related rows rather than infer absence from a truncated transaction page.
Reconciliation reports observations, not proof that an expired order received no money.

## Optional external v2 adapter and identity gap

Official documentation checked for implementation:
- https://developer.sepay.vn/en/sepay-api/v2/giao-dich/danh-sach
- https://developer.sepay.vn/en/sepay-api/v2/xac-thuc
- https://developer.sepay.vn/en/sepay-api/v2/gioi-thieu
- https://developer.sepay.vn/en/sepay-api/v2/nang-cap-tu-v1

Use only the documented production/sandbox HTTPS origins, Bearer authentication,
validated responses and bounded requests. SEPAY_RECONCILIATION_API_TOKEN is a separate
optional credential; SEPAY_API_KEY remains inbound-only, with no fallback or copying.
External execution defaults disabled; missing token/enablement is NOT_CONFIGURED.
Automated tests supply fake HTTP adapters only; no live provider request is required.

API v2 UUIDs cannot be converted to the webhook's BIGINT identity. Current schema has
no durable v2 UUID/environment association. Consequently exact cross-version identity
is unsupported, even when a candidate matches all visible fields. Unique agreement
on receiving account, bank reference/brand, direction, exact amount, timestamp and
compatible code can produce HIGH_CONFIDENCE_CANDIDATE; duplicates or weak code/amount
matches are AMBIGUOUS_MATCH; contradictory references are not the same transaction.
No match becomes MISSING_INTERNAL_RECORD; reference agreement with unequal amount
becomes AMOUNT_MISMATCH. Unconfirmed/ambiguous correlation never triggers fulfillment.

For durable future correlation the smallest isolated proposal is an evidence/mapping
table keyed by (provider, environment, provider UUID), optionally linked to an internal
PaymentTransaction. External-only auto-backfill additionally needs an approved way
to settle from UUID evidence without inventing a numeric webhook ID. Neither schema
change nor auto-backfill is implemented here. Reports can be exported by an authorized
operator; completed historical financial rows remain unchanged.

## Pagination, retries and cursor safety

Fetch a fixed inclusive date window, request ascending transaction date, read all
pages and keep the same since_id for every page. Treat its UUID cursor separately
from webhook IDs and expose a next cursor only after full traversal. Abort without
advancing on page-budget exhaustion, inconsistent/duplicate pages, malformed response,
timeouts or exhausted HTTP retries. Pace requests and respect bounded Retry-After;
excessive waits fail safely for a later manual run. No automatic incremental scheduler
or cursor persistence is added. Provider backdating/concurrent changes can require
rerunning an overlapping window; no stronger provider snapshot guarantee is assumed.

## Recovery, expiration and monitoring

Reuse startup recovery, stale-claim handling, finite retries and reviewed admin retry;
verify database failure/rollback, two-worker recovery, terminal-state protection and
one-time enrollment/coupon/notification effects. Do not reset attemptCount.

Keep expiry derived: PENDING SePay + expiresAt <= decision time is expired, not
REJECTED. No expiry writer races settlement or deletes codes/history. Existing
conditional completion validates expiry under its transaction lock; late processing
is manual review, and a new checkout is allowed after the previous attempt expires.
Completed/rejected/manual-review public precedence is preserved.

Monitoring uses database counts/ages/final-attempt processing duration plus explicitly
process-local authenticated-ingestion latency samples. No durable request-start column
exists, so do not fabricate historical ingestion latency. Diagnostic logs contain
only fixed event/outcome names and numeric duration; no financial identifiers or keys.
Both read endpoints verify persisted ACTIVE/ADMIN using existing JWT identity; GET
performs no retry, settlement, expiry mutation or automatic financial repair.

No STEP 06 frontend, deployment, real transfer or production-readiness claim is included.

## Implemented decisions and local verification

Added GET /api/payments/admin/reconciliation and /admin/diagnostics with persisted
ACTIVE/ADMIN authorization. Internal budgets are 100 rows/cohort by default (max 200),
inclusive whole-second windows up to 31 days, with explicit incomplete/truncated state.
Unique correlation candidates are downgraded to ambiguous if the internal scan is
incomplete. External scans verify page/count consistency and cancel stalled body
readers on timeout. Missing-provider findings require complete scans on both sides.

No external scheduler/auto-backfill or database schema change was added. The real
environment has no dedicated reconciliation token, so external status is NOT_CONFIGURED.
Transport tests use fake responses only, including the production-origin selection
test (no production request is sent). All source/model additions are actually used.

The Windows DLL holder was confirmed as project backend PID 27292 under its own
watcher; only verified watcher/backend PIDs 11964, 6456 and 27292 were stopped.
Prisma Client 6.4.1 generation then succeeded. Unrelated Node applications were left
running. Local backend/watch mode was restored hidden on configured PORT 3002 and
the anonymous admin route correctly returned 401 after startup.
