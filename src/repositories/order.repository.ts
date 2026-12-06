import { EOrderStatus, Order, Prisma } from '@prisma/client'
import { prisma, PrismaTransactionClient } from '~/config/prisma'
import { OrderListQuery } from '~/models/order.model'

/**
 * TMDEMY — FUNCTIONAL REPOSITORY: ORDER
 *
 * Provides database operations on PostgreSQL `orders` table via Prisma Client singleton.
 * Conforms to AGENTS.md Functional Repository standards:
 * - Pure exported async functions
 * - No class, no `this`, no BaseRepository
 * - Prisma Client singleton from ~/config/prisma
 * - Optional transaction client support (tx?: PrismaTransactionClient)
 */

// ==========================================
// 1. PRISMA PROJECTION SELECT CONSTANTS
// ==========================================

export const ORDER_COURSE_SELECT = {
  id: true,
  title: true,
  slug: true,
  image: true,
  price: true
} as const satisfies Prisma.CourseSelect

export const ORDER_COUPON_SELECT = {
  id: true,
  code: true,
  value: true,
  type: true
} as const satisfies Prisma.CouponSelect

export const ORDER_USER_SELECT = {
  id: true,
  username: true,
  email: true
} as const satisfies Prisma.UserSelect

export const ORDER_DETAIL_SELECT = {
  id: true,
  code: true,
  amount: true,
  discount: true,
  total: true,
  status: true,
  couponId: true,
  courseId: true,
  userId: true,
  rejectedReason: true,
  rejectedAt: true,
  createdAt: true,
  updatedAt: true,
  paymentMethod: true,
  paymentCode: true,
  paidAt: true,
  expiresAt: true,
  course: {
    select: ORDER_COURSE_SELECT
  },
  coupon: {
    select: ORDER_COUPON_SELECT
  },
  user: {
    select: ORDER_USER_SELECT
  }
} as const satisfies Prisma.OrderSelect

export type OrderDetailPayload = Prisma.OrderGetPayload<{
  select: typeof ORDER_DETAIL_SELECT
}>

export const ORDER_PUBLIC_SELECT = {
  id: true,
  code: true,
  amount: true,
  discount: true,
  total: true,
  status: true,
  couponId: true,
  courseId: true,
  userId: true,
  rejectedReason: true,
  rejectedAt: true,
  createdAt: true,
  updatedAt: true,
  paymentMethod: true,
  paymentCode: true,
  paidAt: true,
  expiresAt: true
} as const satisfies Prisma.OrderSelect

export type OrderPublicPayload = Prisma.OrderGetPayload<{
  select: typeof ORDER_PUBLIC_SELECT
}>

export const ORDER_DETAIL_WITH_PAYMENT_SELECT = {
  id: true,
  code: true,
  amount: true,
  discount: true,
  total: true,
  status: true,
  couponId: true,
  courseId: true,
  userId: true,
  rejectedReason: true,
  rejectedAt: true,
  createdAt: true,
  updatedAt: true,
  paymentMethod: true,
  paymentCode: true,
  paidAt: true,
  expiresAt: true,
  course: {
    select: {
      id: true,
      title: true,
      slug: true,
      image: true,
      price: true,
      authorId: true
    }
  },
  coupon: {
    select: ORDER_COUPON_SELECT
  },
  user: {
    select: ORDER_USER_SELECT
  },
  paymentTransactions: {
    select: {
      id: true,
      provider: true,
      gateway: true,
      transactionDate: true,
      transferType: true,
      transferAmount: true,
      paymentCode: true,
      referenceCode: true,
      status: true,
      createdAt: true,
      processedAt: true
    },
    orderBy: { createdAt: 'asc' }
  }
} as const satisfies Prisma.OrderSelect

export type OrderDetailWithPaymentPayload = Prisma.OrderGetPayload<{
  select: typeof ORDER_DETAIL_WITH_PAYMENT_SELECT
}>

// ==========================================
// 2. QUERY & MUTATION FUNCTIONS
// ==========================================

/**
 * Create a new order record.
 */
export const createOrder = async (
  data: {
    code: string
    amount: number | Prisma.Decimal
    discount?: number | Prisma.Decimal
    total: number | Prisma.Decimal
    couponId?: string | null
    courseId?: string | null
    userId: string
    status?: EOrderStatus
  },
  tx?: PrismaTransactionClient
): Promise<OrderDetailPayload> => {
  const client = tx || prisma
  return client.order.create({
    data: {
      code: data.code,
      amount: new Prisma.Decimal(data.amount),
      discount: new Prisma.Decimal(data.discount ?? 0),
      total: new Prisma.Decimal(data.total),
      couponId: data.couponId ?? null,
      courseId: data.courseId ?? null,
      userId: data.userId,
      status: data.status ?? EOrderStatus.PENDING
    },
    select: ORDER_DETAIL_SELECT
  })
}

/**
 * Find order by UUID with populated relations.
 * Safely handles orphan orders where `course` is null.
 */
export const findOrderById = async (id: string, tx?: PrismaTransactionClient): Promise<OrderDetailPayload | null> => {
  const client = tx || prisma
  return client.order.findUnique({
    where: { id },
    select: ORDER_DETAIL_SELECT
  })
}

/**
 * Find order by UUID with populated relations including authorId and payment transactions.
 * Used by read-only order detail queries (Admin/Teacher/Student).
 */
export const findOrderDetailWithPaymentRepo = async (
  id: string,
  tx?: PrismaTransactionClient
): Promise<OrderDetailWithPaymentPayload | null> => {
  const client = tx || prisma
  return client.order.findUnique({
    where: { id },
    select: ORDER_DETAIL_WITH_PAYMENT_SELECT
  })
}

/**
 * Find order by unique order code.
 */
export const findOrderByCode = async (
  code: string,
  tx?: PrismaTransactionClient
): Promise<OrderDetailPayload | null> => {
  const client = tx || prisma
  return client.order.findUnique({
    where: { code },
    select: ORDER_DETAIL_SELECT
  })
}

/**
 * Check if a user already owns a course via a completed order.
 */
export const checkExistingCompletedOrder = async (
  userId: string,
  courseId: string,
  tx?: PrismaTransactionClient
): Promise<Order | null> => {
  const client = tx || prisma
  return client.order.findFirst({
    where: {
      userId,
      courseId,
      status: EOrderStatus.COMPLETED
    }
  })
}

/**
 * Check if a user has a pending order for a specific course.
 */
export const checkExistingPendingOrder = async (
  userId: string,
  courseId: string,
  tx?: PrismaTransactionClient
): Promise<Order | null> => {
  const client = tx || prisma
  return client.order.findFirst({
    where: {
      userId,
      courseId,
      status: EOrderStatus.PENDING
    }
  })
}

/**
 * Find my orders with optional status filter, sorted newest first, with pagination.
 */
export const findMyOrders = async (
  params: {
    userId: string
    page?: number
    limit?: number
    status?: EOrderStatus
  },
  tx?: PrismaTransactionClient
): Promise<OrderDetailPayload[]> => {
  const client = tx || prisma
  const { userId, page = 1, limit = 10, status } = params
  const skip = (page - 1) * limit

  return client.order.findMany({
    where: {
      userId,
      ...(status && { status })
    },
    select: ORDER_DETAIL_SELECT,
    skip,
    take: limit,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]
  })
}

/**
 * Count total orders for my orders listing.
 */
export const countMyOrders = async (
  params: {
    userId: string
    status?: EOrderStatus
  },
  tx?: PrismaTransactionClient
): Promise<number> => {
  const client = tx || prisma
  const { userId, status } = params
  return client.order.count({
    where: {
      userId,
      ...(status && { status })
    }
  })
}

/**
 * Find orders for Admin or Teacher view with search, filter, and pagination.
 */
// Query types are derived from the existing application boundary model.
type OrderFilter = Partial<OrderListQuery> & { teacherId?: string }
const buildOrderFilter = (params: OrderFilter): Prisma.OrderWhereInput => {
  const statuses = { pending: EOrderStatus.PENDING, completed: EOrderStatus.COMPLETED, rejected: EOrderStatus.REJECTED }
  const methods = {
    sepay_bank_transfer: 'SEPAY_BANK_TRANSFER',
    manual_bank_transfer: 'MANUAL_BANK_TRANSFER',
    free: 'FREE',
    legacy_unknown: null
  } as const
  return {
    ...(params.status && { status: statuses[params.status] }),
    ...(params.teacherId && { course: { authorId: params.teacherId } }),
    ...(params.courseId && { courseId: params.courseId }),
    ...(params.paymentMethod && { paymentMethod: methods[params.paymentMethod] }),
    ...((params.createdFrom || params.createdTo) && {
      createdAt: {
        ...(params.createdFrom && { gte: new Date(params.createdFrom) }),
        ...(params.createdTo && { lte: new Date(params.createdTo) })
      }
    }),
    ...((params.paidFrom || params.paidTo) && {
      paidAt: {
        ...(params.paidFrom && { gte: new Date(params.paidFrom) }),
        ...(params.paidTo && { lte: new Date(params.paidTo) })
      }
    }),
    ...(params.search && {
      OR: [
        { code: { contains: params.search, mode: 'insensitive' } },
        { course: { title: { contains: params.search, mode: 'insensitive' } } },
        { user: { username: { contains: params.search, mode: 'insensitive' } } },
        { user: { email: { contains: params.search, mode: 'insensitive' } } }
      ]
    })
  }
}
export const findOrdersWithFilter = async (
  params: OrderFilter,
  tx?: PrismaTransactionClient
): Promise<OrderDetailPayload[]> =>
  (tx ?? prisma).order.findMany({
    where: buildOrderFilter(params),
    select: ORDER_DETAIL_SELECT,
    skip: ((params.page ?? 1) - 1) * (params.limit ?? 10),
    take: params.limit ?? 10,
    orderBy: [{ [params.sortBy ?? 'createdAt']: params.sortOrder ?? 'desc' }, { id: params.sortOrder ?? 'desc' }]
  })
export const countOrdersWithFilter = async (params: OrderFilter, tx?: PrismaTransactionClient): Promise<number> =>
  (tx ?? prisma).order.count({ where: buildOrderFilter(params) })

export const transitionPendingManualOrder = async (
  id: string,
  status: 'COMPLETED' | 'REJECTED',
  reason: string | null,
  now: Date,
  tx: PrismaTransactionClient
) =>
  tx.order.updateMany({
    where: {
      id,
      status: 'PENDING',
      OR: [{ paymentMethod: null }, { paymentMethod: 'MANUAL_BANK_TRANSFER' }],
      paymentTransactions: { none: { status: 'SUCCESS' } }
    },
    data: status === 'COMPLETED' ? { status, paidAt: now } : { status, rejectedReason: reason, rejectedAt: now }
  })

/**
 * Update order status.
 */
export const updateOrderStatus = async (
  id: string,
  status: EOrderStatus,
  tx?: PrismaTransactionClient
): Promise<OrderDetailPayload> => {
  const client = tx || prisma
  return client.order.update({
    where: { id },
    data: { status },
    select: ORDER_DETAIL_SELECT
  })
}

/**
 * Update order status with rejection details.
 */
export const updateOrderStatusWithDetails = async (
  id: string,
  data: {
    status: EOrderStatus
    rejectedReason?: string | null
    rejectedAt?: Date | null
  },
  tx?: PrismaTransactionClient
): Promise<OrderDetailPayload> => {
  const client = tx || prisma
  return client.order.update({
    where: { id },
    data,
    select: ORDER_DETAIL_SELECT
  })
}

/**
 * Delete an order by UUID.
 * Used when an order is REJECTED (Preserving Legacy MongoDB hard-delete behavior per Owner decision).
 */
export const deleteOrderById = async (id: string, tx?: PrismaTransactionClient): Promise<Order | null> => {
  const client = tx || prisma
  try {
    return await client.order.delete({
      where: { id }
    })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
      return null
    }
    throw error
  }
}
