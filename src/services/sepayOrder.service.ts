import { Prisma, ENotificationType } from '@prisma/client'
import { CreateOrderInput, createOrderInputSchema, orderPublicSchema } from '~/models/order.model'
import { findCourseById } from '~/repositories/course.repository'
import { findCouponWithCoursesByCode, CouponPublicPayload } from '~/repositories/coupon.repository'
import { findEnrollmentByUserAndCourse } from '~/repositories/enrollment.repository'
import { createNotification } from '~/repositories/notification.repository'
import * as repo from '~/repositories/payment.repository'
import { normalizeUUID, withCompatId } from '~/utils/uuid'
import { calculateCheckoutMonetaryBreakdown } from '~/utils/checkoutMoney'
import { getSepayConfig, generateUniquePaymentCode, buildVietQRPaymentInfo } from './sepay.service'
import { runPaymentTransaction, fulfillPaymentEnrollment } from './payment.service'
import { randomInt } from 'node:crypto'

const couponEligible = (coupon: CouponPublicPayload, courseId: string, now: Date) =>
  coupon.active &&
  (!coupon.startDate || coupon.startDate <= now) &&
  (!coupon.endDate || coupon.endDate >= now) &&
  (coupon.limit === null || coupon.used < coupon.limit) &&
  (!coupon.courses.length || coupon.courses.some((c) => c.courseId === courseId))

// Explicit opt-in: existing createOrderService/HTTP contracts keep manual transfer defaults.
// userId must be supplied by the authenticated application caller, never a request-body identity.
export const createSepayOrderService = async (userId: string, input: CreateOrderInput) => {
  userId = normalizeUUID(userId, 'userId')
  const parsed = createOrderInputSchema.parse(input)
  const result = await runPaymentTransaction(async (tx) => {
    await repo.lockPaymentKey(`purchase:${userId}:${parsed.courseId}`, tx)
    const buyer = await repo.findPaymentBuyer(userId, tx)
    if (!buyer || buyer.status !== 'ACTIVE') throw new Error('Invalid user')
    const course = await findCourseById(parsed.courseId, tx)
    if (!course || course.isDestroyed || course.status !== 'APPROVED') throw new Error('Course unavailable')
    if (course.authorId === userId) throw new Error('You cannot buy your own course')
    const enrollment = await findEnrollmentByUserAndCourse(userId, parsed.courseId, tx)
    if (enrollment && enrollment.status !== 'CANCELED') throw new Error('You already enrolled in this course')
    const now = new Date()
    const orders = await repo.findPurchaseOrders(userId, parsed.courseId, tx)
    if (orders.some((o) => o.status === 'COMPLETED')) throw new Error('You already enrolled in this course')
    const pending = orders.find(
      (o) => o.status === 'PENDING' && (o.paymentMethod !== 'SEPAY_BANK_TRANSFER' || !o.expiresAt || o.expiresAt > now)
    )
    if (pending) {
      if (pending.paymentMethod !== 'SEPAY_BANK_TRANSFER')
        throw new Error('You already have a pending order for this course')
      const order = await repo.findPaymentOrderById(pending.id, tx)
      if (!order) throw new Error('Order unavailable')
      return { order, reused: true }
    }
    const coupon = parsed.couponCode ? await findCouponWithCoursesByCode(parsed.couponCode, tx) : null
    if (parsed.couponCode && (!coupon || !couponEligible(coupon, parsed.courseId, now)))
      throw new Error('Coupon unavailable')
    const breakdown = calculateCheckoutMonetaryBreakdown({
      coursePrice: course.price,
      coupon: coupon ? { type: coupon.type, value: coupon.value } : null
    })
    const amount = breakdown.grossAmount
    const discount = breakdown.discountAmount
    const total = breakdown.finalTotal
    // Free checkout works without any bank/secret configuration.
    const config = total.gt(0) ? getSepayConfig() : null
    const paymentCode = config ? await generateUniquePaymentCode(config.paymentCodePrefix, tx) : null
    const order = await repo.createPaymentOrder(
      {
        userId,
        courseId: parsed.courseId,
        amount,
        discount,
        total,
        couponId: coupon?.id,
        // Preserve the legacy business-code format, with secure randomness for new opt-in orders only.
        code: `DH-${randomInt(0, 10000000).toString().padStart(7, '0')}`,
        status: total.isZero() ? 'COMPLETED' : 'PENDING',
        paymentMethod: total.isZero() ? 'FREE' : 'SEPAY_BANK_TRANSFER',
        paymentCode,
        createdAt: now,
        expiresAt: config ? new Date(now.getTime() + config.expiryMinutes * 60000) : null
      },
      tx
    )
    if (total.isZero()) {
      if (coupon && (await repo.consumePaymentCoupon(coupon.id, now, parsed.courseId, tx)).count !== 1)
        throw new Error('Coupon unavailable')
      await fulfillPaymentEnrollment(order, tx)
    }
    await createNotification(
      {
        senderId: userId,
        receiverId: course.authorId,
        type: ENotificationType.ORDER,
        message: `Học viên vừa đăng ký khóa học "${course.title}"`,
        relatedId: order.id
      },
      tx
    )
    return { order, reused: false }
  })
  const order = result.order
  const payment =
    order.paymentCode && order.expiresAt
      ? buildVietQRPaymentInfo(getSepayConfig(), {
          paymentCode: order.paymentCode,
          expiresAt: order.expiresAt,
          total: order.total
        })
      : null
  return {
    order: withCompatId(
      orderPublicSchema.parse({
        ...order,
        amount: Number(order.amount),
        discount: Number(order.discount),
        total: Number(order.total)
      })
    ),
    payment,
    reused: result.reused
  }
}
