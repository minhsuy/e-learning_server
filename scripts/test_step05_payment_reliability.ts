import assert from 'node:assert/strict'
import { createHash, randomInt, randomUUID } from 'node:crypto'
import http from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import jwt from 'jsonwebtoken'
import { UserRole } from '@prisma/client'
import { createApp } from '../src/app'
import { prisma } from '../src/config/prisma'
import { createSepayWebhookWorker } from '../src/services/sepayWebhookWorker.service'
import { retryFailedSepayEventAsAdmin } from '../src/services/paymentHttp.service'
import { runPaymentTransaction } from '../src/services/payment.service'
import { completePaymentOrder, lockPaymentKey } from '../src/repositories/payment.repository'
import { RECONCILIATION_TRANSACTION_SELECT } from '../src/repositories/paymentReconciliation.repository'
import {
  getPaymentReconciliationService,
  matchSepayV2Transactions
} from '../src/services/paymentReconciliation.service'
import { createSepayReconciliationClient } from '../src/services/sepayReconciliationClient.service'
import {
  reconciliationWindowSchema,
  sepayReconciliationConfigSchema,
  sepayV2TransactionSchema
} from '../src/models/payment.model'

const key = randomUUID(),
  jwtSecret = randomUUID(),
  runId = randomUUID(),
  account = 'STEP05ACCOUNT'
const users: string[] = [],
  courses: string[] = [],
  coupons: string[] = [],
  transfers: bigint[] = []
const runners: ReturnType<typeof createSepayWebhookWorker>[] = []
const record = (value: unknown) => z.record(z.unknown()).parse(value)
let passed = 0,
  failed = 0,
  baseUrl = '',
  author = '',
  admin = ''
let restoreMutation: (() => void) | undefined
const window = reconciliationWindowSchema.parse({
  from: new Date(Date.now() - 86400000),
  to: new Date(Date.now() + 3600000)
})
const wireDate = new Date(Math.floor((Date.now() - 60000) / 1000) * 1000)
const localDate = (() => {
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
      .formatToParts(wireDate)
      .map((p) => [p.type, p.value])
  )
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`
})()
const test = async (name: string, work: () => Promise<void>) => {
  try {
    await work()
    passed++
    console.log(`PASS ${name}`)
  } catch (error: unknown) {
    failed++
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : 'Unknown error'}`)
  }
}
const bearer = (userId: string, role = 'USER') =>
  'Bearer ' + jwt.sign({ userId, role }, jwtSecret, { expiresIn: '10m' })
const request = async (path: string, body?: object, authorization?: string, method = 'POST') => {
  const response = await fetch(baseUrl + path, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(authorization && { Authorization: authorization }) },
    signal: AbortSignal.timeout(10000)
  })
  const text = await response.text(),
    json: unknown = JSON.parse(text)
  return { status: response.status, json, text }
}
const actor = async (role: UserRole = 'USER') => {
  const id = randomUUID()
  users.push(id)
  await prisma.user.create({
    data: { id, role, username: `step05-${runId}`, email: `${id}@step05.invalid`, password: 'fixture-only' }
  })
  return id
}
const makeCourse = async (price = 100000) => {
  const id = randomUUID()
  courses.push(id)
  await prisma.course.create({
    data: { id, title: `Step05 ${runId}`, slug: `step05-${id}`, authorId: author, price, status: 'APPROVED' }
  })
  return id
}
const purchase = async (price = 100000, couponCode?: string) => {
  const userId = await actor(),
    courseId = await makeCourse(price)
  const response = await request(
    '/api/payments/checkout',
    { courseId, ...(couponCode && { couponCode }) },
    bearer(userId)
  )
  assert.equal(response.status, 201)
  return { userId, courseId, order: await prisma.order.findFirstOrThrow({ where: { userId, courseId } }), response }
}
const incoming = (code: string | null, amount = 100000, overrides: Record<string, unknown> = {}) => {
  const id = BigInt(randomInt(100000000, 999999999)) * 1000000n + BigInt(transfers.length)
  transfers.push(id)
  return {
    id: id.toString(),
    gateway: 'STEP05BANK',
    transactionDate: localDate,
    accountNumber: account,
    code,
    content: code ?? 'Unmatched synthetic payment',
    transferType: 'in',
    transferAmount: amount,
    referenceCode: `R-${id}`,
    ...overrides
  }
}
const webhook = (data: object, authorization = `Apikey ${key}`) =>
  request('/api/payments/sepay/webhook', data, authorization)
const event = (id: string) =>
  prisma.paymentWebhookEvent.findUniqueOrThrow({ where: { providerTransactionId: BigInt(id) } })
const waitFor = async (check: () => Promise<boolean>, timeoutMs = 6000) => {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    if (await check()) return
    await delay(20)
  }
  throw new Error('Timed out waiting for persisted state')
}
const worker = (ids: string[], maxAttempts = 3) => {
  const runner = createSepayWebhookWorker(
    { enabled: true, pollIntervalMs: 50, batchSize: 10, concurrency: 2, maxAttempts },
    ids.map(BigInt)
  )
  runners.push(runner)
  return runner
}
const settle = async (data: ReturnType<typeof incoming>) => {
  assert.equal((await webhook(data)).status, 200)
  const runner = worker([data.id])
  runner.start()
  try {
    await waitFor(async () => (await event(data.id)).status === 'PROCESSED')
  } finally {
    await runner.stop()
  }
  return prisma.paymentTransaction.findUniqueOrThrow({
    where: { sepayTransactionId: BigInt(data.id) },
    select: RECONCILIATION_TRANSACTION_SELECT
  })
}
const status = async (p: Awaited<ReturnType<typeof purchase>>, userId = p.userId) =>
  request(`/api/payments/orders/${p.order.id}/status`, undefined, bearer(userId), 'GET')
const query = () => ({ from: window.from.toISOString(), to: window.to.toISOString(), limit: '200' })
const audit = () =>
  getPaymentReconciliationService(admin, query(), { scope: { userIds: users, providerTransactionIds: transfers } })
const snapshot = async () =>
  createHash('sha256')
    .update(
      JSON.stringify(
        await Promise.all([
          prisma.order.findMany({ orderBy: { id: 'asc' } }),
          prisma.coupon.findMany({ orderBy: { id: 'asc' } }),
          prisma.enrollment.findMany({ orderBy: { id: 'asc' } }),
          prisma.paymentTransaction.findMany({ orderBy: { id: 'asc' } }),
          prisma.paymentWebhookEvent.findMany({ orderBy: { id: 'asc' } })
        ]),
        (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value)
      )
    )
    .digest('hex')
const config = (maxPages = 3) =>
  sepayReconciliationConfigSchema.parse({
    enabled: 'true',
    environment: 'sandbox',
    token: 'T'.repeat(64),
    timeoutMs: 100,
    maxPages
  })
const page = (data: object[], current = 1, more = false, last = more ? 2 : current) => ({
  status: 'success',
  data,
  meta: {
    pagination: {
      total: data.length * (more ? last : current),
      per_page: 100,
      current_page: current,
      last_page: last,
      has_more: more
    }
  }
})
const wire = (overrides: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  transaction_date: wireDate.toISOString(),
  account_number: account,
  bank_brand_name: 'STEP05BANK',
  bank_account_id: randomUUID(),
  va: null,
  va_id: null,
  transfer_type: 'in',
  amount_in: 100000,
  amount_out: 0,
  accumulated: 100000,
  transaction_content: 'Synthetic provider fixture',
  reference_number: null,
  code: null,
  webhook_success: 1,
  ...overrides
})
const externalFor = (row: Awaited<ReturnType<typeof settle>>, overrides: Record<string, unknown> = {}) =>
  sepayV2TransactionSchema.parse(
    wire({
      transaction_date: row.transactionDate?.toISOString(),
      account_number: row.accountNumber,
      bank_brand_name: row.gateway,
      reference_number: row.referenceCode,
      code: row.paymentCode,
      amount_in: Number(row.transferAmount),
      ...overrides
    })
  )
const fakeClient = (data: object[]) =>
  createSepayReconciliationClient(config(), {
    fetch: async () => new Response(JSON.stringify(page(data))),
    sleep: async () => {}
  })

async function main() {
  const db = new URL(process.env.DATABASE_URL ?? '')
  if (
    process.env.NODE_ENV === 'production' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(db.hostname) ||
    !/^\/(tmdemy|[A-Za-z0-9_]*test[A-Za-z0-9_]*)$/.test(db.pathname)
  )
    throw new Error('Local development/test PostgreSQL required')
  process.env.SEPAY_API_KEY = key
  process.env.JWT_SECRECT_ACCESS_TOKEN = jwtSecret
  process.env.SEPAY_BANK_ACCOUNT = account
  process.env.SEPAY_BANK_BIN = '970415'
  process.env.SEPAY_BANK_ACCOUNT_NAME = 'STEP05 TEST'
  process.env.SEPAY_RECONCILIATION_ENABLED = 'false'
  delete process.env.SEPAY_RECONCILIATION_API_TOKEN
  const before = await snapshot(),
    server = http.createServer(createApp())
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  baseUrl = `http://127.0.0.1:${address.port}`
  try {
    author = await actor('TEACHER')
    admin = await actor('ADMIN')
    await test('01 Full checkout/webhook/worker/enrollment/status flow', async () => {
      const p = await purchase(),
        result = await settle(incoming(p.order.paymentCode))
      assert.equal(result.status, 'SUCCESS')
      const response = await status(p),
        body = record(record(response.json).data)
      assert.equal(response.status, 200)
      assert.equal(body.status, 'completed')
      assert.equal(body.courseAccessGranted, true)
    })
    await test('02 Duplicate same transaction preserves one notification and fulfillment', async () => {
      const p = await purchase(),
        data = incoming(p.order.paymentCode)
      await settle(data)
      await settle(data)
      assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 1)
      assert.equal(await prisma.notification.count({ where: { relatedId: p.order.id, receiverId: p.userId } }), 1)
      assert.equal((await prisma.course.findUniqueOrThrow({ where: { id: p.courseId } })).sold, 1)
    })
    await test('03 Two distinct incoming payments on one Order are flagged', async () => {
      const p = await purchase()
      await settle(incoming(p.order.paymentCode))
      await settle(incoming(p.order.paymentCode))
      assert.ok((await audit()).findings.some((f) => f.orderId === p.order.id && f.outcome === 'DUPLICATE_PAYMENT'))
    })
    for (const [name, amount, override, expected] of [
      ['04 Underpayment', 99999, {}, 'PENDING_MANUAL_REVIEW'],
      ['05 Overpayment', 100001, {}, 'PENDING_MANUAL_REVIEW'],
      ['06 Unknown code', 100000, { code: 'DH00000000000' }, 'PENDING_MANUAL_REVIEW'],
      ['07 Wrong receiving account', 100000, { accountNumber: 'OTHERACCOUNT' }, 'IGNORED'],
      ['08 Outgoing transfer', 100000, { transferType: 'out' }, 'IGNORED']
    ] as const)
      await test(name, async () => {
        const p = await purchase(),
          row = await settle(incoming(p.order.paymentCode, amount, override))
        assert.equal(row.status, expected)
        assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 0)
      })
    await test('09 Derived expiration preserves codes and supports another attempt', async () => {
      const p = await purchase()
      await prisma.order.update({ where: { id: p.order.id }, data: { expiresAt: new Date(0) } })
      assert.equal(record(record((await status(p)).json).data).paymentState, 'expired')
      const next = await request('/api/payments/checkout', { courseId: p.courseId }, bearer(p.userId))
      assert.equal(next.status, 201)
      const late = await settle(incoming(p.order.paymentCode))
      assert.equal(late.status, 'PENDING_MANUAL_REVIEW')
      const preserved = await prisma.order.findUniqueOrThrow({ where: { id: p.order.id } })
      assert.equal(preserved.code, p.order.code)
      assert.equal(preserved.paymentCode, p.order.paymentCode)
      assert.equal(preserved.status, 'PENDING')
    })
    await test('10 Last coupon slot remains safe under simultaneous payments', async () => {
      const id = randomUUID()
      coupons.push(id)
      const code = `STEP05-${runId}`
      await prisma.coupon.create({
        data: { id, code, title: 'Last slot', value: 20, type: 'PERCENTAGE', limit: 1, active: true }
      })
      const a = await purchase(100000, code),
        b = await purchase(100000, code)
      const rows = await Promise.all([
        settle(incoming(a.order.paymentCode, 80000)),
        settle(incoming(b.order.paymentCode, 80000))
      ])
      assert.equal(rows.filter((r) => r.status === 'SUCCESS').length, 1)
      assert.equal(rows.filter((r) => r.status === 'PENDING_MANUAL_REVIEW').length, 1)
      assert.equal((await prisma.coupon.findUniqueOrThrow({ where: { id } })).used, 1)
    })
    await test('11 Simultaneous distinct payments activate enrollment once', async () => {
      const p = await purchase(),
        a = incoming(p.order.paymentCode),
        b = incoming(p.order.paymentCode)
      await Promise.all([webhook(a), webhook(b)])
      const runner = worker([a.id, b.id])
      runner.start()
      try {
        await waitFor(
          async () => (await event(a.id)).status === 'PROCESSED' && (await event(b.id)).status === 'PROCESSED'
        )
      } finally {
        await runner.stop()
      }
      assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 1)
      assert.equal((await prisma.course.findUniqueOrThrow({ where: { id: p.courseId } })).sold, 1)
    })
    await test('12 Fresh worker recovers durable ACK without another webhook', async () => {
      const p = await purchase(),
        data = incoming(p.order.paymentCode),
        original = worker([data.id])
      original.start()
      await original.stop()
      await webhook(data)
      assert.equal((await event(data.id)).status, 'RECEIVED')
      const restarted = worker([data.id])
      restarted.start()
      try {
        await waitFor(async () => (await event(data.id)).status === 'PROCESSED')
      } finally {
        await restarted.stop()
      }
    })
    await test('13 Own PostgreSQL session disconnect rolls back critical writes', async () => {
      const p = await purchase()
      await assert.rejects(
        runPaymentTransaction(async (tx) => {
          await completePaymentOrder(p.order.id, new Date(), tx)
          await tx.enrollment.create({ data: { userId: p.userId, courseId: p.courseId } })
          // Terminate only this test transaction's connection, never another PID/server.
          await tx.$queryRaw`SELECT pg_terminate_backend(pg_backend_pid())`
        })
      )
      await waitFor(
        async () => (await prisma.order.findUniqueOrThrow({ where: { id: p.order.id } })).status === 'PENDING'
      )
      assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 0)
      assert.equal((await settle(incoming(p.order.paymentCode))).status, 'SUCCESS')
    })
    await test('14 Retry exhaustion and reviewed admin recovery preserve atomicity', async () => {
      const p = await purchase(),
        data = incoming(p.order.paymentCode)
      await webhook(data)
      await prisma.paymentTransaction.create({
        data: {
          sepayTransactionId: BigInt(data.id),
          orderId: p.order.id,
          accountNumber: 'CONFLICT',
          transferType: 'in',
          transferAmount: 100000,
          paymentCode: data.code,
          content: 'failure fixture',
          rawPayload: {}
        }
      })
      const runner = worker([data.id], 1)
      runner.start()
      try {
        await waitFor(async () => (await event(data.id)).status === 'FAILED')
      } finally {
        await runner.stop()
      }
      assert.equal((await event(data.id)).nextRetryAt, null)
      assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 0)
      assert.equal((await prisma.course.findUniqueOrThrow({ where: { id: p.courseId } })).sold, 0)
      assert.equal(await prisma.notification.count({ where: { receiverId: p.userId } }), 0)
      await assert.rejects(retryFailedSepayEventAsAdmin(p.userId, BigInt(data.id)), /Forbidden/)
      await prisma.paymentTransaction.update({
        where: { sepayTransactionId: BigInt(data.id) },
        data: { accountNumber: account }
      })
      await retryFailedSepayEventAsAdmin(admin, BigInt(data.id))
      assert.equal((await event(data.id)).attemptCount, 2)
      assert.equal((await event(data.id)).status, 'PROCESSED')
    })
    await test('15 Two workers recover the same stale claim once', async () => {
      const p = await purchase(),
        data = incoming(p.order.paymentCode)
      await webhook(data)
      await prisma.paymentWebhookEvent.update({
        where: { providerTransactionId: BigInt(data.id) },
        data: { status: 'PROCESSING', processingStartedAt: new Date(0), attemptCount: 1 }
      })
      const a = worker([data.id]),
        b = worker([data.id])
      a.start()
      b.start()
      try {
        await waitFor(async () => (await event(data.id)).status === 'PROCESSED')
      } finally {
        await Promise.all([a.stop(), b.stop()])
      }
      assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 1)
      const completed = await event(data.id)
      await webhook(data)
      assert.deepEqual(await event(data.id), completed)
    })
    await test('16 Historical manual HTTP flow is excluded from SePay anomalies', async () => {
      const userId = await actor(),
        courseId = await makeCourse()
      assert.equal((await request('/api/orders', { courseId }, bearer(userId))).status, 201)
      const order = await prisma.order.findFirstOrThrow({ where: { userId, courseId } })
      await prisma.order.update({ where: { id: order.id }, data: { expiresAt: new Date(0) } })
      assert.equal(
        (await request(`/api/orders/${order.id}`, { status: 'COMPLETED' }, bearer(admin, 'ADMIN'), 'PUT')).status,
        200
      )
      assert.ok(!(await audit()).findings.some((f) => f.orderId === order.id))
    })
    await test('17 Free checkout remains compatible and needs no payment evidence', async () => {
      const p = await purchase(0)
      assert.equal(p.order.status, 'COMPLETED')
      assert.equal(record(record(p.response.json).data).payment, null)
      assert.ok(!(await audit()).findings.some((f) => f.orderId === p.order.id))
    })
    await test('18 Missing/wrong webhook credentials cannot insert trusted events', async () => {
      const data = incoming(null)
      assert.equal((await webhook(data, 'Apikey invalid')).status, 401)
      assert.equal((await request('/api/payments/sepay/webhook', data)).status, 401)
      assert.equal(await prisma.paymentWebhookEvent.count({ where: { providerTransactionId: BigInt(data.id) } }), 0)
    })
    await test('19 Cross-user status and client amount override are rejected', async () => {
      const p = await purchase(),
        other = await actor()
      assert.equal((await status(p, other)).status, 403)
      assert.equal(
        (await request('/api/payments/checkout', { courseId: p.courseId, total: 1 }, bearer(other))).status,
        400
      )
    })
    await test('20 Expiration during lock wait cannot race into fulfillment', async () => {
      const p = await purchase(),
        data = incoming(p.order.paymentCode)
      await prisma.order.update({ where: { id: p.order.id }, data: { expiresAt: new Date(Date.now() + 200) } })
      let unlock!: () => void, ready!: () => void
      const gate = new Promise<void>((r) => {
          unlock = r
        }),
        held = new Promise<void>((r) => {
          ready = r
        })
      const holder = prisma.$transaction(
        async (tx) => {
          await lockPaymentKey(`purchase:${p.userId}:${p.courseId}`, tx)
          ready()
          await gate
        },
        { timeout: 10000 }
      )
      await held
      await webhook(data)
      const runner = worker([data.id])
      runner.start()
      try {
        await delay(250)
        unlock()
        await holder
        await waitFor(async () => (await event(data.id)).status === 'PROCESSED')
      } finally {
        unlock()
        await holder
        await runner.stop()
      }
      assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 0)
      assert.equal(
        (await prisma.paymentTransaction.findUniqueOrThrow({ where: { sepayTransactionId: BigInt(data.id) } })).status,
        'PENDING_MANUAL_REVIEW'
      )
    })
    await test('21 Internal reconciliation catches completed order without evidence/enrollment', async () => {
      const p = await purchase()
      await prisma.order.update({ where: { id: p.order.id }, data: { status: 'COMPLETED', paidAt: new Date() } })
      const findings = (await audit()).findings.filter((f) => f.orderId === p.order.id)
      assert.ok(findings.some((f) => f.kind === 'COMPLETED_WITHOUT_PAYMENT'))
      assert.ok(findings.some((f) => f.kind === 'COMPLETED_WITHOUT_ENROLLMENT'))
    })
    await test('22 Internal reconciliation catches SUCCESS/non-completed and amount discrepancy', async () => {
      const p = await purchase(),
        data = incoming(p.order.paymentCode)
      const row = await prisma.paymentTransaction.create({
        data: {
          sepayTransactionId: BigInt(data.id),
          orderId: p.order.id,
          status: 'SUCCESS',
          accountNumber: account,
          transferType: 'in',
          transferAmount: 1,
          content: 'deliberately inconsistent audit fixture',
          rawPayload: {}
        }
      })
      const findings = (await audit()).findings.filter((f) => f.transactionId === row.id)
      assert.ok(findings.some((f) => f.kind === 'SUCCESS_ORDER_NOT_COMPLETED'))
      assert.ok(findings.some((f) => f.outcome === 'AMOUNT_MISMATCH'))
    })
    await test('23 Stalled, retry-exhausted and unmatched records are visible', async () => {
      const a = incoming(null),
        b = incoming(null)
      await webhook(a)
      await webhook(b)
      await prisma.paymentWebhookEvent.update({
        where: { providerTransactionId: BigInt(a.id) },
        data: { receivedAt: new Date(Date.now() - 180000) }
      })
      await prisma.paymentWebhookEvent.update({
        where: { providerTransactionId: BigInt(b.id) },
        data: { status: 'FAILED', attemptCount: 8, nextRetryAt: null }
      })
      await settle(incoming(null))
      const findings = (await audit()).findings
      assert.ok(findings.some((f) => f.kind === 'STALLED_INBOX'))
      assert.ok(findings.some((f) => f.kind === 'RETRY_EXHAUSTED'))
      assert.ok(findings.some((f) => f.kind === 'UNMATCHED_INCOMING'))
    })
    await test('24 Late bank transfers and expired unpaid attempts remain auditable', async () => {
      const p = await purchase()
      await prisma.order.update({ where: { id: p.order.id }, data: { expiresAt: new Date(wireDate.getTime() - 1000) } })
      await settle(incoming(p.order.paymentCode))
      const kinds = (await audit()).findings.filter((f) => f.orderId === p.order.id).map((f) => f.kind)
      assert.ok(kinds.includes('LATE_TRANSFER'))
      assert.ok(kinds.includes('EXPIRED_UNPAID'))
    })
    await test('25 Missing optional API v2 token never reuses inbound key', async () => {
      process.env.SEPAY_RECONCILIATION_ENABLED = 'true'
      process.env.SEPAY_API_KEY = 'W'.repeat(64)
      try {
        let calls = 0
        const isolatedClient = createSepayReconciliationClient(undefined, {
          fetch: async () => {
            calls++
            return new Response(JSON.stringify(page([])))
          },
          sleep: async () => {}
        })
        assert.equal(isolatedClient.isConfigured(), false)
        await assert.rejects(isolatedClient.listTransactions(window))
        assert.equal(calls, 0)
        const report = await getPaymentReconciliationService(
          admin,
          { ...query(), external: 'true' },
          { client: isolatedClient, scope: { userIds: users, providerTransactionIds: transfers } }
        )
        assert.equal(report.external.status, 'NOT_CONFIGURED')
        assert.equal(report.external.nextCursor, null)
      } finally {
        process.env.SEPAY_RECONCILIATION_ENABLED = 'false'
        process.env.SEPAY_API_KEY = key
      }
    })
    await test('26 Candidate correlation uses full tuple, not UUID-to-BIGINT casting', async () => {
      const p = await purchase(),
        row = await settle(incoming(p.order.paymentCode)),
        external = externalFor(row)
      const findings = matchSepayV2Transactions([external], [row], window, true)
      assert.equal(findings[0].outcome, 'MATCHED')
      assert.equal(findings[0].matchConfidence, 'HIGH_CONFIDENCE_CANDIDATE')
      assert.equal(findings[0].providerUuid, external.id)
      assert.equal(findings[0].transactionId, row.id)
    })
    await test('27 Missing internal external evidence is reported without backfill', async () => {
      const before = await prisma.paymentTransaction.count()
      const report = await getPaymentReconciliationService(
        admin,
        { ...query(), external: 'true' },
        {
          client: fakeClient([wire()]),
          scope: { userIds: users, providerTransactionIds: transfers }
        }
      )
      assert.equal(report.external.status, 'AVAILABLE')
      assert.equal(report.automaticRepair, false)
      assert.ok(report.findings.some((f) => f.outcome === 'MISSING_INTERNAL_RECORD'))
      assert.equal(await prisma.paymentTransaction.count(), before)
    })
    await test('28 Code/amount alone remains ambiguous even for one internal row', async () => {
      const p = await purchase(),
        row = await settle(incoming(p.order.paymentCode)),
        bank = externalFor(row, { reference_number: null })
      assert.equal(matchSepayV2Transactions([bank], [row], window, true)[0].outcome, 'AMBIGUOUS_MATCH')
    })
    await test('29 Multiple reference candidates remain ambiguous', async () => {
      const p = await purchase(),
        data = incoming(p.order.paymentCode),
        a = await settle(data)
      const b = await settle(incoming(p.order.paymentCode, 100000, { referenceCode: data.referenceCode }))
      assert.equal(matchSepayV2Transactions([externalFor(a)], [a, b], window, true)[0].outcome, 'AMBIGUOUS_MATCH')
    })
    await test('30 Reference-matched unequal amount is a mismatch', async () => {
      const p = await purchase(),
        row = await settle(incoming(p.order.paymentCode))
      assert.equal(
        matchSepayV2Transactions([externalFor(row, { amount_in: 99999 })], [row], window, true)[0].outcome,
        'AMOUNT_MISMATCH'
      )
    })
    await test('31 Distinct external UUIDs sharing a candidate flag duplicate payment', async () => {
      const p = await purchase(),
        row = await settle(incoming(p.order.paymentCode))
      const findings = matchSepayV2Transactions([externalFor(row), externalFor(row)], [row], window, true)
      assert.equal(findings.filter((f) => f.outcome === 'DUPLICATE_PAYMENT').length, 2)
    })
    await test('32 Missing provider confirmation requires a complete scan', async () => {
      const p = await purchase(),
        row = await settle(incoming(p.order.paymentCode))
      assert.ok(
        matchSepayV2Transactions([], [row], window, true).some((f) => f.outcome === 'MISSING_PROVIDER_CONFIRMATION')
      )
      assert.equal(matchSepayV2Transactions([], [row], window, false).length, 0)
      assert.equal(matchSepayV2Transactions([externalFor(row)], [row], window, false)[0].outcome, 'AMBIGUOUS_MATCH')
    })
    await test('33 Pagination reads every ascending page with one separate UUID cursor', async () => {
      const a = wire(),
        b = wire(),
        previous = randomUUID(),
        seen: URL[] = []
      const client = createSepayReconciliationClient(config(), {
        sleep: async () => {},
        fetch: async (input, init) => {
          const url = new URL(input instanceof Request ? input.url : String(input))
          seen.push(url)
          assert.equal(url.origin, 'https://userapi-sandbox.sepay.vn')
          assert.equal(url.pathname, '/v2/transactions')
          assert.equal(url.searchParams.get('transaction_date_sort'), 'asc')
          assert.equal(url.searchParams.get('since_id'), previous)
          assert.match(url.searchParams.get('transaction_date_from') ?? '', /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
          assert.ok(new Headers(init?.headers).get('Authorization') === `Bearer ${'T'.repeat(64)}`)
          return new Response(JSON.stringify(seen.length === 1 ? page([a], 1, true) : page([b], 2)))
        }
      })
      const fetched = await client.listTransactions(window, previous)
      assert.equal(seen.length, 2)
      assert.equal(fetched.transactions.length, 2)
      assert.equal(fetched.nextCursor, b.id)
    })
    await test('34 Provider 429 honors Retry-After before bounded retry', async () => {
      let calls = 0
      const sleeps: number[] = []
      const client = createSepayReconciliationClient(config(), {
        sleep: async (ms) => {
          sleeps.push(ms)
        },
        fetch: async () => {
          calls++
          return calls === 1
            ? new Response('', { status: 429, headers: { 'Retry-After': '1' } })
            : new Response(JSON.stringify(page([])))
        }
      })
      await client.listTransactions(window)
      assert.equal(calls, 2)
      assert.ok(sleeps.includes(1000))
    })
    await test('35 Excessive Retry-After fails without early retry', async () => {
      let calls = 0
      const client = createSepayReconciliationClient(config(), {
        sleep: async () => {},
        fetch: async () => {
          calls++
          return new Response('', { status: 429, headers: { 'Retry-After': '3600' } })
        }
      })
      await assert.rejects(client.listTransactions(window))
      assert.equal(calls, 1)
    })
    await test('36 Provider failures and timeouts have bounded attempts', async () => {
      let calls = 0
      const client = createSepayReconciliationClient(config(), {
        sleep: async () => {},
        fetch: async () => {
          calls++
          return new Response('secret body ignored', { status: 503 })
        }
      })
      await assert.rejects(client.listTransactions(window))
      assert.equal(calls, 3)
      const hanging = createSepayReconciliationClient(config(), {
        sleep: async () => {},
        fetch: async () => new Promise<Response>(() => {})
      })
      await assert.rejects(hanging.listTransactions(window))
    })
    await test('37 Malformed provider UUID/date/direction is rejected safely', async () => {
      for (const invalid of [{ id: 123 }, { transaction_date: 'not-a-date' }, { amount_out: 100 }]) {
        const client = fakeClient([wire(invalid)])
        await assert.rejects(client.listTransactions(window), /unavailable/)
      }
    })
    await test('38 Incomplete or duplicate pages never advance a cursor', async () => {
      const a = wire()
      const capped = createSepayReconciliationClient(config(1), {
        sleep: async () => {},
        fetch: async () => new Response(JSON.stringify(page([a], 1, true)))
      })
      await assert.rejects(capped.listTransactions(window))
      let calls = 0
      const duplicate = createSepayReconciliationClient(config(), {
        sleep: async () => {},
        fetch: async () => {
          calls++
          return new Response(JSON.stringify(page([a], calls, calls === 1)))
        }
      })
      await assert.rejects(duplicate.listTransactions(window))
      assert.equal(calls, 2)
    })
    await test('39 Provider failure produces UNAVAILABLE with no missing-confirmation claims', async () => {
      const client = createSepayReconciliationClient(config(), {
        sleep: async () => {},
        fetch: async () => new Response(key, { status: 401 })
      })
      const report = await getPaymentReconciliationService(
        admin,
        { ...query(), external: 'true' },
        { client, scope: { userIds: users, providerTransactionIds: transfers } }
      )
      assert.equal(report.external.status, 'UNAVAILABLE')
      assert.equal(report.external.nextCursor, null)
      assert.equal(JSON.stringify(report).includes(key), false)
      assert.ok(!report.findings.some((f) => f.outcome === 'MISSING_PROVIDER_CONFIRMATION'))
    })
    await test('40 Administrative endpoints require persisted ADMIN, not JWT claims', async () => {
      const student = await actor()
      for (const path of ['/api/payments/admin/reconciliation', '/api/payments/admin/diagnostics']) {
        assert.equal((await request(path, undefined, undefined, 'GET')).status, 401)
        assert.equal((await request(path, undefined, bearer(student, 'ADMIN'), 'GET')).status, 403)
        assert.equal((await request(path, undefined, bearer(author, 'ADMIN'), 'GET')).status, 403)
        assert.equal((await request(path, undefined, bearer(admin, 'USER'), 'GET')).status, 200)
      }
    })
    await test('41 Admin GET reconciliation and diagnostics do not modify financial state', async () => {
      const before = await snapshot()
      const response = await request(
        '/api/payments/admin/reconciliation?' + new URLSearchParams(query()),
        undefined,
        bearer(admin),
        'GET'
      )
      const diagnostics = await request('/api/payments/admin/diagnostics', undefined, bearer(admin), 'GET')
      assert.equal(response.status, 200)
      assert.equal(diagnostics.status, 200)
      for (const value of [response.text, diagnostics.text]) {
        assert.equal(value.includes(key), false)
        assert.equal(value.includes(account), false)
        assert.equal(value.includes('rawPayload'), false)
      }
      assert.equal(await snapshot(), before)
    })
    await test('42 Diagnostics report actual counts and explicit process-local latency scope', async () => {
      const response = await request('/api/payments/admin/diagnostics', undefined, bearer(admin), 'GET')
      const data = record(record(response.json).data),
        inbox = record(data.inbox),
        latency = record(data.ingestionLatency)
      assert.equal(inbox.totalReceived, await prisma.paymentWebhookEvent.count())
      assert.equal(inbox.failed, await prisma.paymentWebhookEvent.count({ where: { status: 'FAILED' } }))
      assert.ok(typeof latency.samples === 'number' && latency.samples > 0)
      assert.equal(latency.scope, 'current-process-authenticated-ingestion')
    })
    await test('43 Ingestion diagnostics are structured and redact credentials/accounts', async () => {
      const messages: string[] = [],
        original = console.info
      console.info = (...values: unknown[]) => {
        messages.push(values.map(String).join(' '))
      }
      restoreMutation = () => {
        console.info = original
      }
      try {
        await webhook(incoming(null))
      } finally {
        console.info = original
        restoreMutation = undefined
      }
      assert.ok(messages.length > 0)
      for (const message of messages) {
        const row = record(JSON.parse(message))
        assert.equal(row.component, 'sepay')
        assert.equal(typeof row.durationMs, 'number')
        assert.equal(message.includes(key), false)
        assert.equal(message.includes(account), false)
      }
    })
    await test('44 Query windows and row budgets are bounded and truncation explicit', async () => {
      const report = await getPaymentReconciliationService(
        admin,
        { ...query(), limit: '1' },
        { scope: { userIds: users, providerTransactionIds: transfers } }
      )
      assert.equal(report.internal.complete, false)
      assert.equal(
        (await request('/api/payments/admin/reconciliation?limit=999999', undefined, bearer(admin), 'GET')).status,
        400
      )
      assert.equal(
        (await request('/api/payments/admin/reconciliation?from=broken', undefined, bearer(admin), 'GET')).status,
        400
      )
    })
    await test('45 Bank/account/reference conflicts never become exact identity', async () => {
      const p = await purchase(),
        row = await settle(incoming(p.order.paymentCode))
      assert.equal(
        matchSepayV2Transactions([externalFor(row, { account_number: 'OTHER' })], [row], window, true)[0].outcome,
        'MISSING_INTERNAL_RECORD'
      )
      assert.equal(
        matchSepayV2Transactions([externalFor(row, { reference_number: 'DIFFERENT' })], [row], window, true)[0].outcome,
        'MISSING_INTERNAL_RECORD'
      )
    })
    await test('46 Malformed webhook cannot supply a trusted numeric identity', async () => {
      const data = incoming(null)
      assert.equal((await webhook({ ...data, id: randomUUID() })).status, 400)
      assert.equal((await webhook({ ...data, id: Number.MAX_SAFE_INTEGER + 1 })).status, 400)
    })
    await test('47 Legacy manual pending orders never derive a SePay expiry', async () => {
      const userId = await actor(),
        courseId = await makeCourse()
      const order = await prisma.order.create({
        data: {
          userId,
          courseId,
          code: `manual-${randomUUID()}`,
          amount: 100000,
          total: 100000,
          expiresAt: new Date(0)
        }
      })
      const response = await request(`/api/payments/orders/${order.id}/status`, undefined, bearer(userId), 'GET')
      assert.equal(record(record(response.json).data).paymentState, 'pending')
    })
    await test('49 Coupon capacity inconsistencies are detected without repair', async () => {
      const id = coupons[0]
      assert.ok(id)
      await prisma.coupon.update({ where: { id }, data: { used: 2 } })
      assert.ok((await audit()).findings.some((f) => f.kind === 'INVALID_COUPON_CAPACITY' && f.couponId === id))
      assert.equal((await prisma.coupon.findUniqueOrThrow({ where: { id } })).used, 2)
    })
    await test('50 Inconsistent pagination metadata fails closed', async () => {
      const bad = page([wire()], 1, false, 2)
      const client = createSepayReconciliationClient(config(), {
        sleep: async () => {},
        fetch: async () => new Response(JSON.stringify(bad))
      })
      await assert.rejects(client.listTransactions(window))
      const empty = createSepayReconciliationClient(config(), {
        sleep: async () => {},
        fetch: async () => new Response(JSON.stringify(page([], 1, true)))
      })
      await assert.rejects(empty.listTransactions(window))
    })
    await test('51 Oversized or stalled response bodies cannot bypass provider timeouts', async () => {
      await assert.rejects(fakeClient([wire({ transaction_content: 'x'.repeat(1048576) })]).listTransactions(window))
      const hanging = createSepayReconciliationClient(config(), {
        sleep: async () => {},
        fetch: async () => new Response(new ReadableStream<Uint8Array>({ start() {} }))
      })
      await assert.rejects(hanging.listTransactions(window))
    })
    await test('52 Mock production transport uses fixed HTTPS origin and refuses redirects', async () => {
      const production = { ...config(), environment: 'production' as const }
      let calls = 0
      const client = createSepayReconciliationClient(production, {
        sleep: async () => {},
        fetch: async (input, init) => {
          calls++
          const url = new URL(input instanceof Request ? input.url : String(input))
          assert.equal(url.origin, 'https://userapi.sepay.vn')
          assert.equal(init?.redirect, 'error')
          assert.equal(url.searchParams.has('token'), false)
          return new Response('', { status: 302, headers: { Location: 'https://invalid.example/' } })
        }
      })
      await assert.rejects(client.listTransactions(window))
      assert.equal(calls, 1)
    })
  } finally {
    restoreMutation?.()
    await Promise.all(runners.map((runner) => runner.stop()))
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await prisma.paymentWebhookEvent.deleteMany({ where: { providerTransactionId: { in: transfers } } })
    await prisma.paymentTransaction.deleteMany({
      where: { OR: [{ sepayTransactionId: { in: transfers } }, { order: { userId: { in: users } } }] }
    })
    await prisma.notification.deleteMany({
      where: { OR: [{ senderId: { in: users } }, { receiverId: { in: users } }] }
    })
    await prisma.conversation.deleteMany({ where: { courseId: { in: courses } } })
    await prisma.enrollment.deleteMany({ where: { userId: { in: users } } })
    await prisma.order.deleteMany({ where: { userId: { in: users } } })
    await prisma.coupon.deleteMany({ where: { id: { in: coupons } } })
    await prisma.course.deleteMany({ where: { id: { in: courses } } })
    if (admin) {
      const baseline = await getPaymentReconciliationService(admin, { ...query(), external: 'true' })
      console.log(
        'BASELINE_RECONCILIATION ' +
          JSON.stringify({
            findings: baseline.findings.length,
            complete: baseline.internal.complete,
            scanned: baseline.internal.scanned,
            excluded: baseline.internal.excluded,
            externalStatus: baseline.external.status
          })
      )
    }
    await prisma.user.deleteMany({ where: { id: { in: users } } })
    await test('48 Fixture cleanup restores business and financial snapshots exactly', async () => {
      assert.equal(await snapshot(), before)
      assert.equal(await prisma.user.count({ where: { id: { in: users } } }), 0)
    })
  }
  console.log(`RESULT ${passed} passed; ${failed} failed; ${passed + failed} total`)
  if (failed) process.exitCode = 1
}
main()
  .catch((error: unknown) => {
    console.error('STEP05 aborted:', error instanceof Error ? error.name : 'Unknown error')
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
