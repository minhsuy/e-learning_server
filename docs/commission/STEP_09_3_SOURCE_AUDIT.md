# STEP 09.3 — Pre-Implementation Source Audit & Read-Only Local Database Verification

> **Phase:** STEP 09.3 — Ledger, Wallet Balance & Holding Period Release Worker  
> **Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
> **Repository:** `D:\e-learning-project\e-learning_server`

---

## 1. Actual Source Code Findings

Inspected all authoritative schema, repository, service, worker, and lifecycle entry points before writing STEP 09.3 code:

| Area | Actual Baseline State Audited | STEP 09.3 Action |
|---|---|---|
| **Prisma Schema & Migrations** | 20 deployed migrations (`#18` foundation, `#19` hardening + deferred `EARNING_RELEASED` trigger + GiST exclusions, `#20` `CommissionConfigState` singleton + deferred `EARNING_RECOGNIZED` trigger + window validation). | **Zero new migrations required.** All required tables, constraints, triggers, and composite indexes already exist. |
| **Pending Earning Index** | `teacher_earnings_status_available_at_id_idx` (`@@index([status, availableAt, id])`) exists on `teacher_earnings`. | Reused directly for bounded deterministic due-earning candidate discovery (`ORDER BY available_at ASC, id ASC LIMIT :batchSize`). |
| **Ledger Indexes** | `teacher_ledger_entries_teacher_id_created_at_id_idx`, `teacher_ledger_entries_earning_id_idx`, `teacher_ledger_entries_entry_type_created_at_idx`, `uq_teacher_ledger_earning_event`, `teacher_ledger_entries_idempotency_key_key`. | Reused directly for exact SQL wallet aggregation and deterministic ledger pagination (`createdAt DESC, id DESC`). |
| **Existing Ledger Writes** | Only `appendTeacherLedgerEntry` in `commission.repository.ts` (strictly append-only; zero update/delete primitives). | Preserved strictly append-only; added read-only SQL aggregation & pagination primitives. |
| **DB Timestamp Helper** | `getDbAuthoritativeTimestamp(tx)` using `SELECT clock_timestamp() AS now`. | Generalized `tx?: PrismaTransactionClient` so read-only sweeps and `RepeatableRead` snapshots reuse the exact PostgreSQL clock helper. |
| **Worker Lifecycle Pattern** | `src/services/sepayWebhookWorker.service.ts` uses Zod-validated env config, non-overlapping `setTimeout` + `timer.unref()`, startup `schedule(0)`, bounded concurrency, graceful `stop()` awaiting `inFlight`, wired in `src/index.ts`. | Mirrored identically in `commissionReleaseWorker.service.ts` and wired cleanly into `src/index.ts`. |
| **Diagnostics Infrastructure** | `src/services/commissionDiagnostics.service.ts` emits redacted JSON operational logs post-commit. | Extended with 14 STEP 09.3 wallet/release/reconciliation events without creating a second logger. |

---

## 2. Read-Only Local `tmdemy` Database Verification (Section 5)

Executed strictly read-only SQL queries against `DATABASE_URL` (`tmdemy`) with zero mutations:

- **`SELECT current_database()`:** `tmdemy` (`PostgreSQL 16.11, compiled by Visual C++ build 1944, 64-bit`)
- **Applied Migrations:** **`20`** (latest: `20261120210000_commission_recognition_coordination_and_invariants`)
- **`commission_config_state`:** Singleton row present (`id = 1`, `config_version = 1`, `updated_at = 2026-11-20T21:28:39.654Z`)
- **Actual Row Counts:**
  - `commission_policies`: `0`
  - `commission_activation_windows`: `0` *(Commission is **DISABLED**)*
  - `teacher_earnings`: `0`
  - `teacher_ledger_entries`: `0`
  - `orders`: `42`
  - `payment_transactions`: `7`
- **Constraints Verified (`41` total across 5 commission tables):**
  - `22` `CHECK` constraints (`c`)
  - `10` Foreign Keys (`f`, including composite `(earning_id, teacher_id)` ownership FK)
  - `5` Primary Keys (`p`)
  - `2` GiST `EXCLUDE` constraints (`x`)
  - `2` Deferred Constraint Triggers (`t`: `trg_teacher_earnings_require_recognized_ledger` and `trg_teacher_earnings_require_release_ledger`)
- **Enabled Triggers (`tgenabled = 'O'`):** **`14`** (append-only ledger, snapshot immutability, no-truncate, insert validation, deferred recognition & release ledger checks).
- **Pending SePay Order Compatibility:** **`0`** incompatible pending SePay orders.
- **Backup Status:** Pre-deployment backup of `tmdemy` was **not independently verified** during this session.

---

## 3. STEP 09.2 Remaining Targeted Safety Verification Findings (Section 6)

Because `docs/commission/STEP_09_2_FINAL_FINANCIAL_SAFETY_VERIFICATION.md` did not exist prior to STEP 09.3, all 8 targeted safety behaviors were audited directly in [payment.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/payment.service.ts), [commissionConfig.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/commissionConfig.service.ts), and [commissionBootstrap.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/commissionBootstrap.service.ts) and reproduced deterministically in Group I (`S1`–`S8`) of [test_step09_3_ledger_wallet_release.ts](file:///D:/e-learning-project/e-learning_server/scripts/test_step09_3_ledger_wallet_release.ts):

1. **In-Process `SERIALIZABLE` Retry (Class A) vs Durable Worker Retry (Class B) vs Committed Recognition (Class C):**
   - **Class C (Already Committed):** Immutable forever; deactivation or policy replacement NEVER alters committed `TeacherEarning` or `TeacherLedgerEntry` rows.
   - **Class A (In-Process `SERIALIZABLE` Retry):** Discards rolled-back attempt and captures fresh post-lock `clock_timestamp()` within milliseconds. Notifications written in `fulfillPaymentEnrollment` execute inside `tx` and roll back atomically (verified `0` duplicate notifications in `S5`).
   - **Class B (Durable Worker Retry Across Separate Attempts — OWNER POLICY DECISION REQUIRED):**
     - `S1` (Durable retry after deactivation): If attempt 1 rolls back during an enabled window (e.g., missing policy) and Admin disables commission before retry, attempt 2 commits using retry-time `clock_timestamp()` and skips commission (`FEATURE_DISABLED`, `0` earning) even though the customer's bank transfer occurred during the enabled window.
     - `S2` (Durable retry after policy replacement): If attempt 1 rolls back during policy `v1 (70/30)` and Admin replaces policy to `v2 (80/20)` before retry, attempt 2 applies `v2 (80/20)` at retry-time `clock_timestamp()`.
     - `S3` (Activation between failed attempt and retry): Retried attempt settling after activation recognizes commission under the active policy.
     - `S4` (Durable retry after Order expiration): If attempt 1 rolls back before `order.expiresAt` and the durable worker retries after `order.expiresAt`, line 215 of `payment.service.ts` routes the payment to `PENDING_MANUAL_REVIEW (ORDER_EXPIRED)` (money preserved in `PaymentTransaction`, zero auto-enrollment/commission, manual admin review required).
   - **Action Taken (Per Section 6 Discipline):** Did **NOT** silently alter `settledAt` semantics. Documented the exact deterministic behavior and retained this as an explicit **Activation Policy Decision / Blocker** requiring project-owner confirmation (whether durable retry settlement eligibility remains anchored to commit-time `clock_timestamp()` or should anchor to `PaymentWebhookEvent.receivedAt` / provider transfer time).
2. **Duplicate Processing Validation (`S6`):** Duplicate webhook delivery hits early `PaymentTransaction` terminal guard in `payment.service.ts:165` (`duplicate: true`, zero writes); direct `recognizeOrderCommissionTx` re-invocation validates existing earning + ledger strictly via `verifyExistingRecognitionIntegrity`.
3. **All Config Writers Participate in Singleton Coordination (`S7`):** Verified `bootstrapInitialCommissionPolicyService`, `setCommissionActivationStateService`, and `replaceCommissionPolicyService` all call `lockAndBumpCommissionConfigVersion(tx)` monotonically.
4. **Test Hook Restrictions (`S8`):** Verified both `setCommissionRecognitionTestHooksForTests` and `recognizeOrderCommissionTx` strictly ignore hooks when `NODE_ENV !== 'test'` and have zero HTTP exposure.
