import { ETeacherPayoutStatus, Prisma } from '@prisma/client'
import { prisma, PrismaTransactionClient } from '~/config/prisma'
import { TEACHER_WALLET_LOCK_PREFIX } from '~/models/commission.model'
import { TEACHER_LEDGER_ENTRY_SELECT } from '~/repositories/commission.repository'
import { lockPaymentKey } from '~/repositories/payment.repository'

/**
 * TMDEMY — TEACHER PAYOUT FUNCTIONAL REPOSITORY (STEP 10.1)
 *
 * Pure Functional Repository (no classes, no `this`, no generic BaseRepository).
 * All financial write primitives require an explicit parent `tx: PrismaTransactionClient`.
 */

export const TEACHER_PAYOUT_SELECT = {
  id: true,
  code: true,
  teacherId: true,
  currency: true,
  amount: true,
  bankName: true,
  bankAccountNumber: true,
  bankAccountHolder: true,
  bankBranch: true,
  status: true,
  paymentReference: true,
  paymentProofUrl: true,
  paidAt: true,
  paidByAdminId: true,
  teacherNote: true,
  adminNote: true,
  rejectionReason: true,
  reviewedAt: true,
  reviewedByAdminId: true,
  canceledAt: true,
  createdAt: true,
  updatedAt: true
} as const satisfies Prisma.TeacherPayoutSelect

export type TeacherPayoutPayload = Prisma.TeacherPayoutGetPayload<{
  select: typeof TEACHER_PAYOUT_SELECT
}>

export const TEACHER_PAYOUT_WITH_LEDGER_SELECT = {
  ...TEACHER_PAYOUT_SELECT,
  ledgerEntries: {
    select: TEACHER_LEDGER_ENTRY_SELECT,
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }]
  }
} as const satisfies Prisma.TeacherPayoutSelect

export type TeacherPayoutWithLedgerPayload = Prisma.TeacherPayoutGetPayload<{
  select: typeof TEACHER_PAYOUT_WITH_LEDGER_SELECT
}>

export interface TeacherPayoutAggregateRow {
  reservedAmount: string
  paidOutAmount: string
  requestedCount: number
  approvedCount: number
  paidCount: number
  rejectedCount: number
  canceledCount: number
  totalCount: number
}

// ==========================================
// 1. CONCURRENCY LOCKING PRIMITIVES
// ==========================================

/**
 * Acquires an exclusive transaction-scoped advisory lock per Teacher wallet
 * using `pg_advisory_xact_lock(hashtextextended('teacher-wallet:' || teacherId, 0))`.
 * Prevents concurrent double-spend withdrawal race conditions when combined
 * with SERIALIZABLE isolation and automatic retry on 40001/P2034.
 */
export const lockTeacherWalletExclusive = async (teacherId: string, tx: PrismaTransactionClient): Promise<void> => {
  await lockPaymentKey(`${TEACHER_WALLET_LOCK_PREFIX}${teacherId}`, tx)
}

export const lockTeacherPayoutForUpdate = async (
  payoutId: string,
  tx: PrismaTransactionClient
): Promise<{ id: string; teacherId: string; status: string } | null> => {
  const rows = await tx.$queryRaw<Array<{ id: string; teacher_id: string; status: string }>>`
    SELECT id::text AS id,
           teacher_id::text AS teacher_id,
           status::text AS status
      FROM "teacher_payouts"
     WHERE id = ${payoutId}::uuid
       FOR UPDATE
  `
  if (!rows.length) return null
  return {
    id: rows[0].id,
    teacherId: rows[0].teacher_id,
    status: rows[0].status
  }
}

// ==========================================
// 2. READ & WRITE PRIMITIVES
// ==========================================

export const createTeacherPayout = async (
  data: Prisma.TeacherPayoutUncheckedCreateInput,
  tx: PrismaTransactionClient
): Promise<TeacherPayoutPayload> =>
  tx.teacherPayout.create({
    data,
    select: TEACHER_PAYOUT_SELECT
  })

export const findTeacherPayoutById = async (
  id: string,
  tx?: PrismaTransactionClient
): Promise<TeacherPayoutPayload | null> =>
  (tx ?? prisma).teacherPayout.findUnique({
    where: { id },
    select: TEACHER_PAYOUT_SELECT
  })

export const findTeacherPayoutWithLedgerById = async (
  id: string,
  tx?: PrismaTransactionClient
): Promise<TeacherPayoutWithLedgerPayload | null> =>
  (tx ?? prisma).teacherPayout.findUnique({
    where: { id },
    select: TEACHER_PAYOUT_WITH_LEDGER_SELECT
  })

export const findTeacherPayoutByCode = async (
  code: string,
  tx?: PrismaTransactionClient
): Promise<TeacherPayoutPayload | null> =>
  (tx ?? prisma).teacherPayout.findUnique({
    where: { code },
    select: TEACHER_PAYOUT_SELECT
  })

export const findTeacherPayoutByNormalizedPaymentReference = async (
  paymentReference: string,
  tx?: PrismaTransactionClient
): Promise<{ id: string; code: string; paymentReference: string } | null> => {
  const rows = await (tx ?? prisma).$queryRaw<Array<{ id: string; code: string; payment_reference: string }>>`
    SELECT id::text AS id,
           code,
           payment_reference
      FROM "teacher_payouts"
     WHERE payment_reference IS NOT NULL
       AND upper(btrim(payment_reference)) = upper(btrim(${paymentReference}))
     LIMIT 1
  `
  if (!rows.length) return null
  return {
    id: rows[0].id,
    code: rows[0].code,
    paymentReference: rows[0].payment_reference
  }
}

export const updateTeacherPayoutByIdTx = async (
  id: string,
  data: {
    status: ETeacherPayoutStatus
    paymentReference?: string | null
    paymentProofUrl?: string | null
    paidAt?: Date | null
    paidByAdminId?: string | null
    adminNote?: string | null
    rejectionReason?: string | null
    reviewedAt?: Date | null
    reviewedByAdminId?: string | null
    canceledAt?: Date | null
  },
  tx: PrismaTransactionClient
): Promise<TeacherPayoutPayload> =>
  tx.teacherPayout.update({
    where: { id },
    data,
    select: TEACHER_PAYOUT_SELECT
  })

// ==========================================
// 3. EXACT SQL AGGREGATION & RECONCILIATION PRIMITIVES
// ==========================================

export const aggregateTeacherPayoutSummary = async (
  teacherId: string,
  tx?: PrismaTransactionClient
): Promise<TeacherPayoutAggregateRow> => {
  const rows = await (tx ?? prisma).$queryRaw<
    Array<{
      reserved_amount: string
      paid_out_amount: string
      requested_count: bigint
      approved_count: bigint
      paid_count: bigint
      rejected_count: bigint
      canceled_count: bigint
      total_count: bigint
    }>
  >`
    SELECT COALESCE(SUM(CASE WHEN status IN ('requested'::"teacher_payout_statuses", 'approved'::"teacher_payout_statuses") THEN amount ELSE 0 END), 0)::text AS reserved_amount,
           COALESCE(SUM(CASE WHEN status = 'paid'::"teacher_payout_statuses" THEN amount ELSE 0 END), 0)::text AS paid_out_amount,
           COUNT(*) FILTER (WHERE status = 'requested'::"teacher_payout_statuses")::bigint AS requested_count,
           COUNT(*) FILTER (WHERE status = 'approved'::"teacher_payout_statuses")::bigint AS approved_count,
           COUNT(*) FILTER (WHERE status = 'paid'::"teacher_payout_statuses")::bigint AS paid_count,
           COUNT(*) FILTER (WHERE status = 'rejected'::"teacher_payout_statuses")::bigint AS rejected_count,
           COUNT(*) FILTER (WHERE status = 'canceled'::"teacher_payout_statuses")::bigint AS canceled_count,
           COUNT(*)::bigint AS total_count
      FROM "teacher_payouts"
     WHERE teacher_id = ${teacherId}::uuid
  `
  const row = rows[0]
  return {
    reservedAmount: row?.reserved_amount ?? '0',
    paidOutAmount: row?.paid_out_amount ?? '0',
    requestedCount: Number(row?.requested_count ?? 0n),
    approvedCount: Number(row?.approved_count ?? 0n),
    paidCount: Number(row?.paid_count ?? 0n),
    rejectedCount: Number(row?.rejected_count ?? 0n),
    canceledCount: Number(row?.canceled_count ?? 0n),
    totalCount: Number(row?.total_count ?? 0n)
  }
}

export const aggregatePlatformPayoutTotals = async (
  tx?: PrismaTransactionClient
): Promise<TeacherPayoutAggregateRow> => {
  const rows = await (tx ?? prisma).$queryRaw<
    Array<{
      reserved_amount: string
      paid_out_amount: string
      requested_count: bigint
      approved_count: bigint
      paid_count: bigint
      rejected_count: bigint
      canceled_count: bigint
      total_count: bigint
    }>
  >`
    SELECT COALESCE(SUM(CASE WHEN status IN ('requested'::"teacher_payout_statuses", 'approved'::"teacher_payout_statuses") THEN amount ELSE 0 END), 0)::text AS reserved_amount,
           COALESCE(SUM(CASE WHEN status = 'paid'::"teacher_payout_statuses" THEN amount ELSE 0 END), 0)::text AS paid_out_amount,
           COUNT(*) FILTER (WHERE status = 'requested'::"teacher_payout_statuses")::bigint AS requested_count,
           COUNT(*) FILTER (WHERE status = 'approved'::"teacher_payout_statuses")::bigint AS approved_count,
           COUNT(*) FILTER (WHERE status = 'paid'::"teacher_payout_statuses")::bigint AS paid_count,
           COUNT(*) FILTER (WHERE status = 'rejected'::"teacher_payout_statuses")::bigint AS rejected_count,
           COUNT(*) FILTER (WHERE status = 'canceled'::"teacher_payout_statuses")::bigint AS canceled_count,
           COUNT(*)::bigint AS total_count
      FROM "teacher_payouts"
  `
  const row = rows[0]
  return {
    reservedAmount: row?.reserved_amount ?? '0',
    paidOutAmount: row?.paid_out_amount ?? '0',
    requestedCount: Number(row?.requested_count ?? 0n),
    approvedCount: Number(row?.approved_count ?? 0n),
    paidCount: Number(row?.paid_count ?? 0n),
    rejectedCount: Number(row?.rejected_count ?? 0n),
    canceledCount: Number(row?.canceled_count ?? 0n),
    totalCount: Number(row?.total_count ?? 0n)
  }
}

const PAYOUT_RECONCILIATION_CHUNK_SIZE = 500

export const findTeacherPayoutsForReconciliation = async (
  params: { from?: Date; to?: Date; limit: number },
  tx: PrismaTransactionClient
): Promise<TeacherPayoutWithLedgerPayload[]> => {
  const where: Prisma.TeacherPayoutWhereInput | undefined =
    params.from || params.to
      ? {
          createdAt: {
            ...(params.from ? { gte: params.from } : {}),
            ...(params.to ? { lte: params.to } : {})
          }
        }
      : undefined

  const results: TeacherPayoutWithLedgerPayload[] = []
  let offset = 0
  while (results.length < params.limit) {
    const take = Math.min(PAYOUT_RECONCILIATION_CHUNK_SIZE, params.limit - results.length)
    const chunk = await tx.teacherPayout.findMany({
      where,
      select: TEACHER_PAYOUT_WITH_LEDGER_SELECT,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      skip: offset,
      take
    })
    results.push(...chunk)
    if (chunk.length < take) break
    offset += chunk.length
  }
  return results
}

// ==========================================
// 4. HTTP API READ-ONLY PAGINATED & DETAIL QUERIES (STEP 10.2)
// ==========================================

export const TEACHER_PAYOUT_API_USER_SELECT = {
  id: true,
  username: true,
  email: true,
  status: true
} as const satisfies Prisma.UserSelect

export const TEACHER_PAYOUT_ADMIN_ACTOR_SELECT = {
  id: true,
  username: true,
  email: true
} as const satisfies Prisma.UserSelect

export const TEACHER_PAYOUT_LIST_ITEM_SELECT = {
  ...TEACHER_PAYOUT_SELECT,
  teacher: { select: TEACHER_PAYOUT_API_USER_SELECT }
} as const satisfies Prisma.TeacherPayoutSelect

export type TeacherPayoutListItemPayload = Prisma.TeacherPayoutGetPayload<{
  select: typeof TEACHER_PAYOUT_LIST_ITEM_SELECT
}>

export const TEACHER_PAYOUT_DETAIL_SELECT = {
  ...TEACHER_PAYOUT_SELECT,
  teacher: { select: TEACHER_PAYOUT_API_USER_SELECT },
  reviewedByAdmin: { select: TEACHER_PAYOUT_ADMIN_ACTOR_SELECT },
  paidByAdmin: { select: TEACHER_PAYOUT_ADMIN_ACTOR_SELECT },
  ledgerEntries: {
    select: TEACHER_LEDGER_ENTRY_SELECT,
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }]
  }
} as const satisfies Prisma.TeacherPayoutSelect

export type TeacherPayoutDetailPayload = Prisma.TeacherPayoutGetPayload<{
  select: typeof TEACHER_PAYOUT_DETAIL_SELECT
}>

export const queryTeacherPayoutsPaginated = async (
  filter: {
    teacherId?: string
    status?: ETeacherPayoutStatus
    code?: string
    from?: Date
    to?: Date
    skip: number
    take: number
  },
  tx?: PrismaTransactionClient
): Promise<{ items: TeacherPayoutListItemPayload[]; total: number }> => {
  const client = tx ?? prisma
  const where: Prisma.TeacherPayoutWhereInput = {}
  if (filter.teacherId) where.teacherId = filter.teacherId
  if (filter.status) where.status = filter.status
  if (filter.code) {
    where.code = { contains: filter.code, mode: 'insensitive' }
  }
  if (filter.from || filter.to) {
    where.createdAt = {
      ...(filter.from ? { gte: filter.from } : {}),
      ...(filter.to ? { lt: filter.to } : {})
    }
  }

  const [items, total] = await Promise.all([
    client.teacherPayout.findMany({
      where,
      select: TEACHER_PAYOUT_LIST_ITEM_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: filter.skip,
      take: filter.take
    }),
    client.teacherPayout.count({ where })
  ])

  return { items, total }
}

export const findTeacherPayoutDetailById = async (
  payoutId: string,
  tx?: PrismaTransactionClient
): Promise<TeacherPayoutDetailPayload | null> =>
  (tx ?? prisma).teacherPayout.findUnique({
    where: { id: payoutId },
    select: TEACHER_PAYOUT_DETAIL_SELECT
  })
