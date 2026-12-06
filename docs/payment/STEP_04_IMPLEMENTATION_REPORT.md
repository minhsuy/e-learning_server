# STEP 04 — Implementation report

Date: 2026-11-16. Status: IMPLEMENTED AND LOCALLY VERIFIED — OWNER ACCEPTANCE PENDING.
External SePay delivery: NOT VERIFIED. STEP 05/frontend/deployment: NOT STARTED.

## 1. Objective and scope

Connected the existing STEP 03 services to authenticated webhook/checkout/status HTTP
routes, added durable inbox execution/startup recovery, finite retries and graceful
worker shutdown. Followed the owner's explicit API Key decision, reusing SEPAY_API_KEY
without reading its value into output or changing .env. HMAC remains available.

No bank transfer, live provider API call, deployment, schema/package change, queue
dependency or new migration was introduced. Existing manual/free Order endpoints,
historical payment codes and STEP 03 financial validation remain intact.

## 2. Source review and architecture

Reviewed AGENTS.md and all required STEP 01, 02 and 03 payment audit/design/plan/schema/
migration/test/implementation/run documents, API draft and sepay-guide.md. Inspected
actual exported payment/sepay/sepayOrder/order services and repositories, payment/order/
enrollment models, Prisma singleton/schema/migration history, Express initialization,
route registration, JWT/role/validation/error middleware, Order/Enrollment APIs and
notification/Socket.IO and scheduler lifecycle. Checked official SePay authentication
and response documentation linked in the architecture/API documents. Read installed
Socket.IO close implementation to ensure its attached HTTP server is awaited on shutdown.

Pre-implementation findings and intended scope were recorded in
STEP_04_WEBHOOK_ARCHITECTURE.md before source changes. The STEP 04 user request supplies
authorization for these endpoints/worker and narrowly necessary STEP 03 adaptations.

Router → HTTP middleware → controller → service → functional repository → singleton
Prisma remains the dependency direction. Middleware performs no database queries;
controllers perform no settlement or enrollment writes. Existing Express Validator,
UUID validator, JWT middleware and error-envelope conventions are reused.

## 3. Files created

| File | Responsibility |
| --- | --- |
| src/app.ts | Same testable Express application factory used by production startup |
| src/routes/payment.route.ts | Early-mounted payment routes and route-local parsers |
| src/middlewares/sepayWebhook.middleware.ts | API Key header gate, JSON media-type and sanitized errors |
| src/middlewares/payment.middleware.ts | Checkout HTTP syntax/field validation |
| src/controller/sepayWebhook.controller.ts | Durable ingestion acknowledgement only |
| src/controller/payment.controller.ts | Checkout/status HTTP adaptation |
| src/services/paymentHttp.service.ts | Authenticated ingestion, public checkout/status and privileged retry adapter |
| src/services/sepayWebhookWorker.service.ts | Bounded, non-overlapping startup/poll/drain lifecycle |
| scripts/test_step04_sepay_webhook.ts | Local HTTP + PostgreSQL runner/security/financial tests |
| scripts/tsconfig.step04.json | Strict checking of the test omitted by src-only project tsconfig |
| api/payment/SEPAY_PAYMENT_API.md | Current implemented HTTP contract |
| docs/payment/STEP_04_WEBHOOK_ARCHITECTURE.md | Audit/design/security decisions |
| docs/payment/STEP_04_TEST_REPORT.md | Actual test evidence and limits |
| docs/payment/STEP_04_IMPLEMENTATION_REPORT.md | This report |
| docs/payment/STEP_04_RUN_GUIDE.md | Windows/local test, inspection and recovery instructions |
| docs/payment/logs/STEP_04_http_worker.log | Actual HTTP/worker suite output |
| docs/payment/logs/STEP_04_step03_regression.log | Actual core regression output |
| docs/payment/logs/STEP_04_order_regression.log | Actual existing Order suite output |
| docs/payment/logs/STEP_04_typecheck.log | TypeScript diagnostics |
| docs/payment/logs/STEP_04_prisma_checks.log | Schema/generation/migration-status output |

## 4. Files modified in STEP 04

- src/index.ts: createApp integration, payment worker startup and awaited shutdown
  alongside Socket.IO/HTTP and Telegram, followed by Prisma disconnect.
- src/services/sepay.service.ts: private shared capability creation; API Key factory
  independently validates server configuration/credentials, retaining HMAC behavior.
- src/services/payment.service.ts: finite claim-attempt budget and terminal retry
  metadata; existing amount/account/order/enrollment/coupon transaction is reused.
- src/repositories/payment.repository.ts: bounded eligible/exhausted-event discovery,
  retry-capacity claims, conditional terminalization/recovery and public status projection;
  buyer projection includes database role for authorization.
- src/models/payment.model.ts: integrated worker-config and public status schemas,
  reusing existing order model fields.
- .env.example: active API Key name and worker examples; optional HMAC distinction.
- api/payment/SEPAY_PAYMENT_API_DRAFT.md: implemented paths/status and remaining proposals.

Other pre-existing worktree changes, including schema, migration files, AI Tutor/routes,
order.service and coupon.repository STEP 03 changes, were preserved. Git's untracked
status for existing STEP 03 files does not mean they were all created by STEP 04.

## 5. API Key and provenance

Require exactly one raw Authorization header, scheme Apikey and a nonempty ASCII key
without comma/whitespace ambiguity. Missing/incorrect credentials return 401; absent
server key fails closed with sanitized 503. Comparison uses equal-length Buffers and
timingSafeEqual. No Authorization value or configured key is logged/returned.

The new capability factory reads SEPAY_API_KEY itself; callers cannot supply an
expected key or an authenticated=true flag to mint a trusted payload. It validates
JSON/model data and stores copied bytes in the same private WeakMap as STEP 03 HMAC.
No unauthenticated capability constructor is exported. Fake TypeScript objects still
fail before financial work. The middleware checks raw-header ambiguity before body
parsing; the service factory revalidates credentials before trusted ingestion.

## 6. Webhook sequence and HTTP integration

Implemented POST /api/payments/sepay/webhook before the normal global JSON parser.
The dedicated raw parser accepts uncompressed application/json up to 64 KiB. Other
routes retain the original global parser and route registry. createApp extraction
preserves CORS/order and enables real application routing tests without cron/Telegram
startup. No Bunny/AI/upload route or existing authentication policy was redesigned.

The controller awaits only STEP 03 authenticated durable inbox ingestion and returns
exactly 200 {"success":true}. It does not await financial settlement. Invalid JSON/
IDs/fields are 400; an unconfirmed persistence failure is 503. A ten-second watchdog
returns 503 on stalled persistence, never a false success. SQL may commit after a
timeout; later retries/worker discovery remain idempotent. Duplicate trusted deliveries
reuse their inbox row and never reset terminal status or rerun settlement unnecessarily.

Safe positive numeric provider IDs and exact decimal strings up to signed BIGINT max
are accepted. Unsafe numeric JSON IDs are rejected rather than reconstructed from an
already rounded Number. The API documents this limit explicitly.

## 7. Worker, retries and recovery

Production startup creates one runner after HTTP listen. It performs an immediate
startup sweep and schedules its next bounded poll only after the current batch ends.
Defaults: poll 1000 ms, batch 20, concurrency 2, max attempts 8. Exhausted-event updates
are also bounded by batch size. Config values are validated through the existing
payment model. Multiple instances coordinate through STEP 03 PostgreSQL claims and
attemptCount fencing, unique financial IDs and SERIALIZABLE fulfillment.

RECEIVED, due FAILED and PROCESSING claims stale for two minutes are eligible. A
failed claim/discovery remains discoverable; a processing failure records sanitized
FAILED/nextRetryAt with existing exponential backoff capped at one hour. At the budget,
nextRetryAt=null is terminal. Stale exhausted claims are terminalized without another
financial attempt. Permanent business mismatches commit their review/ignored financial
outcome and PROCESSED inbox once; they are not retried indefinitely.

stop() clears timers, prevents new picks and awaits in-flight work. The application's
shutdown awaits worker, Telegram and Socket.IO/attached HTTP server before disconnecting
Prisma. Persisted events survive a process exit even after successful acknowledgement.
Privileged retryFailedSepayEventAsAdmin checks ACTIVE/ADMIN in the database, preserves
monotonic attemptCount and grants one reviewed additional attempt. No public admin
reconciliation route was added; maintenance procedure pauses the runner and targets
an exact failed provider ID.

## 8. Checkout/status and frontend boundary

POST /api/payments/checkout uses existing JWT authentication and STEP 03 checkout.
Only courseId/couponCode are accepted; arbitrary amounts, bank accounts and actor IDs
are rejected. Response uses existing public Order model, numeric order amounts and
string instruction amount; new orders return 201 and safe reuse returns 200. Free
checkout requires no bank configuration. Existing POST /api/orders stays manual/free.

GET /api/payments/orders/:orderId/status validates UUID, active actor and ownership or
persisted ADMIN role. JWT role alone grants no cross-account access. A consistent SQL
read returns public Order/paymentState and committed course-access facts. No raw inbox,
financial payload, account audit data or key is returned, and GET mutates nothing.
Existing ACTIVE enrollment and course availability determine access; frontend claims
are irrelevant. Polling guidance is documented, with no Next.js implementation.

## 9. Model reuse and type-safety audit

Reused createOrderInputSchema/CreateOrderInput through existing service, Order public
serialization and orderBaseSchema status/payment field definitions, incoming payment
Zod schemas, AuthenticatedSepayPayment and Prisma-generated query payloads. New
paymentStatusResponseSchema and sepayWorkerConfigSchema cover genuinely new public
status/configuration boundaries and are used at runtime. No duplicate Order/Enrollment
model, alternate UUID utility or generic repository was introduced. Enrollment and
Coupon models remain integrated through existing repositories/core operations rather
than repeated parsing in controllers. No new any or double-cast escape was added.

## 10. Database operations and compatibility

No schema change, migration creation/application, reset, truncate or historical deletion
occurred. Prisma validation/generation/status use existing 17 migrations. Tests create
synthetic UUID fixture users/courses/orders/enrollments, bank-event/transaction rows,
notifications and chats; cleanup removes only recorded identities in finally. STEP 04
workers are exact-ID scoped in tests, so historical inbox events are not processed.
Orders/Coupons/Enrollments snapshots match after cleanup. Existing regression counts
remain 32 orders, 3 coupons, 3 coupon-course links and 595 enrollments.

## 11. Actual results

- STEP 04 HTTP/worker: 53 passed, 0 failed.
- STEP 03 core regression: 44 passed, 0 failed.
- Existing Order regression: 29 passed, 0 failed.
- Total: 126 passed, 0 failed across the three suites.
- Prisma validate and migrate status: passed; 17 migrations up to date.
- Prisma generate: BLOCKED by Windows EPERM when replacing the native engine DLL,
  including a retry outside sandbox. Existing Client 6.4.1 passed all database tests;
  no schema change requires a newly generated client. Exact lock/permission cause is
  NOT VERIFIED; no unrelated process was terminated to force this auxiliary check.
- Full project and dedicated test typecheck: the same 16 known baseline diagnostics;
  no new source/test diagnostics. Full TypeScript check is not claimed as passing.

See STEP_04_TEST_REPORT.md and logs for actual commands, initial harness failures,
concurrency/recovery evidence and environment-specific execution details.

## 12. Remaining limits and STEP 05 readiness

Local HTTP/database acceptance is verified. An actual SePay Test Mode/tunnel delivery,
dashboard account/key configuration, production load/uptime and external network timing
remain NOT VERIFIED. Worker restart tests use fresh instances/persisted stale claims,
not an operating-system crash of the full production/Telegram process. Worker drain
under an active SQL transaction is verified. Realtime notification emission is unchanged
from STEP 03's documented limitation; durable notifications are retained. Existing
legacy Socket.IO-not-initialized/punycode warnings occur in standalone tests.

The existing 16 TypeScript errors and unrelated legacy manual-transition debt remain
outside this task. Terminal failures require reviewed maintenance; no external SePay
transaction-history reconciliation or automatic refund/partial-transfer aggregation is
implemented. API Key auth relies on HTTPS and credential secrecy; HMAC is optional
future configuration, not forced onto the owner.

Auxiliary Prisma regeneration remains INCOMPLETE until the Windows DLL replacement
error is resolved. The run guide includes the safe retry procedure; schema validation,
migration compatibility and current generated-client execution were verified separately.

Core and HTTP/worker contracts are ready for STEP 05 review. Owner acceptance remains
pending. Stop after STEP 04: no STEP 05/frontend/deployment work has been started.
