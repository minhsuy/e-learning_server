import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import http from 'node:http'
import jwt from 'jsonwebtoken'
import { z } from 'zod'
import { prisma } from '../src/config/prisma'
import { createApp } from '../src/app'
import { createSepayOrderService } from '../src/services/sepayOrder.service'
import { updateCategoryService } from '../src/services/category.service'

const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
const courseId = randomUUID(), categoryId = randomUUID(), secret = randomUUID()
const roles = ['TEACHER', 'USER', 'USER', 'ADMIN'] as const
const record = (value: unknown) => z.record(z.unknown()).parse(value)
const bearer = (index: number, role: string = roles[index].toLowerCase(), expired = false) => jwt.sign({ userId: ids[index], role }, secret, { expiresIn: expired ? -60 : 600 })
let base = '', passed = 0
const snapshot = async () => createHash('sha256').update(JSON.stringify(await prisma.$transaction([
  prisma.order.findMany({ orderBy: { id: 'asc' } }), prisma.enrollment.findMany({ orderBy: { userId: 'asc' } }),
  prisma.paymentTransaction.findMany({ orderBy: { id: 'asc' } }), prisma.paymentWebhookEvent.findMany({ orderBy: { id: 'asc' } })
]), (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value)).digest('hex')
async function check(name: string, work: () => Promise<void>) { await work(); passed++; console.log(`PASS ${name}`) }
async function request(path: string, token?: string, body?: object, method = body ? 'POST' : 'GET', origin?: string) {
  const response = await fetch(base + path, { method, headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && { 'Content-Type': 'application/json' }), ...(origin && { Origin: origin }) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) })
  const data: unknown = await response.json()
  return { response, body: record(data) }
}
async function main() {
  const db = new URL(process.env.DATABASE_URL ?? '')
  assert(process.env.NODE_ENV !== 'production'); assert(['localhost', '127.0.0.1', '[::1]'].includes(db.hostname))
  assert(/^\/tmdemy_step072_test_[a-f0-9]{12}$/.test(db.pathname), 'Acceptance mutations require the dedicated isolated database')
  process.env.JWT_SECRECT_ACCESS_TOKEN = secret
  process.env.SEPAY_API_KEY = randomUUID()
  process.env.SEPAY_BANK_BIN = '970422'; process.env.SEPAY_BANK_ACCOUNT = 'STEP073FIXTURE'; process.env.SEPAY_BANK_ACCOUNT_NAME = 'ACCEPTANCE FIXTURE ONLY'
  process.env.SEPAY_PAYMENT_CODE_PREFIX = 'DH'; process.env.SEPAY_PAYMENT_EXPIRY_MINUTES = '30'
  const original = await snapshot()
  const server = http.createServer(createApp())
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address(); assert(address && typeof address !== 'string'); base = `http://127.0.0.1:${address.port}`
  try {
    for (const [i, id] of ids.entries()) await prisma.user.create({ data: { id, email: `${id}@step073.invalid`, username: 'Acceptance fixture', password: 'not-a-login-hash', isVerified: true, role: roles[i] } })
    await prisma.category.create({ data: { id: categoryId, name: `Acceptance ${categoryId}`, slug: `acceptance-${categoryId}`, createdById: ids[3] } })
    const slug = `acceptance-${courseId}`
    await prisma.course.create({ data: { id: courseId, slug, title: 'Payment acceptance fixture', authorId: ids[0], status: 'APPROVED', price: 100000 } })
    const purchase = await createSepayOrderService(ids[1], { courseId })
    const orderId = purchase.order.id
    await check('01 CORS accepts exact local/LAN hosts, rejects lookalikes and invalid schemes', async () => {
      for (const origin of ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://192.168.1.8:3000']) {
        const result = await request('/api/payments/admin/diagnostics', undefined, undefined, 'GET', origin)
        assert.equal(result.response.status, 401); assert.equal(result.response.headers.get('access-control-allow-origin'), origin)
      }
      for (const origin of ['https://localhost.attacker.invalid', 'https://evil.invalid/localhost', 'https://192.168.1.8.attacker.invalid', 'ftp://localhost:3000', 'null']) {
        const result = await request('/api/payments/admin/diagnostics', undefined, undefined, 'GET', origin)
        assert.equal(result.response.headers.get('access-control-allow-origin'), null); assert.equal(result.response.status, 500)
      }
    })
    await check('02 Every payment route rejects missing JWT/key with no-store, no financial writes', async () => {
      const before = await snapshot()
      for (const [path, body] of [
        ['/api/payments/checkout', { courseId }], [`/api/payments/orders/${orderId}/status`, undefined],
        [`/api/payments/orders/${orderId}/instructions`, undefined], ['/api/payments/sepay/webhook', {}],
        ['/api/payments/admin/reconciliation', undefined], ['/api/payments/admin/diagnostics', undefined]
      ] as const) {
        const result = await request(path, undefined, body)
        assert.equal(result.response.status, 401); assert.equal(result.response.headers.get('cache-control'), 'no-store')
      }
      assert.equal(await snapshot(), before)
    })
    await check('03 Status/instructions reject invalid/expired/forged/cross-user and accept owner/persisted ADMIN', async () => {
      const before = await snapshot()
      for (const suffix of ['status', 'instructions']) {
        for (const [token, status] of [[bearer(1), 200], [bearer(2), 403], [bearer(2, 'admin'), 403], [bearer(3), 200], ['invalid', 401], [bearer(1, 'user', true), 401]] as const) {
          const result = await request(`/api/payments/orders/${orderId}/${suffix}`, token)
          assert.equal(result.response.status, status); assert.equal(result.response.headers.get('cache-control'), 'no-store')
          if (status !== 200) { assert.equal(result.body.data, undefined); assert(!JSON.stringify(result.body).includes('STEP073FIXTURE')) }
        }
      }
      await prisma.user.update({ where: { id: ids[1] }, data: { status: 'INACTIVE' } })
      for (const suffix of ['status', 'instructions']) assert.equal((await request(`/api/payments/orders/${orderId}/${suffix}`, bearer(1))).response.status, 401)
      await prisma.user.update({ where: { id: ids[1] }, data: { status: 'ACTIVE' } })
      assert.equal(await snapshot(), before)
    })
    await check('04 Checkout and admin endpoints reject expired JWT; persisted role controls diagnostics/audit', async () => {
      assert.equal((await request('/api/payments/checkout', bearer(1, 'user', true), { courseId })).response.status, 401)
      const before = await snapshot()
      for (const endpoint of ['diagnostics', 'reconciliation']) {
        for (const [token, status] of [[bearer(1), 403], [bearer(1, 'admin'), 403], [bearer(3), 200], [bearer(3, 'admin', true), 401]] as const) {
          const result = await request(`/api/payments/admin/${endpoint}`, token)
          assert.equal(result.response.status, status); assert.equal(result.response.headers.get('cache-control'), 'no-store')
        }
      }
      assert.equal(await snapshot(), before)
    })
    await check('05 Category normalized deletion field updates; stripped legacy field behavior is preserved', async () => {
      assert.equal((await updateCategoryService({ id: categoryId, payload: { isDestroyed: true } })).success, true)
      assert.equal((await prisma.category.findUniqueOrThrow({ where: { id: categoryId } })).isDestroyed, true)
      await updateCategoryService({ id: categoryId, payload: { isDestroyed: false } })
      await updateCategoryService({ id: categoryId, payload: { _destroy: true } })
      assert.equal((await prisma.category.findUniqueOrThrow({ where: { id: categoryId } })).isDestroyed, false)
    })
    await check('06 Typed course/category/admin/teacher route parameters retain real HTTP behavior', async () => {
      for (const [path, token, payload, method] of [
        [`/api/courses/${slug}`, undefined, undefined, 'GET'],
        [`/api/admin/categories/${categoryId}`, bearer(3), { description: 'Acceptance category update' }, 'PUT'],
        [`/api/admin/courses/${courseId}`, bearer(3), { title: 'Admin updated acceptance course' }, 'PUT'],
        [`/api/teacher/courses/${courseId}`, bearer(0), { title: 'Teacher updated acceptance course' }, 'PUT'],
        [`/api/admin/users/${ids[2]}`, bearer(3), { username: 'Updated_acceptance_student' }, 'PATCH']
      ] as const) {
        const result = await request(path, token, payload, method)
        assert.equal(result.response.status, 200, JSON.stringify({ path, response: result.body }))
      }
    })
    await check('07 Chapter CRUD and comment editing still use authorized service paths', async () => {
      const created = await request(`/api/chapters/${courseId}`, bearer(0), { title: 'Acceptance chapter' })
      assert.equal(created.response.status, 201)
      const chapter = await prisma.chapter.findFirstOrThrow({ where: { courseId } })
      assert.equal((await request(`/api/chapters/${chapter.id}`, bearer(0), { title: 'Updated acceptance chapter' }, 'PUT')).response.status, 200)
      assert.equal((await request(`/api/chapters/course/${courseId}`, bearer(0))).response.status, 200)
      const lesson = await prisma.lesson.create({ data: { title: 'Acceptance paid lesson', slug: 'acceptance-paid-lesson', chapterId: chapter.id, courseId, authorId: ids[0], type: 'TEXT', content: 'Private paid lesson fixture' } })
      const comment = await prisma.comment.create({ data: { lessonId: lesson.id, courseId, userId: ids[0], content: 'Original comment fixture' } })
      assert.equal((await request(`/api/comments/${comment.id}`, bearer(0), { content: 'Updated owner comment' }, 'PUT')).response.status, 200)
      assert.equal((await request(`/api/comments/${comment.id}`, bearer(1), { content: 'Unauthorized attempted edit' }, 'PUT')).response.status, 403)
    })
    await check('08 Paid lesson denies unpaid users; existing free-coupon checkout grants persisted access', async () => {
      const lesson = await prisma.lesson.findFirstOrThrow({ where: { courseId } })
      for (const token of [undefined, bearer(1), bearer(1, 'admin')]) {
        const syllabus = await request(`/api/lessons/chapter/${lesson.chapterId}`, token)
        assert.equal(syllabus.response.status, 200)
        const entry = record(z.array(z.unknown()).parse(syllabus.body.data)[0])
        for (const key of ['content', 'videoUrl', 'transcript', 'summary', 'bunnyVideoId']) assert.equal(entry[key], undefined, `Unpaid syllabus must not expose ${key}`)
        assert.equal(entry.playback, null)
      }
      assert.equal((await request(`/api/lessons/${lesson.id}`, bearer(1))).response.status, 403)
      assert.equal((await request(`/api/lessons/${lesson.id}`, bearer(1, 'admin'))).response.status, 403)
      assert.equal((await request(`/api/lessons/${lesson.id}/ai-content`, bearer(1, 'admin'))).response.status, 403)
      const coupon = await prisma.coupon.create({ data: { code: `ACCEPT-${randomUUID()}`, title: 'Isolated free entitlement fixture', type: 'PERCENTAGE', value: 100, active: true, authorId: ids[3] } })
      const checkout = await request('/api/payments/checkout', bearer(2), { courseId, couponCode: coupon.code })
      assert.equal(checkout.response.status, 201); assert.equal(record(checkout.body.data).payment, null)
      assert.equal((await request(`/api/lessons/${lesson.id}`, bearer(2))).response.status, 200)
      const allowed = await request(`/api/lessons/chapter/${lesson.chapterId}`, bearer(2))
      assert.equal(record(z.array(z.unknown()).parse(allowed.body.data)[0]).content, 'Private paid lesson fixture')
      await prisma.enrollment.update({ where: { userId_courseId: { userId: ids[2], courseId } }, data: { status: 'COMPLETED' } })
      const finished = await request(`/api/lessons/chapter/${lesson.chapterId}`, bearer(2))
      assert.equal(record(z.array(z.unknown()).parse(finished.body.data)[0]).content, 'Private paid lesson fixture', 'Completed-course access remains available')
      await prisma.enrollment.update({ where: { userId_courseId: { userId: ids[2], courseId } }, data: { status: 'CANCELED' } })
      const revoked = await request(`/api/lessons/chapter/${lesson.chapterId}`, bearer(2))
      assert.equal(record(z.array(z.unknown()).parse(revoked.body.data)[0]).content, undefined)
      assert.equal((await request(`/api/lessons/${lesson.id}/ai-content`, bearer(2))).response.status, 403)
      await prisma.lesson.update({ where: { id: lesson.id }, data: { isDemo: true } })
      const demo = await request(`/api/lessons/chapter/${lesson.chapterId}`)
      assert.equal(record(z.array(z.unknown()).parse(demo.body.data)[0]).content, 'Private paid lesson fixture')
      assert.equal(await prisma.enrollment.count({ where: { userId: ids[1], courseId } }), 0)
    })
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    await prisma.notification.deleteMany({ where: { OR: [{ senderId: { in: ids } }, { receiverId: { in: ids } }] } })
    await prisma.conversation.deleteMany({ where: { courseId } })
    await prisma.enrollment.deleteMany({ where: { userId: { in: ids } } })
    await prisma.order.deleteMany({ where: { userId: { in: ids } } })
    await prisma.coupon.deleteMany({ where: { authorId: { in: ids } } })
    await prisma.course.deleteMany({ where: { id: courseId } })
    await prisma.category.deleteMany({ where: { id: categoryId } })
    await prisma.user.deleteMany({ where: { id: { in: ids } } })
    assert.equal(await snapshot(), original)
    console.log('PASS Original isolated financial snapshot preserved after exact-ID cleanup')
  }
  console.log(`RESULT ${passed} acceptance groups passed`)
}
main().catch((error: unknown) => { console.error('Acceptance failed:', error instanceof Error ? error.message : 'Unknown failure'); process.exitCode = 1 }).finally(() => prisma.$disconnect())
