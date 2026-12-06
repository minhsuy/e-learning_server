import { Prisma } from '@prisma/client'
import { prisma, PrismaTransactionClient } from '~/config/prisma'
import { ReconciliationWindow } from '~/models/payment.model'

export const RECONCILIATION_TRANSACTION_SELECT = {
  id: true,
  orderId: true,
  status: true,
  transferType: true,
  transferAmount: true,
  accountNumber: true,
  gateway: true,
  subAccount: true,
  referenceCode: true,
  paymentCode: true,
  transactionDate: true,
  createdAt: true,
  order: { select: { id: true, status: true, total: true, paymentMethod: true, expiresAt: true } }
} as const satisfies Prisma.PaymentTransactionSelect
export type ReconciliationTransactionPayload = Prisma.PaymentTransactionGetPayload<{
  select: typeof RECONCILIATION_TRANSACTION_SELECT
}>

export const readPaymentReconciliationSnapshot = async (
  window: ReconciliationWindow,
  limit: number,
  scope: { userIds?: string[]; providerTransactionIds?: bigint[] } = {},
  tx?: PrismaTransactionClient
) => {
  const client = tx ?? prisma
  const dates = { gte: window.from, lte: window.to }
  const [orders, transactions, events, legacyPaid, free] = await Promise.all([
    client.order.findMany({
      where: {
        ...(scope.userIds && { userId: { in: scope.userIds } }),
        paymentMethod: 'SEPAY_BANK_TRANSFER',
        total: { gt: 0 },
        OR: [
          { createdAt: dates },
          { paidAt: dates },
          {
            paymentTransactions: {
              some: {
                OR: [{ createdAt: dates }, { transactionDate: dates }]
              }
            }
          }
        ]
      },
      select: {
        id: true,
        userId: true,
        courseId: true,
        couponId: true,
        status: true,
        total: true,
        expiresAt: true,
        _count: { select: { paymentTransactions: { where: { status: 'SUCCESS' } } } },
        paymentTransactions: {
          where: { transferType: 'in', status: { in: ['SUCCESS', 'PENDING_MANUAL_REVIEW'] } },
          select: { id: true },
          take: 2
        }
      },
      take: limit + 1,
      orderBy: { id: 'asc' }
    }),
    client.paymentTransaction.findMany({
      where: {
        ...(scope.providerTransactionIds && { sepayTransactionId: { in: scope.providerTransactionIds } }),
        OR: [{ createdAt: dates }, { transactionDate: dates }]
      },
      select: RECONCILIATION_TRANSACTION_SELECT,
      take: limit + 1,
      orderBy: { id: 'asc' }
    }),
    client.paymentWebhookEvent.findMany({
      where: {
        ...(scope.providerTransactionIds && { providerTransactionId: { in: scope.providerTransactionIds } }),
        receivedAt: dates,
        status: { not: 'PROCESSED' }
      },
      select: {
        id: true,
        status: true,
        receivedAt: true,
        processingStartedAt: true,
        nextRetryAt: true,
        attemptCount: true
      },
      take: limit + 1,
      orderBy: { id: 'asc' }
    }),
    client.order.count({
      where: {
        ...(scope.userIds && { userId: { in: scope.userIds } }),
        createdAt: dates,
        total: { gt: 0 },
        OR: [{ paymentMethod: null }, { paymentMethod: 'MANUAL_BANK_TRANSFER' }]
      }
    }),
    client.order.count({
      where: { ...(scope.userIds && { userId: { in: scope.userIds } }), createdAt: dates, total: 0 }
    })
  ])
  const selectedOrders = orders.slice(0, limit)
  const [enrollments, coupons] = await Promise.all([
    client.enrollment.findMany({
      where: { OR: selectedOrders.flatMap((o) => (o.courseId ? [{ userId: o.userId, courseId: o.courseId }] : [])) },
      select: { userId: true, courseId: true, status: true }
    }),
    client.coupon.findMany({
      where: { id: { in: selectedOrders.flatMap((o) => (o.couponId ? [o.couponId] : [])) } },
      select: { id: true, used: true, limit: true }
    })
  ])
  return {
    orders: selectedOrders,
    transactions: transactions.slice(0, limit),
    events: events.slice(0, limit),
    enrollments,
    coupons,
    complete: orders.length <= limit && transactions.length <= limit && events.length <= limit,
    excluded: { legacyPaid, free }
  }
}

export const readPaymentDiagnosticAggregates = async (now: Date, tx?: PrismaTransactionClient) => {
  const client = tx ?? prisma
  const pending: Prisma.PaymentWebhookEventWhereInput = {
    OR: [{ status: { in: ['RECEIVED', 'PROCESSING'] } }, { status: 'FAILED', nextRetryAt: { not: null } }]
  }
  const [grouped, terminal, review, unmatched, oldest, latency] = await Promise.all([
    client.paymentWebhookEvent.groupBy({ by: ['status'], _count: { _all: true } }),
    client.paymentWebhookEvent.count({ where: { status: 'FAILED', nextRetryAt: null } }),
    client.paymentTransaction.count({ where: { status: 'PENDING_MANUAL_REVIEW' } }),
    client.paymentTransaction.count({ where: { transferType: 'in', orderId: null, status: 'PENDING_MANUAL_REVIEW' } }),
    client.paymentWebhookEvent.aggregate({ where: pending, _min: { receivedAt: true }, _count: { _all: true } }),
    client.$queryRaw<{ averageMs: number | null; samples: number }[]>`
      SELECT AVG(EXTRACT(EPOCH FROM (processed_at - processing_started_at)) * 1000)::float8 AS "averageMs",
        COUNT(*)::int AS samples FROM payment_webhook_events
      WHERE status = 'processed' AND processed_at >= processing_started_at
    `
  ])
  const counts = { received: 0, processing: 0, processed: 0, failed: 0 }
  const statusKeys = {
    RECEIVED: 'received',
    PROCESSING: 'processing',
    PROCESSED: 'processed',
    FAILED: 'failed'
  } as const
  for (const group of grouped) counts[statusKeys[group.status]] = group._count._all
  return {
    inbox: {
      ...counts,
      totalReceived: Object.values(counts).reduce((a, b) => a + b, 0),
      pending: oldest._count._all,
      retryExhausted: terminal
    },
    manualReviewTransactions: review,
    unmatchedIncomingTransactions: unmatched,
    oldestPendingAgeMs: oldest._min.receivedAt ? Math.max(0, now.getTime() - oldest._min.receivedAt.getTime()) : null,
    processingLatency: {
      averageMs: latency[0]?.averageMs ?? null,
      samples: latency[0]?.samples ?? 0,
      scope: 'persisted-final-attempt' as const
    }
  }
}
