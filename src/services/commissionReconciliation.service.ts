import { Prisma } from '@prisma/client'
import { performance } from 'node:perf_hooks'
import { prisma } from '~/config/prisma'
import {
  COMMISSION_BPS_TOTAL,
  COMMISSION_CURRENCY_VND,
  COMMISSION_RELEASE_OVERDUE_THRESHOLD_MS,
  CommissionValidationError
} from '~/models/commission.model'
import {
  CommissionActivationWindowPayload,
  CommissionPolicyPayload,
  aggregatePerTeacherReconciliationBuckets,
  aggregatePlatformEarningTotals,
  aggregatePlatformLedgerLiabilities,
  countReconciliationUniverse,
  findOrdersForReconciliation,
  findTeacherEarningsForReconciliation,
  getDbAuthoritativeTimestamp,
  listActivationWindows,
  listCommissionPolicies
} from '~/repositories/commission.repository'
import { findTeacherPayoutsForReconciliation } from '~/repositories/teacherPayout.repository'
import { emitCommissionDiagnostic } from '~/services/commissionDiagnostics.service'
import { buildPayoutLedgerIdempotencyKey } from '~/services/teacherPayout.service'
import { calculateCommissionSplit, validateOrderMonetaryInvariants } from '~/utils/commissionCalculator'
import { formatSignedVndDeltaString, formatWholeVndString, parseSignedWholeVndBigInt } from '~/utils/commissionMoney'

/**
 * TMDEMY — STRICTLY READ-ONLY COMMISSION FINANCIAL RECONCILIATION ENGINE (STEP 09.3)
 *
 * Executes inside a single PostgreSQL `RepeatableRead` + `SET TRANSACTION READ ONLY`
 * transaction. Physically incapable of writing, repairing, backfilling, or mutating
 * Orders, Payments, Policies, ActivationWindows, TeacherEarnings, or TeacherLedgerEntries.
 */

export type HistoricalOrderClassification =
  | 'RECOGNIZED_VALID'
  | 'CONFIRMED_MISSING_EARNING'
  | 'CONFIRMED_INELIGIBLE'
  | 'INTENTIONALLY_EXCLUDED_FEATURE_DISABLED'
  | 'INSUFFICIENT_HISTORICAL_EVIDENCE'
  | 'INVALID_EARNING'

export type ReconciliationSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'WARNING' | 'INFO'

export interface ReconciliationAnomaly {
  code: string
  severity: ReconciliationSeverity
  orderId?: string
  earningId?: string
  payoutId?: string
  teacherId?: string
  expected?: string
  actual?: string
  detail?: string
}

export interface CommissionReconciliationInput {
  from?: Date
  to?: Date
  orderLimit?: number
  earningLimit?: number
  payoutLimit?: number
  maxAnomalies?: number
  overdueThresholdMs?: number
}

export interface CommissionReconciliationResult {
  asOf: string
  currency: 'VND'
  automaticRepair: false
  status: 'CONSISTENT' | 'INCONSISTENT' | 'INCOMPLETE'
  window: {
    from: string | null
    to: string | null
  }
  completeness: {
    complete: boolean
    truncated: boolean
    scannedOrders: number
    totalOrdersInScope: number
    scannedEarnings: number
    totalEarningsInScope: number
    scannedPayouts: number
    totalPayoutsInScope: number
    scannedLedgerEntries: number
    totalLedgerEntriesInScope: number
    anomaliesTotal: number
    anomaliesReturned: number
    anomaliesTruncated: boolean
  }
  classificationCounts: Record<HistoricalOrderClassification, number>
  totals: {
    commissionBase: string
    teacherAllocations: string
    platformAllocations: string
    lifetimeRecognizedEarnings: string
    pendingLiability: string
    availableLiability: string
    reservedLiability: string
    paidOutTotal: string
    outstandingLiability: string
  }
  discrepancies: {
    signedAmount: string
    absoluteAmount: string
    affectedTeachers: number
    affectedEarnings: number
    affectedPayouts: number
    affectedOrders: number
  }
  anomalies: ReconciliationAnomaly[]
}

const absBigInt = (v: bigint): bigint => (v < 0n ? -v : v)

const safeParseBigInt = (raw: string | Prisma.Decimal, fallback = 0n): { ok: boolean; value: bigint } => {
  try {
    return { ok: true, value: parseSignedWholeVndBigInt(raw) }
  } catch {
    return { ok: false, value: fallback }
  }
}

const findCoveringWindows = (
  at: Date,
  windows: CommissionActivationWindowPayload[]
): CommissionActivationWindowPayload[] => {
  const t = at.getTime()
  return windows.filter(
    (w) => w.effectiveFrom.getTime() <= t && (w.effectiveUntil === null || t < w.effectiveUntil.getTime())
  )
}

const findCoveringPolicies = (at: Date, policies: CommissionPolicyPayload[]): CommissionPolicyPayload[] => {
  const t = at.getTime()
  return policies.filter(
    (p) => p.effectiveFrom.getTime() <= t && (p.effectiveUntil === null || t < p.effectiveUntil.getTime())
  )
}

export const runCommissionReconciliationService = async (
  input: CommissionReconciliationInput = {}
): Promise<CommissionReconciliationResult> => {
  const startedAt = performance.now()
  const orderLimit = input.orderLimit ?? 1000
  const earningLimit = input.earningLimit ?? 1000
  const payoutLimit = input.payoutLimit ?? 1000
  const maxAnomalies = input.maxAnomalies ?? 200
  const overdueThresholdMs = input.overdueThresholdMs ?? COMMISSION_RELEASE_OVERDUE_THRESHOLD_MS

  if (input.from && (!(input.from instanceof Date) || Number.isNaN(input.from.getTime()))) {
    throw new CommissionValidationError('INVALID_RECONCILIATION_FROM', 'from must be a valid Date')
  }
  if (input.to && (!(input.to instanceof Date) || Number.isNaN(input.to.getTime()))) {
    throw new CommissionValidationError('INVALID_RECONCILIATION_TO', 'to must be a valid Date')
  }
  if (input.from && input.to && input.from.getTime() > input.to.getTime()) {
    throw new CommissionValidationError('INVALID_RECONCILIATION_WINDOW', 'from must be <= to')
  }
  if (!Number.isInteger(orderLimit) || orderLimit < 1 || orderLimit > 50_000) {
    throw new CommissionValidationError('INVALID_ORDER_LIMIT', 'orderLimit must be an integer between 1 and 50000')
  }
  if (!Number.isInteger(earningLimit) || earningLimit < 1 || earningLimit > 50_000) {
    throw new CommissionValidationError('INVALID_EARNING_LIMIT', 'earningLimit must be an integer between 1 and 50000')
  }
  if (!Number.isInteger(payoutLimit) || payoutLimit < 1 || payoutLimit > 50_000) {
    throw new CommissionValidationError('INVALID_PAYOUT_LIMIT', 'payoutLimit must be an integer between 1 and 50000')
  }
  if (!Number.isInteger(maxAnomalies) || maxAnomalies < 1 || maxAnomalies > 5000) {
    throw new CommissionValidationError('INVALID_MAX_ANOMALIES', 'maxAnomalies must be an integer between 1 and 5000')
  }

  const result = await prisma.$transaction(
    async (tx) => {
      // Physically enforce READ ONLY at PostgreSQL transaction level
      await tx.$executeRaw`SET TRANSACTION READ ONLY`

      const [
        asOfDate,
        universe,
        windows,
        policies,
        orders,
        earnings,
        payouts,
        platformEarningsAgg,
        platformLedgerAgg,
        teacherBuckets
      ] = await Promise.all([
        getDbAuthoritativeTimestamp(tx),
        countReconciliationUniverse({ from: input.from, to: input.to }, tx),
        listActivationWindows(tx),
        listCommissionPolicies(tx),
        findOrdersForReconciliation({ from: input.from, to: input.to, limit: orderLimit }, tx),
        findTeacherEarningsForReconciliation({ from: input.from, to: input.to, limit: earningLimit }, tx),
        findTeacherPayoutsForReconciliation({ from: input.from, to: input.to, limit: payoutLimit }, tx),
        aggregatePlatformEarningTotals(tx),
        aggregatePlatformLedgerLiabilities(tx),
        aggregatePerTeacherReconciliationBuckets(tx)
      ])

      const anomalies: ReconciliationAnomaly[] = []
      let anomaliesTotal = 0
      const affectedOrderIds = new Set<string>()
      const affectedEarningIds = new Set<string>()
      const affectedPayoutIds = new Set<string>()
      const affectedTeacherIds = new Set<string>()

      const recordAnomaly = (anomaly: ReconciliationAnomaly): void => {
        anomaliesTotal++
        if (anomaly.orderId) affectedOrderIds.add(anomaly.orderId)
        if (anomaly.earningId) affectedEarningIds.add(anomaly.earningId)
        if (anomaly.payoutId) affectedPayoutIds.add(anomaly.payoutId)
        if (anomaly.teacherId) affectedTeacherIds.add(anomaly.teacherId)
        if (anomalies.length < maxAnomalies) {
          anomalies.push(anomaly)
        }
      }

      const firstEnabledWindow = windows.find((w) => w.enabled) ?? null
      const initialActivationAt = firstEnabledWindow?.effectiveFrom ?? null

      // -----------------------------------------------------------------
      // 1. Validate Active Config State at `asOf`
      // -----------------------------------------------------------------
      const openWindows = windows.filter((w) => w.effectiveUntil === null)
      if (openWindows.length > 1) {
        recordAnomaly({
          code: 'INVALID_ACTIVE_POLICY_STATE',
          severity: 'HIGH',
          detail: `Multiple open CommissionActivationWindow rows detected (${openWindows.length})`
        })
      } else if (openWindows.length === 1 && openWindows[0].enabled) {
        const currentPolicies = findCoveringPolicies(asOfDate, policies)
        if (currentPolicies.length !== 1) {
          recordAnomaly({
            code: 'INVALID_ACTIVE_POLICY_STATE',
            severity: 'HIGH',
            expected: '1 active effective policy covering asOf',
            actual: `${currentPolicies.length} covering policies`
          })
        }
      }

      // -----------------------------------------------------------------
      // 2. Reconcile TeacherEarnings <-> Ledger & Historical Evidence
      // -----------------------------------------------------------------
      const invalidEarningIds = new Set<string>()
      let scannedLedgerEntries = 0

      for (const earning of earnings) {
        scannedLedgerEntries += earning.ledgerEntries.length
        const markInvalid = (anomaly: ReconciliationAnomaly) => {
          invalidEarningIds.add(earning.id)
          recordAnomaly({ ...anomaly, earningId: earning.id, orderId: earning.orderId, teacherId: earning.teacherId })
        }

        // 2a. Currency & Whole-VND formula conservation
        if (earning.currency !== COMMISSION_CURRENCY_VND) {
          markInvalid({
            code: 'INVALID_EARNING_CURRENCY',
            severity: 'CRITICAL',
            expected: COMMISSION_CURRENCY_VND,
            actual: earning.currency
          })
        }

        const grossP = safeParseBigInt(earning.grossAmount)
        const discP = safeParseBigInt(earning.discountAmount)
        const baseP = safeParseBigInt(earning.commissionBase)
        const teacherP = safeParseBigInt(earning.teacherAmount)
        const platformP = safeParseBigInt(earning.platformAmount)

        if (!grossP.ok || !discP.ok || !baseP.ok || !teacherP.ok || !platformP.ok) {
          markInvalid({
            code: 'COMMISSION_CALCULATION_MISMATCH',
            severity: 'CRITICAL',
            detail: 'Non-integer VND value in TeacherEarning snapshot'
          })
        } else {
          if (grossP.value - discP.value !== baseP.value || teacherP.value + platformP.value !== baseP.value) {
            markInvalid({
              code: 'COMMISSION_CALCULATION_MISMATCH',
              severity: 'CRITICAL',
              expected: baseP.value.toString(),
              actual: (teacherP.value + platformP.value).toString()
            })
          }
          if (
            earning.teacherRateBps + earning.platformRateBps !== COMMISSION_BPS_TOTAL ||
            earning.teacherRateBps < 0 ||
            earning.platformRateBps < 0
          ) {
            markInvalid({
              code: 'POLICY_SNAPSHOT_MISMATCH',
              severity: 'CRITICAL',
              expected: String(COMMISSION_BPS_TOTAL),
              actual: String(earning.teacherRateBps + earning.platformRateBps)
            })
          } else if (baseP.value > 0n) {
            const split = calculateCommissionSplit({
              commissionBase: baseP.value,
              teacherRateBps: earning.teacherRateBps,
              platformRateBps: earning.platformRateBps
            })
            if (split.exact.teacherAmount !== teacherP.value || split.exact.platformAmount !== platformP.value) {
              markInvalid({
                code: 'COMMISSION_CALCULATION_MISMATCH',
                severity: 'CRITICAL',
                expected: `${split.exact.teacherAmount}/${split.exact.platformAmount}`,
                actual: `${teacherP.value}/${platformP.value}`
              })
            }
          }
        }

        // 2b. Policy snapshot & effective interval consistency
        const pol = earning.commissionPolicy
        if (
          !pol ||
          pol.version !== earning.commissionPolicyVersion ||
          pol.teacherRateBps !== earning.teacherRateBps ||
          pol.platformRateBps !== earning.platformRateBps ||
          pol.holdingPeriodDays !== earning.holdingPeriodDaysSnapshot
        ) {
          markInvalid({
            code: 'POLICY_SNAPSHOT_MISMATCH',
            severity: 'CRITICAL',
            detail: 'TeacherEarning snapshot diverges from referenced CommissionPolicy'
          })
        } else {
          const recMs = earning.recognizedAt.getTime()
          const insidePolicy =
            pol.effectiveFrom.getTime() <= recMs &&
            (pol.effectiveUntil === null || recMs < pol.effectiveUntil.getTime())
          if (!insidePolicy) {
            markInvalid({
              code: 'POLICY_EFFECTIVE_INTERVAL_MISMATCH',
              severity: 'CRITICAL',
              detail: 'TeacherEarning.recognizedAt falls outside referenced CommissionPolicy interval'
            })
          }
        }

        // 2c. Historical Activation Window check at recognizedAt (never current state!)
        const coveringWins = findCoveringWindows(earning.recognizedAt, windows)
        if (coveringWins.length !== 1 || !coveringWins[0].enabled) {
          markInvalid({
            code: 'ACTIVATION_INTERVAL_MISMATCH',
            severity: 'CRITICAL',
            expected: '1 enabled CommissionActivationWindow at recognizedAt',
            actual: `${coveringWins.length} window(s), enabled=${coveringWins[0]?.enabled ?? 'none'}`
          })
        }

        // 2d. Order & PaymentTransaction evidence consistency
        if (
          !earning.order ||
          earning.order.status !== 'COMPLETED' ||
          earning.order.paymentMethod !== 'SEPAY_BANK_TRANSFER' ||
          !earning.order.amount.eq(earning.grossAmount) ||
          !earning.order.discount.eq(earning.discountAmount) ||
          !earning.order.total.eq(earning.commissionBase)
        ) {
          markInvalid({
            code: 'EARNING_FOR_INELIGIBLE_ORDER',
            severity: 'CRITICAL',
            detail: 'TeacherEarning order evidence is missing, non-SePay, non-COMPLETED, or amount-mismatched'
          })
        }

        if (
          !earning.paymentTransaction ||
          earning.paymentTransaction.orderId !== earning.orderId ||
          earning.paymentTransaction.status !== 'SUCCESS' ||
          !earning.paymentTransaction.transferAmount.eq(earning.commissionBase)
        ) {
          markInvalid({
            code: 'MISSING_OR_INVALID_PAYMENT_EVIDENCE',
            severity: 'CRITICAL',
            detail: 'TeacherEarning lacks matching SUCCESS PaymentTransaction evidence'
          })
        }

        // 2e. Ledger entries lifecycle consistency (all 4 cases)
        const recEntries = earning.ledgerEntries.filter((e) => e.entryType === 'EARNING_RECOGNIZED')
        const relEntries = earning.ledgerEntries.filter((e) => e.entryType === 'EARNING_RELEASED')

        for (const le of earning.ledgerEntries) {
          if (le.teacherId !== earning.teacherId) {
            markInvalid({
              code: 'LEDGER_TEACHER_ATTRIBUTION_MISMATCH',
              severity: 'CRITICAL',
              expected: earning.teacherId,
              actual: le.teacherId
            })
          }
          if (le.currency !== COMMISSION_CURRENCY_VND) {
            markInvalid({
              code: 'LEDGER_CURRENCY_MISMATCH',
              severity: 'CRITICAL',
              expected: COMMISSION_CURRENCY_VND,
              actual: le.currency
            })
          }
          if (!le.reservedDelta.isZero() || !le.paidOutDelta.isZero()) {
            markInvalid({
              code: 'UNEXPECTED_STEP09_LEDGER_MOVEMENT',
              severity: 'CRITICAL',
              expected: 'reserved=0,paidOut=0',
              actual: `reserved=${le.reservedDelta.toFixed(0)},paidOut=${le.paidOutDelta.toFixed(0)}`
            })
          }
        }

        if (earning.teacherAmount.isZero()) {
          // Case 21.4: Zero-share positive order
          if (earning.status !== 'AVAILABLE' || earning.ledgerEntries.length !== 0) {
            markInvalid({
              code: 'UNEXPECTED_ZERO_SHARE_LEDGER_ENTRY',
              severity: 'CRITICAL',
              expected: 'status=AVAILABLE, ledger=0',
              actual: `status=${earning.status}, ledger=${earning.ledgerEntries.length}`
            })
          }
        } else if (earning.status === 'PENDING') {
          // Case 21.1: Positive PENDING earning
          if (earning.holdingPeriodDaysSnapshot <= 0 || earning.releasedAt !== null) {
            markInvalid({
              code: 'INVALID_PENDING_LIFECYCLE',
              severity: 'CRITICAL',
              detail: 'PENDING earning must have positive holding period and null releasedAt'
            })
          }
          if (recEntries.length !== 1) {
            markInvalid({
              code: recEntries.length === 0 ? 'MISSING_RECOGNIZED_LEDGER_ENTRY' : 'DUPLICATE_RECOGNIZED_LEDGER_ENTRY',
              severity: 'CRITICAL',
              expected: '1',
              actual: String(recEntries.length)
            })
          } else {
            const rec = recEntries[0]
            if (!rec.pendingDelta.eq(earning.teacherAmount) || !rec.availableDelta.isZero()) {
              markInvalid({
                code: 'INCORRECT_RECOGNITION_LEDGER_AMOUNT',
                severity: 'CRITICAL',
                expected: `pending=${earning.teacherAmount.toFixed(0)},available=0`,
                actual: `pending=${rec.pendingDelta.toFixed(0)},available=${rec.availableDelta.toFixed(0)}`
              })
            }
          }
          if (relEntries.length !== 0) {
            markInvalid({
              code: 'UNEXPECTED_RELEASE_LEDGER_ENTRY',
              severity: 'CRITICAL',
              expected: '0',
              actual: String(relEntries.length)
            })
          }
          // Overdue unreleased check (MEDIUM operational anomaly; does NOT invalidate historical recognition)
          if (asOfDate.getTime() - earning.availableAt.getTime() > overdueThresholdMs) {
            recordAnomaly({
              code: 'OVERDUE_UNRELEASED_EARNING',
              severity: 'MEDIUM',
              earningId: earning.id,
              orderId: earning.orderId,
              teacherId: earning.teacherId,
              expected: `released <= ${earning.availableAt.toISOString()} + ${overdueThresholdMs}ms`,
              actual: `PENDING at ${asOfDate.toISOString()}`
            })
          }
        } else if (earning.holdingPeriodDaysSnapshot === 0) {
          // Case 21.2: Positive immediately AVAILABLE earning (0d holding)
          if (
            !earning.releasedAt ||
            earning.availableAt.getTime() !== earning.recognizedAt.getTime() ||
            earning.releasedAt.getTime() !== earning.recognizedAt.getTime()
          ) {
            markInvalid({
              code: 'INVALID_IMMEDIATE_AVAILABLE_TIMESTAMPS',
              severity: 'CRITICAL',
              detail: '0-day holding earning must have availableAt = releasedAt = recognizedAt'
            })
          }
          if (recEntries.length !== 1) {
            markInvalid({
              code: recEntries.length === 0 ? 'MISSING_RECOGNIZED_LEDGER_ENTRY' : 'DUPLICATE_RECOGNIZED_LEDGER_ENTRY',
              severity: 'CRITICAL',
              expected: '1',
              actual: String(recEntries.length)
            })
          } else {
            const rec = recEntries[0]
            if (!rec.pendingDelta.isZero() || !rec.availableDelta.eq(earning.teacherAmount)) {
              markInvalid({
                code: 'INCORRECT_RECOGNITION_LEDGER_AMOUNT',
                severity: 'CRITICAL',
                expected: `pending=0,available=${earning.teacherAmount.toFixed(0)}`,
                actual: `pending=${rec.pendingDelta.toFixed(0)},available=${rec.availableDelta.toFixed(0)}`
              })
            }
          }
          if (relEntries.length !== 0) {
            markInvalid({
              code: 'UNEXPECTED_RELEASE_LEDGER_ENTRY',
              severity: 'CRITICAL',
              expected: '0',
              actual: String(relEntries.length)
            })
          }
        } else {
          // Case 21.3: Positive released AVAILABLE earning (holding > 0)
          if (!earning.releasedAt || earning.releasedAt.getTime() < earning.availableAt.getTime()) {
            markInvalid({
              code: 'INVALID_RELEASED_TIMESTAMP',
              severity: 'CRITICAL',
              detail: 'Released earning must have releasedAt >= availableAt'
            })
          }
          if (recEntries.length !== 1) {
            markInvalid({
              code: recEntries.length === 0 ? 'MISSING_RECOGNIZED_LEDGER_ENTRY' : 'DUPLICATE_RECOGNIZED_LEDGER_ENTRY',
              severity: 'CRITICAL',
              expected: '1',
              actual: String(recEntries.length)
            })
          } else {
            const rec = recEntries[0]
            if (!rec.pendingDelta.eq(earning.teacherAmount) || !rec.availableDelta.isZero()) {
              markInvalid({
                code: 'INCORRECT_RECOGNITION_LEDGER_AMOUNT',
                severity: 'CRITICAL',
                expected: `pending=${earning.teacherAmount.toFixed(0)},available=0`,
                actual: `pending=${rec.pendingDelta.toFixed(0)},available=${rec.availableDelta.toFixed(0)}`
              })
            }
          }
          if (relEntries.length !== 1) {
            markInvalid({
              code: relEntries.length === 0 ? 'MISSING_RELEASED_LEDGER_ENTRY' : 'DUPLICATE_RELEASED_LEDGER_ENTRY',
              severity: 'CRITICAL',
              expected: '1',
              actual: String(relEntries.length)
            })
          } else {
            const rel = relEntries[0]
            if (!rel.pendingDelta.eq(earning.teacherAmount.neg()) || !rel.availableDelta.eq(earning.teacherAmount)) {
              markInvalid({
                code: 'INCORRECT_RELEASE_LEDGER_AMOUNT',
                severity: 'CRITICAL',
                expected: `pending=-${earning.teacherAmount.toFixed(0)},available=${earning.teacherAmount.toFixed(0)}`,
                actual: `pending=${rel.pendingDelta.toFixed(0)},available=${rel.availableDelta.toFixed(0)}`
              })
            }
          }
        }
      }

      // -----------------------------------------------------------------
      // 2f. Reconcile TeacherPayouts <-> Ledger Entries (STEP 10.1)
      // -----------------------------------------------------------------
      for (const payout of payouts) {
        scannedLedgerEntries += payout.ledgerEntries.length
        const markInvalidPayout = (anomaly: ReconciliationAnomaly) => {
          recordAnomaly({ ...anomaly, payoutId: payout.id, teacherId: payout.teacherId })
        }

        if (payout.currency !== COMMISSION_CURRENCY_VND) {
          markInvalidPayout({
            code: 'INVALID_PAYOUT_CURRENCY',
            severity: 'CRITICAL',
            expected: COMMISSION_CURRENCY_VND,
            actual: payout.currency
          })
        }

        if (payout.amount <= 0n) {
          markInvalidPayout({
            code: 'INVALID_PAYOUT_AMOUNT',
            severity: 'CRITICAL',
            expected: '> 0',
            actual: payout.amount.toString(10)
          })
        }

        if (!payout.bankName.trim() || !payout.bankAccountNumber.trim() || !payout.bankAccountHolder.trim()) {
          markInvalidPayout({
            code: 'INVALID_PAYOUT_BANK_SNAPSHOT',
            severity: 'HIGH',
            detail: 'TeacherPayout bank destination snapshot has empty required fields'
          })
        }

        let netPending = 0n
        let netAvailable = 0n
        let netReserved = 0n
        let netPaidOut = 0n

        for (const le of payout.ledgerEntries) {
          if (le.teacherId !== payout.teacherId) {
            markInvalidPayout({
              code: 'PAYOUT_LEDGER_TEACHER_MISMATCH',
              severity: 'CRITICAL',
              expected: payout.teacherId,
              actual: le.teacherId
            })
          }
          if (le.currency !== COMMISSION_CURRENCY_VND) {
            markInvalidPayout({
              code: 'PAYOUT_LEDGER_CURRENCY_MISMATCH',
              severity: 'CRITICAL',
              expected: COMMISSION_CURRENCY_VND,
              actual: le.currency
            })
          }
          if (le.earningId !== null) {
            markInvalidPayout({
              code: 'PAYOUT_LEDGER_CONTAINS_EARNING_ID',
              severity: 'CRITICAL',
              expected: 'null',
              actual: le.earningId
            })
          }

          const pD = safeParseBigInt(le.pendingDelta)
          const aD = safeParseBigInt(le.availableDelta)
          const rD = safeParseBigInt(le.reservedDelta)
          const oD = safeParseBigInt(le.paidOutDelta)
          if (!pD.ok || !aD.ok || !rD.ok || !oD.ok) {
            markInvalidPayout({
              code: 'PAYOUT_LEDGER_NON_INTEGER_DELTA',
              severity: 'CRITICAL',
              detail: `Non-integer delta on payout ledger entry ${le.id}`
            })
          } else {
            if (pD.value + aD.value + rD.value + oD.value !== 0n) {
              markInvalidPayout({
                code: 'PAYOUT_LEDGER_CONSERVATION_VIOLATION',
                severity: 'CRITICAL',
                expected: '0',
                actual: (pD.value + aD.value + rD.value + oD.value).toString(10)
              })
            }
            netPending += pD.value
            netAvailable += aD.value
            netReserved += rD.value
            netPaidOut += oD.value
          }
        }

        const reqEntries = payout.ledgerEntries.filter((e) => e.entryType === 'PAYOUT_REQUESTED')
        const relEntries = payout.ledgerEntries.filter((e) => e.entryType === 'PAYOUT_RELEASED')
        const paidEntries = payout.ledgerEntries.filter((e) => e.entryType === 'PAYOUT_PAID')

        const expectedReqKey = buildPayoutLedgerIdempotencyKey(payout.id, 'requested')
        const expectedRelKey = buildPayoutLedgerIdempotencyKey(payout.id, 'released')
        const expectedPaidKey = buildPayoutLedgerIdempotencyKey(payout.id, 'paid')

        if (reqEntries.length !== 1) {
          markInvalidPayout({
            code: reqEntries.length === 0 ? 'MISSING_PAYOUT_REQUESTED_LEDGER' : 'DUPLICATE_PAYOUT_REQUESTED_LEDGER',
            severity: 'CRITICAL',
            expected: '1',
            actual: String(reqEntries.length)
          })
        } else {
          const req = reqEntries[0]
          const reqAvail = safeParseBigInt(req.availableDelta).value
          const reqRes = safeParseBigInt(req.reservedDelta).value
          const reqPend = safeParseBigInt(req.pendingDelta).value
          const reqPaid = safeParseBigInt(req.paidOutDelta).value
          if (
            reqPend !== 0n ||
            reqPaid !== 0n ||
            reqAvail !== -payout.amount ||
            reqRes !== payout.amount ||
            req.idempotencyKey !== expectedReqKey
          ) {
            markInvalidPayout({
              code: 'INCORRECT_PAYOUT_REQUESTED_LEDGER',
              severity: 'CRITICAL',
              expected: `available=-${payout.amount.toString(10)},reserved=${payout.amount.toString(10)},key=${expectedReqKey}`,
              actual: `available=${reqAvail.toString(10)},reserved=${reqRes.toString(10)},key=${req.idempotencyKey}`
            })
          }
        }

        if (payout.status === 'REQUESTED' || payout.status === 'APPROVED') {
          if (relEntries.length !== 0 || paidEntries.length !== 0) {
            markInvalidPayout({
              code: 'UNEXPECTED_TERMINAL_PAYOUT_LEDGER',
              severity: 'CRITICAL',
              expected: 'released=0,paid=0',
              actual: `released=${relEntries.length},paid=${paidEntries.length}`
            })
          }
          if (payout.paymentReference !== null || payout.paidAt !== null) {
            markInvalidPayout({
              code: 'UNEXPECTED_PAID_EVIDENCE_ON_OPEN_PAYOUT',
              severity: 'CRITICAL',
              detail: `Open payout (${payout.status}) must not carry paymentReference or paidAt`
            })
          }
          if (netPending !== 0n || netReserved !== payout.amount || netPaidOut !== 0n) {
            markInvalidPayout({
              code: 'OPEN_PAYOUT_NET_LEDGER_MISMATCH',
              severity: 'CRITICAL',
              expected: `reserved=${payout.amount.toString(10)},paidOut=0`,
              actual: `reserved=${netReserved.toString(10)},paidOut=${netPaidOut.toString(10)}`
            })
          }
        } else if (payout.status === 'PAID') {
          if (!payout.paymentReference || !payout.paymentReference.trim() || !payout.paidAt || !payout.paidByAdminId) {
            markInvalidPayout({
              code: 'MISSING_PAYOUT_PAYMENT_REFERENCE',
              severity: 'CRITICAL',
              detail: 'PAID TeacherPayout requires non-empty paymentReference, paidAt, and paidByAdminId'
            })
          }
          if (paidEntries.length !== 1) {
            markInvalidPayout({
              code: paidEntries.length === 0 ? 'MISSING_PAYOUT_PAID_LEDGER' : 'DUPLICATE_PAYOUT_PAID_LEDGER',
              severity: 'CRITICAL',
              expected: '1',
              actual: String(paidEntries.length)
            })
          } else {
            const paid = paidEntries[0]
            const pPend = safeParseBigInt(paid.pendingDelta).value
            const pAvail = safeParseBigInt(paid.availableDelta).value
            const pRes = safeParseBigInt(paid.reservedDelta).value
            const pOut = safeParseBigInt(paid.paidOutDelta).value
            if (
              pPend !== 0n ||
              pAvail !== 0n ||
              pRes !== -payout.amount ||
              pOut !== payout.amount ||
              paid.idempotencyKey !== expectedPaidKey
            ) {
              markInvalidPayout({
                code: 'INCORRECT_PAYOUT_PAID_LEDGER',
                severity: 'CRITICAL',
                expected: `reserved=-${payout.amount.toString(10)},paidOut=${payout.amount.toString(10)},key=${expectedPaidKey}`,
                actual: `reserved=${pRes.toString(10)},paidOut=${pOut.toString(10)},key=${paid.idempotencyKey}`
              })
            }
          }
          if (relEntries.length !== 0) {
            markInvalidPayout({
              code: 'CONFLICTING_PAYOUT_RELEASE_AND_PAID_LEDGER',
              severity: 'CRITICAL',
              expected: 'released=0',
              actual: `released=${relEntries.length}`
            })
          }
          if (netPending !== 0n || netReserved !== 0n || netPaidOut !== payout.amount) {
            markInvalidPayout({
              code: 'PAID_PAYOUT_NET_LEDGER_MISMATCH',
              severity: 'CRITICAL',
              expected: `reserved=0,paidOut=${payout.amount.toString(10)}`,
              actual: `reserved=${netReserved.toString(10)},paidOut=${netPaidOut.toString(10)}`
            })
          }
        } else if (payout.status === 'REJECTED' || payout.status === 'CANCELED') {
          if (payout.status === 'REJECTED' && (!payout.rejectionReason || !payout.rejectionReason.trim())) {
            markInvalidPayout({
              code: 'MISSING_PAYOUT_REJECTION_REASON',
              severity: 'HIGH',
              detail: 'REJECTED TeacherPayout requires non-empty rejectionReason'
            })
          }
          if (payout.status === 'CANCELED' && !payout.canceledAt) {
            markInvalidPayout({
              code: 'MISSING_PAYOUT_CANCELED_TIMESTAMP',
              severity: 'HIGH',
              detail: 'CANCELED TeacherPayout requires canceledAt timestamp'
            })
          }
          if (relEntries.length !== 1) {
            markInvalidPayout({
              code: relEntries.length === 0 ? 'MISSING_PAYOUT_RELEASED_LEDGER' : 'DUPLICATE_PAYOUT_RELEASED_LEDGER',
              severity: 'CRITICAL',
              expected: '1',
              actual: String(relEntries.length)
            })
          } else {
            const rel = relEntries[0]
            const rPend = safeParseBigInt(rel.pendingDelta).value
            const rAvail = safeParseBigInt(rel.availableDelta).value
            const rRes = safeParseBigInt(rel.reservedDelta).value
            const rOut = safeParseBigInt(rel.paidOutDelta).value
            if (
              rPend !== 0n ||
              rOut !== 0n ||
              rAvail !== payout.amount ||
              rRes !== -payout.amount ||
              rel.idempotencyKey !== expectedRelKey
            ) {
              markInvalidPayout({
                code: 'INCORRECT_PAYOUT_RELEASED_LEDGER',
                severity: 'CRITICAL',
                expected: `available=${payout.amount.toString(10)},reserved=-${payout.amount.toString(10)},key=${expectedRelKey}`,
                actual: `available=${rAvail.toString(10)},reserved=${rRes.toString(10)},key=${rel.idempotencyKey}`
              })
            }
          }
          if (paidEntries.length !== 0) {
            markInvalidPayout({
              code: 'CONFLICTING_PAYOUT_RELEASE_AND_PAID_LEDGER',
              severity: 'CRITICAL',
              expected: 'paid=0',
              actual: `paid=${paidEntries.length}`
            })
          }
          if (netPending !== 0n || netAvailable !== 0n || netReserved !== 0n || netPaidOut !== 0n) {
            markInvalidPayout({
              code: 'RELEASED_PAYOUT_NET_LEDGER_MISMATCH',
              severity: 'CRITICAL',
              expected: 'available=0,reserved=0,paidOut=0',
              actual: `available=${netAvailable.toString(10)},reserved=${netReserved.toString(10)},paidOut=${netPaidOut.toString(10)}`
            })
          }
        }
      }

      // -----------------------------------------------------------------
      // 3. Historical Order Eligibility Classification (Never uses current policy/state!)
      // -----------------------------------------------------------------
      const classificationCounts: Record<HistoricalOrderClassification, number> = {
        RECOGNIZED_VALID: 0,
        CONFIRMED_MISSING_EARNING: 0,
        CONFIRMED_INELIGIBLE: 0,
        INTENTIONALLY_EXCLUDED_FEATURE_DISABLED: 0,
        INSUFFICIENT_HISTORICAL_EVIDENCE: 0,
        INVALID_EARNING: 0
      }

      for (const order of orders) {
        if (order.teacherEarning) {
          if (invalidEarningIds.has(order.teacherEarning.id)) {
            classificationCounts.INVALID_EARNING++
          } else {
            classificationCounts.RECOGNIZED_VALID++
          }
          continue
        }

        // Order has NO TeacherEarning: evaluate historical eligibility at order.paidAt
        if (order.status !== 'COMPLETED') {
          classificationCounts.CONFIRMED_INELIGIBLE++
          continue
        }
        if (order.paymentMethod === 'FREE' || order.total.lte(0)) {
          classificationCounts.CONFIRMED_INELIGIBLE++
          continue
        }
        if (order.paymentMethod !== 'SEPAY_BANK_TRANSFER') {
          classificationCounts.CONFIRMED_INELIGIBLE++
          continue
        }

        if (!order.paidAt) {
          classificationCounts.INSUFFICIENT_HISTORICAL_EVIDENCE++
          recordAnomaly({
            code: 'INSUFFICIENT_HISTORICAL_EVIDENCE',
            severity: 'WARNING',
            orderId: order.id,
            detail: 'Completed SePay Order lacks paidAt timestamp; cannot classify historical window'
          })
          continue
        }

        // Check historical activation state at order.paidAt
        if (!initialActivationAt || order.paidAt.getTime() < initialActivationAt.getTime()) {
          classificationCounts.CONFIRMED_INELIGIBLE++
          continue
        }

        const winAtPaid = findCoveringWindows(order.paidAt, windows)
        if (winAtPaid.length === 1 && !winAtPaid[0].enabled) {
          classificationCounts.INTENTIONALLY_EXCLUDED_FEATURE_DISABLED++
          continue
        }
        if (winAtPaid.length !== 1) {
          classificationCounts.INSUFFICIENT_HISTORICAL_EVIDENCE++
          recordAnomaly({
            code: 'INSUFFICIENT_HISTORICAL_EVIDENCE',
            severity: 'WARNING',
            orderId: order.id,
            detail: `Completed SePay Order paidAt covered by ${winAtPaid.length} activation windows`
          })
          continue
        }

        // Order settled inside an enabled activation window! Inspect remaining evidence:
        const matchingSuccessPt = order.paymentTransactions.find(
          (pt) => pt.status === 'SUCCESS' && pt.transferAmount.eq(order.total)
        )
        if (!matchingSuccessPt) {
          classificationCounts.INSUFFICIENT_HISTORICAL_EVIDENCE++
          recordAnomaly({
            code: 'INSUFFICIENT_HISTORICAL_EVIDENCE',
            severity: 'WARNING',
            orderId: order.id,
            detail: 'Completed SePay Order in enabled window lacks matching SUCCESS PaymentTransaction'
          })
          continue
        }

        let validWholeVnd = true
        try {
          validateOrderMonetaryInvariants({
            grossAmount: order.amount,
            discountAmount: order.discount,
            commissionBase: order.total
          })
        } catch {
          validWholeVnd = false
        }
        if (!validWholeVnd) {
          classificationCounts.CONFIRMED_INELIGIBLE++
          continue
        }

        // Historical seller evidence: if courseId is null or course deleted, CANNOT invent liability!
        if (!order.courseId || !order.course || !order.course.authorId) {
          classificationCounts.INSUFFICIENT_HISTORICAL_EVIDENCE++
          recordAnomaly({
            code: 'INSUFFICIENT_HISTORICAL_EVIDENCE',
            severity: 'WARNING',
            orderId: order.id,
            detail: 'Completed SePay Order in enabled window lacks Course/author evidence to establish seller identity'
          })
          continue
        }

        if (order.course.authorId === order.userId) {
          classificationCounts.CONFIRMED_INELIGIBLE++
          continue
        }

        const polAtPaid = findCoveringPolicies(order.paidAt, policies)
        if (polAtPaid.length !== 1) {
          classificationCounts.INSUFFICIENT_HISTORICAL_EVIDENCE++
          recordAnomaly({
            code: 'INSUFFICIENT_HISTORICAL_EVIDENCE',
            severity: 'WARNING',
            orderId: order.id,
            detail: `Completed SePay Order paidAt covered by ${polAtPaid.length} CommissionPolicy intervals`
          })
          continue
        }

        // All positive historical evidence is proven yet TeacherEarning is missing!
        classificationCounts.CONFIRMED_MISSING_EARNING++
        recordAnomaly({
          code: 'CONFIRMED_MISSING_EARNING',
          severity: 'CRITICAL',
          orderId: order.id,
          teacherId: order.course.authorId,
          expected: formatWholeVndString(order.total),
          actual: '0'
        })
      }

      // -----------------------------------------------------------------
      // 4. Per-Teacher Independent Discrepancy Detection (No Silent Cancellation!)
      // -----------------------------------------------------------------
      let signedTotalDiscrepancy = 0n
      let absoluteTotalDiscrepancy = 0n

      for (const bucket of teacherBuckets) {
        const expPending = safeParseBigInt(bucket.expectedPending).value
        const expAvailable = safeParseBigInt(bucket.expectedAvailable).value
        const expReserved = safeParseBigInt(bucket.expectedReserved).value
        const expPaidOut = safeParseBigInt(bucket.expectedPaidOut).value
        const actPending = safeParseBigInt(bucket.actualPending).value
        const actAvailable = safeParseBigInt(bucket.actualAvailable).value
        const actReserved = safeParseBigInt(bucket.actualReserved).value
        const actPaidOut = safeParseBigInt(bucket.actualPaidOut).value

        const pendingDrift = actPending - expPending
        const availableDrift = actAvailable - expAvailable
        const reservedDrift = actReserved - expReserved
        const paidOutDrift = actPaidOut - expPaidOut
        const teacherSigned = pendingDrift + availableDrift + reservedDrift + paidOutDrift
        const teacherAbsolute =
          absBigInt(pendingDrift) + absBigInt(availableDrift) + absBigInt(reservedDrift) + absBigInt(paidOutDrift)

        signedTotalDiscrepancy += teacherSigned
        absoluteTotalDiscrepancy += teacherAbsolute

        if (actPending < 0n || actAvailable < 0n || actReserved < 0n || actPaidOut < 0n) {
          recordAnomaly({
            code: 'NEGATIVE_WALLET_BALANCE',
            severity: 'CRITICAL',
            teacherId: bucket.teacherId,
            expected: '>= 0',
            actual: `pending=${actPending.toString()},available=${actAvailable.toString()},reserved=${actReserved.toString()},paidOut=${actPaidOut.toString()}`
          })
        }
        if ((expReserved === 0n && actReserved !== 0n) || (expPaidOut === 0n && actPaidOut !== 0n)) {
          recordAnomaly({
            code: 'UNEXPECTED_RESERVED_OR_PAID_OUT_MOVEMENT',
            severity: 'CRITICAL',
            teacherId: bucket.teacherId,
            expected: `reserved=${expReserved.toString()},paidOut=${expPaidOut.toString()}`,
            actual: `reserved=${actReserved.toString()},paidOut=${actPaidOut.toString()}`
          })
        }
        if (pendingDrift !== 0n) {
          recordAnomaly({
            code: 'PENDING_BALANCE_DRIFT',
            severity: 'HIGH',
            teacherId: bucket.teacherId,
            expected: expPending.toString(),
            actual: actPending.toString()
          })
        }
        if (availableDrift !== 0n) {
          recordAnomaly({
            code: 'AVAILABLE_BALANCE_DRIFT',
            severity: 'HIGH',
            teacherId: bucket.teacherId,
            expected: expAvailable.toString(),
            actual: actAvailable.toString()
          })
        }
        if (reservedDrift !== 0n) {
          recordAnomaly({
            code: 'RESERVED_BALANCE_DRIFT',
            severity: 'HIGH',
            teacherId: bucket.teacherId,
            expected: expReserved.toString(),
            actual: actReserved.toString()
          })
        }
        if (paidOutDrift !== 0n) {
          recordAnomaly({
            code: 'PAID_OUT_BALANCE_DRIFT',
            severity: 'HIGH',
            teacherId: bucket.teacherId,
            expected: expPaidOut.toString(),
            actual: actPaidOut.toString()
          })
        }
      }

      // -----------------------------------------------------------------
      // 5. Assemble Totals, Completeness & Overall Status
      // -----------------------------------------------------------------
      const commissionBase = safeParseBigInt(platformEarningsAgg.commissionBase).value
      const teacherAllocations = safeParseBigInt(platformEarningsAgg.lifetimeRecognized).value
      const platformAllocations = safeParseBigInt(platformEarningsAgg.platformAllocations).value
      const pendingLiability = safeParseBigInt(platformLedgerAgg.pendingDelta).value
      const availableLiability = safeParseBigInt(platformLedgerAgg.availableDelta).value
      const reservedLiability = safeParseBigInt(platformLedgerAgg.reservedDelta).value
      const paidOutTotal = safeParseBigInt(platformLedgerAgg.paidOutDelta).value
      const outstandingLiability = pendingLiability + availableLiability + reservedLiability

      const truncated =
        orders.length < universe.totalOrders ||
        earnings.length < universe.totalEarnings ||
        payouts.length < universe.totalPayouts
      const complete = !truncated
      const anomaliesTruncated = anomaliesTotal > anomalies.length

      // Status considers completeness, anomaly counts, AND non-cancelling absolute discrepancy
      let status: 'CONSISTENT' | 'INCONSISTENT' | 'INCOMPLETE' = 'CONSISTENT'
      if (
        anomaliesTotal > 0 ||
        absoluteTotalDiscrepancy > 0n ||
        affectedTeacherIds.size > 0 ||
        affectedEarningIds.size > 0 ||
        affectedPayoutIds.size > 0 ||
        affectedOrderIds.size > 0
      ) {
        status = 'INCONSISTENT'
      } else if (truncated) {
        status = 'INCOMPLETE'
      }

      return {
        asOf: asOfDate.toISOString(),
        currency: COMMISSION_CURRENCY_VND,
        automaticRepair: false as const,
        status,
        window: {
          from: input.from ? input.from.toISOString() : null,
          to: input.to ? input.to.toISOString() : null
        },
        completeness: {
          complete,
          truncated,
          scannedOrders: orders.length,
          totalOrdersInScope: universe.totalOrders,
          scannedEarnings: earnings.length,
          totalEarningsInScope: universe.totalEarnings,
          scannedPayouts: payouts.length,
          totalPayoutsInScope: universe.totalPayouts,
          scannedLedgerEntries,
          totalLedgerEntriesInScope: universe.totalLedgerEntries,
          anomaliesTotal,
          anomaliesReturned: anomalies.length,
          anomaliesTruncated
        },
        classificationCounts,
        totals: {
          commissionBase: formatSignedVndDeltaString(commissionBase, 'commissionBase'),
          teacherAllocations: formatSignedVndDeltaString(teacherAllocations, 'teacherAllocations'),
          platformAllocations: formatSignedVndDeltaString(platformAllocations, 'platformAllocations'),
          lifetimeRecognizedEarnings: formatSignedVndDeltaString(teacherAllocations, 'lifetimeRecognizedEarnings'),
          pendingLiability: formatSignedVndDeltaString(pendingLiability, 'pendingLiability'),
          availableLiability: formatSignedVndDeltaString(availableLiability, 'availableLiability'),
          reservedLiability: formatSignedVndDeltaString(reservedLiability, 'reservedLiability'),
          paidOutTotal: formatSignedVndDeltaString(paidOutTotal, 'paidOutTotal'),
          outstandingLiability: formatSignedVndDeltaString(outstandingLiability, 'outstandingLiability')
        },
        discrepancies: {
          signedAmount: formatSignedVndDeltaString(signedTotalDiscrepancy, 'signedAmount'),
          absoluteAmount: formatWholeVndString(absoluteTotalDiscrepancy, 'absoluteAmount'),
          affectedTeachers: affectedTeacherIds.size,
          affectedEarnings: affectedEarningIds.size,
          affectedPayouts: affectedPayoutIds.size,
          affectedOrders: affectedOrderIds.size
        },
        anomalies
      }
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      maxWait: 10000,
      timeout: 30000
    }
  )

  const durationMs = performance.now() - startedAt
  if (result.completeness.anomaliesTotal > 0) {
    emitCommissionDiagnostic({
      event: 'reconciliation_anomaly_detected',
      status: result.status,
      anomalyCount: result.completeness.anomaliesTotal,
      durationMs
    })
  }
  emitCommissionDiagnostic({
    event: 'reconciliation_completed',
    status: result.status,
    anomalyCount: result.completeness.anomaliesTotal,
    durationMs
  })

  return result
}
