import { randomUUID } from 'node:crypto'
import { PrismaTransactionClient } from '~/config/prisma'
import { COMMISSION_CURRENCY_VND, CommissionIntegrityError, CommissionValidationError } from '~/models/commission.model'
import {
  appendTeacherLedgerEntry,
  createTeacherEarning,
  lockAndReadCommissionConfigVersion
} from '~/repositories/commission.repository'
import {
  CommissionSkipReason,
  ExistingEarningWithLedger,
  evaluateCommissionEligibilityTx
} from '~/services/commissionEligibility.service'
import { calculateCommissionSplit } from '~/utils/commissionCalculator'
import { formatWholeVndString } from '~/utils/commissionMoney'
import { normalizeUUID } from '~/utils/uuid'

/**
 * TMDEMY — COMMISSION RECOGNITION SERVICE (STEP 09.2)
 *
 * Participates strictly inside the caller's existing database transaction (`tx` mandatory).
 * Never starts a nested transaction, never calls external HTTP/SePay APIs, never mutates
 * existing financial records, and never writes wallet projections.
 */

const DAY_MS = 86_400_000

export type CommissionRecognitionResult =
  | {
      status: 'RECOGNIZED'
      earningId: string
      policyVersion: number
      teacherAmount: string
      platformAmount: string
      earningStatus: 'PENDING' | 'AVAILABLE'
      ledgerEntryCreated: boolean
    }
  | {
      status: 'ALREADY_RECOGNIZED'
      earningId: string
      policyVersion: number
      teacherAmount: string
      platformAmount: string
    }
  | {
      status: 'SKIPPED'
      reason: CommissionSkipReason
    }

/**
 * Test-only in-process fault injection hook (active ONLY when NODE_ENV === 'test').
 * Never exposed through any HTTP endpoint.
 */
export interface CommissionRecognitionTestHooks {
  failBeforeEarningInsert?: () => void
  failAfterEarningBeforeLedger?: (earningId: string) => void
  failDuringLedgerInsert?: (earningId: string) => void
  skipLedgerInsertForDeferredTest?: boolean
}

export const buildRecognitionLedgerIdempotencyKey = (earningId: string): string => `earning:${earningId}:recognized`

/**
 * Strictly validates an existing TeacherEarning + its recognition ledger entry
 * for idempotency without comparing against newer policies.
 */
const verifyExistingRecognitionIntegrity = (
  existing: ExistingEarningWithLedger,
  orderId: string,
  paymentTransactionId: string
): void => {
  if (existing.orderId !== orderId || existing.paymentTransactionId !== paymentTransactionId) {
    throw new CommissionIntegrityError(
      'EXISTING_EARNING_EVIDENCE_CONFLICT',
      'Existing TeacherEarning conflicts with supplied Order or PaymentTransaction evidence'
    )
  }

  // Re-verify internal mathematical conservation against its OWN immutable snapshot policy rates
  const expected = calculateCommissionSplit({
    commissionBase: existing.commissionBase,
    teacherRateBps: existing.teacherRateBps,
    platformRateBps: existing.platformRateBps
  })
  if (!existing.teacherAmount.eq(expected.teacherAmount) || !existing.platformAmount.eq(expected.platformAmount)) {
    throw new CommissionIntegrityError(
      'EXISTING_EARNING_AMOUNT_CORRUPTION',
      'Existing TeacherEarning monetary amounts conflict with its snapshotted rates'
    )
  }

  const recognizedEntries = existing.ledgerEntries.filter((e) => e.entryType === 'EARNING_RECOGNIZED')
  if (existing.teacherAmount.isZero()) {
    if (recognizedEntries.length !== 0) {
      throw new CommissionIntegrityError(
        'ZERO_SHARE_UNEXPECTED_LEDGER',
        'Zero-share TeacherEarning must not have recognition ledger entries'
      )
    }
    return
  }

  if (recognizedEntries.length !== 1) {
    throw new CommissionIntegrityError(
      'MISSING_OR_DUPLICATE_RECOGNITION_LEDGER',
      `Positive TeacherEarning must have exactly 1 EARNING_RECOGNIZED ledger entry (found ${recognizedEntries.length})`
    )
  }

  const rec = recognizedEntries[0]
  if (rec.teacherId !== existing.teacherId) {
    throw new CommissionIntegrityError('LEDGER_OWNER_MISMATCH', 'Existing recognition ledger entry owner mismatch')
  }
  const credited = rec.pendingDelta.plus(rec.availableDelta)
  if (!credited.eq(existing.teacherAmount)) {
    throw new CommissionIntegrityError(
      'LEDGER_AMOUNT_MISMATCH',
      'Existing recognition ledger delta does not match TeacherEarning.teacherAmount'
    )
  }
}

export const recognizeOrderCommissionTx = async (params: {
  orderId: string
  paymentTransactionId: string
  settledAt: Date
  tx: PrismaTransactionClient
  skipCoordinationLock?: boolean
  __testHooks?: CommissionRecognitionTestHooks
}): Promise<CommissionRecognitionResult> => {
  const { tx, settledAt } = params
  if (!tx) {
    throw new CommissionValidationError('TRANSACTION_REQUIRED', 'recognizeOrderCommissionTx requires an active tx')
  }
  if (!(settledAt instanceof Date) || Number.isNaN(settledAt.getTime())) {
    throw new CommissionValidationError('INVALID_SETTLED_AT', 'settledAt must be a valid Date')
  }

  const orderId = normalizeUUID(params.orderId, 'orderId')
  const paymentTransactionId = normalizeUUID(params.paymentTransactionId, 'paymentTransactionId')
  const testHooks = process.env.NODE_ENV === 'test' ? params.__testHooks : undefined

  // 1. Ensure canonical coordination lock + singleton config_version FOR SHARE is held
  if (!params.skipCoordinationLock) {
    await lockAndReadCommissionConfigVersion(tx)
  }

  // 2. Load persisted Order and PaymentTransaction inside tx
  const [order, paymentTransaction] = await Promise.all([
    tx.order.findUnique({ where: { id: orderId } }),
    tx.paymentTransaction.findUnique({ where: { id: paymentTransactionId } })
  ])

  if (!order) {
    throw new CommissionIntegrityError('ORDER_NOT_FOUND', 'Order not found during commission recognition')
  }
  if (!paymentTransaction) {
    throw new CommissionIntegrityError(
      'PAYMENT_TRANSACTION_NOT_FOUND',
      'PaymentTransaction not found during commission recognition'
    )
  }

  // 3. Evaluate eligibility, activation window, ownership, and effective policy
  const evaluation = await evaluateCommissionEligibilityTx({
    order,
    paymentTransaction,
    settledAt,
    tx
  })

  if (evaluation.status === 'SKIPPED') {
    return { status: 'SKIPPED', reason: evaluation.reason }
  }

  if (evaluation.status === 'EXISTING_RECOGNITION') {
    verifyExistingRecognitionIntegrity(evaluation.existing, orderId, paymentTransactionId)
    return {
      status: 'ALREADY_RECOGNIZED',
      earningId: evaluation.existing.id,
      policyVersion: evaluation.existing.commissionPolicyVersion,
      teacherAmount: formatWholeVndString(evaluation.existing.teacherAmount),
      platformAmount: formatWholeVndString(evaluation.existing.platformAmount)
    }
  }

  const { course, teacherId, policy } = evaluation

  // 4. Compute exact whole-VND commission split (reusing STEP 09.1 pure calculator)
  const split = calculateCommissionSplit({
    commissionBase: order.total,
    teacherRateBps: policy.teacherRateBps,
    platformRateBps: policy.platformRateBps
  })

  // 5. Determine lifecycle timestamps & status for Cases A / B / C
  const isZeroShare = split.exact.teacherAmount === 0n
  const isImmediateAvailable = isZeroShare || policy.holdingPeriodDays === 0
  const recognizedAt = settledAt
  const availableAt = isImmediateAvailable
    ? recognizedAt
    : new Date(recognizedAt.getTime() + policy.holdingPeriodDays * DAY_MS)
  const releasedAt = isImmediateAvailable ? recognizedAt : null
  const earningStatus: 'PENDING' | 'AVAILABLE' = isImmediateAvailable ? 'AVAILABLE' : 'PENDING'

  testHooks?.failBeforeEarningInsert?.()

  // 6. Insert immutable TeacherEarning snapshot
  const earningId = randomUUID()
  const earning = await createTeacherEarning(
    {
      id: earningId,
      orderId: order.id,
      paymentTransactionId: paymentTransaction.id,
      teacherId,
      courseId: course.id,
      originalCourseId: course.id,
      courseTitleSnapshot: course.title,
      commissionPolicyId: policy.id,
      commissionPolicyVersion: policy.version,
      holdingPeriodDaysSnapshot: policy.holdingPeriodDays,
      completionSource: 'SEPAY_WEBHOOK',
      paymentMethodSnapshot: 'SEPAY_BANK_TRANSFER',
      currency: COMMISSION_CURRENCY_VND,
      grossAmount: order.amount,
      discountAmount: order.discount,
      commissionBase: split.commissionBase,
      teacherRateBps: policy.teacherRateBps,
      platformRateBps: policy.platformRateBps,
      teacherAmount: split.teacherAmount,
      platformAmount: split.platformAmount,
      status: earningStatus,
      recognizedAt,
      availableAt,
      releasedAt
    },
    tx
  )

  testHooks?.failAfterEarningBeforeLedger?.(earning.id)

  // 7. Insert required EARNING_RECOGNIZED ledger entry for positive Teacher share (0 entries for zero share)
  let ledgerEntryCreated = false
  if (!isZeroShare && !testHooks?.skipLedgerInsertForDeferredTest) {
    testHooks?.failDuringLedgerInsert?.(earning.id)
    const pendingDelta = earningStatus === 'PENDING' ? split.teacherAmount : 0
    const availableDelta = earningStatus === 'AVAILABLE' ? split.teacherAmount : 0

    await appendTeacherLedgerEntry(
      {
        teacherId,
        earningId: earning.id,
        entryType: 'EARNING_RECOGNIZED',
        currency: COMMISSION_CURRENCY_VND,
        pendingDelta,
        availableDelta,
        reservedDelta: 0,
        paidOutDelta: 0,
        idempotencyKey: buildRecognitionLedgerIdempotencyKey(earning.id),
        reason: `Commission recognized for order ${order.code} (policy v${policy.version})`,
        createdById: null
      },
      tx
    )
    ledgerEntryCreated = true
  }

  return {
    status: 'RECOGNIZED',
    earningId: earning.id,
    policyVersion: policy.version,
    teacherAmount: split.serialized.teacherAmount,
    platformAmount: split.serialized.platformAmount,
    earningStatus,
    ledgerEntryCreated
  }
}
