# STEP 09.3 — Holding-Period Release Engine & Worker Implementation Report

> **Phase:** STEP 09.3 — Ledger, Wallet Balance & Holding Period Release Worker  
> **Files:** [commissionRelease.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/commissionRelease.service.ts), [commissionReleaseWorker.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/commissionReleaseWorker.service.ts), [index.ts](file:///D:/e-learning-project/e-learning_server/src/index.ts), [.env.example](file:///D:/e-learning-project/e-learning_server/.env.example)

---

## 1. Release Eligibility & Snapshot Independence

Implemented in `releaseTeacherEarningTx` ([commissionRelease.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/commissionRelease.service.ts)):
- Requires an explicit parent transaction client (`tx`).
- Evaluates strictly against the immutable `TeacherEarning` snapshot (`holdingPeriodDaysSnapshot`, `recognizedAt`, `availableAt`, `teacherAmount`) — **never** reads the latest `CommissionPolicy` and **never** requires Commission to remain enabled.
- Eligibility preconditions for `PENDING -> AVAILABLE`:
  1. `TeacherEarning` exists and passes formula verification against its own snapshotted rates.
  2. `status === 'PENDING'`, `teacherAmount > 0`, `holdingPeriodDaysSnapshot > 0`, `releasedAt === null`.
  3. Exactly `1` valid `EARNING_RECOGNIZED` ledger entry (`pendingDelta === teacherAmount`, `availableDelta === 0`, matching `teacherId`) and `0` `EARNING_RELEASED` entries.
  4. `availableAt <= effectiveCutoff` AND `availableAt <= dbNow` (`SELECT clock_timestamp() AS now`, preventing premature release via caller-supplied future cutoffs).

---

## 2. Atomic `PENDING -> AVAILABLE` Transaction Sequence

1. Acquire earning-level lock: `pg_advisory_xact_lock('earning-release:' + earningId)` + `SELECT id FROM teacher_earnings WHERE id = $1 FOR UPDATE`.
2. Capture authoritative PostgreSQL UTC timestamp `dbNow = clock_timestamp()`.
3. Load and revalidate `TeacherEarning` + `ledgerEntries` under lock.
4. Execute conditional `UPDATE teacher_earnings SET status = 'available', released_at = $dbNow WHERE id = $id AND status = 'pending' AND teacher_amount > 0 AND available_at <= $dbNow RETURNING id`.
5. Append `TeacherLedgerEntry`:
   - `entryType = 'EARNING_RELEASED'`
   - `pendingDelta = -teacherAmount`, `availableDelta = +teacherAmount`, `reservedDelta = 0`, `paidOutDelta = 0`
   - `idempotencyKey = "earning:<earningId>:released"`
6. `COMMIT`: Migration #19 deferred constraint trigger `trg_teacher_earnings_require_release_ledger` validates atomically that the matching `EARNING_RELEASED` ledger entry exists. Any failure rolls back the entire transaction.

---

## 3. Structured Idempotent Outcomes

- `RELEASED` — newly matured and transitioned cleanly; post-commit diagnostic records `releaseDelayMs = dbNow - availableAt`.
- `ALREADY_RELEASED` — already `AVAILABLE` with `holdingPeriodDaysSnapshot > 0` and verified `1` recognition + `1` release ledger row.
- `IMMEDIATELY_AVAILABLE` — `holdingPeriodDaysSnapshot === 0` with verified immediate-available recognition entry and `0` release entries.
- `ZERO_SHARE` — `teacherAmount === 0` with `AVAILABLE` status and `0` ledger entries.
- `NOT_DUE` — valid `PENDING` earning whose `availableAt > cutoff`.
- `NOT_FOUND` — no `TeacherEarning` matches `earningId`.
- Any contradictory state throws typed `CommissionIntegrityError` (never swallowed as a duplicate).

---

## 4. Periodic Release Worker Architecture

Implemented in [commissionReleaseWorker.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/commissionReleaseWorker.service.ts) mirroring `sepayWebhookWorker.service.ts`:

| Setting (`COMMISSION_RELEASE_*`) | Default | Validation Range | Purpose |
|---|---:|---|---|
| `WORKER_ENABLED` | `true` | `'true' \| 'false'` | Operational background toggle (never activates Commission) |
| `POLL_INTERVAL_MS` | `60000` (60s) | `50..3600000` | Delay between completed sweeps (non-overlapping `setTimeout` + `timer.unref()`) |
| `BATCH_SIZE` | `50` | `1..500` | Max due candidates per sweep (`ORDER BY available_at ASC, id ASC LIMIT :batchSize`) |
| `CONCURRENCY` | `2` | `1..10` | Bounded parallel release transactions per sweep |
| `FAILURE_COOLDOWN_MS` | `300000` (5m) | `100..3600000` | Base cooldown for failing/poison earning IDs (exponential cap `4x`, max `2000` entries) |
| `OVERDUE_THRESHOLD_MS` | `300000` (5m) | `1000..86400000` | Alert threshold for emitting `overdue_earning_detected` diagnostics |

### Startup, Shutdown & Poison-Row Isolation
- **Startup (`src/index.ts`):** Singleton `startCommissionReleaseWorker()` prevents duplicate instances in one process, schedules immediate bounded sweep `schedule(0)`, never activates Commission, never bootstraps policies, and emits zero logs on empty idle sweeps.
- **Poison Isolation:** Candidate discovery is advisory (`NOT (id = ANY(cooldownIds))`). If one earning fails, it enters bounded in-memory cooldown (reset cleanly on process restart; other instances remain protected by PostgreSQL transactional locks and independent failure handling), allowing the remaining healthy batch candidates to release without starvation.
- **Graceful Shutdown (`src/index.ts`):** `stopCommissionReleaseWorker()` sets `running = false`, clears any pending timer, and awaits `inFlight` before `prisma.$disconnect()`, ensuring zero timer leaks or half-committed transactions.
