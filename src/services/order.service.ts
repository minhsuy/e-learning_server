import { CourseStatus, ECouponType, EOrderStatus, Order } from '@prisma/client'
import { ENotificationType, UserRole } from '~/types/enum'
import { prisma } from '~/config/prisma'
import {
  checkExistingCompletedOrder,
  checkExistingPendingOrder,
  countMyOrders,
  countOrdersWithFilter,
  createOrder,
  findMyOrders,
  findOrderById,
  findOrderDetailWithPaymentRepo,
  findOrdersWithFilter,
  transitionPendingManualOrder,
  OrderDetailPayload
} from '~/repositories/order.repository'
import { findCouponWithCoursesByCode, incrementCouponUsed } from '~/repositories/coupon.repository'
import { findCourseById, incrementCourseSoldCount } from '~/repositories/course.repository'

/**
 * Map status string to Prisma EOrderStatus enum
 */
export const toPrismaOrderStatus = (status?: string): EOrderStatus => {
  if (!status) return EOrderStatus.PENDING
  const upper = String(status).toUpperCase()
  if (upper === 'COMPLETED') return EOrderStatus.COMPLETED
  if (upper === 'REJECTED') return EOrderStatus.REJECTED
  return EOrderStatus.PENDING
}
import { upsertEnrollment } from '~/repositories/enrollment.repository'
import { isValidUUID, withCompatId } from '~/utils/uuid'
import { calculateCheckoutMonetaryBreakdown } from '~/utils/checkoutMoney'
import { CommissionValidationError } from '~/models/commission.model'
import { pushNotificationService, dispatchOrderCompletionAfterCommit } from './notification.service'
import { ServiceResponse } from '~/types/type'
import { findCourseGroupConversation, createConversationWithParticipants } from '~/repositories/conversation.repository'
import { addParticipant } from '~/repositories/conversationParticipant.repository'
import { findPaymentOrderById, lockPaymentKey } from '~/repositories/payment.repository'
import { runPaymentTransaction, fulfillPaymentEnrollment } from './payment.service'
import { findPaymentBuyer } from '~/repositories/payment.repository'
import { orderBaseSchema, orderListQuerySchema, updateOrderStatusInputSchema } from '~/models/order.model'

// Separate explicit opt-in; existing HTTP order creation continues using the manual path.
export { createSepayOrderService } from './sepayOrder.service'

/**
 * Format order entity for API response, converting Decimal types to Numbers
 * and adding MongoDB backward-compatible `_id` aliases.
 * Safely handles orphan orders where `course` is null.
 */
const formatOrderResponse = (order: OrderDetailPayload | Order) => {
  const course = 'course' in order ? order.course : null
  const coupon = 'coupon' in order ? order.coupon : null
  const user = 'user' in order ? order.user : null
  return {
    ...withCompatId(order),
    amount: Number(order.amount),
    discount: Number(order.discount),
    total: Number(order.total),
    paymentMethod: orderBaseSchema.shape.paymentMethod.parse(order.paymentMethod),
    rejectedReason: order.rejectedReason ?? null,
    rejectedAt: order.rejectedAt ?? null,
    course: course
      ? {
          ...withCompatId(course),
          price: Number(course.price)
        }
      : null,
    coupon: coupon
      ? {
          ...withCompatId(coupon),
          value: Number(coupon.value)
        }
      : null,
    user: user ? withCompatId(user) : null
  }
}

/**
 * Create a new order (with optional coupon and free course handling).
 */
export const createOrderService = async (params: {
  userId: string
  payload?: {
    courseId: string
    couponCode?: string
  }
  courseId?: string
  couponCode?: string
}): Promise<ServiceResponse> => {
  const userId = params.userId
  const courseId = params.courseId || params.payload?.courseId || ''
  const couponCode = params.couponCode || params.payload?.couponCode

  if (!isValidUUID(userId)) {
    return { success: false, statusCode: 401, message: 'Invalid user' }
  }
  if (!isValidUUID(courseId)) {
    return { success: false, statusCode: 400, message: 'Invalid Course ID' }
  }

  // 1. Verify course existence
  const course = await findCourseById(courseId)
  if (!course) {
    return { success: false, statusCode: 404, message: 'Course not found' }
  }

  // 2. Reject destroyed / soft-deleted courses
  if (course.isDestroyed) {
    return { success: false, statusCode: 400, message: 'Course is deleted or no longer available' }
  }

  // 3. Reject pending approval courses
  if (course.status === CourseStatus.PENDING || String(course.status).toUpperCase() === 'PENDING') {
    return { success: false, statusCode: 400, message: 'Course is pending approval and cannot be ordered' }
  }

  // 4. Prevent purchasing own course
  if (course.authorId === userId) {
    return { success: false, statusCode: 400, message: 'You cannot buy your own course' }
  }

  // 3. Prevent duplicate completed order
  const existingOrder = await checkExistingCompletedOrder(userId, courseId)
  if (existingOrder) {
    return { success: false, statusCode: 400, message: 'You already enrolled in this course' }
  }

  // 4. Prevent duplicate pending order
  const pendingOrder = await checkExistingPendingOrder(userId, courseId)
  if (pendingOrder) {
    return {
      success: false,
      statusCode: 400,
      message: 'You already have a pending order for this course',
      data: formatOrderResponse(pendingOrder)
    }
  }

  // 5. Coupon validation & shared exact whole-VND monetary breakdown
  let couponRecord: any = null

  if (couponCode && couponCode.trim()) {
    const coupon = await findCouponWithCoursesByCode(couponCode.trim())
    if (!coupon || !coupon.active) {
      return { success: false, statusCode: 404, message: 'Coupon not found or inactive' }
    }

    const now = new Date()
    if (coupon.startDate && coupon.startDate > now) {
      return { success: false, statusCode: 400, message: 'Coupon has not started yet' }
    }
    if (coupon.endDate && coupon.endDate < now) {
      return { success: false, statusCode: 400, message: 'Coupon has expired' }
    }
    if (coupon.limit !== null && coupon.limit !== undefined && coupon.used >= coupon.limit) {
      return { success: false, statusCode: 400, message: 'Coupon usage limit reached' }
    }
    if (coupon.courses.length > 0) {
      const isEligible = coupon.courses.some((c) => c.courseId === courseId)
      if (!isEligible) {
        return { success: false, statusCode: 400, message: 'Coupon not valid for this course' }
      }
    }

    couponRecord = coupon
  }

  let breakdown
  try {
    breakdown = calculateCheckoutMonetaryBreakdown({
      coursePrice: course.price,
      coupon: couponRecord ? { type: couponRecord.type, value: couponRecord.value } : null,
      allowLegacyFractionalCoursePrice: true
    })
  } catch (err: unknown) {
    if (err instanceof CommissionValidationError) {
      return { success: false, statusCode: 400, message: err.message }
    }
    throw err
  }

  const status = breakdown.finalTotal.isZero() ? EOrderStatus.COMPLETED : EOrderStatus.PENDING
  const orderCode = `DH-${Date.now().toString().slice(6)}`

  // 6. Execute PostgreSQL transaction
  const creation = await runPaymentTransaction(async (tx) => {
    await lockPaymentKey(`purchase:${userId}:${courseId}`, tx)
    // Repeat eligibility after taking the same lock as explicit SePay creation.
    const completed = await checkExistingCompletedOrder(userId, courseId, tx)
    if (completed) return { duplicate: 'completed' as const, order: completed }
    const pending = await checkExistingPendingOrder(userId, courseId, tx)
    if (pending) return { duplicate: 'pending' as const, order: pending }
    const newOrder = await createOrder(
      {
        code: orderCode,
        amount: breakdown.grossAmount,
        discount: breakdown.discountAmount,
        total: breakdown.finalTotal,
        couponId: couponRecord?.id ?? null,
        courseId,
        userId,
        status
      },
      tx
    )

    if (status === EOrderStatus.COMPLETED) {
      // Free order: immediately activate enrollment and increment sold count
      await incrementCourseSoldCount(courseId, 1, tx)
      await upsertEnrollment(userId, courseId, { progress: 0, status: 'ACTIVE' as any }, tx)
      if (couponRecord) {
        await incrementCouponUsed(couponRecord.id, 1, tx)
      }
    }

    return { duplicate: null, order: newOrder }
  })
  if (creation.duplicate) {
    return {
      success: false,
      statusCode: 400,
      message:
        creation.duplicate === 'completed'
          ? 'You already enrolled in this course'
          : 'You already have a pending order for this course',
      ...(creation.duplicate === 'pending' && { data: formatOrderResponse(creation.order) })
    }
  }
  const order = creation.order
  // 8. Push notification to course author
  try {
    await pushNotificationService({
      senderId: userId,
      receiverId: course.authorId,
      type: ENotificationType.ORDER,
      message: `Học viên vừa đăng ký khóa học "${course.title}"`,
      relatedId: order.id
    })
  } catch (err) {
    console.error('[Notification Error in createOrderService]:', err)
  }

  return {
    success: true,
    statusCode: 201,
    message: 'Order created successfully',
    data: formatOrderResponse(order)
  }
}

/**
 * Get orders belonging to the current user.
 */
export const getMyOrdersService = async ({
  userId,
  page = 1,
  limit = 10,
  status
}: {
  userId: string
  page?: number
  limit?: number
  status?: string
}): Promise<ServiceResponse> => {
  if (!isValidUUID(userId)) {
    return { success: false, statusCode: 401, message: 'Invalid user' }
  }

  const query = orderListQuerySchema.safeParse({ page, limit, status })
  if (!query.success) return { success: false, statusCode: 400, message: 'Invalid order filters' }
  const orderStatus = status ? toPrismaOrderStatus(status) : undefined

  const [orders, total] = await Promise.all([
    findMyOrders({
      userId,
      page: Number(page),
      limit: Number(limit),
      status: orderStatus
    }),
    countMyOrders({
      userId,
      status: orderStatus
    })
  ])

  return {
    success: true,
    message: 'Fetched my orders successfully',
    data: {
      orders: orders.map(formatOrderResponse),
      pagination: {
        page: Number(page),
        limit: Number(limit),
        total,
        totalPages: Math.ceil(total / Number(limit)) || 1
      }
    }
  }
}

/**
 * Update order status (for Teacher or Admin).
 * Keeps financial history immutable and processes manual transitions atomically.
 */
export const updateOrderStatusService = async (params: {
  id?: string
  orderId?: string
  payload?: { status: EOrderStatus | string; rejectedReason?: string; reason?: string }
  status?: EOrderStatus | string
  rejectedReason?: string
  reason?: string
  userId: string
  role: string
}): Promise<ServiceResponse> => {
  const orderId = params.id || params.orderId || ''
  const parsed = updateOrderStatusInputSchema.safeParse({
    orderId,
    status: params.status || params.payload?.status,
    rejectedReason: params.rejectedReason || params.reason || params.payload?.rejectedReason || params.payload?.reason
  })
  if (!parsed.success) return { success: false, statusCode: 400, message: 'Invalid order transition input' }
  if (!isValidUUID(params.userId)) return { success: false, statusCode: 401, message: 'Invalid user' }
  const targetStatus = toPrismaOrderStatus(parsed.data.status)
  const result = await runPaymentTransaction(async (tx) => {
    const actor = await findPaymentBuyer(params.userId, tx)
    if (
      !actor ||
      actor.status !== 'ACTIVE' ||
      !['ADMIN', 'TEACHER'].includes(actor.role) ||
      actor.role.toLowerCase() !== params.role.toLowerCase()
    )
      return { success: false, statusCode: 403, message: 'Active commerce manager required' }
    const initial = await findOrderById(orderId, tx)
    if (!initial) return { success: false, statusCode: 404, message: 'Order not found' }
    await lockPaymentKey(initial.courseId ? `purchase:${initial.userId}:${initial.courseId}` : `order:${orderId}`, tx)
    const order = await findOrderById(orderId, tx)
    if (!order) return { success: false, statusCode: 404, message: 'Order not found' }
    const course = order.courseId ? await findCourseById(order.courseId, tx) : null
    if (actor.role !== 'ADMIN' && (!course || course.authorId !== actor.id))
      return { success: false, statusCode: 403, message: 'You are not the owner of this course' }
    if (order.paymentMethod === 'SEPAY_BANK_TRANSFER')
      return { success: false, statusCode: 400, message: 'SePay orders require payment processing or reconciliation' }
    if (order.status === targetStatus)
      return { success: true, message: `Order status is already ${targetStatus}`, data: formatOrderResponse(order) }
    if (order.status !== 'PENDING' || targetStatus === 'PENDING' || order.paymentMethod === 'FREE')
      return {
        success: false,
        statusCode: 409,
        message: 'Completed or rejected orders cannot be reopened or financially reversed'
      }
    if (targetStatus === 'COMPLETED') {
      if (!course || !order.courseId)
        return {
          success: false,
          statusCode: 400,
          message: 'Cannot mark order as completed because its course no longer exists'
        }
      if (course.isDestroyed || course.status !== 'APPROVED')
        return { success: false, statusCode: 409, message: 'Course unavailable for fulfillment' }
      const existing = await checkExistingCompletedOrder(order.userId, order.courseId, tx)
      if (existing)
        return {
          success: false,
          statusCode: 409,
          message: 'A completed purchase already exists; contact support about access'
        }
    }
    const changed = await transitionPendingManualOrder(
      order.id,
      targetStatus,
      parsed.data.rejectedReason ?? null,
      new Date(),
      tx
    )
    if (changed.count !== 1)
      return {
        success: false,
        statusCode: 409,
        message: 'Order state changed or verified payment requires reconciliation'
      }
    if (targetStatus === 'COMPLETED') {
      if (order.couponId) await incrementCouponUsed(order.couponId, 1, tx)
      const paymentOrder = await findPaymentOrderById(order.id, tx)
      if (!paymentOrder) throw new Error('Order unavailable during fulfillment')
      // Reuse durable fulfillment, not a second payment settlement implementation.
      await fulfillPaymentEnrollment(paymentOrder, tx)
    }
    const updated = await findOrderById(order.id, tx)
    if (!updated) throw new Error('Order unavailable after transition')
    return {
      success: true,
      message: targetStatus === 'COMPLETED' ? 'Order completed successfully!' : 'Order rejected successfully!',
      data: formatOrderResponse(updated),
      notificationOrderId: targetStatus === 'COMPLETED' ? order.id : null,
      receiverId: order.userId
    }
  })
  if ('notificationOrderId' in result) {
    const { notificationOrderId, receiverId, ...response } = result
    if (notificationOrderId) await dispatchOrderCompletionAfterCommit(notificationOrderId, receiverId)
    return response
  }
  return result
}

/**
 * Get orders list for Admin or Teacher with search, filter, and pagination.
 */
export const getOrdersService = async (params: {
  userId: string
  role: string
  page?: number
  limit?: number
  search?: string
  status?: string
  sortBy?: string
  sortOrder?: string
  paymentMethod?: string
  courseId?: string
  createdFrom?: string
  createdTo?: string
  paidFrom?: string
  paidTo?: string
}): Promise<ServiceResponse> => {
  const parsed = orderListQuerySchema.safeParse(params)
  if (!parsed.success) return { success: false, statusCode: 400, message: 'Invalid order filters' }
  if (!isValidUUID(params.userId)) return { success: false, statusCode: 401, message: 'Invalid user' }
  return runPaymentTransaction(async (tx) => {
    const actor = await findPaymentBuyer(params.userId, tx)
    if (
      !actor ||
      actor.status !== 'ACTIVE' ||
      !['ADMIN', 'TEACHER'].includes(actor.role) ||
      actor.role.toLowerCase() !== params.role.toLowerCase()
    )
      return { success: false, statusCode: 403, message: 'Active commerce manager required' }
    const filters = { ...parsed.data, ...(actor.role === 'TEACHER' && { teacherId: actor.id }) }
    const [orders, total] = await Promise.all([findOrdersWithFilter(filters, tx), countOrdersWithFilter(filters, tx)])
    return {
      success: true,
      message: 'Fetched orders successfully!',
      data: {
        orders: orders.map(formatOrderResponse),
        pagination: {
          page: parsed.data.page,
          limit: parsed.data.limit,
          total,
          totalPages: Math.ceil(total / parsed.data.limit) || 1
        }
      }
    }
  })
}

/**
 * Get single order details with payment audit metadata and role-based scoping.
 * ADMIN: Can view any order, including provider reference codes.
 * TEACHER: Can view only orders for courses they author; reference codes stripped.
 * USER (Student): Can view only their own orders; reference codes stripped.
 */
export const getOrderByIdService = async (params: {
  orderId: string
  userId: string
  role: string
}): Promise<ServiceResponse> => {
  const { orderId, userId, role } = params

  if (!isValidUUID(orderId)) {
    return { success: false, statusCode: 400, message: 'Invalid Order ID' }
  }
  if (!isValidUUID(userId)) {
    return { success: false, statusCode: 401, message: 'Invalid user credentials' }
  }

  // Verify persisted ACTIVE user and matching role in PostgreSQL (prevents forged JWT role or inactive actor access)
  const actor = await findPaymentBuyer(userId, prisma)
  if (!actor || actor.status !== 'ACTIVE' || actor.role.toLowerCase() !== (role || '').toLowerCase()) {
    return { success: false, statusCode: 403, message: 'Forbidden: Active account with valid role required' }
  }

  const order = await findOrderDetailWithPaymentRepo(orderId)
  if (!order) {
    return { success: false, statusCode: 404, message: 'Order not found' }
  }

  const normalizedRole = actor.role.toUpperCase()

  // Authorization check
  if (normalizedRole === 'ADMIN') {
    // Admin has access to all orders
  } else if (normalizedRole === 'TEACHER') {
    // Teacher can only view orders for courses they authored
    if (!order.course || order.course.authorId !== userId) {
      return {
        success: false,
        statusCode: 403,
        message: 'Forbidden: You can only view orders for your own courses'
      }
    }
  } else {
    // Regular user / student can only view their own orders
    if (order.userId !== userId) {
      return {
        success: false,
        statusCode: 403,
        message: 'Forbidden: You can only view your own orders'
      }
    }
  }

  // Derive payment summary
  const successfulTx = order.paymentTransactions.find((tx) => tx.status === 'SUCCESS')
  const totalTransferred = order.paymentTransactions
    .filter((tx) => tx.status === 'SUCCESS')
    .reduce((sum, tx) => sum + Number(tx.transferAmount), 0)

  const paymentSummary = {
    paymentMethod: orderBaseSchema.shape.paymentMethod.parse(order.paymentMethod),
    paymentCode: order.paymentCode,
    paidAt: order.paidAt,
    expiresAt: order.expiresAt,
    isPaid: order.status === EOrderStatus.COMPLETED && Boolean(order.paidAt || successfulTx),
    transactionCount: order.paymentTransactions.length,
    totalTransferred
  }

  // Sanitize transactions (referenceCode for ADMIN only; never expose rawPayload or bank secrets)
  const sanitizedTransactions = order.paymentTransactions.map((tx) => ({
    id: tx.id,
    provider: tx.provider,
    gateway: tx.gateway,
    transactionDate: tx.transactionDate,
    transferType: tx.transferType,
    transferAmount: Number(tx.transferAmount),
    paymentCode: tx.paymentCode,
    status: tx.status,
    createdAt: tx.createdAt,
    processedAt: tx.processedAt,
    ...(normalizedRole === 'ADMIN' && tx.referenceCode ? { referenceCode: tx.referenceCode } : {})
  }))

  return {
    success: true,
    message: 'Fetched order details successfully!',
    data: {
      order: formatOrderResponse(order),
      paymentSummary,
      transactions: sanitizedTransactions
    }
  }
}
