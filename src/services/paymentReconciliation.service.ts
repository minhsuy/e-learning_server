import {
  reconciliationFindingSchema,
  ReconciliationFinding,
  reconciliationQuerySchema,
  reconciliationWindowSchema,
  ReconciliationWindow,
  SepayV2Transaction
} from '~/models/payment.model'
import {
  readPaymentDiagnosticAggregates,
  readPaymentReconciliationSnapshot,
  ReconciliationTransactionPayload
} from '~/repositories/paymentReconciliation.repository'
import { runPaymentTransaction } from './payment.service'
import { requireActivePaymentAdmin } from './paymentHttp.service'
import { readPaymentIngestionDiagnostics } from './paymentDiagnostics.service'
import { createSepayReconciliationClient } from './sepayReconciliationClient.service'

export const deriveInternalPaymentFindings = (
  snapshot: Awaited<ReturnType<typeof readPaymentReconciliationSnapshot>>,
  now: Date
): ReconciliationFinding[] => {
  const findings: ReconciliationFinding[] = []
  for (const order of snapshot.orders) {
    if (order.status === 'COMPLETED') {
      if (!order._count.paymentTransactions)
        findings.push({ kind: 'COMPLETED_WITHOUT_PAYMENT', outcome: 'REQUIRES_MANUAL_REVIEW', orderId: order.id })
      if (
        !order.courseId ||
        !snapshot.enrollments.some(
          (e) => e.userId === order.userId && e.courseId === order.courseId && e.status !== 'CANCELED'
        )
      ) {
        findings.push({ kind: 'COMPLETED_WITHOUT_ENROLLMENT', outcome: 'REQUIRES_MANUAL_REVIEW', orderId: order.id })
      }
    }
    if (order.paymentTransactions.length > 1)
      findings.push({ kind: 'DUPLICATE_INCOMING', outcome: 'DUPLICATE_PAYMENT', orderId: order.id })
    if (order.status === 'PENDING' && order.expiresAt && order.expiresAt <= now && !order._count.paymentTransactions) {
      findings.push({ kind: 'EXPIRED_UNPAID', outcome: 'REQUIRES_MANUAL_REVIEW', orderId: order.id })
    }
  }
  for (const row of snapshot.transactions) {
    const sepayOrder = row.order?.paymentMethod === 'SEPAY_BANK_TRANSFER'
    if (row.status === 'SUCCESS' && (!row.order || (sepayOrder && row.order.status !== 'COMPLETED'))) {
      findings.push({
        kind: 'SUCCESS_ORDER_NOT_COMPLETED',
        outcome: 'REQUIRES_MANUAL_REVIEW',
        transactionId: row.id,
        ...(row.orderId && { orderId: row.orderId })
      })
    }
    if (row.status === 'SUCCESS' && sepayOrder && row.order && !row.transferAmount.eq(row.order.total)) {
      findings.push({ kind: 'MANUAL_REVIEW', outcome: 'AMOUNT_MISMATCH', transactionId: row.id, orderId: row.order.id })
    }
    if (row.status === 'PENDING_MANUAL_REVIEW') {
      findings.push({
        kind: row.orderId ? 'MANUAL_REVIEW' : 'UNMATCHED_INCOMING',
        outcome: 'REQUIRES_MANUAL_REVIEW',
        transactionId: row.id,
        ...(row.orderId && { orderId: row.orderId })
      })
    }
    if (
      sepayOrder &&
      row.order?.expiresAt &&
      row.transferType === 'in' &&
      row.transactionDate &&
      row.transactionDate > row.order.expiresAt
    ) {
      findings.push({
        kind: 'LATE_TRANSFER',
        outcome: 'REQUIRES_MANUAL_REVIEW',
        transactionId: row.id,
        orderId: row.order.id
      })
    }
  }
  for (const row of snapshot.events) {
    if (row.status === 'FAILED' && !row.nextRetryAt)
      findings.push({ kind: 'RETRY_EXHAUSTED', outcome: 'REQUIRES_MANUAL_REVIEW', eventId: row.id })
    else if (
      (row.status === 'RECEIVED' && now.getTime() - row.receivedAt.getTime() >= 120000) ||
      (row.status === 'PROCESSING' &&
        (!row.processingStartedAt || now.getTime() - row.processingStartedAt.getTime() >= 120000)) ||
      (row.status === 'FAILED' && row.nextRetryAt && now.getTime() - row.nextRetryAt.getTime() >= 120000)
    ) {
      findings.push({ kind: 'STALLED_INBOX', outcome: 'REQUIRES_MANUAL_REVIEW', eventId: row.id })
    }
  }
  for (const row of snapshot.coupons)
    if (row.used < 0 || (row.limit !== null && row.used > row.limit)) {
      findings.push({ kind: 'INVALID_COUPON_CAPACITY', outcome: 'REQUIRES_MANUAL_REVIEW', couponId: row.id })
    }
  return findings.map((finding) => reconciliationFindingSchema.parse(finding))
}

export const matchSepayV2Transactions = (
  external: SepayV2Transaction[],
  internal: ReconciliationTransactionPayload[],
  window: ReconciliationWindow,
  internalComplete: boolean
): ReconciliationFinding[] => {
  const findings: ReconciliationFinding[] = [],
    represented = new Set<string>()
  const amount = (row: SepayV2Transaction) => (row.transfer_type === 'in' ? row.amount_in : row.amount_out)
  const code = (value: string | null) => value?.trim().toUpperCase() || null
  for (const bank of external) {
    const reference = bank.reference_number?.trim()
    const sameAccount = internal.filter(
      (row) => row.accountNumber === bank.account_number && row.transferType === bank.transfer_type
    )
    const identityCandidates = sameAccount.filter(
      (row) =>
        reference &&
        row.referenceCode?.trim() === reference &&
        row.gateway?.toUpperCase() === bank.bank_brand_name.toUpperCase() &&
        row.transactionDate?.getTime() === bank.transaction_date.getTime() &&
        (row.subAccount || '') === (bank.va || '')
    )
    const exactFields = identityCandidates.filter(
      (row) =>
        row.transferAmount.eq(amount(bank)) &&
        (!code(row.paymentCode) || !code(bank.code) || code(row.paymentCode) === code(bank.code))
    )
    const base = { kind: 'PROVIDER_CORRELATION' as const, providerUuid: bank.id }
    if (exactFields.length === 1 && internalComplete) {
      const row = exactFields[0]
      represented.add(row.id)
      findings.push({
        ...base,
        outcome: 'MATCHED',
        matchConfidence: 'HIGH_CONFIDENCE_CANDIDATE',
        transactionId: row.id,
        ...(row.orderId && { orderId: row.orderId })
      })
    } else if (exactFields.length > 0) {
      exactFields.forEach((row) => represented.add(row.id))
      findings.push({ ...base, outcome: 'AMBIGUOUS_MATCH', matchConfidence: 'AMBIGUOUS' })
    } else if (
      internalComplete &&
      identityCandidates.length === 1 &&
      !identityCandidates[0].transferAmount.eq(amount(bank))
    ) {
      const row = identityCandidates[0]
      represented.add(row.id)
      findings.push({
        ...base,
        outcome: 'AMOUNT_MISMATCH',
        matchConfidence: 'HIGH_CONFIDENCE_CANDIDATE',
        transactionId: row.id
      })
    } else {
      // Code + amount never establishes transaction identity, even for one row.
      const weak = sameAccount.filter(
        (row) =>
          code(bank.code) &&
          code(row.paymentCode) === code(bank.code) &&
          row.transferAmount.eq(amount(bank)) &&
          !(reference && row.referenceCode?.trim() && row.referenceCode.trim() !== reference)
      )
      weak.forEach((row) => represented.add(row.id))
      identityCandidates.forEach((row) => represented.add(row.id))
      findings.push({
        ...base,
        outcome: weak.length || identityCandidates.length ? 'AMBIGUOUS_MATCH' : 'MISSING_INTERNAL_RECORD',
        matchConfidence: weak.length || identityCandidates.length ? 'AMBIGUOUS' : 'NONE'
      })
    }
  }
  const candidateCounts = new Map<string, number>()
  for (const row of findings)
    if (row.outcome === 'MATCHED' && row.transactionId)
      candidateCounts.set(row.transactionId, (candidateCounts.get(row.transactionId) ?? 0) + 1)
  for (const row of findings)
    if (row.transactionId && (candidateCounts.get(row.transactionId) ?? 0) > 1) row.outcome = 'DUPLICATE_PAYMENT'
  if (internalComplete)
    for (const row of internal) {
      if (
        row.status === 'SUCCESS' &&
        row.order?.paymentMethod === 'SEPAY_BANK_TRANSFER' &&
        row.transactionDate &&
        row.transactionDate >= window.from &&
        row.transactionDate <= window.to &&
        !represented.has(row.id)
      ) {
        findings.push({
          kind: 'PROVIDER_CORRELATION',
          outcome: 'MISSING_PROVIDER_CONFIRMATION',
          transactionId: row.id,
          ...(row.orderId && { orderId: row.orderId }),
          matchConfidence: 'NONE'
        })
      }
    }
  return findings.map((finding) => reconciliationFindingSchema.parse(finding))
}

export const getPaymentReconciliationService = async (
  actorId: string,
  input: unknown,
  options: {
    scope?: { userIds?: string[]; providerTransactionIds?: bigint[] }
    client?: ReturnType<typeof createSepayReconciliationClient>
  } = {}
) => {
  const parsed = reconciliationQuerySchema.safeParse(input)
  if (!parsed.success) throw Object.assign(new Error('Invalid reconciliation query'), { statusCode: 400 })
  const now = new Date(),
    query = parsed.data
  const windowResult = reconciliationWindowSchema.safeParse({
    from: query.from ?? new Date(now.getTime() - 30 * 86400000),
    to: query.to ?? now
  })
  if (!windowResult.success) throw Object.assign(new Error('Invalid reconciliation window'), { statusCode: 400 })
  const window = windowResult.data
  const snapshot = await runPaymentTransaction(async (tx) => {
    await requireActivePaymentAdmin(actorId, tx)
    return readPaymentReconciliationSnapshot(window, query.limit, options.scope, tx)
  })
  const findings = deriveInternalPaymentFindings(snapshot, now)
  const client = options.client ?? createSepayReconciliationClient()
  let external: {
    status: 'NOT_REQUESTED' | 'NOT_CONFIGURED' | 'AVAILABLE' | 'UNAVAILABLE'
    complete: boolean
    nextCursor: string | null
    transactions: number
    reason?: string
    environment?: string
  } = {
    status: client.isConfigured() ? 'NOT_REQUESTED' : 'NOT_CONFIGURED',
    complete: false,
    nextCursor: null,
    transactions: 0
  }
  if (query.external) {
    if (!client.isConfigured()) external.status = 'NOT_CONFIGURED'
    else
      try {
        const fetched = await client.listTransactions(window)
        findings.push(
          ...matchSepayV2Transactions(fetched.transactions, snapshot.transactions, window, snapshot.complete)
        )
        external = {
          status: 'AVAILABLE',
          complete: true,
          nextCursor: fetched.nextCursor,
          transactions: fetched.transactions.length,
          environment: fetched.environment
        }
      } catch (error: unknown) {
        const allowedReasons = [
          'PROVIDER_TIMEOUT',
          'INVALID_PROVIDER_RESPONSE',
          'RATE_LIMITED',
          'PROVIDER_UNAVAILABLE',
          'PROVIDER_REJECTED',
          'INCOMPLETE_PROVIDER_SCAN'
        ]
        const reason =
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          typeof error.code === 'string' &&
          allowedReasons.includes(error.code)
            ? error.code
            : 'PROVIDER_UNAVAILABLE'
        external = {
          status: 'UNAVAILABLE',
          complete: false,
          nextCursor: null,
          transactions: 0,
          reason
        }
      }
  }
  return {
    generatedAt: now,
    window,
    internal: {
      complete: snapshot.complete,
      limit: query.limit,
      scanned: {
        orders: snapshot.orders.length,
        transactions: snapshot.transactions.length,
        unresolvedEvents: snapshot.events.length
      },
      excluded: snapshot.excluded
    },
    external,
    durableProviderUuidMappingSupported: false,
    automaticRepair: false,
    findings
  }
}

export const getPaymentDiagnosticsService = async (actorId: string) =>
  runPaymentTransaction(async (tx) => {
    await requireActivePaymentAdmin(actorId, tx)
    return {
      generatedAt: new Date(),
      ...(await readPaymentDiagnosticAggregates(new Date(), tx)),
      ingestionLatency: readPaymentIngestionDiagnostics()
    }
  })
