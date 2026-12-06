# STEP 07.3 — TypeScript baseline cleanup

Date: 2026-11-18 (Asia/Saigon). Final source and diagnostic-inclusive compiler: PASS.

## Before

Executed `npx.cmd --no-install tsc --noEmit`: exit **2**, exactly **16** diagnostics,
matching STEP 07.2's baseline. Original log: `logs/STEP_07_3_typecheck_before.log`.

| Original location | Error/root cause |
| --- | --- |
| admin.controller.ts:29,45,76,84,98 | TS2322: Express 5 default params can be string or string[], services require a single string |
| category.controller.ts:29 | Same single id parameter mismatch |
| chapter.controller.ts:16,29,39,49 | Same courseId/id mismatch |
| course.controller.ts:9 | Same single slug mismatch |
| teacher.controller.ts:22,39 | Same single course id mismatch |
| comment.controller.ts:11 | TS2459: unused updateCommentContent import names a repository helper not exported by the service |
| category.service.ts:219,220 | TS2339: parsed updateCategoryInputSchema does not contain legacy _destroy |

## Fixes

The 13 parameter errors use precise existing Express Request generics:
`Request<{id:string}>`, `Request<{courseId:string}>` or `Request<{slug:string}>` on
the affected handlers. Routes are existing single-segment params; validation stays
unchanged. No array coercion, arbitrary cast, new UUID helper or compiler suppression.
Runtime HTTP behavior remains on the same service paths/envelopes/status codes.

Removed the unused `updateCommentContent` import from comment controller. The actual
edit action still calls `updateCommentService`; no repository helper was exported to
bypass service authorization.

Category updates use the model's normalized `isDestroyed` boolean only. Zod already
stripped unknown `_destroy`, so the dead branch could never execute. Removing it
preserves actual behavior; it does not silently introduce legacy flag semantics.
The older middleware accepting `_destroy` while the model strips it is documented
legacy debt, outside payment changes; it is not hidden with `any`.

## Scope and validation

Changed baseline files: admin/category/chapter/course/teacher/comment controllers and
category service. No strict setting/dependency/physical schema changed. Existing
legacy `any` outside these narrow edits was not broadly refactored; none added for fixes.

Additional security changes to payment/CORS/lesson reads are documented separately,
not presented as baseline compiler repairs. Existing public/study/user models and
generated Prisma types support the new guards.

Final commands:

```powershell
npx.cmd --no-install tsc --noEmit
npx.cmd --no-install tsc --noEmit -p scripts/tsconfig.step07_3.json
```

Both exit **0**, **0 diagnostics**. Logs: `STEP_07_3_typecheck_after.log` and
`STEP_07_3_diagnostic_typecheck.log`. The latter explicitly includes new acceptance/
evidence/E2E diagnostics omitted by the project's src-only compiler include.

A first diagnostic-inclusive attempt found two TS7034/TS7005 implicit array-inference
errors in the new evidence script, not the old baseline. Replaced the evolving empty
array with typed inference from Promise.all/map. That failed attempt is retained as
`STEP_07_3_diagnostic_attempt1_FAILED.log`; it is not counted as a passing check.

Regression evidence: 190 established payment/Order cases plus 8 targeted acceptance
groups, including actual category normalization, course/admin/teacher route updates,
chapter CRUD, authorized/unauthorized comment edits and paid lesson access. Tests use
the isolated database, synthetic IDs and exact cleanup. No production data change is
used to make compilation/tests pass. See backend test report for final counts/logs.
