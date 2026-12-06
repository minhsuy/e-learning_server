import { Prisma } from '@prisma/client'
import {
  COMMISSION_BPS_TOTAL,
  COMMISSION_MAX_BASE_VND,
  CommissionIntegrityError,
  CommissionValidationError
} from '~/models/commission.model'
import {
  MonetaryWholeVndInput,
  formatWholeVndString,
  parseWholeVndBigInt,
  wholeVndBigIntToDecimal
} from '~/utils/commissionMoney'

/**
 * TMDEMY — PURE EXACT COMMISSION CALCULATOR (STEP 09.1)
 *
 * Pure financial arithmetic utility using exact BigInt math and Prisma.Decimal
 * representation. No database access, no HTTP dependencies, no SePay dependencies,
 * no side effects.
 *
 * Formula (approved STEP 09.0.1 policy baseline):
 *   teacherAmount  = FLOOR(commissionBase * teacherRateBps / 10000)
 *   platformAmount = commissionBase - teacherAmount
 *   teacherAmount + platformAmount === commissionBase
 */

export interface CommissionSplitInput {
  commissionBase: MonetaryWholeVndInput
  teacherRateBps: number
  platformRateBps: number
}

export interface CommissionSplitResult {
  commissionBase: Prisma.Decimal
  teacherRateBps: number
  platformRateBps: number
  teacherAmount: Prisma.Decimal
  platformAmount: Prisma.Decimal
  exact: {
    commissionBase: bigint
    teacherAmount: bigint
    platformAmount: bigint
  }
  serialized: {
    commissionBase: string
    teacherAmount: string
    platformAmount: string
  }
}

export interface OrderMonetaryInvariantInput {
  grossAmount: MonetaryWholeVndInput
  discountAmount: MonetaryWholeVndInput
  commissionBase: MonetaryWholeVndInput
}

export interface ValidatedOrderMonetarySnapshot {
  grossAmount: Prisma.Decimal
  discountAmount: Prisma.Decimal
  commissionBase: Prisma.Decimal
  exact: {
    grossAmount: bigint
    discountAmount: bigint
    commissionBase: bigint
  }
}

const validateBpsPair = (teacherRateBps: number, platformRateBps: number): void => {
  if (typeof teacherRateBps !== 'number' || !Number.isFinite(teacherRateBps) || !Number.isInteger(teacherRateBps)) {
    throw new CommissionValidationError('INVALID_TEACHER_RATE_BPS', 'teacherRateBps must be a finite integer')
  }
  if (typeof platformRateBps !== 'number' || !Number.isFinite(platformRateBps) || !Number.isInteger(platformRateBps)) {
    throw new CommissionValidationError('INVALID_PLATFORM_RATE_BPS', 'platformRateBps must be a finite integer')
  }
  if (teacherRateBps < 0 || teacherRateBps > COMMISSION_BPS_TOTAL) {
    throw new CommissionValidationError(
      'TEACHER_RATE_BPS_OUT_OF_RANGE',
      `teacherRateBps must be between 0 and ${COMMISSION_BPS_TOTAL}`
    )
  }
  if (platformRateBps < 0 || platformRateBps > COMMISSION_BPS_TOTAL) {
    throw new CommissionValidationError(
      'PLATFORM_RATE_BPS_OUT_OF_RANGE',
      `platformRateBps must be between 0 and ${COMMISSION_BPS_TOTAL}`
    )
  }
  if (teacherRateBps + platformRateBps !== COMMISSION_BPS_TOTAL) {
    throw new CommissionValidationError(
      'BPS_SUM_MISMATCH',
      `teacherRateBps (${teacherRateBps}) + platformRateBps (${platformRateBps}) must equal ${COMMISSION_BPS_TOTAL}`
    )
  }
}

/**
 * Pure exact commission allocation calculation in whole-integer VND.
 */
export const calculateCommissionSplit = (input: CommissionSplitInput): CommissionSplitResult => {
  if (!input || typeof input !== 'object') {
    throw new CommissionValidationError('INVALID_INPUT', 'Commission split input must be an object')
  }

  validateBpsPair(input.teacherRateBps, input.platformRateBps)

  const baseBigInt = parseWholeVndBigInt(input.commissionBase, 'commissionBase')
  if (baseBigInt <= 0n) {
    throw new CommissionValidationError(
      'NON_POSITIVE_COMMISSION_BASE',
      'commissionBase must be strictly greater than 0'
    )
  }
  if (baseBigInt > COMMISSION_MAX_BASE_VND) {
    throw new CommissionValidationError(
      'COMMISSION_BASE_EXCEEDS_MAX',
      `commissionBase (${baseBigInt.toString(10)}) exceeds maximum supported DECIMAL(12,2) whole-VND limit (${COMMISSION_MAX_BASE_VND.toString(10)})`
    )
  }

  // Exact integer floor division for non-negative operands:
  // BigInt division truncates toward zero, which equals mathematical FLOOR for non-negative values.
  const bpsTotalBigInt = BigInt(COMMISSION_BPS_TOTAL)
  const teacherBigInt = (baseBigInt * BigInt(input.teacherRateBps)) / bpsTotalBigInt
  const platformBigInt = baseBigInt - teacherBigInt

  // Defensive conservation assertions (must never fail unless runtime arithmetic is broken)
  if (teacherBigInt < 0n || platformBigInt < 0n) {
    throw new CommissionIntegrityError(
      'NEGATIVE_ALLOCATION',
      'Calculated commission allocation produced a negative amount'
    )
  }
  if (teacherBigInt + platformBigInt !== baseBigInt) {
    throw new CommissionIntegrityError(
      'CONSERVATION_VIOLATION',
      'Calculated teacherAmount + platformAmount does not equal commissionBase'
    )
  }
  if (teacherBigInt * bpsTotalBigInt > baseBigInt * BigInt(input.teacherRateBps)) {
    throw new CommissionIntegrityError('ROUNDING_POLICY_VIOLATION', 'Teacher allocation exceeded exact floor boundary')
  }

  return {
    commissionBase: wholeVndBigIntToDecimal(baseBigInt),
    teacherRateBps: input.teacherRateBps,
    platformRateBps: input.platformRateBps,
    teacherAmount: wholeVndBigIntToDecimal(teacherBigInt),
    platformAmount: wholeVndBigIntToDecimal(platformBigInt),
    exact: {
      commissionBase: baseBigInt,
      teacherAmount: teacherBigInt,
      platformAmount: platformBigInt
    },
    serialized: {
      commissionBase: formatWholeVndString(baseBigInt, 'commissionBase'),
      teacherAmount: formatWholeVndString(teacherBigInt, 'teacherAmount'),
      platformAmount: formatWholeVndString(platformBigInt, 'platformAmount')
    }
  }
}

/**
 * Pure monetary invariant checker for Order -> TeacherEarning snapshot compatibility.
 * Does NOT round or coerce fractional values; fails closed on any discrepancy.
 */
export const validateOrderMonetaryInvariants = (input: OrderMonetaryInvariantInput): ValidatedOrderMonetarySnapshot => {
  const grossBigInt = parseWholeVndBigInt(input.grossAmount, 'grossAmount')
  const discountBigInt = parseWholeVndBigInt(input.discountAmount, 'discountAmount')
  const baseBigInt = parseWholeVndBigInt(input.commissionBase, 'commissionBase')

  if (discountBigInt > grossBigInt) {
    throw new CommissionValidationError('DISCOUNT_EXCEEDS_GROSS', 'discountAmount cannot exceed grossAmount')
  }
  if (baseBigInt <= 0n) {
    throw new CommissionValidationError('NON_POSITIVE_COMMISSION_BASE', 'commissionBase must be strictly positive')
  }
  if (baseBigInt > COMMISSION_MAX_BASE_VND) {
    throw new CommissionValidationError(
      'COMMISSION_BASE_EXCEEDS_MAX',
      `commissionBase exceeds maximum supported whole-VND storage limit (${COMMISSION_MAX_BASE_VND.toString(10)})`
    )
  }
  if (grossBigInt - discountBigInt !== baseBigInt) {
    throw new CommissionValidationError(
      'GROSS_DISCOUNT_BASE_MISMATCH',
      `grossAmount (${grossBigInt.toString(10)}) - discountAmount (${discountBigInt.toString(10)}) does not equal commissionBase (${baseBigInt.toString(10)})`
    )
  }

  return {
    grossAmount: wholeVndBigIntToDecimal(grossBigInt),
    discountAmount: wholeVndBigIntToDecimal(discountBigInt),
    commissionBase: wholeVndBigIntToDecimal(baseBigInt),
    exact: {
      grossAmount: grossBigInt,
      discountAmount: discountBigInt,
      commissionBase: baseBigInt
    }
  }
}
