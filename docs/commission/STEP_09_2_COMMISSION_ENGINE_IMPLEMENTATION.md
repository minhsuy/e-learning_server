# STEP 09.2 — Commission Engine Implementation Specification

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Status:** Implemented and verified against isolated PostgreSQL databases; no public Commission HTTP routes mounted.

---

## 1. Modular Architecture & Public Internal Signatures

1. **`src/services/commissionConfig.service.ts`**
   - `resolveCommissionActivationAtTx(settledAt: Date, tx: PrismaTransactionClient)` — evaluates half-open `[effectiveFrom, effectiveUntil)` windows; distinguishes `NO_ACTIVATION_HISTORY`, `BEFORE_ACTIVATION`, `FEATURE_DISABLED`, `ENABLED`, and fails closed with `CommissionConfigurationError` on post-activation gaps (`ACTIVATION_WINDOW_GAP`) or ambiguity (`AMBIGUOUS_ACTIVATION_WINDOW`).
   - `resolveEffectiveCommissionPolicyAtTx(settledAt: Date, tx: PrismaTransactionClient)` — resolves unique policy covering `[effectiveFrom, effectiveUntil)`, validates integer BPS sum `= 10000`, holding period `0..30`, version `>= 1`; throws `CommissionConfigurationError` (`COMMISSION_POLICY_MISSING | COMMISSION_POLICY_AMBIGUOUS | COMMISSION_POLICY_INVALID`) with **zero fallback to hardcoded 70/30** and **zero auto-creation**.
   - Internal transactional configuration primitives (no public HTTP route in STEP 09.2):
     - `setCommissionActivationStateService({ actorUserId, enabled, reason, effectiveFrom? })` — verifies persisted `ACTIVE` `ADMIN`, calls `lockAndBumpCommissionConfigVersion(tx)`, validates active policy + `0` incompatible pending SePay orders before enabling, closes prior open window, inserts auditable new window.
     - `replaceCommissionPolicyService({ actorUserId, name, teacherRateBps, platformRateBps, holdingPeriodDays, notes?, effectiveFrom? })` — verifies persisted `ACTIVE` `ADMIN` + Zod input, calls `lockAndBumpCommissionConfigVersion(tx)`, supersedes prior active policy at `swapAt`, activates `version + 1` at `[swapAt, NULL)`.
2. **`src/services/commissionEligibility.service.ts`**
   - `evaluateCommissionEligibilityTx({ order, paymentTransaction, settledAt, tx })` — pure transaction-aware evaluator returning discriminated union `ELIGIBLE | EXISTING_RECOGNITION | SKIPPED` (`FEATURE_DISABLED`, `BEFORE_ACTIVATION`, `MANUAL_PAYMENT_EXCLUDED`, `FREE_ORDER_EXCLUDED`, `MISSING_COURSE`, `INVALID_TEACHER_OWNERSHIP`) and throwing `CommissionConfigurationError` / `CommissionIntegrityError` on integrity/config violations.
   - Inactive Teacher rule (Section 4.2): verifies seller `User` exists in DB; does **not** exclude an earning solely because `seller.status === 'INACTIVE'`.
3. **`src/services/commissionRecognition.service.ts`**
   - `recognizeOrderCommissionTx({ orderId, paymentTransactionId, settledAt, tx, skipCoordinationLock?, __testHooks? })` — requires explicit `tx` (no nested transaction, no external I/O), verifies idempotency, calculates exact split via `calculateCommissionSplit`, inserts immutable `TeacherEarning` snapshot, appends deterministic `EARNING_RECOGNIZED` ledger row (`idempotencyKey = "earning:<earningId>:recognized"`), returns `RECOGNIZED | ALREADY_RECOGNIZED | SKIPPED`.
4. **`src/services/commissionDiagnostics.service.ts`**
   - `emitCommissionDiagnostic(payload)` — emits redacted JSON operational logs strictly post-commit (or on retry/error) for all 9 internal diagnostic event types.

---

## 2. Three Implemented Earning Lifecycle Cases

| Case | Condition | `TeacherEarning.status` | `availableAt` | `releasedAt` | `TeacherLedgerEntry` Created |
|---|---|---|---|---|---|
| **Case A (Holding > 0)** | `teacherAmount > 0 && holdingPeriodDays > 0` | `PENDING` | `settledAt + holdingPeriodDays * 86,400,000ms` | `NULL` | 1 `EARNING_RECOGNIZED`: `pendingDelta = +teacherAmount`, `availableDelta = 0` |
| **Case B (Immediate 0d)** | `teacherAmount > 0 && holdingPeriodDays === 0` | `AVAILABLE` | `settledAt` | `settledAt` | 1 `EARNING_RECOGNIZED`: `pendingDelta = 0`, `availableDelta = +teacherAmount` (0 `EARNING_RELEASED`) |
| **Case C (Zero Share)** | `teacherAmount === 0` on positive `Order.total > 0` | `AVAILABLE` | `settledAt` | `settledAt` | **0 rows** (platform retains 100% of `commissionBase`) |

---

## 3. Strict Idempotency Verification (Never Swallows Conflicts)

When `findTeacherEarningWithLedgerByOrderId(orderId, tx)` finds an existing earning:
1. Verifies `existing.orderId === orderId` AND `existing.paymentTransactionId === paymentTransactionId` (throws `EXISTING_EARNING_EVIDENCE_CONFLICT` otherwise).
2. Re-verifies mathematical conservation against `existing`'s **own immutable snapshotted policy rates** (never compares against newer policies).
3. Verifies ledger consistency: `0` recognition rows for zero-share earnings, or exactly `1` `EARNING_RECOGNIZED` row owned by `existing.teacherId` whose `pendingDelta + availableDelta === existing.teacherAmount`.
4. Returns `{ status: 'ALREADY_RECOGNIZED', earningId, policyVersion, teacherAmount, platformAmount }` with zero mutations.
