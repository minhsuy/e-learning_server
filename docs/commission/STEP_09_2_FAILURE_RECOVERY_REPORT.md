# STEP 09.2 — Failure Recovery, Atomic Rollback & Durable Retry Report

> **Phase:** STEP 09.2 — Commission Engine & Payment Lifecycle Integration  
> **Repository:** `D:\e-learning-project\e-learning_server`  
> **Scope:** Transaction atomicity, failure taxonomy, `PaymentWebhookEvent` (`payment_webhook_events`) durable recovery, redaction guarantees, and operational runbooks.

---

## 1. Atomic Settlement & Commission Rollback Contract

In STEP 09.2, eligible commission recognition (`recognizeOrderCommissionTx`) executes **inside the exact same PostgreSQL `Serializable` database transaction** (`runPaymentTransaction`) as successful SePay order settlement in [payment.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/payment.service.ts):

1. `Order` transitions `PENDING -> COMPLETED` (`paidAt = settledAt`).
2. `Enrollment` is created/verified idempotently.
3. `Coupon.usedCount` is incremented (if applicable) and `Course.sold` is incremented.
4. `PaymentTransaction` is persisted as `SUCCESS` (linked to `orderId`, `sepayTransactionId`, `webhookEventId`).
5. `recognizeOrderCommissionTx` acquires shared coordination locks (`pg_advisory_xact_lock_shared('commission:global-policy')` + `commission_config_state FOR SHARE` + `courses FOR NO KEY UPDATE`), reads authoritative DB timestamp `clock_timestamp()`, resolves activation window and policy, creates `TeacherEarning`, and (when `teacherAmount > 0`) creates `TeacherLedgerEntry (EARNING_RECOGNIZED)`.
6. PostgreSQL `DEFERRABLE INITIALLY DEFERRED` constraint trigger `trg_teacher_earnings_require_recognized_ledger` runs at `COMMIT` to prove no positive `TeacherEarning` commits without a matching `EARNING_RECOGNIZED` ledger entry.

**Guarantee:** If **any** step in (1)–(6) fails — including missing/ambiguous policy while enabled, course/teacher integrity error, fractional-VND incompatibility, ledger insert fault, deferred trigger rejection, or unrecovered serialization conflict — PostgreSQL aborts the entire transaction:

- `Order.status` remains `PENDING` (`paidAt` unchanged).
- `PaymentTransaction` is **NOT** persisted.
- `Enrollment` is **NOT** created.
- `Course.sold` and `Coupon.usedCount` are **NOT** incremented.
- `TeacherEarning` and `TeacherLedgerEntry` are **NOT** persisted.
- Zero split-brain or partial financial state can ever commit.

> **Operational Reality:** A database rollback never reverses an external bank transfer that already occurred. Preserving the durable `PaymentWebhookEvent` (`payment_webhook_events`) inbox row guarantees every received payment remains traceable and recoverable.

---

## 2. Failure Classification & Handling Matrix

| Failure Class | Example Trigger | Inside Settlement Transaction | Retried In-Process (`runPaymentTransaction`)? | Durable `PaymentWebhookEvent` Worker Behavior |
|---|---|---|---|---|
| **Transient Serialization / Deadlock Conflict** | PostgreSQL `40001` (`serialization_failure`), `40P01` (`deadlock_detected`), Prisma `P2034`, `P2002`, or `P2010` wrapping `40001`/`40P01` | Aborts attempt; retries with fresh `SERIALIZABLE` snapshot and fresh `clock_timestamp()` | **Yes** (up to `MAX_PAYMENT_TX_RETRIES = 4` with jittered backoff; emits `settlement_transaction_retry` / `settlement_retry_exhausted`) | If retries exhausted, `PaymentWebhookEvent` transitions to `FAILED` with scheduled `nextRetryAt` (or `exhausted` review message after max worker attempts) |
| **Commission Configuration Error** (`CommissionConfigurationError`) | Commission is enabled at `clock_timestamp()`, but 0 policies cover `settledAt` (`COMMISSION_POLICY_MISSING`) or >1 policy/activation window overlaps (`COMMISSION_POLICY_AMBIGUOUS`) | Rolls back entire settlement atomically; never swallowed as silent skip | **No** (`CommissionDomainError` passes straight through `runPaymentTransaction`) | Caught by `processStoredSepayEvent`; persists `status = 'FAILED'` with redacted `lastError`: `'Commission configuration unavailable; safe to retry'` (or `'Commission configuration review required; processing attempts exhausted'` when exhausted) |
| **Commission Integrity Error** (`CommissionIntegrityError`) | Course not found / missing author, fractional-VND order monetary value, mismatched currency, or violated ledger invariant | Rolls back entire settlement atomically | **No** (`CommissionDomainError` passes straight through) | Caught by `processStoredSepayEvent`; persists `status = 'FAILED'` with redacted `lastError`: `'Commission integrity validation failed; safe to retry'` (or `'Commission integrity review required; processing attempts exhausted'` when exhausted) |
| **Mid-Transaction Persistence / Ledger Fault** | Simulated fault after `TeacherEarning` creation before `TeacherLedgerEntry` insert, or DB constraint/deferred trigger violation | Rolls back entire settlement including `Order`, `PaymentTransaction`, `Enrollment`, and `TeacherEarning` | **No** (unless transient DB error) | `PaymentWebhookEvent` remains durable (`FAILED` + `nextRetryAt`) for retry once fault clears |
| **Duplicate / Replay Delivery** | Duplicate `sepayTransactionId` or already-completed `Order` with existing `TeacherEarning` | Existing `PaymentTransaction` short-circuits cleanly; `recognizeOrderCommissionTx` verifies existing `TeacherEarning` + ledger completeness before returning `ALREADY_RECOGNIZED` | N/A | Marked `PROCESSED` / duplicate safely without creating duplicate `TeacherEarning` or `TeacherLedgerEntry` |
| **Non-Eligible Settlement** | Feature disabled (`FEATURE_DISABLED`), manual bank transfer, free 0 VND order, underpaid/overpaid/mismatched transfer | Commission skipped cleanly (or existing payment mismatch/review path runs unchanged) | N/A | Existing SePay settlement / manual review semantics 100% preserved |

---

## 3. Verified Recovery Scenarios

Both mandatory failure-recovery paths were verified end-to-end against PostgreSQL 16.11 in [test_step09_2_commission_recognition.ts](file:///D:/e-learning-project/e-learning_server/scripts/test_step09_2_commission_recognition.ts):

### 3.1 Missing Active Policy While Enabled (`H1`)
1. Commission activation is enabled, and the active policy window ends in the past (leaving no effective policy at `clock_timestamp()`).
2. A valid SePay webhook arrives via `ingestSepayWebhookEvent` + `processStoredSepayEvent`.
3. `resolveEffectiveCommissionPolicyAtTx` throws `CommissionConfigurationError (COMMISSION_POLICY_MISSING)`.
4. **Verified rollback state:**
   - `Order.status === 'PENDING'` (not `COMPLETED`).
   - `PaymentTransaction` count for the order === `0`.
   - `Enrollment` count === `0`.
   - `TeacherEarning` count === `0`.
   - `TeacherLedgerEntry` count === `0`.
   - `PaymentWebhookEvent.status === 'FAILED'`, `attemptCount >= 1`, `nextRetryAt !== null`, and `lastError === 'Commission configuration unavailable; safe to retry'` (strictly redacted; zero bank account numbers, zero auth tokens, zero raw webhook payloads).
5. Admin restores an active policy via `replaceCommissionPolicyService`.
6. Operator/worker replays the stored `PaymentWebhookEvent` via `processStoredSepayEvent(eventId)`.
7. **Verified recovery state:**
   - `Order.status === 'COMPLETED'`.
   - `PaymentTransaction.status === 'SUCCESS'`.
   - `Enrollment` created (`1` row).
   - `TeacherEarning` created (`1` row, `PENDING`, exact 70/30 split).
   - `TeacherLedgerEntry` created (`1` row, `EARNING_RECOGNIZED`).
   - `PaymentWebhookEvent.status === 'PROCESSED'`.

### 3.2 Mid-Transaction Failure After `TeacherEarning` Before Ledger Insert (`I1`)
1. Using the test-only (`NODE_ENV === 'test'`), non-HTTP fault hook (`__setCommissionRecognitionFaultHookForTest`), an error is thrown strictly after `TeacherEarning` insert and before `TeacherLedgerEntry` insert.
2. **Verified rollback state:**
   - Entire settlement rolls back: `Order` stays `PENDING`, `0` `PaymentTransaction`, `0` `Enrollment`, `0` `TeacherEarning`, `0` `TeacherLedgerEntry`, `Course.sold` unchanged.
3. Fault hook is cleared and the same SePay event is retried.
4. **Verified recovery state:**
   - Settlement completes cleanly with exactly `1` `Order (COMPLETED)`, `1` `PaymentTransaction (SUCCESS)`, `1` `Enrollment`, `1` `TeacherEarning`, `1` `TeacherLedgerEntry`.

### 3.3 Deferred Ledger Integrity Guard (`J1`)
Even if a rogue code path inserts a positive `TeacherEarning` (`teacher_amount > 0`) inside a transaction and commits without inserting a matching `EARNING_RECOGNIZED` ledger entry, PostgreSQL deferred constraint trigger `trg_teacher_earnings_require_recognized_ledger` aborts the commit with:
`Positive TeacherEarning cannot commit without a matching EARNING_RECOGNIZED ledger entry`.

---

## 4. Structured Diagnostics & Redaction Guarantees

Post-commit structured logging is implemented in [commissionDiagnostics.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/commissionDiagnostics.service.ts):

- Emits strictly **after** transaction commit or rollback/retry so rolled-back attempts never emit misleading recognition logs.
- Covers all 9 structured JSON operational event types:
  1. `commission_recognized`
  2. `commission_already_recognized`
  3. `commission_feature_disabled`
  4. `commission_skipped`
  5. `commission_configuration_error`
  6. `commission_snapshot_validation_failed`
  7. `commission_ledger_integrity_failed`
  8. `settlement_transaction_retry`
  9. `settlement_retry_exhausted`
- **Redaction contract:** Only safe operational metadata (`component`, `event`, internal UUIDs `orderId`/`paymentTransactionId`/`earningId`, `policyVersion`, `outcome`, `reason`, `errorCode`, `retryAttempt`, `durationMs`) is logged. Zero bank account numbers, zero webhook raw bodies, zero authorization headers/API keys, zero student emails, and zero PII are logged or written into `PaymentWebhookEvent.lastError`.

---

## 5. Operational Recovery Runbook

If monitoring alerts on `commission_configuration_error` or `PaymentWebhookEvent` failures with `lastError = 'Commission configuration unavailable; safe to retry'`:

1. **Inspect configuration state (read-only):**
   - Query `commission_activation_windows` (`WHERE effective_until IS NULL`) and `commission_policies` (`WHERE effective_until IS NULL`).
   - Confirm whether activation is intentionally enabled and whether a single valid `CommissionPolicy` covers `NOW()`.
2. **Remediate configuration:**
   - If policy is missing or expired, insert/replace an active policy via `bootstrapInitialCommissionPolicyService` (for initial v1) or `replaceCommissionPolicyService` (for v2+).
   - If commission should not be active yet, disable activation via `setCommissionActivationStateService({ enabled: false, ... })`.
3. **Replay failed webhook events:**
   - Allow the existing `sepayWebhookWorker.service.ts` retry loop to reprocess `FAILED` events with scheduled `nextRetryAt`, or trigger replay via the existing admin payment webhook retry mechanism.
4. **Verify post-recovery invariants:**
   - Execute the read-only SQL reconciliation queries in [STEP_09_2_RECOGNITION_RECONCILIATION_REPORT.md](file:///D:/e-learning-project/e-learning_server/docs/commission/STEP_09_2_RECOGNITION_RECONCILIATION_REPORT.md) to confirm `0` anomalies.
