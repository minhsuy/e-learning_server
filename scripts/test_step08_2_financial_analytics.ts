import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import http from 'node:http'
import jwt from 'jsonwebtoken'
import {
  CourseStatus,
  ECouponType,
  EEnrollmentStatus,
  EOrderStatus,
  EPaymentMethod,
  EPaymentTransactionStatus,
  EPaymentWebhookStatus,
  Prisma,
  UserRole,
  UserStatus
} from '@prisma/client'
import { prisma } from '../src/config/prisma'
import { createApp } from '../src/app'
import {
  formatDateInTimezone,
  parseDateStringToUtc,
  resolveAnalyticsDateRange,
  zeroFillTimeline
} from '../src/utils/dateAnalytics'

let passed = 0
let failed = 0
let base = ''

const test = async (name: string, fn: () => Promise<void>) => {
  try {
    await fn()
    passed++
    console.log(`PASS ${name}`)
  } catch (error: unknown) {
    failed++
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

const signToken = (userId: string, role: string) =>
  jwt.sign({ userId, role }, process.env.JWT_SECRECT_ACCESS_TOKEN as string, { expiresIn: '1h' })

const httpGet = async (path: string, token?: string) => {
  const headers: Record<string, string> = {}
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(`${base}${path}`, { method: 'GET', headers })
  const text = await res.text()
  let body: any = null
  try {
    body = JSON.parse(text)
  } catch {
    body = text
  }
  return { status: res.status, headers: res.headers, body }
}

const takeFinancialSnapshotHash = async () => {
  const [orders, txs, webhooks, enrollments, coupons, courses] = await Promise.all([
    prisma.order.findMany({ orderBy: { id: 'asc' } }),
    prisma.paymentTransaction.findMany({ orderBy: { id: 'asc' } }),
    prisma.paymentWebhookEvent.findMany({ orderBy: { id: 'asc' } }),
    prisma.enrollment.findMany({ orderBy: { id: 'asc' } }),
    prisma.coupon.findMany({ orderBy: { id: 'asc' } }),
    prisma.course.findMany({ select: { id: true, sold: true, isDestroyed: true }, orderBy: { id: 'asc' } })
  ])
  const serialized = JSON.stringify(
    { orders, txs, webhooks, enrollments, coupons, courses },
    (_k, v) => (typeof v === 'bigint' ? v.toString() : v)
  )
  return {
    hash: createHash('sha256').update(serialized).digest('hex'),
    counts: {
      orders: orders.length,
      txs: txs.length,
      webhooks: webhooks.length,
      enrollments: enrollments.length,
      coupons: coupons.length,
      courses: courses.length
    }
  }
}

async function main() {
  // Strictly enforce isolated local test database (NEVER mutate dev 'tmdemy')
  const db = new URL(process.env.DATABASE_URL ?? '')
  assert.notEqual(db.pathname, '/tmdemy', 'Refusing to run STEP 08.2 fixture suite against development database')
  assert(['localhost', '127.0.0.1', '[::1]'].includes(db.hostname), 'Isolated test DB must be local')
  assert(/^\/tmdemy_step(072|082)_test_[a-f0-9]{12}$/.test(db.pathname), `Unexpected test DB name: ${db.pathname}`)

  const app = createApp()
  const server = http.createServer(app)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  assert(addr && typeof addr === 'object')
  base = `http://127.0.0.1:${addr.port}`

  console.log(`\n=============================================================`)
  console.log(`STEP 08.2 ISOLATED FINANCIAL ANALYTICS & HTTP RBAC SUITE`)
  console.log(`Database: ${db.pathname} | Server: ${base}`)
  console.log(`=============================================================\n`)

  try {
    // --------------------------------------------------------
    // ACTORS SETUP
    // --------------------------------------------------------
    const adminId = randomUUID()
    const inactiveAdminId = randomUUID()
    const teacherAId = randomUUID()
    const teacherBId = randomUUID()
    const teacherEmptyId = randomUUID()
    const inactiveTeacherId = randomUUID()
    const student1Id = randomUUID()
    const student2Id = randomUUID()

    await prisma.user.createMany({
      data: [
        { id: adminId, role: UserRole.ADMIN, status: UserStatus.ACTIVE, email: `admin@step082.test`, username: 'AdminReal', password: 'x' },
        { id: inactiveAdminId, role: UserRole.ADMIN, status: UserStatus.INACTIVE, email: `inact-admin@step082.test`, username: 'AdminInactive', password: 'x' },
        { id: teacherAId, role: UserRole.TEACHER, status: UserStatus.ACTIVE, email: `ta@step082.test`, username: 'TeacherA', password: 'x' },
        { id: teacherBId, role: UserRole.TEACHER, status: UserStatus.ACTIVE, email: `tb@step082.test`, username: 'TeacherB', password: 'x' },
        { id: teacherEmptyId, role: UserRole.TEACHER, status: UserStatus.ACTIVE, email: `te@step082.test`, username: 'TeacherEmpty', password: 'x' },
        { id: inactiveTeacherId, role: UserRole.TEACHER, status: UserStatus.INACTIVE, email: `inact-t@step082.test`, username: 'TeacherInactive', password: 'x' },
        { id: student1Id, role: UserRole.USER, status: UserStatus.ACTIVE, email: `s1@step082.test`, username: 'StudentOne', password: 'x' },
        { id: student2Id, role: UserRole.USER, status: UserStatus.ACTIVE, email: `s2@step082.test`, username: 'StudentTwo', password: 'x' }
      ]
    })

    const adminToken = signToken(adminId, 'admin')
    const inactiveAdminToken = signToken(inactiveAdminId, 'admin')
    const forgedAdminToken = signToken(student1Id, 'admin')
    const teacherAToken = signToken(teacherAId, 'teacher')
    const teacherBToken = signToken(teacherBId, 'teacher')
    const teacherEmptyToken = signToken(teacherEmptyId, 'teacher')
    const inactiveTeacherToken = signToken(inactiveTeacherId, 'teacher')
    const forgedTeacherToken = signToken(student1Id, 'teacher')
    const student1Token = signToken(student1Id, 'user')
    const student2Token = signToken(student2Id, 'user')

    // --------------------------------------------------------
    // COURSES SETUP (Including >100 courses for Teacher B, soft-deleted for Teacher A)
    // --------------------------------------------------------
    const courseA1 = randomUUID() // Approved, Teacher A
    const courseADestroyed = randomUUID() // Soft-deleted, Teacher A
    const courseB1 = randomUUID() // Approved, Teacher B

    await prisma.course.createMany({
      data: [
        { id: courseA1, title: 'Course A1 TypeScript', slug: 'course-a1-ts', price: new Prisma.Decimal(300000), status: CourseStatus.APPROVED, authorId: teacherAId, sold: 5 },
        { id: courseADestroyed, title: 'Course A Soft Deleted', slug: 'course-a-del', price: new Prisma.Decimal(150000), status: CourseStatus.APPROVED, authorId: teacherAId, isDestroyed: true, sold: 1 },
        { id: courseB1, title: 'Course B1 Scale Master', slug: 'course-b1-scale', price: new Prisma.Decimal(400000), status: CourseStatus.APPROVED, authorId: teacherBId, sold: 1 }
      ]
    })

    // Create 104 additional courses for Teacher B (total 105 courses > 100 cap test!)
    const extraBCourses = Array.from({ length: 104 }, (_, idx) => ({
      id: randomUUID(),
      title: `Scale Course B-${String(idx + 2).padStart(3, '0')}`,
      slug: `scale-course-b-${idx + 2}`,
      price: new Prisma.Decimal(100000),
      status: idx % 3 === 0 ? CourseStatus.APPROVED : idx % 3 === 1 ? CourseStatus.PENDING : CourseStatus.REJECTED,
      authorId: teacherBId
    }))
    await prisma.course.createMany({ data: extraBCourses })
    const lastCourseB = extraBCourses[extraBCourses.length - 1].id

    // Coupon fixture
    const couponId = randomUUID()
    await prisma.coupon.create({
      data: { id: couponId, code: 'SAVE50K', title: 'Save 50k', type: ECouponType.NUMBER, value: new Prisma.Decimal(50000), active: true, used: 2 }
    })

    // --------------------------------------------------------
    // ALL 15 REVENUE ACCURACY SCENARIOS (EXACT MONETARY FIXTURES)
    // --------------------------------------------------------
    // Timestamps carefully chosen to test VN (+07:00) vs UTC boundaries:
    // T_MIDNIGHT_VN = 2026-11-17T17:00:00Z -> 2026-11-18 00:00:00 VN (2026-11-17 UTC)
    // T_BEFORE_MID_VN = 2026-11-17T16:59:59Z -> 2026-11-17 23:59:59 VN
    // T_MONTH_BOUNDARY = 2026-01-31T17:30:00Z -> 2026-02-01 00:30:00 VN (2026-01 UTC)
    // T_YEAR_BOUNDARY = 2025-12-31T17:30:00Z -> 2026-01-01 00:30:00 VN (2025-12 UTC)
    const T_MIDNIGHT_VN = new Date('2026-11-17T17:00:00.000Z')
    const T_BEFORE_MID_VN = new Date('2026-11-17T16:59:59.000Z')
    const T_MONTH_BOUNDARY = new Date('2026-01-31T17:30:00.000Z')
    const T_YEAR_BOUNDARY = new Date('2025-12-31T17:30:00.000Z')
    const T_CREATED_EARLY = new Date('2026-11-10T10:00:00.000Z')
    const T_PAID_LATER = new Date('2026-11-18T05:00:00.000Z')

    // Case 1: Completed SePay Order (Teacher A, Course A1) -> total 300,000, created Nov 10, paid Nov 18 (tests createdAt vs paidAt!)
    const o1SepayId = randomUUID()
    // Case 2: Completed Manual Order (Teacher A, Course A1) -> total 200,000, at Vietnam midnight (Nov 18 VN, Nov 17 UTC)
    const o2ManualId = randomUUID()
    // Case 3: Free Order (Teacher A, Course A1) -> total 0, paymentMethod FREE
    const o3FreeId = randomUUID()
    // Case 4: Pending Manual Order (excluded) -> total 500,000
    const o4PendingManualId = randomUUID()
    // Case 5: Rejected Order (excluded) -> total 400,000
    const o5RejectedId = randomUUID()
    // Case 6: Expired Unpaid SePay Order (excluded) -> PENDING, expiresAt in past
    const o6ExpiredSepayId = randomUUID()
    // Case 7: Coupon-discounted SePay Order (Teacher A, Course A1) -> amount 300,000, discount 50,000, total 250,000 (Month boundary: Feb 1 VN / Jan 31 UTC)
    const o7CouponId = randomUUID()
    // Case 8: Zero-total Coupon Order (Teacher A, Course A1) -> amount 300,000, discount 300,000, total 0 (FREE)
    const o8ZeroCouponId = randomUUID()
    // Case 12 + 13: Legacy null paymentMethod & null paidAt (Teacher A, Course A1) -> total 120,000, created Nov 17 23:59:59 VN
    const o12LegacyId = randomUUID()
    // Case 14: Completed SePay Order whose Enrollment was later REVOKED (CANCELED) -> total 180,000 (Year boundary: Jan 1 2026 VN / Dec 31 2025 UTC)
    const o14RevokedId = randomUUID()
    // Case 15: Completed Order on Soft-Deleted Course (Teacher A, courseADestroyed) -> total 150,000
    const o15DeletedCourseId = randomUUID()
    // Extra: Completed Order on Teacher B's 105th course (>100 courses test!) -> total 100,000
    const o16TeacherBScaleId = randomUUID()
    // Extra: Orphan completed order (courseId = null) -> total 90,000 (Admin only, must not crash breakdown!)
    const o17OrphanId = randomUUID()

    await prisma.order.createMany({
      data: [
        { id: o1SepayId, code: 'O1-SEPAY', userId: student1Id, courseId: courseA1, amount: new Prisma.Decimal(300000), discount: new Prisma.Decimal(0), total: new Prisma.Decimal(300000), status: EOrderStatus.COMPLETED, paymentMethod: EPaymentMethod.SEPAY_BANK_TRANSFER, paymentCode: 'TM082O1', createdAt: T_CREATED_EARLY, paidAt: T_PAID_LATER },
        { id: o2ManualId, code: 'O2-MANUAL', userId: student2Id, courseId: courseA1, amount: new Prisma.Decimal(200000), discount: new Prisma.Decimal(0), total: new Prisma.Decimal(200000), status: EOrderStatus.COMPLETED, paymentMethod: EPaymentMethod.MANUAL_BANK_TRANSFER, createdAt: T_MIDNIGHT_VN, paidAt: T_MIDNIGHT_VN },
        { id: o3FreeId, code: 'O3-FREE', userId: student1Id, courseId: courseA1, amount: new Prisma.Decimal(0), discount: new Prisma.Decimal(0), total: new Prisma.Decimal(0), status: EOrderStatus.COMPLETED, paymentMethod: EPaymentMethod.FREE, createdAt: T_MIDNIGHT_VN, paidAt: T_MIDNIGHT_VN },
        { id: o4PendingManualId, code: 'O4-PEND-MAN', userId: student1Id, courseId: courseA1, amount: new Prisma.Decimal(500000), discount: new Prisma.Decimal(0), total: new Prisma.Decimal(500000), status: EOrderStatus.PENDING, paymentMethod: EPaymentMethod.MANUAL_BANK_TRANSFER, createdAt: T_MIDNIGHT_VN },
        { id: o5RejectedId, code: 'O5-REJ', userId: student1Id, courseId: courseA1, amount: new Prisma.Decimal(400000), discount: new Prisma.Decimal(0), total: new Prisma.Decimal(400000), status: EOrderStatus.REJECTED, paymentMethod: EPaymentMethod.MANUAL_BANK_TRANSFER, createdAt: T_MIDNIGHT_VN },
        { id: o6ExpiredSepayId, code: 'O6-EXP-SEPAY', userId: student2Id, courseId: courseA1, amount: new Prisma.Decimal(300000), discount: new Prisma.Decimal(0), total: new Prisma.Decimal(300000), status: EOrderStatus.PENDING, paymentMethod: EPaymentMethod.SEPAY_BANK_TRANSFER, paymentCode: 'TM082EXP', expiresAt: new Date('2026-01-01T00:00:00.000Z'), createdAt: T_MIDNIGHT_VN },
        { id: o7CouponId, code: 'O7-COUPON', userId: student1Id, courseId: courseA1, couponId, amount: new Prisma.Decimal(300000), discount: new Prisma.Decimal(50000), total: new Prisma.Decimal(250000), status: EOrderStatus.COMPLETED, paymentMethod: EPaymentMethod.SEPAY_BANK_TRANSFER, paymentCode: 'TM082O7', createdAt: T_MONTH_BOUNDARY, paidAt: T_MONTH_BOUNDARY },
        { id: o8ZeroCouponId, code: 'O8-ZERO-CPN', userId: student2Id, courseId: courseA1, couponId, amount: new Prisma.Decimal(300000), discount: new Prisma.Decimal(300000), total: new Prisma.Decimal(0), status: EOrderStatus.COMPLETED, paymentMethod: EPaymentMethod.FREE, createdAt: T_MONTH_BOUNDARY, paidAt: T_MONTH_BOUNDARY },
        { id: o12LegacyId, code: 'O12-LEGACY', userId: student1Id, courseId: courseA1, amount: new Prisma.Decimal(120000), discount: new Prisma.Decimal(0), total: new Prisma.Decimal(120000), status: EOrderStatus.COMPLETED, paymentMethod: null, createdAt: T_BEFORE_MID_VN, paidAt: null },
        { id: o14RevokedId, code: 'O14-REVOKED', userId: student2Id, courseId: courseA1, amount: new Prisma.Decimal(180000), discount: new Prisma.Decimal(0), total: new Prisma.Decimal(180000), status: EOrderStatus.COMPLETED, paymentMethod: EPaymentMethod.SEPAY_BANK_TRANSFER, paymentCode: 'TM082O14', createdAt: T_YEAR_BOUNDARY, paidAt: T_YEAR_BOUNDARY },
        { id: o15DeletedCourseId, code: 'O15-DEL-CRS', userId: student1Id, courseId: courseADestroyed, amount: new Prisma.Decimal(150000), discount: new Prisma.Decimal(0), total: new Prisma.Decimal(150000), status: EOrderStatus.COMPLETED, paymentMethod: EPaymentMethod.SEPAY_BANK_TRANSFER, paymentCode: 'TM082O15', createdAt: T_PAID_LATER, paidAt: T_PAID_LATER },
        { id: o16TeacherBScaleId, code: 'O16-TB-105', userId: student1Id, courseId: lastCourseB, amount: new Prisma.Decimal(100000), discount: new Prisma.Decimal(0), total: new Prisma.Decimal(100000), status: EOrderStatus.COMPLETED, paymentMethod: EPaymentMethod.SEPAY_BANK_TRANSFER, paymentCode: 'TM082O16', createdAt: T_PAID_LATER, paidAt: T_PAID_LATER },
        { id: o17OrphanId, code: 'O17-ORPHAN', userId: student1Id, courseId: null, amount: new Prisma.Decimal(90000), discount: new Prisma.Decimal(0), total: new Prisma.Decimal(90000), status: EOrderStatus.COMPLETED, paymentMethod: null, createdAt: T_BEFORE_MID_VN, paidAt: null }
      ]
    })

    // Case 9, 10, 11: Multiple transactions & duplicate/failed webhook events on O1!
    // 1 SUCCESS tx (300,000) + 1 overpayment/manual-review tx (999,999) + 1 unlinked review tx (50,000)
    await prisma.paymentTransaction.createMany({
      data: [
        { id: randomUUID(), sepayTransactionId: BigInt(900001), orderId: o1SepayId, gateway: 'MBBank', accountNumber: 'SECRET-ACC-111', transferType: 'in', transferAmount: new Prisma.Decimal(300000), paymentCode: 'TM082O1', content: 'TM082O1', referenceCode: 'FT-ADMIN-ONLY-001', status: EPaymentTransactionStatus.SUCCESS, rawPayload: { secretKey: 'must-never-leak' } },
        { id: randomUUID(), sepayTransactionId: BigInt(900002), orderId: o1SepayId, gateway: 'MBBank', accountNumber: 'SECRET-ACC-111', transferType: 'in', transferAmount: new Prisma.Decimal(999999), paymentCode: 'TM082O1', content: 'TM082O1 OVERPAY', referenceCode: 'FT-OVERPAY-002', status: EPaymentTransactionStatus.PENDING_MANUAL_REVIEW, rawPayload: { secretKey: 'must-never-leak-2' } },
        { id: randomUUID(), sepayTransactionId: BigInt(900003), orderId: null, gateway: 'MBBank', accountNumber: 'SECRET-ACC-111', transferType: 'in', transferAmount: new Prisma.Decimal(50000), paymentCode: null, content: 'UNMATCHED', referenceCode: 'FT-UNMATCH-003', status: EPaymentTransactionStatus.PENDING_MANUAL_REVIEW, rawPayload: { secretKey: 'must-never-leak-3' } }
      ]
    })

    // Duplicate/failed webhooks (must NOT inflate revenue; FAILED must appear in paymentTasks.retryExhaustedCount)
    await prisma.paymentWebhookEvent.createMany({
      data: [
        { id: randomUUID(), providerTransactionId: BigInt(900001), payload: { id: 900001 }, status: EPaymentWebhookStatus.PROCESSED },
        { id: randomUUID(), providerTransactionId: BigInt(900002), payload: { id: 900002 }, status: EPaymentWebhookStatus.PROCESSED },
        { id: randomUUID(), providerTransactionId: BigInt(900009), payload: { id: 900009 }, status: EPaymentWebhookStatus.FAILED, attemptCount: 5, lastError: 'Simulated failure' }
      ]
    })

    // Case 14: Revoked enrollment (CANCELED) for student2 on courseA1 -> order O14 revenue must stay!
    await prisma.enrollment.create({
      data: { id: randomUUID(), userId: student2Id, courseId: courseA1, status: EEnrollmentStatus.CANCELED, progress: 40 }
    })

    // Exact expected financial math across ALL 10 completed orders:
    // Completed paid orders (8):
    //   O1 (300k) + O2 (200k) + O7 (250k) + O12 (120k) + O14 (180k) + O15 (150k) + O16 (100k) + O17 (90k) = 1,390,000 VND
    // Completed free orders (2): O3 (0) + O8 (0) = 0 VND
    // Total completedOrders = 10 (paidOrders = 8, freeOrders = 2)
    // Total orders = 13 (10 completed, 2 pending [1 manual, 1 sepay], 1 rejected)
    // Total grossRevenue (SUM(amount) for completed) = 300k+200k+0+300k+300k+120k+180k+150k+100k+90k = 1,740,000 VND
    // Total discount (completed) = 50k (O7) + 300k (O8) = 350,000 VND
    // Teacher A total revenue = O1(300k)+O2(200k)+O3(0)+O7(250k)+O8(0)+O12(120k)+O14(180k)+O15(150k) = 1,200,000 VND (6 paid, 2 free, 8 completed)
    // Teacher B total revenue = O16(100k) = 100,000 VND (1 paid, 0 free, 1 completed)
    // Orphan revenue = O17(90k) -> 1,200,000 + 100,000 + 90,000 = 1,390,000 VND EXACT!

    // Take exact pre-analytics snapshot for Section 14 immutability verification!
    const snapshotBefore = await takeFinancialSnapshotHash()

    // --------------------------------------------------------
    // SECTION 1: EXACT REVENUE ACCURACY (ALL 15 CASES VIA HTTP)
    // --------------------------------------------------------
    await test('1.1 Admin Financial Stats: Exact All-Time Totals & Zero Inflation from Duplicates/Overpay/Pending/Rejected', async () => {
      const res = await httpGet('/api/admin/statistics/financial?timeRange=all', adminToken)
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      const d = res.body.data
      assert.equal(d.netRevenue, 1390000, `Expected netRevenue 1390000, got ${d.netRevenue}`)
      assert.equal(d.grossRevenue, 1740000, `Expected grossRevenue 1740000, got ${d.grossRevenue}`)
      assert.equal(d.totalDiscount, 350000, `Expected totalDiscount 350000, got ${d.totalDiscount}`)
      assert.equal(d.totalOrders, 13)
      assert.equal(d.completedOrders, 10)
      assert.equal(d.paidOrders, 8)
      assert.equal(d.freeOrders, 2)
      assert.equal(d.pendingOrders, 2)
      assert.equal(d.rejectedOrders, 1)
      assert.equal(d.averageOrderValue, 139000)

      // Verify exact payment method breakdown (NO mislabeling of null as SePay!)
      const byMethod = new Map<string, { completedOrders: number; revenue: number }>(
        d.methodBreakdown.map((m: any) => [m.paymentMethod, { completedOrders: m.completedOrders, revenue: m.revenue }])
      )
      assert.deepEqual(byMethod.get('sepay_bank_transfer'), { completedOrders: 5, revenue: 980000 }) // O1(300)+O7(250)+O14(180)+O15(150)+O16(100)
      assert.deepEqual(byMethod.get('manual_bank_transfer'), { completedOrders: 1, revenue: 200000 }) // O2(200)
      assert.deepEqual(byMethod.get('free'), { completedOrders: 2, revenue: 0 }) // O3(0)+O8(0)
      assert.deepEqual(byMethod.get('legacy_unknown'), { completedOrders: 2, revenue: 210000 }) // O12(120)+O17(90)
    })

    await test('1.2 Admin Financial Stats: Payment Method Filter Exact Isolation', async () => {
      const sepayRes = await httpGet('/api/admin/statistics/financial?timeRange=all&paymentMethod=sepay_bank_transfer', adminToken)
      assert.equal(sepayRes.status, 200)
      assert.equal(sepayRes.body.data.netRevenue, 980000)
      assert.equal(sepayRes.body.data.completedOrders, 5)

      const legacyRes = await httpGet('/api/admin/statistics/financial?timeRange=all&paymentMethod=legacy_unknown', adminToken)
      assert.equal(legacyRes.status, 200)
      assert.equal(legacyRes.body.data.netRevenue, 210000)
      assert.equal(legacyRes.body.data.completedOrders, 2)

      const freeRes = await httpGet('/api/admin/statistics/financial?timeRange=all&paymentMethod=free', adminToken)
      assert.equal(freeRes.status, 200)
      assert.equal(freeRes.body.data.netRevenue, 0)
      assert.equal(freeRes.body.data.completedOrders, 2)
    })

    await test('1.3 Admin Dashboard Summary: Split Manual vs SePay Pending, Review & Failed Webhook Counts', async () => {
      const res = await httpGet('/api/admin/dashboard/summary', adminToken)
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      const d = res.body.data
      assert.equal(d.financials.totalRevenue, 1390000)
      assert.equal(d.counts.pendingOrders, 2)
      assert.equal(d.counts.manualPendingOrders, 1)
      assert.equal(d.counts.sepayPendingOrders, 1)
      assert.equal(d.paymentTasks.reviewCount, 2) // tx 900002 + tx 900003
      assert.equal(d.paymentTasks.retryExhaustedCount, 1) // webhook 900009 FAILED
      const fulfillTask = d.pendingTasks.find((t: any) => t.type === 'order_fulfillment')
      assert.equal(fulfillTask.count, 1) // Only manual pending, NOT SePay pending
    })

    await test('1.4 Admin Coupon Stats: Verified Discount Total', async () => {
      const res = await httpGet('/api/coupons/admin/statistics', adminToken)
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      assert.equal(res.body.data.totalDiscountAmount, 350000) // O7(50k) + O8(300k)
      assert.equal(res.body.data.totalUsageCount, 2)
    })

    // --------------------------------------------------------
    // SECTION 2: TIME BASIS, TIMEZONE & BOUNDARY GROUPING
    // --------------------------------------------------------
    await test('2.1 Time Basis: createdAt vs recognizedAt vs strict paidAt Reconciliation', async () => {
      // O1 was created 2026-11-10, paid 2026-11-18.
      // Querying Nov 18 VN only (2026-11-18 to 2026-11-18):
      // Under createdAt: O2 (200k, Nov 18 00:00 VN) + O3 (0) + O15 (150k, Nov 18 12:00 VN) + O16 (100k) = 450,000 (4 orders)
      const createdRes = await httpGet('/api/admin/statistics/financial?timeRange=custom&startDate=2026-11-18&endDate=2026-11-18&timeBasis=createdAt&timezone=Asia/Ho_Chi_Minh', adminToken)
      assert.equal(createdRes.status, 200)
      assert.equal(createdRes.body.data.netRevenue, 450000)
      assert.equal(createdRes.body.data.completedOrders, 4)

      // Under recognizedAt: ALSO includes O1 (300k, paid Nov 18 12:00 VN)! Total = 750,000 (5 orders)
      const recRes = await httpGet('/api/admin/statistics/financial?timeRange=custom&startDate=2026-11-18&endDate=2026-11-18&timeBasis=recognizedAt&timezone=Asia/Ho_Chi_Minh', adminToken)
      assert.equal(recRes.status, 200)
      assert.equal(recRes.body.data.netRevenue, 750000)
      assert.equal(recRes.body.data.completedOrders, 5)
      assert.equal(recRes.body.data.reporting.legacyEstimatedOrders, 0)

      // All-time strict paidAt vs recognizedAt reconciliation:
      // 2 legacy orders (O12=120k, O17=90k) have paidAt = null -> total 210,000 undated
      const paidAll = await httpGet('/api/admin/statistics/financial?timeRange=all&timeBasis=paidAt', adminToken)
      assert.equal(paidAll.status, 200)
      assert.equal(paidAll.body.data.completedOrders, 8) // 10 - 2 undated
      assert.equal(paidAll.body.data.netRevenue, 1180000) // 1,390,000 - 210,000
      assert.equal(paidAll.body.data.reporting.undatedLegacyOrders, 2)

      const recAll = await httpGet('/api/admin/statistics/financial?timeRange=all&timeBasis=recognizedAt', adminToken)
      assert.equal(recAll.status, 200)
      assert.equal(recAll.body.data.completedOrders, 10)
      assert.equal(recAll.body.data.netRevenue, 1390000)
      assert.equal(recAll.body.data.reporting.legacyEstimatedOrders, 2)
    })

    await test('2.2 Timezone Midnight, Month & Year Boundaries (Asia/Ho_Chi_Minh vs UTC)', async () => {
      // O2 is at 2026-11-17T17:00:00Z => 2026-11-18 in VN, 2026-11-17 in UTC!
      // O12 & O17 are at 2026-11-17T16:59:59Z => 2026-11-17 in both VN and UTC!
      const vnNov17 = await httpGet('/api/admin/statistics/financial?timeRange=custom&startDate=2026-11-17&endDate=2026-11-17&timezone=Asia/Ho_Chi_Minh', adminToken)
      assert.equal(vnNov17.body.data.netRevenue, 210000) // O12(120k) + O17(90k) only!

      const utcNov17 = await httpGet('/api/admin/statistics/financial?timeRange=custom&startDate=2026-11-17&endDate=2026-11-17&timezone=UTC', adminToken)
      assert.equal(utcNov17.body.data.netRevenue, 410000) // O12(120k) + O17(90k) + O2(200k)!

      // Month boundary: O7 (250k) at 2026-01-31T17:30:00Z => 2026-02 in VN, 2026-01 in UTC!
      const vnMonths = await httpGet('/api/admin/statistics/financial?timeRange=custom&startDate=2025-12-01&endDate=2026-02-28&granularity=month&timezone=Asia/Ho_Chi_Minh', adminToken)
      const vnMap = new Map(vnMonths.body.data.revenueTimeline.map((p: any) => [p.date, p.revenue]))
      assert.equal(vnMap.get('2025-12'), 0)
      assert.equal(vnMap.get('2026-01'), 180000) // O14 (Year boundary: 2025-12-31T17:30Z -> 2026-01 VN!)
      assert.equal(vnMap.get('2026-02'), 250000) // O7 (Month boundary: 2026-01-31T17:30Z -> 2026-02 VN!)

      const utcMonths = await httpGet('/api/admin/statistics/financial?timeRange=custom&startDate=2025-12-01&endDate=2026-02-28&granularity=month&timezone=UTC', adminToken)
      const utcMap = new Map(utcMonths.body.data.revenueTimeline.map((p: any) => [p.date, p.revenue]))
      assert.equal(utcMap.get('2025-12'), 180000) // O14 in 2025-12 UTC
      assert.equal(utcMap.get('2026-01'), 250000) // O7 in 2026-01 UTC
      assert.equal(utcMap.get('2026-02'), 0) // Zero-filled!
    })

    await test('2.3 Zero-Filled Timeline, Exact ISO End Timestamp & Date Validation (400 Errors)', async () => {
      // Zero-filled 5 days
      const rangeRes = await httpGet('/api/admin/statistics/financial?timeRange=custom&startDate=2026-11-15&endDate=2026-11-19&granularity=day&timezone=Asia/Ho_Chi_Minh', adminToken)
      assert.equal(rangeRes.status, 200)
      assert.equal(rangeRes.body.data.revenueTimeline.length, 5)
      assert.equal(rangeRes.body.data.revenueTimeline[0].date, '2026-11-15')
      assert.equal(rangeRes.body.data.revenueTimeline[0].revenue, 0)

      // Exact ISO end timestamp does NOT expand by +1 day (stops before T_MIDNIGHT_VN 17:00:00Z)
      const isoRes = await httpGet('/api/admin/statistics/financial?timeRange=custom&startDate=2026-11-17T00:00:00.000Z&endDate=2026-11-17T17:00:00.000Z', adminToken)
      assert.equal(isoRes.status, 200)
      assert.equal(isoRes.body.data.netRevenue, 210000) // Includes 16:59:59Z, excludes 17:00:00Z!

      // Invalid calendar date (Feb 31) -> 400
      const badDate = await httpGet('/api/admin/statistics/financial?timeRange=custom&startDate=2026-02-31&endDate=2026-03-05', adminToken)
      assert.equal(badDate.status, 400)

      // Reversed range -> 400
      const revDate = await httpGet('/api/admin/statistics/financial?timeRange=custom&startDate=2026-11-20&endDate=2026-11-10', adminToken)
      assert.equal(revDate.status, 400)

      // Excessive range (> 5 years) -> 400
      const hugeDate = await httpGet('/api/admin/statistics/financial?timeRange=custom&startDate=2015-01-01&endDate=2026-11-18', adminToken)
      assert.equal(hugeDate.status, 400)
    })

    // --------------------------------------------------------
    // SECTION 3: ADMIN SALES BREAKDOWN (COURSE & TEACHER + ORPHAN COUNT)
    // --------------------------------------------------------
    await test('3.1 Admin Sales Breakdown: By Course (Orphan Count Exact) & By Teacher', async () => {
      const byCourse = await httpGet('/api/admin/statistics/sales?groupBy=course&timeRange=all&limit=10', adminToken)
      assert.equal(byCourse.status, 200)
      assert.equal(byCourse.headers.get('cache-control'), 'no-store')
      // 4 distinct groups: Course A1 (1,050,000), Course A Deleted (150,000), Scale Course B-105 (100,000), Orphan NULL (90,000)
      assert.equal(byCourse.body.data.pagination.total, 4)
      assert.equal(byCourse.body.data.rows.length, 4)
      assert.equal(byCourse.body.data.rows[0].id, courseA1)
      assert.equal(byCourse.body.data.rows[0].revenue, 1050000)
      assert.equal(byCourse.body.data.rows[1].id, courseADestroyed)
      assert.equal(byCourse.body.data.rows[1].revenue, 150000)
      assert.equal(byCourse.body.data.rows[2].id, lastCourseB)
      assert.equal(byCourse.body.data.rows[2].revenue, 100000)
      assert.equal(byCourse.body.data.rows[3].id, null)
      assert.equal(byCourse.body.data.rows[3].revenue, 90000)

      const byTeacher = await httpGet('/api/admin/statistics/sales?groupBy=teacher&timeRange=all&limit=10', adminToken)
      assert.equal(byTeacher.status, 200)
      assert.equal(byTeacher.body.data.pagination.total, 2)
      assert.equal(byTeacher.body.data.rows[0].id, teacherAId)
      assert.equal(byTeacher.body.data.rows[0].revenue, 1200000)
      assert.equal(byTeacher.body.data.rows[0].courseCount, 2)
      assert.equal(byTeacher.body.data.rows[1].id, teacherBId)
      assert.equal(byTeacher.body.data.rows[1].revenue, 100000)
    })

    // --------------------------------------------------------
    // SECTION 4: ALL 6 TEACHER ANALYTICS + >100 COURSES SCALE + EMPTY DATASET
    // --------------------------------------------------------
    await test('4.1 Teacher A Analytics: Exact Revenue (Retains Soft-Deleted & Revoked) + Method Breakdown', async () => {
      const ov = await httpGet('/api/teacher/statistics/overview', teacherAToken)
      assert.equal(ov.status, 200)
      assert.equal(ov.headers.get('cache-control'), 'no-store')
      assert.equal(ov.body.data.revenue.totalRevenue, 1200000)
      assert.equal(ov.body.data.revenue.completedOrders, 8)
      assert.equal(ov.body.data.revenue.paidOrders, 6)
      assert.equal(ov.body.data.revenue.freeOrders, 2)

      // Teacher revenue with recognizedAt across 2026-01-01..2026-11-30
      const rev = await httpGet('/api/teacher/statistics/revenue?period=custom&startDate=2026-01-01&endDate=2026-11-30&timeBasis=recognizedAt&timezone=Asia/Ho_Chi_Minh', teacherAToken)
      assert.equal(rev.status, 200)
      assert.equal(rev.body.data.summary.totalRevenue, 1200000)
      assert.equal(rev.body.data.summary.paidOrders, 6)
      assert.equal(rev.body.data.summary.freeOrders, 2)
      assert.equal(rev.body.data.reporting.legacyEstimatedOrders, 1) // O12
      assert.ok(Array.isArray(rev.body.data.methodBreakdown))
      assert.ok(rev.body.data.methodBreakdown.some((m: any) => m.paymentMethod === 'sepay_bank_transfer' && m.revenue === 880000))
      assert.ok(rev.body.data.methodBreakdown.some((m: any) => m.paymentMethod === 'legacy_unknown' && m.revenue === 120000))

      // Teacher can query historical revenue of their own soft-deleted course!
      const delCourseRev = await httpGet(`/api/teacher/statistics/revenue?period=custom&startDate=2026-11-01&endDate=2026-11-30&courseId=${courseADestroyed}`, teacherAToken)
      assert.equal(delCourseRev.status, 200)
      assert.equal(delCourseRev.body.data.summary.totalRevenue, 150000)

      // Enrollments, learning, course-performance
      const enr = await httpGet('/api/teacher/statistics/enrollments?period=30days', teacherAToken)
      assert.equal(enr.status, 200)
      assert.equal(enr.body.data.summary.canceledCount, 1)

      const lrn = await httpGet('/api/teacher/statistics/learning', teacherAToken)
      assert.equal(lrn.status, 200)

      const perf = await httpGet(`/api/teacher/statistics/course-performance/${courseA1}`, teacherAToken)
      assert.equal(perf.status, 200)
      assert.equal(perf.body.data.overview.revenue.totalRevenue, 1050000)
      assert.equal(perf.body.data.overview.revenue.paidOrders, 5)
      assert.equal(perf.body.data.overview.revenue.freeOrders, 2)
    })

    await test('4.2 Teacher B Scale (>100 Courses) & Status Filter + Teacher Empty Dataset', async () => {
      const ovB = await httpGet('/api/teacher/statistics/overview', teacherBToken)
      assert.equal(ovB.status, 200)
      assert.equal(ovB.body.data.courses.total, 105)
      assert.equal(ovB.body.data.revenue.totalRevenue, 100000) // Course #105 revenue included!

      const listB = await httpGet('/api/teacher/statistics/courses?page=1&limit=20&sortBy=revenue&order=desc', teacherBToken)
      assert.equal(listB.status, 200)
      assert.equal(listB.body.data.pagination.total, 105)
      assert.equal(listB.body.data.pagination.totalPages, 6)
      assert.equal(listB.body.data.courses[0].id, lastCourseB)
      assert.equal(listB.body.data.courses[0].totalRevenue, 100000)
      assert.equal(listB.body.data.courses[0].paidOrders, 1)

      // Status filter (lowercase DB enum test)
      const apprB = await httpGet('/api/teacher/statistics/courses?status=approved&limit=5', teacherBToken)
      assert.equal(apprB.status, 200)
      assert.ok(apprB.body.data.pagination.total > 0)

      // Empty dataset Teacher C
      const ovEmpty = await httpGet('/api/teacher/statistics/overview', teacherEmptyToken)
      assert.equal(ovEmpty.status, 200)
      assert.equal(ovEmpty.body.data.revenue.totalRevenue, 0)
      assert.equal(ovEmpty.body.data.revenue.averageOrderValue, 0)
      assert.equal(ovEmpty.body.data.courses.total, 0)
    })

    // --------------------------------------------------------
    // SECTION 5: REAL HTTP RBAC, ISOLATION, INACTIVE & FORGED JWT
    // --------------------------------------------------------
    await test('5.1 HTTP Auth: Unauthenticated (401), User (403), Inactive (403), Forged JWT Role (403)', async () => {
      // Unauthenticated -> 401
      assert.equal((await httpGet('/api/admin/statistics/financial')).status, 401)
      assert.equal((await httpGet('/api/admin/statistics/sales')).status, 401)
      assert.equal((await httpGet('/api/teacher/statistics/overview')).status, 401)
      assert.equal((await httpGet(`/api/orders/${o1SepayId}`)).status, 401)

      // Regular USER -> 403 on admin & teacher analytics
      assert.equal((await httpGet('/api/admin/statistics/financial', student1Token)).status, 403)
      assert.equal((await httpGet('/api/admin/statistics/sales', student1Token)).status, 403)
      assert.equal((await httpGet('/api/teacher/statistics/overview', student1Token)).status, 403)

      // Inactive ADMIN -> 403 on all admin analytics!
      assert.equal((await httpGet('/api/admin/statistics/financial', inactiveAdminToken)).status, 403)
      assert.equal((await httpGet('/api/admin/statistics/sales', inactiveAdminToken)).status, 403)
      assert.equal((await httpGet('/api/admin/dashboard/summary', inactiveAdminToken)).status, 403)
      assert.equal((await httpGet('/api/coupons/admin/statistics', inactiveAdminToken)).status, 403)

      // Forged ADMIN JWT (real USER with role='admin' in JWT) -> 403!
      assert.equal((await httpGet('/api/admin/statistics/financial', forgedAdminToken)).status, 403)
      assert.equal((await httpGet('/api/admin/statistics/sales', forgedAdminToken)).status, 403)
      assert.equal((await httpGet(`/api/orders/${o1SepayId}`, forgedAdminToken)).status, 403)

      // Inactive TEACHER -> 403!
      assert.equal((await httpGet('/api/teacher/statistics/overview', inactiveTeacherToken)).status, 403)
      assert.equal((await httpGet('/api/teacher/statistics/revenue', inactiveTeacherToken)).status, 403)

      // Forged TEACHER JWT (real USER with role='teacher' in JWT) -> 403!
      assert.equal((await httpGet('/api/teacher/statistics/overview', forgedTeacherToken)).status, 403)
      assert.equal((await httpGet('/api/teacher/statistics/revenue', forgedTeacherToken)).status, 403)
    })

    await test('5.2 Cross-Teacher Isolation & Order Detail Scoping (GET /api/orders/:id)', async () => {
      // Teacher A cannot view Teacher B's course performance or revenue or enrollments or learning
      assert.equal((await httpGet(`/api/teacher/statistics/course-performance/${courseB1}`, teacherAToken)).status, 403)
      assert.equal((await httpGet(`/api/teacher/statistics/revenue?courseId=${courseB1}`, teacherAToken)).status, 403)
      assert.equal((await httpGet(`/api/teacher/statistics/enrollments?courseId=${courseB1}`, teacherAToken)).status, 403)
      assert.equal((await httpGet(`/api/teacher/statistics/learning?courseId=${courseB1}`, teacherAToken)).status, 403)

      // GET /api/orders/:id - ADMIN sees referenceCode, never rawPayload/accountNumber
      const admOrd = await httpGet(`/api/orders/${o1SepayId}`, adminToken)
      assert.equal(admOrd.status, 200)
      assert.equal(admOrd.headers.get('cache-control'), 'no-store')
      assert.equal(admOrd.body.data.transactions.length, 2)
      assert.equal(admOrd.body.data.transactions[0].referenceCode, 'FT-ADMIN-ONLY-001')
      assert.equal(admOrd.body.data.transactions[0].rawPayload, undefined)
      assert.equal(admOrd.body.data.transactions[0].accountNumber, undefined)
      assert.equal(admOrd.body.data.paymentSummary.totalTransferred, 300000) // Only SUCCESS counted!

      // TEACHER A (owner of courseA1) -> 200, referenceCode stripped!
      const taOrd = await httpGet(`/api/orders/${o1SepayId}`, teacherAToken)
      assert.equal(taOrd.status, 200)
      assert.equal(taOrd.body.data.transactions[0].referenceCode, undefined)

      // TEACHER B (foreign teacher) -> 403!
      assert.equal((await httpGet(`/api/orders/${o1SepayId}`, teacherBToken)).status, 403)

      // STUDENT 1 (owner) -> 200, referenceCode stripped!
      const s1Ord = await httpGet(`/api/orders/${o1SepayId}`, student1Token)
      assert.equal(s1Ord.status, 200)
      assert.equal(s1Ord.body.data.transactions[0].referenceCode, undefined)

      // STUDENT 2 (foreign student) -> 403!
      assert.equal((await httpGet(`/api/orders/${o1SepayId}`, student2Token)).status, 403)

      // Invalid UUID -> 400, Non-existent UUID -> 404
      assert.equal((await httpGet('/api/orders/not-a-uuid', adminToken)).status, 400)
      assert.equal((await httpGet(`/api/orders/${randomUUID()}`, adminToken)).status, 404)
    })

    // --------------------------------------------------------
    // SECTION 6: FINANCIAL DATA INTEGRITY SNAPSHOT (ZERO MUTATIONS)
    // --------------------------------------------------------
    await test('6.1 Financial Table Snapshot: Bit-for-Bit Identical Before & After All Analytics Calls', async () => {
      const snapshotAfter = await takeFinancialSnapshotHash()
      assert.deepEqual(snapshotAfter.counts, snapshotBefore.counts)
      assert.equal(
        snapshotAfter.hash,
        snapshotBefore.hash,
        'Analytics endpoints mutated financial tables! SHA-256 snapshot mismatch.'
      )
    })
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await prisma.$disconnect()
  }

  console.log(`\n=============================================================`)
  console.log(`STEP 08.2 RESULT: ${passed} passed; ${failed} failed`)
  console.log(`=============================================================\n`)

  if (failed > 0) process.exit(1)
}

main().catch((err) => {
  console.error('STEP 08.2 suite aborted:', err)
  process.exit(1)
})
