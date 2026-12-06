# STEP 08.0 — Financial analytics semantics and legacy-operation safety

2026-11-18, Asia/Saigon. **Audit only.** Current behavior and proposed targets are
separated below. Proposed policy changes require owner approval before implementation.

## 1. Evidence level

Source: mounted Admin/Teacher/Order/Payment/Enrollment/Coupon routes; their controllers,
services and functional repositories; Prisma Order/PaymentTransaction/PaymentWebhookEvent
models; Zod order/payment models; actual frontend consumers; handbook and STEP03–07.3
reports. [API inventory](STEP_08_0_API_INVENTORY.md) contains exact API/DTO coverage.

Executed this audit:

- Real local PostgreSQL service queries enclosed in `SET TRANSACTION READ ONLY`:
  10 checks passed, one failed. No fixture or financial write was performed.
- Eight actual-source/in-memory probes passed; four probes intentionally confirm
  unsafe legacy behavior/date discrepancies. They are not bank or database mutation tests.
- Source TypeScript and Prisma validate both exit 0. The older 16-error TypeScript
  baseline was fixed in STEP 07.3 and is **not** the current baseline.

Financial-record-changing HTTP calls, provider APIs, webhook replay and existing
write-capable regression suites were not executed. Existing suite/report results
are identified as historical evidence, not new passes.

## 2. Current revenue definitions

| Area | Actual source behavior | Implication | Recommended target, not implemented |
| --- | --- | --- | --- |
| Admin grossRevenue | SUM(Order.amount) where status=COMPLETED; fallback total if aggregate is absent | Price before discount. A zero-total fully discounted sale can contribute gross amount | Name/document this as completed-order gross sales, not bank cash receipts |
| Admin netRevenue / dashboard totalRevenue | SUM(Order.total) where COMPLETED; no payment method or ledger check | Discount-adjusted completed sales; not net of fees, tax, refund, commission or payout | Keep existing compatibility fields; label clearly. Never infer profit/payout |
| Teacher overview/revenue/performance | SUM(Order.total) for COMPLETED; author/course filters | SePay completed rows are naturally included; no new settlement integration needed | Reuse aggregations; centralize inclusion/date/method semantics |
| Teacher totalOrders | In overview/revenue it equals completedOrders, unlike Admin totalOrders | Frontend comparisons can mix denominators | Retain legacy fields but add explicitly named paid/free/pending/order counts |
| Teacher course sold | CourseStatItem.sold = current enrollment count, not number of paid sales | Free/canceled enrollments and removals alter perceived sales | Separate paidOrderCount, freeCompletionCount, enrollmentCount; avoid treating sold as revenue evidence |
| Conversion rate | Admin completedOrders / all Orders; no lifetime cohort/time window distinction | Includes free Orders, repeated expired attempts and legacy manual Orders | Publish denominator/cohort definition, separate paid conversion if requested |

Relevant code: [Admin aggregates](../../src/repositories/adminStatistic.repository.ts),
[Teacher aggregates](../../src/repositories/teacherStatistic.repository.ts).

## 3. Method handling and authoritative amounts

**Actual:** Revenue filters only COMPLETED. Explicit `SEPAY_BANK_TRANSFER`,
`MANUAL_BANK_TRANSFER`, `FREE` and nullable historical methods are combined. Legacy
`createOrderService` / `order.repository.createOrder` do not populate paymentMethod
or paidAt; nullable method must not be presented as proven SePay or proven cash payment.
Explicit SePay checkout records FREE for zero total, otherwise SEPAY_BANK_TRANSFER.

Free Orders add zero net revenue but increase completed-order counts and reduce AOV.
Their amount and discount may still contribute gross/discount totals. A fully
discounted paid course can have nonzero amount and zero total; it is not cash received.

The source amount/discount/total at purchase is authoritative for order reporting;
do not recompute history from a course's current price or coupon's current value.
Teacher revenue already sums final total. Admin gross uses amount. Coupon dashboard
totalDiscountAmount sums stored completed discounts; coupon used sum is operational
usage, not a recoverable audit ledger.

**Target:** use explicit method cohorts, including a `legacy_unknown` reporting group
for null methods. Separate paid commercial sales and zero-value completions without
excluding valid free enrollments from engagement reports. Reuse existing immutable
amount/discount/total. No historical backfill or method inference in STEP 08.0.

## 4. Time attribution: createdAt is not paidAt

**Actual:** Admin financial summary and SQL timeline filter/bucket Order.createdAt.
Teacher revenue does the same. Teacher overview/performance are all-time. Payment
settlement sets `paidAt=now` when processing succeeds, not the bank's transactionDate.
The provider wall-clock transactionDate is separately parsed as UTC+07:00 and stored
on PaymentTransaction. Legacy manual approval does not set paidAt.

Example: Order created November17, paid November18. Current November17 revenue rises
when payment completes; November18 createdAt revenue does not include that sale.
This is creation-cohort reporting, not a payment-day cash timeline. It supports SePay
rows structurally but is misleading if labeled revenue received today.

**Target decision proposed:** `recognizedAt=Order.paidAt` for verified SePay completed
sales. Use explicitly flagged `createdAt` fallback for legacy completed rows lacking
paidAt, unless the owner chooses to exclude those rows. Keep bank transactionDate
available separately for receipt reconciliation; do not silently conflate settlement
processing time with bank time. Add `timeBasis`, `timezone`, fallback counts and paid
cohort metadata without silently changing established DTO field types.

## 5. Duplicate, under/overpayment and review exclusion

**Actual settlement safeguards:**

- Unique provider BIGINT identifiers on both inbox and financial transaction tables;
  unique Order.paymentCode; serializable retries and transaction/purchase advisory locks.
- Non-RECEIVED existing transaction returns duplicate before fulfillment.
- Incoming direction, exact configured recipient/subaccount, code, exact total,
  pending/unexpired Order and available course are checked. Coupon is consumed atomically.
- `completePaymentOrder` conditionally transitions PENDING SePay, sets paidAt, then
  enrollment/sold/chat/notification and transaction evidence commit in the same unit.
- Underpayment, overpayment, late/expired receipts, unavailable coupon/course and
  additional distinct receipts for a completed Order remain manual review/ignored
  according to reason. They do not add a second completion or automatically refund.
- Acknowledged inbox PROCESSED means a recorded processing outcome, not necessarily SUCCESS.

**Actual analytics:** summing Orders rather than joining every transaction avoids
duplicate receipt multiplication. Pending review-only Orders are excluded by COMPLETED
filter. If a completed Order receives a second manual-review receipt, the valid original
sale remains counted exactly once; the extra incoming money is not commercial revenue
under the current model. There is no independent successful-ledger predicate in revenue
aggregates; a corrupted COMPLETED SePay row could be counted despite missing evidence.

**Target:** keep Order-based one-sale aggregation; use EXISTS or preaggregated SUCCESS
evidence where required, not an unconstrained ledger join. Report unresolved incoming
cash/review separately and never count overpayment as extra course revenue. Reuse
STEP05 reconciliation for anomalous completed/payment evidence; do not build repair
or payouts in analytics.

Source: [payment.service.ts](../../src/services/payment.service.ts),
[payment.repository.ts](../../src/repositories/payment.repository.ts),
[reconciliation](../../src/services/paymentReconciliation.service.ts).

## 6. Historical course/Order/enrollment effects

| Operation | Actual behavior | Financial consequence | Proposed target |
| --- | --- | --- | --- |
| Admin soft-deletes course | course.isDestroyed=true, Orders preserved | Teacher aggregate WHERE isDestroyed=false hides historical revenue; platform Admin sum still counts it | Retain historical sales in financial totals, separate catalog visibility filters |
| Teacher deletes a PENDING course | Physical course.delete; Order.courseId FK SET NULL | Order survives; author-based attribution/Teacher report may disappear | Guard historical sales or agree snapshot/attribution strategy; no unapproved schema change |
| Delete coupon | Coupon physically removed, Order.couponId SET NULL | Stored total/discount survive; pending discounted SePay receives COUPON_REFERENCE_LOST and cannot auto-settle | Archive/inactivate referenced coupons or reject destructive delete after approval |
| Legacy non-SePay COMPLETED → REJECTED | Preserves Order with rejection fields; decrements sold/coupon used and deletes enrollment | Completed-only revenue disappears retroactively; **no bank refund is executed** | Separate administrative rejection/revocation from refund/cash reversal; retain immutable sales history |
| Remove student | Deletes enrollment, decrements sold, deletes every matching Order in one transaction | Manual/free financial history can disappear; linked ledger blocks entire operation | Entitlement removal must not delete financial records; choose cancel/revoke semantics explicitly |

Enrollment presence/status should never be the definition of recognized revenue.
Revoking learning access does not prove money was refunded. Teacher performance's
financial aggregation is Order-based, but its student/sold fields use mutable enrollment
data; deleting the Order through removal defeats financial separation today.

## 7. Legacy safety conclusions and precise reproductions

### F01 — legacy approvals can duplicate non-SePay fulfillment (HIGH)

Source [order.service.ts](../../src/services/order.service.ts), updateOrderStatusService:
state and method are read **before** the write transaction. The same-state idempotency
guard is outside that transaction. The manual completion path increments sold,
upserts enrollment with progress=0, increments coupon usage and updates status without
the settlement purchase lock or a conditional expected-status update.

In-memory reproduction using actual transpiled service:

1. Synthetic completed manual Order with previously fulfilled effects.
2. Call updateOrderStatusService as authorized Admin with status `pending`.
   The generic fallback updates status only; it does not undo enrollment/sold/coupon.
3. Call again with `completed`. Fulfillment effects execute again and progress can reset.
4. Independently, start two completion calls while a synthetic legacy Order is PENDING.
   Both pre-read PENDING and both execute completion effects; source probe observed
   sold effect count=2. This is a deterministic mocked-repository execution, not a
   load/concurrency test against PostgreSQL.

HTTP entry point is `PUT /api/orders/:id` with pending/completed accepted by validator.
Do not reproduce against historical Orders. Approval of a fix should cover serializable
state transition, same purchase lock, allowed transition matrix and no progress reset.
SePay method Orders are blocked before this branch and are not demonstrated vulnerable
to this manual double-approval path.

### F02 — remove-student requests destructive Order deletion (HIGH)

Source [enrollment.service.ts](../../src/services/enrollment.service.ts),
removeStudentFromCourseService:

`DELETE /api/enrollments/course/:id/:userId` → author/Admin validation → transaction
deleteEnrollment → sold decrement → `tx.order.deleteMany({where:{userId,courseId}})`.
No status/method exclusion or payment-ledger check is performed by the service.
The source probe captured this exact predicate without touching a database.

**Important protection confirmed:** current Prisma schema and the actual local
PostgreSQL FK `payment_transactions.order_id → orders.id` have ON DELETE RESTRICT
(`pg_constraint.confdeltype='r'`). Therefore if ANY matching Order has a linked
PaymentTransaction (including verified SUCCESS), deletion fails and the transaction
rolls back enrollment deletion/sold decrement too. It is incorrect to claim a verified
linked SePay Order is silently erased by the current operation.

Manual/free Orders without linked ledger evidence can be deleted by this predicate.
For paid SePay students, legitimate revocation is blocked by the database rather than
handled as a distinct entitlement operation. No DELETE or FK-failure mutation test was
run; SQL constraint introspection plus source proves the protection/intent distinction.

### F03 — direct SePay mutation via PUT is blocked (confirmed protection)

Both normal and orphan paths read findPaymentOrderById and reject
SEPAY_BANK_TRANSFER with 400 before any status change or fulfillment. Actual-source
in-memory probes verified zero writes for normal and orphan completed SePay Orders.
SePay payment method is not editable through this endpoint. Existing dedicated
settlement tests provide additional historical coverage.

### Other legacy risks

- `deleteOrderById` remains exported but no mounted Order DELETE exists and the
  current rejection branch does not call it. Comments claiming hard-delete are stale.
- A pending orphan legacy rejection decrements coupon usage even if not previously
  completed; orphan historical rows must be preserved and never used as test fixtures.
- Completed legacy rejection is a business reversal without payment refund evidence;
  no implemented refund endpoint or payout/commission calculation was found.
- Sequential same-status requests are idempotent; concurrency and reset transitions
  are the demonstrated gap, not absence of all safeguards.

No CRITICAL verified SePay deletion/double-settlement vulnerability was established
by this audit. The HIGH legacy issues still warrant STEP 08.1 priority before exposing
more financial administration actions.

## 8. Numeric, timezone and query correctness

| Topic | Actual | Proposed target |
| --- | --- | --- |
| Decimal | Order monetary columns Decimal(12,2); SePay computes Prisma.Decimal, rounds discount/total to2 decimal places and requires integer VND total; legacy/coupon preview uses JS Number | Preserve Decimal for monetary aggregation/calculation; reject or explicitly define fractional VND at write boundaries; never repair old records during audit |
| Over-discount | Both paths clamp total to0, but stored discount need not be capped at amount | Document whether discount is nominal or realized; financial identity amount−discount=total can fail if coupon exceeds price |
| Serialization | Prisma aggregate Decimal → Number; raw SQL SUM casts float; AOV rounds to2 decimals | Keep established numeric DTOs compatible; if exact sums exceed safe integer range, introduce versioned/additive decimal-string representation instead of pretending Number is exact |
| Default Teacher periods | getDate/setDate uses host-local calendar then setUTCHours; 7days yields8 inclusive calendar dates, 30days yields31 | Use one explicit timezone policy and exact inclusive count, with half-open [from,to) bounds |
| Teacher custom | UTC-midnight date-only start, next UTC day after end; regex allows normalized impossible dates; no max reporting span | Strict calendar validity, explicit Asia/Ho_Chi_Minh business dates if approved, bounded range |
| Admin ISO end | Validator allows date or timestamp, service always adds1 UTC day even for exact timestamp | Only expand date-only input; preserve exact timestamp boundary |
| Admin rolling periods | from current local instant minus7/30days/1year; no explicit end unless supplied | Define rolling versus calendar windows; no hidden mixture across dashboards |
| SQL bucketing | DATE_TRUNC on created_at; no explicit timezone conversion. Columns use Prisma DateTime default timestamp mapping; session/time storage convention matters | Compute UTC instants for Vietnam business boundaries and deterministic local bucket conversion; test 17:00Z boundary and month/year edges |
| Sparse buckets | Day/month timelines return only rows that exist | Return documented zero-filled buckets if UI needs continuity; do not invent sales |
| Teacher course status | Service maps to Prisma uppercase enum; raw SQL casts that string to mapped lowercase DB CourseStatus | Fix database-bound enum label mapping. Real READ ONLY approved query failed P2010/22P02; not a speculative problem |
| Enrollment consistency | Summary/recent lists all-time; timeline date-bound and omits c.is_destroyed while summary excludes destroyed; learning quiz SQL also omits destroyed | Label all-time versus range explicitly; align course cohorts |

## 9. Isolation and performance

Teacher author filters are present in all six statistics capabilities. Optional
course reads reject foreign courses. Performance authorization is after aggregation,
so it avoids response leakage but wastes work on unauthorized requests. Generic
statistics/admin role middleware trusts JWT role until expiry; the payment APIs use
stronger persisted ACTIVE/ADMIN checks. New financial reads should follow the stronger
pattern and never rely on a frontend role gate alone.

Order management teacher scope enumerates courses requesting1000 but underlying
findCoursesWithPagination caps at100. This loses later-course sales; it is not a
cross-teacher data leak. Replace enumeration with relational `course.authorId` filtering
for both list and count after approval. Frontend Teacher Orders additionally loads
only100 Orders then filters/pages locally, making displayed date/course/search totals
incomplete at scale.

Teacher per-course ranking uses grouped SQL, not one query per course, but its
enrollment/order/rating subqueries aggregate platform-wide tables before the outer
author scope. Course-performance is a large multi-query snapshot. Overview/dashboard
Promise.all aggregates and ordinary list/count queries are not one consistent snapshot.
No EXPLAIN ANALYZE/production-volume load test was performed. SQL is parameterized;
generic Order sortBy is nevertheless unrestricted at transport and cast unsafely.

Schema has Order user/course/status and courseId indexes, unique code/paymentCode
and expiresAt indexes, and ledger orderId/status/createdAt indexes. No purpose-built
Order (status,paidAt) reporting index is declared. Measure query plans first; adding
indexes would require separately approved migration. Stable tie-break sorting,
bounded date spans, server pagination and SQL aggregate reuse come before new dashboards.

## 10. Decisions awaiting approval

Choose financial time basis and legacy fallback labeling; historical course visibility;
manual transition/revocation semantics; permitted additive DTOs; persisted-role policy;
and future pagination/CSV limits. No refund, commissions, payout, schema migration or
automatic reconciliation repair is recommended for STEP 08.1.

See [gap analysis](STEP_08_0_GAP_ANALYSIS.md) and
[sequenced roadmap](STEP_08_0_IMPLEMENTATION_ROADMAP.md).
