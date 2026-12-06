import { sepayWorkerConfigSchema, SepayWorkerConfig } from '~/models/payment.model'
import { findEligibleWebhookEvents, terminalizeExhaustedWebhookEvents } from '~/repositories/payment.repository'
import { processStoredSepayEvent } from './payment.service'

export const getSepayWorkerConfig = (): SepayWorkerConfig =>
  sepayWorkerConfigSchema.parse({
    enabled: process.env.SEPAY_WEBHOOK_WORKER_ENABLED,
    pollIntervalMs: process.env.SEPAY_WEBHOOK_POLL_INTERVAL_MS,
    batchSize: process.env.SEPAY_WEBHOOK_BATCH_SIZE,
    concurrency: process.env.SEPAY_WEBHOOK_CONCURRENCY,
    maxAttempts: process.env.SEPAY_WEBHOOK_MAX_ATTEMPTS
  })

export const createSepayWebhookWorker = (
  config: SepayWorkerConfig = getSepayWorkerConfig(),
  // Optional exact-ID restriction for isolated integration tests/targeted maintenance.
  providerTransactionIds?: bigint[]
) => {
  let timer: NodeJS.Timeout | undefined
  let running = false
  let inFlight: Promise<void> | undefined

  const processBatch = async (): Promise<void> => {
    const now = new Date(),
      staleBefore = new Date(now.getTime() - 120000)
    await terminalizeExhaustedWebhookEvents({
      staleBefore,
      maxAttempts: config.maxAttempts,
      providerTransactionIds,
      take: config.batchSize
    })
    const events = await findEligibleWebhookEvents({
      now,
      staleBefore,
      maxAttempts: config.maxAttempts,
      take: config.batchSize,
      providerTransactionIds
    })
    let index = 0
    await Promise.all(
      Array.from({ length: Math.min(config.concurrency, events.length) }, async () => {
        while (running && index < events.length) {
          const event = events[index++]
          try {
            await processStoredSepayEvent(event.providerTransactionId, config.maxAttempts)
          } catch {
            console.error('[SePayWorker] Event processing failed; persisted claim/retry metadata retained')
          }
        }
      })
    )
  }
  const schedule = (delay: number): void => {
    if (!running) return
    timer = setTimeout(() => {
      void runOnce()
    }, delay)
    timer.unref()
  }
  const runOnce = (): Promise<void> => {
    if (!running) return Promise.resolve()
    if (inFlight) return inFlight
    inFlight = processBatch()
      .catch(() => {
        console.error('[SePayWorker] Inbox discovery unavailable; will retry next poll')
      })
      .finally(() => {
        inFlight = undefined
        schedule(config.pollIntervalMs)
      })
    return inFlight
  }
  return {
    start: (): void => {
      if (running || !config.enabled) return
      running = true
      schedule(0) // Startup recovery; subsequent sweeps run only after the prior batch finishes.
    },
    stop: async (): Promise<void> => {
      running = false
      if (timer) clearTimeout(timer)
      timer = undefined
      await inFlight
    },
    isRunning: (): boolean => running
  }
}

let worker: ReturnType<typeof createSepayWebhookWorker> | undefined
export const startSepayWebhookWorker = (): void => {
  if (worker) return
  try {
    worker = createSepayWebhookWorker()
    worker.start()
  } catch {
    console.error('[SePayWorker] Invalid worker configuration; startup disabled')
  }
}
export const stopSepayWebhookWorker = async (): Promise<void> => {
  await worker?.stop()
  worker = undefined
}
