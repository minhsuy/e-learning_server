# STEP 07.3 — Security audit

Date: 2026-11-18 (Asia/Saigon). Pre-implementation scope record.

Audit current payment route/middleware/controller/service/repository/schema/worker,
frontend authority/polling/recovery, existing STEP 03–07.2 reports/contracts and isolated
runner. Extensive pre-existing worktree changes, including DATA_02/schema/AI work, are
outside this task and must remain untouched.

Confirmed baseline compiler result: FAIL, exit 2, exactly the 16 prior diagnostics.
Planned minimal fixes: typed single-segment Express Request parameters in six controller
files; remove unused non-exported repository-helper import from comment controller;
use category model's normalized deletion field rather than non-existent `_destroy`.
Validate affected module behavior as well as all payment/Order regressions.

Security findings to verify/fix: substring CORS allowlist can accept lookalike hosts;
only instructions currently sets no-store, leaving status/admin/payment error responses
without an explicit no-store policy. Keep financial matching, API Key auth, durable
ACK, serializable settlement and exact-ID worker claims unchanged.

All mutation tests will use the established separate test DB/runner. Retained provider
history is read-only. No simulation/resend, money transfer, credential rotation or
deployment is authorized. Provider provenance must be separately substantiated; local
rows alone do not establish a provider delivery. Final results will follow below.

## Final findings and disposition

| Severity | Finding | Disposition and evidence |
| --- | --- | --- |
| CRITICAL | Public chapter lesson list returned full paid text/video fields and generated playback without checking enrollment | FIXED: optional authentication, persisted ACTIVE actor/role, per-course entitlement, public-schema redaction before formatting. Unpaid/anonymous receive metadata and playback:null; content/videoUrl/transcripts/summary/bunnyVideoId withheld. Paid detail and AI reads use the same persisted privilege check. Acceptance group 08 covers unpaid, forged ADMIN, paid, COMPLETED enrollment, canceled enrollment and demo compatibility. |
| MEDIUM | CORS substring matching admitted lookalike local/LAN hostnames | FIXED: parse canonical HTTP(S) origin, compare exact localhost/loopback or valid 192.168 IPv4 hostname. Lookalike/malformed origins rejected in actual HTTP tests. |
| MEDIUM | Status/admin/error payment responses lacked explicit cache prohibition | FIXED: router-wide no-store before authentication and validation. Lesson reads also no-store. Missing credentials and authorization failures covered. |
| Operational | Credentials previously pasted in chat may remain active | OWNER ACTION: rotate any still-active exposed inbound key and optional SePay API v2 tokens; update privately and retest. No rotation/revocation performed. |
| Evidence limitation | Local ingress/ledger rows do not independently establish provider origin or contemporaneous browser success | SePay provider acceptance BLOCKED. Obtain dashboard delivery record and correlated live browser evidence from an owner-authorized fresh Test Mode run. |

No known critical payment acceptance defect remains in the reviewed paths after these fixes.
This is a scoped source/HTTP/browser audit, not a certification of every platform endpoint.

## Architecture and financial boundaries

Course detail/checkout calls the existing payment controller, validated DTO and
createSepayOrderService. Backend price/coupon rules and unique DH + eight-digit codes
produce/reuse a persisted PENDING SePay Order. Instructions derive the original
recipient/amount/code/expiry; GET does not settle, extend expiry or recreate checkout.
Manual and zero-value Order paths remain separate.

The webhook raw-body route precedes the application's general JSON parser. Existing
API Key authentication uses timing-safe comparison; missing/wrong/malformed headers
fail before trusted inbox insertion. JSON size/content/method limits remain. A 200 ACK
means the existing durable inbox boundary was reached, not that payment is settled.
The durable worker claims/retries existing events, then matches direction, exact
recipient, code, exact VND amount and payable Order deadline. Unknown codes, outgoing,
wrong recipient, under/overpayment and late receipts cannot grant automatic access.
Review outcomes stay auditable; they do not loosen matching.

Existing serializable Prisma settlement/retry boundaries and unique provider identity
constraints bind ledger SUCCESS, Order COMPLETED/paidAt, Enrollment and fulfillment
side effects. Competing events, coupon capacity, worker recovery and transaction
disconnect/rollback tests pass. Distinct receipts against an already paid Order are
reviewed rather than counted as another sale. No financial processing/ACK policy or
schema was changed by 07.3.

## Endpoint authorization matrix

| Route | Anonymous/invalid/expired JWT | Student | Persisted ADMIN | Safety |
| --- | --- | --- | --- | --- |
| POST /api/payments/checkout | 401 | Active eligible student, backend-priced DTO only | Existing role policy | Invalid/inactive rejected; no client amount or entitlement grant |
| GET /api/payments/orders/:orderId/status | 401 | Own Order only; other owner 403 | Permitted by persisted role | Malformed UUID 400, unknown 404; no recipient/ledger payload |
| GET /api/payments/orders/:orderId/instructions | 401 | Own Order only; other owner 403 | Permitted by persisted role | Pending eligible only; terminal/expired instructions null; no expiry mutation |
| POST /api/payments/sepay/webhook | API Key required, not JWT | Cannot use JWT as key | Cannot use ADMIN JWT as key | Missing/wrong/malformed key 401; durable inbox + worker authority |
| GET /api/payments/admin/reconciliation | 401 | 403, including forged role claim | Read-only bounded audit | No automatic repair/backfill; external transport is mocked in tests |
| GET /api/payments/admin/diagnostics | 401 | 403, including forged role claim | Read-only sanitized diagnostics | Process-local latency scope disclosed |

Inactive actors are rejected. A correctly signed JWT claiming ADMIN for a persisted
student is insufficient. Pending/completed/expired/manual-review and missing/malformed
Order cases are covered by the established instructions/security suites and the eight
new acceptance groups. Financial snapshots prove read-only endpoints do not mutate
orders/enrollments/inbox/ledger. All payment responses have no-store.

Paid lesson lists remain HTTP 200 public syllabus endpoints, with study fields only
for a persisted active admin, owning teacher, or eligible student with ACTIVE or
COMPLETED Enrollment. CANCELED is denied. Demo behavior is preserved. Frontend now
sends its existing JWT to chapter reads. Shared contract changes are mirrored in both
api/payment/LESSON_ACCESS_SECURITY.md copies; payment request/response bodies unchanged.

## Configuration and secrets checklist

- PASS: only .env.example tracked in each repo; local environment/credential files ignored.
- PASS: configured inbound/reconciliation/JWT secret values scanned against built browser
  JS, reports, logs, API docs and environment examples; no matches in final audit log.
  Final scan inspected 586 files (STEP_07_3_retained_evidence_FINAL.log).
  This exact-value scan does not prove absence of every unknown historical credential.
- PASS: webhook key and optional reconciliation API token remain separate. Optional
  API v2 token is absent in the inspected local runtime; diagnostics report NOT_CONFIGURED.
- PASS: sanitized HTTP errors/structured payment diagnostics; no raw Authorization,
  JWT, provider body, account number or key copied into these reports.
- PASS: local/LAN CORS tightened; no-Origin server/webhook calls remain supported.
- NOT TESTED: production origins/credentials/recipient, public deployed HTTPS, monitoring,
  alerting, backups/rollback and provider account mode. Current NODE_ENV is not production.
  No explicit runtime Test Mode flag proves dashboard mode; do not infer it from account data.

Security tests ran in the dedicated local test database. Original development provider
records were read-only; only normal fresh pending checkout fixtures were created there.
No authenticated external provider request, transfer, deploy, destructive reset or .env
edit was performed. See backend test report for logs and failed-attempt history.
