import { Prisma } from '@prisma/client'
import { prisma, PrismaTransactionClient } from '~/config/prisma'
import {
  COMMISSION_CURRENCY_VND,
  CommissionIntegrityError,
  CommissionNotFoundError,
  CommissionValidationError,
  TeacherLedgerEntrySerialized,
  TeacherLedgerQueryInput,
  teacherLedgerQuerySchema
} from '~/models/commission.model'
import {
  TeacherLedgerEntryPayload,
  findTeacherEarningWithLedgerById,
  queryTeacherLedgerEntries
} from '~/repositories/commission.repository'
import { formatSignedVndDeltaString } from '~/utils/commissionMoney'
import { normalizeUUID } from '~/utils/uuid'

/**
 * TMDEMY — READ-ONLY TEACHER LEDGER QUERY SERVICE (STEP 09.3)
 *
 * Provides bounded, deterministically sorted (`createdAt DESC, id DESC`),
 * canonical whole-VND string serialized ledger reads.
 * Strictly read-only: NO update, delete, or adjustment operations exist.
 */

export interface PaginatedTeacherLedgerResult {
  items: TeacherLedgerEntrySerialized[]
  pagination: {
    page: number
    limit: number
    total: number
    totalPages: number
  }
}

export const serializeTeacherLedgerEntry = (row: TeacherLedgerEntryPayload): TeacherLedgerEntrySerialized => {
  if (row.currency !== COMMISSION_CURRENCY_VND) {
    throw new CommissionIntegrityError('UNSUPPORTED_LEDGER_CURRENCY', `Unsupported ledger currency: ${row.currency}`)
  }

  return {
    id: row.id,
    teacherId: row.teacherId,
    earningId: row.earningId,
    payoutId: row.payoutId,
    entryType: row.entryType,
    currency: COMMISSION_CURRENCY_VND,
    pendingDelta: formatSignedVndDeltaString(row.pendingDelta, 'pendingDelta'),
    availableDelta: formatSignedVndDeltaString(row.availableDelta, 'availableDelta'),
    reservedDelta: formatSignedVndDeltaString(row.reservedDelta, 'reservedDelta'),
    paidOutDelta: formatSignedVndDeltaString(row.paidOutDelta, 'paidOutDelta'),
    idempotencyKey: row.idempotencyKey,
    reason: row.reason,
    createdById: row.createdById,
    createdAt: row.createdAt
  }
}

export const queryTeacherLedgerEntriesTx = async (
  input: TeacherLedgerQueryInput,
  tx: PrismaTransactionClient
): Promise<PaginatedTeacherLedgerResult> => {
  if (!tx) {
    throw new CommissionValidationError('TRANSACTION_REQUIRED', 'queryTeacherLedgerEntriesTx requires an active tx')
  }
  const parsed = teacherLedgerQuerySchema.safeParse(input)
  if (!parsed.success) {
    throw new CommissionValidationError(
      'INVALID_LEDGER_QUERY',
      parsed.error.issues[0]?.message ?? 'Invalid ledger query parameters'
    )
  }

  const { teacherId, earningId, payoutId, entryType, from, to, page, limit } = parsed.data
  const skip = (page - 1) * limit

  const { items, total } = await queryTeacherLedgerEntries(
    {
      teacherId: teacherId ? normalizeUUID(teacherId, 'teacherId') : undefined,
      earningId: earningId ? normalizeUUID(earningId, 'earningId') : undefined,
      payoutId: payoutId ? normalizeUUID(payoutId, 'payoutId') : undefined,
      entryType,
      from,
      to,
      skip,
      take: limit
    },
    tx
  )

  return {
    items: items.map(serializeTeacherLedgerEntry),
    pagination: {
      page,
      limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / limit)
    }
  }
}

export const queryTeacherLedgerEntriesService = async (
  input: TeacherLedgerQueryInput
): Promise<PaginatedTeacherLedgerResult> =>
  prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`
      return queryTeacherLedgerEntriesTx(input, tx)
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      maxWait: 10000,
      timeout: 20000
    }
  )

export const getTeacherLedgerEntriesByEarningService = async (
  earningIdInput: string,
  options?: { expectedTeacherId?: string }
): Promise<TeacherLedgerEntrySerialized[]> => {
  const earningId = normalizeUUID(earningIdInput, 'earningId')
  const expectedTeacherId = options?.expectedTeacherId
    ? normalizeUUID(options.expectedTeacherId, 'expectedTeacherId')
    : undefined

  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`
      const earning = await findTeacherEarningWithLedgerById(earningId, tx)
      if (!earning) {
        throw new CommissionNotFoundError('EARNING_NOT_FOUND', 'TeacherEarning not found')
      }
      if (expectedTeacherId && earning.teacherId !== expectedTeacherId) {
        throw new CommissionNotFoundError('EARNING_NOT_FOUND', 'TeacherEarning not accessible for specified teacher')
      }
      return earning.ledgerEntries.map(serializeTeacherLedgerEntry)
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      maxWait: 10000,
      timeout: 20000
    }
  )
}
