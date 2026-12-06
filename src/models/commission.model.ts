import { z } from 'zod'
import {
  ECommissionCompletionSource,
  ECommissionPolicyStatus,
  EPaymentMethod,
  ETeacherEarningStatus,
  ETeacherLedgerEntryType,
  ETeacherPayoutStatus
} from '@prisma/client'

/**
 * TMDEMY — ZOD APPLICATION DOMAIN MODEL: COMMISSION & EARNINGS FOUNDATION (STEP 09.1)
 *
 * Single Source of Truth for commission policy, monetary invariants,
 * domain errors, and future serialization contracts.
 */

export const COMMISSION_CURRENCY_VND = 'VND' as const
export const COMMISSION_BPS_TOTAL = 10000 as const
export const COMMISSION_HOLDING_MIN_DAYS = 0 as const
export const COMMISSION_HOLDING_MAX_DAYS = 30 as const
export const COMMISSION_MAX_BASE_VND = 9999999999n
export const COMMISSION_POLICY_LOCK_KEY = 'commission:global-policy' as const
export const PAYOUT_MIN_AMOUNT_VND = 100_000n
export const PAYOUT_MAX_AMOUNT_VND = COMMISSION_MAX_BASE_VND
export const TEACHER_WALLET_LOCK_PREFIX = 'teacher-wallet:' as const

export const DEFAULT_COMMISSION_POLICY_V1 = {
  version: 1,
  name: 'TMdemy Standard Commission',
  teacherRateBps: 7000,
  platformRateBps: 3000,
  holdingPeriodDays: 7,
  currency: COMMISSION_CURRENCY_VND
} as const

// ==========================================
// 1. TYPED DOMAIN ERRORS
// ==========================================

export class CommissionDomainError extends Error {
  public readonly code: string
  public readonly statusCode: number

  constructor(code: string, message: string, statusCode = 400) {
    super(message)
    this.name = 'CommissionDomainError'
    this.code = code
    this.statusCode = statusCode
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export class CommissionValidationError extends CommissionDomainError {
  constructor(code: string, message: string) {
    super(code, message, 400)
    this.name = 'CommissionValidationError'
  }
}

export class CommissionConfigurationError extends CommissionDomainError {
  constructor(code: string, message: string) {
    super(code, message, 409)
    this.name = 'CommissionConfigurationError'
  }
}

export class CommissionIntegrityError extends CommissionDomainError {
  constructor(code: string, message: string) {
    super(code, message, 500)
    this.name = 'CommissionIntegrityError'
  }
}

export class CommissionNotFoundError extends CommissionDomainError {
  constructor(code: string, message: string) {
    super(code, message, 404)
    this.name = 'CommissionNotFoundError'
  }
}

export class CommissionForbiddenError extends CommissionDomainError {
  constructor(code: string, message: string) {
    super(code, message, 403)
    this.name = 'CommissionForbiddenError'
  }
}

export class CommissionConflictError extends CommissionDomainError {
  constructor(code: string, message: string) {
    super(code, message, 409)
    this.name = 'CommissionConflictError'
  }
}

// ==========================================
// 2. MONETARY & POLICY ZOD SCHEMAS
// ==========================================

export const wholeVndUnsignedStringSchema = z
  .string()
  .regex(/^(0|[1-9]\d*)$/, 'Amount must be a canonical non-negative whole-VND decimal string')

export const wholeVndSignedStringSchema = z
  .string()
  .regex(/^(0|-?[1-9]\d*)$/, 'Delta must be a canonical signed whole-VND decimal string')

export const commissionRateBpsSchema = z
  .number()
  .int('Basis points must be an integer')
  .min(0, 'Basis points cannot be negative')
  .max(COMMISSION_BPS_TOTAL, `Basis points cannot exceed ${COMMISSION_BPS_TOTAL}`)

export const commissionHoldingPeriodDaysSchema = z
  .number()
  .int('Holding period days must be an integer')
  .min(COMMISSION_HOLDING_MIN_DAYS, `Holding period cannot be less than ${COMMISSION_HOLDING_MIN_DAYS} days`)
  .max(COMMISSION_HOLDING_MAX_DAYS, `Holding period cannot exceed ${COMMISSION_HOLDING_MAX_DAYS} days`)

export const commissionPolicyInputSchema = z
  .object({
    name: z.string().trim().min(1, 'Policy name is required').max(120, 'Policy name max 120 characters'),
    teacherRateBps: commissionRateBpsSchema,
    platformRateBps: commissionRateBpsSchema,
    holdingPeriodDays: commissionHoldingPeriodDaysSchema,
    notes: z.string().trim().max(2000).nullable().optional()
  })
  .refine((data) => data.teacherRateBps + data.platformRateBps === COMMISSION_BPS_TOTAL, {
    message: `teacherRateBps + platformRateBps must equal ${COMMISSION_BPS_TOTAL}`,
    path: ['platformRateBps']
  })

export const commissionPolicyPublicSchema = z.object({
  id: z.string().uuid(),
  version: z.number().int().min(1),
  name: z.string().min(1).max(120),
  teacherRateBps: commissionRateBpsSchema,
  platformRateBps: commissionRateBpsSchema,
  holdingPeriodDays: commissionHoldingPeriodDaysSchema,
  status: z.nativeEnum(ECommissionPolicyStatus),
  effectiveFrom: z.date(),
  effectiveUntil: z.date().nullable(),
  notes: z.string().nullable(),
  createdById: z.string().uuid(),
  createdAt: z.date()
})

export const commissionActivationWindowPublicSchema = z.object({
  id: z.string().uuid(),
  enabled: z.boolean(),
  effectiveFrom: z.date(),
  effectiveUntil: z.date().nullable(),
  changedById: z.string().uuid(),
  reason: z.string().min(1),
  createdAt: z.date()
})

export const teacherEarningSerializedSchema = z.object({
  id: z.string().uuid(),
  orderId: z.string().uuid(),
  paymentTransactionId: z.string().uuid(),
  teacherId: z.string().uuid(),
  courseId: z.string().uuid().nullable(),
  originalCourseId: z.string().uuid(),
  courseTitleSnapshot: z.string().min(1).max(255),
  commissionPolicyId: z.string().uuid(),
  commissionPolicyVersion: z.number().int().min(1),
  holdingPeriodDaysSnapshot: commissionHoldingPeriodDaysSchema,
  completionSource: z.nativeEnum(ECommissionCompletionSource),
  paymentMethodSnapshot: z.nativeEnum(EPaymentMethod),
  currency: z.literal(COMMISSION_CURRENCY_VND),
  grossAmount: wholeVndUnsignedStringSchema,
  discountAmount: wholeVndUnsignedStringSchema,
  commissionBase: wholeVndUnsignedStringSchema,
  teacherRateBps: commissionRateBpsSchema,
  platformRateBps: commissionRateBpsSchema,
  teacherAmount: wholeVndUnsignedStringSchema,
  platformAmount: wholeVndUnsignedStringSchema,
  status: z.nativeEnum(ETeacherEarningStatus),
  recognizedAt: z.date(),
  availableAt: z.date(),
  releasedAt: z.date().nullable(),
  createdAt: z.date(),
  updatedAt: z.date()
})

export const teacherLedgerEntrySerializedSchema = z.object({
  id: z.string().uuid(),
  teacherId: z.string().uuid(),
  earningId: z.string().uuid().nullable(),
  payoutId: z.string().uuid().nullable(),
  entryType: z.nativeEnum(ETeacherLedgerEntryType),
  currency: z.literal(COMMISSION_CURRENCY_VND),
  pendingDelta: wholeVndSignedStringSchema,
  availableDelta: wholeVndSignedStringSchema,
  reservedDelta: wholeVndSignedStringSchema,
  paidOutDelta: wholeVndSignedStringSchema,
  idempotencyKey: z.string().min(1).max(160),
  reason: z.string().nullable(),
  createdById: z.string().uuid().nullable(),
  createdAt: z.date()
})

// ==========================================
// 3. WALLET, LEDGER QUERY & RELEASE WORKER SCHEMAS (STEP 09.3 + STEP 10.1)
// ==========================================

export const COMMISSION_RELEASE_OVERDUE_THRESHOLD_MS = 300_000 as const

export const teacherWalletBalanceSchema = z.object({
  currency: z.literal(COMMISSION_CURRENCY_VND),
  pendingBalance: wholeVndUnsignedStringSchema,
  availableBalance: wholeVndUnsignedStringSchema,
  reservedBalance: wholeVndUnsignedStringSchema,
  paidOutBalance: wholeVndUnsignedStringSchema,
  lifetimeRecognizedEarnings: wholeVndUnsignedStringSchema,
  outstandingLiability: wholeVndUnsignedStringSchema,
  asOf: z.string().datetime(),
  counts: z.object({
    totalEarnings: z.number().int().nonnegative(),
    pendingEarnings: z.number().int().nonnegative(),
    availableEarnings: z.number().int().nonnegative(),
    ledgerEntries: z.number().int().nonnegative()
  })
})

export const teacherLedgerQuerySchema = z
  .object({
    teacherId: z.string().uuid().optional(),
    earningId: z.string().uuid().optional(),
    payoutId: z.string().uuid().optional(),
    entryType: z.nativeEnum(ETeacherLedgerEntryType).optional(),
    from: z.date().optional(),
    to: z.date().optional(),
    page: z.number().int().min(1).max(100_000).default(1),
    limit: z.number().int().min(1).max(100).default(20)
  })
  .refine((data) => !data.from || !data.to || data.from.getTime() <= data.to.getTime(), {
    message: 'from timestamp must be less than or equal to to timestamp',
    path: ['to']
  })

export const commissionReleaseWorkerConfigSchema = z.object({
  enabled: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  pollIntervalMs: z.coerce.number().int().min(50).max(3_600_000).default(60_000),
  batchSize: z.coerce.number().int().min(1).max(500).default(50),
  concurrency: z.coerce.number().int().min(1).max(10).default(2),
  failureCooldownMs: z.coerce.number().int().min(100).max(3_600_000).default(300_000),
  overdueAlertThresholdMs: z.coerce.number().int().min(1_000).max(86_400_000).default(300_000)
})

export type CommissionPolicyInput = z.infer<typeof commissionPolicyInputSchema>
export type CommissionPolicyPublic = z.infer<typeof commissionPolicyPublicSchema>
export type CommissionActivationWindowPublic = z.infer<typeof commissionActivationWindowPublicSchema>
export type TeacherEarningSerialized = z.infer<typeof teacherEarningSerializedSchema>
export type TeacherLedgerEntrySerialized = z.infer<typeof teacherLedgerEntrySerializedSchema>
export type TeacherWalletBalance = z.infer<typeof teacherWalletBalanceSchema>
export type TeacherLedgerQueryInput = z.input<typeof teacherLedgerQuerySchema>
export type TeacherLedgerQueryValidated = z.infer<typeof teacherLedgerQuerySchema>
export type CommissionReleaseWorkerConfig = z.infer<typeof commissionReleaseWorkerConfigSchema>

// ==========================================
// 4. HTTP API STRICT ZOD SCHEMAS (STEP 09.4)
// ==========================================

const isValidStrictCalendarOrIsoDate = (val: string): boolean => {
  if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
    const [y, m, d] = val.split('-').map(Number)
    if (m < 1 || m > 12 || d < 1 || d > 31) return false
    const dt = new Date(Date.UTC(y, m - 1, d))
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
  }
  // Strict ISO-8601 datetime with date validity check
  const isoMatch = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.exec(val)
  if (!isoMatch) return false
  const datePart = isoMatch[1]
  const [y, m, d] = datePart.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return false
  return !Number.isNaN(new Date(val).getTime())
}

const strictDateInputSchema = z
  .string()
  .trim()
  .refine(isValidStrictCalendarOrIsoDate, 'Invalid calendar date or ISO-8601 timestamp')

const strictTimezoneSchema = z.enum(['Asia/Ho_Chi_Minh', 'UTC']).default('Asia/Ho_Chi_Minh')

const strictPageSchema = z.coerce.number().int().min(1).max(100_000).default(1)
const strictLimit10Schema = z.coerce.number().int().min(1).max(100).default(10)
const strictLimit20Schema = z.coerce.number().int().min(1).max(100).default(20)

const strictEarningStatusSchema = z
  .string()
  .trim()
  .transform((v) => v.toLowerCase())
  .pipe(z.enum(['pending', 'available']))

const strictLedgerEntryTypeSchema = z
  .string()
  .trim()
  .transform((v) => v.toLowerCase())
  .pipe(z.enum(['earning_recognized', 'earning_released', 'payout_requested', 'payout_released', 'payout_paid']))

export const emptyStrictQuerySchema = z.object({}).strict()

export const uuidParamSchema = z
  .object({
    id: z.string().uuid('Invalid UUID parameter')
  })
  .strict()

export const teacherIdParamSchema = z
  .object({
    teacherId: z.string().uuid('Invalid teacherId UUID parameter')
  })
  .strict()

export const teacherEarningsListQuerySchema = z
  .object({
    page: strictPageSchema,
    limit: strictLimit10Schema,
    status: strictEarningStatusSchema.optional(),
    courseId: z.string().uuid('Invalid courseId UUID').optional(),
    from: strictDateInputSchema.optional(),
    to: strictDateInputSchema.optional(),
    timezone: strictTimezoneSchema,
    sortBy: z.enum(['recognizedAt', 'availableAt', 'teacherAmount']).default('recognizedAt'),
    order: z.enum(['asc', 'desc']).default('desc')
  })
  .strict()

export const teacherEarningsStatsQuerySchema = z
  .object({
    period: z.enum(['7days', '30days', '12months', 'custom']).default('30days'),
    startDate: strictDateInputSchema.optional(),
    endDate: strictDateInputSchema.optional(),
    timezone: strictTimezoneSchema,
    courseId: z.string().uuid('Invalid courseId UUID').optional()
  })
  .strict()

export const teacherTransactionsQuerySchema = z
  .object({
    page: strictPageSchema,
    limit: strictLimit20Schema,
    entryType: strictLedgerEntryTypeSchema.optional(),
    from: strictDateInputSchema.optional(),
    to: strictDateInputSchema.optional(),
    timezone: strictTimezoneSchema
  })
  .strict()

export const adminCreateCommissionPolicyBodySchema = z
  .object({
    name: z.string().trim().min(1, 'Policy name is required').max(120, 'Policy name max 120 characters'),
    teacherRateBps: commissionRateBpsSchema,
    platformRateBps: commissionRateBpsSchema,
    holdingPeriodDays: commissionHoldingPeriodDaysSchema,
    expectedCurrentVersion: z.number().int().min(0, 'expectedCurrentVersion must be >= 0').optional(),
    notes: z.string().trim().max(2000).nullable().optional()
  })
  .strict()
  .refine((data) => data.teacherRateBps + data.platformRateBps === COMMISSION_BPS_TOTAL, {
    message: `teacherRateBps + platformRateBps must equal ${COMMISSION_BPS_TOTAL}`,
    path: ['platformRateBps']
  })

export const adminSetCommissionActivationBodySchema = z
  .object({
    enabled: z.boolean(),
    reason: z.string().trim().min(1, 'Activation change requires a non-empty reason').max(2000)
  })
  .strict()

export const adminEarningsListQuerySchema = z
  .object({
    page: strictPageSchema,
    limit: strictLimit10Schema,
    status: strictEarningStatusSchema.optional(),
    teacherId: z.string().uuid('Invalid teacherId UUID').optional(),
    courseId: z.string().uuid('Invalid courseId UUID').optional(),
    from: strictDateInputSchema.optional(),
    to: strictDateInputSchema.optional(),
    timezone: strictTimezoneSchema,
    sortBy: z.enum(['recognizedAt', 'availableAt', 'teacherAmount']).default('recognizedAt'),
    order: z.enum(['asc', 'desc']).default('desc')
  })
  .strict()

export const adminEarningsStatsQuerySchema = z
  .object({
    period: z.enum(['7days', '30days', '12months', 'custom', 'all']).default('all'),
    startDate: strictDateInputSchema.optional(),
    endDate: strictDateInputSchema.optional(),
    timezone: strictTimezoneSchema,
    courseId: z.string().uuid('Invalid courseId UUID').optional(),
    teacherId: z.string().uuid('Invalid teacherId UUID').optional()
  })
  .strict()

export const adminReconciliationQuerySchema = z
  .object({
    from: strictDateInputSchema.optional(),
    to: strictDateInputSchema.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(200)
  })
  .strict()

export type TeacherEarningsListQuery = z.infer<typeof teacherEarningsListQuerySchema>
export type TeacherEarningsStatsQuery = z.infer<typeof teacherEarningsStatsQuerySchema>
export type TeacherTransactionsQuery = z.infer<typeof teacherTransactionsQuerySchema>
export type AdminCreateCommissionPolicyBody = z.infer<typeof adminCreateCommissionPolicyBodySchema>
export type AdminSetCommissionActivationBody = z.infer<typeof adminSetCommissionActivationBodySchema>
export type AdminEarningsListQuery = z.infer<typeof adminEarningsListQuerySchema>
export type AdminEarningsStatsQuery = z.infer<typeof adminEarningsStatsQuerySchema>
export type AdminReconciliationQuery = z.infer<typeof adminReconciliationQuerySchema>

// ==========================================
// 5. TEACHER PAYOUT ENGINE ZOD SCHEMAS (STEP 10.1)
// ==========================================

const optionalProofUrlSchema = z
  .string()
  .trim()
  .max(2048, 'paymentProofUrl max 2048 characters')
  .refine(
    (val) => {
      try {
        const parsed = new URL(val)
        return parsed.protocol === 'https:' || parsed.protocol === 'http:'
      } catch {
        return false
      }
    },
    { message: 'paymentProofUrl must be a valid http(s) URL' }
  )
  .nullable()
  .optional()

export const requestTeacherPayoutInputSchema = z.object({
  teacherId: z.string().uuid('Invalid teacherId UUID'),
  amount: z.union([z.bigint(), z.number(), z.string()]),
  bankName: z.string().trim().min(1, 'bankName is required').max(120, 'bankName max 120 characters'),
  bankAccountNumber: z
    .string()
    .trim()
    .min(1, 'bankAccountNumber is required')
    .max(50, 'bankAccountNumber max 50 characters'),
  bankAccountHolder: z
    .string()
    .trim()
    .min(1, 'bankAccountHolder is required')
    .max(120, 'bankAccountHolder max 120 characters'),
  bankBranch: z.string().trim().max(120, 'bankBranch max 120 characters').nullable().optional(),
  teacherNote: z.string().trim().max(500, 'teacherNote max 500 characters').nullable().optional()
})

export const cancelTeacherPayoutInputSchema = z.object({
  payoutId: z.string().uuid('Invalid payoutId UUID'),
  teacherId: z.string().uuid('Invalid teacherId UUID')
})

export const approveTeacherPayoutInputSchema = z.object({
  payoutId: z.string().uuid('Invalid payoutId UUID'),
  adminId: z.string().uuid('Invalid adminId UUID'),
  adminNote: z.string().trim().max(500, 'adminNote max 500 characters').nullable().optional()
})

export const rejectTeacherPayoutInputSchema = z.object({
  payoutId: z.string().uuid('Invalid payoutId UUID'),
  adminId: z.string().uuid('Invalid adminId UUID'),
  rejectionReason: z
    .string()
    .trim()
    .min(1, 'rejectionReason is required')
    .max(500, 'rejectionReason max 500 characters'),
  adminNote: z.string().trim().max(500, 'adminNote max 500 characters').nullable().optional()
})

export const markTeacherPayoutPaidInputSchema = z.object({
  payoutId: z.string().uuid('Invalid payoutId UUID'),
  adminId: z.string().uuid('Invalid adminId UUID'),
  paymentReference: z
    .string()
    .trim()
    .min(1, 'paymentReference is required')
    .max(128, 'paymentReference max 128 characters'),
  paymentProofUrl: optionalProofUrlSchema,
  adminNote: z.string().trim().max(500, 'adminNote max 500 characters').nullable().optional()
})

export const teacherPayoutSerializedSchema = z.object({
  id: z.string().uuid(),
  code: z.string().min(1).max(32),
  teacherId: z.string().uuid(),
  currency: z.literal(COMMISSION_CURRENCY_VND),
  amount: wholeVndUnsignedStringSchema,
  bankName: z.string().min(1).max(120),
  bankAccountNumber: z.string().min(1).max(50),
  bankAccountHolder: z.string().min(1).max(120),
  bankBranch: z.string().nullable(),
  status: z.nativeEnum(ETeacherPayoutStatus),
  paymentReference: z.string().nullable(),
  paymentProofUrl: z.string().nullable(),
  paidAt: z.date().nullable(),
  paidByAdminId: z.string().uuid().nullable(),
  teacherNote: z.string().nullable(),
  adminNote: z.string().nullable(),
  rejectionReason: z.string().nullable(),
  reviewedAt: z.date().nullable(),
  reviewedByAdminId: z.string().uuid().nullable(),
  canceledAt: z.date().nullable(),
  createdAt: z.date(),
  updatedAt: z.date()
})

export type RequestTeacherPayoutInput = z.infer<typeof requestTeacherPayoutInputSchema>
export type CancelTeacherPayoutInput = z.infer<typeof cancelTeacherPayoutInputSchema>
export type ApproveTeacherPayoutInput = z.infer<typeof approveTeacherPayoutInputSchema>
export type RejectTeacherPayoutInput = z.infer<typeof rejectTeacherPayoutInputSchema>
export type MarkTeacherPayoutPaidInput = z.infer<typeof markTeacherPayoutPaidInputSchema>
export type TeacherPayoutSerialized = z.infer<typeof teacherPayoutSerializedSchema>

// ==========================================
// 6. PAYOUT HTTP API STRICT ZOD SCHEMAS (STEP 10.2)
// ==========================================

const strictPayoutStatusSchema = z
  .string()
  .trim()
  .transform((v) => v.toLowerCase())
  .pipe(z.enum(['requested', 'approved', 'paid', 'rejected', 'canceled']))

const positiveWholeVndStringSchema = z
  .string()
  .regex(/^[1-9]\d*$/, 'amount must be a canonical positive whole-VND decimal string')

export const emptyStrictBodySchema = z.object({}).strict()

export const teacherPayoutsListQuerySchema = z
  .object({
    page: strictPageSchema,
    limit: strictLimit10Schema,
    status: strictPayoutStatusSchema.optional(),
    from: strictDateInputSchema.optional(),
    to: strictDateInputSchema.optional(),
    timezone: strictTimezoneSchema
  })
  .strict()

export const createTeacherPayoutBodySchema = z
  .object({
    amount: positiveWholeVndStringSchema,
    bankName: z.string().trim().min(1, 'bankName is required').max(120, 'bankName max 120 characters'),
    bankAccountNumber: z
      .string()
      .trim()
      .min(1, 'bankAccountNumber is required')
      .max(50, 'bankAccountNumber max 50 characters'),
    bankAccountHolder: z
      .string()
      .trim()
      .min(1, 'bankAccountHolder is required')
      .max(120, 'bankAccountHolder max 120 characters'),
    bankBranch: z.string().trim().max(120, 'bankBranch max 120 characters').nullable().optional(),
    teacherNote: z.string().trim().max(500, 'teacherNote max 500 characters').nullable().optional()
  })
  .strict()

export const adminPayoutsListQuerySchema = z
  .object({
    page: strictPageSchema,
    limit: strictLimit10Schema,
    status: strictPayoutStatusSchema.optional(),
    teacherId: z.string().uuid('Invalid teacherId UUID').optional(),
    code: z.string().trim().min(1, 'code must not be empty').max(32, 'code max 32 characters').optional(),
    from: strictDateInputSchema.optional(),
    to: strictDateInputSchema.optional(),
    timezone: strictTimezoneSchema
  })
  .strict()

export const adminApprovePayoutBodySchema = z
  .object({
    adminNote: z.string().trim().max(500, 'adminNote max 500 characters').nullable().optional()
  })
  .strict()

export const adminRejectPayoutBodySchema = z
  .object({
    rejectionReason: z
      .string()
      .trim()
      .min(1, 'rejectionReason is required')
      .max(500, 'rejectionReason max 500 characters'),
    adminNote: z.string().trim().max(500, 'adminNote max 500 characters').nullable().optional()
  })
  .strict()

export const adminMarkPayoutPaidBodySchema = z
  .object({
    paymentReference: z
      .string()
      .trim()
      .min(1, 'paymentReference is required')
      .max(128, 'paymentReference max 128 characters'),
    paymentProofUrl: optionalProofUrlSchema,
    adminNote: z.string().trim().max(500, 'adminNote max 500 characters').nullable().optional()
  })
  .strict()

export type TeacherPayoutsListQuery = z.infer<typeof teacherPayoutsListQuerySchema>
export type CreateTeacherPayoutBody = z.infer<typeof createTeacherPayoutBodySchema>
export type AdminPayoutsListQuery = z.infer<typeof adminPayoutsListQuerySchema>
export type AdminApprovePayoutBody = z.infer<typeof adminApprovePayoutBodySchema>
export type AdminRejectPayoutBody = z.infer<typeof adminRejectPayoutBodySchema>
export type AdminMarkPayoutPaidBody = z.infer<typeof adminMarkPayoutPaidBodySchema>
