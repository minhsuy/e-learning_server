# STEP 08.0 — Gap register and reuse decisions

2026-11-18, Asia/Saigon. Source and verification details are in the
[inventory](STEP_08_0_API_INVENTORY.md) and
[financial audit](STEP_08_0_FINANCIAL_ANALYTICS_AUDIT.md).

## Capability decisions

| Capability | Existing implementation | Gap / evidence | Classification | Action / priority |
| --- | --- | --- | --- | --- |
| Admin overview | dashboard/summary and statistics/financial already mounted and consumed | Method/time-basis metadata absent, conversion includes free/legacy attempts | IMPLEMENTED_NEEDS_EXTENSION | Reuse; P1 semantics, P2 visualization |
| Admin timeline | financial.revenueByMonth parameterized SQL | Created-time sparse monthly buckets only; exact ISO end handling bug | IMPLEMENTED_NEEDS_FIX | Extend existing endpoint, P1 |
| Admin top-selling courses | Teacher per-author courses ranking exists | No platform-wide completed-sale grouping; enrollment count is not paid sales | MISSING Admin scope | Shared grouped sales aggregation after semantics approval, P2 |
| Admin revenue by Teacher | Author-scoped individual stats exist | No platform-wide teacher grouping or orphan bucket | MISSING grouping | One narrowly justified grouped-sales API, P2 |
| Paginated sales Orders | GET /api/orders with author filtering, search, status, pagination | Missing payment columns/date/method filters; teacher course scope truncated; unsafe sortBy | IMPLEMENTED_NEEDS_FIX | Extend list, P1 |
| Detailed sales/payment inspection | ORDER_DETAIL_SELECT, findOrderById; status/instructions owner/admin reads | No general sales-detail HTTP route, no teacher-authorized sanitized ledger summary | MISSING narrow API | GET /api/orders/:id proposal only; P2 |
| Reconciliation | Existing persisted-ADMIN bounded read-only endpoint | No Frontend screen; external ID correlation intentionally limited | IMPLEMENTED_NEEDS_EXTENSION | Consume existing endpoint, P2; no repair/backfill |
| Diagnostics | Existing persisted-ADMIN endpoint | No Frontend integration; process-local ingestion latency cannot be treated as durable history | IMPLEMENTED_NEEDS_EXTENSION | Consume existing endpoint, P2 |
| Teacher overview/revenue | Implemented, default calls pass READ ONLY queries | CreatedAt attribution, free/unknown method mixed, date ranges 8/31days | IMPLEMENTED_NEEDS_FIX | Reuse and correct semantics, P1 |
| Teacher course ranking | Implemented and consumed | Valid approved filter fails actual SQL enum cast | IMPLEMENTED_NEEDS_FIX | Minimal mapped-enum fix first, P1 |
| Teacher enrollment/learning stats | Implemented; defaults pass READ ONLY | Cohort/time inconsistencies; custom enrollment service not reachable via validator; enrollment API not used by dashboard | IMPLEMENTED_NEEDS_FIX | Reuse; align query/labels, P2 |
| Teacher course performance | Implemented and consumed; owner call passes READ ONLY | Ownership check occurs after expensive aggregation; no payment breakdown | IMPLEMENTED_NEEDS_EXTENSION | Authorize first, extend existing snapshot, P2 |
| Teacher sales detail/method split | Sales list/modal already exists | Omitted payment metadata; no method split or authorized detail fetch | IMPLEMENTED_NEEDS_EXTENSION | Do not build another sales list; P1 DTO/P2 detail |
| CSV | No mounted export, no wired Admin Order CSV action found | No complete filter-consistent bounded export | MISSING | Defer to 08.4, P3 |
| SePay atomic settlement | Unique IDs, locks, conditional update, transaction+fulfillment preserved | Independent provider delivery attribution remains NOT_VERIFIED in retained acceptance evidence | IMPLEMENTED_AND_VERIFIED locally | Reuse unchanged; do not reopen settlement |
| Legacy manual lifecycle | Same-state guard + teacher ownership + transaction for individual effects | Reset/concurrent approval can repeat fulfillment; removal can erase unlinked financial Orders | IMPLEMENTED_NEEDS_FIX | Safety before new analytics, P1 |
| Refund / commission / payouts | No implemented finance workflow found | No reversal ledger, no provider refund evidence, no payout accounting | MISSING and OUT OF SCOPE | Do not build in STEP08 |

P1 = address before shipping additional financial administration; P2 = subsequent
scoped extension; P3 = later convenience. No P0 SePay compromise was confirmed.

## Defect register

| ID | Severity / priority | Precise finding and evidence | Impact / recommended approval scope |
| --- | --- | --- | --- |
| G01 | HIGH / P1 | TeacherCoursesStats raw SQL casts Prisma `APPROVED` to a DB enum whose mapped value is `approved`; real READ ONLY execution returned P2010/22P02 | Valid filter fails; fix enum-label conversion, test all three filters |
| G02 | HIGH / P1 | Legacy update reads Order outside transaction and accepts PENDING; actual-source in-memory probes confirm completed→pending→completed effects and two concurrent approval effects | Inflated sold/coupon usage, progress reset, unstable revenue. Agree allowed transition matrix and atomic guard; preserve SePay denial |
| G03 | HIGH / P1 | removeStudentFromCourseService deletes all Orders for user/course; source probe captures unrestricted predicate | Unlinked manual/free history can vanish. Linked SePay protected by live FK RESTRICT, but entitlement removal then rolls back. Separate financial records from revocation |
| G04 | MEDIUM / P1 | ORDER_DETAIL_SELECT/PUBLIC_SELECT omit paymentMethod/paymentCode/paidAt/expiresAt; Admin/Teacher modals use these rows | Cannot distinguish manual approval from automated SePay; expose additive metadata and disable inappropriate UI actions |
| G05 | HIGH reporting correctness / P1 | All timed revenue sums bucket COMPLETED by createdAt, not payment completion | Wrong payment-day interpretation. Approve explicitly labeled recognizedAt policy and null-paidAt legacy cohort |
| G06 | MEDIUM / P1 | Teacher7/30day source probes yield8/31days; Admin ISO exact endDate advanced1day | Inconsistent ranges and timestamp overreach; central date policy, strict calendar validity, bounded spans |
| G07 | MEDIUM / P1 | Teacher Order service requests1000 courses; repository clamps100; UI fetches100 Orders and client-filters/pages | Incomplete sales data, misleading totals. Relational author scope and real server filters/page totals |
| G08 | MEDIUM / P2 | Teacher financial queries exclude soft-destroyed courses while Admin financial query does not; physical pending-course delete nulls Order.courseId | Historical totals diverge; approve history visibility/attribution without deleting records |
| G09 | MEDIUM / P2 | Enrollment summary/recent are all-time while timeline is range; timeline lacks isDestroyed; learning quiz SQL lacks it too | Metrics use different populations; label/align cohorts |
| G10 | MEDIUM / P1 for new reads | Legacy role middleware only trusts JWT claims; no ACTIVE database verification | Demoted/inactive token behavior differs from payment APIs. New financial reads should reuse persisted actor checks; existing-route changes need explicit approval/tests |
| G11 | MEDIUM / P2 | `/orders/my` and enrollment-course query pagination lack validation; management sortBy accepts any field | Unbounded reads/500s; whitelist bounded transport inputs |
| G12 | MEDIUM / P2 | Decimal aggregates serialized Number / SQL float; free orders included in AOV; over-discount nominal value may exceed amount | Need precise metric definitions/safe serialization; avoid reporting raw bank receipt sums as course revenue |
| G13 | MEDIUM / P2 | Coupon hard delete SET NULLs reference; pending discounted SePay then fails COUPON_REFERENCE_LOST | Operational interruption, historical coupon attribution lost; agree archive/delete guard policy |
| G14 | LOW / P2 | Course performance computes full foreign snapshot before service denial | Response is denied, but costly unauthorized work; precheck ownership |
| G15 | LOW / audit documentation | Handbook/order comments claim rejected Orders hard-delete; current normal rejection preserves records; payment route table omits instructions; stale STEP06 status text | Inventory records actual code. Corrected only verified payment-doc inaccuracies; broader handbook/Frontend documentation edits deferred |

## Dangerous-operation conclusions

Verified SePay Orders cannot be completed/rejected/reset through the current legacy
PUT path: normal and orphan branches block the method before writes. A linked financial
transaction prevents Order deletion through FK RESTRICT, confirmed in actual database
catalog. The remove-student service is still unsafe as a generic finance design: it
requests deletion of **all** matching purchase Orders and relies on database failure
instead of a clear entitlement policy.

No actual destructive or financial call was made to demonstrate these findings.
Exact safe in-memory reproductions, HTTP entry-point equivalents and severity are in
the financial audit. Do not replay them on historical records.

## Reuse boundaries and unsupported assumptions

- Reuse `adminStatistic.*`, `teacherStatistic.*`, `order.*`, `payment*`, Zod models,
  singleton and existing transaction-aware repositories. No generic BaseRepository,
  new ORM, alternate financial state manager or new dependency is needed.
- Admin/Teacher dashboard/list/modal components exist. `/teacher/analytics` alone is
  a placeholder; it does not mean Teacher analytics backend is missing.
- GET /api/orders already is the Teacher sales list. Detail is a narrow gap; replacing
  the whole module would discard working scoping and pagination contracts.
- Payment status/instructions allow buyer or persisted ADMIN, not a course-author
  teacher. Do not broaden these student privacy contracts merely to reuse them in
  Teacher sales tooling.
- Reconciliation is not revenue reporting. Candidate v2 UUID correlation is not the
  numeric webhook identity or permission to settle financial state.
- Current schema and live database use RESTRICT, not SET NULL, for ledger→Order.
- TypeScript currently passes; carrying forward the old16-error excuse is incorrect.
- Provider-mode/key ownership and real external delivery were not newly verified.

## Decision gates

Approve STEP 08.1 safety fixes and reporting policy first. Approve the additive list
DTO and future new read APIs separately as described in the roadmap. No endpoints,
DTO behavior, schema, finances or Frontend files changed during this audit.
