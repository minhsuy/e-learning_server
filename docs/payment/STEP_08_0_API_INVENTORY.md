# STEP 08.0 — Commerce, payment and analytics API inventory

Audit date: 2026-11-18, Asia/Saigon. This is an inventory of current source, not a
new contract. Frontend was inspected read-only. No application implementation changed.

## Evidence and classification

Mounts were traced through [app.ts](../../src/app.ts) and
[index.route.ts](../../src/routes/index.route.ts), not inferred from the handbook.
`/api/payments` mounts before the global JSON parser; the remaining prefixes mount
through indexRoutes. Actual database role is `TEACHER`, not the older AGENTS example
`EXPERT`; JWT/application role strings normally use lowercase.

Classification vocabulary:

- `IMPLEMENTED_AND_VERIFIED`: executable source plus identified execution evidence.
  The evidence column distinguishes this audit's read-only service execution from
  historical HTTP tests. It does not imply production/provider acceptance.
- `IMPLEMENTED_NEEDS_EXTENSION`: useful existing implementation; proposed reporting
  scope requires additional fields/semantics/UI. No replacement is recommended.
- `IMPLEMENTED_NEEDS_FIX`: a defect was identified; verification level is stated.
- `DOCUMENTED_ONLY`: a described capability with no mounted implementation.
- `MISSING`: no corresponding implemented capability found in the inspected mounts.
- `NOT_VERIFIED`: implementation exists, but a relevant behavior was not executed
  or reliable evidence was unavailable.

Auth notation: **J** = verifyAccessToken signature/expiry only; **A/T** = JWT-claim
isAdmin/isTeacher checks; **TA** = isTeacherOrAdmin. These legacy checks do not read
persisted ACTIVE/role. **P** = payment service additionally requires a persisted
ACTIVE actor; admin access requires persisted ADMIN. Ownership is separate.

Test notation: **RO** = this audit's `audit_step08_0_readonly.ts`, real local PostgreSQL
READ ONLY service/repository calls, not HTTP; **SP** = source probes with actual
transpiled service and in-memory dependencies only; **TS** = existing
`test_teacher_statistics_suite.ts`; **AS** = existing `test_admin_improvements_suite.ts`;
**OR** = existing `test_order_eligibility.ts`; **P3/P4/P5/P72/P73** = existing payment
core/webhook/reliability/instructions/acceptance suites and STEP 07.3 retained reports.
Write-capable historical suites were inspected, not rerun during this read-only audit.

## Teacher: all six statistics APIs

Source chain: [teacher.route.ts](../../src/routes/teacher.route.ts) →
[teacherStatistic.controller.ts](../../src/controller/teacherStatistic.controller.ts) →
[teacherStatistic.service.ts](../../src/services/teacherStatistic.service.ts) →
[teacherStatistic.repository.ts](../../src/repositories/teacherStatistic.repository.ts).
All return HTTP 200 `{success:true,message,data}` on success; service failures use
their 400/403/404 status. Transport query validation uses Express Validator.

| Method / exact route | Auth, role and ownership | Query | Response DTO / aggregation | Frontend consumer | Tests and classification |
| --- | --- | --- | --- | --- | --- |
| GET `/api/teacher/statistics/overview` | J+T; teacherId from JWT; every financial query filters course.authorId | None | TeacherOverviewMetrics: courses `{total,approved,pending,rejected}`, students `{totalStudents,totalEnrollments,activeStudents,completedStudents}`, revenue `{totalRevenue,totalOrders,completedOrders,averageOrderValue,currency}`, rating and engagement `{averageRating,totalReviews,certificatesIssued}`. Prisma counts/groupBy/aggregate over current non-destroyed courses | teacher/dashboard, teacher/orders KPI, teacher/courses KPI | RO PASS; TS covers auth/isolation/empty. `IMPLEMENTED_NEEDS_EXTENSION`: created-time/method/history semantics and totalOrders alias |
| GET `/api/teacher/statistics/revenue` | J+T; author-scoped SQL/Prisma; requested course must exist, not destroyed, owned; otherwise 403 | `period=7days\|30days\|12months\|custom` (default 30days), `startDate,endDate=YYYY-MM-DD`, `courseId` UUID | TeacherRevenueStats: summary `{totalRevenue,totalOrders,completedOrders,totalDiscount,averageOrderValue,currency}`, timeline `[{date,revenue,orderCount,ordersCount}]`; completed Order sums, createdAt range; parameterized day/month SQL, sparse buckets | teacher/dashboard chart; service supports custom | RO default PASS; SP date-range discrepancy; TS existing. `IMPLEMENTED_NEEDS_FIX` for 8/31-day ranges; also needs payment-time extension |
| GET `/api/teacher/statistics/courses` | J+T; author-scoped course count and SQL | page≥1, limit1–100 (default10), sortBy=`revenue\|students\|rating\|createdAt`, order=`asc\|desc`, status=`approved\|pending\|rejected` | TeacherCoursesStatsResult `{courses,pagination}`; CourseStatItem `{id,_id,title,slug,image,price,status,view,sold,totalStudents,totalRevenue,completedOrders,averageRating,totalReviews,averageProgress,completionRate,createdAt,stats}`; SQL grouped orders/enrollments/ratings, database sort/limit | teacher/dashboard top 5 revenue courses | RO unfiltered PASS; status approved FAIL P2010/22P02; TS exists but this branch not proven covered. `IMPLEMENTED_NEEDS_FIX` |
| GET `/api/teacher/statistics/enrollments` | J+T; author filters, course validation as revenue | validator period=`7days\|30days\|12months`; startDate/endDate syntax accepted; courseId UUID. Service also supports custom but validator rejects it | TeacherEnrollmentStats `{summary:{totalEnrollments,activeCount,completedCount,canceledCount},statusSummary:{active,completed,canceled,total},timeline:[{date,count,enrollmentsCount}],recentEnrollments:[{id,enrolledAt,progress,status,course:{id,title},student:{id,username,avatar}}]}`. Counts/recent all-time; timeline by enrolledAt | Service exists; no actual getEnrollmentsStats call found in pages; dashboard instead reads students of one top course | RO PASS; TS existing. `IMPLEMENTED_NEEDS_FIX`: custom validation mismatch, destroyed-course SQL mismatch, range semantics |
| GET `/api/teacher/statistics/learning` | J+T; optional course existence/ownership check; aggregate author scope | courseId UUID optional | TeacherLearningStats flat compatibility fields plus progressOverview `{averageProgress,completionRate,totalCertificatesIssued}`, quizAssessment `{totalQuizzes,totalSubmissions,averageScorePercentage,passRate}`; enrollment/certificate/quiz aggregates | teacher/dashboard | RO PASS; TS existing. `IMPLEMENTED_NEEDS_FIX`: quiz raw SQL omits isDestroyed filter used by other metrics; no financial extension required |
| GET `/api/teacher/statistics/course-performance/:courseId` | J+T; service checks result.course.authorId before returning, but repository computes snapshot BEFORE ownership check | courseId UUID path; no time query | CoursePerformanceData `{course,overview:{revenue,students,engagement},curriculum,quizzes:{summary,items},lessonsFunnel}`. Completed-order total/discount sum plus many enrollment/progress/rating/quiz reads | teacher/courses/[id]/performance | RO owner PASS; TS covers foreign/invalid/destroyed/empty. `IMPLEMENTED_NEEDS_EXTENSION`: authorize before expensive work; revenue semantics/time breakdown |

Teacher statistics are NOT missing merely because `/teacher/analytics` is a
placeholder. Dashboard and course-performance pages already consume real APIs.

## Admin finance/dashboard APIs already mounted

Chain: [admin.route.ts](../../src/routes/admin.route.ts) and
[coupon.route.ts](../../src/routes/coupon.route.ts) → adminStatistic controller/service/
repository. Result types are declared in
[adminStatistic.repository.ts](../../src/repositories/adminStatistic.repository.ts).

| Method / exact route | Auth / role | Query | Response DTO / data source | Frontend / tests | Classification / gap |
| --- | --- | --- | --- | --- | --- |
| GET `/api/admin/statistics/financial` | J+A; platform-wide, no teacher scope | timeRange=`7days\|30days\|1year\|all` default all; optional startDate/endDate ISO. Explicit bounds take precedence | `{grossRevenue,netRevenue,totalOrders,completedOrders,pendingOrders,rejectedOrders,averageOrderValue,revenueByMonth:[{month,revenue,orderCount}]}`. Completed sums amount/total, counts all statuses in createdAt window; parameterized monthly SQL | adminOrderService.getFinancialStats → Admin Orders KPI; AS exists; RO PASS | `IMPLEMENTED_NEEDS_FIX`: exact ISO endDate always advanced a day; mixed rolling/date semantics. Reuse for overview/timeline, extend methods/payment-time metadata |
| GET `/api/admin/dashboard/summary` | J+A | None | `{counts:{totalUsers,totalStudents,totalTeachers,totalAdmins,totalCourses,pendingCourses,approvedCourses,rejectedCourses,totalOrders,pendingOrders,completedOrders,rejectedOrders,totalComments},financials:{totalRevenue,conversionRate},pendingTasks:[{type,count,actionUrl}],recentUsers:[{id,fullName,email,role,avatar,createdAt}]}`. Prisma counts/sum, last5 users; totalRevenue=sum COMPLETED.total | AdminDashboardView and adminDashboardService; AS; RO PASS | `IMPLEMENTED_NEEDS_EXTENSION`: pendingTasks includes all pending SePay orders as fulfillment work; conversion includes free/legacy; no method splits |
| GET `/api/admin/coupons/statistics` | J+A | None | `{totalCoupons,activeCoupons,expiredCoupons,disabledCoupons,totalUsageCount,totalDiscountAmount}`; coupon counts/used sum and completed Order.discount sum | Alias exists; no call to this exact alias found; AS tests primary coupon path; RO service PASS | `IMPLEMENTED_NEEDS_EXTENSION`: categories overlap; active ignores future startDate; no date range |
| GET `/api/coupons/admin/statistics` | J+A; SAME controller as preceding route | None | Same AdminCouponStatsResult | Existing admin coupon service/UI consumes this route; AS; RO service PASS | `IMPLEMENTED_NEEDS_EXTENSION`, reuse alias; do not create a third coupon dashboard API |

These finance APIs are not listed comprehensively by the handbook. Absence from
that document is not evidence of missing implementation.

## Orders: existing sales-management APIs

Chain: [order.route.ts](../../src/routes/order.route.ts) → order controller/service/
repository. `ORDER_DETAIL_SELECT` deliberately excludes all new payment columns.
Current Order list DTO **O** is `{id,_id,code,amount,discount,total,status,couponId,
courseId,userId,rejectedReason,rejectedAt,createdAt,updatedAt,course,coupon,user}`.
Course projection is `{id,title,slug,image,price}`; coupon `{id,code,value,type}`;
user `{id,username,email}` with compatibility aliases/number serialization.
Lists return `{orders:O[],pagination:{page,limit,total,totalPages}}`.

| Method / exact route | Auth/ownership | Request / query | Response / data source | Frontend / tests | Classification |
| --- | --- | --- | --- | --- | --- |
| POST `/api/orders` | J; any authenticated USER/TEACHER/ADMIN; buyer is JWT identity | Body `{courseId,couponCode?}` | Legacy manual/free creation. Returns ServiceResponse with O and existing business status; atomic purchase lock added; free fulfills, paid remains pending; paymentMethod/paidAt not explicitly populated by legacy repository | orderService.createOrder; legacy/free flows; OR/P3/P73 historical | `IMPLEMENTED_NEEDS_EXTENSION`: nullable legacy method/time classification; keep client contract |
| GET `/api/orders/my` | J; where.userId=JWT user | page default1, limit default10, status optional; **no getOrdersValidator on this route** | Paginated O list, createdAt desc, separate count | student Orders/payment flows | `IMPLEMENTED_NEEDS_FIX`: unbounded/unvalidated pagination and invalid status fallback; missing payment metadata |
| GET `/api/orders` (trailing slash equivalent) | J+TA; ADMIN all; TEACHER course list restricted to its authorId | page≥1, limit1–100, search string, status case-insensitive pending/completed/rejected, sortBy any string accepted (default createdAt); service intended fields createdAt/updatedAt/total, desc only | O list/count with code/course title/student username search. Teacher first enumerates courses with requested limit1000; repository clamps to100, so later courses omitted | AdminOrderService, AdminDashboardService, Teacher Orders | `IMPLEMENTED_NEEDS_FIX`: teacher first100-course truncation, arbitrary sort field failure, missing method/code/paidAt/expiresAt; extend existing sales list, do not rebuild |
| PUT `/api/orders/:id` | J+TA; teacher must own course; ADMIN handles normal/orphan Orders; SePay method blocked before state changes | UUID id; body status accepts **pending/completed/rejected**, optional rejectedReason or reason | O result. Sequential same-state guard; legacy completed fulfillment/sold/coupon effects; reject preserves Order and revokes enrollment for previous completed; orphan guarded | Both Admin and Teacher modals still offer manual approval/rejection from list records without payment method | `IMPLEMENTED_NEEDS_FIX`: manual reset/concurrent double effects (SP); UI method blindness. P3/P4/OR/P73 existing protection evidence; no production replay |

No mounted generic `GET /api/orders/:id` exists. `findOrderById` is a repository
primitive, not an HTTP endpoint. Payment status/instructions are usable owner/admin
reads but do not provide a teacher-authorized sales ledger inspector.

## Payment APIs already implemented

Routes: [payment.route.ts](../../src/routes/payment.route.ts). All payment responses
carry `Cache-Control:no-store`. Existing documented status/error wrappers apply.

| Method / exact route | Auth/ownership | Query / input | DTO / data and behavior | Frontend / evidence | Classification |
| --- | --- | --- | --- | --- | --- |
| POST `/api/payments/checkout` | J+P; persisted ACTIVE buyer; no USER-only route role gate | Strict body `{courseId,couponCode?}` | `{order:orderPublicSchema+_id,payment:VietQRInfo\|null,reused}`; backend Decimal pricing; eligible pending order reused. 201 new /200 reused | CheckoutForm; P3/P4/P73; STEP 07.3 real local checkout evidence | `IMPLEMENTED_AND_VERIFIED` (historical local evidence, not rerun here); reuse unchanged |
| POST `/api/payments/sepay/webhook` | Exactly one Authorization `Apikey …`; no USER/TEACHER/ADMIN JWT; raw bounded JSON | Provider payload schema; no query | Exactly 200 `{success:true}` after durable unique inbox commit; worker later settles. Other methods 405/Allow POST | Provider, not Frontend; P3/P4/P5/P73 | `IMPLEMENTED_AND_VERIFIED` locally; independent provider provenance remains `NOT_VERIFIED` per STEP 07.3 |
| GET `/api/payments/orders/:orderId/status` | J+P; buyer or persisted ACTIVE ADMIN; teacher course ownership alone does not permit access | UUID path; no business query | `{orderId,status,paymentMethod,paymentCode,paidAt,expiresAt,paymentState,courseAccessGranted}`. paymentState derives completed/rejected/review/expiry/pending; enrollment ACTIVE plus available approved course gates access | usePaymentStatus; Orders and course pending navigation; P4/P5/P73 | `IMPLEMENTED_AND_VERIFIED` by retained local tests; not a financial ledger detail DTO |
| GET `/api/payments/orders/:orderId/instructions` | Same owner/persisted ADMIN policy | UUID path; no query | `{status,order:{id,code,amount,discount,total,courseId,course:{title,slug,image}\|null},payment:VietQRInfo\|null}`. Current trusted bank config + stored amount/code/expiry; only pending eligible SePay gets QR | PaymentCheckout recovery; P72/P73 and real hard-refresh evidence | `IMPLEMENTED_AND_VERIFIED` by retained local tests; no Order/code mutation |
| GET `/api/payments/admin/reconciliation` | J+P persisted ACTIVE ADMIN; not teacher | from/to ISO default30days, ≤31day window; inclusive second-normalized bounds; limit1–200 default100 per cohort; external boolean defaultfalse; reject unknowns | `{generatedAt,window,internal:{complete,limit,scanned,excluded},external,durableProviderUuidMappingSupported:false,automaticRepair:false,findings[]}`. Bounded consistent Order/transaction/inbox snapshots; optional explicit external scan | No frontend consumer found; P5/P73 historical | `IMPLEMENTED_NEEDS_EXTENSION` for Admin UI/detail navigation, not replacement. External matching is candidate correlation, not repair |
| GET `/api/payments/admin/diagnostics` | J+P persisted ACTIVE ADMIN | None | generatedAt, inbox received/processing/processed/failed/totalReceived/pending/retryExhausted counts, manualReviewTransactions, unmatchedIncomingTransactions, oldestPendingAgeMs, processingLatency, ingestionLatency | No frontend consumer found; P5/P73 historical | `IMPLEMENTED_NEEDS_EXTENSION` for Admin UI; process-local ingestion data is not persisted financial reporting |

VietQRInfo is the existing `{paymentCode,amount:string,bankAccount:{bankName,
accountNumber,accountName},transferContent,qrUrl,expiresAt}`. No API Key, token or raw
provider payload appears in public payment DTOs. Internal admin retry helper is
**not** an HTTP endpoint. No payout, refund or repair endpoint is mounted.

## Enrollment and coupon APIs affecting financial lifecycle

These are not new capabilities. Role/ownership should be retained while separating
entitlement operations from financial records in a later approved fix.

| Method / exact route | Auth / ownership | Input/query | Response / source | Frontend / tests / classification |
| --- | --- | --- | --- | --- |
| GET `/api/enrollments/my` | J; current user only | None | EnrollmentPublic list with compatible IDs, course Number price | Student/checkout/learning; P3/P73 historical; `IMPLEMENTED_AND_VERIFIED` by retained payment/access tests |
| GET `/api/enrollments/course/:id` | J+TA; teacher author, ADMIN unrestricted | UUID id; page/limit/search read by controller; no query validator chain | `{students,pagination}` via findStudentsByCourseId/count | Teacher dashboard/students; `IMPLEMENTED_NEEDS_FIX` pagination validation; not an order-revenue metric |
| GET `/api/enrollments/course/:courseId/students/:userId/progress` | J+TA; author or ADMIN | UUID paths | `{enrollment,completedLessons,quizSubmissions}` | Student detail; existing source; `NOT_VERIFIED` this audit |
| GET `/api/enrollments/:enrollmentId/progress` | J+TA; resolve enrollment then same author check | UUID path | Same progress DTO | Student detail service; `NOT_VERIFIED` this audit |
| DELETE `/api/enrollments/course/:id/:userId` | J+TA; author or ADMIN | UUID course/student paths | Success message; transaction deletes enrollment, decrements sold, **deletes all matching Orders** | Teacher removeStudent modal; SP traced actual deletion predicate. `IMPLEMENTED_NEEDS_FIX`; verified ledger FK RESTRICT prevents deleting linked SePay Orders and rolls whole operation back |
| GET `/api/coupons` | J+TA; teacher author filter (exact lowercase role comparison) | page/limit/search/active/sortBy createdAt/updatedAt/title | `{coupons,pagination}`; Decimal serialized; course IDs projection | Admin/Teacher coupon pages; AS suite related; `NOT_VERIFIED` runtime this audit; reuse |
| GET `/api/coupons/:id` | J+TA; author or ADMIN | UUID | Safe Coupon detail | Coupon detail forms; `NOT_VERIFIED` runtime; reuse |
| POST `/api/coupons` | J+TA; teacher course ownership validation | Existing createCoupon model/validator body | Coupon result, 201; repository creates course links | Coupon forms; `NOT_VERIFIED` runtime this audit |
| PUT `/api/coupons/:id` | J+TA; coupon author or ADMIN | UUID + existing update body | Coupon result; updates links using transaction | Coupon forms; `NOT_VERIFIED` runtime this audit |
| DELETE `/api/coupons/:id` | J+TA; author or ADMIN; role exact comparison | UUID | Success; coupon hard-delete, Order.couponId SET NULL, stored discount/total remain | Coupon delete modal; `IMPLEMENTED_NEEDS_EXTENSION`: coupon deletion can prevent pending discounted SePay settlement; archive policy needs approval |
| POST `/api/coupons/use` | J; any authenticated buyer | Body `{code,courseId}` | `{courseId,coursePrice,discount,finalPrice,coupon}`; eligibility/Number preview; **does not consume usage** | CheckoutForm; P3/P4 checkout regressions related; `IMPLEMENTED_AND_VERIFIED` by historical checkout tests; authoritative settlement revalidates |

## Adjacent Admin/Teacher management inventory

No analytics routes hide inside these CRUD actions. These actions were source
inspected; runtime mutation verification is intentionally `NOT_VERIFIED` here.

| Method / route | Auth/scope and parameters | Response/source and frontend use | Classification |
| --- | --- | --- | --- |
| GET `/api/admin/users` | J+A; page/limit/search/role/status/sortBy | Safe paginated Users; Admin Users/dashboard | `NOT_VERIFIED` this audit |
| GET `/api/admin/users/:id` | J+A, UUID | Safe user detail via user controller/service; Admin User detail | `NOT_VERIFIED` |
| POST `/api/admin/users` | J+A; createTeacher validator/body | Safe created teacher, 201; Admin Users | `NOT_VERIFIED` |
| PUT `/api/admin/users/:id` | J+A; UUID/update user validator | Safe updated user; self-demote/lock checks; Admin Users | `NOT_VERIFIED` |
| PATCH `/api/admin/users/:id` | Same as PUT alias | Same response/controller | `NOT_VERIFIED` |
| DELETE `/api/admin/users/:id` | J+A; self/last-admin checks | Hard user delete; Order.user FK RESTRICT, no financial-record cascade; Admin Users | `NOT_VERIFIED` deletion execution; source/FK safeguard inspected |
| GET `/api/admin/courses` | J+A; catalog page/limit/search/status/category/level/type/priceMin/priceMax/sortBy | Safe paginated Course data, author/category projection; Admin dashboard/courses | `NOT_VERIFIED` runtime |
| POST `/api/admin/courses` | J+A; existing create body | Safe Course, 201; Admin Course form | `NOT_VERIFIED` |
| PUT `/api/admin/courses/:id` | J+A; UUID/update body | Safe Course update; current course ownership attribution can affect reporting, inspect approved author fields before any attribution change | `NOT_VERIFIED` |
| DELETE `/api/admin/courses/:id` | J+A; UUID | **Soft-delete** via softDeleteCourse; Admin Courses. Order remains, Teacher revenue queries hide it | `IMPLEMENTED_NEEDS_EXTENSION` reporting history policy |
| PATCH `/api/admin/courses/teacher/:id` | J+A; UUID/status body | Safe Course approval/rejection; Admin Courses | `NOT_VERIFIED` runtime |
| GET `/api/teacher/courses/` | J+T; authorId JWT; catalog filters | Courses/pagination; Teacher Course views, Orders selector | `NOT_VERIFIED` runtime here; must not enumerate a truncated page to enforce financial scope |
| POST `/api/teacher/courses/` | J+T; existing create body | Safe created Course; Teacher editor | `NOT_VERIFIED` |
| PUT `/api/teacher/courses/:id` | J+T; ownership + body | Safe Course; Teacher editor | `NOT_VERIFIED` |
| DELETE `/api/teacher/courses/:id` | J+T; author, **PENDING courses only** | Physical deleteCourse; Order.courseId SET NULL, leaving orphan history. Not the same implementation as Admin soft-delete | `IMPLEMENTED_NEEDS_EXTENSION` reporting/attribution history policy |
| GET `/api/courses` | Public; list validator/catalog filters | Public paginated Course metadata, aggregate rating/duration; catalog | `NOT_VERIFIED` runtime here; no finance totals |
| GET `/api/courses/:slug` | Public; slug; content redaction downstream | Public Course detail; course/checkout navigation. View tracking is outside this audit's read-only execution | `NOT_VERIFIED` runtime here |

Admin category CRUD and unrelated Telegram scheduling/auth/user CRUD were checked
as adjacent mounts, not classified as STEP 08 financial features. Teacher Telegram
reports are separate consumers; they are not an Admin revenue API or payout module.

## Genuinely missing / documented-only capabilities

| Capability | Current evidence | Classification |
| --- | --- | --- |
| Admin revenue overview / monthly timeline | Already `/admin/statistics/financial` and dashboard/summary | `IMPLEMENTED_NEEDS_EXTENSION`, not missing |
| Admin top-selling-course aggregate | Teacher-only course ranking exists; no platform-wide ranking route found | `MISSING` for Admin scope |
| Admin revenue by Teacher | Teacher author-scoped individual overview exists; no cross-teacher grouping route | `MISSING` for platform grouping |
| Teacher sales list | Already GET /orders with author scoping | `IMPLEMENTED_NEEDS_FIX`, not missing |
| Single authorized sales-order + sanitized payment inspection | Repository primitive and owner/admin payment reads exist; no sales-detail endpoint for teacher ownership | `MISSING` narrow inspector, extend existing layers |
| Payment-method breakdowns and paidAt/date/method/course/teacher Order filters | Existing list/financial endpoints lack these query/DTO fields | `IMPLEMENTED_NEEDS_EXTENSION` |
| CSV export | No mounted CSV response/export handler found, no wired Admin Orders CSV action found | `MISSING`; defer until filters/semantics fixed |
| Proposed singular `/api/payment/...` and generic Order detail described as future work | No route aliases; draft payment doc points to current plural routes | `DOCUMENTED_ONLY` where historical proposals remain; never call them |
| Independent SePay provider delivery attribution / real bank transfer | STEP 07.3 explicitly withholds provider acceptance | `NOT_VERIFIED`; not required for this source audit |

References: [financial semantics](STEP_08_0_FINANCIAL_ANALYTICS_AUDIT.md),
[gap register](STEP_08_0_GAP_ANALYSIS.md), [proposed roadmap](STEP_08_0_IMPLEMENTATION_ROADMAP.md).
