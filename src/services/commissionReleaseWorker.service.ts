import { performance } from 'node:perf_hooks'
import {
  CommissionDomainError,
  CommissionReleaseWorkerConfig,
  commissionReleaseWorkerConfigSchema
} from '~/models/commission.model'
import {
  findDuePendingEarningCandidates,
  getDbAuthoritativeTimestamp,
  getDuePendingBacklogMetrics
} from '~/repositories/commission.repository'
import { emitCommissionDiagnostic } from '~/services/commissionDiagnostics.service'
import { CommissionReleaseTestHooks, releaseTeacherEarningService } from '~/services/commissionRelease.service'

/**
 * TMDEMY — PERIODIC COMMISSION HOLDING-PERIOD RELEASE WORKER (STEP 09.3)
 *
 * Mirrors the established `sepayWebhookWorker.service.ts` non-overlapping
 * self-scheduling `setTimeout` + `timer.unref()` + graceful drain architecture.
 *
 * Operational guarantees:
 * - Never activates Commission or bootstraps policies.
 * - Never recognizes new earnings; ONLY transitions already-matured PENDING earnings.
 * - Per-earning fault isolation + bounded in-memory failure cooldown prevents poison rows
 *   from blocking healthy matured earnings.
 * - Candidate discovery is advisory; every release re-locks & revalidates inside SERIALIZABLE tx.
 * - Safe across multiple Backend instances and restarts (PostgreSQL is sole source of truth).
 */

const MAX_COOLDOWN_ENTRIES = 2000

interface CooldownEntry {
  failures: number
  retryAfterMs: number
  lastErrorCode: string
}

export interface ReleaseSweepSummary {
  cutoffAt: Date
  candidatesFound: number
  processedCount: number
  releasedCount: number
  skippedCount: number
  failedCount: number
  dueBacklog: number
  overdueCount: number
  oldestOverdueAgeMs: number | null
  maxReleaseDelayMs: number | null
  durationMs: number
}

export interface ReleaseWorkerDiagnostics {
  enabled: boolean
  running: boolean
  inSweep: boolean
  pollIntervalMs: number
  batchSize: number
  concurrency: number
  failureCooldownMs: number
  overdueAlertThresholdMs: number
  lastSuccessfulSweepAt: Date | null
  lastFailedSweepAt: Date | null
  lastErrorCategory: string | null
  lastSweep: ReleaseSweepSummary | null
  lifetimeProcessed: number
  lifetimeReleased: number
  lifetimeSkipped: number
  lifetimeFailed: number
  cooldownActiveCount: number
}

export const getCommissionReleaseWorkerConfig = (): CommissionReleaseWorkerConfig =>
  commissionReleaseWorkerConfigSchema.parse({
    enabled: process.env.COMMISSION_RELEASE_WORKER_ENABLED,
    pollIntervalMs: process.env.COMMISSION_RELEASE_POLL_INTERVAL_MS,
    batchSize: process.env.COMMISSION_RELEASE_BATCH_SIZE,
    concurrency: process.env.COMMISSION_RELEASE_CONCURRENCY,
    failureCooldownMs: process.env.COMMISSION_RELEASE_FAILURE_COOLDOWN_MS,
    overdueAlertThresholdMs: process.env.COMMISSION_RELEASE_OVERDUE_THRESHOLD_MS
  })

export interface CommissionReleaseWorkerTestOptions {
  /** Test-only per-earning hook selector (active ONLY when NODE_ENV === 'test') */
  getTestHooksForEarning?: (earningId: string) => CommissionReleaseTestHooks | undefined
  /** Test-only optional sweep cutoff override (capped by DB clock inside releaseTeacherEarningTx) */
  getCutoffOverride?: () => Date | undefined
}

export const createCommissionReleaseWorker = (
  config: CommissionReleaseWorkerConfig = getCommissionReleaseWorkerConfig(),
  testOptions?: CommissionReleaseWorkerTestOptions
) => {
  let timer: NodeJS.Timeout | undefined
  let running = false
  let inFlight: Promise<ReleaseSweepSummary | null> | undefined

  const cooldownMap = new Map<string, CooldownEntry>()

  const diagnostics: ReleaseWorkerDiagnostics = {
    enabled: config.enabled,
    running: false,
    inSweep: false,
    pollIntervalMs: config.pollIntervalMs,
    batchSize: config.batchSize,
    concurrency: config.concurrency,
    failureCooldownMs: config.failureCooldownMs,
    overdueAlertThresholdMs: config.overdueAlertThresholdMs,
    lastSuccessfulSweepAt: null,
    lastFailedSweepAt: null,
    lastErrorCategory: null,
    lastSweep: null,
    lifetimeProcessed: 0,
    lifetimeReleased: 0,
    lifetimeSkipped: 0,
    lifetimeFailed: 0,
    cooldownActiveCount: 0
  }

  const pruneCooldowns = (nowMs: number): string[] => {
    const active: string[] = []
    for (const [id, entry] of cooldownMap.entries()) {
      if (entry.retryAfterMs <= nowMs) {
        cooldownMap.delete(id)
      } else {
        active.push(id)
      }
    }
    diagnostics.cooldownActiveCount = active.length
    return active
  }

  const recordFailureCooldown = (earningId: string, errorCode: string, nowMs: number): void => {
    if (!cooldownMap.has(earningId) && cooldownMap.size >= MAX_COOLDOWN_ENTRIES) {
      const oldestKey = cooldownMap.keys().next().value
      if (oldestKey) cooldownMap.delete(oldestKey)
    }
    const prev = cooldownMap.get(earningId)
    const failures = (prev?.failures ?? 0) + 1
    const multiplier = Math.min(4, 2 ** Math.min(failures - 1, 2))
    cooldownMap.set(earningId, {
      failures,
      retryAfterMs: nowMs + config.failureCooldownMs * multiplier,
      lastErrorCode: errorCode
    })
    diagnostics.cooldownActiveCount = cooldownMap.size
    diagnostics.lastErrorCategory = errorCode
  }

  const executeSweep = async (): Promise<ReleaseSweepSummary> => {
    const startedAt = performance.now()
    const nowWallMs = Date.now()
    const testOpts = process.env.NODE_ENV === 'test' ? testOptions : undefined

    const dbNow = await getDbAuthoritativeTimestamp()
    const cutoffOverride = testOpts?.getCutoffOverride?.()
    const cutoffAt = cutoffOverride && cutoffOverride.getTime() < dbNow.getTime() ? cutoffOverride : dbNow

    const excludeIds = pruneCooldowns(nowWallMs)

    const candidates = await findDuePendingEarningCandidates({
      cutoffAt,
      limit: config.batchSize,
      excludeIds
    })

    if (candidates.length > 0) {
      emitCommissionDiagnostic({
        event: 'release_sweep_started',
        processedCount: candidates.length
      })
    }

    let processedCount = 0
    let releasedCount = 0
    let skippedCount = 0
    let failedCount = 0
    let maxReleaseDelayMs: number | null = null

    let index = 0
    const workerSlots = Math.min(config.concurrency, candidates.length)
    await Promise.all(
      Array.from({ length: workerSlots }, async () => {
        while (index < candidates.length) {
          const candidate = candidates[index++]
          processedCount++
          try {
            const hooks = testOpts?.getTestHooksForEarning?.(candidate.id)
            const outcome = await releaseTeacherEarningService(candidate.id, {
              cutoffAt,
              __testHooks: hooks
            })
            if (outcome.status === 'RELEASED') {
              releasedCount++
              cooldownMap.delete(candidate.id)
              if (maxReleaseDelayMs === null || outcome.releaseDelayMs > maxReleaseDelayMs) {
                maxReleaseDelayMs = outcome.releaseDelayMs
              }
            } else {
              skippedCount++
              cooldownMap.delete(candidate.id)
            }
          } catch (error: unknown) {
            failedCount++
            const errorCode = error instanceof CommissionDomainError ? error.code : 'RELEASE_UNEXPECTED_ERROR'
            recordFailureCooldown(candidate.id, errorCode, Date.now())
          }
        }
      })
    )

    const overdueCutoffAt = new Date(cutoffAt.getTime() - config.overdueAlertThresholdMs)
    const backlog = await getDuePendingBacklogMetrics({ cutoffAt, overdueCutoffAt })
    const oldestOverdueAgeMs =
      backlog.overdueCount > 0 && backlog.oldestDueAvailableAt
        ? Math.max(0, cutoffAt.getTime() - backlog.oldestDueAvailableAt.getTime())
        : null

    const durationMs = performance.now() - startedAt
    const summary: ReleaseSweepSummary = {
      cutoffAt,
      candidatesFound: candidates.length,
      processedCount,
      releasedCount,
      skippedCount,
      failedCount,
      dueBacklog: backlog.dueCount,
      overdueCount: backlog.overdueCount,
      oldestOverdueAgeMs,
      maxReleaseDelayMs,
      durationMs
    }

    diagnostics.lastSuccessfulSweepAt = cutoffAt
    diagnostics.lastSweep = summary
    diagnostics.lifetimeProcessed += processedCount
    diagnostics.lifetimeReleased += releasedCount
    diagnostics.lifetimeSkipped += skippedCount
    diagnostics.lifetimeFailed += failedCount
    diagnostics.cooldownActiveCount = cooldownMap.size

    if (backlog.overdueCount > 0) {
      emitCommissionDiagnostic({
        event: 'overdue_earning_detected',
        overdueCount: backlog.overdueCount,
        releaseDelayMs: oldestOverdueAgeMs ?? undefined
      })
    }

    // Avoid noisy logs on idle empty sweeps with zero overdue backlog
    if (processedCount > 0 || failedCount > 0 || backlog.overdueCount > 0) {
      emitCommissionDiagnostic({
        event: 'release_sweep_completed',
        processedCount,
        releasedCount,
        skippedCount,
        failedCount,
        overdueCount: backlog.overdueCount,
        durationMs
      })
    }

    return summary
  }

  const schedule = (delayMs: number): void => {
    if (!running) return
    timer = setTimeout(() => {
      void runSweepInternal(true)
    }, delayMs)
    timer.unref()
  }

  const runSweepInternal = (rescheduleAfter: boolean): Promise<ReleaseSweepSummary | null> => {
    if (inFlight) return inFlight
    diagnostics.inSweep = true
    inFlight = executeSweep()
      .catch((error: unknown) => {
        diagnostics.lastFailedSweepAt = new Date()
        diagnostics.lastErrorCategory = error instanceof CommissionDomainError ? error.code : 'SWEEP_DISCOVERY_ERROR'
        emitCommissionDiagnostic({
          event: 'release_failed',
          errorCode: diagnostics.lastErrorCategory
        })
        return null
      })
      .finally(() => {
        diagnostics.inSweep = false
        inFlight = undefined
        if (rescheduleAfter && running) {
          schedule(config.pollIntervalMs)
        }
      })
    return inFlight
  }

  return {
    start: (): void => {
      if (running || !config.enabled) return
      running = true
      diagnostics.running = true
      emitCommissionDiagnostic({
        event: 'release_worker_started'
      })
      schedule(0) // Bounded initial startup sweep; subsequent sweeps run strictly after prior finishes
    },
    stop: async (): Promise<void> => {
      const wasRunning = running
      running = false
      diagnostics.running = false
      if (timer) clearTimeout(timer)
      timer = undefined
      await inFlight
      if (wasRunning) {
        emitCommissionDiagnostic({
          event: 'release_worker_stopped'
        })
      }
    },
    /**
     * Triggers one bounded non-overlapping sweep (reused by tests and diagnostics).
     * Never starts the background timer loop if stopped.
     */
    runSweepOnce: (): Promise<ReleaseSweepSummary | null> => runSweepInternal(false),
    isRunning: (): boolean => running,
    getDiagnostics: (): ReleaseWorkerDiagnostics => ({ ...diagnostics }),
    clearCooldownsForTests: (): void => {
      if (process.env.NODE_ENV !== 'test') return
      cooldownMap.clear()
      diagnostics.cooldownActiveCount = 0
    }
  }
}

let singletonWorker: ReturnType<typeof createCommissionReleaseWorker> | undefined

export const startCommissionReleaseWorker = (): void => {
  if (singletonWorker) return
  try {
    singletonWorker = createCommissionReleaseWorker()
    singletonWorker.start()
  } catch {
    console.error('[CommissionReleaseWorker] Invalid worker configuration; startup disabled')
  }
}

export const stopCommissionReleaseWorker = async (): Promise<void> => {
  await singletonWorker?.stop()
  singletonWorker = undefined
}

export const getCommissionReleaseWorkerDiagnostics = (): ReleaseWorkerDiagnostics | null =>
  singletonWorker ? singletonWorker.getDiagnostics() : null
