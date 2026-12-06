# Step 03 — Payment core design

Date: 2026-11-16. Scope authorized by the Step 03 request; no Step 04 endpoints.

## Pre-implementation audit

Inspected AGENTS.md, application-model-design ADR, all Step 01/02 payment reports,
API draft, sepay-guide.md, Prisma schema and singleton, payment/order/coupon/enrollment
models, order/coupon/enrollment/course repositories and services, notification and
conversation repositories, lesson access checks, XP/streak services and existing tests.
Source overrides historical audit claims: free checkout currently does not join chat;
paid manual completion does. Existing order service has legacy any, unchanged here.
Before changes, tsc reports 16 errors in controllers/category service; none in payments.

## Architecture and reuse

Functional payment repository owns SQL and projections; services own decisions and
interactive SERIALIZABLE transactions. New sepayOrder.service reuses CreateOrderInput,
createOrderInputSchema and orderPublicSchema. Payment model supplies incoming payload
and config validation/types. Prisma payloads and Decimal describe database data.
No parallel Order/Coupon/Enrollment models are introduced. Existing coupon payload,
enrollment upsert, sold counter, chat membership and notification repositories are reused.
Enrollment/Coupon Zod models were inspected; Prisma payloads suffice internally, so
they are not redundantly parsed at each repository call. Payment base schemas remain
available domain definitions; incoming/config schemas perform runtime validation.

## Payment instructions and identifiers

Explicit createSepayOrderService is re-exported from order.service; existing HTTP
createOrderService retains its signature, defaults and response schema. New opt-in
orders retain DH- plus seven-digit business codes. Separate transfer codes use a
configured uppercase prefix plus eight secure crypto.randomInt digits. A PostgreSQL
lookup avoids known collisions; UNIQUE/P2002 retries the entire creation transaction
at most five times. No Math.random, package or schema changes.

Configure SePay code extraction: prefix DH (or configured prefix), numeric suffix
exactly eight digits. Use payload.code only; missing code is reviewed rather than
guessing from arbitrary content. Whole VND totals are calculated with Decimal from
trusted course/coupon data; fractional VND is rejected. Instructions use the stored
order total, never a frontend amount. Default expiry is createdAt + 30 minutes.

Official Quick Link reference checked 2026-11-16:
https://www.vietqr.io/qr-dong . Format is
https://img.vietqr.io/image/BANK_ID-ACCOUNT_NO-TEMPLATE.svg with amount, addInfo,
accountName query parameters. BANK_ID accepts BIN or documented bank identifier.
Account numbers are alphanumeric, at most 19 characters. compact2 is a development
template; official documentation requires a merchant-created template for production.
The backend constructs URLs without fetching images or contacting a payment provider.

## Atomicity, idempotency and concurrent requests

At most five complete SERIALIZABLE attempts handle P2034/P2002; a failed PostgreSQL
transaction is never reused. Transaction-scoped advisory locks serialize SePay
transaction IDs and user/course purchases. SERIALIZABLE predicate reads also protect
against concurrent records seen by SePay transactions. No exactly-once delivery claim:
at-least-once delivery tolerance with effectively-once SePay business fulfillment.

Paid creation reuses the oldest unexpired pending SePay purchase; manual pending
orders block it. Expired SePay rows remain preserved and allow a new attempt. Existing
active/completed enrollment and completed orders block another purchase. No historical
manual orders are converted. Zero totals complete without bank config or payment code,
activate enrollment and finalize coupon usage atomically.

Fulfillment atomically records the transaction outcome, conditionally completes the
pending/unexpired SePay order, activates enrollment without resetting progress,
increments sold, consumes the coupon and marks a claimed inbox event PROCESSED.
Existing active/completed enrollments are reviewed rather than overwritten. Unique
user/course enrollment prevents duplicates. A failure at any write rolls back all writes.
Chat join/create and durable student notification are in the same transaction; course
chat lock prevents duplicate SePay group creation. No XP/streak reward is attached to
purchases in existing logic; progress/certificates and access checks remain unchanged.

No outbound socket/network effect occurs inside retries. Persisted notifications are
available through existing reads; realtime delivery/recovery remains Step 04 work.

## Business outcome policy

RECEIVED means persisted but unfinished, never financially successful. SUCCESS requires
all fulfillment writes. PENDING_MANUAL_REVIEW includes unknown/missing codes, wrong
method, non-pending orders, expired orders, underpayment, overpayment, missing course,
existing enrollment, deleted coupon reference or unavailable coupon. IGNORED covers
outgoing transfers and untrusted recipient/subaccounts. No partial aggregation/refund.
Terminal records cannot be reset by duplicate delivery or normal retries.

## Coupon strategy and limits

Unpaid orders reserve no usage. A conditional update checks active/date/course rules
and used < limit in the fulfillment transaction. Losing the last slot preserves the
payment in manual review at its original total. No reservation table or expiry worker.
The existing manual/free increment now uses a parameterized conditional SQL update
in the shared coupon repository, checking used + amount <= limit. This narrow shared
dependency change is required by Module E's explicit coupon concurrency requirement;
successful manual/free responses remain unchanged, while exhausted redemptions fail
with 400 and roll back. Mixed legacy/SePay concurrency is tested against PostgreSQL.
Legacy creation now repeats pending/completed eligibility inside the same purchase
lock/serializable transaction, preventing cross-path duplicate active orders. Manual
status mutation rejects SePay orders after existing ownership checks; historical null
and MANUAL_BANK_TRANSFER orders retain their approval path. This prevents bypassing
the new account/amount/expiry checks through the existing status endpoint.

## Authentication and inbox lifecycle

HMAC accepts original Buffer bytes, sha256= plus exactly 64 hex digits, an integer Unix
timestamp within ±300 seconds, and a nonempty secret. timingSafeEqual uses equal-size
decoded digests. Clock injection enables deterministic tests. Never reconstruct JSON.
authenticateSepayPayment returns an opaque runtime capability backed by a private
WeakMap of copied raw bytes. Plain TypeScript objects cannot authorize processing.
Future ingress must supply the configured secret; there is no HTTP integration yet.

Authenticated ingestion inserts once by providerTransactionId; duplicate delivery
never resets state or payload. Single-call processing claims RECEIVED/due FAILED or
stale PROCESSING events (two-minute lease), increments attemptCount, and fences all
terminal/failure updates by that attempt. Claims and their metadata read are atomic.
Claimed inbox payload must match authenticated bytes' JSON data. Business mismatches
record a terminal financial outcome and PROCESSED inbox; internal errors leave FAILED
with sanitized lastError and bounded exponential nextRetryAt. No polling worker.
processStoredSepayEvent accepts only a provider transaction ID, loads the trusted
authenticated-ingestion inbox row and claims it. Retries survive process restart
without needing the original request Buffer or recreating a signature. Database
write access is privileged; low-level repository insertion is not an HTTP boundary.

## Error handling

P2002 is retried only as a whole transaction; P2003 and other Prisma errors pass through
mapPrismaError, then expose a generic safe message and status/code without table/SQL
details. No raw errors or secrets go into inbox metadata. Service domain errors are
internal; future controllers must map them to the established HTTP envelope.
