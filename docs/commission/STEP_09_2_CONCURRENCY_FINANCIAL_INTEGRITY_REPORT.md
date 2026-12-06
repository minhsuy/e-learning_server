# STEP 09.2 — Concurrency Coordination & Financial Integrity Report

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Additive Migration:** `prisma/migrations/20261120210000_commission_recognition_coordination_and_invariants/migration.sql` (Migration #20)

---

## 1. Why the Existing 4 Tables Alone Cannot Synchronize Empty-Table `SERIALIZABLE` Races

In STEP 09.1 Test `H7`, we empirically proved that in PostgreSQL 16.11 `SERIALIZABLE`:
1. `SELECT pg_advisory_xact_lock_shared(...)` establishes the transaction snapshot *before* blocking on an exclusive writer, so waking up does **not** refresh the snapshot.
2. Row-level `SELECT ... FOR SHARE` on `commission_activation_windows` or `commission_policies` **locks 0 rows when the table is empty** (first activation or initial policy creation), so a concurrent settlement started before first activation would read 0 rows, skip commission, and commit without throwing `40001`.
3. `SELECT ... FOR KEY SHARE` does not conflict with non-key updates (`status`, `effective_until`).

---

## 2. Authoritative Coordination Protocol Implemented (`commission_config_state` Singleton + `courses FOR NO KEY UPDATE`)

### 2.1 Singleton Coordination Control Table (`commission_config_state`)
Added in Migration #20 with a single immutable-identity row (`id = 1`, `config_version BIGINT >= 1`, protected against `DELETE`, `TRUNCATE`, and non-monotonic version updates):
- **Configuration Writers** (`bootstrapInitialCommissionPolicyService`, `replaceCommissionPolicyService`, `setCommissionActivationStateService`):
  1. Acquire exclusive advisory lock `pg_advisory_xact_lock(hashtextextended('commission:global-policy', 0))`.
  2. Execute `UPDATE commission_config_state SET config_version = config_version + 1, updated_at = (clock_timestamp() AT TIME ZONE 'UTC') WHERE id = 1`.
  3. Capture `effectiveAt = clock_timestamp()` and write policy/activation rows.
  4. `COMMIT`.
- **Payment Settlement Readers** (`processAuthenticatedPaymentData` & `recognizeOrderCommissionTx`):
  1. Acquire shared advisory lock `pg_advisory_xact_lock_shared(hashtextextended('commission:global-policy', 0))`.
  2. Execute `SELECT config_version FROM commission_config_state WHERE id = 1 FOR SHARE`.
  - **Deterministic Stale-Snapshot Detection**: If ANY config writer bumped `config_version` after the settlement's `SERIALIZABLE` snapshot started (including empty-table first activation, initial policy creation, deactivation, reactivation, or policy swap), PostgreSQL **unconditionally raises SQLSTATE `40001`** (`could not serialize access due to concurrent update` -> Prisma `P2010` + `meta.code = '40001'`).
  - `runPaymentTransaction` explicitly retries `P2034`, `P2002`, and `P2010` (`40001` / `40P01`) up to 4 times, restarting the settlement with a **brand-new post-commit `SERIALIZABLE` snapshot** and a fresh post-lock `clock_timestamp()`!
  - **Zero Contention Between Independent Payments**: Concurrent settlements acquire BOTH locks in `SHARED` mode and run simultaneously without blocking each other.

### 2.2 Course Ownership & Sold-Counter Deadlock Elimination (`FOR NO KEY UPDATE`)
During Group G testing (`G2` — 4 simultaneous settlements for the **same** course), an initial `SELECT ... FROM courses FOR SHARE` implementation produced a real PostgreSQL `40P01` lock-upgrade deadlock when concurrent transactions subsequently ran `incrementCourseSoldCount` (`UPDATE courses SET sold = sold + 1`).
- **Resolution**: `lockCourseForCommissionSettlement` acquires `SELECT ... FROM courses WHERE id = $1 FOR NO KEY UPDATE` upfront. Because `FOR NO KEY UPDATE` is the exact lock level required by both `UPDATE courses SET sold = sold + 1` and `UPDATE courses SET author_id = ...`, it eliminates lock-upgrade deadlocks (`G2` passes with 0 deadlocks) while strictly serializing concurrent Course ownership transfers (`G5`)!

### 2.3 Strict Global Lock Acquisition Hierarchy (Deadlock-Free DAG)
1. `sepay-transaction:<providerTxId>` (exclusive advisory lock)
2. `purchase:<userId>:<courseId>` (exclusive advisory lock)
3. `courses` row (`FOR NO KEY UPDATE` — settlement only)
4. `commission:global-policy` (**SHARED** advisory lock in settlement; **EXCLUSIVE** alone in config writers)
5. `commission_config_state (id = 1)` (**FOR SHARE** in settlement; **UPDATE** alone in config writers)
6. `payment-chat:<courseId>` (inside `fulfillPaymentEnrollment` — disjoint from config writers)

Because config writers acquire **ONLY** locks 4 → 5 (never 1, 2, 3, or 6), circular wait between settlement and config writes is structurally impossible.

---

## 3. Database-Enforced vs Application-Enforced Invariants (Post-Migration #20)

| Invariant | Database-Enforced (Migrations #18–#20) | Application-Enforced (STEP 09.2) |
|---|---|---|
| Positive `TeacherEarning` requires `EARNING_RECOGNIZED` at `COMMIT` | **YES** (`trg_teacher_earnings_require_recognized_ledger` `DEFERRABLE INITIALLY DEFERRED`) | **YES** (`recognizeOrderCommissionTx`) |
| Positive `PENDING -> AVAILABLE` requires `EARNING_RELEASED` at `COMMIT` | **YES** (`trg_teacher_earnings_require_release_ledger` `DEFERRABLE INITIALLY DEFERRED`) | STEP 09.3 Release Worker |
| `recognized_at` inside referenced `CommissionPolicy` `[effective_from, effective_until)` | **YES** (`fn_validate_teacher_earning_insert`) | **YES** (`resolveEffectiveCommissionPolicyAtTx`) |
| `recognized_at` inside an enabled `CommissionActivationWindow` | **YES** (`fn_validate_teacher_earning_insert`) | **YES** (`resolveCommissionActivationAtTx`) |
| `teacher_id = courses.author_id` & `original_course_id = orders.course_id` | **YES** (`fn_validate_teacher_earning_insert`) | **YES** (`evaluateCommissionEligibilityTx`) |
| Non-overlapping policies & activation windows under concurrent `READ COMMITTED` | **YES** (GiST `tsrange` `EXCLUDE` constraints) | **YES** (exclusive lock + sequential transitions) |
| Stale `SERIALIZABLE` snapshot detection across empty-table first activation | **YES** (`commission_config_state` `FOR SHARE` -> `40001`) | **YES** (`runPaymentTransaction` retry loop) |
| Self-purchase prohibition (`order.userId !== course.authorId`) | Checkout & eligibility checks | **YES** (`evaluateCommissionEligibilityTx` throws `SELF_PURCHASE_PROHIBITED`) |
| Admin actor authorization for activation/policy changes | FK `Restrict` to `users` | **YES** (`verifyPersistedActiveAdminTx`: persisted `ACTIVE` `ADMIN`) |
