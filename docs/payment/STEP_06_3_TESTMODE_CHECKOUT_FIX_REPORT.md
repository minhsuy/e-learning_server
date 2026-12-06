# STEP 06.3 — SePay Test Mode configuration and real local checkout

Date: 2026-11-17 (Asia/Saigon). Backend repository only.

| Outcome | Actual status |
| --- | --- |
| CONFIGURATION VALIDATED | PASS — existing Zod validator, owner-confirmed base Test Mode recipient |
| REAL LOCAL CHECKOUT VERIFIED | PASS — HTTP 201 followed by HTTP 200, same pending Order |
| SEPAY TEST MODE WEBHOOK NOT VERIFIED | Dashboard key/account/filter configuration and provider delivery were not independently inspected |
| REAL BANK TRANSFER NOT VERIFIED | No transfer initiated |

## 1. Objective

Resolve the previous paid-checkout configuration blockage and verify the existing
backend produces consistent VietQR instructions using the owner's MB Bank Test Mode
base account. No payment feature, settlement redesign, frontend change or deployment.

## 2. Original HTTP 503 cause

The previous configuration failed `sepayConfigSchema` at `bankBin` because
`SEPAY_BANK_BIN` did not match `/^[A-Za-z0-9]+$/`. On a paid purchase,
`createSepayOrderService` called `getSepayConfig()` before inserting the Order.
The resulting ZodError was converted by `createPaymentCheckoutService` to status
503 and then by `paymentHttpErrorHandler` to:

```json
{"success":false,"error":"Payment service temporarily unavailable"}
```

The earlier database/authentication checks were healthy. No application defect
requiring production-source changes was found. This report follows the historical
`STEP_06_CHECKOUT_BACKEND_FIX_REPORT.md`; that report records the earlier blocked state.

## 3. Confirmed local Test Mode configuration

At the first inspection in this task, all five owner-authorized values were
**already corrected in `.env`**. They matched the owner's supplied MB Bank BIN,
base test account, holder name, `DH` prefix, and 30-minute expiry. The account is
the supplied base test recipient, not the separate VA. Full account/name values
are omitted from this report.

| Setting | Validation result |
| --- | --- |
| `SEPAY_BANK_BIN` | Matches owner-confirmed MB Bank BIN `970422`; existing alphanumeric validation passes |
| `SEPAY_BANK_ACCOUNT` | Exact match to owner-supplied base test account; existing 1–19 character alphanumeric validation passes |
| `SEPAY_BANK_ACCOUNT_NAME` | Exact match to owner-supplied holder name; trimmed length validation passes |
| `SEPAY_PAYMENT_CODE_PREFIX` | `DH`; generates eight numeric suffix digits |
| `SEPAY_PAYMENT_EXPIRY_MINUTES` | `30`; existing integer/range validation passes |
| `SEPAY_QR_TEMPLATE` | Absent; existing optional default `compact2` is valid |

Local safety checks: `NODE_ENV` is not production, DATABASE_URL points to local
PostgreSQL database `tmdemy`, and the owner explicitly identified this recipient
as their MB Bank SePay Test Mode base account. This is owner-confirmed account
identity, not an independent provider-dashboard verification.

Checkout has no separate provider sandbox switch: it constructs a URL from local
recipient configuration. External reconciliation's separate environment defaults
to sandbox and its enabled flag defaults to false. Neither setting authenticates
the configured bank account with SePay.

## 4. Mandatory files inspected

- `.env.example` and `.env` names/presence/matches only; no full environment dump.
- `src/services/sepay.service.ts` and `src/models/payment.model.ts`.
- `src/services/sepayOrder.service.ts`, `paymentHttp.service.ts`, and `payment.service.ts`.
- `src/repositories/payment.repository.ts` and `src/routes/payment.route.ts`.
- `api/payment/SEPAY_PAYMENT_API.md`.
- `docs/payment/STEP_06_CHECKOUT_BACKEND_FIX_REPORT.md`.
- `scripts/verify_step06_checkout_config.ts`.
- Related `order.model.ts`, reconciliation config reader, backend entry point,
  nodemon config, TypeScript config and existing STEP 05 test run guide.

## 5. Files modified

- `scripts/verify_step06_checkout_config.ts`: strengthened real HTTP verification
  and original-data snapshot checks; fixed its previously unexecuted success
  branch's use of a Date-based domain schema on JSON timestamps.
- Added this report.
- Added sanitized `docs/payment/logs/STEP_06_3_*.log` files for real checkout,
  STEP 03/04/05 and Order regressions, Prisma validate/status, project TypeScript,
  and diagnostic TypeScript checks.

No application source, API contract, dependencies, Prisma schema, or frontend was
modified. Existing workspace changes were preserved. `.env` remains Git-ignored;
it was not staged or committed. No Git commit was made.

## 6. Configuration correction handling

No `.env` rewrite was necessary: all five requested values already matched. A
private byte-hash comparison before and after verification confirmed that the
entire file was unchanged. Existing JWT/database settings, API Key, older API
Token variable, and all unrelated configuration were preserved.

No environment switch was performed by this task, so no pre-edit backup was
needed or created. Do not reuse these local Test Mode recipient settings in a
production deployment. If the same `.env` is later reused for another environment,
privately back it up before switching and explicitly verify the intended recipient
and webhook key; this task does not establish production configuration safety.

## 7. Backend restart

Identified the original listener on port 3002 as this repository's
`src/index.ts` runtime PID 24412, under tsx PID 6956, command wrapper PID 18260,
and nodemon PID 25320. Only that confirmed backend chain was stopped. Unrelated
Node/Frontend processes were not terminated.

The normal worker remained stopped during the synthetic regression suites as
required by the existing guide. After those suites completed, a single hidden
project nodemon process was started after checking port 3002 was free.

`PORT` was absent from the inspected `.env`. To retain the already-running port
without changing unrelated file configuration, startup and the diagnostic explicitly
used process-local `PORT=3002`. This also means a new terminal should provide
`$env:PORT = '3002'` before running these commands while the file lacks PORT.
Startup logs were redirected to private temporary files; no credential-bearing
startup output was copied into this report.

The new backend accepted the real JWT-authenticated checkout and returned the
corrected configured recipient. This verifies effective runtime loading rather
than relying on nodemon to notice an `.env` edit.

## 8. Actual configuration validation

Ran the existing `getSepayConfig()` in the diagnostic without weakening its Zod
schema. It passed. PostgreSQL `SELECT 1` also passed.

No required checkout variable remains missing. The absent QR template is optional.
The absent optional reconciliation token does not participate in checkout or URL
generation. No SePay API request is necessary to construct these instructions.

## 9. Real HTTP checkout verification

Executed against the restarted real application at `127.0.0.1:3002`:

```powershell
$env:PORT = '3002'
npx.cmd --no-install tsx scripts/verify_step06_checkout_config.ts
```

Exit **0**. Evidence: `logs/STEP_06_3_real_checkout.log`.

| Check | Actual result |
| --- | --- |
| Fresh active local fixture student and approved paid course | PASS; distinct buyer/author UUIDs; backend course price 100000 VND |
| First authenticated POST `/api/payments/checkout` | **HTTP 201** |
| Repeated authenticated POST | **HTTP 200**, `reused=true` |
| Order identity | Same persisted Order ID across both responses |
| Duplicate prevention | Exactly one Order for the fixture purchase after each request |
| Persisted status/method | `PENDING` / `SEPAY_BANK_TRANSFER`, `paidAt=null` |
| Payment code | Matches `^DH\d{8}$`; response and persisted code agree |
| Payment amount | 100000 VND; response Order.total and payment amount agree with persisted Decimal total |
| Premature enrollment | Zero fixture Enrollments after each request |
| Expiry | Response matches persisted expiry; exactly configured 30 minutes after creation |
| Cleanup | Only exact generated UUID fixtures removed; original row snapshots match |

No webhook was sent to the normal backend, no payment was manually completed,
and no enrollment was granted. Existing webhook regression suites exercise only
their own isolated fixtures and local HTTP servers.

## 10. VietQR construction verification

`buildVietQRPaymentInfo` uses validated server configuration plus persisted Order
paymentCode, total and expiresAt. Checkout's existing strict input contract accepts
courseId and optional couponCode; it does not accept a client-selected bank recipient.

Real HTTP assertions passed for:

- HTTPS `img.vietqr.io`, with configured MB Bank BIN, owner-supplied **base** account
  and `compact2.svg` template in the expected path.
- `accountName` decodes to the configured holder name through URLSearchParams.
- `amount` equals persisted Order.total as whole VND.
- `addInfo` and transferContent equal persisted Order.paymentCode.
- Bank metadata matches configuration; JSON payment fields match stored Order data.
- Exactly the three expected query parameters; no username, password or fragment.
  The builder includes no API Key or Token in the URL.

The URL was inspected locally, not fetched. Correct URL construction does not prove
the external image service rendered the QR, that a banking application can pay the
test account, or that SePay delivered a webhook. No external image/API call or real
bank transfer was performed.

## 11. Database safety and diagnostic changes

The diagnostic enforces non-production mode, a loopback database host, and an
expected development/test database name before any write. It creates only fresh
fixture users/course and lets the normal backend create the pending Order.

Added a private full-row SHA-256 snapshot, ordered deterministically, for Orders,
Coupons, CouponCourses, Enrollments, PaymentTransactions and PaymentWebhookEvents.
After exact-ID fixture cleanup, the snapshot matched the pre-test snapshot and
original Order/Enrollment counts matched. No hashes, original records or credentials
were printed. No resets, truncation, broad cleanup or production writes occurred.

The original diagnostic success branch parsed `orderPublicSchema` directly from
HTTP JSON, although its timestamp fields require application `Date` objects. The
script now uses `.pick()` on the existing schema for the fields it actually checks;
the database assertions verify status, method, ownership, paidAt and expiry. This is
a diagnostic correction, not a change to the application model or API serialization.
The diagnostic also now uses the established static model import: its earlier
dynamic relative import produced an additional module-resolution error when the
script was explicitly included in the NodeNext TypeScript check. That diagnostic
error was corrected rather than counted as part of the application baseline.

Relevant order/config models remain reused. No new application model/type or `any`
was introduced. A small test-only payment response projection remains necessary
because no equivalent existing QR response Zod schema is defined. Prisma operations
use the existing singleton and generated types, consistent with project fixture
scripts. Application architecture and settlement matching remain unchanged.

## 12. Regression results

All commands used installed tools with `npx.cmd --no-install` and ran against local
development fixtures. Regression suites ran sequentially while the normal worker
was stopped.

| Command | Actual result |
| --- | --- |
| `tsx scripts/test_step03_sepay_payment_core.ts` | PASS **44/44**, exit 0 |
| `tsx scripts/test_step04_sepay_webhook.ts` | PASS **53/53**, exit 0 |
| `tsx scripts/test_step05_payment_reliability.ts` | PASS **52/52**, exit 0 |
| `tsx scripts/test_order_eligibility.ts` | PASS **29/29**, exit 0 |
| `prisma validate` | PASS, exit 0 |
| `prisma migrate status` | PASS, exit 0; 17 migrations; schema up to date |
| `tsc --noEmit` | FAIL, exit 2; same **16** documented baseline diagnostics |
| Typecheck including checkout diagnostic via temporary project config | FAIL, exit 2; same **16** baseline diagnostics; no diagnostic-script errors |

**178 regression assertions passed, zero failed.** Suites reported their original
business/financial snapshot or count invariants preserved. Their mock provider
transports do not establish live SePay integration.

Full-project diagnostic lines matched `logs/STEP_06_typecheck.log` exactly. Existing
failures concern controller parameter unions, comment service export, and category
`_destroy` references. A nonzero TypeScript exit remains a failure despite no added
diagnostics. The temporary compiler configuration was removed after checking.
No migration/schema edit, Prisma generation, package installation or upgrade ran.

## 13. API Key and optional Token findings

`SEPAY_API_KEY` is present and passes the existing nonempty printable-ASCII/no-comma
validation. The active route retains API Key authentication. No key was printed,
changed, placed in frontend configuration or converted to HMAC. Its equality to
the SePay **Test Mode** webhook dashboard key could not be independently verified.

`API_TOKEN_SEPAY` exists locally. Current code does **not** read this older variable.
STEP 05 explicitly reads `SEPAY_RECONCILIATION_API_TOKEN`, which is absent. No
credentials were copied or treated as interchangeable. External reconciliation
remains disabled by default; its separate environment defaults to sandbox. No
outbound token is required for checkout and no external reconciliation was enabled.

## 14. Provider compatibility limits

The returned recipient exactly matches the owner's supplied MB Bank Test Mode
base account. Independent provider compatibility remains **NOT VERIFIED**: no
dashboard session or actual SePay-delivered Test Mode payload was available.

Existing settlement requires payload.accountNumber to equal the configured account
and rejects a nonempty differing subAccount. No VA-to-base matching was added or
enabled. API Key environment compatibility and account/VA filters still need an
owner dashboard check. An HTTP 201 checkout proves instruction generation, not
bank receipt, webhook authentication, successful settlement or course access.

## 15. Remaining owner actions

1. In SePay **Test Mode**, verify the webhook selects the supplied MB Bank **base**
   account, and that no VA-only filter excludes base-account transactions.
2. Privately compare the dashboard API Key with `SEPAY_API_KEY`; do not assume a
   Live key works in Test Mode. Verify payment-code parsing is `DH` plus eight digits.
3. When separately ready to test provider delivery, use SePay's Test Mode simulation
   against an appropriate pending test Order and inspect authenticated delivery and
   persisted results. This task did not perform or claim that test. Never send real
   funds or manually mark the Order successful as a substitute.
4. Preserve process-local `PORT=3002` when launching from a fresh terminal unless
   the owner separately restores a file-based port setting. No unrelated `.env`
   variable was added in this task.
5. Optional v2 reconciliation requires separate explicit credential/configuration
   authorization if desired later. It is not a checkout blocker.

## 16. Frontend testing readiness

**Ready for local Frontend checkout/UI testing using the current backend Test Mode
configuration.** The backend can now generate consistent VietQR instructions and
reuse a pending paid Order (201/200) with no premature enrollment.

No remaining local checkout blocker was observed. Provider webhook/settlement,
external QR rendering and real bank transfer remain unverified. No API contract
changed, so `api/payment/` was left unchanged. Work stops here: no STEP 07, financial
transfer, deployment or additional feature implementation.
