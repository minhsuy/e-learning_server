# STEP 09.3 — Release Concurrency, Locking & Failure Recovery Report

> **Phase:** STEP 09.3 — Ledger, Wallet Balance & Holding Period Release Worker  
> **Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
> **Files:** [commission.repository.ts](file:///D:/e-learning-project/e-learning_server/src/repositories/commission.repository.ts), [commissionRelease.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/commissionRelease.service.ts), [commissionReleaseWorker.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/commissionReleaseWorker.service.ts)

---

## 1. Earning-Level Concurrency & Lock Hierarchy

Unlike commission policy changes (which use global shared/exclusive coordination on `commission_config_state`), holding-period releases require **zero global locking across Teachers**:

1. **Candidate Discovery Is Strictly Advisory:**
   - `findDuePendingEarningCandidates` runs outside any long-lived lock via the composite index `teacher_earnings_status_available_at_id_idx` (`ORDER BY available_at ASC, id ASC LIMIT :batchSize`).
   - Multiple Backend instances may legitimately select overlapping candidate IDs without corrupting financial state.
2. **Per-Earning Transactional Lock (`lockTeacherEarningForRelease`):**
   - Each earning transitions inside its own bounded PostgreSQL `SERIALIZABLE` transaction (`runCommissionReleaseTransaction`, `maxWait = 10s`, `timeout = 20s`).
   - Acquires:
     1. Transaction-scoped advisory lock `pg_advisory_xact_lock(hashtextextended('earning-release:' || earningId, 0))`
     2. Row-level exclusive lock `SELECT id FROM teacher_earnings WHERE id = $1::uuid FOR UPDATE`
   - Revalidates `status === 'PENDING'`, `teacherAmount > 0`, `availableAt <= clock_timestamp()`, and existing `EARNING_RECOGNIZED` ledger row **under lock**.
3. **Deadlock-Free Guarantee:**
   - Independent earnings belonging to the same Teacher or different Teachers acquire disjoint `earning-release:<id>` advisory locks and disjoint `teacher_earnings` rows; `teacher_ledger_entries` is strictly append-only (`INSERT` only, zero row updates on shared wallet rows).
   - Wallet reads (`getTeacherWalletBalanceService`) use PostgreSQL `RepeatableRead` `READ ONLY` MVCC snapshots and never block or deadlock against concurrent releases.

---

## 2. Duplicate Release Prevention (Defense-in-Depth)

Five independent layers prevent double-release even under simultaneous multi-instance worker execution:

1. **Earning-level advisory lock + `SELECT ... FOR UPDATE`** serializes all competing release attempts for the same `earningId`.
2. **Conditional SQL predicate** (`WHERE id = $1 AND status = 'pending' AND teacher_amount > 0 AND available_at <= $2 RETURNING id`) ensures only a `PENDING` matured row can transition.
3. **Idempotent state re-verification** returns `{ status: 'ALREADY_RELEASED' }` once the losing connection sees `status = 'AVAILABLE'` with verified `1` recognition + `1` release ledger row (and throws `CommissionIntegrityError` on contradictory state).
4. **Deterministic `idempotencyKey = "earning:<earningId>:released"`** (`UNIQUE`) plus partial/composite index **`uq_teacher_ledger_earning_event (earning_id, entry_type)`** enforce at most 1 `EARNING_RELEASED` row per earning at the PostgreSQL layer.
5. **Deferred trigger `trg_teacher_earnings_require_release_ledger` (Migration #19)** guarantees `PENDING -> AVAILABLE` can never commit without a matching `EARNING_RELEASED` ledger row.

---

## 3. `SERIALIZABLE` Retries & Atomic Rollback

- `runCommissionReleaseTransaction` retries transient PostgreSQL serialization (`P2034` / `P2010` + `40001`) and deadlock (`40P01`) errors up to `MAX_RELEASE_TX_RETRIES = 4`, emitting `release_transaction_retry` / `release_retry_exhausted`.
- Typed `CommissionDomainError` subclasses (`CommissionIntegrityError`, `CommissionValidationError`) pass straight through without futile retries.
- Any failure before status update, after status update before ledger insert, during ledger insert, or at commit via deferred trigger rolls back the entire transaction atomically (`status` remains `PENDING`, `releasedAt` remains `null`, zero orphan ledger rows).

---

## 4. Multi-Instance Worker, Poison Isolation & Restart Recovery

- **Single-Process Overlap Protection:** Each worker instance tracks an `inFlight` promise; the next `setTimeout` is scheduled strictly in `.finally()` after the prior sweep finishes.
- **Poison-Row Isolation:** Failed `earningId`s enter a bounded in-memory cooldown map (`MAX_COOLDOWN_ENTRIES = 2000`, base `failureCooldownMs = 300_000`, capped at `4x`). Subsequent sweeps pass active cooldown IDs via `NOT (id = ANY($excludeIds))` so healthy matured earnings continue releasing without starvation.
- **Restart & Multi-Instance Behavior (Explicit Limitation):** Because the cooldown map is in-memory (avoiding an unnecessary job table), restarting a worker clears cooldowns immediately and retries previously failed candidates cleanly once the underlying fault is resolved. In multi-instance deployments, a second instance may attempt a poison earning once before recording its own local cooldown — always bounded and safe under PostgreSQL locks.
- **Graceful Shutdown:** `stopCommissionReleaseWorker()` clears timers, sets `running = false`, awaits `inFlight`, and exits cleanly before `prisma.$disconnect()`.
