import { Prisma } from '@prisma/client'
import { CommissionValidationError } from '~/models/commission.model'

/**
 * TMDEMY — EXACT WHOLE-VND MONETARY SERIALIZATION UTILITY (STEP 09.1)
 *
 * Produces canonical integer decimal strings (e.g. "400000", "0", "-280000")
 * without scientific notation, fractional VND, precision loss, or raw BigInt
 * JSON serialization. Supports arbitrary-precision aggregate totals beyond
 * Number.MAX_SAFE_INTEGER.
 */

export type MonetaryWholeVndInput = bigint | number | string | Prisma.Decimal

const UNSIGNED_INT_RE = /^\d+$/
const SIGNED_INT_RE = /^-?\d+$/
const DECIMAL_ZERO_FRACTION_RE = /^(-?\d+)\.0+$/

const isPrismaDecimal = (value: unknown): value is Prisma.Decimal =>
  value instanceof Prisma.Decimal ||
  (typeof value === 'object' &&
    value !== null &&
    'toFixed' in value &&
    typeof (value as { toFixed: unknown }).toFixed === 'function' &&
    'isInteger' in value &&
    typeof (value as { isInteger: unknown }).isInteger === 'function')

const parseCanonicalIntegerString = (raw: string, allowNegative: boolean, fieldName: string): bigint => {
  if (raw.length === 0 || raw !== raw.trim()) {
    throw new CommissionValidationError('INVALID_MONETARY_STRING', `${fieldName} must not be empty or have whitespace`)
  }
  if (/[eE+]/.test(raw) || raw.includes(',') || raw.includes('_')) {
    throw new CommissionValidationError(
      'UNSUPPORTED_MONETARY_FORMAT',
      `${fieldName} must be a plain decimal integer string without scientific notation or separators`
    )
  }

  let normalized = raw
  const zeroFracMatch = DECIMAL_ZERO_FRACTION_RE.exec(raw)
  if (zeroFracMatch) {
    normalized = zeroFracMatch[1]
  } else if (raw.includes('.')) {
    throw new CommissionValidationError('FRACTIONAL_VND_NOT_ALLOWED', `${fieldName} must be a whole-integer VND amount`)
  }

  const pattern = allowNegative ? SIGNED_INT_RE : UNSIGNED_INT_RE
  if (!pattern.test(normalized)) {
    throw new CommissionValidationError(
      'INVALID_MONETARY_VALUE',
      `${fieldName} is not a valid ${allowNegative ? 'signed ' : 'non-negative '}whole-integer VND amount`
    )
  }

  const parsed = BigInt(normalized)
  if (!allowNegative && parsed < 0n) {
    throw new CommissionValidationError('NEGATIVE_MONETARY_VALUE', `${fieldName} cannot be negative`)
  }
  return parsed
}

/**
 * Parse a signed whole-VND monetary value into exact BigInt without precision loss.
 */
export const parseSignedWholeVndBigInt = (value: MonetaryWholeVndInput, fieldName = 'amount'): bigint => {
  if (typeof value === 'bigint') {
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new CommissionValidationError('NON_FINITE_MONETARY_VALUE', `${fieldName} must be a finite number`)
    }
    if (!Number.isInteger(value)) {
      throw new CommissionValidationError(
        'FRACTIONAL_VND_NOT_ALLOWED',
        `${fieldName} must be a whole-integer VND amount`
      )
    }
    if (!Number.isSafeInteger(value)) {
      throw new CommissionValidationError(
        'UNSAFE_NUMERIC_INPUT',
        `${fieldName} exceeds Number.MAX_SAFE_INTEGER; pass bigint, string, or Prisma.Decimal`
      )
    }
    return BigInt(value)
  }
  if (typeof value === 'string') {
    return parseCanonicalIntegerString(value, true, fieldName)
  }
  if (isPrismaDecimal(value)) {
    if (!value.isFinite()) {
      throw new CommissionValidationError('NON_FINITE_MONETARY_VALUE', `${fieldName} Decimal must be finite`)
    }
    if (!value.isInteger()) {
      throw new CommissionValidationError(
        'FRACTIONAL_VND_NOT_ALLOWED',
        `${fieldName} must be a whole-integer VND amount`
      )
    }
    // toFixed(0) never uses scientific notation for Prisma.Decimal
    return parseCanonicalIntegerString(value.toFixed(0), true, fieldName)
  }
  throw new CommissionValidationError(
    'UNSUPPORTED_MONETARY_INPUT',
    `${fieldName} has an unsupported monetary input type`
  )
}

/**
 * Parse a non-negative whole-VND monetary value into exact BigInt without precision loss.
 */
export const parseWholeVndBigInt = (value: MonetaryWholeVndInput, fieldName = 'amount'): bigint => {
  const parsed = parseSignedWholeVndBigInt(value, fieldName)
  if (parsed < 0n) {
    throw new CommissionValidationError('NEGATIVE_MONETARY_VALUE', `${fieldName} cannot be negative`)
  }
  return parsed
}

/**
 * Serialize a non-negative whole-VND monetary value as a canonical decimal string (e.g. "0", "400000").
 */
export const formatWholeVndString = (value: MonetaryWholeVndInput, fieldName = 'amount'): string => {
  const exact = parseWholeVndBigInt(value, fieldName)
  return exact === 0n ? '0' : exact.toString(10)
}

/**
 * Serialize a signed whole-VND ledger delta as a canonical decimal string (e.g. "-280000", "0", "280000").
 * Always normalizes negative zero to "0".
 */
export const formatSignedVndDeltaString = (value: MonetaryWholeVndInput, fieldName = 'delta'): string => {
  const exact = parseSignedWholeVndBigInt(value, fieldName)
  return exact === 0n ? '0' : exact.toString(10)
}

/**
 * Convert an exact whole-VND BigInt into Prisma.Decimal for database writes.
 */
export const wholeVndBigIntToDecimal = (value: bigint): Prisma.Decimal => new Prisma.Decimal(value.toString(10))
