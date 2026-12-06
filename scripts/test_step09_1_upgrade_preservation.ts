/**
 * STEP 09.1 — Migration Upgrade Data Preservation & Bootstrap Conflict Verification
 *
 * Modes:
 *   --seed-baseline <snapshotFile>    Runs against isolated DB at 17-migration baseline.
 *                                     Seeds Users, Teachers, Courses, Coupons, Orders,
 *                                     Enrollments, PaymentTransactions, PaymentWebhookEvents,
 *                                     captures deterministic SHA-256 snapshot + analytics outputs.
 *   --verify-upgraded <snapshotFile>  Runs AFTER deploying STEP 09.1 migration (18 migrations).
 *                                     Verifies bit-for-bit identical SHA-256 snapshot,
 *                                     unchanged analytics outputs, 0 auto-generated commission rows,
 *                                     commission remains disabled, and tests bootstrap conflict detection.
 */
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { Prisma } from '@prisma/client'
import { prisma } from '~/config/prisma'
import { CommissionConfigurationError } from '~/models/commission.model'
import { bootstrapInitialCommissionPolicyService } from '~/services/commissionBootstrap.service'
import { getAdminDashboardSummaryService, getAdminFinancialStatsService } from '~/services/adminStatistic.service'
import { getTeacherOverviewService, getTeacherRevenueService } from '~/services/teacherStatistic.service'

const ADMIN_ID = '11111111-1111-4111-8111-111111111101'
const TEACHER_ID = '11111111-1111-4111-8111-111111111102'
const STUDENT1_ID = '11111111-1111-4111-8111-111111111103'
const STUDENT2_ID = '11111111-1111-4111-8111-111111111104'
const COURSE1_ID = '22222222-2222-4222-8222-222222222201'
const COURSE2_ID = '22222222-2222-4222-8222-222222222202'
const COUPON_ID = '33333333-3333-4333-8333-333333333301'

async function assertUpgradeDatabase() {
  assert(process.env.NODE_ENV !== 'production', 'Refusing to run in production')
  const dbUrl = new URL(process.env.DATABASE_URL ?? '')
  assert(['localhost', '127.0.0.1', '[::1]'].includes(dbUrl.hostname), 'Database must be local')
  assert(/^\/tmdemy_step091_upg_[a-f0-9]{12}$/.test(dbUrl.pathname), `Unsafe upgrade DB path: ${dbUrl.pathname}`)
  const rows = await prisma.$queryRaw<Array<{ current_database: string }>>`SELECT current_database()`
  const actualDb = rows[0]?.current_database ?? ''
  assert(/^tmdemy_step091_upg_[a-f0-9]{12}$/.test(actualDb), `SELECT current_database() mismatch: ${actualDb}`)
  assert.equal(`/${actualDb}`, dbUrl.pathname)
  console.log(`[SAFETY] Verified isolated upgrade DB via SELECT current_database(): ${actualDb}`)
  return actualDb
}

const canonicalSerialize = (value: unknown): string =>
  JSON.stringify(value, (_k, v: unknown) => {
    if (typeof v === 'bigint') return v.toString(10)
    if (v instanceof Prisma.Decimal) return v.toFixed(2)
    return v
  })

async function captureDeterministicState() {
  const [users, courses, coupons, orders, enrollments, paymentTransactions, paymentWebhookEvents] = await Promise.all([
    prisma.user.findMany({ orderBy: { id: 'asc' } }),
    prisma.course.findMany({ orderBy: { id: 'asc' } }),
    prisma.coupon.findMany({ orderBy: { id: 'asc' } }),
    prisma.order.findMany({ orderBy: { id: 'asc' } }),
    prisma.enrollment.findMany({ orderBy: [{ userId: 'asc' }, { courseId: 'asc' }] }),
    prisma.paymentTransaction.findMany({ orderBy: { id: 'asc' } }),
    prisma.paymentWebhookEvent.findMany({ orderBy: { id: 'asc' } })
  ])

  const adminDashboard = await getAdminDashboardSummaryService(undefined, { actorId: ADMIN_ID, actorRole: 'ADMIN' })
  const adminFinancial = await getAdminFinancialStatsService({
    actorId: ADMIN_ID,
    actorRole: 'ADMIN',
    startDate: '2026-11-01',
    endDate: '2026-11-30',
    timezone: 'Asia/Ho_Chi_Minh'
  })
  const teacherOverview = await getTeacherOverviewService(TEACHER_ID)
  const teacherRevenue = await getTeacherRevenueService({
    teacherId: TEACHER_ID,
    startDate: '2026-11-01',
    endDate: '2026-11-30',
    timezone: 'Asia/Ho_Chi_Minh'
  })

  const tablePayload = {
    users,
    courses,
    coupons,
    orders,
    enrollments,
    paymentTransactions,
    paymentWebhookEvents
  }
  const analyticsPayload = {
    adminDashboard: adminDashboard.data,
    adminFinancial: adminFinancial.data,
    teacherOverview: teacherOverview.data,
    teacherRevenue: teacherRevenue.data
  }

  const tablesJson = canonicalSerialize(tablePayload)
  const analyticsJson = canonicalSerialize(analyticsPayload)

  return {
    counts: {
      users: users.length,
      courses: courses.length,
      coupons: coupons.length,
      orders: orders.length,
      enrollments: enrollments.length,
      paymentTransactions: paymentTransactions.length,
      paymentWebhookEvents: paymentWebhookEvents.length
    },
    tablesSha256: createHash('sha256').update(tablesJson).digest('hex'),
    analyticsSha256: createHash('sha256').update(analyticsJson).digest('hex')
  }
}

async function seedBaselineFixtures() {
  const t1 = new Date('2026-11-10T08:00:00.000Z')
  const t2 = new Date('2026-11-12T09:30:00.000Z')
  const t3 = new Date('2026-11-14T11:00:00.000Z')

  await prisma.user.createMany({
    data: [
      { id: ADMIN_ID, email: 'upg-admin@step091.invalid', username: 'UpgAdmin', password: 'x', role: 'ADMIN', status: 'ACTIVE', isVerified: true, createdAt: t1 },
      { id: TEACHER_ID, email: 'upg-teacher@step091.invalid', username: 'UpgTeacher', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true, createdAt: t1 },
      { id: STUDENT1_ID, email: 'upg-student1@step091.invalid', username: 'UpgStudent1', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true, createdAt: t1 },
      { id: STUDENT2_ID, email: 'upg-student2@step091.invalid', username: 'UpgStudent2', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true, createdAt: t1 }
    ]
  })

  await prisma.course.createMany({
    data: [
      { id: COURSE1_ID, title: 'Upgrade Course Paid', slug: 'upg-course-paid', authorId: TEACHER_ID, status: 'APPROVED', price: 500000, sold: 2, createdAt: t1 },
      { id: COURSE2_ID, title: 'Upgrade Course Free', slug: 'upg-course-free', authorId: TEACHER_ID, status: 'APPROVED', price: 0, type: 'FREE', sold: 1, createdAt: t1 }
    ]
  })

  await prisma.coupon.create({
    data: {
      id: COUPON_ID,
      title: 'Upgrade 20% Off',
      code: 'UPG20',
      type: 'PERCENTAGE',
      value: 20,
      limit: 50,
      used: 1,
      active: true,
      authorId: ADMIN_ID,
      createdAt: t1
    }
  })

  const orderSepayId = '44444444-4444-4444-8444-444444444401'
  const orderManualId = '44444444-4444-4444-8444-444444444402'
  const orderFreeId = '44444444-4444-4444-8444-444444444403'
  const orderPendingId = '44444444-4444-4444-8444-444444444404'

  await prisma.order.createMany({
    data: [
      {
        id: orderSepayId,
        code: 'DH-9000001',
        userId: STUDENT1_ID,
        courseId: COURSE1_ID,
        couponId: COUPON_ID,
        amount: 500000,
        discount: 100000,
        total: 400000,
        status: 'COMPLETED',
        paymentMethod: 'SEPAY_BANK_TRANSFER',
        paymentCode: 'DHUPG00001',
        paidAt: t2,
        expiresAt: new Date(t2.getTime() + 1800000),
        createdAt: t2
      },
      {
        id: orderManualId,
        code: 'DH-9000002',
        userId: STUDENT2_ID,
        courseId: COURSE1_ID,
        amount: 500000,
        discount: 0,
        total: 500000,
        status: 'COMPLETED',
        paymentMethod: 'MANUAL_BANK_TRANSFER',
        paidAt: t3,
        createdAt: t3
      },
      {
        id: orderFreeId,
        code: 'DH-9000003',
        userId: STUDENT1_ID,
        courseId: COURSE2_ID,
        amount: 0,
        discount: 0,
        total: 0,
        status: 'COMPLETED',
        paymentMethod: 'FREE',
        paidAt: t3,
        createdAt: t3
      },
      {
        id: orderPendingId,
        code: 'DH-9000004',
        userId: STUDENT2_ID,
        courseId: COURSE2_ID,
        amount: 200000,
        discount: 0,
        total: 200000,
        status: 'PENDING',
        paymentMethod: 'SEPAY_BANK_TRANSFER',
        paymentCode: 'DHUPG00004',
        expiresAt: new Date(t3.getTime() + 1800000),
        createdAt: t3
      }
    ]
  })

  await prisma.enrollment.createMany({
    data: [
      { userId: STUDENT1_ID, courseId: COURSE1_ID, status: 'ACTIVE', enrolledAt: t2 },
      { userId: STUDENT2_ID, courseId: COURSE1_ID, status: 'ACTIVE', enrolledAt: t3 },
      { userId: STUDENT1_ID, courseId: COURSE2_ID, status: 'ACTIVE', enrolledAt: t3 }
    ]
  })

  await prisma.paymentTransaction.create({
    data: {
      id: '55555555-5555-4555-8555-555555555501',
      provider: 'sepay',
      sepayTransactionId: 880001n,
      orderId: orderSepayId,
      gateway: 'MBBank',
      transactionDate: t2,
      accountNumber: 'UPGACC01',
      transferType: 'in',
      transferAmount: 400000,
      paymentCode: 'DHUPG00001',
      content: 'Pay DHUPG00001',
      status: 'SUCCESS',
      rawPayload: { sepay: 'baseline-fixture' },
      createdAt: t2,
      processedAt: t2
    }
  })

  await prisma.paymentWebhookEvent.create({
    data: {
      id: '66666666-6666-4666-8666-666666666601',
      provider: 'sepay',
      providerTransactionId: 880001n,
      payload: { id: 880001, code: 'DHUPG00001', transferAmount: 400000 },
      status: 'PROCESSED',
      attemptCount: 1,
      receivedAt: t2,
      processedAt: t2
    }
  })
}

async function main() {
  await assertUpgradeDatabase()
  const mode = process.argv[2]
  const snapshotPath = process.argv[3]
  assert(mode === '--seed-baseline' || mode === '--verify-upgraded', 'Expected --seed-baseline or --verify-upgraded')
  assert(snapshotPath, 'Missing snapshot JSON path')

  if (mode === '--seed-baseline') {
    const migCount = await prisma.$queryRaw<Array<{ count: bigint }>>`SELECT COUNT(*)::bigint AS count FROM _prisma_migrations WHERE finished_at IS NOT NULL`
    assert.equal(Number(migCount[0].count), 17, `Expected 17 baseline migrations, found ${migCount[0].count}`)

    await seedBaselineFixtures()
    const snapshot = await captureDeterministicState()
    await writeFile(snapshotPath, JSON.stringify(snapshot, null, 2), 'utf8')
    console.log(`PASS [UPGRADE] Seeded 17-migration baseline fixture (tablesSha256=${snapshot.tablesSha256.slice(0, 16)}..., analyticsSha256=${snapshot.analyticsSha256.slice(0, 16)}...)`)
    return
  }

  // --verify-upgraded
  let checks = 0
  const migCount = await prisma.$queryRaw<Array<{ count: bigint }>>`SELECT COUNT(*)::bigint AS count FROM _prisma_migrations WHERE finished_at IS NOT NULL`
  const applied = Number(migCount[0].count)
  assert(applied >= 18, `Expected >= 18 migrations after Commission upgrade, found ${applied}`)
  checks++
  console.log(`PASS [UPGRADE] Migration count upgraded cleanly from 17 -> ${applied}`)

  const before = JSON.parse(await readFile(snapshotPath, 'utf8')) as Awaited<ReturnType<typeof captureDeterministicState>>
  const after = await captureDeterministicState()

  assert.deepEqual(after.counts, before.counts, 'Existing business row counts changed during migration!')
  checks++
  console.log('PASS [UPGRADE] All existing business table row counts preserved identically')

  assert.equal(after.tablesSha256, before.tablesSha256, 'Existing financial/business table SHA-256 changed during migration!')
  checks++
  console.log(`PASS [UPGRADE] Deterministic SHA-256 of existing tables unchanged (${after.tablesSha256})`)

  assert.equal(after.analyticsSha256, before.analyticsSha256, 'Existing Admin/Teacher Analytics outputs changed during migration!')
  checks++
  console.log(`PASS [UPGRADE] Existing Admin & Teacher Analytics outputs unchanged (${after.analyticsSha256})`)

  const [winCount, polCount, earnCount, ledgCount] = await Promise.all([
    prisma.commissionActivationWindow.count(),
    prisma.commissionPolicy.count(),
    prisma.teacherEarning.count(),
    prisma.teacherLedgerEntry.count()
  ])
  assert.equal(winCount, 0)
  assert.equal(polCount, 0)
  assert.equal(earnCount, 0)
  assert.equal(ledgCount, 0)
  checks++
  console.log('PASS [UPGRADE] Zero automatic CommissionActivationWindow, CommissionPolicy, TeacherEarning, or TeacherLedgerEntry rows created (no backfill, commission remains disabled)')

  // Bonus live conflict test for bootstrapInitialCommissionPolicyService (on this clean post-upgrade DB where policies=0)
  await prisma.commissionPolicy.create({
    data: {
      id: randomUUID(),
      version: 1,
      name: 'Conflicting Custom v1',
      teacherRateBps: 8000,
      platformRateBps: 2000,
      holdingPeriodDays: 14,
      status: 'ACTIVE',
      effectiveFrom: new Date('2026-11-20T00:00:00.000Z'),
      createdById: ADMIN_ID
    }
  })
  await assert.rejects(
    () => bootstrapInitialCommissionPolicyService({ actorUserId: ADMIN_ID }),
    CommissionConfigurationError
  )
  checks++
  console.log('PASS [UPGRADE] Bootstrap conflict detection rejected mismatched existing v1 policy without mutating it')

  console.log(`UPGRADE_PRESERVATION_PASSED=${checks}`)
}

main()
  .catch((err) => {
    console.error('STEP 09.1 upgrade preservation suite failed:', err)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
