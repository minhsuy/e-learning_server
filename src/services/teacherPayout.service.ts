import { ETeacherPayoutStatus, Prisma } from '@prisma/client'
import { randomBytes } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { prisma, PrismaTransactionClient } from '~/config/prisma'
import {
  ApproveTeacherPayoutInput,
  COMMISSION_CURRENCY_VND,
  CancelTeacherPayoutInput,
  CommissionConflictError,
  CommissionDomainError,
  CommissionForbiddenError,
  CommissionIntegrityError,
  CommissionNotFoundError,
  CommissionValidationError,
  MarkTeacherPayoutPaidInput,
  PAYOUT_MAX_AMOUNT_VND,
  PAYOUT_MIN_AMOUNT_VND,
  RejectTeacherPayoutInput,
  RequestTeacherPayoutInput,
  TeacherPayoutSerialized,
  approveTeacherPayoutInputSchema,
  cancelTeacherPayoutInputSchema,
  markTeacherPayoutPaidInputSchema,
  rejectTeacherPayoutInputSchema,
  requestTeacherPayoutInputSchema
} from '~/models/commission.model'
import { appendTeacherLedgerEntry, getDbAuthoritativeTimestamp } from '~/repositories/commission.repository'
import {
  TeacherPayoutPayload,
  createTeacherPayout,
  findTeacherPayoutById,
  findTeacherPayoutByNormalizedPaymentReference,
  lockTeacherPayoutForUpdate,
  lockTeacherWalletExclusive,
  updateTeacherPayoutByIdTx
} from '~/repositories/teacherPayout.repository'
import { emitCommissionDiagnostic } from '~/services/commissionDiagnostics.service'
import { getTeacherWalletBalanceTx } from '~/services/teacherWallet.service'
import { notifyAdminsNewPayoutRequest } from '~/services/telegramPayoutNotification.service'
import { formatWholeVndString, parseWholeVndBigInt, wholeVndBigIntToDecimal } from '~/utils/commissionMoney'
import { mapPrismaError } from '~/utils/prismaError'
import { normalizeUUID } from '~/utils/uuid'

/**
 * TMDEMY — ATOMIC TEACHER PAYOUT ENGINE (STEP 10.1)
 *
 * Pure transactional payout services (no public HTTP routes mounted yet — deferred to STEP 10.2).
 *
 * Concurrency Rule (Documented):
 * - Teachers may hold multiple concurrent active payouts ONLY up to their authoritative
 *   ledger-derived `availableBalance`.
 * - Every payout request acquires a per-teacher PostgreSQL `SERIALIZABLE` transaction +
 *   `pg_advisory_xact_lock(hashtextextended('teacher-wallet:' || teacherId, 0))` and
 *   derives `availableBalance` inside the lock.
 * - Retries deterministically on PostgreSQL serialization conflicts (`40001`, `40P01`, `P2034`)
 *   so concurrent double-withdrawal attempts re-evaluate against the latest committed ledger
 *   and fail cleanly with `400 CommissionValidationError('INSUFFICIENT_AVAILABLE_BALANCE')`.
 * - Backed by Migration #21 DB-level BEFORE INSERT overdraft check & DEFERRABLE INITIALLY DEFERRED
 *   payout <-> ledger integrity triggers.
 */

const MAX_PAYOUT_TX_RETRIES = 12
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export type PayoutLedgerEventKind = 'requested' | 'released' | 'paid'

export const buildPayoutLedgerIdempotencyKey = (payoutId: string, event: PayoutLedgerEventKind): string =>
  `payout:${payoutId}:${event}`

export const resolveMinPayoutVnd = (overrideMinVnd?: bigint): bigint => {
  if (overrideMinVnd !== undefined) {
    if (overrideMinVnd <= 0n || overrideMinVnd > PAYOUT_MAX_AMOUNT_VND) {
      throw new CommissionValidationError(
        'INVALID_MIN_PAYOUT_CONFIG',
        'Configured minimum payout amount must be a positive whole-VND integer'
      )
    }
    return overrideMinVnd
  }
  const envRaw = process.env.COMMISSION_MIN_PAYOUT_VND?.trim()
  if (envRaw && envRaw.length > 0) {
    const parsed = parseWholeVndBigInt(envRaw, 'COMMISSION_MIN_PAYOUT_VND')
    if (parsed <= 0n || parsed > PAYOUT_MAX_AMOUNT_VND) {
      throw new CommissionValidationError(
        'INVALID_MIN_PAYOUT_CONFIG',
        'COMMISSION_MIN_PAYOUT_VND must be between 1 and 9999999999 VND'
      )
    }
    return parsed
  }
  return PAYOUT_MIN_AMOUNT_VND
}

const generatePayoutCode = (now: Date): string => {
  const yyyy = now.getUTCFullYear()
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(now.getUTCDate()).padStart(2, '0')
  const bytes = randomBytes(6)
  let suffix = ''
  for (let i = 0; i < 6; i++) {
    suffix += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length]
  }
  return `PO-${yyyy}${mm}${dd}-${suffix}`
}

export const serializeTeacherPayout = (row: TeacherPayoutPayload): TeacherPayoutSerialized => {
  if (row.currency !== COMMISSION_CURRENCY_VND) {
    throw new CommissionIntegrityError('UNSUPPORTED_PAYOUT_CURRENCY', `Unsupported payout currency: ${row.currency}`)
  }
  return {
    id: row.id,
    code: row.code,
    teacherId: row.teacherId,
    currency: COMMISSION_CURRENCY_VND,
    amount: formatWholeVndString(row.amount, 'amount'),
    bankName: row.bankName,
    bankAccountNumber: row.bankAccountNumber,
    bankAccountHolder: row.bankAccountHolder,
    bankBranch: row.bankBranch,
    status: row.status,
    paymentReference: row.paymentReference,
    paymentProofUrl: row.paymentProofUrl,
    paidAt: row.paidAt,
    paidByAdminId: row.paidByAdminId,
    teacherNote: row.teacherNote,
    adminNote: row.adminNote,
    rejectionReason: row.rejectionReason,
    reviewedAt: row.reviewedAt,
    reviewedByAdminId: row.reviewedByAdminId,
    canceledAt: row.canceledAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  }
}

const sleepMs = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const getRawPgErrorCode = (error: Prisma.PrismaClientKnownRequestError): string | undefined => {
  const meta = error.meta as { code?: unknown } | undefined
  return typeof meta?.code === 'string' ? meta.code : undefined
}

const getRawErrorMessage = (error: unknown): string => {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    const meta = error.meta as { message?: unknown; target?: unknown } | undefined
    const metaMsg = typeof meta?.message === 'string' ? meta.message : ''
    const targetMsg = Array.isArray(meta?.target) ? meta.target.join(',') : String(meta?.target ?? '')
    return `${error.message} ${metaMsg} ${targetMsg}`
  }
  return error instanceof Error ? error.message : String(error)
}

const isRetryablePayoutTxError = (error: unknown): { retryable: boolean; code?: string } => {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return { retryable: false }
  if (error.code === 'P2034') return { retryable: true, code: error.code }
  const rawPgCode = getRawPgErrorCode(error)
  if (error.code === 'P2010' && (rawPgCode === '40001' || rawPgCode === '40P01')) {
    return { retryable: true, code: rawPgCode }
  }
  // Retry rare random payout code collision on teacher_payouts_code_key
  if (error.code === 'P2002') {
    const msg = getRawErrorMessage(error)
    if (msg.includes('teacher_payouts_code_key') || /\bcode\b/i.test(msg)) {
      return { retryable: true, code: 'P2002_CODE' }
    }
  }
  return { retryable: false }
}

const runPayoutSerializableTransaction = async <T>(
  context: { teacherId?: string; payoutId?: string },
  work: (tx: PrismaTransactionClient) => Promise<T>
): Promise<T> => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(work, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 10000,
        timeout: 20000
      })
    } catch (error: unknown) {
      if (error instanceof CommissionDomainError) {
        throw error
      }
      const retryCheck = isRetryablePayoutTxError(error)
      if (retryCheck.retryable) {
        if (attempt < MAX_PAYOUT_TX_RETRIES) {
          emitCommissionDiagnostic({
            event: 'payout_transaction_retry',
            teacherId: context.teacherId,
            payoutId: context.payoutId,
            retryAttempt: attempt + 1,
            errorCode: retryCheck.code
          })
          await sleepMs(10 + Math.min(attempt * 5, 25))
          continue
        }
        emitCommissionDiagnostic({
          event: 'payout_retry_exhausted',
          teacherId: context.teacherId,
          payoutId: context.payoutId,
          retryAttempt: attempt + 1,
          errorCode: retryCheck.code
        })
      }

      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const msg = getRawErrorMessage(error)
        if (
          msg.includes('payment_reference') ||
          msg.includes('uq_teacher_payouts_payment_reference_norm') ||
          msg.includes('teacher_payouts_payment_reference_key')
        ) {
          throw new CommissionConflictError(
            'DUPLICATE_PAYMENT_REFERENCE',
            'External bank paymentReference has already been used for another payout'
          )
        }
      }

      const mapped = mapPrismaError(error)
      if (mapped) {
        const code = mapped.errorCode ?? 'PAYOUT_DATABASE_ERROR'
        throw new CommissionIntegrityError(code, `Payout transaction database error (${code})`)
      }
      throw error
    }
  }
}

const verifyPersistedActiveTeacherTx = async (
  teacherId: string,
  tx: PrismaTransactionClient
): Promise<{ id: string; username: string; email: string }> => {
  const user = await tx.user.findUnique({
    where: { id: teacherId },
    select: { id: true, username: true, email: true, role: true, status: true }
  })
  if (!user || user.role !== 'TEACHER' || user.status !== 'ACTIVE') {
    throw new CommissionForbiddenError(
      'TEACHER_PAYOUT_FORBIDDEN',
      'Active TEACHER account is required to request or cancel payouts'
    )
  }
  return { id: user.id, username: user.username, email: user.email }
}

const verifyPersistedActiveAdminTx = async (adminId: string, tx: PrismaTransactionClient): Promise<string> => {
  const user = await tx.user.findUnique({
    where: { id: adminId },
    select: { id: true, role: true, status: true }
  })
  if (!user || user.role !== 'ADMIN' || user.status !== 'ACTIVE') {
    throw new CommissionForbiddenError(
      'ADMIN_PAYOUT_FORBIDDEN',
      'Active ADMIN account is required to review, reject, or settle teacher payouts'
    )
  }
  return user.id
}

// ==========================================
// 1. REQUEST TEACHER PAYOUT (TEACHER)
// ==========================================

export interface RequestTeacherPayoutOptions {
  minPayoutVnd?: bigint
}

export const requestTeacherPayoutService = async (
  input: RequestTeacherPayoutInput,
  options?: RequestTeacherPayoutOptions
): Promise<TeacherPayoutSerialized> => {
  const startedAt = performance.now()
  const parsed = requestTeacherPayoutInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new CommissionValidationError(
      'INVALID_PAYOUT_REQUEST',
      parsed.error.issues[0]?.message ?? 'Invalid payout request payload'
    )
  }

  const teacherId = normalizeUUID(parsed.data.teacherId, 'teacherId')
  const amountBigInt = parseWholeVndBigInt(parsed.data.amount, 'amount')
  const minPayoutVnd = resolveMinPayoutVnd(options?.minPayoutVnd)

  if (amountBigInt <= 0n) {
    throw new CommissionValidationError('INVALID_PAYOUT_AMOUNT', 'Payout amount must be a positive whole-VND integer')
  }
  if (amountBigInt < minPayoutVnd) {
    throw new CommissionValidationError(
      'PAYOUT_AMOUNT_BELOW_MINIMUM',
      `Payout amount must be at least ${minPayoutVnd.toString(10)} VND`
    )
  }
  if (amountBigInt > PAYOUT_MAX_AMOUNT_VND) {
    throw new CommissionValidationError(
      'PAYOUT_AMOUNT_EXCEEDS_MAXIMUM',
      `Payout amount cannot exceed ${PAYOUT_MAX_AMOUNT_VND.toString(10)} VND`
    )
  }

  const bankName = parsed.data.bankName.trim()
  const bankAccountNumber = parsed.data.bankAccountNumber.trim()
  const bankAccountHolder = parsed.data.bankAccountHolder.trim()
  const bankBranch = parsed.data.bankBranch ? parsed.data.bankBranch.trim() || null : null
  const teacherNote = parsed.data.teacherNote ? parsed.data.teacherNote.trim() || null : null

  const { payout: created, teacher } = await runPayoutSerializableTransaction({ teacherId }, async (tx) => {
    // 1. Serialize per-teacher wallet balance checks & reservations
    await lockTeacherWalletExclusive(teacherId, tx)

    // 2. Verify persisted ACTIVE TEACHER
    const verifiedTeacher = await verifyPersistedActiveTeacherTx(teacherId, tx)

    // 3. Derive authoritative ledger balance inside the lock
    const wallet = await getTeacherWalletBalanceTx(teacherId, tx)
    const availableBalance = parseWholeVndBigInt(wallet.availableBalance, 'availableBalance')

    if (amountBigInt > availableBalance) {
      throw new CommissionValidationError(
        'INSUFFICIENT_AVAILABLE_BALANCE',
        `Requested payout (${amountBigInt.toString(10)} VND) exceeds available balance (${availableBalance.toString(10)} VND)`
      )
    }

    // 4. Insert TeacherPayout + atomic PAYOUT_REQUESTED ledger entry
    const now = await getDbAuthoritativeTimestamp(tx)
    const code = generatePayoutCode(now)

    const payout = await createTeacherPayout(
      {
        code,
        teacherId,
        currency: COMMISSION_CURRENCY_VND,
        amount: amountBigInt,
        bankName,
        bankAccountNumber,
        bankAccountHolder,
        bankBranch,
        status: ETeacherPayoutStatus.REQUESTED,
        teacherNote,
        createdAt: now,
        updatedAt: now
      },
      tx
    )

    await appendTeacherLedgerEntry(
      {
        teacherId,
        earningId: null,
        payoutId: payout.id,
        entryType: 'PAYOUT_REQUESTED',
        currency: COMMISSION_CURRENCY_VND,
        pendingDelta: wholeVndBigIntToDecimal(0n),
        availableDelta: wholeVndBigIntToDecimal(-amountBigInt),
        reservedDelta: wholeVndBigIntToDecimal(amountBigInt),
        paidOutDelta: wholeVndBigIntToDecimal(0n),
        idempotencyKey: buildPayoutLedgerIdempotencyKey(payout.id, 'requested'),
        reason: `Payout requested (${payout.code})`,
        createdById: teacherId,
        createdAt: now
      },
      tx
    )

    return { payout, teacher: verifiedTeacher }
  })

  emitCommissionDiagnostic({
    event: 'payout_requested',
    payoutId: created.id,
    teacherId: created.teacherId,
    outcome: 'REQUESTED',
    durationMs: performance.now() - startedAt
  })

  const serialized = serializeTeacherPayout(created)

  // Strictly post-commit, non-blocking, fail-open real-time Telegram alert to linked ACTIVE admins
  void notifyAdminsNewPayoutRequest({
    payoutId: serialized.id,
    code: serialized.code,
    amount: serialized.amount,
    currency: serialized.currency,
    bankName: serialized.bankName,
    bankAccountNumber: serialized.bankAccountNumber,
    bankAccountHolder: serialized.bankAccountHolder,
    teacherNote: serialized.teacherNote,
    createdAt: serialized.createdAt,
    teacher
  })

  return serialized
}

// ==========================================
// 2. CANCEL TEACHER PAYOUT (TEACHER — REQUESTED ONLY)
// ==========================================

export const cancelTeacherPayoutService = async (input: CancelTeacherPayoutInput): Promise<TeacherPayoutSerialized> => {
  const startedAt = performance.now()
  const parsed = cancelTeacherPayoutInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new CommissionValidationError(
      'INVALID_PAYOUT_CANCEL_INPUT',
      parsed.error.issues[0]?.message ?? 'Invalid cancel payout input'
    )
  }

  const payoutId = normalizeUUID(parsed.data.payoutId, 'payoutId')
  const teacherId = normalizeUUID(parsed.data.teacherId, 'teacherId')

  const updated = await runPayoutSerializableTransaction({ teacherId, payoutId }, async (tx) => {
    await verifyPersistedActiveTeacherTx(teacherId, tx)

    const initial = await findTeacherPayoutById(payoutId, tx)
    if (!initial) {
      throw new CommissionNotFoundError('PAYOUT_NOT_FOUND', 'Teacher payout not found')
    }
    if (initial.teacherId !== teacherId) {
      throw new CommissionForbiddenError('PAYOUT_ACCESS_FORBIDDEN', 'You do not have permission to cancel this payout')
    }

    // Acquire canonical lock ordering: per-teacher wallet lock -> payout row FOR UPDATE
    await lockTeacherWalletExclusive(teacherId, tx)
    const locked = await lockTeacherPayoutForUpdate(payoutId, tx)
    if (!locked) {
      throw new CommissionNotFoundError('PAYOUT_NOT_FOUND', 'Teacher payout not found')
    }

    const current = await findTeacherPayoutById(payoutId, tx)
    if (!current) {
      throw new CommissionNotFoundError('PAYOUT_NOT_FOUND', 'Teacher payout not found')
    }

    if (current.status !== ETeacherPayoutStatus.REQUESTED) {
      throw new CommissionConflictError(
        'PAYOUT_CANNOT_BE_CANCELED',
        `Payout in status ${current.status} cannot be canceled; only REQUESTED payouts can be canceled`
      )
    }

    const now = await getDbAuthoritativeTimestamp(tx)
    const canceled = await updateTeacherPayoutByIdTx(
      payoutId,
      {
        status: ETeacherPayoutStatus.CANCELED,
        canceledAt: now
      },
      tx
    )

    await appendTeacherLedgerEntry(
      {
        teacherId: current.teacherId,
        earningId: null,
        payoutId: current.id,
        entryType: 'PAYOUT_RELEASED',
        currency: COMMISSION_CURRENCY_VND,
        pendingDelta: wholeVndBigIntToDecimal(0n),
        availableDelta: wholeVndBigIntToDecimal(current.amount),
        reservedDelta: wholeVndBigIntToDecimal(-current.amount),
        paidOutDelta: wholeVndBigIntToDecimal(0n),
        idempotencyKey: buildPayoutLedgerIdempotencyKey(current.id, 'released'),
        reason: `Payout canceled by teacher (${current.code})`,
        createdById: teacherId,
        createdAt: now
      },
      tx
    )

    return canceled
  })

  emitCommissionDiagnostic({
    event: 'payout_canceled',
    payoutId: updated.id,
    teacherId: updated.teacherId,
    outcome: 'CANCELED',
    durationMs: performance.now() - startedAt
  })

  return serializeTeacherPayout(updated)
}

// ==========================================
// 3. APPROVE TEACHER PAYOUT (ADMIN — OPTIONAL PRE-TRANSFER REVIEW)
// ==========================================

export const approveTeacherPayoutService = async (
  input: ApproveTeacherPayoutInput
): Promise<TeacherPayoutSerialized> => {
  const startedAt = performance.now()
  const parsed = approveTeacherPayoutInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new CommissionValidationError(
      'INVALID_PAYOUT_APPROVE_INPUT',
      parsed.error.issues[0]?.message ?? 'Invalid approve payout input'
    )
  }

  const payoutId = normalizeUUID(parsed.data.payoutId, 'payoutId')
  const adminId = normalizeUUID(parsed.data.adminId, 'adminId')
  const adminNote = parsed.data.adminNote ? parsed.data.adminNote.trim() || null : null

  const updated = await runPayoutSerializableTransaction({ payoutId }, async (tx) => {
    await verifyPersistedActiveAdminTx(adminId, tx)

    const initial = await findTeacherPayoutById(payoutId, tx)
    if (!initial) {
      throw new CommissionNotFoundError('PAYOUT_NOT_FOUND', 'Teacher payout not found')
    }

    await lockTeacherWalletExclusive(initial.teacherId, tx)
    const locked = await lockTeacherPayoutForUpdate(payoutId, tx)
    if (!locked) {
      throw new CommissionNotFoundError('PAYOUT_NOT_FOUND', 'Teacher payout not found')
    }

    const current = await findTeacherPayoutById(payoutId, tx)
    if (!current) {
      throw new CommissionNotFoundError('PAYOUT_NOT_FOUND', 'Teacher payout not found')
    }

    if (current.status !== ETeacherPayoutStatus.REQUESTED) {
      throw new CommissionConflictError(
        'PAYOUT_CANNOT_BE_APPROVED',
        `Payout in status ${current.status} cannot be approved; only REQUESTED payouts can be approved`
      )
    }

    const now = await getDbAuthoritativeTimestamp(tx)
    return updateTeacherPayoutByIdTx(
      payoutId,
      {
        status: ETeacherPayoutStatus.APPROVED,
        adminNote: adminNote ?? current.adminNote,
        reviewedAt: now,
        reviewedByAdminId: adminId
      },
      tx
    )
  })

  emitCommissionDiagnostic({
    event: 'payout_approved',
    payoutId: updated.id,
    teacherId: updated.teacherId,
    outcome: 'APPROVED',
    durationMs: performance.now() - startedAt
  })

  return serializeTeacherPayout(updated)
}

// ==========================================
// 4. REJECT TEACHER PAYOUT (ADMIN — REQUESTED | APPROVED -> REJECTED)
// ==========================================

export const rejectTeacherPayoutService = async (input: RejectTeacherPayoutInput): Promise<TeacherPayoutSerialized> => {
  const startedAt = performance.now()
  const parsed = rejectTeacherPayoutInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new CommissionValidationError(
      'INVALID_PAYOUT_REJECT_INPUT',
      parsed.error.issues[0]?.message ?? 'Invalid reject payout input'
    )
  }

  const payoutId = normalizeUUID(parsed.data.payoutId, 'payoutId')
  const adminId = normalizeUUID(parsed.data.adminId, 'adminId')
  const rejectionReason = parsed.data.rejectionReason.trim()
  const adminNote = parsed.data.adminNote ? parsed.data.adminNote.trim() || null : null

  const updated = await runPayoutSerializableTransaction({ payoutId }, async (tx) => {
    await verifyPersistedActiveAdminTx(adminId, tx)

    const initial = await findTeacherPayoutById(payoutId, tx)
    if (!initial) {
      throw new CommissionNotFoundError('PAYOUT_NOT_FOUND', 'Teacher payout not found')
    }

    await lockTeacherWalletExclusive(initial.teacherId, tx)
    const locked = await lockTeacherPayoutForUpdate(payoutId, tx)
    if (!locked) {
      throw new CommissionNotFoundError('PAYOUT_NOT_FOUND', 'Teacher payout not found')
    }

    const current = await findTeacherPayoutById(payoutId, tx)
    if (!current) {
      throw new CommissionNotFoundError('PAYOUT_NOT_FOUND', 'Teacher payout not found')
    }

    if (current.status !== ETeacherPayoutStatus.REQUESTED && current.status !== ETeacherPayoutStatus.APPROVED) {
      throw new CommissionConflictError(
        'PAYOUT_CANNOT_BE_REJECTED',
        `Payout in status ${current.status} cannot be rejected`
      )
    }

    const now = await getDbAuthoritativeTimestamp(tx)
    const rejected = await updateTeacherPayoutByIdTx(
      payoutId,
      {
        status: ETeacherPayoutStatus.REJECTED,
        rejectionReason,
        adminNote: adminNote ?? current.adminNote,
        reviewedAt: now,
        reviewedByAdminId: adminId
      },
      tx
    )

    await appendTeacherLedgerEntry(
      {
        teacherId: current.teacherId,
        earningId: null,
        payoutId: current.id,
        entryType: 'PAYOUT_RELEASED',
        currency: COMMISSION_CURRENCY_VND,
        pendingDelta: wholeVndBigIntToDecimal(0n),
        availableDelta: wholeVndBigIntToDecimal(current.amount),
        reservedDelta: wholeVndBigIntToDecimal(-current.amount),
        paidOutDelta: wholeVndBigIntToDecimal(0n),
        idempotencyKey: buildPayoutLedgerIdempotencyKey(current.id, 'released'),
        reason: `Payout rejected by admin (${current.code}): ${rejectionReason}`,
        createdById: adminId,
        createdAt: now
      },
      tx
    )

    return rejected
  })

  emitCommissionDiagnostic({
    event: 'payout_rejected',
    payoutId: updated.id,
    teacherId: updated.teacherId,
    outcome: 'REJECTED',
    durationMs: performance.now() - startedAt
  })

  return serializeTeacherPayout(updated)
}

// ==========================================
// 5. MARK TEACHER PAYOUT PAID (ADMIN — REQUESTED | APPROVED -> PAID)
// ==========================================

export const markTeacherPayoutPaidService = async (
  input: MarkTeacherPayoutPaidInput
): Promise<TeacherPayoutSerialized> => {
  const startedAt = performance.now()
  const parsed = markTeacherPayoutPaidInputSchema.safeParse(input)
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]
    const isRefMissing = firstIssue?.path.includes('paymentReference')
    throw new CommissionValidationError(
      isRefMissing ? 'PAYMENT_REFERENCE_REQUIRED' : 'INVALID_PAYOUT_SETTLEMENT_INPUT',
      firstIssue?.message ?? 'Invalid payout settlement input'
    )
  }

  const payoutId = normalizeUUID(parsed.data.payoutId, 'payoutId')
  const adminId = normalizeUUID(parsed.data.adminId, 'adminId')
  const paymentReference = parsed.data.paymentReference.trim()
  const paymentProofUrl = parsed.data.paymentProofUrl ? parsed.data.paymentProofUrl.trim() || null : null
  const adminNote = parsed.data.adminNote ? parsed.data.adminNote.trim() || null : null

  const updated = await runPayoutSerializableTransaction({ payoutId }, async (tx) => {
    await verifyPersistedActiveAdminTx(adminId, tx)

    const initial = await findTeacherPayoutById(payoutId, tx)
    if (!initial) {
      throw new CommissionNotFoundError('PAYOUT_NOT_FOUND', 'Teacher payout not found')
    }

    await lockTeacherWalletExclusive(initial.teacherId, tx)
    const locked = await lockTeacherPayoutForUpdate(payoutId, tx)
    if (!locked) {
      throw new CommissionNotFoundError('PAYOUT_NOT_FOUND', 'Teacher payout not found')
    }

    const current = await findTeacherPayoutById(payoutId, tx)
    if (!current) {
      throw new CommissionNotFoundError('PAYOUT_NOT_FOUND', 'Teacher payout not found')
    }

    if (current.status !== ETeacherPayoutStatus.REQUESTED && current.status !== ETeacherPayoutStatus.APPROVED) {
      throw new CommissionConflictError(
        'PAYOUT_CANNOT_BE_MARKED_PAID',
        `Payout in status ${current.status} cannot be marked PAID`
      )
    }

    const existingRef = await findTeacherPayoutByNormalizedPaymentReference(paymentReference, tx)
    if (existingRef && existingRef.id !== payoutId) {
      throw new CommissionConflictError(
        'DUPLICATE_PAYMENT_REFERENCE',
        `External bank paymentReference "${paymentReference}" is already assigned to payout ${existingRef.code}`
      )
    }

    const now = await getDbAuthoritativeTimestamp(tx)
    const paid = await updateTeacherPayoutByIdTx(
      payoutId,
      {
        status: ETeacherPayoutStatus.PAID,
        paymentReference,
        paymentProofUrl,
        paidAt: now,
        paidByAdminId: adminId,
        adminNote: adminNote ?? current.adminNote,
        reviewedAt: current.reviewedAt ?? now,
        reviewedByAdminId: current.reviewedByAdminId ?? adminId
      },
      tx
    )

    await appendTeacherLedgerEntry(
      {
        teacherId: current.teacherId,
        earningId: null,
        payoutId: current.id,
        entryType: 'PAYOUT_PAID',
        currency: COMMISSION_CURRENCY_VND,
        pendingDelta: wholeVndBigIntToDecimal(0n),
        availableDelta: wholeVndBigIntToDecimal(0n),
        reservedDelta: wholeVndBigIntToDecimal(-current.amount),
        paidOutDelta: wholeVndBigIntToDecimal(current.amount),
        idempotencyKey: buildPayoutLedgerIdempotencyKey(current.id, 'paid'),
        reason: `Payout settled via external bank transfer (${current.code})`,
        createdById: adminId,
        createdAt: now
      },
      tx
    )

    return paid
  })

  emitCommissionDiagnostic({
    event: 'payout_paid',
    payoutId: updated.id,
    teacherId: updated.teacherId,
    outcome: 'PAID',
    durationMs: performance.now() - startedAt
  })

  return serializeTeacherPayout(updated)
}
