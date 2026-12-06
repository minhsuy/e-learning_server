# STEP 09.0 — Commission Engine, Payment Integration & Concurrency Design
*(Refined in STEP 09.0.1 — 2026-11-20)*

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Status:** **PROPOSED DESIGN ONLY — NO PRODUCTION CODE MODIFIED**

---

## 1. Integration Strategy: Option A (Same `Serializable` Transaction)

In the SePay-only MVP, the **sole eligible Order completion path** is `processAuthenticatedPaymentData` (`src/services/payment.service.ts:73–206`), which already executes inside `runPaymentTransaction` (`Serializable`, `maxWait: 10s`, `timeout: 20s`, up to 4 retries on `P2034`/`P2002`).

**Corrected Intra-Transaction Operation Order (Finding 10)**:
1. `lockPaymentKey('sepay-transaction:' + payload.id, tx)`
2. Verify webhook claim & duplicate `PaymentTransaction` check
3. `lockPaymentKey('purchase:' + order.userId + ':' + order.courseId, tx)`
4. Re-read `order`; validate exact amount, expiry, course availability, enrollment, consume coupon
5. `completePaymentOrder(order.id, settledAt, tx)` -> transitions `Order` `PENDING -> COMPLETED`, sets `paidAt = settledAt`
6. `fulfillPaymentEnrollment(order, tx)` *(verified DB-only writes inside `tx`; zero external calls)*
7. **Persist/Update `PaymentTransaction (SUCCESS)`** (`orderId = order.id`, `processedAt = settledAt`) -> yields durable `paymentTransaction` row
8. **Invoke `recognizeOrderCommissionTx({ order, paymentTransaction, settledAt }, tx)`** (acquires shared lock on `commission-policy:global`, resolves activation window + policy, creates `TeacherEarning` with `paymentTransactionId` FK + positive `TeacherLedgerEntry`)
9. `finishInbox()` -> marks `PaymentWebhookEvent` `PROCESSED`
10. `COMMIT` *(external best-effort notifications/sockets occur strictly post-commit)*

*(Note: Option B — Transactional Outbox — remains documented as a rejected alternative for MVP because SePay already has a durable `PaymentWebhookEvent` inbox with exponential-backoff retry and exhaustion diagnostics, making a second outbox worker redundant complexity.)*

---

## 2. Concurrency Semantics: Policy Activation vs Settlement (Finding 08)

### Scenario
Policy v1 (`7000 bps`, `7 days`) is active. Transaction A settles a SePay Order concurrently while Admin Transaction B replaces Policy v1 with Policy v2 (`8000 bps`, `14 days`).

### Recommended Concurrency Protocol
Use **Shared vs Exclusive PostgreSQL Transaction-Scoped Advisory Locks** (`pg_advisory_xact_lock_shared` vs `pg_advisory_xact_lock`) combined with `Serializable` isolation and half-open intervals `[effectiveFrom, effectiveUntil)`:
- **Settlement (`Tx A`)**: Acquires **`pg_advisory_xact_lock_shared('commission-policy:global')`** after `purchase` and `payment-chat` locks. Multiple concurrent SePay settlements hold the shared lock simultaneously without blocking each other. Reads the active `CommissionActivationWindow` and active `CommissionPolicy` consistently, guaranteeing all fields (`id`, `version`, `teacherRateBps`, `platformRateBps`, `holdingPeriodDays`) come from **one single policy version**.
- **Admin Policy Swap (`Tx B`)**: Runs inside `runPaymentTransaction` (`Serializable`), acquires **`pg_advisory_xact_lock('commission-policy:global')`** (exclusive; does NOT acquire any `purchase` or `sepay-transaction` lock!). Captures `swapAt = new Date()`, sets `effectiveUntil = swapAt` & `status = 'SUPERSEDED'` on v1, and inserts v2 with `effectiveFrom = swapAt`, `effectiveUntil = NULL`, `status = 'ACTIVE'`.
- **Total Serialization Guarantee**: Either `Tx A` completes entirely under v1 before `Tx B` acquires the exclusive lock, OR `Tx B` commits v2 first and `Tx A` observes v2 cleanly (or retries cleanly on `P2034` via `runPaymentTransaction`). Mixed v1/v2 snapshots are structurally impossible.

### Global Lock Acquisition Hierarchy (Deadlock Avoidance Design Goal)
1. `sepay-transaction:<providerTxId>` (SePay webhook settlement only)
2. `purchase:<userId>:<courseId>` (Checkout, SePay settlement, Manual approval)
3. `payment-chat:<courseId>` (Inside `fulfillPaymentEnrollment`)
4. `commission-policy:global` (**SHARED** in settlement; **EXCLUSIVE** alone in Admin policy swap / activation toggle)
5. `earning-release:<earningId>` (Release worker only — completely disjoint from locks 1–4)
6. `teacher-wallet:<teacherId>` *(Future STEP 10 withdrawals only — disjoint from settlement)*

> **Honest Concurrency Caveat (Finding 15)**: Lock ordering is designed to prevent circular waits, and `runPaymentTransaction` retries `P2034`/`P2002` up to 4 times; however, **zero deadlocks and exact transaction latency cannot be guaranteed before isolated concurrency and benchmark tests are executed in STEP 09.2–09.3**.

---

## 3. Feature Activation Failure & Recovery Semantics (Finding 09)

| State | Activation Window at `settledAt` | Active Policy | Behavior | External Bank Reality & Recovery |
|---|---|---|---|---|
| **State A: Disabled** | No row or `enabled = false` | Any / None | Skip commission (`FEATURE_DISABLED`); commit Order + Enrollment + `PaymentTransaction (SUCCESS)` normally. | Student gets course access; reconciliation sees `enabled = false` window -> `INTENTIONALLY_EXCLUDED_FEATURE_DISABLED`. |
| **State B: Enabled & Valid** | `enabled = true` | Valid `ACTIVE` policy | Atomic commit of Order + Enrollment + `PaymentTransaction (SUCCESS)` + `TeacherEarning` (+ ledger if `teacherAmount > 0`). | Complete end-to-end financial consistency. |
| **State C: Enabled & Misconfigured** | `enabled = true` | **Missing or Invalid** | Throw typed **`CommissionConfigurationError`** (`statusCode: 500`, `code: 'COMMISSION_POLICY_MISSING_OR_INVALID'`). **Entire `Serializable` transaction rolls back.** | **Crucial Reality:** The buyer's real bank transfer ALREADY occurred outside PostgreSQL; DB rollback does NOT refund or reverse the bank transfer. However, the durable `PaymentWebhookEvent` inbox row was committed before worker execution, so the webhook worker automatically schedules exponential-backoff retries (`FAILED` + `nextRetryAt`) and surfaces exhaustion in `GET /api/payments/admin/diagnostics` and `/api/admin/dashboard/summary`. Once Admin restores an `ACTIVE` policy (and triggers safe retry via `makeFailedWebhookRetryDue` if exhausted), the saved event replays idempotently and fulfills both Order and Earning with zero duplicates! |

**Preflight Prevention**: Admin API activating commission (`enabled = true`) MUST assert an active valid `CommissionPolicy` exists inside the same `Serializable` transaction, preventing accidental entry into State C.

---

## 4. Revised Sequence Diagrams (Finding 20)

### 4.1 SePay Settlement (State B — Happy Path, Positive & Zero Share)
```mermaid
sequenceDiagram
    autonumber
    participant W as SePay Webhook Worker
    participant PS as payment.service.ts
    participant CE as commission.service.ts
    participant DB as PostgreSQL (Serializable Tx)

    W->>PS: processStoredSepayEvent(providerTxId)
    PS->>DB: BEGIN SERIALIZABLE + locks (sepay-tx, purchase)
    PS->>DB: completePaymentOrder(order.id, settledAt)
    PS->>DB: fulfillPaymentEnrollment(order) [DB-only]
    PS->>DB: INSERT/UPDATE PaymentTransaction (SUCCESS, processedAt=settledAt)
    PS->>CE: recognizeOrderCommissionTx(order, paymentTx, settledAt, tx)
    CE->>DB: pg_advisory_xact_lock_shared('commission-policy:global')
    CE->>DB: SELECT current CommissionActivationWindow & active CommissionPolicy
    alt State A: Disabled
        CE-->>PS: { status: 'SKIPPED', reason: 'FEATURE_DISABLED' }
    else State C: Enabled but Policy Missing
        CE-->>PS: throw CommissionConfigurationError -> ROLLBACK (inbox retries)
    else State B: Enabled & Valid Policy
        CE->>CE: Exact Decimal floor(base * teacherRateBps / 10000)
        CE->>DB: INSERT TeacherEarning (with paymentTransactionId FK)
        alt teacherAmount > 0
            CE->>DB: INSERT TeacherLedgerEntry (EARNING_RECOGNIZED)
        else teacherAmount === 0
            Note over CE,DB: Zero-share: status=AVAILABLE, releasedAt=recognizedAt, NO ledger row
        end
        CE-->>PS: { status: 'CREATED', earningId }
    end
    PS->>DB: finishInbox (PaymentWebhookEvent -> PROCESSED)
    PS->>DB: COMMIT
```

### 4.2 Duplicate Webhook & Conflicting Existing Record Handling
```mermaid
sequenceDiagram
    participant W as SePay Webhook Worker
    participant PS as payment.service.ts
    participant DB as PostgreSQL (Serializable Tx)

    W->>PS: Duplicate providerTxId
    PS->>DB: BEGIN SERIALIZABLE + lock sepay-tx
    PS->>DB: findPaymentTransaction -> status = SUCCESS (!== RECEIVED)
    PS->>DB: finishInbox (PROCESSED) + COMMIT
    Note over PS,DB: Returns { duplicate: true } before settlement or commission
```

### 4.3 Concurrent Policy Swap vs Settlement
```mermaid
sequenceDiagram
    participant A as Settlement Tx A
    participant B as Admin Policy Swap Tx B
    participant DB as PostgreSQL

    A->>DB: pg_advisory_xact_lock_shared('commission-policy:global')
    B->>DB: pg_advisory_xact_lock('commission-policy:global') [waits for A]
    A->>DB: Reads Policy v1 (7000 bps, 7d) + Inserts TeacherEarning (v1) + COMMIT
    Note over DB: Shared lock released -> B acquires exclusive lock
    B->>DB: UPDATE v1 -> SUPERSEDED (effectiveUntil=swapAt) + INSERT v2 ACTIVE (8000 bps, 14d) + COMMIT
```

### 4.4 Holding-Period Release Worker & Restart Recovery
```mermaid
sequenceDiagram
    participant RW as Release Worker (60s poll + startup sweep)
    participant CS as commissionRelease.service.ts
    participant DB as PostgreSQL (Serializable Tx)

    RW->>CS: sweepMaturedEarnings(now, batchSize=50)
    CS->>DB: SELECT id FROM teacher_earnings WHERE status='pending' AND teacher_amount > 0 AND available_at <= now ORDER BY available_at ASC, id ASC LIMIT 50
    loop Each earningId (isolated try/catch per row -> zero queue starvation)
        CS->>DB: BEGIN SERIALIZABLE + lock('earning-release:' + earningId)
        CS->>DB: Re-read earning; UPDATE status='available', released_at=now WHERE id=earningId AND status='pending' AND teacher_amount > 0 AND available_at <= now
        alt updated.count === 1
            CS->>DB: INSERT TeacherLedgerEntry (EARNING_RELEASED, pending=-T, available=+T)
            CS->>DB: COMMIT
        else updated.count === 0
            CS->>DB: No-op (already released concurrently)
        end
    end
```

---

## 5. Corrected `recognizeOrderCommissionTx` Pseudocode (Markdown Design Only — Finding 20)

```ts
export class CommissionConfigurationError extends Error {
  readonly code = 'COMMISSION_POLICY_MISSING_OR_INVALID'
  readonly statusCode = 500
}

export class CommissionIntegrityError extends Error {
  readonly code: string
  readonly statusCode = 409
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export function calculateCommissionSplit(
  grossAmount: Prisma.Decimal,
  discountAmount: Prisma.Decimal,
  commissionBase: Prisma.Decimal,
  teacherRateBps: number,
  platformRateBps: number
): { teacherAmount: Prisma.Decimal; platformAmount: Prisma.Decimal } {
  if (!Number.isInteger(teacherRateBps) || !Number.isInteger(platformRateBps)) {
    throw new CommissionConfigurationError('Commission basis points must be integers')
  }
  if (teacherRateBps < 0 || platformRateBps < 0 || teacherRateBps + platformRateBps !== 10000) {
    throw new CommissionConfigurationError('Commission basis points must sum to 10000')
  }
  if (
    !grossAmount.isInteger() ||
    !discountAmount.isInteger() ||
    !commissionBase.isInteger() ||
    grossAmount.lt(0) ||
    discountAmount.lt(0) ||
    discountAmount.gt(grossAmount) ||
    commissionBase.lte(0) ||
    commissionBase.gt(new Prisma.Decimal('9999999999')) ||
    !grossAmount.minus(discountAmount).eq(commissionBase)
  ) {
    throw new CommissionIntegrityError(
      'INVALID_MONETARY_INPUT',
      'Order monetary values violate integer VND or gross - discount = total invariant'
    )
  }

  const teacherAmount = commissionBase.mul(teacherRateBps).div(10000).floor()
  const platformAmount = commissionBase.minus(teacherAmount)

  if (teacherAmount.lt(0) || platformAmount.lt(0) || !teacherAmount.plus(platformAmount).eq(commissionBase)) {
    throw new CommissionIntegrityError('SPLIT_CONSERVATION_FAILED', 'Commission split conservation failed')
  }
  return { teacherAmount, platformAmount }
}

export async function recognizeOrderCommissionTx(
  params: {
    order: PaymentOrder // freshly read after completePaymentOrder (status='COMPLETED', paidAt=settledAt)
    paymentTransaction: PaymentTransactionPayload // freshly persisted SUCCESS row inside SAME tx
    settledAt: Date
  },
  tx: PrismaTransactionClient
): Promise<
  | { outcome: 'CREATED'; earningId: string; ledgerEntryCreated: boolean }
  | { outcome: 'SKIPPED'; reason: string }
  | { outcome: 'IDEMPOTENT_EXISTING'; earningId: string }
> {
  const { order, paymentTransaction, settledAt } = params

  // 1. Acquire SHARED policy lock (blocks concurrent policy swap, allows parallel settlements)
  await lockPaymentKeyShared('commission-policy:global', tx)

  // 2. Check durable global activation state (State A vs B/C)
  const activation = await findCurrentCommissionActivationWindow(tx)
  if (!activation || !activation.enabled) {
    return { outcome: 'SKIPPED', reason: 'FEATURE_DISABLED' }
  }
  const initialActivationAt = await findInitialCommissionActivationAt(tx)
  if (!initialActivationAt || settledAt < initialActivationAt) {
    return { outcome: 'SKIPPED', reason: 'PRE_ACTIVATION_HISTORICAL_ORDER' }
  }

  // 3. Verify trusted SePay settlement evidence (SePay-only MVP)
  if (
    order.status !== 'COMPLETED' ||
    order.paymentMethod !== 'SEPAY_BANK_TRANSFER' ||
    !order.paidAt ||
    paymentTransaction.status !== 'SUCCESS' ||
    paymentTransaction.orderId !== order.id ||
    !paymentTransaction.transferAmount.eq(order.total)
  ) {
    throw new CommissionIntegrityError(
      'INVALID_SETTLEMENT_EVIDENCE',
      'Commission recognition requires verified matching SePay SUCCESS PaymentTransaction'
    )
  }

  // 4. Ineligible non-error cases (free / orphan / self-purchase)
  if (order.total.lte(0)) return { outcome: 'SKIPPED', reason: 'ZERO_MONETARY_TOTAL' }
  if (!order.courseId || !order.course || !order.course.authorId) {
    return { outcome: 'SKIPPED', reason: 'MISSING_TEACHER_OWNERSHIP' }
  }
  if (order.userId === order.course.authorId) {
    throw new CommissionIntegrityError('SELF_PURCHASE_PROHIBITED', 'Author cannot earn commission on own purchase')
  }

  // 5. Inspect existing earning: NEVER swallow conflicting financial records!
  const existing = await findTeacherEarningByOrderId(order.id, tx)
  if (existing) {
    const matchesImmutableEvidence =
      existing.paymentTransactionId === paymentTransaction.id &&
      existing.teacherId === order.course.authorId &&
      existing.commissionBase.eq(order.total)
    if (!matchesImmutableEvidence) {
      throw new CommissionIntegrityError(
        'EARNING_CONFLICT_DETECTED',
        `Existing TeacherEarning for order ${order.id} conflicts with settlement evidence`
      )
    }
    return { outcome: 'IDEMPOTENT_EXISTING', earningId: existing.id }
  }

  // 6. State C check: Feature enabled -> active valid policy is MANDATORY (fail fast -> rollback -> inbox retry)
  const activePolicy = await findActiveCommissionPolicy(tx)
  if (
    !activePolicy ||
    activePolicy.status !== 'ACTIVE' ||
    activePolicy.holdingPeriodDays < 0 ||
    activePolicy.holdingPeriodDays > 30 ||
    activePolicy.teacherRateBps + activePolicy.platformRateBps !== 10000
  ) {
    throw new CommissionConfigurationError('Commission is enabled but no valid ACTIVE CommissionPolicy exists')
  }

  // 7. Exact integer VND calculation
  const { teacherAmount, platformAmount } = calculateCommissionSplit(
    order.amount,
    order.discount,
    order.total,
    activePolicy.teacherRateBps,
    activePolicy.platformRateBps
  )

  const recognizedAt = order.paidAt // equals settledAt
  const isZeroShare = teacherAmount.isZero()
  const isImmediate = isZeroShare || activePolicy.holdingPeriodDays === 0
  const availableAt = isImmediate
    ? recognizedAt
    : new Date(recognizedAt.getTime() + activePolicy.holdingPeriodDays * 86_400_000)

  // 8. Persist immutable TeacherEarning snapshot (including paymentTransactionId & course snapshots)
  const earning = await createTeacherEarning(
    {
      orderId: order.id,
      paymentTransactionId: paymentTransaction.id,
      teacherId: order.course.authorId,
      courseId: order.course.id,
      originalCourseId: order.course.id,
      courseTitleSnapshot: order.course.title,
      commissionPolicyId: activePolicy.id,
      commissionPolicyVersion: activePolicy.version,
      holdingPeriodDaysSnapshot: activePolicy.holdingPeriodDays,
      completionSource: 'SEPAY_WEBHOOK',
      paymentMethodSnapshot: 'SEPAY_BANK_TRANSFER',
      currency: 'VND',
      grossAmount: order.amount,
      discountAmount: order.discount,
      commissionBase: order.total,
      teacherRateBps: activePolicy.teacherRateBps,
      platformRateBps: activePolicy.platformRateBps,
      teacherAmount,
      platformAmount,
      status: isImmediate ? 'AVAILABLE' : 'PENDING',
      recognizedAt,
      availableAt,
      releasedAt: isImmediate ? recognizedAt : null
    },
    tx
  )

  // 9. Zero-share rule (Finding 02): DO NOT create a zero-value ledger row!
  if (isZeroShare) {
    return { outcome: 'CREATED', earningId: earning.id, ledgerEntryCreated: false }
  }

  // 10. Append immutable positive TeacherLedgerEntry (validated by DB composite FK + trigger)
  await createTeacherLedgerEntry(
    {
      teacherId: order.course.authorId,
      earningId: earning.id,
      entryType: 'EARNING_RECOGNIZED',
      currency: 'VND',
      pendingDelta: isImmediate ? new Prisma.Decimal(0) : teacherAmount,
      availableDelta: isImmediate ? teacherAmount : new Prisma.Decimal(0),
      reservedDelta: new Prisma.Decimal(0),
      paidOutDelta: new Prisma.Decimal(0),
      idempotencyKey: `earning:recognize:${order.id}`,
      reason: `SePay commission recognized for order ${order.code}`
    },
    tx
  )

  return { outcome: 'CREATED', earningId: earning.id, ledgerEntryCreated: true }
}
```
