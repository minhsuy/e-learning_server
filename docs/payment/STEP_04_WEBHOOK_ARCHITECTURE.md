# STEP 04 — Webhook architecture

Date: 2026-11-16. Scope: API Key ingress, checkout/status HTTP adapters and a
PostgreSQL-backed runner around the existing STEP 03 financial transaction.
Owner's STEP 04 request authorizes this work; STEP 05/frontend/deployment are excluded.

## Pre-implementation audit and intended changes

Reviewed AGENTS.md, payment STEP 01–03 design/implementation/test/run documents,
sepay-guide.md, API draft, Prisma models/singleton/migrations, existing payment/order
services and functional repositories, Express startup/route registry, JWT/validation/
error middleware, Order/Enrollment endpoints and notification/Socket.IO lifecycle.
The existing app parses JSON globally before routes and has no payment HTTP route.
Existing STEP 03 opaque capabilities validate HMAC only; the inbox primitive otherwise
supports restart-safe processing but has no scheduler or finite terminal retry policy.
Measured TypeScript baseline: 16 existing errors, as recorded in STEP 03.

Reuse payment.model.ts, createOrderInputSchema, order model status fields, UUID
validators, JWT authentication, existing error envelopes and functional repositories.
Extend the same private capability store with an API Key factory that checks the
server's SEPAY_API_KEY itself. Do not expose an unauthenticated capability factory.
Keep controllers limited to HTTP adaptation and database access in repositories.

Implement three new routes under /api/payments: POST /sepay/webhook, POST /checkout,
GET /orders/:orderId/status. No existing route conflicts. Extract createApp for testing
the actual routing/parser chain without starting Telegram, cron jobs or external APIs.
Mount payment router before the existing global JSON parser; other routes retain
their existing parser and registrations. Add only route-specific parsing/error handling.
Worker starts alongside the HTTP server and drains on shutdown.

## Authentication and ingress sequence

Active mode is API Key, explicitly selected by the owner. Exactly one Authorization
header with scheme Apikey and a nonempty ASCII token is required. Reject comma-joined,
duplicate, empty and malformed values. Compare equal-length UTF-8 Buffers with
crypto.timingSafeEqual. Missing/invalid server configuration fails closed with sanitized
503; bad client credentials return 401. Never log headers or credential values.

Authenticate before parsing, enforce application/json and 64 KiB uncompressed body,
then call the credential-validating capability factory with original Buffer bytes.
Existing Zod payload rules reject invalid IDs/fields; safe numeric IDs and quoted
positive signed-BIGINT IDs are supported. Unsafe numeric JSON IDs are rejected rather
than guessed after JSON.parse precision loss. Persist authenticated inbox event using
STEP 03 transaction logic. Respond exactly 200 {"success":true} after commit only.
Database failure produces sanitized 503. No financial fulfillment runs in the request.
An ingress watchdog returns 503 after ten seconds if persistence stalls, before the
provider's 30-second limit. It never reports success on a timeout. An underlying SQL
commit may finish later; unique IDs and normal worker recovery make redelivery safe.
Duplicate delivery acknowledges the previously accepted inbox row without resetting
payload, claim, outcome or terminal status.

Official references checked for this task:
- https://developer.sepay.vn/vi/sepay-webhooks/xac-thuc
- https://developer.sepay.vn/vi/sepay-webhooks/tich-hop-webhook

API Key authenticates the sender's shared credential, not a signature over body bytes;
HTTPS is required when exposing this endpoint. HMAC remains independently available.
SEPAY_API_KEY is the inbound webhook key configured on the dashboard, not necessarily
the separate REST/BankHub API credential. No live provider call is required.

## Durable execution, retries and recovery

Discover bounded batches of RECEIVED, due FAILED and stale PROCESSING events.
Reuse STEP 03 atomic claim, attemptCount fencing, unique transaction IDs and
SERIALIZABLE settlement. Each instance has a non-overlapping polling loop and a
configured concurrency limit. Across instances, claims and financial transactions
coordinate in PostgreSQL. Startup runs a sweep immediately, including events accepted
before a crash. Timers are cleared on stop and in-flight operations are awaited.

Default polling: 1000 ms; batch: 20; concurrency: 2; maximum processing attempts: 8.
Failed processing uses existing exponential backoff capped at one hour. At the budget,
FAILED.nextRetryAt becomes null and requires an authorized operator's targeted retry;
stale exhausted claims are terminalized without another fulfillment attempt. Preserve
monotonic attemptCount on manual retry to avoid stale-worker fencing collisions.
Business mismatches commit PROCESSED with a financial review/ignored outcome and are
never scheduled for endless retries. Discovery errors are safely logged and retried
on the next sweep; no event is acknowledged on an uncommitted ingestion failure.

## Student API and side effects

Checkout takes only courseId/couponCode, derives identity from the existing JWT and
calls STEP 03 createSepayOrderService. Client prices/recipients are rejected. Existing
manual/free Order HTTP contracts remain unchanged. Status is read-only and checks
an active database actor, owner or ADMIN role, before returning public order state.
Read order, financial summary and enrollment in a consistent transaction; course
access depends on committed active enrollment and course availability. Expose a
user-visible manual_review/expired state separately from inbox delivery metadata.

Chat membership and durable notifications remain part of STEP 03's financial unit.
No network emission is added inside transaction retries. Frontend may poll status
after checkout; it must never infer fulfillment from QR display or webhook receipt.

Detailed implementation, actual test evidence and remaining verification limits are
recorded in the accompanying STEP_04_IMPLEMENTATION_REPORT and STEP_04_TEST_REPORT.
