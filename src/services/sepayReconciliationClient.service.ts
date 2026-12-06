import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import {
  reconciliationWindowSchema,
  ReconciliationWindow,
  SepayReconciliationConfig,
  sepayReconciliationConfigSchema,
  sepayV2TransactionPageSchema,
  SepayV2Transaction
} from '~/models/payment.model'

export const getSepayReconciliationConfig = (): SepayReconciliationConfig | null => {
  const parsed = sepayReconciliationConfigSchema.safeParse({
    enabled: process.env.SEPAY_RECONCILIATION_ENABLED,
    environment: process.env.SEPAY_RECONCILIATION_ENVIRONMENT,
    token: process.env.SEPAY_RECONCILIATION_API_TOKEN || undefined,
    timeoutMs: process.env.SEPAY_RECONCILIATION_TIMEOUT_MS,
    maxPages: process.env.SEPAY_RECONCILIATION_MAX_PAGES
  })
  return parsed.success ? parsed.data : null
}
const failure = (code: string, retryAfterSeconds?: number) =>
  Object.assign(new Error('External reconciliation unavailable'), {
    code,
    ...(retryAfterSeconds !== undefined && { retryAfterSeconds })
  })
const readBoundedJson = async (response: Response, signal: AbortSignal): Promise<unknown> => {
  if (Number(response.headers.get('content-length')) > 1048576) throw failure('INVALID_PROVIDER_RESPONSE')
  if (!response.body) throw failure('INVALID_PROVIDER_RESPONSE')
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = []
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  let size = 0
  try {
    if (signal.aborted) {
      cancel()
      throw failure('PROVIDER_TIMEOUT')
    }
    for (;;) {
      const item = await reader.read()
      if (item.done) break
      size += item.value.byteLength
      if (size > 1048576) {
        await reader.cancel()
        throw failure('INVALID_PROVIDER_RESPONSE')
      }
      chunks.push(item.value)
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
const providerDate = (value: Date): string => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    })
      .formatToParts(value)
      .map((part) => [part.type, part.value])
  )
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`
}

export const createSepayReconciliationClient = (
  config: SepayReconciliationConfig | null = getSepayReconciliationConfig(),
  dependencies: { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; now?: () => number } = {}
) => {
  const transport = dependencies.fetch ?? fetch,
    sleep = dependencies.sleep ?? delay,
    now = dependencies.now ?? Date.now
  let lastRequestAt: number | undefined
  const configured = !!config?.enabled && !!config.token
  const getPage = async (url: URL) => {
    if (!configured || !config?.token) throw failure('NOT_CONFIGURED')
    for (let attempt = 0; attempt < 3; attempt++) {
      if (lastRequestAt !== undefined) await sleep(Math.max(0, 400 - (now() - lastRequestAt)))
      lastRequestAt = now()
      const abort = new AbortController()
      let timeout: NodeJS.Timeout | undefined
      try {
        const response = await Promise.race([
          (async () => {
            const response = await transport(url, {
              method: 'GET',
              redirect: 'error',
              signal: abort.signal,
              headers: { Authorization: `Bearer ${config.token}`, Accept: 'application/json' }
            })
            if (!response.ok) {
              await response.body?.cancel()
              return { status: response.status, retryAfter: response.headers.get('retry-after'), page: null }
            }
            try {
              return {
                status: response.status,
                retryAfter: null,
                page: sepayV2TransactionPageSchema.parse(await readBoundedJson(response, abort.signal))
              }
            } catch {
              throw failure('INVALID_PROVIDER_RESPONSE')
            }
          })(),
          new Promise<never>((_resolve, reject) => {
            timeout = setTimeout(() => {
              abort.abort()
              reject(failure('PROVIDER_TIMEOUT'))
            }, config.timeoutMs)
          })
        ])
        if (response.page) return response.page
        if (response.status === 429 || response.status >= 500) {
          const value = response.retryAfter
          if (value !== null && !/^\d+$/.test(value)) throw failure('RATE_LIMITED')
          const seconds = value && /^\d+$/.test(value) ? Number(value) : undefined
          if (seconds !== undefined && (!Number.isSafeInteger(seconds) || seconds > 5))
            throw failure('RATE_LIMITED', seconds)
          if (attempt === 2) throw failure(response.status === 429 ? 'RATE_LIMITED' : 'PROVIDER_UNAVAILABLE', seconds)
          await sleep(seconds !== undefined ? seconds * 1000 : 500 * 2 ** attempt)
          continue
        }
        throw failure('PROVIDER_REJECTED')
      } catch (error: unknown) {
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          typeof error.code === 'string' &&
          [
            'PROVIDER_TIMEOUT',
            'INVALID_PROVIDER_RESPONSE',
            'RATE_LIMITED',
            'PROVIDER_UNAVAILABLE',
            'PROVIDER_REJECTED'
          ].includes(error.code)
        ) {
          if (error.code !== 'PROVIDER_TIMEOUT' || attempt === 2) throw error
        }
        if (attempt === 2) throw failure('PROVIDER_UNAVAILABLE')
        await sleep(500 * 2 ** attempt)
      } finally {
        if (timeout) clearTimeout(timeout)
      }
    }
    throw failure('PROVIDER_UNAVAILABLE')
  }
  return {
    isConfigured: (): boolean => configured,
    listTransactions: async (window: ReconciliationWindow, sinceId?: string) => {
      if (!configured || !config) throw failure('NOT_CONFIGURED')
      window = reconciliationWindowSchema.parse(window)
      if (sinceId !== undefined) z.string().uuid().parse(sinceId)
      const origin =
        config.environment === 'production' ? 'https://userapi.sepay.vn/v2/' : 'https://userapi-sandbox.sepay.vn/v2/'
      const transactions: SepayV2Transaction[] = [],
        seen = new Set<string>()
      let previousDate = -Infinity
      for (let page = 1; page <= config.maxPages; page++) {
        const url = new URL('transactions', origin)
        url.search = new URLSearchParams({
          transaction_date_from: providerDate(window.from),
          transaction_date_to: providerDate(window.to),
          transaction_date_sort: 'asc',
          timestamp_format: 'iso8601',
          per_page: '100',
          page: String(page),
          ...(sinceId && { since_id: sinceId })
        }).toString()
        const result = await getPage(url),
          pagination = result.meta.pagination
        if (
          pagination.current_page !== page ||
          (pagination.has_more && (!result.data.length || pagination.last_page <= page)) ||
          (!pagination.has_more &&
            pagination.last_page !== page &&
            !(page === 1 && pagination.last_page === 0 && pagination.total === 0))
        ) {
          throw failure('INCOMPLETE_PROVIDER_SCAN')
        }
        for (const item of result.data) {
          const time = item.transaction_date.getTime()
          if (seen.has(item.id) || time < previousDate || time < window.from.getTime() || time > window.to.getTime()) {
            throw failure('INCOMPLETE_PROVIDER_SCAN')
          }
          seen.add(item.id)
          previousDate = time
          transactions.push(item)
        }
        if (!pagination.has_more && transactions.length !== pagination.total) throw failure('INCOMPLETE_PROVIDER_SCAN')
        if (!pagination.has_more)
          return {
            transactions,
            complete: true as const,
            nextCursor: transactions.at(-1)?.id ?? sinceId ?? null,
            environment: config.environment
          }
      }
      throw failure('INCOMPLETE_PROVIDER_SCAN')
    }
  }
}
