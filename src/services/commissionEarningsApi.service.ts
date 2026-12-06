import { ETeacherLedgerEntryType, Prisma } from '@prisma/client'
import { prisma, PrismaTransactionClient } from '~/config/prisma'
import {
  AdminCreateCommissionPolicyBody,
  AdminEarningsListQuery,
  AdminEarningsStatsQuery,
  AdminReconciliationQuery,
  AdminSetCommissionActivationBody,
  COMMISSION_CURRENCY_VND,
  CommissionForbiddenError,
  CommissionNotFoundError,
  CommissionValidationError,
  TeacherEarningsListQuery,
  TeacherEarningsStatsQuery,
  TeacherTransactionsQuery
} from '~/models/commission.model'
import {
  CommissionPolicyPayload,
  aggregateEarningsForStatistics,
  findActiveCommissionPolicy,
  findCurrentActivationWindow,
  findTeacherEarningDetailById,
  listActivationWindows,
  listCommissionPolicies,
  queryTeacherEarningsPaginated
} from '~/repositories/commission.repository'
import {
  replaceCommissionPolicyService,
  setCommissionActivationStateService
} from '~/services/commissionConfig.service'
import { runCommissionReconciliationService } from '~/services/commissionReconciliation.service'
import { queryTeacherLedgerEntriesTx } from '~/services/teacherLedger.service'
import { getPlatformTeacherLiabilitiesTx, getTeacherWalletBalanceTx } from '~/services/teacherWallet.service'
import { formatWholeVndString } from '~/utils/commissionMoney'
import { formatDateInTimezone, parseDateStringToUtc, resolveAnalyticsDateRange } from '~/utils/dateAnalytics'
import { normalizeUUID } from '~/utils/uuid'

/**
 * TMDEMY — TEACHER & ADMIN COMMISSION/EARNINGS HTTP API ORCHESTRATION SERVICE (STEP 09.4)
 *
 * Security & Financial Guarantees:
 * - Every Teacher API verifies persisted ACTIVE TEACHER User in PostgreSQL (403 on INACTIVE/wrong role).
 * - Every Admin API verifies persisted ACTIVE ADMIN User in PostgreSQL (403 on INACTIVE/wrong role).
 * - All multi-aggregate reads execute inside a single PostgreSQL RepeatableRead READ ONLY transaction.
 * - Zero writes on GET endpoints (never triggers lazy holding-period release).
 * - All monetary values are serialized as exact whole-VND canonical decimal strings.
 * - Never exposes buyer bank credentials, PaymentTransaction.rawPayload, or referenceCode.
 */

const MAX_RANGE_DAYS = 1826
const MAX_RECONCILIATION_DAYS = 31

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

// ==========================================
// 1. PERSISTED DB ROLE & STATUS VERIFICATION
// ==========================================

const verifyPersistedActiveTeacherTx = async (actorUserId: string, tx: PrismaTransactionClient): Promise<string> => {
  const id = normalizeUUID(actorUserId, 'actorUserId')
  const user = await tx.user.findUnique({
    where: { id },
    select: { id: true, role: true, status: true }
  })
  if (!user || user.role !== 'TEACHER' || user.status !== 'ACTIVE') {
    throw new CommissionForbiddenError(
      'TEACHER_ACCESS_FORBIDDEN',
      'Active TEACHER account is required to access teacher earnings'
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
      'ADMIN_ACCESS_FORBIDDEN',
      'Active ADMIN account is required to access admin commission and earnings resources'
    )
  }
  return user.id
}

// ==========================================
// 2. DATE RANGE & TIMELINE SERIALIZATION HELPERS
// ==========================================

const parseHalfOpenFilterDateRange = (params: {
  from?: string
  to?: string
  timezone: 'Asia/Ho_Chi_Minh' | 'UTC'
  maxDays?: number
}): { fromDate?: Date; toDate?: Date } => {
  const maxDays = params.maxDays ?? MAX_RANGE_DAYS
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
    if (spanDays > maxDays) {
      throw new CommissionValidationError('DATE_RANGE_TOO_LARGE', `Date range cannot exceed ${maxDays} days`)
    }
  }
  return { fromDate, toDate }
}

const zeroFillEarningsTimeline = (
  startDate: Date | undefined,
  endDate: Date | undefined,
  granularity: 'day' | 'month',
  timezone: 'Asia/Ho_Chi_Minh' | 'UTC',
  rows: Array<{ date: string; teacherEarnings: string; platformShare: string; earningCount: number }>
): Array<{ date: string; teacherEarnings: string; platformShare: string; earningCount: number }> => {
  const normalizedRows = rows.map((r) => ({
    date: r.date,
    teacherEarnings: formatWholeVndString(r.teacherEarnings, 'teacherEarnings'),
    platformShare: formatWholeVndString(r.platformShare, 'platformShare'),
    earningCount: r.earningCount
  }))

  if (!startDate || !endDate) {
    return normalizedRows
  }

  const rowMap = new Map(normalizedRows.map((r) => [r.date, r]))
  const filled: Array<{ date: string; teacherEarnings: string; platformShare: string; earningCount: number }> = []

  if (granularity === 'month') {
    const startStr = formatDateInTimezone(startDate, timezone, 'YYYY-MM')
    const endStr = formatDateInTimezone(new Date(endDate.getTime() - 1), timezone, 'YYYY-MM')
    const [sYear, sMonth] = startStr.split('-').map(Number)
    const [eYear, eMonth] = endStr.split('-').map(Number)
    let curYear = sYear
    let curMonth = sMonth
    let guard = 0
    while ((curYear < eYear || (curYear === eYear && curMonth <= eMonth)) && guard < 120) {
      guard++
      const key = `${curYear}-${String(curMonth).padStart(2, '0')}`
      const hit = rowMap.get(key)
      filled.push(hit ?? { date: key, teacherEarnings: '0', platformShare: '0', earningCount: 0 })
      curMonth++
      if (curMonth > 12) {
        curMonth = 1
        curYear++
      }
    }
  } else {
    const startStr = formatDateInTimezone(startDate, timezone, 'YYYY-MM-DD')
    const endStr = formatDateInTimezone(new Date(endDate.getTime() - 1), timezone, 'YYYY-MM-DD')
    const [sY, sM, sD] = startStr.split('-').map(Number)
    const [eY, eM, eD] = endStr.split('-').map(Number)
    const cur = new Date(Date.UTC(sY, sM - 1, sD))
    const endLimit = new Date(Date.UTC(eY, eM - 1, eD))
    let guard = 0
    while (cur <= endLimit && guard < 2000) {
      guard++
      const key = `${cur.getUTCFullYear()}-${String(cur.getUTCMonth() + 1).padStart(2, '0')}-${String(cur.getUTCDate()).padStart(2, '0')}`
      const hit = rowMap.get(key)
      filled.push(hit ?? { date: key, teacherEarnings: '0', platformShare: '0', earningCount: 0 })
      cur.setUTCDate(cur.getUTCDate() + 1)
    }
  }

  return filled
}

const serializePolicySummary = (pol: CommissionPolicyPayload | null) =>
  pol
    ? {
        id: pol.id,
        version: pol.version,
        name: pol.name,
        teacherRateBps: pol.teacherRateBps,
        platformRateBps: pol.platformRateBps,
        holdingPeriodDays: pol.holdingPeriodDays,
        status: pol.status.toLowerCase(),
        effectiveFrom: pol.effectiveFrom.toISOString(),
        effectiveUntil: pol.effectiveUntil ? pol.effectiveUntil.toISOString() : null,
        notes: pol.notes,
        createdById: pol.createdById,
        createdAt: pol.createdAt.toISOString()
      }
    : null

const serializeEarningListItem = (
  row: Awaited<ReturnType<typeof queryTeacherEarningsPaginated>>['items'][number],
  includeTeacher: boolean
) => ({
  id: row.id,
  orderId: row.orderId,
  orderCode: row.order?.code ?? null,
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
  courseId: row.courseId,
  originalCourseId: row.originalCourseId,
  courseTitle: row.courseTitleSnapshot,
  paymentMethod: row.paymentMethodSnapshot.toLowerCase(),
  completionSource: row.completionSource.toLowerCase(),
  currency: COMMISSION_CURRENCY_VND,
  grossAmount: formatWholeVndString(row.grossAmount, 'grossAmount'),
  discountAmount: formatWholeVndString(row.discountAmount, 'discountAmount'),
  commissionBase: formatWholeVndString(row.commissionBase, 'commissionBase'),
  teacherRateBps: row.teacherRateBps,
  platformRateBps: row.platformRateBps,
  holdingPeriodDays: row.holdingPeriodDaysSnapshot,
  teacherAmount: formatWholeVndString(row.teacherAmount, 'teacherAmount'),
  platformAmount: formatWholeVndString(row.platformAmount, 'platformAmount'),
  status: row.status.toLowerCase(),
  recognizedAt: row.recognizedAt.toISOString(),
  availableAt: row.availableAt.toISOString(),
  releasedAt: row.releasedAt ? row.releasedAt.toISOString() : null
})

// ==========================================
// 3. TEACHER EARNINGS ENDPOINT SERVICES (1–5)
// ==========================================

export const getTeacherEarningsOverviewApiService = async (actorUserId: string) =>
  runReadOnlySnapshot(async (tx) => {
    const teacherId = await verifyPersistedActiveTeacherTx(actorUserId, tx)
    const [wallet, activePolicy] = await Promise.all([
      getTeacherWalletBalanceTx(teacherId, tx),
      findActiveCommissionPolicy(tx)
    ])

    return {
      currency: COMMISSION_CURRENCY_VND,
      balanceAsOf: wallet.asOf,
      activePolicy: activePolicy
        ? {
            version: activePolicy.version,
            name: activePolicy.name,
            teacherRateBps: activePolicy.teacherRateBps,
            platformRateBps: activePolicy.platformRateBps,
            holdingPeriodDays: activePolicy.holdingPeriodDays
          }
        : null,
      currentBalances: {
        lifetimeRecognized: wallet.lifetimeRecognizedEarnings,
        pendingBalance: wallet.pendingBalance,
        availableBalance: wallet.availableBalance,
        reservedBalance: wallet.reservedBalance,
        paidOutBalance: wallet.paidOutBalance
      },
      counts: {
        totalEarnings: wallet.counts.totalEarnings,
        pendingEarnings: wallet.counts.pendingEarnings,
        availableEarnings: wallet.counts.availableEarnings
      }
    }
  })

export const getTeacherEarningsListApiService = async (actorUserId: string, query: TeacherEarningsListQuery) =>
  runReadOnlySnapshot(async (tx) => {
    const teacherId = await verifyPersistedActiveTeacherTx(actorUserId, tx)
    const { fromDate, toDate } = parseHalfOpenFilterDateRange({
      from: query.from,
      to: query.to,
      timezone: query.timezone
    })

    const skip = (query.page - 1) * query.limit
    const { items, total } = await queryTeacherEarningsPaginated(
      {
        teacherId,
        courseId: query.courseId,
        status: query.status ? (query.status.toUpperCase() as 'PENDING' | 'AVAILABLE') : undefined,
        from: fromDate,
        to: toDate,
        sortBy: query.sortBy,
        order: query.order,
        skip,
        take: query.limit
      },
      tx
    )

    return {
      earnings: items.map((row) => serializeEarningListItem(row, false)),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit)
      }
    }
  })

export const getTeacherEarningDetailApiService = async (actorUserId: string, earningIdInput: string) =>
  runReadOnlySnapshot(async (tx) => {
    const teacherId = await verifyPersistedActiveTeacherTx(actorUserId, tx)
    const earningId = normalizeUUID(earningIdInput, 'id')
    const detail = await findTeacherEarningDetailById(earningId, tx)
    if (!detail) {
      throw new CommissionNotFoundError('EARNING_NOT_FOUND', 'Teacher earning not found')
    }
    if (detail.teacherId !== teacherId) {
      throw new CommissionForbiddenError('EARNING_ACCESS_FORBIDDEN', 'You do not have permission to view this earning')
    }

    return {
      earning: {
        id: detail.id,
        orderId: detail.orderId,
        orderCode: detail.order?.code ?? null,
        courseId: detail.courseId,
        originalCourseId: detail.originalCourseId,
        courseTitle: detail.courseTitleSnapshot,
        paymentMethod: detail.paymentMethodSnapshot.toLowerCase(),
        completionSource: detail.completionSource.toLowerCase(),
        currency: COMMISSION_CURRENCY_VND,
        grossAmount: formatWholeVndString(detail.grossAmount, 'grossAmount'),
        discountAmount: formatWholeVndString(detail.discountAmount, 'discountAmount'),
        commissionBase: formatWholeVndString(detail.commissionBase, 'commissionBase'),
        teacherRateBps: detail.teacherRateBps,
        platformRateBps: detail.platformRateBps,
        holdingPeriodDays: detail.holdingPeriodDaysSnapshot,
        teacherAmount: formatWholeVndString(detail.teacherAmount, 'teacherAmount'),
        platformAmount: formatWholeVndString(detail.platformAmount, 'platformAmount'),
        status: detail.status.toLowerCase(),
        recognizedAt: detail.recognizedAt.toISOString(),
        availableAt: detail.availableAt.toISOString(),
        releasedAt: detail.releasedAt ? detail.releasedAt.toISOString() : null
      },
      policy: detail.commissionPolicy,
      ledgerEntries: detail.ledgerEntries.map((entry) => ({
        id: entry.id,
        entryType: entry.entryType.toLowerCase(),
        earningId: entry.earningId,
        currency: COMMISSION_CURRENCY_VND,
        pendingDelta: entry.pendingDelta.isNegative()
          ? `-${formatWholeVndString(entry.pendingDelta.abs())}`
          : formatWholeVndString(entry.pendingDelta),
        availableDelta: entry.availableDelta.isNegative()
          ? `-${formatWholeVndString(entry.availableDelta.abs())}`
          : formatWholeVndString(entry.availableDelta),
        reservedDelta: '0',
        paidOutDelta: '0',
        reason: entry.reason,
        createdAt: entry.createdAt.toISOString()
      }))
    }
  })

export const getTeacherEarningsStatsApiService = async (actorUserId: string, query: TeacherEarningsStatsQuery) => {
  const resolved = resolveAnalyticsDateRange({
    period: query.period,
    startDate: query.startDate,
    endDate: query.endDate,
    timeBasis: 'recognizedAt',
    timezone: query.timezone
  })
  if (resolved.error) {
    throw new CommissionValidationError('INVALID_STATISTICS_DATE_RANGE', resolved.error)
  }

  return runReadOnlySnapshot(async (tx) => {
    const teacherId = await verifyPersistedActiveTeacherTx(actorUserId, tx)
    const [wallet, stats] = await Promise.all([
      getTeacherWalletBalanceTx(teacherId, tx),
      aggregateEarningsForStatistics(
        {
          teacherId,
          courseId: query.courseId,
          startDate: resolved.startDate,
          endDate: resolved.endDate,
          granularity: resolved.granularity,
          timezone: query.timezone,
          includeByCourse: true
        },
        tx
      )
    ])

    return {
      currency: COMMISSION_CURRENCY_VND,
      balanceAsOf: wallet.asOf,
      reporting: {
        dateBasis: 'recognizedAt' as const,
        timezone: query.timezone,
        startDate: resolved.startDate ? resolved.startDate.toISOString() : null,
        endDate: resolved.endDate ? resolved.endDate.toISOString() : null,
        granularity: resolved.granularity
      },
      periodSummary: {
        totalCommissionBase: formatWholeVndString(stats.periodSummary.totalCommissionBase, 'totalCommissionBase'),
        totalTeacherEarnings: formatWholeVndString(stats.periodSummary.totalTeacherEarnings, 'totalTeacherEarnings'),
        totalPlatformShare: formatWholeVndString(stats.periodSummary.totalPlatformShare, 'totalPlatformShare'),
        earningCount: stats.periodSummary.earningCount
      },
      currentBalances: {
        pendingBalance: wallet.pendingBalance,
        availableBalance: wallet.availableBalance,
        reservedBalance: wallet.reservedBalance,
        paidOutBalance: wallet.paidOutBalance
      },
      timeline: zeroFillEarningsTimeline(
        resolved.startDate,
        resolved.endDate,
        resolved.granularity,
        query.timezone,
        stats.timeline
      ),
      byCourse: stats.byCourse.map((c) => ({
        courseId: c.courseId,
        courseTitle: c.courseTitle,
        teacherEarnings: formatWholeVndString(c.teacherEarnings, 'teacherEarnings'),
        earningCount: c.earningCount
      }))
    }
  })
}

export const getTeacherTransactionsApiService = async (actorUserId: string, query: TeacherTransactionsQuery) =>
  runReadOnlySnapshot(async (tx) => {
    const teacherId = await verifyPersistedActiveTeacherTx(actorUserId, tx)
    const { fromDate, toDate } = parseHalfOpenFilterDateRange({
      from: query.from,
      to: query.to,
      timezone: query.timezone
    })

    // queryTeacherLedgerEntriesTx uses lte for `to`; subtract 1ms for exclusive half-open date-only upper bound
    const toInclusive = toDate ? new Date(toDate.getTime() - 1) : undefined

    const res = await queryTeacherLedgerEntriesTx(
      {
        teacherId,
        entryType: query.entryType ? (query.entryType.toUpperCase() as ETeacherLedgerEntryType) : undefined,
        from: fromDate,
        to: toInclusive,
        page: query.page,
        limit: query.limit
      },
      tx
    )

    return {
      transactions: res.items.map((item) => ({
        id: item.id,
        entryType: item.entryType.toLowerCase(),
        earningId: item.earningId,
        payoutId: item.payoutId,
        currency: item.currency,
        pendingDelta: item.pendingDelta,
        availableDelta: item.availableDelta,
        reservedDelta: item.reservedDelta,
        paidOutDelta: item.paidOutDelta,
        reason: item.reason,
        createdAt: item.createdAt.toISOString()
      })),
      pagination: res.pagination
    }
  })

// ==========================================
// 4. ADMIN COMMISSION & EARNINGS ENDPOINT SERVICES (6–14)
// ==========================================

export const getAdminCommissionPoliciesApiService = async (actorUserId: string) =>
  runReadOnlySnapshot(async (tx) => {
    await verifyPersistedActiveAdminTx(actorUserId, tx)
    const [activePolicy, policies] = await Promise.all([findActiveCommissionPolicy(tx), listCommissionPolicies(tx)])

    return {
      activePolicy: serializePolicySummary(activePolicy),
      policies: policies.map((p) => serializePolicySummary(p))
    }
  })

export const createAdminCommissionPolicyApiService = async (
  actorUserId: string,
  body: AdminCreateCommissionPolicyBody
) => {
  await runReadOnlySnapshot((tx) => verifyPersistedActiveAdminTx(actorUserId, tx))

  const result = await replaceCommissionPolicyService({
    actorUserId,
    name: body.name,
    teacherRateBps: body.teacherRateBps,
    platformRateBps: body.platformRateBps,
    holdingPeriodDays: body.holdingPeriodDays,
    expectedCurrentVersion: body.expectedCurrentVersion,
    notes: body.notes ?? null
  })

  return {
    policy: serializePolicySummary(result.policy),
    supersededPolicyId: result.supersededPolicyId,
    activatedAt: result.policy.effectiveFrom.toISOString()
  }
}

export const getAdminCommissionActivationApiService = async (actorUserId: string) =>
  runReadOnlySnapshot(async (tx) => {
    await verifyPersistedActiveAdminTx(actorUserId, tx)
    const [current, history] = await Promise.all([findCurrentActivationWindow(tx), listActivationWindows(tx)])

    return {
      currentState: current
        ? {
            id: current.id,
            enabled: current.enabled,
            effectiveFrom: current.effectiveFrom.toISOString(),
            effectiveUntil: current.effectiveUntil ? current.effectiveUntil.toISOString() : null,
            changedById: current.changedById,
            reason: current.reason
          }
        : {
            id: null,
            enabled: false,
            effectiveFrom: null,
            effectiveUntil: null,
            changedById: null,
            reason: null
          },
      history: history.map((w) => ({
        id: w.id,
        enabled: w.enabled,
        effectiveFrom: w.effectiveFrom.toISOString(),
        effectiveUntil: w.effectiveUntil ? w.effectiveUntil.toISOString() : null,
        changedById: w.changedById,
        reason: w.reason,
        createdAt: w.createdAt.toISOString()
      }))
    }
  })

export const setAdminCommissionActivationApiService = async (
  actorUserId: string,
  body: AdminSetCommissionActivationBody
) => {
  await runReadOnlySnapshot((tx) => verifyPersistedActiveAdminTx(actorUserId, tx))

  const result = await setCommissionActivationStateService({
    actorUserId,
    enabled: body.enabled,
    reason: body.reason
  })

  return {
    window: {
      id: result.window.id,
      enabled: result.window.enabled,
      effectiveFrom: result.window.effectiveFrom.toISOString(),
      effectiveUntil: result.window.effectiveUntil ? result.window.effectiveUntil.toISOString() : null,
      changedById: result.window.changedById,
      reason: result.window.reason
    },
    enabled: result.window.enabled,
    effectiveFrom: result.window.effectiveFrom.toISOString()
  }
}

export const getAdminEarningsListApiService = async (actorUserId: string, query: AdminEarningsListQuery) =>
  runReadOnlySnapshot(async (tx) => {
    await verifyPersistedActiveAdminTx(actorUserId, tx)
    const { fromDate, toDate } = parseHalfOpenFilterDateRange({
      from: query.from,
      to: query.to,
      timezone: query.timezone
    })

    const skip = (query.page - 1) * query.limit
    const { items, total } = await queryTeacherEarningsPaginated(
      {
        teacherId: query.teacherId,
        courseId: query.courseId,
        status: query.status ? (query.status.toUpperCase() as 'PENDING' | 'AVAILABLE') : undefined,
        from: fromDate,
        to: toDate,
        sortBy: query.sortBy,
        order: query.order,
        skip,
        take: query.limit
      },
      tx
    )

    return {
      earnings: items.map((row) => serializeEarningListItem(row, true)),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit)
      }
    }
  })

export const getAdminEarningDetailApiService = async (actorUserId: string, earningIdInput: string) =>
  runReadOnlySnapshot(async (tx) => {
    await verifyPersistedActiveAdminTx(actorUserId, tx)
    const earningId = normalizeUUID(earningIdInput, 'id')
    const detail = await findTeacherEarningDetailById(earningId, tx)
    if (!detail) {
      throw new CommissionNotFoundError('EARNING_NOT_FOUND', 'Teacher earning not found')
    }

    return {
      earning: {
        id: detail.id,
        orderId: detail.orderId,
        orderCode: detail.order?.code ?? null,
        paymentTransactionId: detail.paymentTransactionId,
        teacherId: detail.teacherId,
        teacher: detail.teacher,
        courseId: detail.courseId,
        originalCourseId: detail.originalCourseId,
        courseTitle: detail.courseTitleSnapshot,
        paymentMethod: detail.paymentMethodSnapshot.toLowerCase(),
        completionSource: detail.completionSource.toLowerCase(),
        currency: COMMISSION_CURRENCY_VND,
        grossAmount: formatWholeVndString(detail.grossAmount, 'grossAmount'),
        discountAmount: formatWholeVndString(detail.discountAmount, 'discountAmount'),
        commissionBase: formatWholeVndString(detail.commissionBase, 'commissionBase'),
        teacherRateBps: detail.teacherRateBps,
        platformRateBps: detail.platformRateBps,
        holdingPeriodDays: detail.holdingPeriodDaysSnapshot,
        teacherAmount: formatWholeVndString(detail.teacherAmount, 'teacherAmount'),
        platformAmount: formatWholeVndString(detail.platformAmount, 'platformAmount'),
        status: detail.status.toLowerCase(),
        recognizedAt: detail.recognizedAt.toISOString(),
        availableAt: detail.availableAt.toISOString(),
        releasedAt: detail.releasedAt ? detail.releasedAt.toISOString() : null
      },
      paymentEvidence: detail.paymentTransaction
        ? {
            paymentTransactionId: detail.paymentTransaction.id,
            status: detail.paymentTransaction.status.toLowerCase(),
            transferAmount: formatWholeVndString(detail.paymentTransaction.transferAmount, 'transferAmount'),
            processedAt: detail.paymentTransaction.processedAt
              ? detail.paymentTransaction.processedAt.toISOString()
              : null
          }
        : null,
      policy: detail.commissionPolicy,
      ledgerEntries: detail.ledgerEntries.map((entry) => ({
        id: entry.id,
        entryType: entry.entryType.toLowerCase(),
        earningId: entry.earningId,
        teacherId: entry.teacherId,
        currency: COMMISSION_CURRENCY_VND,
        pendingDelta: entry.pendingDelta.isNegative()
          ? `-${formatWholeVndString(entry.pendingDelta.abs())}`
          : formatWholeVndString(entry.pendingDelta),
        availableDelta: entry.availableDelta.isNegative()
          ? `-${formatWholeVndString(entry.availableDelta.abs())}`
          : formatWholeVndString(entry.availableDelta),
        reservedDelta: '0',
        paidOutDelta: '0',
        reason: entry.reason,
        createdAt: entry.createdAt.toISOString()
      }))
    }
  })

export const getAdminEarningsStatsApiService = async (actorUserId: string, query: AdminEarningsStatsQuery) => {
  const resolved = resolveAnalyticsDateRange({
    period: query.period,
    startDate: query.startDate,
    endDate: query.endDate,
    timeBasis: 'recognizedAt',
    timezone: query.timezone
  })
  if (resolved.error) {
    throw new CommissionValidationError('INVALID_STATISTICS_DATE_RANGE', resolved.error)
  }

  return runReadOnlySnapshot(async (tx) => {
    await verifyPersistedActiveAdminTx(actorUserId, tx)
    const [stats, liabilities] = await Promise.all([
      aggregateEarningsForStatistics(
        {
          teacherId: query.teacherId,
          courseId: query.courseId,
          startDate: resolved.startDate,
          endDate: resolved.endDate,
          granularity: resolved.granularity,
          timezone: query.timezone,
          includeByCourse: false
        },
        tx
      ),
      getPlatformTeacherLiabilitiesTx(tx)
    ])

    return {
      currency: COMMISSION_CURRENCY_VND,
      balanceAsOf: liabilities.asOf,
      reporting: {
        dateBasis: 'recognizedAt' as const,
        timezone: query.timezone,
        startDate: resolved.startDate ? resolved.startDate.toISOString() : null,
        endDate: resolved.endDate ? resolved.endDate.toISOString() : null,
        granularity: resolved.granularity
      },
      periodSummary: {
        totalCommissionBase: formatWholeVndString(stats.periodSummary.totalCommissionBase, 'totalCommissionBase'),
        totalTeacherEarnings: formatWholeVndString(stats.periodSummary.totalTeacherEarnings, 'totalTeacherEarnings'),
        totalPlatformShare: formatWholeVndString(stats.periodSummary.totalPlatformShare, 'totalPlatformShare'),
        earningCount: stats.periodSummary.earningCount
      },
      outstandingLiabilities: {
        pendingBalance: liabilities.pendingBalance,
        availableBalance: liabilities.availableBalance,
        reservedBalance: liabilities.reservedBalance,
        totalOutstanding: liabilities.outstandingLiability
      },
      settledDisbursements: {
        paidOutBalance: liabilities.paidOutBalance
      },
      timeline: zeroFillEarningsTimeline(
        resolved.startDate,
        resolved.endDate,
        resolved.granularity,
        query.timezone,
        stats.timeline
      )
    }
  })
}

export const getAdminTeacherEarningsApiService = async (
  actorUserId: string,
  teacherIdInput: string,
  query: TeacherEarningsListQuery
) =>
  runReadOnlySnapshot(async (tx) => {
    await verifyPersistedActiveAdminTx(actorUserId, tx)
    const teacherId = normalizeUUID(teacherIdInput, 'teacherId')

    const teacher = await tx.user.findUnique({
      where: { id: teacherId },
      select: { id: true, username: true, email: true, role: true, status: true }
    })
    if (!teacher) {
      throw new CommissionNotFoundError('TEACHER_NOT_FOUND', 'Teacher user not found')
    }

    const { fromDate, toDate } = parseHalfOpenFilterDateRange({
      from: query.from,
      to: query.to,
      timezone: query.timezone
    })

    const skip = (query.page - 1) * query.limit
    const [wallet, paginated] = await Promise.all([
      getTeacherWalletBalanceTx(teacherId, tx),
      queryTeacherEarningsPaginated(
        {
          teacherId,
          courseId: query.courseId,
          status: query.status ? (query.status.toUpperCase() as 'PENDING' | 'AVAILABLE') : undefined,
          from: fromDate,
          to: toDate,
          sortBy: query.sortBy,
          order: query.order,
          skip,
          take: query.limit
        },
        tx
      )
    ])

    return {
      teacher,
      currency: COMMISSION_CURRENCY_VND,
      balanceAsOf: wallet.asOf,
      currentBalances: {
        lifetimeRecognized: wallet.lifetimeRecognizedEarnings,
        pendingBalance: wallet.pendingBalance,
        availableBalance: wallet.availableBalance,
        reservedBalance: wallet.reservedBalance,
        paidOutBalance: wallet.paidOutBalance
      },
      counts: {
        totalEarnings: wallet.counts.totalEarnings,
        pendingEarnings: wallet.counts.pendingEarnings,
        availableEarnings: wallet.counts.availableEarnings
      },
      earnings: paginated.items.map((row) => serializeEarningListItem(row, false)),
      pagination: {
        page: query.page,
        limit: query.limit,
        total: paginated.total,
        totalPages: paginated.total === 0 ? 0 : Math.ceil(paginated.total / query.limit)
      }
    }
  })

export const getAdminEarningsReconciliationApiService = async (
  actorUserId: string,
  query: AdminReconciliationQuery
) => {
  await runReadOnlySnapshot((tx) => verifyPersistedActiveAdminTx(actorUserId, tx))

  const { fromDate, toDate } = parseHalfOpenFilterDateRange({
    from: query.from,
    to: query.to,
    timezone: 'UTC',
    maxDays: MAX_RECONCILIATION_DAYS
  })

  const toInclusive = toDate ? new Date(toDate.getTime() - 1) : undefined
  const recon = await runCommissionReconciliationService({
    from: fromDate,
    to: toInclusive,
    orderLimit: query.limit,
    earningLimit: query.limit,
    maxAnomalies: query.limit
  })

  return {
    generatedAt: recon.asOf,
    automaticRepair: false as const,
    status: recon.status,
    currency: COMMISSION_CURRENCY_VND,
    window: recon.window,
    scan: {
      complete: recon.completeness.complete,
      truncated: recon.completeness.truncated,
      limit: query.limit,
      scanned: recon.completeness.scannedOrders,
      excluded: recon.classificationCounts.INTENTIONALLY_EXCLUDED_FEATURE_DISABLED,
      checkedOrders: recon.completeness.scannedOrders,
      checkedEarnings: recon.completeness.scannedEarnings,
      checkedLedgerEntries: recon.completeness.scannedLedgerEntries,
      totalOrdersInScope: recon.completeness.totalOrdersInScope,
      totalEarningsInScope: recon.completeness.totalEarningsInScope
    },
    summary: {
      discrepancyCount: recon.completeness.anomaliesTotal,
      totalAbsoluteDiscrepancyVnd: recon.discrepancies.absoluteAmount,
      netSignedDiscrepancyVnd: recon.discrepancies.signedAmount,
      affectedTeachers: recon.discrepancies.affectedTeachers,
      affectedEarnings: recon.discrepancies.affectedEarnings,
      affectedOrders: recon.discrepancies.affectedOrders,
      insufficientEvidenceCount: recon.classificationCounts.INSUFFICIENT_HISTORICAL_EVIDENCE,
      intentionallyExcludedCount: recon.classificationCounts.INTENTIONALLY_EXCLUDED_FEATURE_DISABLED,
      classificationCounts: recon.classificationCounts,
      totals: recon.totals
    },
    findings: recon.anomalies
  }
}
