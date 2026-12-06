# Step 03 — Implementation report

Date: 2026-11-16. Status: IMPLEMENTED AND LOCALLY VERIFIED — PENDING OWNER ACCEPTANCE.
Step 04: NOT STARTED. This report does not change any migration phase acceptance state.

## Objectives and architecture audit

Implemented payment persistence, secure transfer identifiers, VietQR instructions,
independent HMAC verification, explicit opt-in order creation, atomic settlement,
coupon capacity protection and durable inbox primitives. Read the seven required
Step 01/02 documents, API draft, sepay-guide.md, schema, payment/order models, Prisma
singleton, existing order/coupon/enrollment services and repositories. Also inspected
course, notification, conversation/participant, user repositories, lesson access,
XP/streak services, relevant models, ADR, AGENTS.md and existing test scripts.
Detailed findings and design are in STEP_03_PAYMENT_SERVICE_DESIGN.md.

## Files created

- src/repositories/payment.repository.ts
- src/services/sepay.service.ts
- src/services/payment.service.ts
- src/services/sepayOrder.service.ts
- scripts/test_step03_sepay_payment_core.ts
- scripts/tsconfig.step03.json (includes tests omitted from the normal src-only tsconfig)
- docs/payment/STEP_03_PAYMENT_SERVICE_DESIGN.md
- docs/payment/STEP_03_TEST_REPORT.md
- docs/payment/STEP_03_IMPLEMENTATION_REPORT.md
- docs/payment/STEP_03_RUN_GUIDE.md
- docs/payment/logs/STEP_03_core_tests.log
- docs/payment/logs/STEP_03_order_regression.log
- docs/payment/logs/STEP_03_typecheck.log
- docs/payment/logs/STEP_03_prisma_checks.log

## Files modified in this task

- src/models/payment.model.ts: reuse/strengthen incoming schema; exact BIGINT string
  IDs, safe numeric inputs, PostgreSQL precision bounds and lazy configuration schema.
- src/services/order.service.ts: re-export explicit SePay entry point; share purchase
  lock and repeat eligibility inside the transaction; prevent manual settlement bypass
  for SePay orders after ownership checks. Legacy API shape/defaults are retained.
- src/repositories/coupon.repository.ts: shared conditional increment prevents manual
  or free completion from bypassing SePay's coupon capacity protections.
- .env.example: add empty payment account/secret examples and configuration names.
- api/payment/SEPAY_PAYMENT_API_DRAFT.md: internal service behavior and proposed API
  inventory; corrected older coupon-field/free-code/default-SePay claims.

Existing unrelated changes were present before this task, including schema, enums,
order model, AI Tutor/AI services/routes, migrations and other .env.example content.
They were preserved. No package, schema, migration, HTTP route/controller or global
parser change was made by Step 03. No new dependency or queue was introduced.

## Implementation details

Functional repositories use the singleton and caller transaction clients. SePay core
is split into provider utilities, purchase service and fulfillment/inbox service so
existing manual order handling keeps its transport contract. Application-model-derived
CreateOrderInput, parsed public Order response and incoming/config types are reused;
Prisma-generated payloads represent SQL data. New config schema/capability type are
needed for payment configuration and runtime authentication provenance; they do not
duplicate entity types. Existing Coupon/Enrollment Zod definitions were inspected;
their repository Prisma payloads and existing mutation functions are reused without
redundant model parsing. No new any or double-cast escape was introduced.

Transaction IDs are decimal strings at ingestion (exact up to signed BIGINT maximum),
then bigint in Prisma; monetary comparisons/calculation use Decimal. Payment codes are
prefix + eight secure numeric digits; UNIQUE conflicts retry the whole transaction.
Old order.code values are never rewritten. Backend totals drive VietQR instructions.

Paid opt-in orders stay PENDING without enrollment or SUCCESS transaction. Pending
SePay attempts are reused; manual pending attempts block conversion. Expired SePay
records remain preserved. Free totals complete without bank configuration or transfer.
New SePay orders are unavailable to the old manual mutation path, preventing bypass
of account/amount/expiry checks. Existing null/manual approval and non-owner errors
remain covered by service regression tests.

## Atomicity, idempotency and coupon integration

SERIALIZABLE interactive transactions with five bounded attempts handle P2034/P2002.
Advisory transaction locks serialize transaction IDs, user/course purchases and course
chat creation. Unique provider IDs and enrollment keys are final database safeguards.
Conditional pending/unexpired order completion, enrollment activation, sold increment,
coupon consumption, financial outcome and claimed inbox completion commit together.
Chat membership and persisted notifications participate in that same unit. Existing
enrollment progress is preserved; active/completed enrollment routes money to review.
Success cannot be assigned merely because an event was accepted. Terminal records
are not reset on retries. RECEIVED records can safely transition with their order link.

Unpaid orders consume no coupon capacity. Settlement revalidates active/date/course
conditions with an atomic used < limit update; unavailable coupons route the transfer
to review at the stored total. The shared legacy increment checks used + amount <=
limit, including multi-unit increments. Mixed manual/SePay final-slot concurrency was
tested. Shared changes are narrowly necessary to meet the explicit Step 03 concurrency
requirements; there is no reservation model or expiration worker.

## Authentication and inbox durability

Raw-byte HMAC with exact hex format and ±300-second freshness returns a runtime-checked
opaque capability; a fabricated object fails before database work. Only authenticated
ingestion inserts inbox events. A single-call processing primitive claims eligible
events and fences updates using attemptCount. Durable retry loads trusted persisted
payload by provider ID, so original request bytes are not needed after restart. A
business mismatch becomes PROCESSED with a recorded review/ignored financial result;
internal failure rolls back and leaves sanitized FAILED/nextRetryAt metadata. Database
write access remains privileged. No production worker or polling scheduler exists.

## Actual database operations and safety

Used local PostgreSQL tmdemy at localhost:5432. Prisma validate/generate/migrate status
were run; no migration was created/applied and no bank/provider request was made.
Core tests create UUID-isolated users/courses/coupons/orders/enrollments, synthetic
financial/inbox records, course chat and notifications. Cleanup removes only recorded
fixture identities in finally. Whole pre/post Orders/Coupons/Enrollments hashes match.
Existing regression suite reports 32 orders, 3 coupons, 3 coupon-course links and 595
enrollments before and after. Historical/orphan orders and dangling notifications were
not edited or deleted. No reset, truncation, broad cleanup or real payment occurred.

## Validation results

- Dedicated core suite: 44 passed, 0 failed, including concurrent fulfillment, shared
  coupon capacity, retry fencing, durable retry, database failure and complete rollback.
- Existing order eligibility suite: 29 passed, 0 failed.
- Prisma validate and generate: PASS, client 6.4.1. Migrate status: 17 migrations,
  database up to date.
- tsc --noEmit and dedicated test typecheck: 16 known pre-existing errors, no new
  diagnostics. Full details and raw execution output are in STEP_03_TEST_REPORT.md/logs.

## Risks, discrepancies and readiness

No public payment/webhook endpoint exists; all remain PROPOSED — NOT IMPLEMENTED.
HTTP/Postman end-to-end payment behavior and production throughput are NOT VERIFIED.
Legacy Socket.IO warnings occur in standalone tests because no server is initialized;
durable notification rows are verified. New SePay core intentionally has no network
emission inside retries; realtime delivery/recovery is Step 04 follow-up.

The original manual service retains unrelated legacy any and broader manual-status
transition races. Coupon capacity and SePay bypass are guarded here; this is not a
claim that all legacy commerce transitions have been redesigned. Administrators can
still explicitly change coupon limits; no database CHECK constraint was added.

VietQR production requires merchant template and verified account/BIN configuration.
JSONB retains parsed financial payload, not original byte layout; raw bytes are used
only for HMAC authentication. Transaction date is interpreted at +07:00 when the
provider supplies its documented local format; malformed dates are stored as null.
Expiry is checked at processing time; delayed valid payments may require review.

Core services are ready for Step 04 review. Owner acceptance remains pending. Stop
here: do not create endpoints, middleware, deployment or worker without approval.
