import { ETeacherPayoutStatus, Prisma } from '@prisma/client'
import { prisma, PrismaTransactionClient } from '~/config/prisma'
import {
  AdminApprovePayoutBody,
  AdminMarkPayoutPaidBody,
  AdminPayoutsListQuery,
  AdminRejectPayoutBody,
  COMMISSION_CURRENCY_VND,
  CommissionForbiddenError,
  CommissionNotFoundError,
  CommissionValidationError,
  CreateTeacherPayoutBody,
  PAYOUT_MAX_AMOUNT_VND,
  TeacherPayoutSerialized,
  TeacherPayoutsListQuery
} from '~/models/commission.model'
import {
  TeacherPayoutDetailPayload,
  TeacherPayoutListItemPayload,
  aggregatePlatformPayoutTotals,
  aggregateTeacherPayoutSummary,
  findTeacherPayoutDetailById,
  queryTeacherPayoutsPaginated
} from '~/repositories/teacherPayout.repository'
import {
  approveTeacherPayoutService,
  cancelTeacherPayoutService,
  markTeacherPayoutPaidService,
  rejectTeacherPayoutService,
  requestTeacherPayoutService,
  resolveMinPayoutVnd
} from '~/services/teacherPayout.service'
import { getPlatformTeacherLiabilitiesTx, getTeacherWalletBalanceTx } from '~/services/teacherWallet.service'
import { formatSignedVndDeltaString, formatWholeVndString } from '~/utils/commissionMoney'
import { parseDateStringToUtc } from '~/utils/dateAnalytics'
import { normalizeUUID } from '~/utils/uuid'

/**
 * TMDEMY — TEACHER & ADMIN PAYOUT HTTP API ORCHESTRATION SERVICE (STEP 10.2)
 *
 * Security & Financial Guarantees:
 * - Persisted PostgreSQL role & status verification on every Teacher (`TEACHER` + `ACTIVE`)
 *   and Admin (`ADMIN` + `ACTIVE`) route.
 * - Multi-aggregate GET endpoints execute inside a single `RepeatableRead` `READ ONLY`
 *   transaction so wallet balances and payout counts reflect one exact `asOf` instant.
 * - All monetary amounts and ledger deltas are serialized as canonical whole-VND decimal strings.
 * - Mutations delegate directly to the STEP 10.1 Atomic Payout Engine (`teacherPayout.service.ts`).
 */

const MAX_RANGE_DAYS = 1826

const runReadOnlySnapshot = async <T>(work: (tx: PrismaTransactionClient) => Promise<T>): Promise<T> =>
  prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`
      return work(tx)
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      maxWait: 10000,
      timeout: 20000
    }
  )

const verifyPersistedActiveTeacherTx = async (actorUserId: string, tx: PrismaTransactionClient): Promise<string> => {
  const id = normalizeUUID(actorUserId, 'actorUserId')
  const user = await tx.user.findUnique({
    where: { id },
    select: { id: true, role: true, status: true }
  })
  if (!user || user.role !== 'TEACHER' || user.status !== 'ACTIVE') {
    throw new CommissionForbiddenError(
      'TEACHER_PAYOUT_FORBIDDEN',
      'Active TEACHER account is required to access teacher payouts'
    )
  }
  return user.id
}

const verifyPersistedActiveAdminTx = async (actorUserId: string, tx: PrismaTransactionClient): Promise<string> => {
  const id = normalizeUUID(actorUserId, 'actorUserId')
  const user = await tx.user.findUnique({
    where: { id },
    select: { id: true, role: true, status: true }
  })
  if (!user || user.role !== 'ADMIN' || user.status !== 'ACTIVE') {
    throw new CommissionForbiddenError(
      'ADMIN_PAYOUT_FORBIDDEN',
      'Active ADMIN account is required to access admin payout management'
    )
  }
  return user.id
}

const parseHalfOpenFilterDateRange = (params: {
  from?: string
  to?: string
  timezone: 'Asia/Ho_Chi_Minh' | 'UTC'
}): { fromDate?: Date; toDate?: Date } => {
  const parseBound = (raw: string, isEnd: boolean): Date => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      return parseDateStringToUtc(raw, params.timezone, isEnd)
    }
    return new Date(raw)
  }

  const fromDate = params.from ? parseBound(params.from, false) : undefined
  const toDate = params.to ? parseBound(params.to, true) : undefined

  if (fromDate && Number.isNaN(fromDate.getTime())) {
    throw new CommissionValidationError('INVALID_FROM_DATE', 'Invalid from date')
  }
  if (toDate && Number.isNaN(toDate.getTime())) {
    throw new CommissionValidationError('INVALID_TO_DATE', 'Invalid to date')
  }
  if (fromDate && toDate) {
    if (fromDate.getTime() >= toDate.getTime()) {
      throw new CommissionValidationError('INVALID_DATE_RANGE', 'from date must precede to date')
    }
    const spanDays = (toDate.getTime() - fromDate.getTime()) / 86_400_000
    if (spanDays > MAX_RANGE_DAYS) {
      throw new CommissionValidationError('DATE_RANGE_TOO_LARGE', `Date range cannot exceed ${MAX_RANGE_DAYS} days`)
    }
  }
  return { fromDate, toDate }
}

const serializePayoutCoreDto = (row: TeacherPayoutSerialized) => ({
  id: row.id,
  code: row.code,
  teacherId: row.teacherId,
  currency: COMMISSION_CURRENCY_VND,
  amount: row.amount,
  bankName: row.bankName,
  bankAccountNumber: row.bankAccountNumber,
  bankAccountHolder: row.bankAccountHolder,
  bankBranch: row.bankBranch,
  status: row.status.toLowerCase(),
  paymentReference: row.paymentReference,
  paymentProofUrl: row.paymentProofUrl,
  paidAt: row.paidAt ? row.paidAt.toISOString() : null,
  paidByAdminId: row.paidByAdminId,
  teacherNote: row.teacherNote,
  adminNote: row.adminNote,
  rejectionReason: row.rejectionReason,
  reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
  reviewedByAdminId: row.reviewedByAdminId,
  canceledAt: row.canceledAt ? row.canceledAt.toISOString() : null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString()
})

const serializePayoutListItemDto = (row: TeacherPayoutListItemPayload, includeTeacher: boolean) => ({
  id: row.id,
  code: row.code,
  ...(includeTeacher
    ? {
        teacherId: row.teacherId,
        teacher: row.teacher
          ? {
              id: row.teacher.id,
              username: row.teacher.username,
              email: row.teacher.email,
              status: row.teacher.status
            }
          : null
      }
    : {}),
  currency: COMMISSION_CURRENCY_VND,
  amount: formatWholeVndString(row.amount, 'amount'),
  bankName: row.bankName,
  bankAccountNumber: row.bankAccountNumber,
  bankAccountHolder: row.bankAccountHolder,
  bankBranch: row.bankBranch,
  status: row.status.toLowerCase(),
  paymentReference: row.paymentReference,
  paymentProofUrl: row.paymentProofUrl,
  paidAt: row.paidAt ? row.paidAt.toISOString() : null,
  paidByAdminId: row.paidByAdminId,
  teacherNote: row.teacherNote,
  adminNote: row.adminNote,
  rejectionReason: row.rejectionReason,
  reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
  reviewedByAdminId: row.reviewedByAdminId,
  canceledAt: row.canceledAt ? row.canceledAt.toISOString() : null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString()
})

const serializePayoutLedgerEntries = (entries: TeacherPayoutDetailPayload['ledgerEntries']) =>
  entries.map((entry) => ({
    id: entry.id,
    entryType: entry.entryType.toLowerCase(),
    payoutId: entry.payoutId,
    teacherId: entry.teacherId,
    currency: COMMISSION_CURRENCY_VND,
    pendingDelta: formatSignedVndDeltaString(entry.pendingDelta, 'pendingDelta'),
    availableDelta: formatSignedVndDeltaString(entry.availableDelta, 'availableDelta'),
    reservedDelta: formatSignedVndDeltaString(entry.reservedDelta, 'reservedDelta'),
    paidOutDelta: formatSignedVndDeltaString(entry.paidOutDelta, 'paidOutDelta'),
    reason: entry.reason,
    createdAt: entry.createdAt.toISOString()
  }))

// ==========================================
// A. TEACHER PAYOUT API SERVICES (1–5)
// ==========================================

export const getTeacherPayoutSummaryApiService = async (actorUserId: string) =>
  runReadOnlySnapshot(async (tx) => {
    const teacherId = await verifyPersistedActiveTeacherTx(actorUserId, tx)
    const [wallet, payoutAgg] = await Promise.all([
      getTeacherWalletBalanceTx(teacherId, tx),
      aggregateTeacherPayoutSummary(teacherId, tx)
    ])
    const minPayoutVnd = resolveMinPayoutVnd()

    return {
      currency: COMMISSION_CURRENCY_VND,
      balanceAsOf: wallet.asOf,
      availableBalance: wallet.availableBalance,
      reservedBalance: wallet.reservedBalance,
      paidOutBalance: wallet.paidOutBalance,
      pendingBalance: wallet.pendingBalance,
      minPayoutAmountVnd: formatWholeVndString(minPayoutVnd, 'minPayoutAmountVnd'),
      maxPayoutAmountVnd: formatWholeVndString(PAYOUT_MAX_AMOUNT_VND, 'maxPayoutAmountVnd'),
      payoutCounts: {
        requested: payoutAgg.requestedCount,
        approved: payoutAgg.approvedCount,
        paid: payoutAgg.paidCount,
        rejected: payoutAgg.rejectedCount,
        canceled: payoutAgg.canceledCount,
        total: payoutAgg.totalCount
      }
    }
  })

export const getTeacherPayoutsListApiService = async (actorUserId: string, query: TeacherPayoutsListQuery) =>
  runReadOnlySnapshot(async (tx) => {
    const teacherId = await verifyPersistedActiveTeacherTx(actorUserId, tx)
    const { fromDate, toDate } = parseHalfOpenFilterDateRange({
      from: query.from,
      to: query.to,
      timezone: query.timezone
    })

    const skip = (query.page - 1) * query.limit
    const { items, total } = await queryTeacherPayoutsPaginated(
      {
        teacherId,
        status: query.status ? (query.status.toUpperCase() as ETeacherPayoutStatus) : undefined,
        from: fromDate,
        to: toDate,
        skip,
        take: query.limit
      },
      tx
    )

    return {
      payouts: items.map((row) => serializePayoutListItemDto(row, false)),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit)
      }
    }
  })

export const createTeacherPayoutApiService = async (actorUserId: string, body: CreateTeacherPayoutBody) => {
  const created = await requestTeacherPayoutService({
    teacherId: actorUserId,
    amount: body.amount,
    bankName: body.bankName,
    bankAccountNumber: body.bankAccountNumber,
    bankAccountHolder: body.bankAccountHolder,
    bankBranch: body.bankBranch ?? null,
    teacherNote: body.teacherNote ?? null
  })

  return {
    payout: serializePayoutCoreDto(created)
  }
}

export const getTeacherPayoutDetailApiService = async (actorUserId: string, payoutIdInput: string) =>
  runReadOnlySnapshot(async (tx) => {
    const teacherId = await verifyPersistedActiveTeacherTx(actorUserId, tx)
    const payoutId = normalizeUUID(payoutIdInput, 'id')
    const detail = await findTeacherPayoutDetailById(payoutId, tx)
    if (!detail) {
      throw new CommissionNotFoundError('PAYOUT_NOT_FOUND', 'Teacher payout not found')
    }
    if (detail.teacherId !== teacherId) {
      throw new CommissionForbiddenError('PAYOUT_ACCESS_FORBIDDEN', 'You do not have permission to view this payout')
    }

    return {
      payout: serializePayoutListItemDto(detail, false),
      ledgerEntries: serializePayoutLedgerEntries(detail.ledgerEntries)
    }
  })

export const cancelTeacherPayoutApiService = async (actorUserId: string, payoutIdInput: string) => {
  const canceled = await cancelTeacherPayoutService({
    payoutId: payoutIdInput,
    teacherId: actorUserId
  })

  return {
    payout: serializePayoutCoreDto(canceled)
  }
}

// ==========================================
// B. ADMIN PAYOUT MANAGEMENT API SERVICES (6–11)
// ==========================================

export const getAdminPayoutSummaryApiService = async (actorUserId: string) =>
  runReadOnlySnapshot(async (tx) => {
    await verifyPersistedActiveAdminTx(actorUserId, tx)
    const [liabilities, payoutAgg] = await Promise.all([
      getPlatformTeacherLiabilitiesTx(tx),
      aggregatePlatformPayoutTotals(tx)
    ])

    return {
      currency: COMMISSION_CURRENCY_VND,
      asOf: liabilities.asOf,
      totalReservedLiability: liabilities.reservedBalance,
      totalPaidOutDisbursed: liabilities.paidOutBalance,
      availableUnclaimedLiability: liabilities.availableBalance,
      pendingHoldLiability: liabilities.pendingBalance,
      countsByStatus: {
        requested: payoutAgg.requestedCount,
        approved: payoutAgg.approvedCount,
        paid: payoutAgg.paidCount,
        rejected: payoutAgg.rejectedCount,
        canceled: payoutAgg.canceledCount,
        total: payoutAgg.totalCount
      }
    }
  })

export const getAdminPayoutsListApiService = async (actorUserId: string, query: AdminPayoutsListQuery) =>
  runReadOnlySnapshot(async (tx) => {
    await verifyPersistedActiveAdminTx(actorUserId, tx)
    const { fromDate, toDate } = parseHalfOpenFilterDateRange({
      from: query.from,
      to: query.to,
      timezone: query.timezone
    })

    const skip = (query.page - 1) * query.limit
    const { items, total } = await queryTeacherPayoutsPaginated(
      {
        teacherId: query.teacherId,
        status: query.status ? (query.status.toUpperCase() as ETeacherPayoutStatus) : undefined,
        code: query.code,
        from: fromDate,
        to: toDate,
        skip,
        take: query.limit
      },
      tx
    )

    return {
      payouts: items.map((row) => serializePayoutListItemDto(row, true)),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit)
      }
    }
  })

export const getAdminPayoutDetailApiService = async (actorUserId: string, payoutIdInput: string) =>
  runReadOnlySnapshot(async (tx) => {
    await verifyPersistedActiveAdminTx(actorUserId, tx)
    const payoutId = normalizeUUID(payoutIdInput, 'id')
    const detail = await findTeacherPayoutDetailById(payoutId, tx)
    if (!detail) {
      throw new CommissionNotFoundError('PAYOUT_NOT_FOUND', 'Teacher payout not found')
    }

    return {
      payout: serializePayoutListItemDto(detail, true),
      teacher: detail.teacher,
      reviewedByAdmin: detail.reviewedByAdmin,
      paidByAdmin: detail.paidByAdmin,
      ledgerEntries: serializePayoutLedgerEntries(detail.ledgerEntries)
    }
  })

export const approveAdminPayoutApiService = async (
  actorUserId: string,
  payoutIdInput: string,
  body: AdminApprovePayoutBody
) => {
  const approved = await approveTeacherPayoutService({
    payoutId: payoutIdInput,
    adminId: actorUserId,
    adminNote: body.adminNote ?? null
  })

  return {
    payout: serializePayoutCoreDto(approved)
  }
}

export const rejectAdminPayoutApiService = async (
  actorUserId: string,
  payoutIdInput: string,
  body: AdminRejectPayoutBody
) => {
  const rejected = await rejectTeacherPayoutService({
    payoutId: payoutIdInput,
    adminId: actorUserId,
    rejectionReason: body.rejectionReason,
    adminNote: body.adminNote ?? null
  })

  return {
    payout: serializePayoutCoreDto(rejected)
  }
}

export const markAdminPayoutPaidApiService = async (
  actorUserId: string,
  payoutIdInput: string,
  body: AdminMarkPayoutPaidBody
) => {
  const paid = await markTeacherPayoutPaidService({
    payoutId: payoutIdInput,
    adminId: actorUserId,
    paymentReference: body.paymentReference,
    paymentProofUrl: body.paymentProofUrl ?? null,
    adminNote: body.adminNote ?? null
  })

  return {
    payout: serializePayoutCoreDto(paid)
  }
}
