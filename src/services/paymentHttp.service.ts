import { ZodError } from 'zod'
import { CommissionValidationError } from '~/models/commission.model'
import { createOrderInputSchema } from '~/models/order.model'
import {
  paymentStatusResponseSchema,
  PaymentStatusResponse,
  paymentInstructionsResponseSchema
} from '~/models/payment.model'
import { findEnrollmentByUserAndCourse } from '~/repositories/enrollment.repository'
import * as repo from '~/repositories/payment.repository'
import { isValidUUID, normalizeUUID } from '~/utils/uuid'
import {
  authenticateSepayApiKeyPayment,
  AuthenticatedSepayPayment,
  getSepayConfig,
  buildVietQRPaymentInfo
} from './sepay.service'
import { ingestAuthenticatedSepayEvent, processStoredSepayEvent, runPaymentTransaction } from './payment.service'
import { createSepayOrderService } from './sepayOrder.service'
import { PrismaTransactionClient } from '~/config/prisma'
import { beginPaymentIngestionTiming, recordPaymentIngestion } from './paymentDiagnostics.service'

export const ingestSepayWebhookService = async (rawBody: Buffer, authorization: unknown): Promise<void> => {
  const startedAt = beginPaymentIngestionTiming()
  let accepted = false
  try {
    let authenticated: AuthenticatedSepayPayment
    try {
      authenticated = authenticateSepayApiKeyPayment(rawBody, authorization)
    } catch (error: unknown) {
      if (error instanceof ZodError || error instanceof SyntaxError) {
        throw Object.assign(new Error('Invalid SePay webhook payload'), { statusCode: 400 })
      }
      throw error
    }
    let deadline: NodeJS.Timeout | undefined
    try {
      await Promise.race([
        ingestAuthenticatedSepayEvent(authenticated),
        new Promise<never>((_resolve, reject) => {
          deadline = setTimeout(() => reject(new Error('Webhook persistence deadline exceeded')), 10000)
        })
      ])
      accepted = true
    } catch {
      throw Object.assign(new Error('Webhook persistence unavailable'), { statusCode: 503 })
    } finally {
      if (deadline) clearTimeout(deadline)
    }
  } finally {
    recordPaymentIngestion(startedAt, accepted ? 'accepted' : 'failed')
  }
}

export const requireActivePaymentAdmin = async (actorId: string, tx: PrismaTransactionClient): Promise<void> => {
  if (!isValidUUID(actorId)) throw Object.assign(new Error('Invalid user'), { statusCode: 401 })
  const actor = await repo.findPaymentBuyer(normalizeUUID(actorId), tx)
  if (!actor || actor.status !== 'ACTIVE' || actor.role !== 'ADMIN') {
    throw Object.assign(new Error('Forbidden'), { statusCode: 403 })
  }
}

export const createPaymentCheckoutService = async (userId: string, input: unknown) => {
  if (!isValidUUID(userId)) throw Object.assign(new Error('Invalid user'), { statusCode: 401 })
  const parsed = createOrderInputSchema.strict().safeParse(input)
  if (!parsed.success) throw Object.assign(new Error('Invalid checkout payload'), { statusCode: 400 })
  try {
    return await createSepayOrderService(userId, parsed.data)
  } catch (error: unknown) {
    // Existing core domain errors become HTTP errors here; database/configuration
    // failures never send raw provider, SQL, Zod or environment details to callers.
    const domainStatuses: Readonly<Record<string, number>> = {
      'Invalid user': 401,
      'Course unavailable': 404,
      'You cannot buy your own course': 400,
      'You already enrolled in this course': 409,
      'You already have a pending order for this course': 409,
      'Coupon unavailable': 400,
      'SePay requires whole VND amounts': 400
    }
    if (error instanceof Error && domainStatuses[error.message]) {
      throw Object.assign(new Error(error.message), { statusCode: domainStatuses[error.message] })
    }
    if (error instanceof CommissionValidationError) {
      throw Object.assign(new Error('SePay requires whole VND amounts'), { statusCode: 400 })
    }
    throw Object.assign(new Error('Checkout temporarily unavailable'), { statusCode: 503 })
  }
}

const readAuthorizedPaymentStatus = async (
  actorId: string,
  orderId: string,
  tx: PrismaTransactionClient
): Promise<PaymentStatusResponse> => {
  if (!isValidUUID(actorId)) throw Object.assign(new Error('Invalid user'), { statusCode: 401 })
  actorId = normalizeUUID(actorId)
  orderId = normalizeUUID(orderId, 'Order ID')
  const actor = await repo.findPaymentBuyer(actorId, tx)
  if (!actor || actor.status !== 'ACTIVE') throw Object.assign(new Error('Invalid user'), { statusCode: 401 })
  const order = await repo.findPaymentStatusOrder(orderId, tx)
  if (!order) throw Object.assign(new Error('Order not found'), { statusCode: 404 })
  if (order.userId !== actorId && actor.role !== 'ADMIN')
    throw Object.assign(new Error('Forbidden'), { statusCode: 403 })
  const enrollment = order.courseId ? await findEnrollmentByUserAndCourse(order.userId, order.courseId, tx) : null
  const paymentState =
    order.status === 'COMPLETED'
      ? 'completed'
      : order.status === 'REJECTED'
        ? 'rejected'
        : order.paymentTransactions.length
          ? 'manual_review'
          : order.paymentMethod === 'SEPAY_BANK_TRANSFER' && order.expiresAt && order.expiresAt <= new Date()
            ? 'expired'
            : 'pending'
  return paymentStatusResponseSchema.parse({
    orderId: order.id,
    status: order.status,
    paymentMethod: order.paymentMethod,
    paymentCode: order.paymentCode,
    paidAt: order.paidAt,
    expiresAt: order.expiresAt,
    paymentState,
    courseAccessGranted:
      enrollment?.status === 'ACTIVE' &&
      !!order.course &&
      !order.course.isDestroyed &&
      order.course.status === 'APPROVED'
  })
}

export const getPaymentStatusService = async (actorId: string, orderId: string): Promise<PaymentStatusResponse> =>
  runPaymentTransaction((tx) => readAuthorizedPaymentStatus(actorId, orderId, tx))

export const getPaymentInstructionsService = async (actorId: string, orderId: string) =>
  runPaymentTransaction(async (tx) => {
    // Authorize before reading recipient configuration or returning an Order summary.
    const status = await readAuthorizedPaymentStatus(actorId, orderId, tx)
    const order = await repo.findPaymentOrderById(status.orderId, tx)
    if (!order) throw Object.assign(new Error('Order not found'), { statusCode: 404 })
    const eligible =
      status.paymentState === 'pending' &&
      order.status === 'PENDING' &&
      order.paymentMethod === 'SEPAY_BANK_TRANSFER' &&
      order.total.gt(0) &&
      !!order.paymentCode &&
      !!order.expiresAt &&
      order.expiresAt > new Date() &&
      !!order.course &&
      !order.course.isDestroyed &&
      order.course.status === 'APPROVED'
    let payment = null
    if (eligible && order.paymentCode && order.expiresAt) {
      try {
        payment = buildVietQRPaymentInfo(getSepayConfig(), {
          paymentCode: order.paymentCode,
          total: order.total,
          expiresAt: order.expiresAt
        })
      } catch {
        throw Object.assign(new Error('Payment instructions unavailable'), { statusCode: 503 })
      }
    }
    return paymentInstructionsResponseSchema.parse({
      status,
      order: {
        id: order.id,
        code: order.code,
        courseId: order.courseId,
        amount: Number(order.amount),
        discount: Number(order.discount),
        total: Number(order.total),
        course: order.course ? { title: order.course.title, slug: order.course.slug, image: order.course.image } : null
      },
      payment
    })
  })

// Privileged maintenance primitive, not an HTTP endpoint. A persisted ADMIN actor
// must authorize every extra attempt. Keep attemptCount monotonic for fencing.
export const retryFailedSepayEventAsAdmin = async (actorId: string, providerTransactionId: bigint) => {
  actorId = normalizeUUID(actorId)
  const budget = await runPaymentTransaction(async (tx) => {
    await requireActivePaymentAdmin(actorId, tx)
    const event = await repo.findWebhookEvent(providerTransactionId, tx)
    if (!event || event.status !== 'FAILED')
      throw Object.assign(new Error('Failed event not found'), { statusCode: 409 })
    const changed = await repo.makeFailedWebhookRetryDue(event.id, event.attemptCount, new Date(), tx)
    if (changed.count !== 1) throw Object.assign(new Error('Event claim changed'), { statusCode: 409 })
    return event.attemptCount + 1
  })
  return processStoredSepayEvent(providerTransactionId, budget)
}
