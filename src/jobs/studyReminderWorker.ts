import { StudyReminderExecutionResult, StudyReminderSweepSummary } from '~/models/studyReminder.model'
import {
  findDueStudyReminderSettings,
  findReminderBatchDataForUsers,
  markAbandonedClaimsAsFailed
} from '~/repositories/studyReminder.repository'
import { executeStudyReminderForDueSetting, StudyReminderDeliveryDeps } from '~/services/studyReminder.service'

/**
 * TMDEMY — STUDY REMINDER V2 WORKER (SCHEDULING & ORCHESTRATION ONLY)
 *
 * Single active Study Reminder scheduler attached ONLY in `src/index.ts` (never `src/app.ts`).
 *
 * Design Properties:
 * - Overlap guard (`isSweepRunning`).
 * - Abandoned-claim recovery (`markAbandonedClaimsAsFailed` + per-delivery CAS recovery).
 * - Multi-instance lock safety via DB processing locks inside `executeStudyReminderForDueSetting`.
 * - Bounded concurrency (`5`) and batch size (`50`).
 * - Unreferenced interval timer (`timer.unref()`) and graceful drain on shutdown.
 */

const SWEEP_INTERVAL_MS = 60 * 1000 // 60 seconds
const SWEEP_BATCH_LIMIT = 50
const SWEEP_CONCURRENCY = 5

let sweepTimer: ReturnType<typeof setInterval> | null = null
let isSweepRunning = false
let activeSweepPromise: Promise<StudyReminderSweepSummary> | null = null

export interface RunStudyReminderSweepOptions {
  referenceDate?: Date
  batchLimit?: number
  concurrency?: number
  deps?: StudyReminderDeliveryDeps
}

export const runStudyReminderSweep = async (
  options?: RunStudyReminderSweepOptions
): Promise<StudyReminderSweepSummary> => {
  const referenceDate = options?.referenceDate ?? new Date()
  const batchLimit = Math.min(Math.max(options?.batchLimit ?? SWEEP_BATCH_LIMIT, 1), 200)
  const concurrency = Math.min(Math.max(options?.concurrency ?? SWEEP_CONCURRENCY, 1), 20)

  const emptySummary: StudyReminderSweepSummary = {
    referenceDate,
    dueCount: 0,
    processedCount: 0,
    deliveredCount: 0,
    skippedCount: 0,
    failedCount: 0,
    duplicateCount: 0,
    lockContentionCount: 0,
    outcomes: []
  }

  if (isSweepRunning) {
    return emptySummary
  }

  isSweepRunning = true

  const sweepTask = (async (): Promise<StudyReminderSweepSummary> => {
    // Reclaim any abandoned CLAIMED deliveries (>5 min old) before processing due reminders
    await markAbandonedClaimsAsFailed(referenceDate).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`[StudyReminderWorker] Abandoned claim recovery error: ${msg}`)
    })

    const dueSettings = await findDueStudyReminderSettings(referenceDate, batchLimit)
    if (dueSettings.length === 0) {
      return emptySummary
    }

    const userIds = Array.from(new Set(dueSettings.map((s) => s.userId)))
    const batchDataMap = await findReminderBatchDataForUsers(userIds)

    let deliveredCount = 0
    let skippedCount = 0
    let failedCount = 0
    let duplicateCount = 0
    let lockContentionCount = 0
    let processedCount = 0
    const outcomes: StudyReminderExecutionResult[] = []

    let cursor = 0
    const workerCount = Math.min(concurrency, dueSettings.length)

    const runLane = async () => {
      while (cursor < dueSettings.length) {
        const index = cursor++
        const dueSetting = dueSettings[index]
        const batchData = batchDataMap.get(dueSetting.userId) ?? {
          enrollments: [],
          certificateCourseIds: new Set<string>(),
          courseLastActivityMap: new Map<string, Date>(),
          courseLastRemindedMap: new Map<string, Date>()
        }

        try {
          const exec = await executeStudyReminderForDueSetting({
            dueSetting,
            batchData,
            referenceDate,
            deps: options?.deps
          })

          if (!exec.lockAcquired) {
            lockContentionCount++
            continue
          }

          processedCount++
          if (exec.result) {
            outcomes.push(exec.result)
            if (exec.result.outcome === 'DELIVERED') {
              deliveredCount++
            } else if (exec.result.outcome === 'PARTIAL_FAILURE') {
              deliveredCount++
              failedCount++
            } else if (exec.result.outcome === 'FAILED') {
              failedCount++
            } else if (exec.result.outcome === 'DUPLICATE') {
              duplicateCount++
            } else {
              skippedCount++
            }
          }
        } catch (err: unknown) {
          processedCount++
          failedCount++
          const msg = err instanceof Error ? err.message : String(err)
          console.error(`[StudyReminderWorker] Unhandled error for user ${dueSetting.userId}: ${msg}`)
        }
      }
    }

    await Promise.all(Array.from({ length: workerCount }, () => runLane()))

    return {
      referenceDate,
      dueCount: dueSettings.length,
      processedCount,
      deliveredCount,
      skippedCount,
      failedCount,
      duplicateCount,
      lockContentionCount,
      outcomes
    }
  })()

  activeSweepPromise = sweepTask

  try {
    return await sweepTask
  } finally {
    isSweepRunning = false
    if (activeSweepPromise === sweepTask) {
      activeSweepPromise = null
    }
  }
}

export const startStudyReminderWorker = (): void => {
  if (sweepTimer) {
    return
  }

  console.log('[StudyReminderWorker] Starting Study Reminder V2 worker (interval: 60s)...')

  sweepTimer = setInterval(() => {
    runStudyReminderSweep().catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`[StudyReminderWorker] Sweep failed: ${msg}`)
    })
  }, SWEEP_INTERVAL_MS)

  if (typeof sweepTimer.unref === 'function') {
    sweepTimer.unref()
  }
}

export const stopStudyReminderWorker = async (): Promise<void> => {
  if (sweepTimer) {
    clearInterval(sweepTimer)
    sweepTimer = null
  }

  if (activeSweepPromise) {
    try {
      await activeSweepPromise
    } catch {
      // Errors already logged inside sweep
    }
  }

  console.log('[StudyReminderWorker] Study Reminder V2 worker stopped.')
}

export const isStudyReminderWorkerRunning = (): boolean => {
  return sweepTimer !== null
}
