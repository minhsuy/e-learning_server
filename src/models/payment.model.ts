import { z } from 'zod'
import { EPaymentMethod, EPaymentTransactionStatus, EPaymentWebhookStatus } from '~/types/enum'
import { orderBaseSchema } from './order.model'

/**
 * TMDEMY — ZOD APPLICATION DOMAIN MODEL: PAYMENT & WEBHOOK
 *
 * Single Source of Truth for Payment domain validation and types at Application Layer.
 * Conforms to ADR docs/architecture/application-model-design.md
 *
 * Physical Database constraints: prisma/schema.prisma
 */

// ==========================================
// 1. PAYMENT TRANSACTION SCHEMAS
// ==========================================

export const paymentTransactionBaseSchema = z.object({
  id: z.string().uuid(),
  provider: z.string().max(50).default('sepay'),
  sepayTransactionId: z.bigint(),
  orderId: z.string().uuid().nullable().optional(),
  gateway: z.string().max(50).nullable().optional(),
  transactionDate: z.date().nullable().optional(),
  accountNumber: z.string().max(50),
  subAccount: z.string().max(50).nullable().optional(),
  transferType: z.string().max(10), // 'in' or 'out'
  transferAmount: z.number().nonnegative(),
  accumulated: z.number().nonnegative().nullable().optional(),
  paymentCode: z.string().max(50).nullable().optional(),
  content: z.string(),
  referenceCode: z.string().max(100).nullable().optional(),
  description: z.string().nullable().optional(),
  status: z
    .preprocess((val) => (typeof val === 'string' ? val.toLowerCase() : val), z.nativeEnum(EPaymentTransactionStatus))
    .default(EPaymentTransactionStatus.RECEIVED),
  notes: z.string().nullable().optional(),
  rawPayload: z.record(z.unknown()),
  createdAt: z.date(),
  processedAt: z.date().nullable().optional()
})

// ==========================================
// 2. PAYMENT WEBHOOK EVENT SCHEMAS (INBOX)
// ==========================================

export const paymentWebhookEventBaseSchema = z.object({
  id: z.string().uuid(),
  provider: z.string().max(50).default('sepay'),
  providerTransactionId: z.bigint(),
  payload: z.record(z.unknown()),
  status: z
    .preprocess((val) => (typeof val === 'string' ? val.toLowerCase() : val), z.nativeEnum(EPaymentWebhookStatus))
    .default(EPaymentWebhookStatus.RECEIVED),
  receivedAt: z.date(),
  processingStartedAt: z.date().nullable().optional(),
  processedAt: z.date().nullable().optional(),
  attemptCount: z.number().int().nonnegative().default(0),
  lastError: z.string().nullable().optional(),
  nextRetryAt: z.date().nullable().optional()
})

// ==========================================
// 3. SEPAY RAW WEBHOOK INCOMING PAYLOAD SCHEMA
// ==========================================

export const sepayWebhookIncomingPayloadSchema = z.object({
  id: z
    .union([z.number().int().positive().safe().transform(String), z.string().regex(/^[1-9]\d*$/)])
    .refine((v) => BigInt(v) <= 9223372036854775807n, 'Transaction ID exceeds BIGINT'),
  gateway: z.string().max(50),
  transactionDate: z.string(),
  accountNumber: z.string().min(1).max(50),
  subAccount: z.string().max(50).nullable().optional().default(''),
  code: z.string().max(50).nullable().optional(),
  content: z.string(),
  transferType: z.enum(['in', 'out']),
  description: z.string().nullable().optional().default(''),
  transferAmount: z.number().int().nonnegative().max(9999999999),
  accumulated: z.number().int().nonnegative().max(999999999999).optional().default(0),
  referenceCode: z.string().max(100).nullable().optional().default('')
})

// Configuration is lazy: existing manual/free API startup does not require SePay.
export const sepayConfigSchema = z.object({
  bankBin: z.string().regex(/^[A-Za-z0-9]+$/),
  bankAccount: z.string().regex(/^[A-Za-z0-9]{1,19}$/),
  accountName: z.string().trim().min(1).max(100),
  paymentCodePrefix: z
    .string()
    .regex(/^[A-Z]{1,10}$/)
    .default('DH'),
  expiryMinutes: z.coerce.number().int().positive().max(1440).default(30),
  qrTemplate: z
    .string()
    .regex(/^[A-Za-z0-9_]+$/)
    .default('compact2')
})
export type SepayConfig = z.infer<typeof sepayConfigSchema>

export const sepayWorkerConfigSchema = z.object({
  enabled: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  pollIntervalMs: z.coerce.number().int().min(50).max(60000).default(1000),
  batchSize: z.coerce.number().int().min(1).max(100).default(20),
  concurrency: z.coerce.number().int().min(1).max(8).default(2),
  maxAttempts: z.coerce.number().int().min(1).max(50).default(8)
})
export type SepayWorkerConfig = z.infer<typeof sepayWorkerConfigSchema>

export const paymentStatusResponseSchema = z.object({
  orderId: orderBaseSchema.shape.id,
  status: orderBaseSchema.shape.status,
  paymentMethod: orderBaseSchema.shape.paymentMethod,
  paymentCode: orderBaseSchema.shape.paymentCode,
  paidAt: orderBaseSchema.shape.paidAt,
  expiresAt: orderBaseSchema.shape.expiresAt,
  paymentState: z.enum(['pending', 'completed', 'rejected', 'expired', 'manual_review']),
  courseAccessGranted: z.boolean()
})
export type PaymentStatusResponse = z.infer<typeof paymentStatusResponseSchema>

// Read-only recovery DTO. Reuses the existing domain and bank configuration schemas.
export const paymentInstructionsResponseSchema = z.object({
  status: paymentStatusResponseSchema,
  order: orderBaseSchema.pick({
    id: true, code: true, amount: true, discount: true, total: true, courseId: true
  }).extend({
    course: z.object({ title: z.string(), slug: z.string(), image: z.string() }).nullable()
  }),
  payment: z.object({
    paymentCode: z.string(), amount: z.string().regex(/^\d+$/),
    bankAccount: z.object({
      bankName: sepayConfigSchema.shape.bankBin,
      accountNumber: sepayConfigSchema.shape.bankAccount,
      accountName: sepayConfigSchema.shape.accountName
    }),
    transferContent: z.string(), qrUrl: z.string().url(), expiresAt: z.string().datetime()
  }).nullable()
})
export type PaymentInstructionsResponse = z.infer<typeof paymentInstructionsResponseSchema>

// STEP 05: derived audit/provider contracts; none changes physical Prisma models.
export const reconciliationWindowSchema = z
  .object({ from: z.date(), to: z.date() })
  .refine(
    (v) => v.to >= v.from && v.to.getTime() - v.from.getTime() <= 31 * 86400000,
    'Reconciliation window must be ordered and no longer than 31 days'
  )
  .transform((v) => ({
    from: new Date(Math.floor(v.from.getTime() / 1000) * 1000),
    to: new Date(Math.floor(v.to.getTime() / 1000) * 1000)
  }))
export type ReconciliationWindow = z.infer<typeof reconciliationWindowSchema>
export const reconciliationQuerySchema = z
  .object({
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    limit: z.coerce.number().int().min(1).max(200).default(100),
    external: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true')
  })
  .strict()
export const reconciliationFindingSchema = z.object({
  kind: z.enum([
    'COMPLETED_WITHOUT_PAYMENT',
    'SUCCESS_ORDER_NOT_COMPLETED',
    'COMPLETED_WITHOUT_ENROLLMENT',
    'STALLED_INBOX',
    'RETRY_EXHAUSTED',
    'UNMATCHED_INCOMING',
    'MANUAL_REVIEW',
    'DUPLICATE_INCOMING',
    'LATE_TRANSFER',
    'INVALID_COUPON_CAPACITY',
    'EXPIRED_UNPAID',
    'PROVIDER_CORRELATION'
  ]),
  outcome: z.enum([
    'MATCHED',
    'MISSING_INTERNAL_RECORD',
    'MISSING_PROVIDER_CONFIRMATION',
    'DUPLICATE_PAYMENT',
    'AMOUNT_MISMATCH',
    'AMBIGUOUS_MATCH',
    'REQUIRES_MANUAL_REVIEW'
  ]),
  orderId: z.string().uuid().optional(),
  transactionId: z.string().uuid().optional(),
  eventId: z.string().uuid().optional(),
  couponId: z.string().uuid().optional(),
  providerUuid: z.string().uuid().optional(),
  matchConfidence: z.enum(['EXACT_UNIQUE_IDENTITY', 'HIGH_CONFIDENCE_CANDIDATE', 'AMBIGUOUS', 'NONE']).optional()
})
export type ReconciliationFinding = z.infer<typeof reconciliationFindingSchema>

const sepayV2DateSchema = z.string().transform((value, ctx) => {
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? value.replace(' ', 'T') + '+07:00' : value
  if (!z.string().datetime({ offset: true }).safeParse(iso).success) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid provider transaction timestamp' })
    return z.NEVER
  }
  return new Date(iso)
})
export const sepayV2TransactionSchema = z
  .object({
    id: z.string().uuid(),
    transaction_date: sepayV2DateSchema,
    account_number: z.string().min(1).max(50),
    bank_brand_name: z.string().min(1).max(50),
    bank_account_id: z.string().uuid(),
    va: z.string().nullable(),
    va_id: z.string().uuid().nullable(),
    transfer_type: z.enum(['in', 'out']),
    amount_in: z.number().int().nonnegative().safe(),
    amount_out: z.number().int().nonnegative().safe(),
    accumulated: z.number().int().nonnegative().safe(),
    transaction_content: z.string(),
    reference_number: z.string().nullable(),
    code: z.string().nullable(),
    webhook_success: z.union([z.literal(0), z.literal(1), z.null()])
  })
  .refine((v) => (v.transfer_type === 'in' ? v.amount_out === 0 : v.amount_in === 0), 'Inconsistent provider direction')
export type SepayV2Transaction = z.infer<typeof sepayV2TransactionSchema>
export const sepayV2TransactionPageSchema = z.object({
  status: z.literal('success'),
  data: z.array(sepayV2TransactionSchema),
  meta: z.object({
    pagination: z.object({
      total: z.number().int().nonnegative(),
      per_page: z.number().int().min(1).max(100),
      current_page: z.number().int().positive(),
      last_page: z.number().int().nonnegative(),
      has_more: z.boolean()
    })
  })
})
export const sepayReconciliationConfigSchema = z.object({
  enabled: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  environment: z.enum(['sandbox', 'production']).default('sandbox'),
  token: z
    .string()
    .regex(/^[A-Za-z0-9]{64}$/)
    .optional(),
  timeoutMs: z.coerce.number().int().min(50).max(10000).default(5000),
  maxPages: z.coerce.number().int().min(1).max(100).default(10)
})
export type SepayReconciliationConfig = z.infer<typeof sepayReconciliationConfigSchema>

// ==========================================
// 4. INFERRED TYPESCRIPT TYPES
// ==========================================

export type PaymentTransactionBase = z.infer<typeof paymentTransactionBaseSchema>
export type PaymentWebhookEventBase = z.infer<typeof paymentWebhookEventBaseSchema>
export type SepayWebhookIncomingPayload = z.infer<typeof sepayWebhookIncomingPayloadSchema>

export { EPaymentMethod, EPaymentTransactionStatus, EPaymentWebhookStatus }
