import { Prisma, EPaymentTransactionStatus, EEnrollmentStatus, ENotificationType } from '@prisma/client'
import { performance } from 'node:perf_hooks'
import { isDeepStrictEqual } from 'node:util'
import { sepayWebhookIncomingPayloadSchema } from '~/models/payment.model'
import {
  CommissionConfigurationError,
  CommissionDomainError,
  CommissionIntegrityError
} from '~/models/commission.model'
import { prisma, PrismaTransactionClient } from '~/config/prisma'
import * as paymentRepo from '~/repositories/payment.repository'
import * as commissionRepo from '~/repositories/commission.repository'
import { findEnrollmentByUserAndCourse, upsertEnrollment } from '~/repositories/enrollment.repository'
import { incrementCourseSoldCount } from '~/repositories/course.repository'
import { createNotification } from '~/repositories/notification.repository'
import { findCourseGroupConversation, createConversationWithParticipants } from '~/repositories/conversation.repository'
import { addParticipant } from '~/repositories/conversationParticipant.repository'
import { mapPrismaError } from '~/utils/prismaError'
import { AuthenticatedSepayPayment, getSepayConfig, readAuthenticatedSepayPayment } from './sepay.service'
import {
  CommissionRecognitionResult,
  CommissionRecognitionTestHooks,
  recognizeOrderCommissionTx
} from './commissionRecognition.service'
import { emitCommissionDiagnostic } from './commissionDiagnostics.service'

let activeTestRecognitionHooks: CommissionRecognitionTestHooks | undefined

/**
 * Test-only in-process fault injection helper for isolated rollback verification.
 * Strictly ignored when NODE_ENV !== 'test'. Never exposed over HTTP.
 */
export const setCommissionRecognitionTestHooksForTests = (hooks?: CommissionRecognitionTestHooks): void => {
  if (process.env.NODE_ENV !== 'test') return
  activeTestRecognitionHooks = hooks
}

const getRawPgErrorCode = (error: Prisma.PrismaClientKnownRequestError): string | undefined => {
  const meta = error.meta as { code?: unknown } | undefined
  return typeof meta?.code === 'string' ? meta.code : undefined
}

const isRetryablePaymentTxError = (error: unknown): { retryable: boolean; code?: string } => {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return { retryable: false }
  if (error.code === 'P2034' || error.code === 'P2002') {
    return { retryable: true, code: error.code }
  }
  // Prisma wraps PostgreSQL SQLSTATE 40001 (serialization_failure) or 40P01 (deadlock_detected)
  // from $queryRaw as P2010 + meta.code
  const rawPgCode = getRawPgErrorCode(error)
  if (error.code === 'P2010' && (rawPgCode === '40001' || rawPgCode === '40P01')) {
    return { retryable: true, code: rawPgCode }
  }
  return { retryable: false }
}

export const runPaymentTransaction = async <T>(work: (tx: PrismaTransactionClient) => Promise<T>): Promise<T> => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(work, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 10000,
        timeout: 20000
      })
    } catch (error: unknown) {
      // Never swallow typed Commission domain errors into generic Prisma mapping or futile retries
      if (error instanceof CommissionDomainError) {
        throw error
      }
      // A unique or serialization race aborts PostgreSQL's transaction: retry the WHOLE unit, never query an aborted tx.
      const retryCheck = isRetryablePaymentTxError(error)
      if (retryCheck.retryable) {
        if (attempt < 4) {
          emitCommissionDiagnostic({
            event: 'settlement_transaction_retry',
            retryAttempt: attempt + 1,
            errorCode: retryCheck.code
          })
          continue
        }
        emitCommissionDiagnostic({
          event: 'settlement_retry_exhausted',
          retryAttempt: attempt + 1,
          errorCode: retryCheck.code
        })
      }
      const mapped = mapPrismaError(error)
      if (mapped)
        throw Object.assign(new Error('Payment database operation failed'), {
          statusCode: mapped.statusCode,
          code: mapped.errorCode
        })
      throw error
    }
  }
}

// Called only once per completion, inside its SQL transaction. All durable effects roll back together.
export const fulfillPaymentEnrollment = async (order: paymentRepo.PaymentOrder, tx: PrismaTransactionClient) => {
  if (!order.courseId || !order.course) throw new Error('Course unavailable')
  await upsertEnrollment(order.userId, order.courseId, { status: EEnrollmentStatus.ACTIVE }, tx)
  await incrementCourseSoldCount(order.courseId, 1, tx)
  await paymentRepo.lockPaymentKey(`payment-chat:${order.courseId}`, tx)
  const conversation = await findCourseGroupConversation(order.courseId, tx)
  if (conversation) await addParticipant(conversation.id, order.userId, tx)
  else
    await createConversationWithParticipants(
      { courseId: order.courseId, isGroup: true, name: `Q&A - ${order.course.title}` },
      [order.userId, order.course.authorId],
      tx
    )
  await createNotification(
    {
      receiverId: order.userId,
      type: ENotificationType.ORDER,
      message: `Đơn hàng "${order.code}" của bạn đã được hoàn tất !`,
      relatedId: order.id
    },
    tx
  )
}

export const processSepayPayment = async (
  authenticated: AuthenticatedSepayPayment,
  inboxClaim?: Pick<paymentRepo.PaymentWebhookPayload, 'id' | 'attemptCount'>
) => {
  return processAuthenticatedPaymentData(readAuthenticatedSepayPayment(authenticated), inboxClaim)
}

const processAuthenticatedPaymentData = async (
  { payload, rawPayload }: ReturnType<typeof readAuthenticatedSepayPayment>,
  inboxClaim?: Pick<paymentRepo.PaymentWebhookPayload, 'id' | 'attemptCount'>
) => {
  const config = getSepayConfig()
  const startedAt = performance.now()
  let committedOrderId: string | undefined
  let committedPaymentTxId: string | undefined

  try {
    const txOutcome = await runPaymentTransaction(async (tx) => {
      await paymentRepo.lockPaymentKey(`sepay-transaction:${payload.id}`, tx)
      if (inboxClaim) {
        const event = await paymentRepo.findWebhookEvent(BigInt(payload.id), tx)
        if (
          !event ||
          event.id !== inboxClaim.id ||
          event.status !== 'PROCESSING' ||
          event.attemptCount !== inboxClaim.attemptCount
        )
          throw new Error('Webhook processing claim lost')
        if (!isDeepStrictEqual(event.payload, rawPayload)) throw new Error('Webhook payload conflict')
      }
      const finishInbox = async () => {
        if (inboxClaim) {
          const result = await paymentRepo.updateWebhookProcessing(
            inboxClaim.id,
            inboxClaim.attemptCount,
            { status: 'PROCESSED', processedAt: new Date(), nextRetryAt: null, lastError: null },
            tx
          )
          if (result.count !== 1) throw new Error('Webhook processing claim lost')
        }
      }
      const existing = await paymentRepo.findPaymentTransaction(BigInt(payload.id), tx)
      if (existing && existing.status !== 'RECEIVED') {
        await finishInbox()
        return { transaction: existing, duplicate: true, commission: null as CommissionRecognitionResult | null }
      }
      const paymentCode = payload.code?.trim().toUpperCase() || null
      let order = paymentCode ? await paymentRepo.findOrderByPaymentCode(paymentCode, tx) : null
      if (order?.courseId) {
        await paymentRepo.lockPaymentKey(`purchase:${order.userId}:${order.courseId}`, tx)
        order = await paymentRepo.findOrderByPaymentCode(paymentCode!, tx)
      }

      // Lock Course row FOR SHARE and acquire authoritative Commission coordination lock
      // BEFORE capturing the single canonical settlement timestamp `now` (`settledAt`).
      // If a concurrent policy/activation change committed after our SERIALIZABLE snapshot
      // started, `lockAndReadCommissionConfigVersion` deterministically raises SQLSTATE 40001
      // and `runPaymentTransaction` retries with a fresh post-commit snapshot.
      let lockedCourse: commissionRepo.LockedCourseForSettlement | null = null
      let commissionCoordinationHeld = false
      let now = new Date()

      if (
        payload.transferType === 'in' &&
        payload.accountNumber === config.bankAccount &&
        (!payload.subAccount || payload.subAccount === config.bankAccount) &&
        order &&
        order.paymentMethod === 'SEPAY_BANK_TRANSFER' &&
        order.status === 'PENDING'
      ) {
        if (order.courseId) {
          lockedCourse = await commissionRepo.lockCourseForCommissionSettlement(order.courseId, tx)
        }
        await commissionRepo.lockAndReadCommissionConfigVersion(tx)
        commissionCoordinationHeld = true
        now = await commissionRepo.getDbAuthoritativeTimestamp(tx)
      }

      let status: EPaymentTransactionStatus = 'PENDING_MANUAL_REVIEW'
      let reason = 'UNKNOWN_PAYMENT_CODE'
      if (payload.transferType !== 'in') {
        status = 'IGNORED'
        reason = 'OUTGOING_TRANSFER'
      } else if (
        payload.accountNumber !== config.bankAccount ||
        (payload.subAccount && payload.subAccount !== config.bankAccount)
      ) {
        status = 'IGNORED'
        reason = 'UNTRUSTED_ACCOUNT'
      } else if (order) {
        if (order.paymentMethod !== 'SEPAY_BANK_TRANSFER') reason = 'WRONG_PAYMENT_METHOD'
        else if (order.status !== 'PENDING') reason = 'ORDER_NOT_PENDING'
        else if (!order.expiresAt || order.expiresAt <= now) reason = 'ORDER_EXPIRED'
        else if (!order.total.eq(payload.transferAmount))
          reason = payload.transferAmount < Number(order.total) ? 'UNDERPAYMENT' : 'OVERPAYMENT'
        else if (order.total.lte(0)) reason = 'NON_PAYABLE_ORDER'
        else if (!order.couponId && order.discount.gt(0)) reason = 'COUPON_REFERENCE_LOST'
        else if (
          !order.courseId ||
          !order.course ||
          (lockedCourse
            ? lockedCourse.isDestroyed || lockedCourse.status !== 'approved'
            : order.course.isDestroyed || order.course.status !== 'APPROVED')
        )
          reason = 'COURSE_UNAVAILABLE'
        else {
          const enrollment = await findEnrollmentByUserAndCourse(order.userId, order.courseId, tx)
          if (enrollment && enrollment.status !== 'CANCELED') reason = 'ALREADY_ENROLLED'
          else {
            // Coupon conditions are checked atomically against its current row; unpaid orders reserve nothing.
            const coupon = order.couponId
              ? await paymentRepo.consumePaymentCoupon(order.couponId, now, order.courseId, tx)
              : null
            if (order.couponId && coupon?.count !== 1) reason = 'COUPON_UNAVAILABLE'
            else {
              const transitioned = await paymentRepo.completePaymentOrder(order.id, now, tx)
              if (transitioned.count !== 1) throw new Error('Order completion conflict')
              await fulfillPaymentEnrollment(order, tx)
              status = 'SUCCESS'
              reason = 'FULFILLED'
            }
          }
        }
      }
      // Dates from SePay are local Vietnam wall-clock values, not machine-local dates.
      const date = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(payload.transactionDate)
        ? new Date(payload.transactionDate.replace(' ', 'T') + '+07:00')
        : null
      if (existing) {
        // Never let a different payload reuse a pre-existing RECEIVED financial record.
        if (
          existing.accountNumber !== payload.accountNumber ||
          !existing.transferAmount.eq(payload.transferAmount) ||
          existing.paymentCode !== paymentCode ||
          existing.transferType !== payload.transferType ||
          (existing.orderId !== null && existing.orderId !== order?.id)
        ) {
          throw new Error('SePay transaction payload conflict')
        }
        const updated = await paymentRepo.updatePaymentTransactionStatus(
          existing.id,
          status,
          reason,
          order?.id ?? null,
          now,
          tx
        )
        if (updated.count !== 1) throw new Error('Payment transaction transition conflict')
      }
      const transaction = existing
        ? await paymentRepo.findPaymentTransaction(BigInt(payload.id), tx)
        : await paymentRepo.createPaymentTransaction(
            {
              sepayTransactionId: BigInt(payload.id),
              orderId: order?.id ?? null,
              gateway: payload.gateway,
              transactionDate: date && Number.isFinite(date.getTime()) ? date : null,
              accountNumber: payload.accountNumber,
              subAccount: payload.subAccount,
              transferType: payload.transferType,
              transferAmount: new Prisma.Decimal(payload.transferAmount),
              accumulated: new Prisma.Decimal(payload.accumulated),
              paymentCode,
              content: payload.content,
              referenceCode: payload.referenceCode,
              description: payload.description,
              status,
              notes: reason,
              rawPayload,
              processedAt: now
            },
            tx
          )

      // STEP 09.2: Invoke atomic same-transaction Commission Recognition ONLY on newly completed SePay SUCCESS
      let commission: CommissionRecognitionResult | null = null
      if (status === 'SUCCESS' && order && transaction) {
        committedOrderId = order.id
        committedPaymentTxId = transaction.id
        commission = await recognizeOrderCommissionTx({
          orderId: order.id,
          paymentTransactionId: transaction.id,
          settledAt: now,
          tx,
          skipCoordinationLock: commissionCoordinationHeld,
          __testHooks: process.env.NODE_ENV === 'test' ? activeTestRecognitionHooks : undefined
        })
      }

      await finishInbox()
      return { transaction, duplicate: false, commission }
    })

    // Emit structured commission diagnostics strictly POST-COMMIT so rolled-back attempts never log false success
    if (txOutcome.commission) {
      const durationMs = performance.now() - startedAt
      if (txOutcome.commission.status === 'RECOGNIZED') {
        emitCommissionDiagnostic({
          event: 'commission_recognized',
          orderId: committedOrderId,
          paymentTransactionId: committedPaymentTxId,
          earningId: txOutcome.commission.earningId,
          policyVersion: txOutcome.commission.policyVersion,
          outcome: txOutcome.commission.earningStatus,
          durationMs
        })
      } else if (txOutcome.commission.status === 'ALREADY_RECOGNIZED') {
        emitCommissionDiagnostic({
          event: 'commission_already_recognized',
          orderId: committedOrderId,
          paymentTransactionId: committedPaymentTxId,
          earningId: txOutcome.commission.earningId,
          policyVersion: txOutcome.commission.policyVersion,
          durationMs
        })
      } else if (
        txOutcome.commission.reason === 'FEATURE_DISABLED' ||
        txOutcome.commission.reason === 'BEFORE_ACTIVATION'
      ) {
        emitCommissionDiagnostic({
          event: 'commission_feature_disabled',
          orderId: committedOrderId,
          paymentTransactionId: committedPaymentTxId,
          reason: txOutcome.commission.reason,
          durationMs
        })
      } else {
        emitCommissionDiagnostic({
          event: 'commission_skipped',
          orderId: committedOrderId,
          paymentTransactionId: committedPaymentTxId,
          reason: txOutcome.commission.reason,
          durationMs
        })
      }
    }

    return { transaction: txOutcome.transaction, duplicate: txOutcome.duplicate }
  } catch (error: unknown) {
    if (error instanceof CommissionConfigurationError) {
      emitCommissionDiagnostic({
        event: 'commission_configuration_error',
        orderId: committedOrderId,
        paymentTransactionId: committedPaymentTxId,
        errorCode: error.code
      })
    } else if (error instanceof CommissionIntegrityError) {
      const isLedger = error.code.includes('LEDGER')
      emitCommissionDiagnostic({
        event: isLedger ? 'commission_ledger_integrity_failed' : 'commission_snapshot_validation_failed',
        orderId: committedOrderId,
        paymentTransactionId: committedPaymentTxId,
        errorCode: error.code
      })
    }
    throw error
  }
}

export const ingestAuthenticatedSepayEvent = async (authenticated: AuthenticatedSepayPayment) => {
  const { payload, rawPayload } = readAuthenticatedSepayPayment(authenticated)
  return runPaymentTransaction(async (tx) => {
    const existing = await paymentRepo.findWebhookEvent(BigInt(payload.id), tx)
    if (existing) return existing
    return paymentRepo.createWebhookEvent({ providerTransactionId: BigInt(payload.id), payload: rawPayload }, tx)
  })
}

// A single invocation primitive, not a worker or scheduler. PROCESSING leases expire after two minutes.
export const processAuthenticatedSepayEvent = async (authenticated: AuthenticatedSepayPayment) => {
  const event = await ingestAuthenticatedSepayEvent(authenticated)
  return processStoredSepayEvent(event.providerTransactionId)
}

// Durable retry entry point: the authenticated-ingestion database row is the trust
// boundary. No caller-supplied transaction object is accepted here.
export const processStoredSepayEvent = async (providerTransactionId: bigint, maxAttempts = 8) => {
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) throw new Error('Invalid processing attempt budget')
  const event = await paymentRepo.findWebhookEvent(providerTransactionId)
  if (!event) throw new Error('Webhook event unavailable')
  const now = new Date()
  const current = await runPaymentTransaction(async (tx) => {
    const claimed = await paymentRepo.claimWebhookEvent(
      event.id,
      now,
      new Date(now.getTime() - 120000),
      tx,
      maxAttempts
    )
    if (claimed.count !== 1) return null
    return paymentRepo.findWebhookEvent(event.providerTransactionId, tx)
  })
  if (!current) return { claimed: false }
  try {
    const payload = sepayWebhookIncomingPayloadSchema.parse(current.payload)
    if (BigInt(payload.id) !== providerTransactionId) throw new Error('Webhook transaction identity conflict')
    const rawPayload: Prisma.InputJsonObject = JSON.parse(JSON.stringify(current.payload))
    const result = await processAuthenticatedPaymentData({ payload, rawPayload }, current)
    return { claimed: true, ...result }
  } catch (error: unknown) {
    // Do not persist raw Prisma errors, credentials, payloads or provider secrets.
    const exhausted = current.attemptCount >= maxAttempts
    let lastError = exhausted
      ? 'Payment processing attempts exhausted; authorized review required'
      : 'Payment processing failed; safe to retry'
    if (error instanceof CommissionConfigurationError) {
      lastError = exhausted
        ? 'Commission configuration review required; processing attempts exhausted'
        : 'Commission configuration unavailable; safe to retry'
    } else if (error instanceof CommissionIntegrityError) {
      lastError = exhausted
        ? 'Commission integrity review required; processing attempts exhausted'
        : 'Commission integrity validation failed; safe to retry'
    }
    await paymentRepo.updateWebhookProcessing(current.id, current.attemptCount, {
      status: 'FAILED',
      lastError,
      nextRetryAt: exhausted
        ? null
        : new Date(Date.now() + Math.min(3600000, 1000 * 2 ** Math.min(current.attemptCount, 12)))
    })
    throw error
  }
}
