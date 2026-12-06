import { Prisma } from '@prisma/client'
import { performance } from 'node:perf_hooks'
import { prisma, PrismaTransactionClient } from '~/config/prisma'
import {
  COMMISSION_CURRENCY_VND,
  CommissionDomainError,
  CommissionIntegrityError,
  CommissionValidationError
} from '~/models/commission.model'
import {
  appendTeacherLedgerEntry,
  findTeacherEarningWithLedgerById,
  getDbAuthoritativeTimestamp,
  lockTeacherEarningForRelease,
  markTeacherEarningReleasedTx
} from '~/repositories/commission.repository'
import { emitCommissionDiagnostic } from '~/services/commissionDiagnostics.service'
import { calculateCommissionSplit } from '~/utils/commissionCalculator'
import { formatWholeVndString } from '~/utils/commissionMoney'
import { mapPrismaError } from '~/utils/prismaError'
import { normalizeUUID } from '~/utils/uuid'

/**
 * TMDEMY — ATOMIC EARNINGS RELEASE SERVICE (STEP 09.3)
 *
 * Transitions matured PENDING TeacherEarnings to AVAILABLE and appends the
 * matching EARNING_RELEASED ledger movement (-teacherAmount pending, +teacherAmount available)
 * inside a single PostgreSQL SERIALIZABLE transaction using earning-level locking.
 *
 * Key invariants:
 * - Uses ONLY the immutable TeacherEarning snapshot (never latest CommissionPolicy).
 * - Never requires Commission to remain currently enabled (deactivation cannot freeze
 *   already-recognized legitimate Teacher obligations).
 * - Uses authoritative PostgreSQL clock_timestamp() for releasedAt (releasedAt >= availableAt).
 * - Relies on Migration #19 deferred trigger `trg_teacher_earnings_require_release_ledger`.
 */

const MAX_RELEASE_TX_RETRIES = 4

export const buildReleaseLedgerIdempotencyKey = (earningId: string): string => `earning:${earningId}:released`

/**
 * Test-only in-process fault injection hooks (active ONLY when NODE_ENV === 'test').
 * Never exposed through any HTTP endpoint.
 */
export interface CommissionReleaseTestHooks {
  failBeforeStatusUpdate?: (earningId: string) => void
  failAfterStatusUpdateBeforeLedger?: (earningId: string) => void
  failDuringLedgerInsert?: (earningId: string) => void
  skipLedgerInsertForDeferredTest?: boolean
}

export type CommissionReleaseOutcome =
  | {
      status: 'RELEASED'
      earningId: string
      teacherId: string
      amount: string
      availableAt: Date
      releasedAt: Date
      releaseDelayMs: number
      idempotencyKey: string
    }
  | {
      status: 'ALREADY_RELEASED'
      earningId: string
      teacherId: string
      amount: string
      releasedAt: Date
    }
  | {
      status: 'NOT_DUE'
      earningId: string
      teacherId: string
      availableAt: Date
      cutoffAt: Date
    }
  | {
      status: 'IMMEDIATELY_AVAILABLE'
      earningId: string
      teacherId: string
      amount: string
      releasedAt: Date
    }
  | {
      status: 'ZERO_SHARE'
      earningId: string
      teacherId: string
      releasedAt: Date
    }
  | {
      status: 'NOT_FOUND'
      earningId: string
    }

const getRawPgErrorCode = (error: Prisma.PrismaClientKnownRequestError): string | undefined => {
  const meta = error.meta as { code?: unknown } | undefined
  return typeof meta?.code === 'string' ? meta.code : undefined
}

const isRetryableReleaseTxError = (error: unknown): { retryable: boolean; code?: string } => {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return { retryable: false }
  if (error.code === 'P2034') return { retryable: true, code: error.code }
  const rawPgCode = getRawPgErrorCode(error)
  if (error.code === 'P2010' && (rawPgCode === '40001' || rawPgCode === '40P01')) {
    return { retryable: true, code: rawPgCode }
  }
  return { retryable: false }
}

const runCommissionReleaseTransaction = async <T>(
  earningId: string,
  work: (tx: PrismaTransactionClient) => Promise<T>
): Promise<T> => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(work, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 10000,
        timeout: 20000
      })
    } catch (error: unknown) {
      if (error instanceof CommissionDomainError) {
        throw error
      }
      const retryCheck = isRetryableReleaseTxError(error)
      if (retryCheck.retryable) {
        if (attempt < MAX_RELEASE_TX_RETRIES) {
          emitCommissionDiagnostic({
            event: 'release_transaction_retry',
            earningId,
            retryAttempt: attempt + 1,
            errorCode: retryCheck.code
          })
          continue
        }
        emitCommissionDiagnostic({
          event: 'release_retry_exhausted',
          earningId,
          retryAttempt: attempt + 1,
          errorCode: retryCheck.code
        })
      }
      const mapped = mapPrismaError(error)
      if (mapped) {
        const code = mapped.errorCode ?? 'RELEASE_DATABASE_ERROR'
        throw new CommissionIntegrityError(code, `Commission release database error (${code})`)
      }
      throw error
    }
  }
}

type EarningWithLedger = NonNullable<Awaited<ReturnType<typeof findTeacherEarningWithLedgerById>>>

const verifyEarningSnapshotFormula = (earning: EarningWithLedger): void => {
  if (earning.currency !== COMMISSION_CURRENCY_VND) {
    throw new CommissionIntegrityError('UNSUPPORTED_EARNING_CURRENCY', `Unsupported currency ${earning.currency}`)
  }
  const expected = calculateCommissionSplit({
    commissionBase: earning.commissionBase,
    teacherRateBps: earning.teacherRateBps,
    platformRateBps: earning.platformRateBps
  })
  if (!earning.teacherAmount.eq(expected.teacherAmount) || !earning.platformAmount.eq(expected.platformAmount)) {
    throw new CommissionIntegrityError(
      'EARNING_FORMULA_CORRUPTION',
      `TeacherEarning ${earning.id} amounts conflict with its immutable policy snapshot`
    )
  }
}

const verifyAlreadyAvailableState = (earning: EarningWithLedger): CommissionReleaseOutcome => {
  const recognizedEntries = earning.ledgerEntries.filter((e) => e.entryType === 'EARNING_RECOGNIZED')
  const releasedEntries = earning.ledgerEntries.filter((e) => e.entryType === 'EARNING_RELEASED')

  if (!earning.releasedAt) {
    throw new CommissionIntegrityError(
      'AVAILABLE_MISSING_RELEASED_AT',
      `AVAILABLE TeacherEarning ${earning.id} is missing releasedAt`
    )
  }

  // Case A: Zero-share earning (teacherAmount = 0)
  if (earning.teacherAmount.isZero()) {
    if (recognizedEntries.length !== 0 || releasedEntries.length !== 0) {
      throw new CommissionIntegrityError(
        'ZERO_SHARE_UNEXPECTED_LEDGER',
        `Zero-share TeacherEarning ${earning.id} must not have ledger entries`
      )
    }
    return {
      status: 'ZERO_SHARE',
      earningId: earning.id,
      teacherId: earning.teacherId,
      releasedAt: earning.releasedAt
    }
  }

  // Positive teacherAmount: must have exactly 1 EARNING_RECOGNIZED
  if (recognizedEntries.length !== 1) {
    throw new CommissionIntegrityError(
      'MISSING_OR_DUPLICATE_RECOGNITION_LEDGER',
      `Positive TeacherEarning ${earning.id} must have exactly 1 EARNING_RECOGNIZED ledger entry (found ${recognizedEntries.length})`
    )
  }
  const rec = recognizedEntries[0]
  if (rec.teacherId !== earning.teacherId) {
    throw new CommissionIntegrityError('LEDGER_OWNER_MISMATCH', 'Recognition ledger teacherId mismatch')
  }

  // Case B: Immediately available at recognition (holdingPeriodDaysSnapshot === 0)
  if (earning.holdingPeriodDaysSnapshot === 0) {
    if (
      releasedEntries.length !== 0 ||
      !rec.pendingDelta.isZero() ||
      !rec.availableDelta.eq(earning.teacherAmount) ||
      !rec.reservedDelta.isZero() ||
      !rec.paidOutDelta.isZero()
    ) {
      throw new CommissionIntegrityError(
        'IMMEDIATE_AVAILABLE_LEDGER_CONFLICT',
        `Immediate-available TeacherEarning ${earning.id} has inconsistent ledger entries`
      )
    }
    return {
      status: 'IMMEDIATELY_AVAILABLE',
      earningId: earning.id,
      teacherId: earning.teacherId,
      amount: formatWholeVndString(earning.teacherAmount),
      releasedAt: earning.releasedAt
    }
  }

  // Case C: Positive holding period earning already released
  if (releasedEntries.length !== 1) {
    throw new CommissionIntegrityError(
      'MISSING_OR_DUPLICATE_RELEASE_LEDGER',
      `Released TeacherEarning ${earning.id} must have exactly 1 EARNING_RELEASED ledger entry (found ${releasedEntries.length})`
    )
  }
  const rel = releasedEntries[0]
  if (
    rel.teacherId !== earning.teacherId ||
    !rec.pendingDelta.eq(earning.teacherAmount) ||
    !rec.availableDelta.isZero() ||
    !rel.pendingDelta.eq(earning.teacherAmount.neg()) ||
    !rel.availableDelta.eq(earning.teacherAmount) ||
    !rel.reservedDelta.isZero() ||
    !rel.paidOutDelta.isZero() ||
    earning.releasedAt.getTime() < earning.availableAt.getTime()
  ) {
    throw new CommissionIntegrityError(
      'RELEASE_LEDGER_INTEGRITY_CONFLICT',
      `Released TeacherEarning ${earning.id} violates release ledger or timestamp invariants`
    )
  }

  return {
    status: 'ALREADY_RELEASED',
    earningId: earning.id,
    teacherId: earning.teacherId,
    amount: formatWholeVndString(earning.teacherAmount),
    releasedAt: earning.releasedAt
  }
}

/**
 * Transaction-aware earning release core.
 * Requires an explicit parent transaction client (`tx`).
 */
export const releaseTeacherEarningTx = async (params: {
  earningId: string
  cutoffAt?: Date
  tx: PrismaTransactionClient
  __testHooks?: CommissionReleaseTestHooks
}): Promise<CommissionReleaseOutcome> => {
  const { tx } = params
  if (!tx) {
    throw new CommissionValidationError('TRANSACTION_REQUIRED', 'releaseTeacherEarningTx requires an active tx')
  }
  if (
    params.cutoffAt !== undefined &&
    (!(params.cutoffAt instanceof Date) || Number.isNaN(params.cutoffAt.getTime()))
  ) {
    throw new CommissionValidationError('INVALID_CUTOFF_AT', 'cutoffAt must be a valid Date')
  }

  const earningId = normalizeUUID(params.earningId, 'earningId')
  const testHooks = process.env.NODE_ENV === 'test' ? params.__testHooks : undefined

  // 1. Acquire earning-level lock (advisory + SELECT FOR UPDATE on this single earning row)
  const exists = await lockTeacherEarningForRelease(earningId, tx)
  if (!exists) {
    return { status: 'NOT_FOUND', earningId }
  }

  // 2. Capture authoritative PostgreSQL timestamp AFTER lock acquisition
  const dbNow = await getDbAuthoritativeTimestamp(tx)
  // Never permit a caller-supplied future cutoffAt to release an earning ahead of real DB time
  const effectiveCutoff = params.cutoffAt && params.cutoffAt.getTime() < dbNow.getTime() ? params.cutoffAt : dbNow

  // 3. Revalidate earning + ledger evidence under lock
  const earning = await findTeacherEarningWithLedgerById(earningId, tx)
  if (!earning) {
    return { status: 'NOT_FOUND', earningId }
  }

  verifyEarningSnapshotFormula(earning)

  if (earning.status === 'AVAILABLE') {
    return verifyAlreadyAvailableState(earning)
  }

  // Status is PENDING: validate snapshot and existing recognition evidence
  if (earning.teacherAmount.lte(0) || earning.holdingPeriodDaysSnapshot <= 0 || earning.releasedAt !== null) {
    throw new CommissionIntegrityError(
      'INVALID_PENDING_EARNING_STATE',
      `PENDING TeacherEarning ${earning.id} violates positive amount, positive holding period, or null releasedAt invariant`
    )
  }

  const recognizedEntries = earning.ledgerEntries.filter((e) => e.entryType === 'EARNING_RECOGNIZED')
  const releasedEntries = earning.ledgerEntries.filter((e) => e.entryType === 'EARNING_RELEASED')

  if (recognizedEntries.length !== 1 || releasedEntries.length !== 0) {
    throw new CommissionIntegrityError(
      'INVALID_PENDING_LEDGER_EVIDENCE',
      `PENDING TeacherEarning ${earning.id} must have 1 EARNING_RECOGNIZED and 0 EARNING_RELEASED entries (found ${recognizedEntries.length}/${releasedEntries.length})`
    )
  }

  const rec = recognizedEntries[0]
  if (
    rec.teacherId !== earning.teacherId ||
    !rec.pendingDelta.eq(earning.teacherAmount) ||
    !rec.availableDelta.isZero() ||
    !rec.reservedDelta.isZero() ||
    !rec.paidOutDelta.isZero()
  ) {
    throw new CommissionIntegrityError(
      'PENDING_RECOGNITION_LEDGER_MISMATCH',
      `PENDING TeacherEarning ${earning.id} recognition ledger deltas do not match teacherAmount`
    )
  }

  // 4. Verify maturity against authoritative cutoff AND current DB timestamp
  if (earning.availableAt.getTime() > effectiveCutoff.getTime() || earning.availableAt.getTime() > dbNow.getTime()) {
    return {
      status: 'NOT_DUE',
      earningId: earning.id,
      teacherId: earning.teacherId,
      availableAt: earning.availableAt,
      cutoffAt: effectiveCutoff
    }
  }

  testHooks?.failBeforeStatusUpdate?.(earning.id)

  // 5. Conditional PENDING -> AVAILABLE transition using actual PostgreSQL release timestamp `dbNow`
  const updated = await markTeacherEarningReleasedTx(earning.id, dbNow, tx)
  if (!updated) {
    throw new CommissionIntegrityError(
      'EARNING_RELEASE_TRANSITION_CONFLICT',
      `Conditional PENDING -> AVAILABLE transition failed for TeacherEarning ${earning.id}`
    )
  }

  testHooks?.failAfterStatusUpdateBeforeLedger?.(earning.id)

  // 6. Append deterministic EARNING_RELEASED ledger movement (-T pending, +T available)
  const idempotencyKey = buildReleaseLedgerIdempotencyKey(earning.id)
  if (!testHooks?.skipLedgerInsertForDeferredTest) {
    testHooks?.failDuringLedgerInsert?.(earning.id)
    await appendTeacherLedgerEntry(
      {
        teacherId: earning.teacherId,
        earningId: earning.id,
        entryType: 'EARNING_RELEASED',
        currency: COMMISSION_CURRENCY_VND,
        pendingDelta: earning.teacherAmount.neg(),
        availableDelta: earning.teacherAmount,
        reservedDelta: 0,
        paidOutDelta: 0,
        idempotencyKey,
        reason: `Holding period matured (${earning.holdingPeriodDaysSnapshot}d); released to available balance`,
        createdById: null
      },
      tx
    )
  }

  const releaseDelayMs = Math.max(0, dbNow.getTime() - earning.availableAt.getTime())

  return {
    status: 'RELEASED',
    earningId: earning.id,
    teacherId: earning.teacherId,
    amount: formatWholeVndString(earning.teacherAmount),
    availableAt: earning.availableAt,
    releasedAt: dbNow,
    releaseDelayMs,
    idempotencyKey
  }
}

/**
 * Standalone transactional earning release service with SERIALIZABLE retries
 * and strictly post-commit structured diagnostics.
 */
export const releaseTeacherEarningService = async (
  earningIdInput: string,
  options?: {
    cutoffAt?: Date
    __testHooks?: CommissionReleaseTestHooks
  }
): Promise<CommissionReleaseOutcome> => {
  const earningId = normalizeUUID(earningIdInput, 'earningId')
  const startedAt = performance.now()

  try {
    const outcome = await runCommissionReleaseTransaction(earningId, (tx) =>
      releaseTeacherEarningTx({
        earningId,
        cutoffAt: options?.cutoffAt,
        tx,
        __testHooks: options?.__testHooks
      })
    )

    const durationMs = performance.now() - startedAt
    if (outcome.status === 'RELEASED') {
      emitCommissionDiagnostic({
        event: 'earning_released',
        earningId: outcome.earningId,
        teacherId: outcome.teacherId,
        outcome: outcome.status,
        releaseDelayMs: outcome.releaseDelayMs,
        durationMs
      })
    } else if (outcome.status === 'ALREADY_RELEASED') {
      emitCommissionDiagnostic({
        event: 'earning_already_released',
        earningId: outcome.earningId,
        teacherId: outcome.teacherId,
        outcome: outcome.status,
        durationMs
      })
    } else if (outcome.status === 'NOT_DUE') {
      emitCommissionDiagnostic({
        event: 'earning_not_due',
        earningId: outcome.earningId,
        teacherId: outcome.teacherId,
        outcome: outcome.status,
        durationMs
      })
    }

    return outcome
  } catch (error: unknown) {
    const errorCode = error instanceof CommissionDomainError ? error.code : 'RELEASE_UNEXPECTED_ERROR'
    emitCommissionDiagnostic({
      event: 'release_failed',
      earningId,
      errorCode,
      durationMs: performance.now() - startedAt
    })
    throw error
  }
}
