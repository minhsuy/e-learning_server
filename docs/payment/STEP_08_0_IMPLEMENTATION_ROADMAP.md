# STEP 08.0 — Proposed STEP 08.1–08.4 implementation roadmap

2026-11-18, Asia/Saigon. **Proposal only; no API described as proposed below exists
until a later approved implementation and matching contract update.**

Dependencies:08.1 safety/decisions →08.2 Admin reporting/detail →08.3 Teacher reporting
and sales UX →08.4 export/performance/acceptance. No settlement rewrite, refund,
commission, payout, credential change or schema migration is authorized by this plan.

## Shared financial decisions to approve before implementation

1. Revenue is completed commercial Order sales after discount, not bank-account
   balance, profit, commission or payout. Incoming unmatched/review money stays separate.
2. Proposed recognizedAt: SePay paidAt, legacy completed null-paidAt rows use createdAt
   only when explicitly labeled estimated. Define whether owner wants fallback included.
3. Proposed business timezone: Asia/Ho_Chi_Minh, UTC storage; half-open [from,to)
   instants derived from local calendar bounds. Timestamp end values stay exact.
4. Retain historical revenue for soft-deleted courses and revoked enrollments. Missing
   course/teacher references go to explicit unattributed buckets, not silent exclusion.
5. Legacy non-SePay transition policy must be approved: proposed PENDING→COMPLETED or
   REJECTED, repeated identical state idempotent; COMPLETED→PENDING denied; a completed
   sale must not be financially reversed simply to remove access. Changing existing
   completed→rejected behavior is an intentional contract/business change requiring approval.
6. Preserve numeric existing DTO fields. Add method/time metadata and exact decimal-string
   amounts only as documented additive fields if needed; do not silently change types.

## STEP 08.1 — Commerce safety and repair of existing APIs (recommended next scope)

### Reuse

- Existing GET/PUT /api/orders; Order projections/mappers, `order.model.ts`.
- `runPaymentTransaction`, `lockPaymentKey`, existing conditional SePay completion
  pattern as a concurrency reference; do not route manual approvals through webhook code.
- Existing enrollment status enum/repository; `payment.model.ts` and persisted actor
  lookup conventions; existing six Teacher statistics endpoints.

### Exact functions/files to extend

| Target | Approved-work proposal |
| --- | --- |
| order.service.updateOrderStatusService | Move state/method/ownership re-read and transition check inside locked transaction. Use same purchase lock and expected-status update. Preserve all SePay rejections. Preserve existing enrollment progress when legitimately activating access. Apply approved transition matrix |
| order.repository.updateOrderStatus / updateOrderStatusWithDetails | Add a narrowly scoped conditional transition function or optional expected-state predicate. Reuse projections; return affected count/result. Do not use unconditional update for financial transitions |
| enrollment.service.removeStudentFromCourseService | Remove financial Order deletion. Apply approved CANCELED/revocation semantics with existing enrollment repository; preserve Orders/ledger/coupon history. Agree meaning of sold before changing counter behavior |
| enrollment.repository | Reuse composite userId/courseId lookup; extend status mutation only where missing, transaction-aware |
| order.repository.ORDER_DETAIL_SELECT and ORDER_PUBLIC_SELECT | Add existing schema fields paymentMethod/paymentCode/paidAt/expiresAt. No physical schema change |
| order.service.formatOrderResponse | Keep legacy aliases/number amounts; serialize paymentMethod consistently as lowercase enum or null, plus code/time metadata; do not invent method for null legacy rows |
| order.service.getOrdersService / repository findOrdersWithFilter/countOrdersWithFilter | Replace paginated teacher-course enumeration with relational `course.authorId=authenticatedTeacherId`; ensure list/count predicates match and sort includes stable id tie-break |
| order.middleware / order.route | Whitelist sortBy createdAt/updatedAt/total; apply bounded page/limit/status validation to /orders/my; keep URLs unchanged |
| teacherStatistic.repository.getTeacherCoursesStats | Convert mapped CourseStatus to actual PostgreSQL enum label before raw SQL cast. Cover approved/pending/rejected; no API redesign |
| Frontend Admin/Teacher Order DTOs and modals | Add returned payment metadata, show explicit auto-settled/waiting/review guidance; hide manual approval/rejection for SePay; preserve manual/free client flows |

Persisted ACTIVE/role checks should be approved for financial management paths. New
checks must use existing repositories from services, not direct Prisma in middleware.
Do not silently broaden Teacher access to student payment status/instructions.

### Exact additive Order-list DTO change proposed

Keep every existing **O** field and wrapper/pagination. Add:

```typescript
paymentMethod: 'sepay_bank_transfer' | 'manual_bank_transfer' | 'free' | null
paymentCode: string | null
paidAt: string | null
expiresAt: string | null
```

Use existing Zod/Prisma definitions as the source; these are wire-field proposals,
not permission to create duplicate Order interfaces. No endpoint addition in 08.1.
Denied financial transitions should return documented 409 after approval; same-state
valid manual transitions stay idempotent. Error envelope remains established service
format; response-status changes require explicit regression assertions.

### Tests and deliverables

- Normal/orphan SePay PUT completion/rejection/pending denied with zero effects.
- Concurrent manual approve once; approve/reject race; repeated same-state request;
  completed→pending denied; no extra sold/coupon effects/progress reset.
- Revoke completed manual/free/SePay access while immutable Orders/ledger remain;
  unauthorized teacher denied; no accidental refund/revenue reversal.
- Teacher with >100 courses sees all authorized sales; no cross-author leak; empty
  teacher scope returns zero rows; page/list counts stable.
- All mapped course status filters execute; bounded invalid query input rejected.
- Existing STEP03/04/05, Order, instructions and STEP 07.3 acceptance regressions on
  isolated fixtures only. Source/diagnostic TypeScript zero errors; Prisma validate.
- DTO/API docs plus mirrored Frontend docs after separate write scope authorization;
  targeted regression report and remaining policy exceptions.

**Exclude from 08.1:** new revenue endpoints, dashboards, CSV, provider calls, backfills,
commissions/payouts/refunds, schema/index migration. This is the exact recommended
next scope; approve it before proceeding.

## STEP 08.2 — Admin financial reporting and authorized inspection

Requires 08.1 plus owner approval of time basis/legacy/deleted-course semantics.

### Reuse and extend

- `getAdminFinancialStatsService/getAdminFinancialStatsRepo` for revenue overview
  and timeline. Do not introduce another Admin overview endpoint.
- `getAdminDashboardSummaryRepo` for existing dashboard KPI/queues.
- `getOrdersService/findOrdersWithFilter/countOrdersWithFilter` for sales list.
- `findOrderById`, `findPaymentOrderById`, `findOrderPaymentTransactions` and existing
  Zod order/payment primitives for a safe detail read.
- Existing `getPaymentReconciliationService/getPaymentDiagnosticsService` unchanged
  for operational panels; do not use them as revenue calculators.

### Existing query/DTO changes proposed

1. Financial endpoint retains timeRange/startDate/endDate. Add optional
   `timeBasis=createdAt|recognizedAt`, `timezone=UTC|Asia/Ho_Chi_Minh`,
   `paymentMethod=sepay_bank_transfer|manual_bank_transfer|free|legacy_unknown`,
   `teacherId` UUID, `courseId` UUID, and `granularity=day|month`.
   Preserve existing default behavior until a documented explicit frontend opt-in;
   return additive `reporting:{timeBasis,timezone,from,to,legacyEstimatedOrders}`,
   `methodBreakdown:[{paymentMethod,completedOrders,revenue}]`, and
   `revenueTimeline:[{date,revenue,completedOrders}]`. Keep revenueByMonth for compatibility.
2. Order list adds method/course/date/time-basis filters and ADMIN-only teacherId.
   Teacher scope always comes from persisted authenticated actor, not query teacherId.
   Existing search/status/sort/page/limit remain. Document combinations and max span.
3. Dashboard additive `paymentTasks:{reviewCount,retryExhaustedCount}` may use existing
   diagnostics; existing pendingTasks must distinguish pending automatic payment
   from manually actionable Orders rather than offering all pending as approval work.

### New endpoints justified by actual gaps — proposed only

| Proposed API | Justification / auth | Proposed response |
| --- | --- | --- |
| GET `/api/admin/statistics/sales` | Cross-teacher/platform grouping is missing. Persisted ACTIVE ADMIN. Query same approved finance window/method/time basis, `groupBy=course\|teacher`, page/limit≤100, sortBy=`revenue\|completedOrders`, order | `{success:true,data:{reporting,groupBy,rows:[{id:string\|null,label,revenue,grossSales,discount,completedOrders,paidOrders,freeOrders}],pagination}}`; explicit unattributed row; backend Decimal/preaggregated SQL |
| GET `/api/orders/:id` | Existing sales list lacks teacher-authorized read-only detail. Persisted ACTIVE ADMIN or course-author TEACHER; buyer access only if separately approved. Do not expand student payment routes | `{success:true,data:{order:O_with_payment_metadata,paymentSummary:{state,successfulAmount,reviewCount},transactions:SanitizedTransaction[]}}`. Teacher receives minimal sale state; detailed operational transaction metadata ADMIN-only |

SanitizedTransaction proposal: `{id,status,transferType,transferAmount,transactionDate,
processedAt,referenceCode}`; referenceCode ADMIN-only if approved. Never include rawPayload,
credentials, full recipient/customer banking data or private webhook notes by default.
Bound transactions per detail and explicitly indicate additional rows; no bank transfer
mutation or internal retry helper exposed via GET. Teacher foreign/unknown course must
fail closed. Detail-read authorization precedes financial data fetch.

### Frontend and verification

Reuse AdminDashboardView, AdminOrdersView, current order filters/KPI/detail modals;
consume existing diagnostics/reconciliation. Add grouping/timeline visualizations only
where absent. Tests: old fields unchanged, methods/zero totals/legacy nulls, paidAt
versus createdAt overnight payment, no transaction fanout, distinct overpayment,
orphan/deleted history, date boundaries, stable pagination, no data mutation,
ADMIN/TEACHER/USER/foreign actor matrix, persisted inactive/demoted actors.

Deliver full API examples/error/ownership docs, query plan evidence and read-only
snapshot invariants. No claims of provider verification from mocked API data.

## STEP 08.3 — Teacher analytics consistency and sales UX

Requires 08.1 list/safety and 08.2 approved financial read semantics/DTOs.

### Reuse/functions

- Reuse all six Teacher statistics routes and `teacherStatisticsService`.
- Extend getTeacherOverviewMetrics/getTeacherRevenueStats/getTeacherCoursesStats/
  getCoursePerformanceStats with the same reporting predicates as Admin. Do not
  create a seventh overview or a competing Teacher revenue service.
- Align getTeacherEnrollmentStats/getTeacherLearningStats date/visibility cohorts;
  move course performance ownership lookup before expensive aggregates.
- Keep revenue financial and learning/enrollment engagement metrics distinct.

### Exact DTO/query proposals

- Revenue and performance revenue objects gain `methodBreakdown` and `reporting`
  matching 08.2; existing fields remain. Overview adds `paidOrders`, `freeOrders`,
  `legacyUnknownOrders` inside revenue. Course rows add `paidOrders`, `freeOrders`,
  `enrollmentCount` rather than changing existing sold semantics silently.
- Teacher revenue reuses existing period/startDate/endDate/courseId and gains explicit
  timeBasis/timezone/paymentMethod; teacher identity is never request-controlled.
- Enrollment: if custom period is approved, align middleware/service/Frontend type
  and transmit startDate/endDate. Otherwise remove misleading unused service support
  only after confirming contracts. Label summary/recent all-time or filter coherently.
- No new Teacher endpoint is required: GET /orders and proposed 08.2 detail provide sales.

### Frontend scope

Reuse teacher/dashboard, teacher/courses/[id]/performance and Teacher Orders components.
Connect existing enrollment-statistics service if used; replace first100-order client
filtering with real backend filters/pagination. Implement /teacher/analytics placeholder
by composing existing APIs only where additional reports are genuinely needed. Method
labels and selected time basis must be visible. No commission or payout display.

### Tests/deliverables

Cross-teacher denied for every course filter/detail; >100-course teacher and >100-order
pages; empty states; all course status labels; midnight/month/year buckets; pending/
review/under/overpayment excluded from recognized sales; free count but zero revenue;
retained sales after revocation/course archive; method splits sum to approved totals.
Production build/TypeScript/lint/Frontend tests and actual responsive-browser evidence,
with mock versus real local integration clearly separated.

## STEP 08.4 — Export, query performance and final acceptance

Requires all preceding predicates/authorization/DTOs stable. CSV must not become a
second financial calculation or an unbounded all-record dump.

### Reuse / new endpoint proposal

Reuse exact Order-list authorization and filters. Proposed GET `/api/orders/export`,
registered before `/:id`, for persisted ACTIVE ADMIN or TEACHER-own sales only.
No unrestricted teacherId scope. First release: bounded maximum5000 rows, reject
oversized requests with documented422 and require narrower filters; never silently
export only the current UI page or truncate without notice.

Proposed CSV header:

`orderId,orderCode,courseTitle,teacherId,status,paymentMethod,amount,discount,total,paymentCode,createdAt,paidAt,expiresAt`

Teacher export must omit fields outside approved teacher-detail projection. UTF-8
and proper RFC-style escaping; spreadsheet-formula protection on untrusted text;
no rawPayload/account credentials/provider tokens. Explicit Content-Type text/csv,
Content-Disposition attachment and no-store. No new export framework/package required.

### Performance / testing

Inspect EXPLAIN plans with safe read-only queries; benchmark representative isolated
volume, bound time windows, avoid global per-course subquery scans where practical,
use stable keyset iteration for export if necessary. Existing approved indexes first;
any new index requires a separate migration request and is not preauthorized.

Test export filter parity and totals, teacher isolation, malicious spreadsheet text,
Unicode Vietnamese names, empty results, limit refusal, cancellation, date/time/method
cohorts and full-row financial invariants. Regression tests plus real Admin/Teacher
browser flows; source TypeScript must remain zero errors. Finish STEP 08.4 with final
gap/known-limits report; provider financial operations remain outside scope.

## Risk and dependency ledger

- Financial definition changes can alter historical totals; explicit opt-in/versioning
  and owner acceptance are required, not a silent "bug fix" to all dashboards.
- Removing current rejection/revocation semantics changes business behavior; approve
  transition matrix and frontend messages together.
- Legacy null method/paidAt and orphan course links cannot be made historically exact
  by guessing or rewriting records. Label uncertainty.
- Existing APIs need additive types and mirrored documentation; do not create parallel
  application models or upgrade packages to avoid reviewing existing types.
- No new Admin/Teacher feature ships before 08.1 lifecycle protections and tests.

**Stop after the STEP 08.0 audit. Nothing in this roadmap authorizes execution of 08.1.**
