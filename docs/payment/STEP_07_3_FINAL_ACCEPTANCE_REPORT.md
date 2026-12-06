# STEP 07.3 — Final payment acceptance

Date: 2026-11-18 (Asia/Saigon). Scope ends after STEP 07.3.

## 1. Executive summary

ACCEPTED FOR LOCAL GRADUATION DEMO. Backend/frontend/security gates pass in reviewed
local scope, including an isolated real browser/API/worker/database settlement scenario.
LIVE SEPAY TEST MODE END-TO-END VERIFIED is **not** awarded: independent provider
delivery provenance and contemporaneous completed-browser evidence are unavailable.
Production is NOT READY. These are separate decisions.

## 2. Scope

Audit existing STEP 03–07.2 architecture, financial matching, authorization, TypeScript,
UI/responsiveness/recovery and demo operation. Minimal fixes only. No new settlement
architecture, dependencies, migration, credential edit, transfer, provider simulation
or deployment. Existing unrelated dirty DATA_02/AI/schema work preserved.

## 3. Source audit

Reviewed both AGENTS, phase reports, mirrored API contracts, Express router/raw parser,
auth/DTO/controller/service/repository, durable worker and Prisma constraints, frontend
checkout/instructions/status/enrollment/learning paths. Baseline diff and source hashes
recorded in logs. Single existing Prisma singleton and domain service layers retained.

## 4. Backend changes

Typed thirteen single-segment controller parameters; removed one unused invalid import
and unreachable category legacy-field branch. Added canonical local/LAN CORS validation
and payment/lesson no-store. Fixed paid chapter-list content disclosure with persisted
actor/role/entitlement checks and public-schema redaction. Reused the same guard for
paid detail/AI reads. ACTIVE and COMPLETED enrollment stay entitled; canceled denied.

## 5. Frontend changes

Chapter reads send the existing current JWT and no-store, supporting the fixed backend
resource guard. Added one meaningful service regression and acceptance harnesses.
Payment UI design/contract/authority unchanged; success remains backend-confirmed.

## 6. Security findings

Critical paid syllabus content/playback leak FIXED. Medium CORS lookalike admission and
missing explicit payment-response cache prohibition FIXED. No outstanding critical
payment acceptance defect identified in reviewed paths. Payment JWT roles are checked
against persisted active actors; webhook API Key stays separate from optional API v2.
Previously exposed credentials require owner rotation. See security audit threat matrix.

## 7. TypeScript cleanup

Source compiler before: exit 2, 16 diagnostics. After: exit 0, **zero diagnostics**.
Diagnostic-inclusive compiler also exit 0. No suppressions, broad any, strict-setting
relaxation or schema change used. Affected HTTP behavior tested; exact original list
and failed diagnostic-script attempt retained in the TypeScript fix report/logs.

## 8. Payment integration

Normal development backend 3002: actual login 200, fresh checkout 201/reuse 200, exact
instructions 200/no-store, real VietQR image loaded, five status polls and hard refresh
restoring original amount/code/recipient/QR/expiry with no extra checkout POST. No early
enrollment. Fresh pending fixture Order: 64670e90-3260-4b6f-b5bc-a64624eba70e at test time.

Isolated real Express/worker/Postgres + built frontend/Edge: duplicate localhost synthetic
receipt produces SUCCESS/COMPLETED/paidAt/ACTIVE once, real UI success, stopped polls,
completed F5, paid TEXT lesson access and completed Order history. Responses are actual
backend responses; CDP redirects local API transport to the isolated ephemeral server.
This proves local integration, not SePay provider origin or actual bank settlement.

## 9. Provider evidence

Read-only development audit found:

| Retained transaction ID | Amount VND | Ledger | Order / enrollment |
| --- | --- | --- | --- |
| 51287 | 399000 | SUCCESS | COMPLETED / ACTIVE |
| 50766 | 549000 | SUCCESS | COMPLETED / ACTIVE |
| 50762 | 649000 | SUCCESS | COMPLETED / ACTIVE |
| 50761 | 199000 | SUCCESS | COMPLETED / ACTIVE |
| 50760 | 599000 | PENDING_MANUAL_REVIEW | Already COMPLETED / ACTIVE from 50758 |
| 50758 | 599000 | SUCCESS | COMPLETED / ACTIVE |
| 50747 | 249000 | SUCCESS | COMPLETED / ACTIVE |

Inbox records are PROCESSED; code/amount/current configured recipient and incoming
direction correlate. The initial audit saw six ledger rows/five correlated deliveries.
Final read-only refresh also found 51287, making seven rows and six matching public
ngrok HTTP 200 deliveries (51287/50766/62/61/60/58). No authenticated provider request
was initiated by this acceptance work. Final UTC timestamps/paidAt/order IDs
are in STEP_07_3_retained_evidence_FINAL.log. Provider ID 50766, for example, was received
2026-11-17T15:09:03.934Z and paidAt is 15:09:04.928Z.

This is retained internal financial and public ingress evidence, **not independent
provider attribution**. Provider-owned dashboard delivery record/mode and corresponding
completed browser capture were not available. Public missing-key check returned 401,
no-store and no inbox insertion. No authenticated external simulation/resend was sent.
SePay provider acceptance: BLOCKED / NOT VERIFIED.

## 10. Frontend UI acceptance

Actual rendered Edge checks at 1440/1024/768/375/320 pass. Seventeen clearly synthetic
screenshots cover pending, completed/F5, rejected, expired, manual review/dark mobile,
loading, offline/network/QR failure and 401/403/404 privacy. Visual inspection confirms
readable hierarchy, mobile stacking and no horizontal clipping. Real current QR image
loaded in the separate actual-backend test. Physical bank-app scan and comprehensive
screen-reader/contrast certification NOT TESTED.

## 11. Financial integrity

Existing exact recipient/amount/direction/code matching, durable ACK, unique identities,
serializable settlement and idempotent fulfillment retained. Regressions cover rollback,
coupon races, concurrent receipts/workers, expiry during lock wait, retry exhaustion and
stale-claim restart. Read-only requests and exact cleanup preserve snapshots. No manual
financial-record edit or development-history deletion to manufacture success.

## 12. Regression results

Backend: 190 established cases (44 core + 53 webhook + 52 reliability + 29 Order + 12
instructions), all passed; eight new acceptance groups passed; one full local browser
scenario passed, including final history extension. Prisma validate/status exit 0,
17 applied migrations, no new migration. Both TypeScript compilers exit 0.

Frontend: 119 tests passed; TypeScript exit 0; lint exit 0 with 46 warnings; production
build exit 0. Instrumented final browser runs have no unexpected runtime exceptions.
Initial fixture/diagnostic/browser/E2E failures remain documented, not overwritten as
successful attempts. See backend/frontend test reports for exact commands and logs.

## 13. Unresolved risks

Independent provider proof unavailable; owner dashboard Test Mode not machine-verified;
previously exposed active credentials need rotation; 46 lint warnings; initial generic
visual-browser exception not reproducible (cause unconfirmed); broader platform security,
accessibility and browser matrix outside scope. Optional reconciliation token absent,
so live API v2 transport was not verified. Legacy category _destroy remains stripped
as before; normalized isDestroyed works. Existing nonpayment worktree changes remain.

## 14. Production readiness assessment

NOT READY. Production bank recipient/credentials, permitted public origins, deployed
HTTPS, provider mode, operational monitoring/alerts, backup/restore/rollback and owner
credential rotation require environment-specific verification. No production claim or
automatic deployment follows this local acceptance.

## 15. Demo readiness assessment

READY for the local graduation demo with documented evidence boundaries/fallback.
Owner must start fresh valid pending Orders and confirm dashboard Test Mode/account
before any explicitly owner-operated simulation. The retained fixture may expire.
Use the guide; show recorded/local synthetic evidence honestly if provider unavailable.

## 16. Final acceptance recommendation

| Acceptance Level | Decision | Observed basis |
| --- | --- | --- |
| Backend Functional Acceptance | PASS | 190 regressions, 8 groups, zero TS errors, Prisma checks |
| Frontend Functional Acceptance | PASS | 119 tests, type/lint/build, real Edge recovery and UI widths |
| Payment Security Acceptance | PASS | Scoped auth/matching/cache tests; confirmed vulnerabilities fixed |
| Local End-to-End Acceptance | PASS | Real local browser/API/worker/DB success, refresh, learning/history; synthetic local receipt |
| SePay Test Mode Provider Acceptance | BLOCKED | Independent delivery provenance + completed browser evidence absent |
| Graduation Demo Readiness | READY | Repeatable local/demo guide and explicitly labeled fallback |
| Production Readiness | NOT READY | Environment/provider/operations checks and rotation outstanding |

Stop after STEP 07.3. No next phase, deployment, real transfer or external simulation.
