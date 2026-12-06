/**
 * TMDEMY — INTERNAL COMMISSION & RELEASE DIAGNOSTICS (STEP 09.2 + STEP 09.3)
 *
 * Emits redacted, structured JSON operational events strictly AFTER commit
 * (or on transaction retry / failure) so rolled-back or retried attempts
 * never produce misleading duplicate recognition or release logs.
 *
 * NEVER log secrets, API keys, raw webhook payloads, bank account numbers,
 * or stack traces containing sensitive query parameters.
 */

export type CommissionDiagnosticEventName =
  | 'commission_recognized'
  | 'commission_already_recognized'
  | 'commission_feature_disabled'
  | 'commission_skipped'
  | 'commission_configuration_error'
  | 'commission_snapshot_validation_failed'
  | 'commission_ledger_integrity_failed'
  | 'settlement_transaction_retry'
  | 'settlement_retry_exhausted'
  // STEP 09.3 — Wallet, Release Worker & Reconciliation operational events
  | 'release_worker_started'
  | 'release_worker_stopped'
  | 'release_sweep_started'
  | 'release_sweep_completed'
  | 'earning_released'
  | 'earning_already_released'
  | 'earning_not_due'
  | 'release_transaction_retry'
  | 'release_failed'
  | 'release_retry_exhausted'
  | 'overdue_earning_detected'
  | 'wallet_integrity_discrepancy'
  | 'reconciliation_completed'
  | 'reconciliation_anomaly_detected'
  // STEP 10.1 — Teacher Payout Engine operational events (never log bank account numbers)
  | 'payout_requested'
  | 'payout_approved'
  | 'payout_canceled'
  | 'payout_rejected'
  | 'payout_paid'
  | 'payout_transaction_retry'
  | 'payout_retry_exhausted'

export interface CommissionDiagnosticPayload {
  event: CommissionDiagnosticEventName
  orderId?: string
  paymentTransactionId?: string
  earningId?: string
  payoutId?: string
  teacherId?: string
  policyVersion?: number
  outcome?: string
  reason?: string
  errorCode?: string
  retryAttempt?: number
  durationMs?: number
  processedCount?: number
  releasedCount?: number
  skippedCount?: number
  failedCount?: number
  overdueCount?: number
  releaseDelayMs?: number
  anomalyCount?: number
  status?: string
}

const ERROR_EVENTS = new Set<CommissionDiagnosticEventName>([
  'commission_configuration_error',
  'commission_snapshot_validation_failed',
  'commission_ledger_integrity_failed',
  'settlement_retry_exhausted',
  'release_failed',
  'release_retry_exhausted',
  'wallet_integrity_discrepancy',
  'reconciliation_anomaly_detected',
  'payout_retry_exhausted'
])

const WARN_EVENTS = new Set<CommissionDiagnosticEventName>([
  'settlement_transaction_retry',
  'release_transaction_retry',
  'overdue_earning_detected',
  'payout_transaction_retry'
])

export const emitCommissionDiagnostic = (payload: CommissionDiagnosticPayload): void => {
  const safeRecord: Record<string, string | number> = {
    component: 'commission',
    event: payload.event
  }
  if (payload.orderId) safeRecord.orderId = payload.orderId
  if (payload.paymentTransactionId) safeRecord.paymentTransactionId = payload.paymentTransactionId
  if (payload.earningId) safeRecord.earningId = payload.earningId
  if (payload.payoutId) safeRecord.payoutId = payload.payoutId
  if (payload.teacherId) safeRecord.teacherId = payload.teacherId
  if (payload.policyVersion !== undefined) safeRecord.policyVersion = payload.policyVersion
  if (payload.outcome) safeRecord.outcome = payload.outcome
  if (payload.reason) safeRecord.reason = payload.reason
  if (payload.errorCode) safeRecord.errorCode = payload.errorCode
  if (payload.retryAttempt !== undefined) safeRecord.retryAttempt = payload.retryAttempt
  if (payload.durationMs !== undefined) safeRecord.durationMs = Math.round(payload.durationMs)
  if (payload.processedCount !== undefined) safeRecord.processedCount = payload.processedCount
  if (payload.releasedCount !== undefined) safeRecord.releasedCount = payload.releasedCount
  if (payload.skippedCount !== undefined) safeRecord.skippedCount = payload.skippedCount
  if (payload.failedCount !== undefined) safeRecord.failedCount = payload.failedCount
  if (payload.overdueCount !== undefined) safeRecord.overdueCount = payload.overdueCount
  if (payload.releaseDelayMs !== undefined) safeRecord.releaseDelayMs = Math.round(payload.releaseDelayMs)
  if (payload.anomalyCount !== undefined) safeRecord.anomalyCount = payload.anomalyCount
  if (payload.status) safeRecord.status = payload.status

  const line = JSON.stringify(safeRecord)
  if (ERROR_EVENTS.has(payload.event)) {
    console.error(line)
  } else if (WARN_EVENTS.has(payload.event)) {
    console.warn(line)
  } else {
    console.info(line)
  }
}
