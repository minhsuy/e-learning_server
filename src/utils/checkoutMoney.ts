import { Prisma } from '@prisma/client'
import { COMMISSION_MAX_BASE_VND, CommissionIntegrityError, CommissionValidationError } from '~/models/commission.model'
import { validateOrderMonetaryInvariants } from '~/utils/commissionCalculator'
import { MonetaryWholeVndInput, parseWholeVndBigInt, wholeVndBigIntToDecimal } from '~/utils/commissionMoney'

/**
 * TMDEMY — SHARED EXACT CHECKOUT & CATALOG MONETARY UTILITY (STEP 09.1.1)
 *
 * Single source of truth for:
 * - Course whole-VND price validation (0 .. 9,999,999,999 VND)
 * - Fixed-amount (NUMBER) whole-VND coupon validation
 * - Percentage (PERCENTAGE) decimal coupon rate validation (up to 2 decimal places, <= 100%)
 * - Exact Prisma.Decimal discount & checkout total calculation (ZERO floating-point math)
 *
 * Rounding & Discount Policy (STEP 09.1.1):
 * - Course prices and fixed-amount coupons MUST be whole-integer VND.
 * - Percentage coupons MAY retain decimal precision (up to 2 decimal places, e.g. 12.5%).
 * - Percentage discounts are calculated with exact Decimal arithmetic and rounded DOWN (FLOOR)
 *   to whole VND.
 * - Discount is clamped to never exceed grossAmount (`discount = min(rawDiscount, grossAmount)`).
 * - Final total is strictly `grossAmount - discountAmount` (exact whole VND).
 */

export type CanonicalCouponType = 'PERCENTAGE' | 'NUMBER'

export interface ValidatedVndAmount {
  decimal: Prisma.Decimal
  exact: bigint
}

export interface ValidatedCouponValue {
  type: CanonicalCouponType
  decimal: Prisma.Decimal
}

export interface CheckoutMonetaryBreakdown {
  grossAmount: Prisma.Decimal
  discountAmount: Prisma.Decimal
  finalTotal: Prisma.Decimal
  exact: {
    grossAmount: bigint
    discountAmount: bigint
    finalTotal: bigint
  }
}

const PERCENTAGE_DECIMAL_RE = /^\d+(?:\.\d{1,2})?$/

export const normalizeCouponType = (type: unknown): CanonicalCouponType => {
  const upper = String(type ?? 'PERCENTAGE')
    .trim()
    .toUpperCase()
  if (upper === 'NUMBER') return 'NUMBER'
  if (upper === 'PERCENTAGE') return 'PERCENTAGE'
  throw new CommissionValidationError('INVALID_COUPON_TYPE', `Unsupported coupon type: ${String(type)}`)
}

/**
 * Validate a non-negative whole-integer VND course price within DECIMAL(12,2) range.
 */
export const validateCoursePriceVnd = (value: unknown, fieldName = 'price'): ValidatedVndAmount => {
  const exact = parseWholeVndBigInt(value as MonetaryWholeVndInput, fieldName)
  if (exact > COMMISSION_MAX_BASE_VND) {
    throw new CommissionValidationError(
      'COURSE_PRICE_EXCEEDS_MAX',
      `${fieldName} (${exact.toString(10)}) exceeds maximum supported whole-VND amount (${COMMISSION_MAX_BASE_VND.toString(10)})`
    )
  }
  return {
    exact,
    decimal: wholeVndBigIntToDecimal(exact)
  }
}

const parsePercentageDecimal = (value: unknown, fieldName = 'value'): Prisma.Decimal => {
  if (value instanceof Prisma.Decimal) {
    if (!value.isFinite()) {
      throw new CommissionValidationError('NON_FINITE_PERCENTAGE', `${fieldName} must be finite`)
    }
    if (value.decimalPlaces() > 2) {
      throw new CommissionValidationError(
        'PERCENTAGE_PRECISION_EXCEEDED',
        `${fieldName} supports at most 2 decimal places`
      )
    }
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new CommissionValidationError('NON_FINITE_PERCENTAGE', `${fieldName} must be a finite number`)
    }
    const str = value.toString()
    if (/[eE]/.test(str)) {
      throw new CommissionValidationError(
        'UNSUPPORTED_PERCENTAGE_FORMAT',
        `${fieldName} must not use scientific notation`
      )
    }
    if (!PERCENTAGE_DECIMAL_RE.test(str)) {
      throw new CommissionValidationError(
        'INVALID_PERCENTAGE_VALUE',
        `${fieldName} must be a non-negative percentage with at most 2 decimal places`
      )
    }
    return new Prisma.Decimal(str)
  }
  if (typeof value === 'string') {
    if (value.length === 0 || value !== value.trim() || /[eE+,_]/.test(value)) {
      throw new CommissionValidationError('INVALID_PERCENTAGE_STRING', `${fieldName} is not a valid decimal percentage`)
    }
    if (!PERCENTAGE_DECIMAL_RE.test(value)) {
      throw new CommissionValidationError(
        'INVALID_PERCENTAGE_VALUE',
        `${fieldName} must be a non-negative percentage with at most 2 decimal places`
      )
    }
    return new Prisma.Decimal(value)
  }
  throw new CommissionValidationError('UNSUPPORTED_PERCENTAGE_INPUT', `${fieldName} has an unsupported input type`)
}

/**
 * Validate coupon value according to coupon type:
 * - NUMBER (fixed): whole-integer VND (<= 9,999,999,999; >= 1 on create, >= 0 when allowZero=true)
 * - PERCENTAGE: exact Decimal with up to 2 decimal places (> 0 on create, >= 0 when allowZero=true, <= 100)
 */
export const validateCouponValue = (
  type: unknown,
  value: unknown,
  options?: { allowZero?: boolean; fieldName?: string }
): ValidatedCouponValue => {
  const canonicalType = normalizeCouponType(type)
  const allowZero = options?.allowZero ?? false
  const fieldName = options?.fieldName ?? 'value'

  if (canonicalType === 'NUMBER') {
    const exact = parseWholeVndBigInt(value as MonetaryWholeVndInput, fieldName)
    if (!allowZero && exact < 1n) {
      throw new CommissionValidationError(
        'FIXED_COUPON_NON_POSITIVE',
        'Fixed-amount coupon value must be at least 1 VND'
      )
    }
    if (exact > COMMISSION_MAX_BASE_VND) {
      throw new CommissionValidationError(
        'FIXED_COUPON_EXCEEDS_MAX',
        `Fixed-amount coupon value exceeds maximum supported VND (${COMMISSION_MAX_BASE_VND.toString(10)})`
      )
    }
    return {
      type: 'NUMBER',
      decimal: wholeVndBigIntToDecimal(exact)
    }
  }

  const pct = parsePercentageDecimal(value, fieldName)
  if (pct.lt(0) || (!allowZero && pct.lte(0))) {
    throw new CommissionValidationError(
      'PERCENTAGE_COUPON_NON_POSITIVE',
      allowZero ? 'Percentage coupon value must be >= 0' : 'Percentage coupon value must be > 0'
    )
  }
  if (pct.gt(100)) {
    throw new CommissionValidationError('PERCENTAGE_COUPON_EXCEEDS_100', 'Percentage coupon value cannot exceed 100')
  }
  return {
    type: 'PERCENTAGE',
    decimal: pct
  }
}

/**
 * Shared exact checkout monetary calculation used by SePay checkout, manual checkout,
 * and coupon preview. Uses zero IEEE-754 floating-point arithmetic.
 */
export const calculateCheckoutMonetaryBreakdown = (params: {
  coursePrice: unknown
  coupon?: { type: unknown; value: unknown } | null
  allowLegacyFractionalCoursePrice?: boolean
}): CheckoutMonetaryBreakdown => {
  const isStrictWholeVnd = !params.allowLegacyFractionalCoursePrice

  // Legacy manual checkout compatibility: if a pre-existing DB course has a fractional
  // decimal price (e.g., migrated legacy 99.99 manual catalog row), preserve exact
  // Prisma.Decimal math without floating-point drift while strict SePay checkout
  // always enforces whole-integer VND.
  if (!isStrictWholeVnd) {
    const rawGross = new Prisma.Decimal(params.coursePrice as Prisma.Decimal.Value)
    if (!rawGross.isFinite() || rawGross.lt(0) || rawGross.gt(COMMISSION_MAX_BASE_VND.toString(10))) {
      throw new CommissionValidationError('INVALID_LEGACY_COURSE_PRICE', 'coursePrice is out of valid range')
    }
    if (!rawGross.isInteger()) {
      let discountDecimal = new Prisma.Decimal(0)
      if (params.coupon) {
        const validatedCoupon = validateCouponValue(params.coupon.type, params.coupon.value, {
          allowZero: true,
          fieldName: 'coupon.value'
        })
        const rawDiscount =
          validatedCoupon.type === 'PERCENTAGE'
            ? rawGross.mul(validatedCoupon.decimal).div(100).toDecimalPlaces(2, Prisma.Decimal.ROUND_FLOOR)
            : validatedCoupon.decimal
        discountDecimal = Prisma.Decimal.min(rawDiscount, rawGross).toDecimalPlaces(2)
      }
      const finalTotalDecimal = rawGross.minus(discountDecimal).toDecimalPlaces(2)
      return {
        grossAmount: rawGross.toDecimalPlaces(2),
        discountAmount: discountDecimal,
        finalTotal: finalTotalDecimal,
        exact: {
          grossAmount: BigInt(rawGross.floor().toFixed(0)),
          discountAmount: BigInt(discountDecimal.floor().toFixed(0)),
          finalTotal: BigInt(finalTotalDecimal.floor().toFixed(0))
        }
      }
    }
  }

  const gross = validateCoursePriceVnd(params.coursePrice, 'coursePrice')
  let discountDecimal = new Prisma.Decimal(0)

  if (params.coupon) {
    const validatedCoupon = validateCouponValue(params.coupon.type, params.coupon.value, {
      allowZero: true,
      fieldName: 'coupon.value'
    })
    if (validatedCoupon.type === 'PERCENTAGE') {
      // Exact Decimal calculation, rounded DOWN (FLOOR) to whole VND
      const rawDiscount = gross.decimal.mul(validatedCoupon.decimal).div(100)
      discountDecimal = Prisma.Decimal.min(rawDiscount.floor(), gross.decimal)
    } else {
      // Fixed-amount whole VND coupon, clamped to never exceed grossAmount
      discountDecimal = Prisma.Decimal.min(validatedCoupon.decimal, gross.decimal)
    }
  }

  const finalTotalDecimal = gross.decimal.minus(discountDecimal)

  // Defensive conservation & whole-VND invariant verification
  if (!gross.decimal.isInteger() || !discountDecimal.isInteger() || !finalTotalDecimal.isInteger()) {
    throw new CommissionIntegrityError(
      'CHECKOUT_FRACTIONAL_INVARIANT_VIOLATION',
      'Checkout monetary calculation produced a non-integer VND amount'
    )
  }
  if (discountDecimal.lt(0) || discountDecimal.gt(gross.decimal) || finalTotalDecimal.lt(0)) {
    throw new CommissionIntegrityError(
      'CHECKOUT_BOUNDS_INVARIANT_VIOLATION',
      'Checkout monetary calculation violated non-negative/clamping bounds'
    )
  }
  if (!gross.decimal.minus(discountDecimal).eq(finalTotalDecimal)) {
    throw new CommissionIntegrityError(
      'CHECKOUT_CONSERVATION_VIOLATION',
      'grossAmount - discountAmount does not equal finalTotal'
    )
  }

  const discountBigInt = parseWholeVndBigInt(discountDecimal, 'discountAmount')
  const totalBigInt = parseWholeVndBigInt(finalTotalDecimal, 'finalTotal')

  // For payable orders (total > 0), explicitly assert compatibility with STEP 09.1 commission invariants
  if (totalBigInt > 0n) {
    validateOrderMonetaryInvariants({
      grossAmount: gross.exact,
      discountAmount: discountBigInt,
      commissionBase: totalBigInt
    })
  }

  return {
    grossAmount: gross.decimal,
    discountAmount: discountDecimal,
    finalTotal: finalTotalDecimal,
    exact: {
      grossAmount: gross.exact,
      discountAmount: discountBigInt,
      finalTotal: totalBigInt
    }
  }
}
