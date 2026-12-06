import { Prisma, EPaymentTransactionStatus, EPaymentWebhookStatus } from '@prisma/client'
import { prisma, PrismaTransactionClient } from '~/config/prisma'
import { COUPON_PUBLIC_SELECT } from './coupon.repository'

export const PAYMENT_ORDER_INCLUDE = {
  course: true,
  coupon: { select: COUPON_PUBLIC_SELECT }
} as const satisfies Prisma.OrderInclude
export type PaymentOrder = Prisma.OrderGetPayload<{ include: typeof PAYMENT_ORDER_INCLUDE }>
export type PaymentTransactionPayload = Prisma.PaymentTransactionGetPayload<Record<string, never>>
export type PaymentWebhookPayload = Prisma.PaymentWebhookEventGetPayload<Record<string, never>>

export const findOrderByPaymentCode = async (paymentCode: string, tx?: PrismaTransactionClient) =>
  (tx ?? prisma).order.findUnique({ where: { paymentCode }, include: PAYMENT_ORDER_INCLUDE })
export const findPaymentOrderById = async (id: string, tx?: PrismaTransactionClient) =>
  (tx ?? prisma).order.findUnique({ where: { id }, include: PAYMENT_ORDER_INCLUDE })
export const findPaymentTransaction = async (sepayTransactionId: bigint, tx?: PrismaTransactionClient) =>
  (tx ?? prisma).paymentTransaction.findUnique({ where: { sepayTransactionId } })
export const createPaymentTransaction = async (
  data: Prisma.PaymentTransactionUncheckedCreateInput,
  tx?: PrismaTransactionClient
) => (tx ?? prisma).paymentTransaction.create({ data })
// Terminal business outcomes cannot be reset by retries.
export const updatePaymentTransactionStatus = async (
  id: string,
  status: EPaymentTransactionStatus,
  notes: string,
  orderId: string | null,
  now: Date,
  tx?: PrismaTransactionClient
) =>
  (tx ?? prisma).paymentTransaction.updateMany({
    where: { id, status: 'RECEIVED' },
    data: { status, notes, orderId, processedAt: now }
  })
export const findWebhookEvent = async (providerTransactionId: bigint, tx?: PrismaTransactionClient) =>
  (tx ?? prisma).paymentWebhookEvent.findUnique({ where: { providerTransactionId } })
export const createWebhookEvent = async (data: Prisma.PaymentWebhookEventCreateInput, tx?: PrismaTransactionClient) =>
  (tx ?? prisma).paymentWebhookEvent.create({ data })
export const findOrderPaymentTransactions = async (orderId: string, tx?: PrismaTransactionClient) =>
  (tx ?? prisma).paymentTransaction.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } })
export const findPaymentsForReconciliation = async (take = 50, tx?: PrismaTransactionClient) =>
  (tx ?? prisma).paymentTransaction.findMany({
    where: { status: 'PENDING_MANUAL_REVIEW' },
    include: { order: true },
    orderBy: { createdAt: 'asc' },
    take: Math.min(Math.max(take, 1), 100)
  })

// Transaction-scoped advisory locks coordinate SePay callers without a schema change.
// SERIALIZABLE isolation additionally detects predicate races with legacy writers.
export const lockPaymentKey = async (key: string, tx: PrismaTransactionClient): Promise<void> => {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`
}

// Shared transaction-scoped advisory lock using the exact same canonical hash derivation as lockPaymentKey.
// Note: Acquiring a transaction-scoped advisory lock does NOT refresh a previously established
// SERIALIZABLE snapshot; callers requiring the latest committed state must acquire the lock
// before executing snapshot-establishing queries (or retry on serialization failure).
export const lockPaymentKeyShared = async (key: string, tx: PrismaTransactionClient): Promise<void> => {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))::text`
}
export const findPurchaseOrders = async (userId: string, courseId: string, tx: PrismaTransactionClient) =>
  tx.order.findMany({
    where: { userId, courseId, status: { in: ['PENDING', 'COMPLETED'] } },
    orderBy: { createdAt: 'asc' }
  })
export const findPaymentBuyer = async (id: string, tx: PrismaTransactionClient) =>
  tx.user.findUnique({ where: { id }, select: { id: true, status: true, role: true } })
export const createPaymentOrder = async (data: Prisma.OrderUncheckedCreateInput, tx: PrismaTransactionClient) =>
  tx.order.create({ data, include: PAYMENT_ORDER_INCLUDE })
export const completePaymentOrder = async (id: string, now: Date, tx: PrismaTransactionClient) =>
  tx.order.updateMany({
    where: { id, status: 'PENDING', paymentMethod: 'SEPAY_BANK_TRANSFER', expiresAt: { gt: now } },
    data: { status: 'COMPLETED', paidAt: now }
  })
export const consumePaymentCoupon = async (id: string, now: Date, courseId: string, tx: PrismaTransactionClient) =>
  tx.coupon.updateMany({
    where: {
      id,
      active: true,
      AND: [
        { OR: [{ limit: null }, { used: { lt: tx.coupon.fields.limit } }] },
        { OR: [{ startDate: null }, { startDate: { lte: now } }] },
        { OR: [{ endDate: null }, { endDate: { gte: now } }] },
        { OR: [{ courses: { none: {} } }, { courses: { some: { courseId } } }] }
      ]
    },
    data: { used: { increment: 1 } }
  })

export const claimWebhookEvent = async (
  id: string,
  now: Date,
  staleBefore: Date,
  tx?: PrismaTransactionClient,
  maxAttempts = 8
) =>
  (tx ?? prisma).paymentWebhookEvent.updateMany({
    where: {
      id,
      attemptCount: { lt: maxAttempts },
      OR: [
        { status: 'RECEIVED' },
        { status: 'FAILED', nextRetryAt: { lte: now } },
        { status: 'PROCESSING', OR: [{ processingStartedAt: { lte: staleBefore } }, { processingStartedAt: null }] }
      ]
    },
    data: {
      status: 'PROCESSING',
      processingStartedAt: now,
      attemptCount: { increment: 1 },
      nextRetryAt: null,
      lastError: null
    }
  })

export const findEligibleWebhookEvents = async (
  params: {
    now: Date
    staleBefore: Date
    take: number
    maxAttempts: number
    providerTransactionIds?: bigint[]
  },
  tx?: PrismaTransactionClient
) =>
  (tx ?? prisma).paymentWebhookEvent.findMany({
    where: {
      ...(params.providerTransactionIds && { providerTransactionId: { in: params.providerTransactionIds } }),
      attemptCount: { lt: params.maxAttempts },
      OR: [
        { status: 'RECEIVED' },
        { status: 'FAILED', nextRetryAt: { lte: params.now } },
        {
          status: 'PROCESSING',
          OR: [{ processingStartedAt: { lte: params.staleBefore } }, { processingStartedAt: null }]
        }
      ]
    },
    select: { providerTransactionId: true },
    take: params.take,
    orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }]
  })

export const terminalizeExhaustedWebhookEvents = async (
  params: {
    staleBefore: Date
    maxAttempts: number
    providerTransactionIds?: bigint[]
    take?: number
  },
  tx?: PrismaTransactionClient
) => {
  const client = tx ?? prisma
  const where = {
    ...(params.providerTransactionIds && { providerTransactionId: { in: params.providerTransactionIds } }),
    attemptCount: { gte: params.maxAttempts },
    OR: [
      { status: 'RECEIVED' },
      { status: 'FAILED', nextRetryAt: { not: null } },
      {
        status: 'PROCESSING',
        OR: [{ processingStartedAt: { lte: params.staleBefore } }, { processingStartedAt: null }]
      }
    ]
  } satisfies Prisma.PaymentWebhookEventWhereInput
  const exhausted = await client.paymentWebhookEvent.findMany({
    where,
    select: { id: true },
    take: params.take ?? 20,
    orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }]
  })
  if (!exhausted.length) return { count: 0 }
  return client.paymentWebhookEvent.updateMany({
    where: { AND: [where, { id: { in: exhausted.map((event) => event.id) } }] },
    data: {
      status: 'FAILED',
      nextRetryAt: null,
      lastError: 'Payment processing attempts exhausted; authorized review required'
    }
  })
}

export const makeFailedWebhookRetryDue = async (
  id: string,
  attemptCount: number,
  now: Date,
  tx?: PrismaTransactionClient
) =>
  (tx ?? prisma).paymentWebhookEvent.updateMany({
    where: { id, status: 'FAILED', attemptCount },
    data: { nextRetryAt: now }
  })

export const findPaymentStatusOrder = async (id: string, tx?: PrismaTransactionClient) =>
  (tx ?? prisma).order.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      courseId: true,
      status: true,
      paymentMethod: true,
      paymentCode: true,
      paidAt: true,
      expiresAt: true,
      course: { select: { isDestroyed: true, status: true } },
      paymentTransactions: { where: { status: 'PENDING_MANUAL_REVIEW' }, take: 1, select: { status: true } }
    }
  })
// attemptCount fences old workers, even if timestamps happen to match.
export const updateWebhookProcessing = async (
  id: string,
  attemptCount: number,
  data: {
    status: EPaymentWebhookStatus
    processedAt?: Date
    lastError?: string | null
    nextRetryAt?: Date | null
  },
  tx?: PrismaTransactionClient
) =>
  (tx ?? prisma).paymentWebhookEvent.updateMany({
    where: { id, status: 'PROCESSING', attemptCount },
    data
  })
