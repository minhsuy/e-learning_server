import { performance } from 'node:perf_hooks'

let samples = 0,
  accepted = 0,
  failed = 0,
  totalMs = 0
export const beginPaymentIngestionTiming = (): number => performance.now()
export const recordPaymentIngestion = (startedAt: number, outcome: 'accepted' | 'failed'): void => {
  const durationMs = Math.max(0, performance.now() - startedAt)
  samples++
  totalMs += durationMs
  if (outcome === 'accepted') accepted++
  else failed++
  console.info(
    JSON.stringify({ component: 'sepay', event: 'webhook_ingestion', outcome, durationMs: Math.round(durationMs) })
  )
}
export const readPaymentIngestionDiagnostics = () => ({
  samples,
  accepted,
  failed,
  averageMs: samples ? totalMs / samples : null,
  scope: 'current-process-authenticated-ingestion' as const
})
