import assert from 'node:assert/strict'
import { createHash, createHmac, randomInt, randomUUID } from 'node:crypto'
import http from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import jwt from 'jsonwebtoken'
import { UserRole } from '@prisma/client'
import { createApp } from '../src/app'
import { prisma } from '../src/config/prisma'
import { authenticateSepayPayment, readAuthenticatedSepayPayment } from '../src/services/sepay.service'
import { processSepayPayment } from '../src/services/payment.service'
import { retryFailedSepayEventAsAdmin } from '../src/services/paymentHttp.service'
import { createSepayWebhookWorker } from '../src/services/sepayWebhookWorker.service'
import { lockPaymentKey } from '../src/repositories/payment.repository'

const key = randomUUID(),
  jwtSecret = randomUUID(),
  runId = randomUUID()
const account = 'STEP04TESTACCOUNT'
const users: string[] = [],
  courses: string[] = [],
  transfers: bigint[] = []
const workers: ReturnType<typeof createSepayWebhookWorker>[] = []
const record = (value: unknown) => z.record(z.unknown()).parse(value)
let passed = 0,
  failed = 0,
  baseUrl = '',
  author = '',
  admin = ''
let restoreTransactions: (() => void) | undefined
const injectDatabaseOutage = () => {
  // Prisma exposes methods through a Proxy; node:test mock.method cannot inspect
  // its method descriptor. Override only this isolated process and restore in finally.
  const original = prisma.$transaction
  let calls = 0
  prisma.$transaction = () => {
    calls++
    return Promise.reject(new Error('Synthetic database outage'))
  }
  const restore = () => {
    prisma.$transaction = original
    restoreTransactions = undefined
  }
  restoreTransactions = restore
  return { calls: () => calls, restore }
}
const results: { name: string; passed: boolean }[] = []
const test = async (name: string, work: () => Promise<void>) => {
  try {
    await work()
    passed++
    results.push({ name, passed: true })
    console.log(`PASS ${name}`)
  } catch (error: unknown) {
    failed++
    results.push({ name, passed: false })
    // Responses and assertions never contain Authorization credentials.
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : 'Unknown failure'}`)
  }
}
const bearer = (userId: string, role = 'USER') => 'Bearer ' + jwt.sign({ userId, role }, jwtSecret, { expiresIn: '5m' })
const request = async (
  path: string,
  body?: string,
  authorization?: string,
  method = 'POST',
  type = 'application/json'
) => {
  const response = await fetch(baseUrl + path, {
    method,
    body,
    headers: {
      ...(body !== undefined && { 'Content-Type': type }),
      ...(authorization !== undefined && { Authorization: authorization })
    },
    signal: AbortSignal.timeout(5000)
  })
  const text = await response.text()
  const json: unknown = text ? JSON.parse(text) : null
  return { status: response.status, json, text, headers: response.headers }
}
const webhook = (payload: object, authorization = `Apikey ${key}`) =>
  request('/api/payments/sepay/webhook', JSON.stringify(payload), authorization)
const actor = async (role: UserRole = 'USER') => {
  const id = randomUUID()
  users.push(id)
  await prisma.user.create({
    data: { id, username: `step04-${runId}`, email: `${id}@step04.invalid`, password: 'fixture-not-a-login-hash', role }
  })
  return id
}
const makeCourse = async (price = 100000) => {
  const id = randomUUID()
  courses.push(id)
  await prisma.course.create({
    data: { id, title: `Step04 ${runId}`, slug: `step04-${id}`, authorId: author, status: 'APPROVED', price }
  })
  return id
}
const purchase = async (price = 100000) => {
  const userId = await actor(),
    courseId = await makeCourse(price)
  const response = await request('/api/payments/checkout', JSON.stringify({ courseId }), bearer(userId))
  assert.equal(response.status, 201)
  const order = await prisma.order.findFirstOrThrow({ where: { userId, courseId } })
  return { userId, courseId, order, response }
}
const incoming = (code: string | null, amount = 100000, overrides: Record<string, unknown> = {}) => {
  const id = BigInt(randomInt(100000000, 999999999)) * 1000000n + BigInt(transfers.length)
  transfers.push(id)
  return {
    id: id.toString(),
    gateway: 'STEP04TEST',
    transactionDate: '2026-11-16 12:00:00',
    accountNumber: account,
    code,
    content: code ?? 'unmatched fixture',
    transferType: 'in',
    transferAmount: amount,
    referenceCode: `step04-${runId}`,
    ...overrides
  }
}
const waitFor = async (check: () => Promise<boolean>, timeoutMs = 6000) => {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    if (await check()) return
    await delay(20)
  }
  throw new Error('Timed out waiting for persisted processing state')
}
const event = (id: string) =>
  prisma.paymentWebhookEvent.findUniqueOrThrow({ where: { providerTransactionId: BigInt(id) } })
const worker = (ids: string[], maxAttempts = 3) => {
  const item = createSepayWebhookWorker(
    { enabled: true, pollIntervalMs: 50, batchSize: 10, concurrency: 2, maxAttempts },
    ids.map(BigInt)
  )
  workers.push(item)
  return item
}
const processed = async (id: string) => waitFor(async () => (await event(id)).status === 'PROCESSED')
const settle = async (data: ReturnType<typeof incoming>) => {
  assert.equal((await webhook(data)).status, 200)
  const item = worker([data.id])
  item.start()
  try {
    await processed(data.id)
  } finally {
    await item.stop()
  }
  return prisma.paymentTransaction.findUniqueOrThrow({ where: { sepayTransactionId: BigInt(data.id) } })
}
const snapshot = async () =>
  createHash('sha256')
    .update(
      JSON.stringify(
        await Promise.all([
          prisma.order.findMany({ orderBy: { id: 'asc' } }),
          prisma.coupon.findMany({ orderBy: { id: 'asc' } }),
          prisma.enrollment.findMany({ orderBy: { id: 'asc' } })
        ])
      )
    )
    .digest('hex')

async function main() {
  const db = new URL(process.env.DATABASE_URL ?? '')
  if (
    process.env.NODE_ENV === 'production' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(db.hostname) ||
    !/^\/(tmdemy|[A-Za-z0-9_]*test[A-Za-z0-9_]*)$/.test(db.pathname)
  )
    throw new Error('Use local development/test PostgreSQL only')
  // Isolated process-only synthetic credentials. Never modify or print .env values.
  process.env.SEPAY_API_KEY = key
  process.env.JWT_SECRECT_ACCESS_TOKEN = jwtSecret
  process.env.SEPAY_BANK_ACCOUNT = account
  process.env.SEPAY_BANK_BIN = '970415'
  process.env.SEPAY_BANK_ACCOUNT_NAME = 'STEP04 TEST ONLY'
  process.env.SEPAY_PAYMENT_CODE_PREFIX = 'DH'
  process.env.SEPAY_PAYMENT_EXPIRY_MINUTES = '30'
  const before = await snapshot()
  const server = http.createServer(createApp())
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Test HTTP listener unavailable')
  baseUrl = `http://127.0.0.1:${address.port}`
  try {
    author = await actor('TEACHER')
    admin = await actor('ADMIN')
    await test('01 Correct API Key accepted', async () => assert.equal((await webhook(incoming(null))).status, 200))
    await test('02 Missing Authorization rejected before JSON parsing', async () => {
      const result = await request('/api/payments/sepay/webhook', '{broken')
      assert.equal(result.status, 401)
      assert.equal(result.text.includes(key), false)
    })
    await test('03 Wrong or empty key rejected', async () => {
      for (const auth of ['Apikey wrong', 'Apikey ', 'Apikey'])
        assert.equal((await webhook(incoming(null), auth)).status, 401)
    })
    await test('04 Wrong authentication schemes rejected', async () => {
      for (const auth of [`Bearer ${key}`, `Basic ${key}`, `apikey ${key}`])
        assert.equal((await webhook(incoming(null), auth)).status, 401)
    })
    await test('05 Missing server key fails closed without exposing configuration', async () => {
      delete process.env.SEPAY_API_KEY
      try {
        const result = await webhook(incoming(null))
        assert.equal(result.status, 503)
        assert.equal(result.text.includes(key), false)
      } finally {
        process.env.SEPAY_API_KEY = key
      }
    })
    await test('06 Unauthenticated payload cannot enter inbox or fulfill', async () => {
      const p = await purchase(),
        data = incoming(p.order.paymentCode)
      assert.equal((await webhook({ ...data, authenticated: true }, 'Apikey invalid')).status, 401)
      assert.equal(await prisma.paymentWebhookEvent.count({ where: { providerTransactionId: BigInt(data.id) } }), 0)
      assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 0)
      await assert.rejects(processSepayPayment({ provider: 'sepay' }))
    })
    await test('07 Existing HMAC capability remains compatible', async () => {
      const data = incoming(null),
        raw = Buffer.from(JSON.stringify(data)),
        timestamp = Math.floor(Date.now() / 1000).toString()
      const signature = 'sha256=' + createHmac('sha256', key).update(`${timestamp}.`).update(raw).digest('hex')
      const capability = authenticateSepayPayment(raw, signature, timestamp, key)
      assert.equal(readAuthenticatedSepayPayment(capability).payload.id, data.id)
    })
    await test('08 Valid webhook is committed before response without synchronous settlement', async () => {
      const p = await purchase(),
        data = incoming(p.order.paymentCode)
      assert.equal((await webhook(data)).status, 200)
      assert.equal((await event(data.id)).status, 'RECEIVED')
      assert.equal(await prisma.paymentTransaction.count({ where: { sepayTransactionId: BigInt(data.id) } }), 0)
      assert.equal((await prisma.order.findUniqueOrThrow({ where: { id: p.order.id } })).status, 'PENDING')
    })
    await test('09 Webhook acknowledgment is exact HTTP 200 JSON', async () => {
      const response = await webhook(incoming(null))
      assert.equal(response.status, 200)
      assert.deepEqual(response.json, { success: true })
      assert.match(response.headers.get('content-type') ?? '', /^application\/json/)
    })
    await test('10 Invalid JSON returns sanitized 400', async () => {
      const response = await request('/api/payments/sepay/webhook', '{invalid JSON', `Apikey ${key}`)
      assert.equal(response.status, 400)
      assert.deepEqual(response.json, { success: false, error: 'Invalid payment request' })
    })
    await test('11 Invalid and imprecise transaction IDs are rejected', async () => {
      const data = incoming(null)
      for (const id of ['abc', '-1', '0', '9223372036854775808', Number.MAX_SAFE_INTEGER + 1]) {
        assert.equal((await webhook({ ...data, id })).status, 400)
      }
    })
    await test('12 Duplicate delivery acknowledges one trusted inbox row', async () => {
      const data = incoming(null)
      const responses = await Promise.all([webhook(data), webhook(data)])
      assert.ok(responses.every((r) => r.status === 200))
      assert.equal(await prisma.paymentWebhookEvent.count({ where: { providerTransactionId: BigInt(data.id) } }), 1)
    })
    await test('13 Duplicate delivery creates one financial transaction', async () => {
      const p = await purchase(),
        data = incoming(p.order.paymentCode)
      await settle(data)
      await webhook(data)
      assert.equal(await prisma.paymentTransaction.count({ where: { sepayTransactionId: BigInt(data.id) } }), 1)
    })
    await test('14 Database persistence failure never acknowledges success', async () => {
      const data = incoming(null)
      const failing = injectDatabaseOutage()
      try {
        const response = await webhook(data)
        assert.equal(response.status, 503)
        assert.equal(record(response.json).success, false)
      } finally {
        failing.restore()
      }
      assert.equal(await prisma.paymentWebhookEvent.count({ where: { providerTransactionId: BigInt(data.id) } }), 0)
    })
    await test('15 Ingestion responds while financial processing is blocked', async () => {
      const p = await purchase(),
        data = incoming(p.order.paymentCode)
      let unlock!: () => void, ready!: () => void
      const gate = new Promise<void>((resolve) => {
        unlock = resolve
      })
      const locked = new Promise<void>((resolve) => {
        ready = resolve
      })
      const holder = prisma.$transaction(
        async (tx) => {
          await lockPaymentKey(`sepay-transaction:${data.id}`, tx)
          ready()
          await gate
        },
        { timeout: 15000 }
      )
      await locked
      const item = worker([data.id])
      item.start()
      try {
        const response = await webhook(data)
        assert.equal(response.status, 200)
        await waitFor(async () => (await event(data.id)).status === 'PROCESSING')
        assert.equal((await prisma.order.findUniqueOrThrow({ where: { id: p.order.id } })).status, 'PENDING')
      } finally {
        unlock()
        await holder
        await item.stop()
      }
    })
    await test('16 Oversized and malformed request bodies are rejected', async () => {
      assert.equal(
        (await request('/api/payments/sepay/webhook', JSON.stringify({ content: 'x'.repeat(65536) }), `Apikey ${key}`))
          .status,
        413
      )
      assert.equal((await request('/api/payments/sepay/webhook', '[]', `Apikey ${key}`)).status, 400)
      assert.equal((await request('/api/payments/sepay/webhook', '', `Apikey ${key}`)).status, 400)
    })
    await test('17 Exact incoming payment completes Order', async () => {
      const p = await purchase(),
        transaction = await settle(incoming(p.order.paymentCode))
      assert.equal(transaction.status, 'SUCCESS')
      const order = await prisma.order.findUniqueOrThrow({ where: { id: p.order.id } })
      assert.equal(order.status, 'COMPLETED')
      assert.ok(order.paidAt)
    })
    await test('18 Enrollment activates exactly once', async () => {
      const p = await purchase(),
        data = incoming(p.order.paymentCode)
      await settle(data)
      await webhook(data)
      assert.equal(
        await prisma.enrollment.count({ where: { userId: p.userId, courseId: p.courseId, status: 'ACTIVE' } }),
        1
      )
      assert.equal((await prisma.course.findUniqueOrThrow({ where: { id: p.courseId } })).sold, 1)
    })
    for (const [name, amount, override, status, reason] of [
      ['19 Underpayment', 99999, {}, 'PENDING_MANUAL_REVIEW', 'UNDERPAYMENT'],
      ['20 Overpayment', 100001, {}, 'PENDING_MANUAL_REVIEW', 'OVERPAYMENT'],
      ['21 Unknown payment code', 100000, { code: 'DH9999999999' }, 'PENDING_MANUAL_REVIEW', 'UNKNOWN_PAYMENT_CODE'],
      ['22 Wrong recipient', 100000, { accountNumber: 'UNTRUSTED' }, 'IGNORED', 'UNTRUSTED_ACCOUNT'],
      ['23 Outgoing transfer', 100000, { transferType: 'out' }, 'IGNORED', 'OUTGOING_TRANSFER']
    ] as const)
      await test(name, async () => {
        const p = await purchase(),
          transaction = await settle(incoming(p.order.paymentCode, amount, override))
        assert.equal(transaction.status, status)
        assert.equal(transaction.notes, reason)
        assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 0)
      })
    await test('24 Expired Order requires manual review', async () => {
      const p = await purchase()
      await prisma.order.update({ where: { id: p.order.id }, data: { expiresAt: new Date(0) } })
      assert.equal((await settle(incoming(p.order.paymentCode))).notes, 'ORDER_EXPIRED')
      assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 0)
    })
    await test('25 Repeated provider ID is idempotent', async () => {
      const p = await purchase(),
        data = incoming(p.order.paymentCode)
      const first = await settle(data),
        second = await settle(data)
      assert.equal(first.id, second.id)
      assert.equal((await event(data.id)).attemptCount, 1)
    })
    await test('26 Distinct transfer on completed Order cannot double-fulfill', async () => {
      const p = await purchase()
      await settle(incoming(p.order.paymentCode))
      const duplicate = await settle(incoming(p.order.paymentCode))
      assert.equal(duplicate.notes, 'ORDER_NOT_PENDING')
      assert.equal(duplicate.status, 'PENDING_MANUAL_REVIEW')
      assert.equal((await prisma.course.findUniqueOrThrow({ where: { id: p.courseId } })).sold, 1)
    })
    await test('27 Worker automatically processes RECEIVED events', async () => {
      const data = incoming(null)
      await webhook(data)
      const item = worker([data.id])
      item.start()
      try {
        await processed(data.id)
        assert.equal((await event(data.id)).attemptCount, 1)
      } finally {
        await item.stop()
      }
    })
    await test('28 Fresh worker recovers events persisted while stopped', async () => {
      const data = incoming(null),
        stopped = worker([data.id])
      stopped.start()
      await stopped.stop()
      await webhook(data)
      assert.equal((await event(data.id)).status, 'RECEIVED')
      const restarted = worker([data.id])
      restarted.start()
      try {
        await processed(data.id)
      } finally {
        await restarted.stop()
      }
    })
    await test('29 Stale PROCESSING claim is reclaimed with a new attempt', async () => {
      const p = await purchase(),
        data = incoming(p.order.paymentCode)
      await webhook(data)
      await prisma.paymentWebhookEvent.update({
        where: { providerTransactionId: BigInt(data.id) },
        data: { status: 'PROCESSING', attemptCount: 1, processingStartedAt: new Date(0) }
      })
      const item = worker([data.id])
      item.start()
      try {
        await processed(data.id)
        assert.equal((await event(data.id)).attemptCount, 2)
      } finally {
        await item.stop()
      }
    })
    await test('30 Worker recovers a transient database failure without redelivery', async () => {
      const p = await purchase(),
        data = incoming(p.order.paymentCode)
      await webhook(data)
      const failing = injectDatabaseOutage()
      const item = worker([data.id])
      item.start()
      try {
        await waitFor(async () => failing.calls() > 0)
      } finally {
        failing.restore()
      }
      try {
        await processed(data.id)
      } finally {
        await item.stop()
      }
      assert.equal((await prisma.order.findUniqueOrThrow({ where: { id: p.order.id } })).status, 'COMPLETED')
    })
    await test('31 Business mismatches finish once without repeated retry', async () => {
      const data = incoming(null)
      await webhook(data)
      const item = worker([data.id])
      item.start()
      try {
        await processed(data.id)
        await delay(160)
        assert.equal((await event(data.id)).attemptCount, 1)
      } finally {
        await item.stop()
      }
    })
    await test('32 Two worker instances cannot duplicate settlement', async () => {
      const p = await purchase(),
        data = incoming(p.order.paymentCode)
      await webhook(data)
      const a = worker([data.id]),
        b = worker([data.id])
      a.start()
      b.start()
      try {
        await processed(data.id)
      } finally {
        await Promise.all([a.stop(), b.stop()])
      }
      assert.equal(await prisma.paymentTransaction.count({ where: { orderId: p.order.id, status: 'SUCCESS' } }), 1)
      assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 1)
    })
    await test('33 Shutdown stops polling cleanly', async () => {
      const data = incoming(null),
        item = worker([data.id])
      item.start()
      await item.stop()
      await webhook(data)
      await delay(150)
      assert.equal(item.isRunning(), false)
      assert.equal((await event(data.id)).status, 'RECEIVED')
    })
    await test('34 Duplicate delivery cannot reset terminal PROCESSED state', async () => {
      const data = incoming(null)
      await settle(data)
      const before = await event(data.id)
      await webhook(data)
      assert.deepEqual(await event(data.id), before)
    })
    await test('35 Authenticated student can create checkout', async () => {
      const p = await purchase()
      const data = record(record(p.response.json).data)
      assert.equal(record(data.payment).amount, '100000')
      assert.equal(record(data.order).userId, p.userId)
      assert.equal(p.response.text.includes(key), false)
    })
    await test('36 Anonymous checkout is rejected', async () => {
      const courseId = await makeCourse()
      assert.equal((await request('/api/payments/checkout', JSON.stringify({ courseId }))).status, 401)
    })
    await test('37 Client prices and recipient overrides are rejected', async () => {
      const userId = await actor(),
        courseId = await makeCourse()
      for (const extra of [{ total: 1 }, { amount: 0 }, { bankAccount: 'ATTACKER' }, { userId: admin }]) {
        assert.equal(
          (await request('/api/payments/checkout', JSON.stringify({ courseId, ...extra }), bearer(userId))).status,
          400
        )
      }
      assert.equal(await prisma.order.count({ where: { userId } }), 0)
    })
    await test('38 Order owner reads only public payment status', async () => {
      const p = await purchase(),
        response = await request(`/api/payments/orders/${p.order.id}/status`, undefined, bearer(p.userId), 'GET')
      assert.equal(response.status, 200)
      const data = record(record(response.json).data)
      assert.equal(data.orderId, p.order.id)
      assert.equal(data.paymentState, 'pending')
      assert.equal(data.courseAccessGranted, false)
      for (const field of ['rawPayload', 'payload', 'accountNumber', 'SEPAY_API_KEY', 'attemptCount'])
        assert.equal(field in data, false)
    })
    await test('39 Another student cannot read payment status', async () => {
      const p = await purchase(),
        other = await actor()
      assert.equal(
        (await request(`/api/payments/orders/${p.order.id}/status`, undefined, bearer(other), 'GET')).status,
        403
      )
    })
    await test('40 Status reflects committed order and enrollment, and GET is read-only', async () => {
      const p = await purchase()
      await settle(incoming(p.order.paymentCode))
      const response = await request(`/api/payments/orders/${p.order.id}/status`, undefined, bearer(p.userId), 'GET')
      const data = record(record(response.json).data)
      assert.equal(data.status, 'completed')
      assert.equal(data.courseAccessGranted, true)
      assert.ok(data.paidAt)
      await prisma.enrollment.update({
        where: { userId_courseId: { userId: p.userId, courseId: p.courseId } },
        data: { status: 'CANCELED' }
      })
      const before = await prisma.order.findUniqueOrThrow({ where: { id: p.order.id } })
      const revoked = await request(`/api/payments/orders/${p.order.id}/status`, undefined, bearer(p.userId), 'GET')
      assert.equal(record(record(revoked.json).data).courseAccessGranted, false)
      assert.deepEqual(await prisma.order.findUniqueOrThrow({ where: { id: p.order.id } }), before)
    })
    await test('41 Duplicate raw Authorization headers are rejected', async () => {
      const data = JSON.stringify(incoming(null))
      const status = await new Promise<number>((resolve, reject) => {
        const req = http.request(
          baseUrl + '/api/payments/sepay/webhook',
          {
            method: 'POST',
            headers: [
              'Host',
              new URL(baseUrl).host,
              'Authorization',
              `Apikey ${key}`,
              'Authorization',
              `Apikey ${key}`,
              'Content-Type',
              'application/json',
              'Content-Length',
              Buffer.byteLength(data).toString()
            ]
          },
          (res) => {
            res.resume()
            res.on('end', () => resolve(res.statusCode ?? 0))
          }
        )
        req.on('error', reject)
        req.end(data)
      })
      assert.equal(status, 401)
      assert.equal((await webhook(incoming(null), `Apikey ${key}, Apikey ${key}`)).status, 401)
    })
    await test('42 Content type and HTTP method are restricted', async () => {
      assert.equal(
        (await request('/api/payments/sepay/webhook', '{}', `Apikey ${key}`, 'POST', 'text/plain')).status,
        415
      )
      assert.equal((await request('/api/payments/sepay/webhook', undefined, undefined, 'GET')).status, 405)
    })
    await test('43 Signed BIGINT maximum is exact; unquoted unsafe IDs rejected', async () => {
      const data = incoming(null),
        previous = transfers.pop()!
      assert.ok(previous > 0n)
      data.id = '9223372036854775807'
      // Do not reuse or clean an existing historical provider ID.
      assert.equal(await prisma.paymentWebhookEvent.count({ where: { providerTransactionId: BigInt(data.id) } }), 0)
      assert.equal(await prisma.paymentTransaction.count({ where: { sepayTransactionId: BigInt(data.id) } }), 0)
      transfers.push(BigInt(data.id))
      assert.equal((await webhook(data)).status, 200)
      assert.equal((await event(data.id)).providerTransactionId.toString(), data.id)
      const raw = JSON.stringify(data).replace(`"id":"${data.id}"`, `"id":${data.id}`)
      assert.equal((await request('/api/payments/sepay/webhook', raw, `Apikey ${key}`)).status, 400)
    })
    await test('44 Free checkout works without payment bank configuration', async () => {
      delete process.env.SEPAY_BANK_ACCOUNT
      try {
        const p = await purchase(0)
        assert.equal(p.order.status, 'COMPLETED')
        assert.equal(record(record(p.response.json).data).payment, null)
      } finally {
        process.env.SEPAY_BANK_ACCOUNT = account
      }
    })
    await test('45 Existing manual Order HTTP API remains compatible', async () => {
      const userId = await actor(),
        courseId = await makeCourse()
      const response = await request('/api/orders', JSON.stringify({ courseId }), bearer(userId))
      assert.equal(response.status, 201)
      const order = await prisma.order.findFirstOrThrow({ where: { userId, courseId } })
      assert.equal(order.paymentMethod, null)
      assert.equal(order.paymentCode, null)
      assert.equal(order.status, 'PENDING')
    })
    await test('46 Retry budget is finite and admin recovery preserves fencing', async () => {
      const p = await purchase(),
        data = incoming(p.order.paymentCode)
      await webhook(data)
      await prisma.paymentTransaction.create({
        data: {
          sepayTransactionId: BigInt(data.id),
          accountNumber: 'CONFLICT',
          transferType: 'in',
          transferAmount: 100000,
          paymentCode: data.code,
          content: 'retry fixture',
          rawPayload: {},
          status: 'RECEIVED'
        }
      })
      const item = worker([data.id], 2)
      item.start()
      try {
        await waitFor(async () => (await event(data.id)).status === 'FAILED')
        assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 0)
        await prisma.paymentWebhookEvent.update({
          where: { providerTransactionId: BigInt(data.id) },
          data: { nextRetryAt: new Date(0) }
        })
        await waitFor(async () => {
          const row = await event(data.id)
          return row.status === 'FAILED' && row.attemptCount === 2
        })
        assert.equal((await event(data.id)).nextRetryAt, null)
        await delay(150)
        assert.equal((await event(data.id)).attemptCount, 2)
      } finally {
        await item.stop()
      }
      await assert.rejects(retryFailedSepayEventAsAdmin(p.userId, BigInt(data.id)), /Forbidden/)
      await prisma.paymentTransaction.update({
        where: { sepayTransactionId: BigInt(data.id) },
        data: { accountNumber: account }
      })
      await retryFailedSepayEventAsAdmin(admin, BigInt(data.id))
      assert.equal((await event(data.id)).status, 'PROCESSED')
      assert.equal((await event(data.id)).attemptCount, 3)
    })
    await test('47 Exhausted stale claims become terminal FAILED', async () => {
      const data = incoming(null)
      await webhook(data)
      await prisma.paymentWebhookEvent.update({
        where: { providerTransactionId: BigInt(data.id) },
        data: { status: 'PROCESSING', attemptCount: 3, processingStartedAt: new Date(0) }
      })
      const item = worker([data.id])
      item.start()
      try {
        await waitFor(async () => (await event(data.id)).status === 'FAILED')
        assert.equal((await event(data.id)).nextRetryAt, null)
      } finally {
        await item.stop()
      }
    })
    await test('48 Status needs JWT and rejects invalid UUID parameters', async () => {
      const p = await purchase()
      assert.equal(
        (await request(`/api/payments/orders/${p.order.id}/status`, undefined, undefined, 'GET')).status,
        401
      )
      assert.equal(
        (await request('/api/payments/orders/not-uuid/status', undefined, bearer(p.userId), 'GET')).status,
        400
      )
    })
    await test('49 Database role protects status from a forged ADMIN claim', async () => {
      const p = await purchase(),
        other = await actor()
      assert.equal(
        (await request(`/api/payments/orders/${p.order.id}/status`, undefined, bearer(other, 'ADMIN'), 'GET')).status,
        403
      )
      assert.equal(
        (await request(`/api/payments/orders/${p.order.id}/status`, undefined, bearer(admin), 'GET')).status,
        200
      )
    })
    await test('50 Checkout reuse returns the same public payment attempt', async () => {
      const p = await purchase()
      const response = await request(
        '/api/payments/checkout',
        JSON.stringify({ courseId: p.courseId }),
        bearer(p.userId)
      )
      assert.equal(response.status, 200)
      assert.equal(record(record(record(response.json).data).order).id, p.order.id)
      assert.equal(await prisma.order.count({ where: { userId: p.userId, courseId: p.courseId } }), 1)
    })
    await test('52 Stalled persistence returns 503 within the ingress deadline', async () => {
      const data = incoming(null),
        original = prisma.$transaction
      prisma.$transaction = () => new Promise<never>(() => {})
      restoreTransactions = () => {
        prisma.$transaction = original
      }
      try {
        const response = await fetch(baseUrl + '/api/payments/sepay/webhook', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Apikey ${key}` },
          body: JSON.stringify(data),
          signal: AbortSignal.timeout(15000)
        })
        assert.equal(response.status, 503)
        assert.equal(record(await response.json()).success, false)
      } finally {
        prisma.$transaction = original
        restoreTransactions = undefined
      }
      assert.equal(await prisma.paymentWebhookEvent.count({ where: { providerTransactionId: BigInt(data.id) } }), 0)
    })
    await test('53 Shutdown waits for an in-flight financial transaction', async () => {
      const p = await purchase(),
        data = incoming(p.order.paymentCode)
      await webhook(data)
      let unlock!: () => void, ready!: () => void
      const gate = new Promise<void>((resolve) => {
        unlock = resolve
      })
      const locked = new Promise<void>((resolve) => {
        ready = resolve
      })
      const holder = prisma.$transaction(
        async (tx) => {
          await lockPaymentKey(`sepay-transaction:${data.id}`, tx)
          ready()
          await gate
        },
        { timeout: 15000 }
      )
      await locked
      const item = worker([data.id])
      item.start()
      try {
        await waitFor(async () => (await event(data.id)).status === 'PROCESSING')
        let stopped = false
        const stopping = item.stop().then(() => {
          stopped = true
        })
        await delay(60)
        assert.equal(stopped, false)
        unlock()
        await holder
        await stopping
        assert.equal(item.isRunning(), false)
        assert.equal((await event(data.id)).status, 'PROCESSED')
      } finally {
        unlock()
        await holder
        await item.stop()
      }
    })
  } finally {
    restoreTransactions?.()
    await Promise.all(workers.map((item) => item.stop()))
    await new Promise<void>((resolve) => server.close(() => resolve()))
    // Cleanup only generated identities, even when an HTTP/assertion/worker test fails.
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
    await prisma.course.deleteMany({ where: { id: { in: courses } } })
    await prisma.user.deleteMany({ where: { id: { in: users } } })
    await test('51 Cleanup restores original Orders/Coupons/Enrollments', async () => {
      assert.equal(await snapshot(), before)
      assert.equal(await prisma.paymentWebhookEvent.count({ where: { providerTransactionId: { in: transfers } } }), 0)
      assert.equal(await prisma.paymentTransaction.count({ where: { sepayTransactionId: { in: transfers } } }), 0)
      assert.equal(await prisma.user.count({ where: { id: { in: users } } }), 0)
    })
  }
  console.log(`RESULT ${passed} passed; ${failed} failed; ${results.length} total`)
  if (failed) process.exitCode = 1
}
main()
  .catch((error: unknown) => {
    console.error('STEP04 suite aborted:', error instanceof Error ? error.name : 'Unknown error')
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
