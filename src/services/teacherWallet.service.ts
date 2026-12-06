import { Prisma } from '@prisma/client'
import { prisma, PrismaTransactionClient } from '~/config/prisma'
import {
  COMMISSION_CURRENCY_VND,
  CommissionIntegrityError,
  CommissionNotFoundError,
  CommissionValidationError,
  TeacherWalletBalance
} from '~/models/commission.model'
import {
  aggregatePlatformEarningTotals,
  aggregatePlatformLedgerLiabilities,
  aggregateTeacherEarningSummary,
  aggregateTeacherLedgerBalances,
  getDbAuthoritativeTimestamp
} from '~/repositories/commission.repository'
import { aggregatePlatformPayoutTotals, aggregateTeacherPayoutSummary } from '~/repositories/teacherPayout.repository'
import { emitCommissionDiagnostic } from '~/services/commissionDiagnostics.service'
import { formatWholeVndString, parseSignedWholeVndBigInt } from '~/utils/commissionMoney'
import { normalizeUUID } from '~/utils/uuid'

/**
 * TMDEMY — LEDGER-DERIVED TEACHER WALLET & PLATFORM LIABILITY SERVICE (STEP 09.3)
 *
 * Strictly read-only. Never writes to any table, never creates a mutable TeacherWallet
 * row, never triggers lazy holding-period releases, and never hides negative balances
 * or reconciliation drift with Math.max(0, ...).
 *
 * Authoritative source of wallet buckets: `teacher_ledger_entries` (exact SQL SUM).
 * Independent cross-check source: `teacher_earnings` (lifetime recognized & bucket totals).
 */

export interface PlatformTeacherLiabilities {
  currency: 'VND'
  commissionBase: string
  teacherAllocations: string
  platformAllocations: string
  pendingBalance: string
  availableBalance: string
  reservedBalance: string
  paidOutBalance: string
  lifetimeRecognizedEarnings: string
  outstandingLiability: string
  asOf: string
  counts: {
    totalEarnings: number
    pendingEarnings: number
    availableEarnings: number
    ledgerEntries: number
  }
}

const runReadOnlyConsistentSnapshot = async <T>(work: (tx: PrismaTransactionClient) => Promise<T>): Promise<T> =>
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

const parseExactMoney = (raw: string, fieldName: string): bigint => {
  try {
    return parseSignedWholeVndBigInt(raw, fieldName)
  } catch (error: unknown) {
    throw new CommissionIntegrityError(
      'WALLET_NON_INTEGER_AGGREGATE',
      error instanceof Error ? error.message : `${fieldName} aggregate is not a valid whole-VND integer`
    )
  }
}

/**
 * Transaction-aware wallet balance calculation for a single Teacher.
 * Must be executed inside an existing transaction (typically RepeatableRead READ ONLY).
 *
 * Distinguishes:
 * - Missing user -> CommissionNotFoundError('TEACHER_NOT_FOUND')
 * - Existing Teacher (ACTIVE or INACTIVE) with 0 earnings -> exact zero balances
 * - Corrupted ledger/earning invariant breach -> emits diagnostic & throws CommissionIntegrityError
 */
export const getTeacherWalletBalanceTx = async (
  teacherIdInput: string,
  tx: PrismaTransactionClient
): Promise<TeacherWalletBalance> => {
  if (!tx) {
    throw new CommissionValidationError('TRANSACTION_REQUIRED', 'getTeacherWalletBalanceTx requires an active tx')
  }
  const teacherId = normalizeUUID(teacherIdInput, 'teacherId')

  const teacher = await tx.user.findUnique({
    where: { id: teacherId },
    select: { id: true, role: true, status: true }
  })
  if (!teacher) {
    throw new CommissionNotFoundError('TEACHER_NOT_FOUND', 'Teacher user does not exist')
  }

  const [asOfDate, ledgerAgg, earningAgg, payoutAgg] = await Promise.all([
    getDbAuthoritativeTimestamp(tx),
    aggregateTeacherLedgerBalances(teacherId, tx),
    aggregateTeacherEarningSummary(teacherId, tx),
    aggregateTeacherPayoutSummary(teacherId, tx)
  ])

  const pending = parseExactMoney(ledgerAgg.pendingDelta, 'pendingBalance')
  const available = parseExactMoney(ledgerAgg.availableDelta, 'availableBalance')
  const reserved = parseExactMoney(ledgerAgg.reservedDelta, 'reservedBalance')
  const paidOut = parseExactMoney(ledgerAgg.paidOutDelta, 'paidOutBalance')

  const lifetimeRecognized = parseExactMoney(earningAgg.lifetimeRecognized, 'lifetimeRecognizedEarnings')
  const earningPending = parseExactMoney(earningAgg.pendingAmount, 'earningPending')
  const earningAvailable = parseExactMoney(earningAgg.availableAmount, 'earningAvailable')
  const payoutReserved = parseExactMoney(payoutAgg.reservedAmount, 'payoutReserved')
  const payoutPaidOut = parseExactMoney(payoutAgg.paidOutAmount, 'payoutPaidOut')

  // Strict financial invariants — NEVER mask negative values or silent drift
  if (pending < 0n || available < 0n || reserved < 0n || paidOut < 0n) {
    emitCommissionDiagnostic({
      event: 'wallet_integrity_discrepancy',
      teacherId,
      errorCode: 'NEGATIVE_WALLET_BALANCE'
    })
    throw new CommissionIntegrityError(
      'NEGATIVE_WALLET_BALANCE',
      `Teacher wallet balance cannot be negative (pending=${pending.toString()}, available=${available.toString()}, reserved=${reserved.toString()}, paidOut=${paidOut.toString()})`
    )
  }

  if (reserved !== payoutReserved || paidOut !== payoutPaidOut) {
    emitCommissionDiagnostic({
      event: 'wallet_integrity_discrepancy',
      teacherId,
      errorCode: 'WALLET_PAYOUT_CONSERVATION_MISMATCH'
    })
    throw new CommissionIntegrityError(
      'WALLET_PAYOUT_CONSERVATION_MISMATCH',
      `Teacher ledger payout buckets diverge from TeacherPayout records (ledgerReserved=${reserved.toString()}, payoutReserved=${payoutReserved.toString()}, ledgerPaidOut=${paidOut.toString()}, payoutPaidOut=${payoutPaidOut.toString()})`
    )
  }

  if (
    lifetimeRecognized !== pending + available + reserved + paidOut ||
    earningPending !== pending ||
    earningAvailable !== available + reserved + paidOut
  ) {
    emitCommissionDiagnostic({
      event: 'wallet_integrity_discrepancy',
      teacherId,
      errorCode: 'WALLET_EARNING_CONSERVATION_MISMATCH'
    })
    throw new CommissionIntegrityError(
      'WALLET_EARNING_CONSERVATION_MISMATCH',
      `Teacher ledger balances diverge from earning snapshots (ledgerTotal=${(pending + available + reserved + paidOut).toString()}, earnings=${lifetimeRecognized.toString()})`
    )
  }

  const outstandingLiability = pending + available + reserved

  return {
    currency: COMMISSION_CURRENCY_VND,
    pendingBalance: formatWholeVndString(pending, 'pendingBalance'),
    availableBalance: formatWholeVndString(available, 'availableBalance'),
    reservedBalance: formatWholeVndString(reserved, 'reservedBalance'),
    paidOutBalance: formatWholeVndString(paidOut, 'paidOutBalance'),
    lifetimeRecognizedEarnings: formatWholeVndString(lifetimeRecognized, 'lifetimeRecognizedEarnings'),
    outstandingLiability: formatWholeVndString(outstandingLiability, 'outstandingLiability'),
    asOf: asOfDate.toISOString(),
    counts: {
      totalEarnings: earningAgg.totalCount,
      pendingEarnings: earningAgg.pendingCount,
      availableEarnings: earningAgg.availableCount,
      ledgerEntries: ledgerAgg.entryCount
    }
  }
}

/**
 * Single-Teacher authoritative ledger-derived wallet balance inside a consistent
 * PostgreSQL RepeatableRead READ ONLY snapshot.
 */
export const getTeacherWalletBalanceService = async (teacherId: string): Promise<TeacherWalletBalance> =>
  runReadOnlyConsistentSnapshot((tx) => getTeacherWalletBalanceTx(teacherId, tx))

/**
 * Transaction-aware platform-wide Teacher liabilities derived from a single SQL
 * aggregation pass inside the caller's RepeatableRead READ ONLY snapshot.
 */
export const getPlatformTeacherLiabilitiesTx = async (
  tx: PrismaTransactionClient
): Promise<PlatformTeacherLiabilities> => {
  const [asOfDate, ledgerAgg, earningAgg, payoutAgg] = await Promise.all([
    getDbAuthoritativeTimestamp(tx),
    aggregatePlatformLedgerLiabilities(tx),
    aggregatePlatformEarningTotals(tx),
    aggregatePlatformPayoutTotals(tx)
  ])

  const pending = parseExactMoney(ledgerAgg.pendingDelta, 'platformPendingBalance')
  const available = parseExactMoney(ledgerAgg.availableDelta, 'platformAvailableBalance')
  const reserved = parseExactMoney(ledgerAgg.reservedDelta, 'platformReservedBalance')
  const paidOut = parseExactMoney(ledgerAgg.paidOutDelta, 'platformPaidOutBalance')

  const commissionBase = parseExactMoney(earningAgg.commissionBase, 'platformCommissionBase')
  const lifetimeRecognized = parseExactMoney(earningAgg.lifetimeRecognized, 'platformLifetimeRecognized')
  const platformAllocations = parseExactMoney(earningAgg.platformAllocations, 'platformAllocations')
  const earningPending = parseExactMoney(earningAgg.pendingAmount, 'platformEarningPending')
  const earningAvailable = parseExactMoney(earningAgg.availableAmount, 'platformEarningAvailable')
  const payoutReserved = parseExactMoney(payoutAgg.reservedAmount, 'platformPayoutReserved')
  const payoutPaidOut = parseExactMoney(payoutAgg.paidOutAmount, 'platformPayoutPaidOut')

  if (pending < 0n || available < 0n || reserved < 0n || paidOut < 0n) {
    emitCommissionDiagnostic({
      event: 'wallet_integrity_discrepancy',
      errorCode: 'NEGATIVE_PLATFORM_LIABILITY'
    })
    throw new CommissionIntegrityError(
      'NEGATIVE_PLATFORM_LIABILITY',
      `Platform liability balance cannot be negative (pending=${pending.toString()}, available=${available.toString()}, reserved=${reserved.toString()}, paidOut=${paidOut.toString()})`
    )
  }

  if (reserved !== payoutReserved || paidOut !== payoutPaidOut) {
    emitCommissionDiagnostic({
      event: 'wallet_integrity_discrepancy',
      errorCode: 'PLATFORM_PAYOUT_CONSERVATION_MISMATCH'
    })
    throw new CommissionIntegrityError(
      'PLATFORM_PAYOUT_CONSERVATION_MISMATCH',
      'Platform ledger payout buckets diverge from TeacherPayout totals'
    )
  }

  if (
    lifetimeRecognized !== pending + available + reserved + paidOut ||
    earningPending !== pending ||
    earningAvailable !== available + reserved + paidOut ||
    lifetimeRecognized + platformAllocations !== commissionBase
  ) {
    emitCommissionDiagnostic({
      event: 'wallet_integrity_discrepancy',
      errorCode: 'PLATFORM_LIABILITY_CONSERVATION_MISMATCH'
    })
    throw new CommissionIntegrityError(
      'PLATFORM_LIABILITY_CONSERVATION_MISMATCH',
      'Platform ledger liabilities diverge from TeacherEarning totals'
    )
  }

  const outstandingLiability = pending + available + reserved

  return {
    currency: COMMISSION_CURRENCY_VND,
    commissionBase: formatWholeVndString(commissionBase, 'commissionBase'),
    teacherAllocations: formatWholeVndString(lifetimeRecognized, 'teacherAllocations'),
    platformAllocations: formatWholeVndString(platformAllocations, 'platformAllocations'),
    pendingBalance: formatWholeVndString(pending, 'pendingBalance'),
    availableBalance: formatWholeVndString(available, 'availableBalance'),
    reservedBalance: formatWholeVndString(reserved, 'reservedBalance'),
    paidOutBalance: formatWholeVndString(paidOut, 'paidOutBalance'),
    lifetimeRecognizedEarnings: formatWholeVndString(lifetimeRecognized, 'lifetimeRecognizedEarnings'),
    outstandingLiability: formatWholeVndString(outstandingLiability, 'outstandingLiability'),
    asOf: asOfDate.toISOString(),
    counts: {
      totalEarnings: earningAgg.totalCount,
      pendingEarnings: earningAgg.pendingCount,
      availableEarnings: earningAgg.availableCount,
      ledgerEntries: ledgerAgg.entryCount
    }
  }
}

/**
 * Platform-wide Teacher liabilities derived from a single SQL aggregation pass
 * inside a PostgreSQL RepeatableRead READ ONLY snapshot (no N+1 per-teacher queries).
 */
export const getPlatformTeacherLiabilitiesService = async (): Promise<PlatformTeacherLiabilities> =>
  runReadOnlyConsistentSnapshot((tx) => getPlatformTeacherLiabilitiesTx(tx))
