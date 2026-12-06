# STEP 06 — Checkout backend configuration diagnosis

Date: 2026-11-17 (Asia/Saigon).

**Result: BLOCKED by owner configuration. The current real local configuration
cannot generate a successful VietQR checkout. No application defect requiring a
source-code change was confirmed.**

## 1. Exact root cause

`SEPAY_BANK_BIN` is present but invalid under the existing application schema
`sepayConfigSchema.shape.bankBin`: `/^[A-Za-z0-9]+$/`.
It contains characters outside this permitted set. It is not a numeric BIN,
contains no whitespace or non-ASCII characters, and trimming would not fix it.
The actual value is intentionally omitted. No required variable is missing.

This was verified directly with `getSepayConfig()` and reproduced through the
running backend at port 3002 using fresh local student/course fixtures, unchanged
owner environment and a short-lived local JWT that was never printed.
The only Zod issue was `{ path: ["bankBin"], code: "invalid_string" }`.
PostgreSQL `SELECT 1` succeeded; this observed failure is invalid configuration,
not missing configuration, a database outage, authentication, or course eligibility.

## 2. Error-producing function and condition

The request follows:

`paymentRouter POST /checkout` → JWT/JSON/checkout validation →
`paymentCheckoutController` → `createPaymentCheckoutService` →
`createSepayOrderService` → `getSepayConfig()` → `sepayConfigSchema.parse()`.

For a new eligible purchase with `total > 0`, `createSepayOrderService` reads the
bank configuration inside `runPaymentTransaction` before creating the Order.
The invalid `bankBin` throws a ZodError and rolls back. In
`src/services/paymentHttp.service.ts`, `createPaymentCheckoutService` converts
non-domain failures into `Checkout temporarily unavailable` with statusCode 503.
`src/middlewares/sepayWebhook.middleware.ts`, `paymentHttpErrorHandler`, maps
503 to the exact public message `Payment service temporarily unavailable`.

Existing pending SePay Orders also require valid bank configuration when building
their response. Free checkout deliberately does not need bank configuration.
The API key is checked separately for inbound webhook authentication; it is not
a provider access token and is not required by the local QR URL builder.

## 3. HTTP status and distinction from other failures

Observed twice on the original backend and twice again after restoring it:

```json
{"success":false,"error":"Payment service temporarily unavailable"}
```

HTTP **503**. The same public 503 intentionally hides other operational failures,
so the message alone would not prove a configuration fault. Here, direct schema
validation, successful SQL, eligible fixtures and live HTTP reproduction establish
the actual condition. Known business errors retain their existing 400/401/404/409
mapping, and JWT failures remain 401. No errors were bypassed or reclassified.

## 4. Configuration findings (values redacted)

| Variable | Current finding | Existing expected format |
| --- | --- | --- |
| `SEPAY_API_KEY` | Present; passes existing validation | Nonempty printable ASCII, no whitespace or comma; same inbound key as the owner's Test Mode webhook |
| `SEPAY_BANK_ACCOUNT` | Present; 18 alphanumeric characters; masked suffix `***NXU`; starts with the official VA naming prefix | 1–19 alphanumeric characters; must be the owner-confirmed monitored recipient, not an invented account |
| `SEPAY_BANK_BIN` | Present; INVALID; sole schema failure | Nonempty alphanumeric documented VietQR bank identifier or BIN; for owner-confirmed MB Bank, BIN `970422` |
| `SEPAY_BANK_ACCOUNT_NAME` | Present; passes validation; value omitted | Trimmed nonempty account holder name, at most 100 characters; copied from the correct Test Mode account |
| `SEPAY_PAYMENT_CODE_PREFIX` | Present; valid; equals `DH` | 1–10 uppercase ASCII letters; `DH` gives the required `DH` plus eight digits |
| `SEPAY_PAYMENT_EXPIRY_MINUTES` | Present; valid | Integer from 1 through 1440 |
| `SEPAY_QR_TEMPLATE` | Absent; NOT a failure | Optional alphanumeric/underscore template identifier; application default `compact2` |

The diagnostic process loaded the repository `.env`; these inspected variables
matched its effective environment (no differing inherited override). Arbitrary
environment memory of the existing process was not read; its actual checkout
behavior matched the file-based validation and remained reproducible after restart.
Configured `PORT=3002`; TCP connection and authenticated POST both succeeded.
The original listener was identified as this repository's `src/index.ts` runtime.

The configured account has the `SBSEPAY` prefix, consistent with a SePay VA.
This is **not proof** of which account the owner's SePay dashboard monitors.
No authenticated dashboard/account export was available and no external SePay API
was called. Compatibility with the monitored MB Bank Test Mode base account is
therefore **NOT VERIFIED**. No VA/base substitution was made.

Official references checked during this diagnosis:

- [VietQR bank list](https://www.vietqr.io/api-bank/demo): MB Bank BIN is `970422`.
- [SePay Test Mode bank accounts](https://developer.sepay.vn/vi/tien-ich-khac/test-mode/tai-khoan-ngan-hang).
- [SePay Test Mode VA](https://developer.sepay.vn/vi/tien-ich-khac/test-mode/tao-va).
- [SePay transaction simulation](https://developer.sepay.vn/vi/tien-ich-khac/test-mode/mo-phong-giao-dich).

These public references do not establish the owner's actual monitored account.
Existing settlement checks compare `payload.accountNumber` against configured
`bankAccount` and also reject a nonempty differing `subAccount`. A separate VA
must not be substituted to make configuration appear valid.

## 5. Files changed in this task

- Added this report.
- Added `scripts/verify_step06_checkout_config.ts`: repeatable guarded local HTTP
  diagnostic; never prints QR URLs, full recipient details or JWTs; creates and
  cleans only fresh UUID fixtures.
- Added `docs/payment/logs/STEP_06_real_checkout.log`,
  `STEP_06_step03_regression.log`, `STEP_06_step04_regression.log`,
  `STEP_06_step05_regression.log`, `STEP_06_order_regression.log`,
  `STEP_06_prisma_validate.log`, `STEP_06_prisma_status.log`,
  `STEP_06_typecheck.log`, and `STEP_06_scoped_typecheck.log`.

The workspace already contained substantial tracked and untracked changes before
this task. None were reverted. No application source, `.env`, Prisma schema,
dependency, frontend, or API contract was changed. `api/payment/` needs no contract
update.

## 6. Fix applied

No speculative application fix was applied: rejecting an invalid bank identifier
is correct. The required correction is an owner-authorized configuration change.
No bank credentials were invented, no schema validation relaxed, and no bank
identifier silently normalized or replaced. STEP 03 settlement, STEP 04 API Key
authentication and STEP 05 reconciliation remain unchanged.

## 7. Real local checkout verification

`npx.cmd --no-install tsx scripts/verify_step06_checkout_config.ts` exited 0:
this means the diagnostic successfully reproduced the blockage, **not that
checkout succeeded**. Evidence: `logs/STEP_06_real_checkout.log`.

| Check | Actual result |
| --- | --- |
| Local PostgreSQL connectivity | PASS, real `SELECT 1` |
| Configured backend listener | PASS, TCP/HTTP port 3002 |
| Authorized active synthetic student and approved paid course | PASS, fresh UUIDs; price 100000 VND; buyer differs from author |
| First and repeated POST /api/payments/checkout | Both HTTP 503, exact reported response |
| Order creation/reuse | BLOCKED; zero fixture Orders after each failure |
| `DH########` paymentCode, QR URL, recipient, amount and transfer content | BLOCKED; no successful real-config response |
| Enrollment before confirmation | PASS, zero fixture Enrollments |
| Duplicate Order on repeat failed request | PASS, zero fixture Orders; successful reuse remains unverified with real configuration |
| Cleanup | PASS, exact generated UUID cleanup and original Order/Enrollment counts restored |

The diagnostic includes a success branch for a later owner-corrected configuration:
201 then 200, one persisted Order, `DH########`, VietQR hostname/path and configured
recipient, amount against persisted Order.total, transfer content against
Order.paymentCode, and zero enrollment. That branch **was not executed** in this run.
No QR image was fetched, no transfer made, and no external SePay API called.

## 8. Regression tests and actual results

The project's confirmed backend watchers/runtime were paused before regression
fixtures so the global worker could not consume them. One hidden project nodemon
instance was restored afterward. HTTP reproduction passed again after restoration.

| Command (`npx.cmd --no-install ...`) | Actual result |
| --- | --- |
| `tsx scripts/test_step03_sepay_payment_core.ts` | PASS 44/44, exit 0 |
| `tsx scripts/test_step04_sepay_webhook.ts` | PASS 53/53, exit 0 |
| `tsx scripts/test_step05_payment_reliability.ts` | PASS 52/52, exit 0 |
| `tsx scripts/test_order_eligibility.ts` | PASS 29/29, exit 0 |
| `prisma validate` | PASS, exit 0 |
| `prisma migrate status` | PASS, exit 0; 17 migrations, database schema up to date |
| `tsc --noEmit` | FAIL, exit 2; 16 existing diagnostics |
| `tsc --noEmit -p scripts/tsconfig.step05.json` | FAIL, exit 2; same 16 existing diagnostics |

Total existing regression assertions: **178 passed, 0 failed**. Fixture suites
reported restoration of original business/financial snapshots or counts.
Provider/reconciliation transports in these suites are mocked; these are local
regressions, not external payment verification. STEP 05's real baseline had zero
SePay records and externalStatus NOT_CONFIGURED.

The 16 full-project TypeScript diagnostic lines exactly match
`logs/STEP_05_typecheck.log` (no added/removed diagnostics): admin/category/chapter/
course/teacher controller parameter unions, comment service export, and category
`_destroy` references. These checks remain failing, despite no regression.
Prisma generate, migrations and schema edits were unnecessary and were not run.

## 9. Required owner configuration actions

1. Privately confirm in SePay **Test Mode** the MB Bank account actually selected
   for the webhook. Compare its base account number/name against `.env`; determine
   whether the current VA belongs to it and whether VA-only filters are enabled.
2. If MB Bank is confirmed, authorize/set `SEPAY_BANK_BIN=970422`. This is the bank
   routing BIN, not the recipient account number. Do not use a label containing
   punctuation or a placeholder. No `.env` change has been authorized or applied.
3. Supply/correct `SEPAY_BANK_ACCOUNT` and `SEPAY_BANK_ACCOUNT_NAME` privately only
   if the dashboard comparison requires it. Do not replace the base account with
   a VA automatically. Confirm the Test Mode webhook uses the same inbound API Key
   and `DH` payment-code prefix; these provider settings were not inspected.
4. Restart the backend after editing `.env` (nodemon's configured extension filter
   does not reliably establish that `.env` changes were reloaded). Run the
   diagnostic again to verify 201/200 and QR consistency with the unchanged bank
   validation. Do not initiate a real transfer.

An owner clarification/authorization request was sent during this task; no answer
had arrived when this report was written. The requested secret/environment changes
remain pending, not inferred from elapsed time.

## 10. Frontend integration readiness and architecture audit

**BLOCKED with current real local configuration.** The backend is running and
PostgreSQL is healthy, but paid checkout still returns 503 until bank configuration
is corrected. Successful real-config VietQR generation and monitored-account
compatibility cannot be claimed from synthetic regression tests.

Relevant existing `order.model.ts` and `payment.model.ts`, service/repository
implementations, checkout middleware/controller, singleton and serializers were
inspected. The diagnostic reuses existing order/config validation; no competing
domain model was added. Its small QR response test projection is necessary because
no existing payment-info response Zod schema exists. Database operations in this
fixture script use generated Prisma types and the existing singleton, consistent
with repository test tooling. Application layers were not changed. No new `any`
or unsafe casts, architecture expansion, schema changes or duplicate application
types were introduced. No future payment feature work was performed.
