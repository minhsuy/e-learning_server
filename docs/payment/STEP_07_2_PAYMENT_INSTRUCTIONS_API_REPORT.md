# STEP 07.2 — Read-only payment instructions API report

Date: 2026-11-17 (Asia/Saigon). Scope: the necessary authenticated recovery endpoint
and its tests/docs only. Existing payment settlement/matching/webhook remains intact.

## Source audit and implementation

Both repositories are available. Prior STEP 07.1 documented that F5 discarded the
module-memory checkout handoff while status/list APIs could not rebuild instructions.
Current source audit found an untracked endpoint scaffold already present in
`payment.route.ts`, `payment.controller.ts`, `paymentHttp.service.ts` and `payment.model.ts`.
This task reused and verified those components, added route-level `Cache-Control:
no-store` before authentication (including error responses), and completed endpoint
coverage, actual frontend integration and mirrored API documentation.

The user's STEP 07.2 section 8 explicitly authorizes this narrow backend capability.
No unrelated migration gate was advanced. No new Prisma model/migration, dependency,
financial matching rule, webhook security setting or environment secret was changed.

## Contract

**GET `/api/payments/orders/:orderId/instructions`**, UUID parameter, Bearer JWT.
No request body. HTTP 200 envelope: `{success:true,data:{status,order,payment}}`.

- `status`: same projection/semantics as existing payment status API.
- `order`: id, code, nullable courseId/course, original amount/discount/total and compact
  course title/slug/image. No student profile, coupon internals or financial ledger.
- `payment`: same VietQR fields as checkout, or null when not eligible.
- Errors: existing JWT/validator envelopes; sanitized payment errors for 403/404/503/500.
- All responses no-store. No payment code generated and no expiration extension.

Full examples/types/error policy are in
[SEPAY_PAYMENT_INSTRUCTIONS_API.md](../../api/payment/SEPAY_PAYMENT_INSTRUCTIONS_API.md),
mirrored byte-for-byte to the frontend. Existing API docs link to this addition;
checkout/status/webhook contracts remain unchanged.

## Architecture, authorization and read-only guarantees

Existing route UUID validator/JWT middleware → thin controller → payment HTTP service →
functional payment/enrollment repositories → Prisma singleton are retained. Existing
payment/order Zod schemas and generated Prisma payloads are reused. The recovery DTO
is an explicit minimal read projection, not a duplicate entity model. Frontend adds
its corresponding types/service through the centralized API client only.

`readAuthorizedPaymentStatus` checks persisted ACTIVE actor, Order existence and owner
or persisted ADMIN role before reading bank configuration/returning a summary. Merely
claiming ADMIN in the JWT cannot grant cross-user access. Anonymous/inactive/cross-user
and malformed UUID requests fail without bank data. No ledger/inbox payload or secret
is serialized. Payment-page errors suppress unauthorized order/recipient display.

Instructions require pending Order/state, SePay method, positive amount, code/deadline,
future expiry and available approved course; recorded manual review blocks instructions.
Completed/free/expired/manual/rejected/review/ineligible Orders return payment=null.
Config is loaded only for an authorized eligible purchase; unavailable config maps to
a safe 503. Existing `buildVietQRPaymentInfo` enforces whole-VND amounts.

The service runs existing serializable transaction reads. It calls no creation,
completion, enrollment mutation, inbox retry or code-generation primitive. Snapshot
tests verify unchanged Orders/Coupons/Enrollments/PaymentTransactions/WebhookEvents
after repeated retrieval. Fresh status polling takes precedence over an older recovery
snapshot in the browser; countdown zero hides old instructions and asks backend again.

Recipient comes from the existing current validated bank configuration. Existing Order
has no historical recipient snapshot, so equality across a future configuration rotation
cannot be guaranteed without separately approved persistence work. This task verified
unchanged-config equality, not invented historical bank data.

## Files affected

- Source: `src/routes/payment.route.ts` no-store policy. Existing scaffold components
  participating in this endpoint: `src/controller/payment.controller.ts`,
  `src/services/paymentHttp.service.ts`, `src/models/payment.model.ts`.
- Added `scripts/test_step07_2_payment_instructions.ts` and
  `scripts/run_step07_2_isolated_regressions.ts`.
- Added actual local diagnostics `scripts/verify_step07_2_checkout.ts`,
  `scripts/verify_step07_2_browser.mjs`, and `scripts/tsconfig.step07_2.json`.
- Added this report and `api/payment/SEPAY_PAYMENT_INSTRUCTIONS_API.md`; linked from
  `api/payment/SEPAY_PAYMENT_API.md`. Copied endpoint contract to frontend; frontend
  source changes are documented in its own STEP_07_2 reports.
- Sanitized `docs/payment/logs/STEP_07_2_*.log` evidence. No credential/recipient dump.

## Endpoint suite: 12 cases, PASS

1. Owner retrieves exact persisted payment/summary; no-store and unchanged snapshot.
2. Anonymous and invalid JWT denied.
3. Other student and forged ADMIN claim denied without recipient projection.
4. Persisted active ADMIN allowed.
5. Missing Order 404; malformed UUID 400.
6. Repeated reads preserve original code/total/deadline, ledger and zero enrollment.
7. Expired fixture: expired state, payment null, no mutation.
8. Completed fixture: no stale instructions or invented entitlement.
9. Rejected fixture: no QR.
10. Manual fixture: no recipient/config projection.
11. Synthetic review ledger: manual_review and null instructions, no read mutation.
12. Inactive owner denied.

Only generated synthetic fixture IDs are mutated by test setup/cleanup. Completed/
review states above are test fixtures, not manual changes to real financial records.
Exact cleanup restores the original test DB snapshot; real provider audit is not deleted.

## Regression isolation incident and resolution

Initial development-DB attempt: instructions 12/12, STEP 03 44/44 and STEP 04 53/53
passed. STEP 05 reported **51 passed, 1 failed**, at cleanup snapshot comparison.
The normal backend was initially confirmed stopped, but subsequently reappeared on
port 3002 with a new runtime/watcher during the test run. Therefore isolation was no
longer established; the first snapshot mismatch is retained as a failed attempt, not
reclassified as passing or repaired by altering historical records. The exact changed
historical row/cause was not established from the hash alone.

To avoid repeating that risk, created a **new local database**
`tmdemy_step072_test_3c3113fd0a24`, applied the existing 17 migrations there and used
process-local DATABASE_URL only in child test commands. No .env switch, reset, drop,
TRUNCATE or live worker activity against those fixtures. Test DB is retained.

The old Order suite references fixed historical IDs. Its first empty-DB run passed
26/29 but lacked the duplicate-completed/self-purchase/orphan preconditions. Added
synthetic users/course/Orders at those IDs only inside the new DB; no historical
rows or credentials were copied. Existing assertions remained unchanged. Final run
passes 29/29 and preserves those synthetic baseline rows.

## Final actual commands/results

Backend cwd `D:\e-learning-project\e-learning_server`:

```powershell
$env:STEP072_TEST_DATABASE = 'tmdemy_step072_test_3c3113fd0a24'
npx.cmd --no-install tsx scripts/run_step07_2_isolated_regressions.ts
npx.cmd --no-install prisma validate
npx.cmd --no-install tsc --noEmit
npx.cmd --no-install tsc --noEmit -p scripts/tsconfig.step07_2.json
```

The runner invokes, sequentially in the isolated database:

```powershell
npx.cmd --no-install prisma migrate deploy
npx.cmd --no-install tsx scripts/run_step07_2_isolated_regressions.ts --seed
npx.cmd --no-install tsx scripts/test_step07_2_payment_instructions.ts
npx.cmd --no-install tsx scripts/test_step03_sepay_payment_core.ts
npx.cmd --no-install tsx scripts/test_step04_sepay_webhook.ts
npx.cmd --no-install tsx scripts/test_step05_payment_reliability.ts
npx.cmd --no-install tsx scripts/test_order_eligibility.ts
```

| Final check | Result |
| --- | --- |
| Instructions suite | 12 cases pass, exit 0; original snapshot preserved |
| STEP 03 | 44/44 pass, exit 0 |
| STEP 04 | 53/53 pass, exit 0 |
| STEP 05 | 52/52 pass, exit 0; snapshot preserved |
| Order eligibility | 29/29 pass, exit 0 |
| Total endpoint + regressions | **190 cases passed** |
| Existing 17 migrations applied in isolated DB | PASS, exit 0 |
| Prisma validate | PASS, exit 0 |
| Backend tsc / diagnostic-inclusive tsc | Both FAIL, exit 2; same 16 baseline lines, zero added diagnostics |
| Frontend tests / tsc / lint / production build | 118 tests pass / exit 0 / exit 0 (46 warnings) / exit 0 |

Local real integration diagnostics:

```powershell
npx.cmd --no-install tsx scripts/verify_step07_2_checkout.ts
node.exe scripts/verify_step07_2_browser.mjs
```

PASS: real password login 200, checkout 201 then reuse 200, instructions GET 200 and
no-store, original amount/code/recipient/expiry/QR, one Order and no premature enrollment.
Real Edge against built Next :3100 and actual Express :3002 loads VietQR and restores
the same full payment object after F5 with no extra checkout POST. Cross-user status
and student diagnostics return 403. Actual fixture Order:
`89a08397-1792-483a-9d83-106082b73514`, total 100000 VND. Retained local audit fixture;
no provider transfer/webhook simulation. A separate visual browser harness verifies
all UI states with explicit synthetic data; its screenshots are not provider evidence.

## Security review and remaining limitations

PASS owner/admin policy, UUID validation, forged-role denial, minimal projection,
no-store, read-only integrity and backend-gated access. No credential copied into the
frontend, no authentication weakened, no new payment provider endpoint invoked.
Normal backend was restored on 3002 after it was found stopped; unrelated ngrok,
Prisma Studio and frontend dev processes were preserved.

Backend compilation still fails its known baseline. Historical bank-configuration
rotation and a safe explicit Test Mode UI indicator are not provided by the current
schema/contract. No provider settlement, redelivery or purchased learning access was
re-tested in STEP 07.2. Owner reports prior successful SePay testing; this remains
distinct from new evidence. No production readiness or deployment claim. Stop after
STEP 07.2; STEP 07.3 needs separate authorization.

Final local runtime: frontend built version serves on port 3000; owned QA port 3100
was stopped after browser checks. Backend :3002 anonymous instructions request returns
401 with `Cache-Control: no-store`. Backend/frontend instructions contract files have
identical hashes. Runtime PIDs are temporary and should be rediscovered before stopping.
