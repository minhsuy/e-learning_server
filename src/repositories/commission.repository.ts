import { Prisma } from '@prisma/client'
import { prisma, PrismaTransactionClient } from '~/config/prisma'
import { COMMISSION_POLICY_LOCK_KEY } from '~/models/commission.model'
import { lockPaymentKey, lockPaymentKeyShared } from '~/repositories/payment.repository'

/**
 * TMDEMY — COMMISSION & EARNINGS FUNCTIONAL REPOSITORY FOUNDATION (STEP 09.1)
 *
 * Pure Functional Repository (no classes, no `this`, no generic BaseRepository).
 * Append-only ledger contract: NO updateLedgerEntry, deleteLedgerEntry,
 * resetTeacherBalance, or setWalletBalance functions exist here.
 * All financial write primitives require an explicit parent `tx: PrismaTransactionClient`
 * and never silently open an independent transaction.
 */

export const COMMISSION_POLICY_SELECT = {
  id: true,
  version: true,
  name: true,
  teacherRateBps: true,
  platformRateBps: true,
  holdingPeriodDays: true,
  status: true,
  effectiveFrom: true,
  effectiveUntil: true,
  notes: true,
  createdById: true,
  createdAt: true
} as const satisfies Prisma.CommissionPolicySelect

export const COMMISSION_ACTIVATION_WINDOW_SELECT = {
  id: true,
  enabled: true,
  effectiveFrom: true,
  effectiveUntil: true,
  changedById: true,
  reason: true,
  createdAt: true
} as const satisfies Prisma.CommissionActivationWindowSelect

export const TEACHER_EARNING_SELECT = {
  id: true,
  orderId: true,
  paymentTransactionId: true,
  teacherId: true,
  courseId: true,
  originalCourseId: true,
  courseTitleSnapshot: true,
  commissionPolicyId: true,
  commissionPolicyVersion: true,
  holdingPeriodDaysSnapshot: true,
  completionSource: true,
  paymentMethodSnapshot: true,
  currency: true,
  grossAmount: true,
  discountAmount: true,
  commissionBase: true,
  teacherRateBps: true,
  platformRateBps: true,
  teacherAmount: true,
  platformAmount: true,
  status: true,
  recognizedAt: true,
  availableAt: true,
  releasedAt: true,
  createdAt: true,
  updatedAt: true
} as const satisfies Prisma.TeacherEarningSelect

export const TEACHER_LEDGER_ENTRY_SELECT = {
  id: true,
  teacherId: true,
  earningId: true,
  payoutId: true,
  entryType: true,
  currency: true,
  pendingDelta: true,
  availableDelta: true,
  reservedDelta: true,
  paidOutDelta: true,
  idempotencyKey: true,
  reason: true,
  createdById: true,
  createdAt: true
} as const satisfies Prisma.TeacherLedgerEntrySelect

export type CommissionPolicyPayload = Prisma.CommissionPolicyGetPayload<{
  select: typeof COMMISSION_POLICY_SELECT
}>

export type CommissionActivationWindowPayload = Prisma.CommissionActivationWindowGetPayload<{
  select: typeof COMMISSION_ACTIVATION_WINDOW_SELECT
}>

export type TeacherEarningPayload = Prisma.TeacherEarningGetPayload<{
  select: typeof TEACHER_EARNING_SELECT
}>

export type TeacherLedgerEntryPayload = Prisma.TeacherLedgerEntryGetPayload<{
  select: typeof TEACHER_LEDGER_ENTRY_SELECT
}>

// ==========================================
// 1. CANONICAL POLICY ADVISORY LOCKING
// ==========================================

export const lockCommissionPolicyShared = async (tx: PrismaTransactionClient): Promise<void> => {
  await lockPaymentKeyShared(COMMISSION_POLICY_LOCK_KEY, tx)
}

export const lockCommissionPolicyExclusive = async (tx: PrismaTransactionClient): Promise<void> => {
  await lockPaymentKey(COMMISSION_POLICY_LOCK_KEY, tx)
}

/**
 * Authoritative SERIALIZABLE coordination reader:
 * Acquires shared advisory lock + row-level FOR SHARE lock on singleton
 * `commission_config_state (id = 1)`.
 *
 * If any policy or activation writer bumped `config_version` AFTER this
 * SERIALIZABLE transaction's snapshot started (including empty-table first
 * activation or initial policy creation), PostgreSQL deterministically raises
 * SQLSTATE 40001 (`could not serialize access due to concurrent update`),
 * forcing `runPaymentTransaction` to restart with a fresh post-commit snapshot.
 * Multiple concurrent settlements hold both locks in SHARED mode without blocking each other.
 */
export const lockAndReadCommissionConfigVersion = async (tx: PrismaTransactionClient): Promise<bigint> => {
  await lockCommissionPolicyShared(tx)
  const rows = await tx.$queryRaw<Array<{ config_version: bigint }>>`
    SELECT config_version
      FROM "commission_config_state"
     WHERE id = 1
       FOR SHARE
  `
  if (!rows.length) {
    throw new Error('Commission coordination state row (id=1) is missing')
  }
  return rows[0].config_version
}

/**
 * Authoritative SERIALIZABLE coordination writer:
 * Acquires exclusive advisory lock + bumps singleton `commission_config_state.config_version`
 * (row-level exclusive lock on id = 1).
 */
export const lockAndBumpCommissionConfigVersion = async (tx: PrismaTransactionClient): Promise<bigint> => {
  await lockCommissionPolicyExclusive(tx)
  const rows = await tx.$queryRaw<Array<{ config_version: bigint }>>`
    UPDATE "commission_config_state"
       SET config_version = config_version + 1,
           updated_at = (clock_timestamp() AT TIME ZONE 'UTC')
     WHERE id = 1
    RETURNING config_version
  `
  if (!rows.length) {
    throw new Error('Commission coordination state row (id=1) is missing')
  }
  return rows[0].config_version
}

/**
 * Single authoritative database wall-clock timestamp (UTC) captured AFTER
 * coordination locks are held, eliminating cross-instance Node.js clock skew.
 */
export const getDbAuthoritativeTimestamp = async (tx?: PrismaTransactionClient): Promise<Date> => {
  const rows = await (tx ?? prisma).$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`
  return rows[0].now
}

export interface LockedCourseForSettlement {
  id: string
  authorId: string
  title: string
  status: string
  isDestroyed: boolean
}

/**
 * Acquires a row-level FOR NO KEY UPDATE lock on the Course row during settlement.
 * Using FOR NO KEY UPDATE directly avoids the classic PostgreSQL FOR SHARE -> UPDATE
 * lock-upgrade deadlock when `incrementCourseSoldCount` subsequently updates `courses.sold`
 * for concurrent settlements of the same course, while still strictly serializing against
 * concurrent Course ownership transfers (`UPDATE courses SET author_id = ...`).
 */
export const lockCourseForCommissionSettlement = async (
  courseId: string,
  tx: PrismaTransactionClient
): Promise<LockedCourseForSettlement | null> => {
  const rows = await tx.$queryRaw<LockedCourseForSettlement[]>`
    SELECT id::text AS id,
           author_id::text AS "authorId",
           title,
           status::text AS status,
           is_destroyed AS "isDestroyed"
      FROM "courses"
     WHERE id = ${courseId}::uuid
       FOR NO KEY UPDATE
  `
  return rows[0] ?? null
}

export const countIncompatiblePendingSepayOrders = async (tx?: PrismaTransactionClient): Promise<number> => {
  const client = tx ?? prisma
  const rows = await client.$queryRaw<Array<{ count: bigint }>>`
    SELECT COUNT(*)::bigint AS count
      FROM "orders"
     WHERE status = 'pending'::"EOrderStatus"
       AND payment_method = 'sepay_bank_transfer'::"payment_methods"
       AND (
         amount <> TRUNC(amount)
         OR discount <> TRUNC(discount)
         OR total <> TRUNC(total)
         OR amount < 0
         OR discount < 0
         OR discount > amount
         OR total <= 0
         OR (amount - discount) <> total
       )
  `
  return Number(rows[0]?.count ?? 0n)
}

// ==========================================
// 2. COMMISSION POLICY PRIMITIVES
// ==========================================

export const findCommissionPolicyById = async (
  id: string,
  tx?: PrismaTransactionClient
): Promise<CommissionPolicyPayload | null> =>
  (tx ?? prisma).commissionPolicy.findUnique({
    where: { id },
    select: COMMISSION_POLICY_SELECT
  })

export const findCommissionPolicyByVersion = async (
  version: number,
  tx?: PrismaTransactionClient
): Promise<CommissionPolicyPayload | null> =>
  (tx ?? prisma).commissionPolicy.findUnique({
    where: { version },
    select: COMMISSION_POLICY_SELECT
  })

export const findActiveCommissionPolicy = async (
  tx?: PrismaTransactionClient
): Promise<CommissionPolicyPayload | null> =>
  (tx ?? prisma).commissionPolicy.findFirst({
    where: { status: 'ACTIVE', effectiveUntil: null },
    select: COMMISSION_POLICY_SELECT,
    orderBy: { version: 'desc' }
  })

export const findEffectiveCommissionPolicyAt = async (
  at: Date,
  tx?: PrismaTransactionClient
): Promise<CommissionPolicyPayload | null> =>
  (tx ?? prisma).commissionPolicy.findFirst({
    where: {
      effectiveFrom: { lte: at },
      OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: at } }]
    },
    select: COMMISSION_POLICY_SELECT,
    orderBy: { version: 'desc' }
  })

export const findEffectiveCommissionPoliciesAt = async (
  at: Date,
  tx?: PrismaTransactionClient
): Promise<CommissionPolicyPayload[]> =>
  (tx ?? prisma).commissionPolicy.findMany({
    where: {
      effectiveFrom: { lte: at },
      OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: at } }]
    },
    select: COMMISSION_POLICY_SELECT,
    orderBy: { version: 'desc' }
  })

export const findLatestCommissionPolicyVersion = async (tx?: PrismaTransactionClient): Promise<number> => {
  const agg = await (tx ?? prisma).commissionPolicy.aggregate({ _max: { version: true } })
  return agg._max.version ?? 0
}

export const supersedeCommissionPolicy = async (
  id: string,
  effectiveUntil: Date,
  tx: PrismaTransactionClient
): Promise<CommissionPolicyPayload> =>
  tx.commissionPolicy.update({
    where: { id },
    data: { status: 'SUPERSEDED', effectiveUntil },
    select: COMMISSION_POLICY_SELECT
  })

export const listCommissionPolicies = async (tx?: PrismaTransactionClient): Promise<CommissionPolicyPayload[]> =>
  (tx ?? prisma).commissionPolicy.findMany({
    select: COMMISSION_POLICY_SELECT,
    orderBy: { version: 'desc' }
  })

export const createCommissionPolicy = async (
  data: Prisma.CommissionPolicyUncheckedCreateInput,
  tx: PrismaTransactionClient
): Promise<CommissionPolicyPayload> =>
  tx.commissionPolicy.create({
    data,
    select: COMMISSION_POLICY_SELECT
  })

// ==========================================
// 3. ACTIVATION WINDOW PRIMITIVES
// ==========================================

export const countActivationWindows = async (tx?: PrismaTransactionClient): Promise<number> =>
  (tx ?? prisma).commissionActivationWindow.count()

export const findActivationWindowsCovering = async (
  at: Date,
  tx?: PrismaTransactionClient
): Promise<CommissionActivationWindowPayload[]> =>
  (tx ?? prisma).commissionActivationWindow.findMany({
    where: {
      effectiveFrom: { lte: at },
      OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: at } }]
    },
    select: COMMISSION_ACTIVATION_WINDOW_SELECT,
    orderBy: { effectiveFrom: 'desc' }
  })

export const closeActivationWindow = async (
  id: string,
  effectiveUntil: Date,
  tx: PrismaTransactionClient
): Promise<CommissionActivationWindowPayload> =>
  tx.commissionActivationWindow.update({
    where: { id },
    data: { effectiveUntil },
    select: COMMISSION_ACTIVATION_WINDOW_SELECT
  })

export const findCurrentActivationWindow = async (
  tx?: PrismaTransactionClient
): Promise<CommissionActivationWindowPayload | null> =>
  (tx ?? prisma).commissionActivationWindow.findFirst({
    where: { effectiveUntil: null },
    select: COMMISSION_ACTIVATION_WINDOW_SELECT,
    orderBy: { effectiveFrom: 'desc' }
  })

export const findActivationWindowAt = async (
  at: Date,
  tx?: PrismaTransactionClient
): Promise<CommissionActivationWindowPayload | null> =>
  (tx ?? prisma).commissionActivationWindow.findFirst({
    where: {
      effectiveFrom: { lte: at },
      OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: at } }]
    },
    select: COMMISSION_ACTIVATION_WINDOW_SELECT,
    orderBy: { effectiveFrom: 'desc' }
  })

export const findInitialCommissionActivationAt = async (tx?: PrismaTransactionClient): Promise<Date | null> => {
  const firstEnabled = await (tx ?? prisma).commissionActivationWindow.findFirst({
    where: { enabled: true },
    select: { effectiveFrom: true },
    orderBy: { effectiveFrom: 'asc' }
  })
  return firstEnabled?.effectiveFrom ?? null
}

export const listActivationWindows = async (
  tx?: PrismaTransactionClient
): Promise<CommissionActivationWindowPayload[]> =>
  (tx ?? prisma).commissionActivationWindow.findMany({
    select: COMMISSION_ACTIVATION_WINDOW_SELECT,
    orderBy: { effectiveFrom: 'asc' }
  })

export const createActivationWindow = async (
  data: Prisma.CommissionActivationWindowUncheckedCreateInput,
  tx: PrismaTransactionClient
): Promise<CommissionActivationWindowPayload> =>
  tx.commissionActivationWindow.create({
    data,
    select: COMMISSION_ACTIVATION_WINDOW_SELECT
  })

// ==========================================
// 4. TEACHER EARNING PRIMITIVES (READ + TRANSACTIONAL CREATE)
// ==========================================

export const findTeacherEarningByOrderId = async (
  orderId: string,
  tx?: PrismaTransactionClient
): Promise<TeacherEarningPayload | null> =>
  (tx ?? prisma).teacherEarning.findUnique({
    where: { orderId },
    select: TEACHER_EARNING_SELECT
  })

export const findTeacherEarningWithLedgerByOrderId = async (orderId: string, tx?: PrismaTransactionClient) =>
  (tx ?? prisma).teacherEarning.findUnique({
    where: { orderId },
    select: {
      ...TEACHER_EARNING_SELECT,
      ledgerEntries: {
        select: TEACHER_LEDGER_ENTRY_SELECT,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
      }
    }
  })

export const findTeacherEarningByPaymentTransactionId = async (
  paymentTransactionId: string,
  tx?: PrismaTransactionClient
): Promise<TeacherEarningPayload | null> =>
  (tx ?? prisma).teacherEarning.findUnique({
    where: { paymentTransactionId },
    select: TEACHER_EARNING_SELECT
  })

export const createTeacherEarning = async (
  data: Prisma.TeacherEarningUncheckedCreateInput,
  tx: PrismaTransactionClient
): Promise<TeacherEarningPayload> =>
  tx.teacherEarning.create({
    data,
    select: TEACHER_EARNING_SELECT
  })

// ==========================================
// 5. TEACHER LEDGER PRIMITIVES (STRICTLY APPEND-ONLY + READ)
// ==========================================

export const appendTeacherLedgerEntry = async (
  data: Prisma.TeacherLedgerEntryUncheckedCreateInput,
  tx: PrismaTransactionClient
): Promise<TeacherLedgerEntryPayload> =>
  tx.teacherLedgerEntry.create({
    data,
    select: TEACHER_LEDGER_ENTRY_SELECT
  })

export const findTeacherLedgerEntriesByEarning = async (
  earningId: string,
  tx?: PrismaTransactionClient
): Promise<TeacherLedgerEntryPayload[]> =>
  (tx ?? prisma).teacherLedgerEntry.findMany({
    where: { earningId },
    select: TEACHER_LEDGER_ENTRY_SELECT,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
  })

export const findTeacherLedgerEntriesByTeacher = async (
  teacherId: string,
  options?: { take?: number; skip?: number },
  tx?: PrismaTransactionClient
): Promise<TeacherLedgerEntryPayload[]> =>
  (tx ?? prisma).teacherLedgerEntry.findMany({
    where: { teacherId },
    select: TEACHER_LEDGER_ENTRY_SELECT,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    ...(options?.take !== undefined ? { take: options.take } : {}),
    ...(options?.skip !== undefined ? { skip: options.skip } : {})
  })

// ==========================================
// 6. WALLET & PLATFORM AGGREGATION PRIMITIVES (STEP 09.3 — READ-ONLY EXACT SQL)
// ==========================================

export interface TeacherLedgerAggregateRow {
  pendingDelta: string
  availableDelta: string
  reservedDelta: string
  paidOutDelta: string
  entryCount: number
}

export interface TeacherEarningAggregateRow {
  lifetimeRecognized: string
  pendingAmount: string
  availableAmount: string
  totalCount: number
  pendingCount: number
  availableCount: number
}

export interface PlatformEarningAggregateRow extends TeacherEarningAggregateRow {
  commissionBase: string
  platformAllocations: string
}

export interface PerTeacherReconciliationBucketRow {
  teacherId: string
  expectedPending: string
  expectedAvailable: string
  expectedReserved: string
  expectedPaidOut: string
  actualPending: string
  actualAvailable: string
  actualReserved: string
  actualPaidOut: string
}

export const aggregateTeacherLedgerBalances = async (
  teacherId: string,
  tx?: PrismaTransactionClient
): Promise<TeacherLedgerAggregateRow> => {
  const rows = await (tx ?? prisma).$queryRaw<
    Array<{
      pending_delta: string
      available_delta: string
      reserved_delta: string
      paid_out_delta: string
      entry_count: bigint
    }>
  >`
    SELECT COALESCE(SUM(pending_delta), 0)::text AS pending_delta,
           COALESCE(SUM(available_delta), 0)::text AS available_delta,
           COALESCE(SUM(reserved_delta), 0)::text AS reserved_delta,
           COALESCE(SUM(paid_out_delta), 0)::text AS paid_out_delta,
           COUNT(*)::bigint AS entry_count
      FROM "teacher_ledger_entries"
     WHERE teacher_id = ${teacherId}::uuid
  `
  const row = rows[0]
  return {
    pendingDelta: row?.pending_delta ?? '0',
    availableDelta: row?.available_delta ?? '0',
    reservedDelta: row?.reserved_delta ?? '0',
    paidOutDelta: row?.paid_out_delta ?? '0',
    entryCount: Number(row?.entry_count ?? 0n)
  }
}

export const aggregateTeacherEarningSummary = async (
  teacherId: string,
  tx?: PrismaTransactionClient
): Promise<TeacherEarningAggregateRow> => {
  const rows = await (tx ?? prisma).$queryRaw<
    Array<{
      lifetime_recognized: string
      pending_amount: string
      available_amount: string
      total_count: bigint
      pending_count: bigint
      available_count: bigint
    }>
  >`
    SELECT COALESCE(SUM(teacher_amount), 0)::text AS lifetime_recognized,
           COALESCE(SUM(CASE WHEN status = 'pending'::"teacher_earning_statuses" THEN teacher_amount ELSE 0 END), 0)::text AS pending_amount,
           COALESCE(SUM(CASE WHEN status = 'available'::"teacher_earning_statuses" THEN teacher_amount ELSE 0 END), 0)::text AS available_amount,
           COUNT(*)::bigint AS total_count,
           COUNT(*) FILTER (WHERE status = 'pending'::"teacher_earning_statuses")::bigint AS pending_count,
           COUNT(*) FILTER (WHERE status = 'available'::"teacher_earning_statuses")::bigint AS available_count
      FROM "teacher_earnings"
     WHERE teacher_id = ${teacherId}::uuid
  `
  const row = rows[0]
  return {
    lifetimeRecognized: row?.lifetime_recognized ?? '0',
    pendingAmount: row?.pending_amount ?? '0',
    availableAmount: row?.available_amount ?? '0',
    totalCount: Number(row?.total_count ?? 0n),
    pendingCount: Number(row?.pending_count ?? 0n),
    availableCount: Number(row?.available_count ?? 0n)
  }
}

export const aggregatePlatformLedgerLiabilities = async (
  tx?: PrismaTransactionClient
): Promise<TeacherLedgerAggregateRow> => {
  const rows = await (tx ?? prisma).$queryRaw<
    Array<{
      pending_delta: string
      available_delta: string
      reserved_delta: string
      paid_out_delta: string
      entry_count: bigint
    }>
  >`
    SELECT COALESCE(SUM(pending_delta), 0)::text AS pending_delta,
           COALESCE(SUM(available_delta), 0)::text AS available_delta,
           COALESCE(SUM(reserved_delta), 0)::text AS reserved_delta,
           COALESCE(SUM(paid_out_delta), 0)::text AS paid_out_delta,
           COUNT(*)::bigint AS entry_count
      FROM "teacher_ledger_entries"
  `
  const row = rows[0]
  return {
    pendingDelta: row?.pending_delta ?? '0',
    availableDelta: row?.available_delta ?? '0',
    reservedDelta: row?.reserved_delta ?? '0',
    paidOutDelta: row?.paid_out_delta ?? '0',
    entryCount: Number(row?.entry_count ?? 0n)
  }
}

export const aggregatePlatformEarningTotals = async (
  tx?: PrismaTransactionClient
): Promise<PlatformEarningAggregateRow> => {
  const rows = await (tx ?? prisma).$queryRaw<
    Array<{
      commission_base: string
      lifetime_recognized: string
      platform_allocations: string
      pending_amount: string
      available_amount: string
      total_count: bigint
      pending_count: bigint
      available_count: bigint
    }>
  >`
    SELECT COALESCE(SUM(commission_base), 0)::text AS commission_base,
           COALESCE(SUM(teacher_amount), 0)::text AS lifetime_recognized,
           COALESCE(SUM(platform_amount), 0)::text AS platform_allocations,
           COALESCE(SUM(CASE WHEN status = 'pending'::"teacher_earning_statuses" THEN teacher_amount ELSE 0 END), 0)::text AS pending_amount,
           COALESCE(SUM(CASE WHEN status = 'available'::"teacher_earning_statuses" THEN teacher_amount ELSE 0 END), 0)::text AS available_amount,
           COUNT(*)::bigint AS total_count,
           COUNT(*) FILTER (WHERE status = 'pending'::"teacher_earning_statuses")::bigint AS pending_count,
           COUNT(*) FILTER (WHERE status = 'available'::"teacher_earning_statuses")::bigint AS available_count
      FROM "teacher_earnings"
  `
  const row = rows[0]
  return {
    commissionBase: row?.commission_base ?? '0',
    lifetimeRecognized: row?.lifetime_recognized ?? '0',
    platformAllocations: row?.platform_allocations ?? '0',
    pendingAmount: row?.pending_amount ?? '0',
    availableAmount: row?.available_amount ?? '0',
    totalCount: Number(row?.total_count ?? 0n),
    pendingCount: Number(row?.pending_count ?? 0n),
    availableCount: Number(row?.available_count ?? 0n)
  }
}

export const aggregatePerTeacherReconciliationBuckets = async (
  tx?: PrismaTransactionClient
): Promise<PerTeacherReconciliationBucketRow[]> => {
  const rows = await (tx ?? prisma).$queryRaw<
    Array<{
      teacher_id: string
      expected_pending: string
      expected_available: string
      expected_reserved: string
      expected_paid_out: string
      actual_pending: string
      actual_available: string
      actual_reserved: string
      actual_paid_out: string
    }>
  >`
    WITH earning_agg AS (
      SELECT teacher_id,
             COALESCE(SUM(CASE WHEN status = 'pending'::"teacher_earning_statuses" THEN teacher_amount ELSE 0 END), 0) AS expected_pending,
             COALESCE(SUM(CASE WHEN status = 'available'::"teacher_earning_statuses" THEN teacher_amount ELSE 0 END), 0) AS total_available_earnings
        FROM "teacher_earnings"
       GROUP BY teacher_id
    ),
    payout_agg AS (
      SELECT teacher_id,
             COALESCE(SUM(CASE WHEN status IN ('requested'::"teacher_payout_statuses", 'approved'::"teacher_payout_statuses") THEN amount ELSE 0 END), 0) AS expected_reserved,
             COALESCE(SUM(CASE WHEN status = 'paid'::"teacher_payout_statuses" THEN amount ELSE 0 END), 0) AS expected_paid_out
        FROM "teacher_payouts"
       GROUP BY teacher_id
    ),
    ledger_agg AS (
      SELECT teacher_id,
             COALESCE(SUM(pending_delta), 0) AS actual_pending,
             COALESCE(SUM(available_delta), 0) AS actual_available,
             COALESCE(SUM(reserved_delta), 0) AS actual_reserved,
             COALESCE(SUM(paid_out_delta), 0) AS actual_paid_out
        FROM "teacher_ledger_entries"
       GROUP BY teacher_id
    ),
    all_teachers AS (
      SELECT teacher_id FROM earning_agg
      UNION
      SELECT teacher_id FROM payout_agg
      UNION
      SELECT teacher_id FROM ledger_agg
    )
    SELECT t.teacher_id::text AS teacher_id,
           COALESCE(e.expected_pending, 0)::text AS expected_pending,
           (COALESCE(e.total_available_earnings, 0) - COALESCE(p.expected_reserved, 0) - COALESCE(p.expected_paid_out, 0))::text AS expected_available,
           COALESCE(p.expected_reserved, 0)::text AS expected_reserved,
           COALESCE(p.expected_paid_out, 0)::text AS expected_paid_out,
           COALESCE(l.actual_pending, 0)::text AS actual_pending,
           COALESCE(l.actual_available, 0)::text AS actual_available,
           COALESCE(l.actual_reserved, 0)::text AS actual_reserved,
           COALESCE(l.actual_paid_out, 0)::text AS actual_paid_out
      FROM all_teachers t
      LEFT JOIN earning_agg e ON e.teacher_id = t.teacher_id
      LEFT JOIN payout_agg p ON p.teacher_id = t.teacher_id
      LEFT JOIN ledger_agg l ON l.teacher_id = t.teacher_id
     ORDER BY t.teacher_id ASC
  `
  return rows.map((r) => ({
    teacherId: r.teacher_id,
    expectedPending: r.expected_pending,
    expectedAvailable: r.expected_available,
    expectedReserved: r.expected_reserved,
    expectedPaidOut: r.expected_paid_out,
    actualPending: r.actual_pending,
    actualAvailable: r.actual_available,
    actualReserved: r.actual_reserved,
    actualPaidOut: r.actual_paid_out
  }))
}

export const queryTeacherLedgerEntries = async (
  filter: {
    teacherId?: string
    earningId?: string
    payoutId?: string
    entryType?: Prisma.EnumETeacherLedgerEntryTypeFilter['equals']
    from?: Date
    to?: Date
    skip: number
    take: number
  },
  tx?: PrismaTransactionClient
): Promise<{ items: TeacherLedgerEntryPayload[]; total: number }> => {
  const client = tx ?? prisma
  const where: Prisma.TeacherLedgerEntryWhereInput = {}
  if (filter.teacherId) where.teacherId = filter.teacherId
  if (filter.earningId) where.earningId = filter.earningId
  if (filter.payoutId) where.payoutId = filter.payoutId
  if (filter.entryType) where.entryType = filter.entryType
  if (filter.from || filter.to) {
    where.createdAt = {
      ...(filter.from ? { gte: filter.from } : {}),
      ...(filter.to ? { lte: filter.to } : {})
    }
  }

  const [items, total] = await Promise.all([
    client.teacherLedgerEntry.findMany({
      where,
      select: TEACHER_LEDGER_ENTRY_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: filter.skip,
      take: filter.take
    }),
    client.teacherLedgerEntry.count({ where })
  ])
  return { items, total }
}

// ==========================================
// 7. EARNINGS RELEASE PRIMITIVES (STEP 09.3 — EARNING-LEVEL LOCKING)
// ==========================================

export const lockTeacherEarningForRelease = async (
  earningId: string,
  tx: PrismaTransactionClient
): Promise<boolean> => {
  await lockPaymentKey(`earning-release:${earningId}`, tx)
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id::text AS id
      FROM "teacher_earnings"
     WHERE id = ${earningId}::uuid
       FOR UPDATE
  `
  return rows.length === 1
}

export const findTeacherEarningWithLedgerById = async (earningId: string, tx?: PrismaTransactionClient) =>
  (tx ?? prisma).teacherEarning.findUnique({
    where: { id: earningId },
    select: {
      ...TEACHER_EARNING_SELECT,
      ledgerEntries: {
        select: TEACHER_LEDGER_ENTRY_SELECT,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
      }
    }
  })

export const markTeacherEarningReleasedTx = async (
  earningId: string,
  releasedAt: Date,
  tx: PrismaTransactionClient
): Promise<boolean> => {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    UPDATE "teacher_earnings"
       SET status = 'available'::"teacher_earning_statuses",
           released_at = ${releasedAt},
           updated_at = (clock_timestamp() AT TIME ZONE 'UTC')
     WHERE id = ${earningId}::uuid
       AND status = 'pending'::"teacher_earning_statuses"
       AND teacher_amount > 0
       AND available_at <= ${releasedAt}
    RETURNING id::text AS id
  `
  return rows.length === 1
}

export interface DuePendingEarningCandidate {
  id: string
  availableAt: Date
}

export const findDuePendingEarningCandidates = async (
  params: { cutoffAt: Date; limit: number; excludeIds?: string[] },
  tx?: PrismaTransactionClient
): Promise<DuePendingEarningCandidate[]> => {
  const client = tx ?? prisma
  const excludeIds = params.excludeIds ?? []
  if (excludeIds.length === 0) {
    return client.$queryRaw<DuePendingEarningCandidate[]>`
      SELECT id::text AS id,
             available_at AS "availableAt"
        FROM "teacher_earnings"
       WHERE status = 'pending'::"teacher_earning_statuses"
         AND teacher_amount > 0
         AND available_at <= ${params.cutoffAt}
       ORDER BY available_at ASC, id ASC
       LIMIT ${params.limit}
    `
  }

  return client.$queryRaw<DuePendingEarningCandidate[]>`
    SELECT id::text AS id,
           available_at AS "availableAt"
      FROM "teacher_earnings"
     WHERE status = 'pending'::"teacher_earning_statuses"
       AND teacher_amount > 0
       AND available_at <= ${params.cutoffAt}
       AND NOT (id = ANY(${excludeIds}::uuid[]))
     ORDER BY available_at ASC, id ASC
     LIMIT ${params.limit}
  `
}

export interface DuePendingBacklogMetrics {
  dueCount: number
  overdueCount: number
  oldestDueAvailableAt: Date | null
}

export const getDuePendingBacklogMetrics = async (
  params: { cutoffAt: Date; overdueCutoffAt: Date },
  tx?: PrismaTransactionClient
): Promise<DuePendingBacklogMetrics> => {
  const rows = await (tx ?? prisma).$queryRaw<
    Array<{
      due_count: bigint
      overdue_count: bigint
      oldest_available_at: Date | null
    }>
  >`
    SELECT COUNT(*)::bigint AS due_count,
           COUNT(*) FILTER (WHERE available_at <= ${params.overdueCutoffAt})::bigint AS overdue_count,
           MIN(available_at) AS oldest_available_at
      FROM "teacher_earnings"
     WHERE status = 'pending'::"teacher_earning_statuses"
       AND teacher_amount > 0
       AND available_at <= ${params.cutoffAt}
  `
  const row = rows[0]
  return {
    dueCount: Number(row?.due_count ?? 0n),
    overdueCount: Number(row?.overdue_count ?? 0n),
    oldestDueAvailableAt: row?.oldest_available_at ?? null
  }
}

// ==========================================
// 8. READ-ONLY RECONCILIATION PRIMITIVES (STEP 09.3)
// ==========================================

export const countReconciliationUniverse = async (
  params: { from?: Date; to?: Date },
  tx: PrismaTransactionClient
): Promise<{ totalOrders: number; totalEarnings: number; totalPayouts: number; totalLedgerEntries: number }> => {
  const orderWhere: Prisma.OrderWhereInput =
    params.from || params.to
      ? {
          createdAt: {
            ...(params.from ? { gte: params.from } : {}),
            ...(params.to ? { lte: params.to } : {})
          }
        }
      : {}
  const earningWhere: Prisma.TeacherEarningWhereInput =
    params.from || params.to
      ? {
          recognizedAt: {
            ...(params.from ? { gte: params.from } : {}),
            ...(params.to ? { lte: params.to } : {})
          }
        }
      : {}
  const payoutWhere: Prisma.TeacherPayoutWhereInput =
    params.from || params.to
      ? {
          createdAt: {
            ...(params.from ? { gte: params.from } : {}),
            ...(params.to ? { lte: params.to } : {})
          }
        }
      : {}
  const ledgerWhere: Prisma.TeacherLedgerEntryWhereInput =
    params.from || params.to
      ? {
          createdAt: {
            ...(params.from ? { gte: params.from } : {}),
            ...(params.to ? { lte: params.to } : {})
          }
        }
      : {}

  const [totalOrders, totalEarnings, totalPayouts, totalLedgerEntries] = await Promise.all([
    tx.order.count({ where: orderWhere }),
    tx.teacherEarning.count({ where: earningWhere }),
    tx.teacherPayout.count({ where: payoutWhere }),
    tx.teacherLedgerEntry.count({ where: ledgerWhere })
  ])
  return { totalOrders, totalEarnings, totalPayouts, totalLedgerEntries }
}

const RECONCILIATION_QUERY_CHUNK_SIZE = 500

export const findOrdersForReconciliation = async (
  params: { from?: Date; to?: Date; limit: number },
  tx: PrismaTransactionClient
) => {
  const where =
    params.from || params.to
      ? {
          createdAt: {
            ...(params.from ? { gte: params.from } : {}),
            ...(params.to ? { lte: params.to } : {})
          }
        }
      : undefined
  const results = []
  let offset = 0
  while (results.length < params.limit) {
    const take = Math.min(RECONCILIATION_QUERY_CHUNK_SIZE, params.limit - results.length)
    const chunk = await tx.order.findMany({
      where,
      select: {
        id: true,
        code: true,
        userId: true,
        courseId: true,
        amount: true,
        discount: true,
        total: true,
        status: true,
        paymentMethod: true,
        paidAt: true,
        createdAt: true,
        course: {
          select: {
            id: true,
            authorId: true
          }
        },
        paymentTransactions: {
          select: {
            id: true,
            status: true,
            transferAmount: true,
            processedAt: true
          }
        },
        teacherEarning: {
          select: {
            ...TEACHER_EARNING_SELECT,
            ledgerEntries: {
              select: TEACHER_LEDGER_ENTRY_SELECT,
              orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
            }
          }
        }
      },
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

export const findTeacherEarningsForReconciliation = async (
  params: { from?: Date; to?: Date; limit: number },
  tx: PrismaTransactionClient
) => {
  const where =
    params.from || params.to
      ? {
          recognizedAt: {
            ...(params.from ? { gte: params.from } : {}),
            ...(params.to ? { lte: params.to } : {})
          }
        }
      : undefined
  const results = []
  let offset = 0
  while (results.length < params.limit) {
    const take = Math.min(RECONCILIATION_QUERY_CHUNK_SIZE, params.limit - results.length)
    const chunk = await tx.teacherEarning.findMany({
      where,
      select: {
        ...TEACHER_EARNING_SELECT,
        order: {
          select: {
            id: true,
            userId: true,
            courseId: true,
            amount: true,
            discount: true,
            total: true,
            status: true,
            paymentMethod: true,
            paidAt: true
          }
        },
        paymentTransaction: {
          select: {
            id: true,
            orderId: true,
            status: true,
            transferAmount: true
          }
        },
        commissionPolicy: {
          select: COMMISSION_POLICY_SELECT
        },
        ledgerEntries: {
          select: TEACHER_LEDGER_ENTRY_SELECT,
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
        }
      },
      orderBy: [{ recognizedAt: 'asc' }, { id: 'asc' }],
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
// 9. HTTP API READ-ONLY QUERY & STATISTICS PRIMITIVES (STEP 09.4)
// ==========================================

export const queryTeacherEarningsPaginated = async (
  filter: {
    teacherId?: string
    courseId?: string
    status?: 'PENDING' | 'AVAILABLE'
    from?: Date
    to?: Date
    sortBy: 'recognizedAt' | 'availableAt' | 'teacherAmount'
    order: 'asc' | 'desc'
    skip: number
    take: number
  },
  tx?: PrismaTransactionClient
) => {
  const client = tx ?? prisma
  const where: Prisma.TeacherEarningWhereInput = {}
  if (filter.teacherId) where.teacherId = filter.teacherId
  if (filter.courseId) where.originalCourseId = filter.courseId
  if (filter.status) where.status = filter.status
  if (filter.from || filter.to) {
    where.recognizedAt = {
      ...(filter.from ? { gte: filter.from } : {}),
      ...(filter.to ? { lt: filter.to } : {})
    }
  }

  const orderBy: Prisma.TeacherEarningOrderByWithRelationInput[] = [{ [filter.sortBy]: filter.order }, { id: 'desc' }]

  const [items, total] = await Promise.all([
    client.teacherEarning.findMany({
      where,
      select: {
        ...TEACHER_EARNING_SELECT,
        order: { select: { code: true } },
        teacher: { select: { id: true, username: true, email: true, status: true } }
      },
      orderBy,
      skip: filter.skip,
      take: filter.take
    }),
    client.teacherEarning.count({ where })
  ])

  return { items, total }
}

/**
 * Loads a single TeacherEarning detail with strictly sanitized related evidence.
 * NEVER selects PaymentTransaction.rawPayload, accountNumber, subAccount, or referenceCode.
 */
export const findTeacherEarningDetailById = async (earningId: string, tx?: PrismaTransactionClient) =>
  (tx ?? prisma).teacherEarning.findUnique({
    where: { id: earningId },
    select: {
      ...TEACHER_EARNING_SELECT,
      order: { select: { code: true } },
      teacher: { select: { id: true, username: true, email: true, status: true } },
      paymentTransaction: {
        select: {
          id: true,
          status: true,
          transferAmount: true,
          processedAt: true
        }
      },
      commissionPolicy: {
        select: {
          id: true,
          version: true,
          name: true,
          teacherRateBps: true,
          platformRateBps: true,
          holdingPeriodDays: true
        }
      },
      ledgerEntries: {
        select: TEACHER_LEDGER_ENTRY_SELECT,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
      }
    }
  })

export interface EarningsStatisticsAggregateResult {
  periodSummary: {
    totalCommissionBase: string
    totalTeacherEarnings: string
    totalPlatformShare: string
    earningCount: number
  }
  timeline: Array<{
    date: string
    teacherEarnings: string
    platformShare: string
    earningCount: number
  }>
  byCourse: Array<{
    courseId: string
    courseTitle: string
    teacherEarnings: string
    earningCount: number
  }>
}

export const aggregateEarningsForStatistics = async (
  params: {
    teacherId?: string
    courseId?: string
    startDate?: Date
    endDate?: Date
    granularity: 'day' | 'month'
    timezone: 'Asia/Ho_Chi_Minh' | 'UTC'
    includeByCourse?: boolean
  },
  tx?: PrismaTransactionClient
): Promise<EarningsStatisticsAggregateResult> => {
  const client = tx ?? prisma
  const tz = params.timezone === 'UTC' ? 'UTC' : 'Asia/Ho_Chi_Minh'
  const dateFmt = params.granularity === 'month' ? 'YYYY-MM' : 'YYYY-MM-DD'
  const truncSql =
    params.granularity === 'month'
      ? Prisma.sql`DATE_TRUNC('month', (recognized_at AT TIME ZONE 'UTC') AT TIME ZONE ${tz})`
      : Prisma.sql`DATE_TRUNC('day', (recognized_at AT TIME ZONE 'UTC') AT TIME ZONE ${tz})`

  const conditions: Prisma.Sql[] = [Prisma.sql`1 = 1`]
  if (params.teacherId) {
    conditions.push(Prisma.sql`teacher_id = ${params.teacherId}::uuid`)
  }
  if (params.courseId) {
    conditions.push(Prisma.sql`original_course_id = ${params.courseId}::uuid`)
  }
  if (params.startDate) {
    conditions.push(Prisma.sql`(recognized_at AT TIME ZONE 'UTC') >= ${params.startDate}`)
  }
  if (params.endDate) {
    conditions.push(Prisma.sql`(recognized_at AT TIME ZONE 'UTC') < ${params.endDate}`)
  }
  const whereSql = Prisma.join(conditions, ' AND ')

  const [summaryRows, timelineRows, byCourseRows] = await Promise.all([
    client.$queryRaw<
      Array<{
        total_commission_base: string
        total_teacher_earnings: string
        total_platform_share: string
        earning_count: bigint
      }>
    >`
      SELECT COALESCE(SUM(commission_base), 0)::text AS total_commission_base,
             COALESCE(SUM(teacher_amount), 0)::text AS total_teacher_earnings,
             COALESCE(SUM(platform_amount), 0)::text AS total_platform_share,
             COUNT(*)::bigint AS earning_count
        FROM "teacher_earnings"
       WHERE ${whereSql}
    `,
    client.$queryRaw<
      Array<{
        date: string
        teacher_earnings: string
        platform_share: string
        earning_count: bigint
      }>
    >`
      WITH bucketed AS (
        SELECT ${truncSql} AS bucket,
               teacher_amount,
               platform_amount
          FROM "teacher_earnings"
         WHERE ${whereSql}
      )
      SELECT TO_CHAR(bucket, ${dateFmt}) AS date,
             COALESCE(SUM(teacher_amount), 0)::text AS teacher_earnings,
             COALESCE(SUM(platform_amount), 0)::text AS platform_share,
             COUNT(*)::bigint AS earning_count
        FROM bucketed
       GROUP BY bucket
       ORDER BY bucket ASC
    `,
    params.includeByCourse
      ? client.$queryRaw<
          Array<{
            course_id: string
            course_title: string
            teacher_earnings: string
            earning_count: bigint
          }>
        >`
          SELECT original_course_id::text AS course_id,
                 MAX(course_title_snapshot) AS course_title,
                 COALESCE(SUM(teacher_amount), 0)::text AS teacher_earnings,
                 COUNT(*)::bigint AS earning_count
            FROM "teacher_earnings"
           WHERE ${whereSql}
           GROUP BY original_course_id
           ORDER BY SUM(teacher_amount) DESC, original_course_id ASC
        `
      : Promise.resolve([])
  ])

  const s = summaryRows[0]
  return {
    periodSummary: {
      totalCommissionBase: s?.total_commission_base ?? '0',
      totalTeacherEarnings: s?.total_teacher_earnings ?? '0',
      totalPlatformShare: s?.total_platform_share ?? '0',
      earningCount: Number(s?.earning_count ?? 0n)
    },
    timeline: timelineRows.map((r) => ({
      date: r.date,
      teacherEarnings: r.teacher_earnings,
      platformShare: r.platform_share,
      earningCount: Number(r.earning_count)
    })),
    byCourse: byCourseRows.map((r) => ({
      courseId: r.course_id,
      courseTitle: r.course_title,
      teacherEarnings: r.teacher_earnings,
      earningCount: Number(r.earning_count)
    }))
  }
}
