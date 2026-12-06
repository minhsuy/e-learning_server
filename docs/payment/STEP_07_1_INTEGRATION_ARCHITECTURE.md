# STEP 07.1 — Integration architecture and audited assumptions

Date: 2026-11-17 (Asia/Saigon). Scope ends at STEP 07.1.

## Topology and evidence boundary

Both repositories are available and writable here: `D:\e-learning-project\e-learning`
(Next.js) and `D:\e-learning-project\e-learning_server` (Express/Prisma).
Observed backend port: 3002. Built frontend started on 3000 for this verification.
PostgreSQL is local, database `tmdemy`; 17 migrations are applied. No active ngrok
listener/inspection API was found. No connected SePay Dashboard session is available.

```mermaid
sequenceDiagram
  participant B as Browser / Next.js :3000
  participant A as Express :3002
  participant D as PostgreSQL
  participant S as SePay Test Mode
  participant W as Payment worker
  B->>A: POST /api/users/login; GET /api/users/me
  B->>A: POST /api/payments/checkout {courseId, couponCode?}
  A->>D: Serializable purchase lock; calculate price; create/reuse Order
  A-->>B: Order + paymentCode + amount + VietQR URL + expiresAt
  B->>B: Render QR/countdown; retain in-memory checkout handoff
  Note over B,S: Owner approval and actual HTTPS tunnel required
  S->>A: POST /api/payments/sepay/webhook (API Key)
  A->>D: Persist unique provider ID + validated payload in inbox
  A-->>S: HTTP 200 {success:true} after durable ingestion
  W->>D: Discover/claim eligible event with attempt fencing
  W->>D: Atomic ledger + Order + entitlement + business effects
  B->>A: GET /api/payments/orders/:orderId/status
  A-->>B: persisted paymentState + courseAccessGranted
  B->>A: Refresh /api/enrollments/my after confirmed access
  B->>B: Stop pending polling; offer /learn/:slug
```

The diagram describes the implemented design, including provider steps that remain
BLOCKED in this run. It is not a claim that every arrow was executed end to end.

## Assumptions recorded before execution

- Current code/docs are authoritative; prior 178 backend/83 frontend results are
  historical. New logs record actual reruns.
- Owner's previous STEP 06.3 identifies the configured recipient as an MB Test Mode
  **base account**. Local checks establish BIN `970422`, valid recipient/name,
  prefix `DH`, and 30-minute expiry; Dashboard identity remains OWNER VERIFICATION REQUIRED.
- Checkout has no independent sandbox toggle and makes no SePay transaction request.
  QR generation alone cannot establish that a recipient is a Test Mode account.
- Inbound `SEPAY_API_KEY` is separate from optional outbound
  `SEPAY_RECONCILIATION_API_TOKEN`; the latter is absent and unnecessary here.
- Fixtures use generated local users/course, never an existing student's Order.
  No provider simulation/redelivery is authorized automatically by this task.
- Regression fixtures require the normal worker stopped, per STEP 05 run guide.
  Worker recovery is verified by isolated exact-ID workers, not invented provider evidence.
- Existing provider/history rows must remain. At first inspection there was one
  completed SePay Order and one inbox/ledger pair; provenance is not inferred.

## Checkout, QR and authorization

`createApp` mounts `/api/payments` before the legacy JSON parser. Checkout uses the
existing JWT middleware, strict course UUID/coupon input and service-calculated
whole-VND totals. Serializable purchase locks protect reuse and creation. A paid
purchase returns PENDING/SEPAY_BANK_TRANSFER; code and expiry are persisted. No paid
entitlement exists before settlement. Free/manual flows retain existing rules.

VietQR is built on the backend with validated BIN/base account/template and the
stored total/code. The browser receives payment instructions, never webhook keys.
The actual browser loaded the resulting image during this run.

## Ingestion, worker and settlement

The exact public path is **POST `/api/payments/sepay/webhook`**. API Key validation
runs before raw JSON parsing; the controller authenticates again through the trusted
service capability, validates payload and persists the inbox before acknowledging.
Missing/invalid credentials cannot create trusted inbox rows. Unique numeric BIGINT
provider IDs deduplicate delivery. SePay v2 UUIDs are not converted into these IDs.

Worker defaults: enabled, 1000 ms interval, batch 20, concurrency 2, maximum 8 attempts.
Startup sweeps discover RECEIVED, due FAILED and stale PROCESSING events. Claims
expire after two minutes and attemptCount fences old processors. Errors use durable
backoff and bounded attempts. Global worker startup is in `src/index.ts`; isolated
tests use the same implementation with exact provider-ID restrictions.

Settlement requires incoming direction, exact configured account (and compatible
subAccount), parsed paymentCode, pending payable unexpired Order, exact amount,
available course/enrollment and eligible coupon. The transaction commits SUCCESS,
Order COMPLETED/paidAt, ACTIVE enrollment, sold +1, optional coupon usage, student
notification and course-chat membership together. It adds no new XP/streak behavior.
Unknown/late/mismatched payments are retained for review or ignored by existing rules.
Inbox PROCESSED alone does not establish financial SUCCESS.

## Frontend polling and observed contract gaps

The API client defaults to `http://localhost:3002`, uses Bearer access JWT and the
existing refresh-token mechanism. Payment status requests use `cache: no-store`.
Polling runs every 2.5 seconds, with one request at a time, 12-second request timeout,
bounded retry/backoff and 30-minute automatic waiting. Non-pending states stop automatic
polling. Access requires confirmed completion and `courseAccessGranted`, followed by
enrollment refresh and learning navigation. These post-settlement behaviors are only
fixture/unit verified until actual provider delivery occurs.

The legacy `/api/orders/my` projection omits `paymentMethod`. Course Detail previously
treated an existing SePay pending purchase as manual and hid its payment link. The
targeted frontend fix queries the existing owner-authorized status API only when that
metadata is absent. Backend routes/contracts remain unchanged.

Hard refresh restores status and an order summary, but checkout instructions live
only in memory and the status endpoint has no QR/amount/recipient projection. The
documented QR restoration gap remains; no new API was introduced.

## Trust boundaries

Browser totals, client success state, QR display and webhook ACK cannot authorize
financial fulfillment. API Key authentication authorizes trusted ingestion; database
matching and atomic settlement authorize entitlement. Student status is owner/admin
restricted; admin diagnostics require persisted ACTIVE/ADMIN, not a JWT role claim.
The HTTPS tunnel exposes the same route without replacing authentication. SePay
Dashboard settings and actual provider delivery require owner evidence.
