# STEP 08.0 — Commerce, payment and analytics gap audit report

Date: 2026-11-18 (Asia/Saigon).

**STEP 08.0 audit completed. No STEP08 feature or financial fix was implemented.**
The next implementation phase requires owner approval of the recommended 08.1 scope.

## 1. Objective and outcome

Audit actual mounted APIs, financial semantics, Admin/Teacher consumption and dangerous
legacy paths before extending commerce reporting. The principal outcome is reuse:
Admin financial/dashboard/coupon APIs, all six Teacher statistics APIs, the scoped
sales Order list, payment recovery, reconciliation and diagnostics already exist.

Confirmed gaps are specific, not entire missing modules: mapped-enum filter failure,
legacy transition/removal safety, missing Order payment metadata/filters, created-time
revenue semantics, incomplete Teacher pagination, missing platform sales grouping,
missing teacher-authorized detail and absent export.

## 2. Mandatory deliverables created

1. [API inventory](STEP_08_0_API_INVENTORY.md): methods/routes, exact auth/scope,
   query fields, response DTOs, aggregation sources, consumers, tests and classification.
2. [Financial analytics audit](STEP_08_0_FINANCIAL_ANALYTICS_AUDIT.md): current versus
   target revenue semantics, date/method/Decimal/history/performance review and safe
   reproductions of legacy defects.
3. [Gap analysis](STEP_08_0_GAP_ANALYSIS.md): reuse decisions, prioritized findings
   and missing versus implemented capabilities.
4. [Implementation roadmap](STEP_08_0_IMPLEMENTATION_ROADMAP.md):08.1–08.4 dependencies,
   exact proposed DTO/query additions, justified future endpoints, authorization,
   Backend/Frontend tasks, test matrices, risks and deliverables.
5. This implementation report.

## 3. Files inspected

### Backend instructions, architecture and schemas

- `AGENTS.md`; relevant commerce, teacher/admin, analytics, contract and known-gap
  sections of `docs/BACKEND_SYSTEM_HANDBOOK.md`.
- `prisma/schema.prisma`: mapped enums, Course/User relations, Order money/method/
  timestamps/indexes, Coupon/Enrollment, PaymentTransaction and PaymentWebhookEvent.
- `src/models/order.model.ts`, `payment.model.ts`, relevant coupon/enrollment model
  integration and `src/types/enum.ts`.
- `src/config/prisma.ts`, `src/app.ts`, `src/routes/index.route.ts`, `package.json`.

### Backend mounted route chains and dependencies

- `src/routes/{teacher,admin,order,payment,coupon,enrollment,course}.route.ts`.
- `src/controller/{teacherStatistic,adminStatistic,admin,order,payment,enrollment,coupon}.controller.ts`.
- `src/services/{teacherStatistic,adminStatistic,admin,teacher,order,paymentHttp,
  payment,paymentReconciliation,paymentDiagnostics,sepayOrder,sepay,
  sepayReconciliationClient,enrollment,coupon}.service.ts`.
- `src/repositories/{teacherStatistic,adminStatistic,order,payment,
  paymentReconciliation,course,coupon,enrollment,user}.repository.ts`.
- `src/middlewares/{verifyToken,verifyRole,teacherStatistic,admin,order,coupon,
  payment,sepayWebhook,user}.ts` or corresponding `.middleware.ts` files;
  course UUID/transport chains mounted by the above routes.

### Backend API and historical implementation evidence

- `api/payment/SEPAY_PAYMENT_API.md`, `SEPAY_PAYMENT_API_DRAFT.md`,
  `SEPAY_PAYMENT_INSTRUCTIONS_API.md`, `SEPAY_RECONCILIATION_API.md`.
- STEP03/04/05 implementation/run/test context and STEP06.3 checkout report.
- STEP 07.1 implementation/integration context, STEP 07.2 instructions API report,
  STEP 07.3 final acceptance, backend test/security/TypeScript report context.
- Existing `scripts/test_teacher_statistics_suite.ts`,
  `test_admin_improvements_suite.ts`, `test_order_eligibility.ts`, and payment
  core/webhook/reliability/instructions/acceptance runner/report evidence.

### Frontend — read-only inspection

Root: `D:\e-learning-project\e-learning`.

- `AGENTS.md`; copied `api/{ADMIN,ORDER,ENROLLMENT,COUPON,TEACHER_STATISTICS}_API.md`
  and payment documentation.
- `src/services/{admin-dashboard,admin-order,admin-coupon,teacher-statistics,
  order,payment,enrollment}.service.ts`.
- Admin dashboard/orders/coupons route pages and corresponding components;
  Admin order table/detail/status modal and dashboard KPI adapters.
- Teacher dashboard, analytics placeholder, orders, courses/performance consumers;
  Teacher order detail modal; payment checkout/status/instructions service types.
- `src/types/{admin-dashboard,admin-order,teacher-statistics,order,payment}.ts`.

The inventory names the exact consumer for each capability rather than treating a
service declaration as proof of a rendered page. No Frontend file was written.

## 4. Files created or modified during this audit

Created the five reports above, plus audit-only verification tools:

- `scripts/audit_step08_0_readonly.ts`: executes existing services in PostgreSQL
  READ ONLY transactions, inspects actual ledger FK and logs sanitized result keys.
- `scripts/audit_step08_0_source_probes.cjs`: transpiles actual existing service
  source with in-memory dependencies; no DB, network, dotenv or financial side effects.
- `docs/payment/logs/STEP_08_0_readonly.log`.
- `docs/payment/logs/STEP_08_0_source_probes.log`.
- `docs/payment/logs/STEP_08_0_typecheck.log`.
- `docs/payment/logs/STEP_08_0_prisma_validate.log`.
- `docs/payment/logs/STEP_08_0_audit_script_typecheck.log`.

Modified only `api/payment/SEPAY_PAYMENT_API.md` to correct two verified documentation
inaccuracies: list the already-mounted instructions endpoint in its route table and
replace the obsolete claim that STEP06 has not started with current acceptance links.
The historical original verification paragraph remains labeled historical. No API
contract was created or changed; copied Frontend documentation was not modified.

No application code, dependency, Prisma schema, migration, `.env`, financial record,
or existing test implementation was changed. Existing substantial unrelated dirty
worktree changes were preserved. No Git commit, deployment or process restart occurred.

## 5. Actual verification results

| Verification | Actual result | Evidence / limits |
| --- | --- | --- |
| Mounted source routes | Traced app + index + concrete routers | This is source verification, not an authenticated HTTP regression run |
| PostgreSQL transaction mode | `transaction_read_only=on` | Audit script enforces READ ONLY before each operation |
| Actual payment→Order FK | `confdeltype=r` = RESTRICT | Read-only pg_constraint inspection; no DELETE attempted |
| Admin financial, dashboard, coupon services | 3/3 returned success | Real local DB read, not HTTP role-middleware tests |
| Six Teacher statistics services, default/owner inputs | 6/6 returned success | Real existing teacher/course, no generated fixtures, no personal fields logged |
| Teacher foreign-course revenue | Denied with403 as expected | Real service ownership check, read-only |
| Teacher courses status=approved | **FAIL** P2010 / PostgreSQL22P02 | Actual SQL enum error, not waived as baseline |
| Overall read-only probe command | **Exit1:10 passed,1 failed,0 skipped** | Failure is the confirmed filter defect; source left unchanged intentionally |
| Actual-source in-memory probes | **8 passed,0 failed**, exit0 | Includes successful demonstrations of unsafe manual transitions/removal predicate and date discrepancies; not live DB writes |
| Source `tsc --noEmit` | **PASS exit0, zero diagnostics** | STEP 07.3 fixed the historical16 errors |
| Audit-script-inclusive typecheck | **PASS exit0, zero diagnostics** | Temporary project config, removed after execution |
| `prisma validate` | **PASS exit0** | No generate, migrate, reset or schema write |
| `git diff --check` on existing tracked worktree | **FAIL** on pre-existing `prisma/schema.prisma:1251` blank line at EOF | Unrelated schema work preserved; not fixed or claimed clean |
| Existing write-capable suites / Postman / browser | **NOT RUN in 08.0** | Would create/mutate fixtures or financial state; historical results not relabeled as current |

Commands executed:

```powershell
npx.cmd --no-install tsx scripts/audit_step08_0_readonly.ts
node scripts/audit_step08_0_source_probes.cjs
npx.cmd --no-install tsc --noEmit
npx.cmd --no-install prisma validate
# Additional temporary tsconfig included audit_step08_0_readonly.ts plus src.
```

Installed tools only; no new packages. Windows tsx/Prisma checks required unrestricted
local execution because of the established sandbox's Windows user/tool restrictions;
the database operations themselves remained explicitly READ ONLY.

Historical STEP 07.3 evidence reports190 established backend cases plus eight acceptance
groups and one isolated local browser/worker scenario passing. That report also
withholds independent live-provider delivery acceptance. These are references, not
newly executed 08.0 results, and cannot hide the filter failure found here.

## 6. Principal findings and decisions

1. **Reuse existing Admin APIs.** Overview/monthly revenue, dashboard summary and
   coupon analytics are implemented, consumed and service-query verified here.
2. **Reuse all six Teacher APIs.** Default calls run; course filter has a proven
   mapped-enum bug, and time/method/deleted-history semantics need targeted work.
3. **Do not call existing Order listing missing.** Teacher/Admin sales lists exist;
   add payment columns/filters, fix >100-course truncation and Frontend first100-order
   filtering. A single authorized sales-detail read is a narrow justified future gap.
4. **Do not confuse sales with bank cash.** Completed Order.total sums already include
   valid SePay settlements once. CreatedAt is creation cohort, not payment day;
   manual/free/null-method Orders are mixed. Proposed recognizedAt/legacy fallback
   needs owner approval, not historical data rewrites.
5. **Legacy financial safety first.** Manual reset/concurrent approval can repeat
   effects. Remove-student requests deletion of all user/course Orders. Current
   SePay PUT denial and live ledger FK RESTRICT protect linked verified payments;
   the current kick path then rolls back instead of revoking access cleanly.
6. **No critical SePay compromise fabricated.** The audit establishes HIGH legacy
   safety/reporting issues, not successful deletion/double-settlement of linked SePay
   payments. Exact source/in-memory reproductions and FK distinction are documented.
7. **No new financial architecture.** Reuse functional repositories, transaction-aware
   services, Prisma-generated types, existing Zod boundaries and auth patterns.
   New reporting endpoints/DTOs in the roadmap are proposals only.

## 7. Unresolved issues / limitations

- Confirmed source/runtime defects remain unfixed because this task is audit-only.
- New reporting time basis, timezone, deleted-course history and legacy fallback
  semantics require owner decision. Existing DTO defaults cannot silently change.
- Actual mutating race behavior was demonstrated with source + mocks, not a live
  database concurrency stress test. No historical record was used as a write fixture.
- Full HTTP RBAC/Frontend browser acceptance, real-volume EXPLAIN/load checks and CSV
  security/performance belong to later approved isolated implementation tests.
- Legacy null paidAt/method and orphan Orders cannot be made exact by inference.
- API Key/dashboard compatibility, external SePay API, webhook provenance and real
  transfer were not checked or initiated in this audit.
- Handbook and legacy comments contain stale rejection/delete statements. Only the
  permitted payment documentation correction was made; wider docs/Frontend changes
  require their subsequent scope.

## 8. Exact recommendation for STEP 08.1

Approve **existing commerce-path safety and minimal API repairs only**:

- Atomic, locked manual status transitions with an approved transition matrix;
  preserve SePay manual-mutation rejection and enrollment progress.
- Decouple enrollment revocation from Order/ledger deletion after approving entitlement
  and sold-counter semantics; no automatic refunds or financial reversals.
- Add paymentMethod/paymentCode/paidAt/expiresAt to existing Order-list DTOs and disable
  manual SePay actions in the corresponding Admin/Teacher UI.
- Replace truncated teacher-course enumeration with relational author scoping; bound
  list query validation/sort; fix mapped CourseStatus filtering.
- Approve financial definitions/date-policy test matrix for 08.2; do not create revenue
  endpoints, CSV, payouts or dashboards in 08.1.

Detailed functions, field names, tests, dependencies and 08.2–08.4 deliverables are in
the roadmap. **Stop after STEP 08.0; no 08.1 implementation has begun.**
