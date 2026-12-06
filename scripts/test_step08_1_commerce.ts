import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import http from 'node:http'
import jwt from 'jsonwebtoken'
import { Prisma, UserRole } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '../src/config/prisma'
import { createApp } from '../src/app'
import { createOrderService, updateOrderStatusService } from '../src/services/order.service'
import { createSepayOrderService } from '../src/services/sepayOrder.service'
import { authenticateSepayApiKeyPayment } from '../src/services/sepay.service'
import { processAuthenticatedSepayEvent } from '../src/services/payment.service'
import { markLessonCompleteService } from '../src/services/progress.service'
import { updateEnrollmentProgress } from '../src/repositories/enrollment.repository'
import { createCertificateService } from '../src/services/certificate.service'
import { submitQuizService } from '../src/services/quizSubmission.service'
import { initSocket } from '../src/socket/initSocket'

const runId = randomUUID().slice(0, 8),
  users: string[] = [],
  courses: string[] = [],
  coupons: string[] = []
let base = '',
  passed = 0,
  failed = 0,
  teacherId = '',
  adminId = '',
  studentId = '',
  otherId = ''
const record = (v: unknown) => z.record(z.unknown()).parse(v)
const waitFor = async (check: () => boolean | Promise<boolean>) => {
  const end = Date.now() + 4000
  while (Date.now() < end) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('Timed out waiting for isolated realtime assertion')
}
const test = async (name: string, fn: () => Promise<void>) => {
  try {
    await fn()
    passed++
    console.log(`PASS ${name}`)
  } catch (error: unknown) {
    failed++
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : 'Unknown error'}`)
  }
}
const actor = async (role: UserRole) => {
  const id = randomUUID()
  users.push(id)
  await prisma.user.create({
    data: { id, role, email: `${id}@step081.invalid`, username: `step081-${id}`, password: 'fixture-not-a-login-hash' }
  })
  return id
}
const course = async (authorId = teacherId, sold = 0) => {
  const id = randomUUID()
  courses.push(id)
  await prisma.course.create({
    data: { id, authorId, sold, title: `Step081 ${id}`, slug: `step081-${id}`, status: 'APPROVED', price: 100000 }
  })
  return id
}
const manual = async (courseId: string, couponId?: string, method: 'MANUAL_BANK_TRANSFER' | null = null) =>
  prisma.order.create({
    data: {
      courseId,
      couponId,
      userId: studentId,
      code: `MANUAL-${randomUUID()}`,
      amount: 100000,
      total: 100000,
      paymentMethod: method
    }
  })
const approve = (orderId: string, status = 'completed') =>
  updateOrderStatusService({ orderId, status, userId: teacherId, role: 'teacher' })
const request = async (path: string, userId: string | null, role = 'user', method = 'GET', body?: object) => {
  const secret = process.env.JWT_SECRECT_ACCESS_TOKEN
  assert(secret)
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(userId ? { Authorization: 'Bearer ' + jwt.sign({ userId, role }, secret, { expiresIn: '5m' }) } : {}),
      'Content-Type': 'application/json'
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000)
  })
  const json: unknown = await response.json()
  return { status: response.status, json }
}
const financial = async () =>
  createHash('sha256')
    .update(
      JSON.stringify(
        await Promise.all([
          prisma.order.findMany({ orderBy: { id: 'asc' } }),
          prisma.coupon.findMany({ orderBy: { id: 'asc' } }),
          prisma.paymentTransaction.findMany({ orderBy: { id: 'asc' } }),
          prisma.paymentWebhookEvent.findMany({ orderBy: { id: 'asc' } })
        ]),
        (_key, value: unknown) => (typeof value === 'bigint' ? String(value) : value)
      )
    )
    .digest('hex')

async function main() {
  const db = new URL(process.env.DATABASE_URL ?? '')
  assert.notEqual(process.env.NODE_ENV, 'production')
  assert(['localhost', '127.0.0.1', '[::1]'].includes(db.hostname))
  assert(/^\/tmdemy_step072_test_[a-f0-9]{12}$/.test(db.pathname))
  process.env.JWT_SECRECT_ACCESS_TOKEN = randomUUID()
  process.env.SEPAY_API_KEY = randomUUID()
  process.env.SEPAY_BANK_BIN = '970422'
  process.env.SEPAY_BANK_ACCOUNT = 'STEP081ACCOUNT'
  process.env.SEPAY_BANK_ACCOUNT_NAME = 'ISOLATED TEST'
  process.env.SEPAY_PAYMENT_CODE_PREFIX = 'DH'
  process.env.SEPAY_PAYMENT_EXPIRY_MINUTES = '30'
  const baseline = await financial()
  const server = http.createServer(createApp())
  const io = initSocket(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert(address && typeof address !== 'string')
  base = `http://127.0.0.1:${address.port}`
  let socket: WebSocket | undefined
  const notifications: unknown[] = []
  try {
    teacherId = await actor('TEACHER')
    adminId = await actor('ADMIN')
    studentId = await actor('USER')
    otherId = await actor('TEACHER')
    const secret = process.env.JWT_SECRECT_ACCESS_TOKEN
    assert(secret)
    socket = new WebSocket(base.replace('http:', 'ws:') + '/socket.io/?EIO=4&transport=websocket')
    socket.addEventListener('message', (event) => {
      const data = String(event.data)
      if (data.startsWith('0'))
        socket?.send(
          '40' + JSON.stringify({ token: jwt.sign({ userId: studentId, role: 'user' }, secret, { expiresIn: '5m' }) })
        )
      else if (data === '2') socket?.send('3')
      else if (data.startsWith('42')) {
        const message: unknown = JSON.parse(data.slice(2))
        if (Array.isArray(message) && message[0] === 'new_notification') notifications.push(message[1])
      }
    })
    await waitFor(async () => (await io.fetchSockets()).some((s) => s.rooms.has(studentId)))
    const paidCourse = await course()
    const coupon = await prisma.coupon.create({
      data: { code: `ONCE-${runId}`, title: 'Once', type: 'NUMBER', value: 1, limit: 1, active: true }
    })
    coupons.push(coupon.id)
    const order = await manual(paidCourse, coupon.id)
    await test('01 two concurrent manual approvals fulfill exactly once', async () => {
      const results = await Promise.all([approve(order.id), approve(order.id)])
      assert(results.every((r) => r.success))
      assert.equal((await prisma.course.findUniqueOrThrow({ where: { id: paidCourse } })).sold, 1)
      assert.equal((await prisma.coupon.findUniqueOrThrow({ where: { id: coupon.id } })).used, 1)
      assert.equal(await prisma.enrollment.count({ where: { userId: studentId, courseId: paidCourse } }), 1)
      assert.equal(await prisma.notification.count({ where: { relatedId: order.id } }), 1)
      assert.equal(await prisma.conversation.count({ where: { courseId: paidCourse } }), 1)
      assert.equal(await prisma.conversationParticipant.count({ where: { conversation: { courseId: paidCourse } } }), 2)
      assert((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paidAt)
      await waitFor(() => notifications.filter((n) => record(n).relatedId === order.id).length === 1)
    })
    await test('02 repeated approval preserves progress and all durable effects', async () => {
      await prisma.enrollment.update({
        where: { userId_courseId: { userId: studentId, courseId: paidCourse } },
        data: { progress: 75 }
      })
      const before = await financial()
      assert((await approve(order.id)).success)
      assert.equal(await financial(), before)
      assert.equal(
        (
          await prisma.enrollment.findUniqueOrThrow({
            where: { userId_courseId: { userId: studentId, courseId: paidCourse } }
          })
        ).progress,
        75
      )
      assert.equal(await prisma.notification.count({ where: { relatedId: order.id } }), 1)
      assert.equal(notifications.filter((n) => record(n).relatedId === order.id).length, 1)
    })
    for (const status of ['pending', 'rejected'])
      await test(`03 completed -> ${status} denied`, async () => {
        const before = await financial()
        const result = await approve(order.id, status)
        assert.equal(result.statusCode, 409)
        assert.equal(await financial(), before)
      })
    await test('04 pending rejection retained, idempotent and cannot reopen', async () => {
      const rejected = await manual(await course(), undefined, 'MANUAL_BANK_TRANSFER')
      assert((await approve(rejected.id, 'rejected')).success)
      assert((await approve(rejected.id, 'rejected')).success)
      assert.equal((await approve(rejected.id)).statusCode, 409)
      assert.equal((await prisma.order.findUniqueOrThrow({ where: { id: rejected.id } })).status, 'REJECTED')
    })
    await test('05 fulfillment failure rolls Order/coupon/enrollment back together', async () => {
      const failing = await course(teacherId, 2147483647)
      const c = await prisma.coupon.create({
        data: { code: `ROLLBACK-${runId}`, title: 'Rollback', type: 'NUMBER', value: 1, active: true }
      })
      coupons.push(c.id)
      const o = await manual(failing, c.id)
      await assert.rejects(approve(o.id))
      const restored = await prisma.order.findUniqueOrThrow({ where: { id: o.id } })
      assert.equal(restored.status, 'PENDING')
      assert.equal(restored.paidAt, null)
      assert.equal((await prisma.coupon.findUniqueOrThrow({ where: { id: c.id } })).used, 0)
      assert.equal(await prisma.enrollment.count({ where: { courseId: failing } }), 0)
      assert.equal(await prisma.notification.count({ where: { relatedId: o.id } }), 0)
    })
    const sepayCourse = await course()
    const checkout = await createSepayOrderService(studentId, { courseId: sepayCourse })
    for (const status of ['completed', 'rejected', 'pending'])
      await test(`06 SePay manual ${status} denied`, async () => {
        assert.equal((await approve(checkout.order.id, status)).statusCode, 400)
      })
    await test('07 isolated authenticated receipt creates actual successful payment history', async () => {
      const bytes = Buffer.from(
        JSON.stringify({
          id: '808100000000001',
          gateway: 'ISOLATED',
          transactionDate: '2026-11-18 12:00:00',
          accountNumber: 'STEP081ACCOUNT',
          transferType: 'in',
          transferAmount: 100000,
          code: checkout.order.paymentCode,
          content: checkout.order.paymentCode
        })
      )
      await processAuthenticatedSepayEvent(authenticateSepayApiKeyPayment(bytes, `Apikey ${process.env.SEPAY_API_KEY}`))
      assert.equal((await prisma.order.findUniqueOrThrow({ where: { id: checkout.order.id } })).status, 'COMPLETED')
      assert.equal(
        (await prisma.paymentTransaction.findUniqueOrThrow({ where: { sepayTransactionId: 808100000000001n } })).status,
        'SUCCESS'
      )
      assert.equal((await approve(checkout.order.id)).statusCode, 400)
      assert.equal((await approve(checkout.order.id, 'rejected')).statusCode, 400)
    })
    const chapter = await prisma.chapter.create({ data: { courseId: sepayCourse, title: 'Protected' } })
    const text = await prisma.lesson.create({
      data: {
        courseId: sepayCourse,
        chapterId: chapter.id,
        authorId: teacherId,
        title: 'Text',
        slug: `text-${runId}`,
        type: 'TEXT',
        content: 'PRIVATE CONTENT'
      }
    })
    const video = await prisma.lesson.create({
      data: {
        courseId: sepayCourse,
        chapterId: chapter.id,
        authorId: teacherId,
        title: 'Video',
        slug: `video-${runId}`,
        type: 'VIDEO',
        videoUrl: 'https://fixture.invalid/private.mp4'
      }
    })
    const certificate = await prisma.certificate.create({
      data: {
        userId: studentId,
        courseId: sepayCourse,
        grade: new Prisma.Decimal(90),
        certificateUrl: 'https://fixture.invalid/old-certificate.pdf'
      }
    })
    await prisma.progress.create({
      data: { userId: studentId, courseId: sepayCourse, lessonId: text.id, completed: true }
    })
    await prisma.enrollment.update({
      where: { userId_courseId: { userId: studentId, courseId: sepayCourse } },
      data: { progress: 75 }
    })
    for (const [label, cid] of [
      ['manual', paidCourse],
      ['sepay', sepayCourse]
    ] as const)
      await test(`08 ${label} revocation preserves all financial history and historical sold`, async () => {
        const before = await financial(),
          sold = (await prisma.course.findUniqueOrThrow({ where: { id: cid } })).sold
        const conversation = await prisma.conversation.findFirstOrThrow({ where: { courseId: cid } })
        socket?.send('42' + JSON.stringify(['join', conversation.id]))
        await waitFor(async () => (await io.fetchSockets()).some((s) => s.rooms.has(conversation.id)))
        const path = `/api/enrollments/course/${cid}/${studentId}`
        assert.equal((await request(path, otherId, 'teacher', 'DELETE')).status, 403)
        assert.equal((await request(path, studentId, 'user', 'DELETE')).status, 403)
        assert.equal(
          (
            await request(
              path,
              label === 'manual' ? teacherId : adminId,
              label === 'manual' ? 'teacher' : 'admin',
              'DELETE'
            )
          ).status,
          200
        )
        assert.equal((await request(path, adminId, 'admin', 'DELETE')).status, 200)
        assert.equal(await financial(), before)
        const enrollment = await prisma.enrollment.findUniqueOrThrow({
          where: { userId_courseId: { userId: studentId, courseId: cid } }
        })
        assert.equal(enrollment.status, 'CANCELED')
        assert.equal(enrollment.progress, 75)
        assert.equal((await prisma.course.findUniqueOrThrow({ where: { id: cid } })).sold, sold)
        assert.equal(
          await prisma.conversationParticipant.count({ where: { userId: studentId, conversation: { courseId: cid } } }),
          0
        )
        assert((await io.fetchSockets()).every((s) => !s.rooms.has(conversation.id)))
      })
    await test('09 revoked student denied protected TEXT/video; progress cannot resurrect access', async () => {
      const quiz = await prisma.quiz.create({ data: { title: 'Revoked fixture quiz', lessonId: text.id, courseId: sepayCourse, createdById: teacherId } })
      assert.equal((await submitQuizService({ userId: studentId, quizId: quiz.id, answers: [] })).statusCode, 403)
      assert.equal((await request(`/api/lessons/${text.id}`, studentId)).status, 403)
      assert.equal((await request(`/api/videos/lesson/${video.id}/playback`, studentId)).status, 403)
      assert.equal(
        (await markLessonCompleteService({ userId: studentId, courseId: sepayCourse, lessonId: video.id })).statusCode,
        403
      )
      await assert.rejects(updateEnrollmentProgress(studentId, sepayCourse, 100, 'COMPLETED'))
      assert.equal((await createCertificateService(studentId, sepayCourse)).success, false)
      assert(await prisma.certificate.findUnique({ where: { id: certificate.id } }))
      assert.equal(await prisma.progress.count({ where: { userId: studentId, courseId: sepayCourse } }), 1)
      const my = record((await request('/api/enrollments/my', studentId)).json)
      assert(
        z
          .array(z.object({ status: z.string() }))
          .parse(my.data)
          .some((e) => e.status === 'CANCELED')
      )
    })
    await test('10 revoked completed purchases cannot be bought or manually fulfilled again', async () => {
      assert.equal((await createOrderService({ userId: studentId, courseId: sepayCourse })).success, false)
      await assert.rejects(createSepayOrderService(studentId, { courseId: sepayCourse }))
      assert((await approve(order.id)).success)
      assert.equal(
        (
          await prisma.enrollment.findUniqueOrThrow({
            where: { userId_courseId: { userId: studentId, courseId: paidCourse } }
          })
        ).status,
        'CANCELED'
      )
    })
    await test('11 free automatic checkout stays completed and revocation retains history', async () => {
      const cid = await course()
      await prisma.course.update({ where: { id: cid }, data: { price: 0 } })
      const free = await createOrderService({ userId: studentId, courseId: cid })
      assert(free.success)
      assert.equal(free.data.status, 'COMPLETED')
      assert.equal(
        (await request(`/api/enrollments/course/${cid}/${studentId}`, teacherId, 'teacher', 'DELETE')).status,
        200
      )
      assert.equal((await approve(free.data.id, 'rejected')).statusCode, 409)
    })
    await test('12 relational Teacher scoping includes 101 courses, filters before stable pagination', async () => {
      const own: string[] = Array.from({ length: 101 }, () => randomUUID())
      courses.push(...own)
      await prisma.course.createMany({
        data: own.map((id) => ({
          id,
          authorId: teacherId,
          title: `Scope ${id}`,
          slug: `scope-${id}`,
          status: 'APPROVED' as const,
          price: 100000
        }))
      })
      const foreign = await course(otherId)
      await prisma.order.createMany({
        data: [...own, foreign].map((courseId, index) => ({
          courseId,
          userId: studentId,
          code: `SCOPE-${runId}-${index}`,
          amount: 100000,
          total: 100000,
          paymentMethod: 'MANUAL_BANK_TRANSFER' as const
        }))
      })
      const get = async (page: number, id: string, role: string) => {
        const r = await request(`/api/orders?search=SCOPE-${runId}&limit=100&page=${page}&sortBy=createdAt`, id, role)
        assert.equal(r.status, 200)
        return z
          .object({
            orders: z.array(
              z.object({
                id: z.string(),
                courseId: z.string(),
                paymentMethod: z.literal('manual_bank_transfer'),
                paidAt: z.null(),
                paymentCode: z.null(),
                expiresAt: z.null(),
                _id: z.string()
              })
            ),
            pagination: z.object({ total: z.number(), totalPages: z.number() })
          })
          .parse(record(r.json).data)
      }
      const first = await get(1, teacherId, 'teacher'),
        second = await get(2, teacherId, 'teacher')
      assert.equal(first.pagination.total, 101)
      assert.equal(first.orders.length, 100)
      assert.equal(second.orders.length, 1)
      assert.equal(new Set([...first.orders, ...second.orders].map((o) => o.id)).size, 101)
      assert(first.orders.every((o) => own.includes(o.courseId)))
      assert.equal((await get(1, adminId, 'admin')).pagination.total, 102)
      const filtered = await request(
        `/api/orders?courseId=${own[100]}&paymentMethod=manual_bank_transfer`,
        teacherId,
        'teacher'
      )
      assert.equal(
        z.object({ pagination: z.object({ total: z.number() }) }).parse(record(filtered.json).data).pagination.total,
        1
      )
    })
    await test('13 management filters and read-only DTO privacy validate fail closed', async () => {
      for (const q of [
        'limit=101',
        'page=0',
        'sortBy=password',
        'paymentMethod=bogus',
        'courseId=bad',
        'createdFrom=2026-11-19T00:00:00Z&createdTo=2026-11-18T00:00:00Z'
      ])
        assert.equal((await request(`/api/orders?${q}`, teacherId, 'teacher')).status, 400)
      assert.equal((await request('/api/orders/my?limit=101', studentId)).status, 400)
      assert.equal((await request('/api/orders', studentId)).status, 403)
      assert.equal((await request('/api/orders', teacherId, 'admin')).status, 403)
      assert.equal((await request('/api/orders', null)).status, 401)
      assert.equal((await approve(order.id, 'invalid-status')).statusCode, 400)
      const inactive = await actor('ADMIN')
      await prisma.user.update({ where: { id: inactive }, data: { status: 'INACTIVE' } })
      assert.equal((await request('/api/orders', inactive, 'admin')).status, 403)
      assert.equal(
        (await request(`/api/enrollments/course/${paidCourse}/${studentId}`, inactive, 'admin', 'DELETE')).status,
        403
      )
      const before = await financial()
      const response = await request(
        `/api/orders?paidFrom=2000-01-01T00:00:00Z&paidTo=2099-01-01T00:00:00Z&status=completed`,
        adminId,
        'admin'
      )
      assert.equal(response.status, 200)
      assert.equal(await financial(), before)
      const body = JSON.stringify(response.json)
      assert(!body.includes('rawPayload'))
      assert(!body.includes('accountNumber'))
    })
    await test('14 mapped Teacher course filters uppercase/lowercase, pagination and zero teacher', async () => {
      for (const status of ['approved', 'APPROVED', 'PENDING', 'REJECTED']) {
        const response = await request(
          `/api/teacher/statistics/courses?status=${status}&limit=1&page=1`,
          teacherId,
          'teacher'
        )
        assert.equal(response.status, 200)
        const rows = z
          .object({ courses: z.array(z.object({ status: z.string() })) })
          .parse(record(response.json).data).courses
        assert(rows.every((row) => row.status.toLowerCase() === status.toLowerCase()))
      }
      assert.equal((await request('/api/teacher/statistics/courses?status=INVALID', teacherId, 'teacher')).status, 400)
      const zero = await actor('TEACHER')
      const response = await request('/api/teacher/statistics/courses?status=approved', zero, 'teacher')
      assert.equal(
        z.object({ pagination: z.object({ total: z.number() }) }).parse(record(response.json).data).pagination.total,
        0
      )
    })
  } finally {
    socket?.close()
    await io.close()
    await prisma.paymentWebhookEvent.deleteMany({ where: { providerTransactionId: 808100000000001n } })
    await prisma.paymentTransaction.deleteMany({ where: { order: { userId: { in: users } } } })
    await prisma.notification.deleteMany({
      where: { OR: [{ receiverId: { in: users } }, { senderId: { in: users } }] }
    })
    await prisma.conversation.deleteMany({ where: { courseId: { in: courses } } })
    await prisma.certificate.deleteMany({ where: { courseId: { in: courses } } })
    await prisma.enrollment.deleteMany({ where: { userId: { in: users } } })
    await prisma.order.deleteMany({ where: { userId: { in: users } } })
    await prisma.course.deleteMany({ where: { id: { in: courses } } })
    await prisma.coupon.deleteMany({ where: { id: { in: coupons } } })
    await prisma.user.deleteMany({ where: { id: { in: users } } })
    await test('15 exact fixture cleanup restores pre-suite financial snapshot', async () =>
      assert.equal(await financial(), baseline))
  }
  console.log(`STEP081 RESULT ${passed} passed; ${failed} failed`)
  if (failed) process.exitCode = 1
}
main()
  .catch((error) => {
    console.error('STEP081 suite aborted:', error instanceof Error ? error.message : 'Unknown error')
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
