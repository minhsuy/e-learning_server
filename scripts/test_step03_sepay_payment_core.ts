import assert from 'node:assert/strict'
import { createHash, createHmac, randomInt, randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '../src/config/prisma'
import { createSepayOrderService } from '../src/services/sepayOrder.service'
import { createOrderService, updateOrderStatusService } from '../src/services/order.service'
import { incrementCouponUsed } from '../src/repositories/coupon.repository'
import {
  authenticateSepayPayment,
  verifySepaySignature,
  generatePaymentCode,
  buildVietQRPaymentInfo,
  getSepayConfig
} from '../src/services/sepay.service'
import {
  processSepayPayment,
  ingestAuthenticatedSepayEvent,
  processAuthenticatedSepayEvent,
  processStoredSepayEvent,
  runPaymentTransaction
} from '../src/services/payment.service'
import * as repo from '../src/repositories/payment.repository'
import { sepayWebhookIncomingPayloadSchema } from '../src/models/payment.model'

const users: string[] = [],
  courses: string[] = [],
  coupons: string[] = [],
  transfers: bigint[] = []
const runId = randomUUID()
const secret = randomUUID() // Ephemeral fixture secret, never printed or persisted in .env.
const account = 'TESTACCOUNT03'
let passed = 0,
  failed = 0
let author = ''
const test = async (name: string, fn: () => Promise<void> | void) => {
  try {
    await fn()
    passed++
    console.log(`PASS ${name}`)
  } catch (error: unknown) {
    failed++
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : 'Unknown error'}`)
  }
}
const signed = (payload: object) => {
  const bytes = Buffer.from(JSON.stringify(payload))
  const timestamp = Math.floor(Date.now() / 1000).toString()
  const signature = 'sha256=' + createHmac('sha256', secret).update(`${timestamp}.`).update(bytes).digest('hex')
  return authenticateSepayPayment(bytes, signature, timestamp, secret)
}
const incoming = (code: string | null, amount = 100000, overrides: Record<string, unknown> = {}) => {
  const id = BigInt(randomInt(100000000, 999999999)) * 1000000n + BigInt(transfers.length)
  transfers.push(id)
  return {
    id: id.toString(),
    gateway: 'TESTBANK',
    transactionDate: '2026-11-16 12:00:00',
    accountNumber: account,
    code,
    content: code ?? 'unknown',
    transferType: 'in',
    transferAmount: amount,
    referenceCode: `step03-${runId}`,
    ...overrides
  }
}
const student = async () => {
  const id = randomUUID()
  users.push(id)
  await prisma.user.create({
    data: { id, email: `${id}@step03.invalid`, username: `step03-${runId}`, password: 'not-a-login-hash' }
  })
  return id
}
const course = async (price = 100000) => {
  const id = randomUUID()
  courses.push(id)
  await prisma.course.create({
    data: { id, title: `Step03 ${runId}`, slug: `step03-${id}`, authorId: author, status: 'APPROVED', price }
  })
  return id
}
const purchase = async (price = 100000, couponCode?: string) => {
  const userId = await student(),
    courseId = await course(price)
  return { userId, courseId, result: await createSepayOrderService(userId, { courseId, couponCode }) }
}
const snapshot = async () => {
  const data = await Promise.all([
    prisma.order.findMany({ orderBy: { id: 'asc' } }),
    prisma.coupon.findMany({ orderBy: { id: 'asc' } }),
    prisma.enrollment.findMany({ orderBy: { id: 'asc' } })
  ])
  return createHash('sha256').update(JSON.stringify(data)).digest('hex')
}

async function main() {
  const db = new URL(process.env.DATABASE_URL ?? '')
  if (
    process.env.NODE_ENV === 'production' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(db.hostname) ||
    !/^\/(tmdemy|[A-Za-z0-9_]*test[A-Za-z0-9_]*)$/.test(db.pathname)
  ) {
    throw new Error('Tests require a local development/test PostgreSQL database')
  }
  process.env.SEPAY_BANK_ACCOUNT = account
  process.env.SEPAY_BANK_BIN = '970415'
  process.env.SEPAY_BANK_ACCOUNT_NAME = 'STEP03 TEST ONLY'
  process.env.SEPAY_PAYMENT_CODE_PREFIX = 'DH'
  process.env.SEPAY_PAYMENT_EXPIRY_MINUTES = '30'
  const before = await snapshot()
  try {
    author = await student()
    // Management now checks the persisted actor role, not an ADMIN claim alone.
    await prisma.user.update({ where: { id: author }, data: { role: 'ADMIN' } })
    await test('01 Paid order creates secure code, pending state, no enrollment', async () => {
      const p = await purchase()
      assert.match(p.result.order.paymentCode ?? '', /^DH\d{8}$/)
      assert.equal(p.result.order.status, 'pending')
      assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 0)
      assert.equal(await prisma.paymentTransaction.count({ where: { orderId: p.result.order.id } }), 0)
    })
    await test('02 P2002 rolls back and retries entire order creation unit', async () => {
      const p = await purchase()
      let attempts = 0
      const created = await runPaymentTransaction(async (tx) => {
        attempts++
        return repo.createPaymentOrder(
          {
            code: `collision-${randomUUID()}`,
            userId: p.userId,
            courseId: p.courseId,
            amount: 100000,
            total: 100000,
            paymentCode: attempts === 1 ? p.result.order.paymentCode : generatePaymentCode()
          },
          tx
        )
      })
      assert.equal(attempts, 2)
      assert.notEqual(created.paymentCode, p.result.order.paymentCode)
    })
    await test('03 Business order code and payment code remain separate', async () => {
      const p = await purchase()
      assert.match(p.result.order.code, /^DH-\d{7}$/)
      const payment = incoming(p.result.order.paymentCode ?? null)
      await processSepayPayment(signed(payment))
      assert.equal(
        (await prisma.order.findUniqueOrThrow({ where: { id: p.result.order.id } })).code,
        p.result.order.code
      )
    })
    await test('04 Expiry is exactly 30 minutes from creation', async () => {
      const p = await purchase()
      assert.equal(p.result.order.expiresAt!.getTime() - p.result.order.createdAt.getTime(), 1800000)
    })
    await test('05 Free course completes without bank config or payment code', async () => {
      delete process.env.SEPAY_BANK_ACCOUNT
      try {
        const p = await purchase(0)
        assert.equal(p.result.order.status, 'completed')
        assert.equal(p.result.payment, null)
        assert.equal(
          (
            await prisma.enrollment.findUniqueOrThrow({
              where: { userId_courseId: { userId: p.userId, courseId: p.courseId } }
            })
          ).status,
          'ACTIVE'
        )
      } finally {
        process.env.SEPAY_BANK_ACCOUNT = account
      }
    })
    await test('06 Existing manual paid and free service paths are unchanged', async () => {
      const userId = await student(),
        courseId = await course()
      const result = await createOrderService({ userId, courseId })
      assert.equal(result.success, true)
      const order = await prisma.order.findFirstOrThrow({ where: { userId, courseId } })
      assert.equal(order.status, 'PENDING')
      assert.equal(order.paymentMethod, null)
      assert.equal(order.paymentCode, null)
      const freeUser = await student(),
        freeCourse = await course(0)
      const free = await createOrderService({ userId: freeUser, courseId: freeCourse })
      assert.equal(free.success, true)
      assert.equal(
        (await prisma.order.findFirstOrThrow({ where: { userId: freeUser, courseId: freeCourse } })).status,
        'COMPLETED'
      )
    })
    await test('07 Concurrent creation reuses one active order', async () => {
      const userId = await student(),
        courseId = await course()
      const results = await Promise.all(Array.from({ length: 3 }, () => createSepayOrderService(userId, { courseId })))
      assert.equal(new Set(results.map((r) => r.order.id)).size, 1)
      assert.equal(await prisma.order.count({ where: { userId, courseId } }), 1)
    })
    const couponId = randomUUID()
    coupons.push(couponId)
    const couponCode = `STEP03-${runId}`
    await prisma.coupon.create({
      data: {
        id: couponId,
        code: couponCode,
        title: 'Step03 last slot',
        type: 'PERCENTAGE',
        value: 20,
        active: true,
        limit: 1
      }
    })
    await test('08 Coupon discount is backend-calculated; unpaid usage remains zero', async () => {
      const p = await purchase(100000, couponCode)
      assert.equal(p.result.order.discount, 20000)
      assert.equal(p.result.order.total, 80000)
      assert.equal((await prisma.coupon.findUniqueOrThrow({ where: { id: couponId } })).used, 0)
      assert.equal(p.result.payment?.amount, '80000')
    })
    await test('09 Exact payment fulfills all durable effects atomically', async () => {
      const p = await purchase()
      const result = await processSepayPayment(signed(incoming(p.result.order.paymentCode ?? null)))
      assert.equal(result.transaction?.status, 'SUCCESS')
      const order = await prisma.order.findUniqueOrThrow({ where: { id: p.result.order.id } })
      assert.equal(order.status, 'COMPLETED')
      assert.ok(order.paidAt)
      assert.equal(
        await prisma.enrollment.count({ where: { userId: p.userId, courseId: p.courseId, status: 'ACTIVE' } }),
        1
      )
      assert.equal((await prisma.course.findUniqueOrThrow({ where: { id: p.courseId } })).sold, 1)
      assert.equal(await prisma.notification.count({ where: { receiverId: p.userId, relatedId: order.id } }), 1)
      assert.equal(
        await prisma.conversationParticipant.count({
          where: { userId: p.userId, conversation: { courseId: p.courseId } }
        }),
        1
      )
    })
    for (const [label, amount, overrides, expected] of [
      ['10 Underpayment', 99999, {}, 'PENDING_MANUAL_REVIEW'],
      ['11 Overpayment', 100001, {}, 'PENDING_MANUAL_REVIEW'],
      ['12 Unknown code', 100000, { code: 'DH000000000' }, 'PENDING_MANUAL_REVIEW'],
      ['13 Wrong bank account', 100000, { accountNumber: 'UNTRUSTED' }, 'IGNORED'],
      ['14 Outgoing transfer', 100000, { transferType: 'out' }, 'IGNORED']
    ] as const) {
      await test(label, async () => {
        const p = await purchase()
        const result = await processSepayPayment(
          signed(incoming(p.result.order.paymentCode ?? null, amount, overrides))
        )
        assert.equal(result.transaction?.status, expected)
        assert.equal((await prisma.order.findUniqueOrThrow({ where: { id: p.result.order.id } })).status, 'PENDING')
        assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 0)
      })
    }
    await test('15 Expired order is preserved for review', async () => {
      const p = await purchase()
      await prisma.order.update({ where: { id: p.result.order.id }, data: { expiresAt: new Date(0) } })
      const result = await processSepayPayment(signed(incoming(p.result.order.paymentCode ?? null)))
      assert.equal(result.transaction?.notes, 'ORDER_EXPIRED')
      assert.equal(result.transaction?.status, 'PENDING_MANUAL_REVIEW')
      assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 0)
    })
    await test('16 Duplicate transaction is idempotent', async () => {
      const p = await purchase(),
        auth = signed(incoming(p.result.order.paymentCode ?? null))
      const a = await processSepayPayment(auth),
        b = await processSepayPayment(auth)
      assert.equal(a.transaction?.id, b.transaction?.id)
      assert.equal(b.duplicate, true)
      assert.equal((await prisma.course.findUniqueOrThrow({ where: { id: p.courseId } })).sold, 1)
    })
    await test('17 Different transfer on completed order is reconciled without fulfillment', async () => {
      const p = await purchase()
      await processSepayPayment(signed(incoming(p.result.order.paymentCode ?? null)))
      const result = await processSepayPayment(signed(incoming(p.result.order.paymentCode ?? null)))
      assert.equal(result.transaction?.status, 'PENDING_MANUAL_REVIEW')
      assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 1)
      assert.equal((await prisma.course.findUniqueOrThrow({ where: { id: p.courseId } })).sold, 1)
    })
    await test('18 Concurrent distinct and duplicate transfers fulfill once', async () => {
      const p = await purchase(),
        first = signed(incoming(p.result.order.paymentCode ?? null)),
        second = signed(incoming(p.result.order.paymentCode ?? null))
      const results = await Promise.all([
        processSepayPayment(first),
        processSepayPayment(second),
        processSepayPayment(first)
      ])
      assert.equal(
        new Set(results.filter((r) => r.transaction?.status === 'SUCCESS').map((r) => r.transaction?.id)).size,
        1
      )
      assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 1)
      assert.equal((await prisma.course.findUniqueOrThrow({ where: { id: p.courseId } })).sold, 1)
    })
    await test('19 Database FK failure rolls back all critical writes', async () => {
      const p = await purchase()
      await assert.rejects(
        runPaymentTransaction(async (tx) => {
          await repo.completePaymentOrder(p.result.order.id, new Date(), tx)
          await tx.enrollment.create({ data: { userId: p.userId, courseId: p.courseId } })
          await tx.course.update({ where: { id: p.courseId }, data: { sold: { increment: 1 } } })
          await repo.createPaymentTransaction(
            {
              sepayTransactionId: BigInt(incoming(null).id),
              orderId: randomUUID(),
              accountNumber: account,
              transferType: 'in',
              transferAmount: 100000,
              content: 'FK rollback',
              rawPayload: {}
            },
            tx
          )
        })
      )
      assert.equal((await prisma.order.findUniqueOrThrow({ where: { id: p.result.order.id } })).status, 'PENDING')
      assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 0)
      assert.equal((await prisma.course.findUniqueOrThrow({ where: { id: p.courseId } })).sold, 0)
    })
    await test('20 Concurrent payments consume exactly one last coupon slot', async () => {
      const a = await purchase(100000, couponCode),
        b = await purchase(100000, couponCode)
      const results = await Promise.all(
        [a, b].map((p) => processSepayPayment(signed(incoming(p.result.order.paymentCode ?? null, 80000))))
      )
      assert.equal(results.filter((r) => r.transaction?.status === 'SUCCESS').length, 1)
      assert.equal(results.filter((r) => r.transaction?.notes === 'COUPON_UNAVAILABLE').length, 1)
      assert.equal((await prisma.coupon.findUniqueOrThrow({ where: { id: couponId } })).used, 1)
      assert.equal(await prisma.enrollment.count({ where: { userId: { in: [a.userId, b.userId] } } }), 1)
    })
    const bytes = Buffer.from('{ "id": 1 }'),
      timestamp = '1794800000'
    const sig = 'sha256=' + createHmac('sha256', secret).update(`${timestamp}.`).update(bytes).digest('hex')
    await test('21 Correct raw HMAC passes', () =>
      assert.equal(verifySepaySignature(bytes, sig, timestamp, secret, Number(timestamp)), true))
    await test('22 Modified body fails HMAC', () =>
      assert.equal(verifySepaySignature(Buffer.from('{"id":1}'), sig, timestamp, secret, Number(timestamp)), false))
    await test('23 Stale, future and malformed timestamps fail', () => {
      for (const value of ['abc', '1e9', '1794800000x', '', '0000000000000000'])
        assert.equal(verifySepaySignature(bytes, sig, value, secret, Number(timestamp)), false)
      for (const offset of [-301, 301])
        assert.equal(verifySepaySignature(bytes, sig, timestamp, secret, Number(timestamp) + offset), false)
    })
    await test('24 Missing/malformed signatures and empty secret fail', () => {
      for (const value of [undefined, '', 'sha256=zz', sig + 'a', sig.slice(0, -2)])
        assert.equal(verifySepaySignature(bytes, value, timestamp, secret, Number(timestamp)), false)
      assert.equal(verifySepaySignature(bytes, sig, timestamp, '', Number(timestamp)), false)
    })
    await test('25 Concurrent inbox ingestion creates one event', async () => {
      const auth = signed(incoming(null))
      const results = await Promise.all([ingestAuthenticatedSepayEvent(auth), ingestAuthenticatedSepayEvent(auth)])
      assert.equal(results[0].id, results[1].id)
    })
    await test('26 Inbox failure metadata and due retry recover safely', async () => {
      const p = await purchase(),
        data = incoming(p.result.order.paymentCode ?? null),
        auth = signed(data)
      const event = await ingestAuthenticatedSepayEvent(auth)
      await prisma.paymentTransaction.create({
        data: {
          sepayTransactionId: BigInt(data.id),
          accountNumber: 'CONFLICT',
          transferType: 'in',
          transferAmount: 100000,
          content: 'rollback fixture',
          paymentCode: data.code,
          rawPayload: {},
          status: 'RECEIVED'
        }
      })
      await assert.rejects(processAuthenticatedSepayEvent(auth))
      const failedEvent = await prisma.paymentWebhookEvent.findUniqueOrThrow({ where: { id: event.id } })
      assert.equal(failedEvent.status, 'FAILED')
      assert.equal(failedEvent.attemptCount, 1)
      assert.ok(failedEvent.nextRetryAt)
      assert.ok(!failedEvent.lastError?.includes(secret))
      assert.equal((await prisma.order.findUniqueOrThrow({ where: { id: p.result.order.id } })).status, 'PENDING')
      assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 0)
      assert.equal((await prisma.course.findUniqueOrThrow({ where: { id: p.courseId } })).sold, 0)
      assert.equal(await prisma.notification.count({ where: { receiverId: p.userId } }), 0)
      assert.equal(await prisma.conversation.count({ where: { courseId: p.courseId } }), 0)
      // Repair only this test's deliberately conflicting fixture and make the retry due.
      await prisma.paymentTransaction.update({
        where: { sepayTransactionId: BigInt(data.id) },
        data: { accountNumber: account }
      })
      await prisma.paymentWebhookEvent.update({ where: { id: event.id }, data: { nextRetryAt: new Date(0) } })
      await processStoredSepayEvent(BigInt(data.id))
      const recovered = await prisma.paymentWebhookEvent.findUniqueOrThrow({ where: { id: event.id } })
      assert.equal(recovered.status, 'PROCESSED')
      assert.equal(recovered.attemptCount, 2)
    })
    await test('27 Duplicate delivery never resets terminal inbox', async () => {
      const auth = signed(incoming(null))
      await processAuthenticatedSepayEvent(auth)
      const before = await ingestAuthenticatedSepayEvent(auth),
        after = await ingestAuthenticatedSepayEvent(auth)
      assert.deepEqual(after, before)
      assert.equal(after.status, 'PROCESSED')
      assert.equal(after.attemptCount, 1)
    })
    await test('28 Forged authentication object cannot fulfill or enter inbox', async () => {
      await assert.rejects(processSepayPayment({ provider: 'sepay' }), /Authenticated/)
      await assert.rejects(ingestAuthenticatedSepayEvent({ provider: 'sepay' }), /Authenticated/)
    })
    await test('29 BIGINT transaction identifiers retain exact precision', () => {
      const data = incoming(null)
      data.id = '9223372036854775807'
      assert.equal(sepayWebhookIncomingPayloadSchema.parse(data).id, data.id)
      assert.equal(
        sepayWebhookIncomingPayloadSchema.safeParse({ ...data, id: Number.MAX_SAFE_INTEGER + 1 }).success,
        false
      )
      assert.equal(sepayWebhookIncomingPayloadSchema.safeParse({ ...data, id: '9223372036854775808' }).success, false)
    })
    await test('30 VietQR uses encoded official URL and trusted order amount', () => {
      const info = buildVietQRPaymentInfo(getSepayConfig(), {
        paymentCode: 'DH12345678',
        total: new Prisma.Decimal(199000),
        expiresAt: new Date(0)
      })
      const url = new URL(info.qrUrl)
      assert.equal(url.hostname, 'img.vietqr.io')
      assert.match(url.pathname, /970415-TESTACCOUNT03-compact2\.svg$/)
      assert.equal(url.searchParams.get('amount'), '199000')
      assert.equal(url.searchParams.get('addInfo'), 'DH12345678')
      assert.equal(url.searchParams.get('accountName'), 'STEP03 TEST ONLY')
    })
    await test('31 Expired attempt allows new order without editing historical row', async () => {
      const p = await purchase()
      await prisma.order.update({ where: { id: p.result.order.id }, data: { expiresAt: new Date(0) } })
      const next = await createSepayOrderService(p.userId, { courseId: p.courseId })
      assert.notEqual(next.order.id, p.result.order.id)
      assert.equal((await prisma.order.findUniqueOrThrow({ where: { id: p.result.order.id } })).status, 'PENDING')
    })
    await test('32 Manual pending order blocks opt-in conversion', async () => {
      const userId = await student(),
        courseId = await course()
      await prisma.order.create({
        data: { userId, courseId, code: `manual-${randomUUID()}`, amount: 100000, total: 100000 }
      })
      await assert.rejects(createSepayOrderService(userId, { courseId }), /pending order/)
      assert.equal(await prisma.order.count({ where: { userId, courseId } }), 1)
    })
    await test('33 Existing enrollment is preserved and triggers manual review', async () => {
      const p = await purchase()
      await prisma.enrollment.create({ data: { userId: p.userId, courseId: p.courseId, progress: 65 } })
      const result = await processSepayPayment(signed(incoming(p.result.order.paymentCode ?? null)))
      assert.equal(result.transaction?.notes, 'ALREADY_ENROLLED')
      assert.equal(
        (
          await prisma.enrollment.findUniqueOrThrow({
            where: { userId_courseId: { userId: p.userId, courseId: p.courseId } }
          })
        ).progress,
        65
      )
    })
    await test('34 Claim ownership fences stale attempts', async () => {
      const event = await ingestAuthenticatedSepayEvent(signed(incoming(null)))
      const now = new Date()
      assert.equal((await repo.claimWebhookEvent(event.id, now, new Date(0))).count, 1)
      await prisma.paymentWebhookEvent.update({ where: { id: event.id }, data: { processingStartedAt: new Date(0) } })
      assert.equal((await repo.claimWebhookEvent(event.id, now, new Date(1))).count, 1)
      assert.equal((await repo.updateWebhookProcessing(event.id, 1, { status: 'PROCESSED' })).count, 0)
      assert.equal(
        (await repo.updateWebhookProcessing(event.id, 2, { status: 'FAILED', nextRetryAt: new Date() })).count,
        1
      )
    })
    await test('35 P2002 retry budget is bounded', async () => {
      const p = await purchase()
      let attempts = 0
      await assert.rejects(
        runPaymentTransaction(async (tx) => {
          attempts++
          return repo.createPaymentOrder({ code: p.result.order.code, userId: p.userId, amount: 1, total: 1 }, tx)
        })
      )
      assert.equal(attempts, 5)
    })
    await test('37 Historical manual approval still enrolls; SePay manual bypass is blocked', async () => {
      const userId = await student(),
        courseId = await course()
      const order = await prisma.order.create({
        data: { userId, courseId, code: `manual-${randomUUID()}`, amount: 100000, total: 100000 }
      })
      const approved = await updateOrderStatusService({
        orderId: order.id,
        status: 'COMPLETED',
        userId: author,
        role: 'ADMIN'
      })
      assert.equal(approved.success, true)
      assert.equal(
        (await prisma.enrollment.findUniqueOrThrow({ where: { userId_courseId: { userId, courseId } } })).status,
        'ACTIVE'
      )
      const p = await purchase()
      const denied = await updateOrderStatusService({
        orderId: p.result.order.id,
        status: 'COMPLETED',
        userId: author,
        role: 'ADMIN'
      })
      assert.equal(denied.success, false)
      assert.equal(denied.statusCode, 400)
      assert.equal((await prisma.order.findUniqueOrThrow({ where: { id: p.result.order.id } })).status, 'PENDING')
    })
    await test('38 Legacy completion and SePay cannot exceed shared coupon capacity', async () => {
      const id = randomUUID()
      coupons.push(id)
      const code = `MIXED-${runId}`
      await prisma.coupon.create({
        data: { id, code, title: 'Shared capacity', type: 'PERCENTAGE', value: 20, active: true, limit: 1 }
      })
      const p = await purchase(100000, code)
      const userId = await student(),
        courseId = await course()
      const order = await prisma.order.create({
        data: {
          userId,
          courseId,
          code: `mixed-${randomUUID()}`,
          couponId: id,
          amount: 100000,
          discount: 20000,
          total: 80000
        }
      })
      await Promise.allSettled([
        processSepayPayment(signed(incoming(p.result.order.paymentCode ?? null, 80000))),
        updateOrderStatusService({ orderId: order.id, status: 'COMPLETED', userId: author, role: 'ADMIN' })
      ])
      assert.equal((await prisma.coupon.findUniqueOrThrow({ where: { id } })).used, 1)
      assert.equal(await prisma.order.count({ where: { couponId: id, status: 'COMPLETED' } }), 1)
      assert.equal(await prisma.enrollment.count({ where: { userId: { in: [userId, p.userId] } } }), 1)
    })
    await test('39 Multi-use coupon increments cannot overshoot remaining capacity', async () => {
      const id = randomUUID()
      coupons.push(id)
      await prisma.coupon.create({
        data: { id, code: `MULTI-${runId}`, title: 'Capacity', value: 1, limit: 2, used: 1 }
      })
      await assert.rejects(incrementCouponUsed(id, 2))
      assert.equal((await prisma.coupon.findUniqueOrThrow({ where: { id } })).used, 1)
    })
    await test('40 Concurrent legacy and SePay creation leave one active purchase', async () => {
      const userId = await student(),
        courseId = await course()
      await Promise.allSettled([
        createSepayOrderService(userId, { courseId }),
        createOrderService({ userId, courseId })
      ])
      assert.equal(await prisma.order.count({ where: { userId, courseId, status: 'PENDING' } }), 1)
    })
    await test('41 Non-owner manual authorization remains 403 for SePay orders', async () => {
      const p = await purchase(),
        other = await student()
      const denied = await updateOrderStatusService({
        orderId: p.result.order.id,
        status: 'COMPLETED',
        userId: other,
        role: 'TEACHER'
      })
      assert.equal(denied.statusCode, 403)
    })
    await test('42 Coupon eligibility is revalidated after money arrives', async () => {
      const id = randomUUID()
      coupons.push(id)
      const code = `EXPIRE-${runId}`
      await prisma.coupon.create({
        data: { id, code, title: 'Expire after checkout', type: 'PERCENTAGE', value: 20, active: true, limit: 1 }
      })
      const p = await purchase(100000, code)
      await prisma.coupon.update({ where: { id }, data: { active: false } })
      const result = await processSepayPayment(signed(incoming(p.result.order.paymentCode ?? null, 80000)))
      assert.equal(result.transaction?.notes, 'COUPON_UNAVAILABLE')
      assert.equal(result.transaction?.status, 'PENDING_MANUAL_REVIEW')
      assert.equal((await prisma.coupon.findUniqueOrThrow({ where: { id } })).used, 0)
      assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 0)
    })
    await test('43 Coupon increment rolls back with later fulfillment failure', async () => {
      const id = randomUUID()
      coupons.push(id)
      const code = `ROLLBACK-${runId}`
      await prisma.coupon.create({
        data: { id, code, title: 'Rollback coupon', type: 'PERCENTAGE', value: 20, active: true, limit: 1 }
      })
      const p = await purchase(100000, code),
        data = incoming(p.result.order.paymentCode ?? null, 80000)
      await prisma.paymentTransaction.create({
        data: {
          sepayTransactionId: BigInt(data.id),
          accountNumber: 'CONFLICT',
          transferType: 'in',
          transferAmount: 80000,
          content: 'rollback fixture',
          paymentCode: data.code,
          rawPayload: {},
          status: 'RECEIVED'
        }
      })
      await assert.rejects(processSepayPayment(signed(data)))
      assert.equal((await prisma.coupon.findUniqueOrThrow({ where: { id } })).used, 0)
      assert.equal((await prisma.order.findUniqueOrThrow({ where: { id: p.result.order.id } })).status, 'PENDING')
      assert.equal(await prisma.enrollment.count({ where: { userId: p.userId } }), 0)
    })
    await test('44 Canceled enrollment reactivates without resetting progress', async () => {
      const p = await purchase()
      await prisma.enrollment.create({
        data: { userId: p.userId, courseId: p.courseId, status: 'CANCELED', progress: 35 }
      })
      const result = await processSepayPayment(signed(incoming(p.result.order.paymentCode ?? null)))
      assert.equal(result.transaction?.status, 'SUCCESS')
      const enrollment = await prisma.enrollment.findUniqueOrThrow({
        where: { userId_courseId: { userId: p.userId, courseId: p.courseId } }
      })
      assert.equal(enrollment.status, 'ACTIVE')
      assert.equal(enrollment.progress, 35)
    })
  } finally {
    // Exact IDs belong only to this run. No truncation, resets, historical deletes or prefix-wide cleanup.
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
    await prisma.user.deleteMany({ where: { id: { in: users } } })
    await test('36 Cleanup restores original Orders/Coupons/Enrollments snapshot', async () => {
      assert.equal(await snapshot(), before)
      assert.equal(await prisma.paymentTransaction.count({ where: { sepayTransactionId: { in: transfers } } }), 0)
      assert.equal(await prisma.paymentWebhookEvent.count({ where: { providerTransactionId: { in: transfers } } }), 0)
      assert.equal(await prisma.user.count({ where: { id: { in: users } } }), 0)
    })
  }
  console.log(`RESULT ${passed} passed; ${failed} failed; ${passed + failed} total`)
  if (failed) process.exitCode = 1
}
main()
  .catch(() => {
    console.error('Step03 suite aborted; inspect local database/configuration.')
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
