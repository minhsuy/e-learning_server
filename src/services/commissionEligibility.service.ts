import { Order, PaymentTransaction } from '@prisma/client'
import { PrismaTransactionClient } from '~/config/prisma'
import { CommissionIntegrityError } from '~/models/commission.model'
import {
  CommissionPolicyPayload,
  LockedCourseForSettlement,
  findTeacherEarningWithLedgerByOrderId,
  lockCourseForCommissionSettlement
} from '~/repositories/commission.repository'
import {
  resolveCommissionActivationAtTx,
  resolveEffectiveCommissionPolicyAtTx
} from '~/services/commissionConfig.service'
import { validateOrderMonetaryInvariants } from '~/utils/commissionCalculator'

/**
 * TMDEMY — COMMISSION ELIGIBILITY EVALUATOR (STEP 09.2)
 *
 * Pure transaction-aware evaluator (no nested transaction, no external I/O).
 * Strictly distinguishes:
 *   A. Intentionally excluded business cases (SKIPPED — payment completes normally)
 *   B. Existing valid recognition (EXISTING_RECOGNITION — idempotent verification)
 *   C. Configuration or financial integrity failures (throws CommissionConfigurationError / CommissionIntegrityError)
 */

export type CommissionSkipReason =
  | 'FEATURE_DISABLED'
  | 'BEFORE_ACTIVATION'
  | 'MANUAL_PAYMENT_EXCLUDED'
  | 'FREE_ORDER_EXCLUDED'
  | 'MISSING_COURSE'
  | 'INVALID_TEACHER_OWNERSHIP'

export type ExistingEarningWithLedger = NonNullable<Awaited<ReturnType<typeof findTeacherEarningWithLedgerByOrderId>>>

export type CommissionEligibilityEvaluation =
  | {
      status: 'ELIGIBLE'
      order: Order
      paymentTransaction: PaymentTransaction
      course: LockedCourseForSettlement
      teacherId: string
      policy: CommissionPolicyPayload
      settledAt: Date
    }
  | {
      status: 'EXISTING_RECOGNITION'
      order: Order
      paymentTransaction: PaymentTransaction
      existing: ExistingEarningWithLedger
    }
  | {
      status: 'SKIPPED'
      reason: CommissionSkipReason
    }

export const evaluateCommissionEligibilityTx = async (params: {
  order: Order
  paymentTransaction: PaymentTransaction
  settledAt: Date
  tx: PrismaTransactionClient
}): Promise<CommissionEligibilityEvaluation> => {
  const { order, paymentTransaction, settledAt, tx } = params

  // 1. Check existing recognition FIRST (idempotent retry never compares against newer policies)
  const existing = await findTeacherEarningWithLedgerByOrderId(order.id, tx)
  if (existing) {
    return {
      status: 'EXISTING_RECOGNITION',
      order,
      paymentTransaction,
      existing
    }
  }

  // 2. Payment-method business exclusions (intentional skips — never fail payment)
  if (order.paymentMethod === 'FREE' || order.total.lte(0)) {
    return { status: 'SKIPPED', reason: 'FREE_ORDER_EXCLUDED' }
  }
  if (order.paymentMethod !== 'SEPAY_BANK_TRANSFER') {
    return { status: 'SKIPPED', reason: 'MANUAL_PAYMENT_EXCLUDED' }
  }

  // 3. Verify authoritative activation window BEFORE requiring policy or failing on disabled config
  const activation = await resolveCommissionActivationAtTx(settledAt, tx)
  if (activation.status === 'DISABLED') {
    return {
      status: 'SKIPPED',
      reason: activation.reason === 'BEFORE_ACTIVATION' ? 'BEFORE_ACTIVATION' : 'FEATURE_DISABLED'
    }
  }

  // 4. Verify trusted SePay settlement evidence (integrity error if broken during enabled settlement)
  if (
    order.status !== 'COMPLETED' ||
    !order.paidAt ||
    paymentTransaction.status !== 'SUCCESS' ||
    paymentTransaction.orderId !== order.id ||
    !paymentTransaction.transferAmount.eq(order.total)
  ) {
    throw new CommissionIntegrityError(
      'INVALID_SETTLEMENT_EVIDENCE',
      'Commission recognition requires COMPLETED SePay Order and matching SUCCESS PaymentTransaction'
    )
  }

  // 5. Verify whole-VND monetary snapshot invariants (fail closed — never round or coerce)
  try {
    validateOrderMonetaryInvariants({
      grossAmount: order.amount,
      discountAmount: order.discount,
      commissionBase: order.total
    })
  } catch (err: unknown) {
    throw new CommissionIntegrityError(
      'INVALID_MONETARY_SNAPSHOT',
      err instanceof Error ? err.message : 'Order monetary snapshot violates whole-VND invariants'
    )
  }

  // 6. Lock & validate Course + authoritative Teacher ownership at settlement
  if (!order.courseId) {
    return { status: 'SKIPPED', reason: 'MISSING_COURSE' }
  }
  const lockedCourse = await lockCourseForCommissionSettlement(order.courseId, tx)
  if (!lockedCourse) {
    return { status: 'SKIPPED', reason: 'MISSING_COURSE' }
  }
  if (!lockedCourse.authorId) {
    return { status: 'SKIPPED', reason: 'INVALID_TEACHER_OWNERSHIP' }
  }
  if (order.userId === lockedCourse.authorId) {
    throw new CommissionIntegrityError(
      'SELF_PURCHASE_PROHIBITED',
      'Course author cannot earn commission on own purchase'
    )
  }

  // Verify seller User exists in database. Per Section 4.2, do NOT exclude solely because
  // teacher.status === 'INACTIVE' — previously established financial obligations remain valid.
  const seller = await tx.user.findUnique({
    where: { id: lockedCourse.authorId },
    select: { id: true, role: true }
  })
  if (!seller) {
    return { status: 'SKIPPED', reason: 'INVALID_TEACHER_OWNERSHIP' }
  }

  // 7. Resolve effective CommissionPolicy for authoritative settledAt (throws CommissionConfigurationError if missing/invalid)
  const policy = await resolveEffectiveCommissionPolicyAtTx(settledAt, tx)

  return {
    status: 'ELIGIBLE',
    order,
    paymentTransaction,
    course: lockedCourse,
    teacherId: seller.id,
    policy,
    settledAt
  }
}
