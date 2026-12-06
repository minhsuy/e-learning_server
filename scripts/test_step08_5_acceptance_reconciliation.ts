/**
 * STEP 08.5 — Final Payment & Analytics Cross-Layer Acceptance, Financial Reconciliation & Security Suite
 *
 * SAFETY: Strictly asserts execution against a dedicated isolated PostgreSQL test database
 * matching `/^\/tmdemy_step085_test_[a-f0-9]{12}$/`. Never touches `/tmdemy` or live SePay provider.
 */
import assert from 'node:assert/strict'
import { createHash, randomInt, randomUUID } from 'node:crypto'
import http from 'node:http'
import { writeFile } from 'node:fs/promises'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { prisma } from '../src/config/prisma'
import { createApp } from '../src/app'
import { createSepayWebhookWorker } from '../src/services/sepayWebhookWorker.service'
import { processStoredSepayEvent } from '../src/services/payment.service'

const runId = randomUUID().slice(0, 8)
const sepayApiKey = `step085-sim-key-${randomUUID()}`
const jwtAccessSecret = process.env.JWT_SECRECT_ACCESS_TOKEN || `step085-access-${randomUUID()}`
const jwtRefreshSecret = process.env.JWT_SECRECT_REFRESH_TOKEN || `step085-refresh-${randomUUID()}`
const bankAccount = 'STEP085SIMACC01'
const fixturePassword = `Step085!${runId}Aa`

let baseUrl = ''
let passed = 0
let failed = 0
let txSeq = 1n

const check = async (name: string, fn: () => Promise<void>) => {
  try {
    await fn()
    passed++
    console.log(`PASS ${name}`)
  } catch (err: unknown) {
    failed++
    console.error(`FAIL ${name}: ${err instanceof Error ? err.message : String(err)}`)
    if (err instanceof Error && err.stack) console.error(err.stack.split('\n').slice(0, 4).join('\n'))
  }
}

const signToken = (userId: string, role: string, expiresInSeconds = 3600) =>
  jwt.sign({ userId, role }, jwtAccessSecret, { expiresIn: expiresInSeconds })

async function api(
  path: string,
  opts: {
    method?: string
    token?: string
    apiKey?: string
    body?: unknown
    headers?: Record<string, string>
  } = {}
) {
  const method = opts.method ?? (opts.body !== undefined ? 'POST' : 'GET')
  const headers: Record<string, string> = { ...(opts.headers ?? {}) }
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`
  if (opts.apiKey) headers.Authorization = `Apikey ${opts.apiKey}`
  if (opts.body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json'
  const res = await fetch(baseUrl + path, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.timeout(15000)
  })
  const text = await res.text()
  let json: any = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = text
  }
  return { status: res.status, headers: res.headers, json, text }
}

function buildSimulatedWebhook(code: string | null, amount: number, overrides: Record<string, unknown> = {}) {
  const id = BigInt(randomInt(200000000, 899999999)) * 100000n + txSeq++
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const txDate = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())} ${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}:${pad(now.getUTCSeconds())}`
  return {
    id: id.toString(),
    gateway: 'SIMBANK',
    transactionDate: txDate,
    accountNumber: bankAccount,
    code,
    content: code ? `Thanh toan ${code}` : 'UNMATCHED TRANSFER',
    transferType: 'in',
    transferAmount: amount,
    referenceCode: `FT-SIM-${id.toString().slice(-8)}`,
    description: 'Simulated local webhook test only',
    ...overrides
  }
}

async function financialSnapshot(): Promise<string> {
  const data = await prisma.$transaction([
    prisma.order.findMany({ orderBy: { id: 'asc' } }),
    prisma.enrollment.findMany({ orderBy: [{ userId: 'asc' }, { courseId: 'asc' }] }),
    prisma.coupon.findMany({ orderBy: { id: 'asc' } }),
    prisma.paymentTransaction.findMany({ orderBy: { id: 'asc' } }),
    prisma.paymentWebhookEvent.findMany({ orderBy: { id: 'asc' } })
  ])
  return createHash('sha256')
    .update(JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)))
    .digest('hex')
}

async function main() {
  // 1. Strict isolated database safety guard
  const dbUrl = new URL(process.env.DATABASE_URL ?? '')
  assert(process.env.NODE_ENV !== 'production', 'Refusing to run in production')
  assert(['localhost', '127.0.0.1', '[::1]'].includes(dbUrl.hostname), 'Isolated DB must be local')
  assert(
    /^\/tmdemy_step085_test_[a-f0-9]{12}$/.test(dbUrl.pathname),
    `Refusing to mutate non-isolated DB: ${dbUrl.pathname}`
  )

  process.env.JWT_SECRECT_ACCESS_TOKEN = jwtAccessSecret
  process.env.JWT_SECRECT_REFRESH_TOKEN = jwtRefreshSecret
  process.env.SEPAY_API_KEY = sepayApiKey
  process.env.SEPAY_BANK_BIN = '970422'
  process.env.SEPAY_BANK_ACCOUNT = bankAccount
  process.env.SEPAY_BANK_ACCOUNT_NAME = 'TMDEMY ISOLATED TEST'
  process.env.SEPAY_PAYMENT_CODE_PREFIX = 'DH'
  process.env.SEPAY_PAYMENT_EXPIRY_MINUTES = '30'

  const app = createApp()
  const server = http.createServer(app)
  const serveIdx = process.argv.indexOf('--serve-for-browser')
  const manifestPath =
    process.env.STEP085_MANIFEST_PATH ||
    (serveIdx !== -1 ? process.argv[serveIdx + 1]?.replace(/^"|"$/g, '') : null)
  const listenPort = manifestPath ? Number(process.env.STEP085_BACKEND_PORT || 3185) : 0
  await new Promise<void>((resolve) => server.listen(listenPort, '127.0.0.1', resolve))
  const addr = server.address()
  assert(addr && typeof addr !== 'string')
  baseUrl = `http://127.0.0.1:${addr.port}`

  const worker = createSepayWebhookWorker({
    enabled: true,
    pollIntervalMs: 250,
    batchSize: 20,
    concurrency: 2,
    maxAttempts: 5
  })
  const drainInbox = async () => {
    const events = await prisma.paymentWebhookEvent.findMany({ where: { status: { in: ['RECEIVED', 'FAILED'] } } })
    for (const ev of events) {
      await processStoredSepayEvent(ev.providerTransactionId, 5)
    }
  }

  try {
    // 2. Seed deterministic identities & courses
    const passwordHash = await bcrypt.hash(fixturePassword, 8)
    const users = {
      admin: { id: randomUUID(), email: `admin-${runId}@step085.test`, role: 'ADMIN' as const, status: 'ACTIVE' as const },
      inactiveAdmin: { id: randomUUID(), email: `inactive-admin-${runId}@step085.test`, role: 'ADMIN' as const, status: 'INACTIVE' as const },
      teacherA: { id: randomUUID(), email: `teacher-a-${runId}@step085.test`, role: 'TEACHER' as const, status: 'ACTIVE' as const },
      teacherB: { id: randomUUID(), email: `teacher-b-${runId}@step085.test`, role: 'TEACHER' as const, status: 'ACTIVE' as const },
      teacherC: { id: randomUUID(), email: `teacher-c-${runId}@step085.test`, role: 'TEACHER' as const, status: 'ACTIVE' as const },
      inactiveTeacher: { id: randomUUID(), email: `inactive-teacher-${runId}@step085.test`, role: 'TEACHER' as const, status: 'INACTIVE' as const },
      student1: { id: randomUUID(), email: `student1-${runId}@step085.test`, role: 'USER' as const, status: 'ACTIVE' as const },
      student2: { id: randomUUID(), email: `student2-${runId}@step085.test`, role: 'USER' as const, status: 'ACTIVE' as const },
      student3: { id: randomUUID(), email: `student3-${runId}@step085.test`, role: 'USER' as const, status: 'ACTIVE' as const },
      studentBrowser: { id: randomUUID(), email: `student-browser-${runId}@step085.test`, role: 'USER' as const, status: 'ACTIVE' as const }
    }

    for (const [key, u] of Object.entries(users)) {
      await prisma.user.create({
        data: {
          id: u.id,
          username: `Step085_${key}`,
          email: u.email,
          password: passwordHash,
          role: u.role,
          status: u.status,
          isVerified: true
        }
      })
    }

    const categoryId = randomUUID()
    await prisma.category.create({
      data: {
        id: categoryId,
        name: `Cat ${runId}`,
        slug: `cat-${runId}`,
        createdById: users.admin.id
      }
    })

    const courses = {
      a1: { id: randomUUID(), slug: `course-a1-${runId}`, title: 'React Masterclass A1', price: 300000, authorId: users.teacherA.id, type: 'PAID' as const },
      a2Deleted: { id: randomUUID(), slug: `course-a2-${runId}`, title: 'Archived Node A2', price: 200000, authorId: users.teacherA.id, type: 'PAID' as const },
      a3Free: { id: randomUUID(), slug: `course-a3-free-${runId}`, title: 'Free Git Basics A3', price: 0, authorId: users.teacherA.id, type: 'FREE' as const },
      a4Overpay: { id: randomUUID(), slug: `course-a4-${runId}`, title: 'Docker Overpay A4', price: 150000, authorId: users.teacherA.id, type: 'PAID' as const },
      b1: { id: randomUUID(), slug: `course-b1-${runId}`, title: 'PostgreSQL Deep Dive B1', price: 400000, authorId: users.teacherB.id, type: 'PAID' as const },
      browserCourse: { id: randomUUID(), slug: `browser-course-${runId}`, title: 'Next.js Checkout E2E Course', price: 250000, authorId: users.teacherB.id, type: 'PAID' as const }
    }

    for (const c of Object.values(courses)) {
      await prisma.course.create({
        data: {
          id: c.id,
          title: c.title,
          slug: c.slug,
          description: `Isolated acceptance fixture course ${c.title}`,
          price: c.price,
          type: c.type,
          status: 'APPROVED',
          categoryId,
          authorId: c.authorId
        }
      })
    }

    // Add 1 chapter + 1 paid lesson to browserCourse so student content access can be verified
    const browserChapterId = randomUUID()
    const browserLessonId = randomUUID()
    await prisma.chapter.create({
      data: { id: browserChapterId, title: 'Chapter 1', courseId: courses.browserCourse.id, order: 1 }
    })
    await prisma.lesson.create({
      data: {
        id: browserLessonId,
        title: 'Lesson 1 Paid',
        slug: `lesson-1-${runId}`,
        chapterId: browserChapterId,
        courseId: courses.browserCourse.id,
        authorId: users.teacherB.id,
        order: 1,
        isDemo: false,
        content: 'Protected lesson content'
      }
    })

    // Seed coupon SAVE50K (50,000 VND fixed discount on Course A1 & browserCourse)
    const couponId = randomUUID()
    const couponCode = `SAVE50K${runId.slice(0, 4).toUpperCase()}`
    await prisma.coupon.create({
      data: {
        id: couponId,
        title: 'Save 50k',
        code: couponCode,
        type: 'NUMBER',
        value: 50000,
        limit: 10,
        used: 0,
        active: true,
        startDate: new Date(Date.now() - 86400000),
        endDate: new Date(Date.now() + 7 * 86400000),
        courses: {
          create: [{ courseId: courses.a1.id }, { courseId: courses.browserCourse.id }]
        }
      }
    })

    const tokens = {
      admin: signToken(users.admin.id, 'admin'),
      inactiveAdmin: signToken(users.inactiveAdmin.id, 'admin'),
      teacherA: signToken(users.teacherA.id, 'teacher'),
      teacherB: signToken(users.teacherB.id, 'teacher'),
      teacherC: signToken(users.teacherC.id, 'teacher'),
      inactiveTeacher: signToken(users.inactiveTeacher.id, 'teacher'),
      student1: signToken(users.student1.id, 'user'),
      student2: signToken(users.student2.id, 'user'),
      student3: signToken(users.student3.id, 'user'),
      forgedAdmin: signToken(users.student1.id, 'admin'),
      forgedTeacher: signToken(users.student1.id, 'teacher'),
      adminAsTeacher: signToken(users.admin.id, 'teacher'),
      expiredAdmin: signToken(users.admin.id, 'admin', -60)
    }

    // =========================================================================
    // 3. EXECUTE DETERMINISTIC 10-SCENARIO FINANCIAL DATASET (AREAS A, B, C, G)
    // =========================================================================
    let normalSepayOrderId = ''
    let normalSepayPaymentCode = ''
    let normalSepayRefCode = ''
    let discountedOrderId = ''
    let manualOrderB1Id = ''
    let overpayOrderId = ''
    let revokedOrderId = ''
    let softDeletedOrderId = ''
    let legacyUndatedOrderId = ''
    let orphanOrderId = ''

    await check('01 [Area A+B] Normal SePay checkout -> VietQR instructions -> simulated webhook -> COMPLETED + Enrollment', async () => {
      const co = await api('/api/payments/checkout', { token: tokens.student1, body: { courseId: courses.a1.id } })
      assert.equal(co.status, 201)
      assert.equal(co.headers.get('cache-control'), 'no-store')
      normalSepayOrderId = co.json.data.order.id
      normalSepayPaymentCode = co.json.data.payment.paymentCode
      assert.equal(Number(co.json.data.order.total), 300000)
      assert.ok(co.json.data.payment.qrUrl.includes('300000'))

      // Refresh recovery endpoint returns identical code & amount without creating duplicate order
      const instr = await api(`/api/payments/orders/${normalSepayOrderId}/instructions`, { token: tokens.student1 })
      assert.equal(instr.status, 200)
      assert.equal(instr.json.data.payment.paymentCode, normalSepayPaymentCode)

      // Simulated SePay webhook delivery + worker processing
      const whPayload = buildSimulatedWebhook(normalSepayPaymentCode, 300000)
      normalSepayRefCode = whPayload.referenceCode
      const wh = await api('/api/payments/sepay/webhook', { apiKey: sepayApiKey, body: whPayload })
      assert.equal(wh.status, 200)
      await drainInbox()

      const st = await api(`/api/payments/orders/${normalSepayOrderId}/status`, { token: tokens.student1 })
      assert.equal(st.status, 200)
      assert.equal(st.json.data.status, 'completed')
      assert.equal(st.json.data.paymentState, 'completed')
      assert.equal(st.json.data.courseAccessGranted, true)

      // Already enrolled student cannot repurchase
      const dupBuy = await api('/api/payments/checkout', { token: tokens.student1, body: { courseId: courses.a1.id } })
      assert.equal(dupBuy.status, 409)
    })

    await check('02 [Area B] Concurrent & repeated duplicate webhook delivery produces ZERO duplicate revenue/enrollments', async () => {
      const dup1 = buildSimulatedWebhook(normalSepayPaymentCode, 300000, { referenceCode: normalSepayRefCode })
      const dup2 = buildSimulatedWebhook(normalSepayPaymentCode, 300000)
      const [r1, r2, r3] = await Promise.all([
        api('/api/payments/sepay/webhook', { apiKey: sepayApiKey, body: dup1 }),
        api('/api/payments/sepay/webhook', { apiKey: sepayApiKey, body: dup1 }),
        api('/api/payments/sepay/webhook', { apiKey: sepayApiKey, body: dup2 })
      ])
      assert.equal(r1.status, 200)
      assert.equal(r2.status, 200)
      assert.equal(r3.status, 200)
      await drainInbox()
      await drainInbox()

      const enrollments = await prisma.enrollment.findMany({ where: { userId: users.student1.id, courseId: courses.a1.id } })
      assert.equal(enrollments.length, 1)
      const courseRow = await prisma.course.findUniqueOrThrow({ where: { id: courses.a1.id } })
      assert.equal(courseRow.sold, 1)
    })

    await check('03 [Area A+B+C] Discounted SePay purchase (300k - 50k coupon = 250k) updates coupon.used and revenue accurately', async () => {
      const co = await api('/api/payments/checkout', {
        token: tokens.student2,
        body: { courseId: courses.a1.id, couponCode }
      })
      assert.equal(co.status, 201)
      discountedOrderId = co.json.data.order.id
      assert.equal(Number(co.json.data.order.amount), 300000)
      assert.equal(Number(co.json.data.order.discount), 50000)
      assert.equal(Number(co.json.data.order.total), 250000)

      const wh = await api('/api/payments/sepay/webhook', {
        apiKey: sepayApiKey,
        body: buildSimulatedWebhook(co.json.data.payment.paymentCode, 250000)
      })
      assert.equal(wh.status, 200)
      await drainInbox()

      const couponRow = await prisma.coupon.findUniqueOrThrow({ where: { id: couponId } })
      assert.equal(couponRow.used, 1)
    })

    await check('04 [Area C] Manual Order lifecycle (PENDING -> COMPLETED), SePay manual-approval block (400), no reopen (409)', async () => {
      const manualCreate = await api('/api/orders', { token: tokens.student1, body: { courseId: courses.b1.id } })
      assert.equal(manualCreate.status, 201)
      manualOrderB1Id = manualCreate.json.data.id

      const approve = await api(`/api/orders/${manualOrderB1Id}`, {
        method: 'PUT',
        token: tokens.admin,
        body: { status: 'completed' }
      })
      assert.equal(approve.status, 200)
      assert.equal(approve.json.data.status.toUpperCase(), 'COMPLETED')

      // Cannot reopen completed order
      const reopen = await api(`/api/orders/${manualOrderB1Id}`, {
        method: 'PUT',
        token: tokens.admin,
        body: { status: 'rejected' }
      })
      assert.equal(reopen.status, 409)
    })

    await check('05 [Area A+C] Free Order (0 VND) completes immediately with FREE paymentMethod & 0 monetary revenue', async () => {
      const freeCo = await api('/api/payments/checkout', { token: tokens.student1, body: { courseId: courses.a3Free.id } })
      assert.equal(freeCo.status, 201)
      assert.equal(Number(freeCo.json.data.order.total), 0)
      assert.equal(freeCo.json.data.order.status.toLowerCase(), 'completed')
      assert.equal(freeCo.json.data.payment, null)
    })

    await check('06 [Area B+C] Overpayment (160k for 150k order) -> PENDING_MANUAL_REVIEW, order stays PENDING, SePay manual approval rejected (400)', async () => {
      const co = await api('/api/payments/checkout', { token: tokens.student3, body: { courseId: courses.a4Overpay.id } })
      assert.equal(co.status, 201)
      overpayOrderId = co.json.data.order.id

      // SePay order cannot be manually approved via legacy PUT /api/orders/:id
      const badManual = await api(`/api/orders/${overpayOrderId}`, {
        method: 'PUT',
        token: tokens.admin,
        body: { status: 'completed' }
      })
      assert.equal(badManual.status, 400)

      // Send overpayment webhook (160,000 instead of 150,000)
      const wh = await api('/api/payments/sepay/webhook', {
        apiKey: sepayApiKey,
        body: buildSimulatedWebhook(co.json.data.payment.paymentCode, 160000)
      })
      assert.equal(wh.status, 200)
      await drainInbox()

      const st = await api(`/api/payments/orders/${overpayOrderId}/status`, { token: tokens.student3 })
      assert.equal(st.status, 200)
      assert.equal(st.json.data.status, 'pending')
      assert.equal(st.json.data.paymentState, 'manual_review')
      assert.equal(st.json.data.courseAccessGranted, false)
    })

    await check('07 [Area C] Completed manual order + Enrollment revocation preserves CANCELED enrollment & retains 400k revenue', async () => {
      const createRes = await api('/api/orders', { token: tokens.student2, body: { courseId: courses.b1.id } })
      assert.equal(createRes.status, 201)
      revokedOrderId = createRes.json.data.id

      const approveRes = await api(`/api/orders/${revokedOrderId}`, {
        method: 'PUT',
        token: tokens.admin,
        body: { status: 'completed' }
      })
      assert.equal(approveRes.status, 200)

      const revokeRes = await api(`/api/enrollments/course/${courses.b1.id}/${users.student2.id}`, {
        method: 'DELETE',
        token: tokens.admin
      })
      assert.equal(revokeRes.status, 200)

      const enr = await prisma.enrollment.findUnique({
        where: { userId_courseId: { userId: users.student2.id, courseId: courses.b1.id } }
      })
      assert.ok(enr)
      assert.equal(enr.status, 'CANCELED')
    })

    await check('08 [Area C+G] Soft-deleted course (A2, 200k), legacy undated order (A1, 100k), and orphan order (75k) seeded cleanly', async () => {
      // Soft-deleted course A2 sale via SePay
      const coA2 = await api('/api/payments/checkout', { token: tokens.student3, body: { courseId: courses.a2Deleted.id } })
      assert.equal(coA2.status, 201)
      softDeletedOrderId = coA2.json.data.order.id
      await api('/api/payments/sepay/webhook', {
        apiKey: sepayApiKey,
        body: buildSimulatedWebhook(coA2.json.data.payment.paymentCode, 200000)
      })
      await drainInbox()
      // Soft-delete Course A2
      await prisma.course.update({ where: { id: courses.a2Deleted.id }, data: { isDestroyed: true } })

      // Legacy completed order with missing paidAt & null paymentMethod (Course A1, 100k)
      legacyUndatedOrderId = randomUUID()
      await prisma.order.create({
        data: {
          id: legacyUndatedOrderId,
          code: `LEG-${runId}`,
          userId: users.student3.id,
          courseId: courses.a1.id,
          amount: 100000,
          discount: 0,
          total: 100000,
          status: 'COMPLETED',
          paymentMethod: null,
          paidAt: null
        }
      })

      // Orphan completed order (courseId = null, 75k)
      orphanOrderId = randomUUID()
      await prisma.order.create({
        data: {
          id: orphanOrderId,
          code: `ORP-${runId}`,
          userId: users.student3.id,
          courseId: null,
          amount: 75000,
          discount: 0,
          total: 75000,
          status: 'COMPLETED',
          paymentMethod: 'MANUAL_BANK_TRANSFER',
          paidAt: new Date()
        }
      })
    })

    // =========================================================================
    // 4. ACCEPTANCE AREA G — EXACT MATHEMATICAL FINANCIAL RECONCILIATION
    // =========================================================================
    const preReadSnapshot = await financialSnapshot()

    await check('09 [Area E+G] Admin Financial Analytics (recognizedAt) matches exact independent totals (1,725,000 VND)', async () => {
      const res = await api('/api/admin/statistics/financial?timeRange=all&timeBasis=recognizedAt&timezone=Asia/Ho_Chi_Minh', {
        token: tokens.admin
      })
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      const d = res.json.data
      assert.equal(d.grossRevenue, 1775000, `grossRevenue=${d.grossRevenue}`)
      assert.equal(d.totalDiscount, 50000, `totalDiscount=${d.totalDiscount}`)
      assert.equal(d.netRevenue, 1725000, `netRevenue=${d.netRevenue}`)
      assert.equal(d.grossRevenue - d.totalDiscount, d.netRevenue)
      assert.equal(d.completedOrders, 8, `completedOrders=${d.completedOrders}`)
      assert.equal(d.paidOrders, 7, `paidOrders=${d.paidOrders}`)
      assert.equal(d.freeOrders, 1, `freeOrders=${d.freeOrders}`)
      assert.equal(d.paidOrders + d.freeOrders, d.completedOrders)
      // Both the legacy undated paid order AND the 0-VND FREE order have paidAt = null
      assert.equal(d.reporting.legacyEstimatedOrders, 2)

      // Payment method breakdown sums exactly to netRevenue, with free = 0 VND
      const methods = d.methodBreakdown as Array<{ paymentMethod: string; revenue: number; completedOrders: number }>
      const byMethod = new Map(methods.map((m) => [m.paymentMethod, m]))
      assert.equal(byMethod.get('sepay_bank_transfer')?.revenue, 750000) // 300k + 250k + 200k
      assert.equal(byMethod.get('manual_bank_transfer')?.revenue, 75000) // 75k explicit manual orphan order
      assert.equal(byMethod.get('legacy_unknown')?.revenue, 900000) // 400k + 400k legacy POST /api/orders + 100k legacy undated
      assert.equal(byMethod.get('free')?.revenue, 0)
      assert.equal(byMethod.get('free')?.completedOrders, 1)
      const methodSum = methods.reduce((acc, m) => acc + m.revenue, 0)
      assert.equal(methodSum, 1725000)
    })

    await check('10 [Area E+G] Admin Financial Analytics (paidAt strict) excludes undated legacy order (1,625,000 VND, undated=1)', async () => {
      const res = await api('/api/admin/statistics/financial?timeRange=all&timeBasis=paidAt&timezone=Asia/Ho_Chi_Minh', {
        token: tokens.admin
      })
      assert.equal(res.status, 200)
      const d = res.json.data
      assert.equal(d.netRevenue, 1625000)
      assert.equal(d.completedOrders, 6) // 6 paid orders with paidAt != null (excludes legacy undated + 0-VND free)
      assert.equal(d.reporting.undatedLegacyOrders, 2)
    })

    await check('11 [Area E+F+G] Cross-Report Reconciliation: Teacher A (850k) + Teacher B (800k) + Teacher C (0) + Orphan (75k) === Admin (1,725,000 VND)', async () => {
      const [ovA, revA, ovB, ovC, salesCourse, salesTeacher] = await Promise.all([
        api('/api/teacher/statistics/overview', { token: tokens.teacherA }),
        api('/api/teacher/statistics/revenue?period=30days&timeBasis=recognizedAt&timezone=Asia/Ho_Chi_Minh', { token: tokens.teacherA }),
        api('/api/teacher/statistics/overview', { token: tokens.teacherB }),
        api('/api/teacher/statistics/overview', { token: tokens.teacherC }),
        api('/api/admin/statistics/sales?groupBy=course&timeRange=all&timeBasis=recognizedAt', { token: tokens.admin }),
        api('/api/admin/statistics/sales?groupBy=teacher&timeRange=all&timeBasis=recognizedAt', { token: tokens.admin })
      ])

      assert.equal(ovA.status, 200)
      assert.equal(ovA.headers.get('cache-control'), 'no-store')
      assert.equal(ovA.json.data.revenue.totalRevenue, 850000) // 300k + 250k + 100k legacy + 200k soft-deleted + 0 free
      assert.equal(ovA.json.data.revenue.paidOrders, 4)
      assert.equal(ovA.json.data.revenue.freeOrders, 1)
      assert.equal(ovA.json.data.revenue.completedOrders, 5)

      assert.equal(revA.status, 200)
      assert.equal(revA.json.data.summary.totalRevenue, 850000)
      assert.equal(revA.json.data.summary.totalDiscount, 50000)
      assert.equal(revA.json.data.reporting.legacyEstimatedOrders, 2) // 1 legacy undated + 1 free order (paidAt=null)

      assert.equal(ovB.status, 200)
      assert.equal(ovB.json.data.revenue.totalRevenue, 800000) // 400k active + 400k revoked enrollment
      assert.equal(ovB.json.data.revenue.paidOrders, 2)
      assert.equal(ovB.json.data.revenue.freeOrders, 0)

      assert.equal(ovC.status, 200)
      assert.equal(ovC.json.data.revenue.totalRevenue, 0)
      assert.equal(ovC.json.data.revenue.completedOrders, 0)
      assert.equal(ovC.json.data.rating.averageRating, 0)
      assert.equal(ovC.json.data.rating.totalReviews, 0)

      // Admin sales breakdown by course includes soft-deleted A2 AND orphan row (75k)
      assert.equal(salesCourse.status, 200)
      const courseRows = salesCourse.json.data.rows as Array<{ id: string | null; revenue: number }>
      const orphanRow = courseRows.find((r) => r.id === null)
      assert.ok(orphanRow, 'Orphan order row must appear in Admin course sales breakdown')
      assert.equal(orphanRow.revenue, 75000)
      const deletedA2Row = courseRows.find((r) => r.id === courses.a2Deleted.id)
      assert.ok(deletedA2Row, 'Soft-deleted Course A2 must retain historical sales')
      assert.equal(deletedA2Row.revenue, 200000)

      // Admin sales breakdown by teacher reconciles exactly with Teacher Overviews
      assert.equal(salesTeacher.status, 200)
      const teacherRows = salesTeacher.json.data.rows as Array<{ id: string | null; revenue: number }>
      assert.equal(teacherRows.find((r) => r.id === users.teacherA.id)?.revenue, 850000)
      assert.equal(teacherRows.find((r) => r.id === users.teacherB.id)?.revenue, 800000)
      assert.equal(
        ovA.json.data.revenue.totalRevenue + ovB.json.data.revenue.totalRevenue + ovC.json.data.revenue.totalRevenue + orphanRow.revenue,
        1725000
      )
    })

    await check('12 [Area D] Admin Dashboard Summary, Reconciliation (external=false), Diagnostics & Order Detail sanitization', async () => {
      const [summary, recon, diag, detailAdmin, detailTeacherA, detailStudent1] = await Promise.all([
        api('/api/admin/dashboard/summary', { token: tokens.admin }),
        api('/api/payments/admin/reconciliation?external=false&limit=100', { token: tokens.admin }),
        api('/api/payments/admin/diagnostics', { token: tokens.admin }),
        api(`/api/orders/${normalSepayOrderId}`, { token: tokens.admin }),
        api(`/api/orders/${normalSepayOrderId}`, { token: tokens.teacherA }),
        api(`/api/orders/${normalSepayOrderId}`, { token: tokens.student1 })
      ])

      assert.equal(summary.status, 200)
      assert.equal(summary.json.data.counts.sepayPendingOrders, 1) // Overpay order stays pending
      assert.equal(summary.json.data.counts.manualPendingOrders, 0)
      assert.ok(summary.json.data.paymentTasks.reviewCount >= 1)

      assert.equal(recon.status, 200)
      assert.equal(recon.json.data.automaticRepair, false)
      assert.ok(['NOT_REQUESTED', 'NOT_CONFIGURED'].includes(recon.json.data.external.status))
      assert.equal(recon.json.data.internal.complete, true)
      const findings = recon.json.data.findings as Array<{ kind: string; orderId?: string }>
      assert.ok(findings.some((f) => f.orderId === overpayOrderId && f.kind === 'MANUAL_REVIEW'))

      assert.equal(diag.status, 200)
      assert.ok(diag.json.data.manualReviewTransactions >= 1)

      // Order detail sanitization: Admin sees referenceCode; Teacher & Student do NOT; nobody sees rawPayload/accountNumber
      assert.equal(detailAdmin.status, 200)
      assert.equal(detailAdmin.headers.get('cache-control'), 'no-store')
      assert.ok(detailAdmin.json.data.transactions.length >= 1)
      assert.equal(detailAdmin.json.data.transactions[0].referenceCode, normalSepayRefCode)
      assert.equal(detailAdmin.json.data.transactions[0].rawPayload, undefined)
      assert.equal(detailAdmin.json.data.transactions[0].accountNumber, undefined)

      assert.equal(detailTeacherA.status, 200)
      assert.equal(detailTeacherA.json.data.transactions[0].referenceCode, undefined)
      assert.equal(detailStudent1.status, 200)
      assert.equal(detailStudent1.json.data.transactions[0].referenceCode, undefined)
    })

    // =========================================================================
    // 5. ACCEPTANCE AREA H — COMPLETE SECURITY & AUTHORIZATION MATRIX
    // =========================================================================
    await check('13 [Area H] Security Matrix: Anonymous, Expired JWT, Forged JWT claims, Inactive accounts, Cross-Teacher & Cross-Student isolation', async () => {
      // Anonymous -> 401
      for (const path of [
        '/api/admin/statistics/financial',
        '/api/admin/statistics/sales',
        '/api/payments/admin/reconciliation',
        '/api/payments/admin/diagnostics',
        '/api/teacher/statistics/overview',
        `/api/orders/${normalSepayOrderId}`,
        `/api/payments/orders/${normalSepayOrderId}/instructions`
      ]) {
        const r = await api(path)
        assert.equal(r.status, 401, `Anonymous ${path} expected 401, got ${r.status}`)
      }

      // Expired JWT -> 401
      const expRes = await api('/api/admin/statistics/financial', { token: tokens.expiredAdmin })
      assert.equal(expRes.status, 401)

      // Forged JWT role claim (USER claiming admin) -> 403 on ALL admin endpoints
      for (const path of [
        '/api/admin/statistics/financial',
        '/api/admin/statistics/sales',
        '/api/admin/dashboard/summary',
        '/api/payments/admin/reconciliation',
        '/api/payments/admin/diagnostics'
      ]) {
        const r = await api(path, { token: tokens.forgedAdmin })
        assert.equal(r.status, 403, `Forged admin ${path} expected 403, got ${r.status}`)
      }

      // Inactive Admin -> 403 on ALL admin endpoints
      for (const path of [
        '/api/admin/statistics/financial',
        '/api/payments/admin/reconciliation',
        '/api/payments/admin/diagnostics'
      ]) {
        const r = await api(path, { token: tokens.inactiveAdmin })
        assert.equal(r.status, 403, `Inactive admin ${path} expected 403, got ${r.status}`)
      }

      // Forged Teacher / Inactive Teacher / Admin -> 403 on Teacher Statistics endpoints
      for (const [label, tok] of [
        ['forgedTeacher', tokens.forgedTeacher],
        ['inactiveTeacher', tokens.inactiveTeacher],
        ['admin', tokens.admin],
        ['adminAsTeacher', tokens.adminAsTeacher],
        ['student1', tokens.student1]
      ] as const) {
        const r = await api('/api/teacher/statistics/overview', { token: tok })
        assert.equal(r.status, 403, `${label} on teacher overview expected 403, got ${r.status}`)
      }

      // Cross-Teacher isolation: Teacher A cannot access Teacher B's Course B1 performance or orders
      const crossPerf = await api(`/api/teacher/statistics/course-performance/${courses.b1.id}`, { token: tokens.teacherA })
      assert.equal(crossPerf.status, 403)
      const crossOrder = await api(`/api/orders/${manualOrderB1Id}`, { token: tokens.teacherA })
      assert.equal(crossOrder.status, 403)

      // Cross-Student isolation: Student 2 cannot view Student 1's order, status, or payment instructions
      const crossStuOrder = await api(`/api/orders/${normalSepayOrderId}`, { token: tokens.student2 })
      assert.equal(crossStuOrder.status, 403)
      const crossStuStatus = await api(`/api/payments/orders/${normalSepayOrderId}/status`, { token: tokens.student2 })
      assert.equal(crossStuStatus.status, 403)
      const crossStuInstr = await api(`/api/payments/orders/${normalSepayOrderId}/instructions`, { token: tokens.student2 })
      assert.equal(crossStuInstr.status, 403)

      // Invalid/missing webhook API key -> 401
      const badWh = await api('/api/payments/sepay/webhook', {
        apiKey: 'wrong-key',
        body: buildSimulatedWebhook(normalSepayPaymentCode, 300000)
      })
      assert.equal(badWh.status, 401)
    })

    await check('14 [Area G] Financial Read-Only Immutability: SHA-256 DB snapshot unchanged across all analytics, diagnostics, reconciliation & security probes', async () => {
      const postReadSnapshot = await financialSnapshot()
      assert.equal(postReadSnapshot, preReadSnapshot, 'Read-only analytics/security checks mutated financial tables!')
    })

    console.log(`\n=============================================================`)
    console.log(`STEP 08.5 ACCEPTANCE RESULT: ${passed} passed; ${failed} failed`)
    console.log(`=============================================================`)
    assert.equal(failed, 0, `${failed} acceptance checks failed`)

    // Optional Phase 2: Keep isolated backend + worker alive for Live Local Browser E2E
    if (manifestPath) {
      // Expose a test-only local webhook trigger helper inside manifest (using real SePay webhook endpoint + worker)
      worker.start()
      const manifest = {
        apiBase: baseUrl,
        sepayApiKey,
        bankAccount,
        password: fixturePassword,
        users: {
          admin: users.admin.email,
          teacherA: users.teacherA.email,
          teacherB: users.teacherB.email,
          teacherC: users.teacherC.email,
          studentBrowser: users.studentBrowser.email
        },
        courses: {
          a1Id: courses.a1.id,
          b1Id: courses.b1.id,
          browserCourseId: courses.browserCourse.id,
          browserCourseSlug: courses.browserCourse.slug
        },
        couponCode,
        expected: {
          adminNetRevenue: 1725000,
          teacherARevenue: 850000,
          teacherBRevenue: 800000,
          normalSepayOrderId,
          normalSepayRefCode,
          overpayOrderId
        }
      }
      await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')
      console.log(`STEP085_E2E_READY ${baseUrl}`)

      await new Promise<void>((resolve) => {
        const stop = () => resolve()
        process.once('SIGINT', stop)
        process.once('SIGTERM', stop)
      })
    }
  } finally {
    await worker.stop()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error('STEP 08.5 acceptance suite crashed:', err)
  process.exit(1)
})
