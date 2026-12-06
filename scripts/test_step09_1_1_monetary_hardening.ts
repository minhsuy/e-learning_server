/**
 * STEP 09.1.1 — Monetary Precision, Checkout Compatibility & DB Integrity Hardening Suite
 *
 * SAFETY: Strictly verifies `SELECT current_database()` matches
 * `/^tmdemy_step0911_test_[a-f0-9]{12}$/` before any mutating operation.
 * Never mutates `/tmdemy` or calls external SePay endpoints.
 */
import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '~/config/prisma'
import { CommissionValidationError } from '~/models/commission.model'
import { createCouponInputSchema } from '~/models/coupon.model'
import { courseSchema } from '~/models/course.model'
import {
  calculateCheckoutMonetaryBreakdown,
  validateCouponValue,
  validateCoursePriceVnd
} from '~/utils/checkoutMoney'
import { calculateCommissionSplit } from '~/utils/commissionCalculator'
import { createCourseService } from '~/services/course.service'
import { updateCourseByTeacherService } from '~/services/teacher.service'
import { updateCourseByAdminService } from '~/services/admin.service'
import { checkCouponService, createCouponService, updateCouponService } from '~/services/coupon.service'
import { createSepayOrderService } from '~/services/sepayOrder.service'
import { createPaymentCheckoutService } from '~/services/paymentHttp.service'
import { createOrderService } from '~/services/order.service'
import { authenticateSepayApiKeyPayment } from '~/services/sepay.service'
import { processSepayPayment } from '~/services/payment.service'
import { bootstrapInitialCommissionPolicyService } from '~/services/commissionBootstrap.service'
import * as commissionRepo from '~/repositories/commission.repository'

type Category = 'unit' | 'db' | 'integration'
let unitPassed = 0
let dbPassed = 0
let integrationPassed = 0
let failed = 0

async function check(category: Category, name: string, fn: () => Promise<void> | void) {
  try {
    await fn()
    if (category === 'unit') unitPassed++
    else if (category === 'db') dbPassed++
    else integrationPassed++
    console.log(`PASS [${category.toUpperCase()}] ${name}`)
  } catch (err: unknown) {
    failed++
    const message = err instanceof Error ? err.message : String(err)
    console.error(`FAIL [${category.toUpperCase()}] ${name}: ${message}`)
    if (err instanceof Error && err.stack) console.error(err.stack.split('\n').slice(0, 4).join('\n'))
  }
}

async function expectRejection(work: () => Promise<unknown>, pattern: RegExp, label: string) {
  let rejected = false
  let text = ''
  try {
    await work()
  } catch (err: unknown) {
    rejected = true
    text = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
  }
  assert.equal(rejected, true, `Expected rejection for: ${label}`)
  assert.match(text, pattern, `Unexpected error for "${label}": ${text}`)
}

async function assertIsolatedDatabase() {
  assert(process.env.NODE_ENV !== 'production', 'Refusing to run in production')
  const dbUrl = new URL(process.env.DATABASE_URL ?? '')
  assert(['localhost', '127.0.0.1', '[::1]'].includes(dbUrl.hostname), 'Database must be local')
  assert(/^\/tmdemy_step0911_test_[a-f0-9]{12}$/.test(dbUrl.pathname), `Unsafe DB path: ${dbUrl.pathname}`)
  const rows = await prisma.$queryRaw<Array<{ current_database: string }>>`SELECT current_database()`
  const actualDb = rows[0]?.current_database ?? ''
  assert(/^tmdemy_step0911_test_[a-f0-9]{12}$/.test(actualDb), `SELECT current_database() mismatch: ${actualDb}`)
  assert.equal(`/${actualDb}`, dbUrl.pathname)
  console.log(`[SAFETY] Verified isolated PostgreSQL DB via SELECT current_database(): ${actualDb}`)
  return actualDb
}

let sepayTxSeq = 911000n
const nextSepayTxId = () => Number(++sepayTxSeq)

async function main() {
  await assertIsolatedDatabase()

  process.env.SEPAY_API_KEY = 'step0911-test-key'
  process.env.SEPAY_BANK_BIN = '970422'
  process.env.SEPAY_BANK_ACCOUNT = 'STEP0911ACC'
  process.env.SEPAY_BANK_ACCOUNT_NAME = 'STEP 0911 TEST'
  process.env.SEPAY_PAYMENT_CODE_PREFIX = 'DH'
  process.env.SEPAY_PAYMENT_EXPIRY_MINUTES = '30'

  // =========================================================================
  // PART 1: PURE SHARED MONETARY UNIT TESTS
  // =========================================================================
  console.log('\n--- PART 1: Shared Exact Monetary Calculation & Validation Unit Tests ---')

  await check('unit', 'U1. Integer course prices accepted (0, 1, 99999, 500000, 9999999999)', () => {
    for (const p of [0, 1, 99999, 500000, 9999999999, '400000', new Prisma.Decimal('250000.00')]) {
      const v = validateCoursePriceVnd(p)
      assert(v.decimal.isInteger())
      assert(v.exact >= 0n)
    }
  })

  await check('unit', 'U2. Fractional, negative, overflow & malformed course prices rejected', () => {
    for (const bad of [100000.5, '100000.50', new Prisma.Decimal('0.01'), -1, 10000000000, Number.NaN, Number.POSITIVE_INFINITY, '1e5', '']) {
      assert.throws(() => validateCoursePriceVnd(bad), CommissionValidationError)
    }
    assert.equal(courseSchema.shape.price.safeParse(100000.5).success, false)
    assert.equal(courseSchema.shape.price.safeParse(100000).success, true)
  })

  await check('unit', 'U3. Fixed-amount (NUMBER) whole-VND coupons accepted & fractional/non-positive/overflow rejected', () => {
    assert.equal(validateCouponValue('NUMBER', 1).decimal.toFixed(0), '1')
    assert.equal(validateCouponValue('NUMBER', 50000).decimal.toFixed(0), '50000')
    assert.equal(validateCouponValue('NUMBER', '100000').decimal.toFixed(0), '100000')

    for (const bad of [0, -100, 0.5, 10000.5, '10000.50', new Prisma.Decimal('99.99'), 10000000000]) {
      assert.throws(() => validateCouponValue('NUMBER', bad, { allowZero: false }), CommissionValidationError)
    }
    assert.equal(
      createCouponInputSchema.safeParse({ title: 'Bad Fixed', code: 'BADFIX', type: 'number', value: 10000.5 }).success,
      false
    )
    assert.equal(
      createCouponInputSchema.safeParse({ title: 'Good Fixed', code: 'GOODFIX', type: 'number', value: 10000 }).success,
      true
    )
  })

  await check('unit', 'U4. Percentage coupon validation: decimal rates accepted (<=2 dp, <=100%), out-of-range & >2 dp rejected', () => {
    assert.equal(validateCouponValue('PERCENTAGE', 10).decimal.toString(), '10')
    assert.equal(validateCouponValue('PERCENTAGE', 12.5).decimal.toString(), '12.5')
    assert.equal(validateCouponValue('PERCENTAGE', '12.55').decimal.toString(), '12.55')
    assert.equal(validateCouponValue('PERCENTAGE', 100).decimal.toString(), '100')

    for (const bad of [0, -5, 100.01, 150, 12.345, '12.345', Number.NaN, Number.POSITIVE_INFINITY, '1e1']) {
      assert.throws(() => validateCouponValue('PERCENTAGE', bad, { allowZero: false }), CommissionValidationError)
    }
  })

  await check('unit', 'U5. Percentage coupon FLOOR rounding: 99,999 VND @ 10% -> discount=9,999, total=90,000 + decimal percentage rates', () => {
    // Required explicit case: 99,999 VND with 10% coupon
    const r99999 = calculateCheckoutMonetaryBreakdown({
      coursePrice: 99999,
      coupon: { type: 'PERCENTAGE', value: 10 }
    })
    assert.equal(r99999.exact.grossAmount, 99999n)
    assert.equal(r99999.exact.discountAmount, 9999n) // FLOOR(9999.90) = 9999
    assert.equal(r99999.exact.finalTotal, 90000n)

    // 100,001 VND with 10% coupon -> FLOOR(10000.10) = 10000, total = 90001
    const r100001 = calculateCheckoutMonetaryBreakdown({
      coursePrice: 100001,
      coupon: { type: 'PERCENTAGE', value: 10 }
    })
    assert.equal(r100001.exact.discountAmount, 10000n)
    assert.equal(r100001.exact.finalTotal, 90001n)

    // Decimal percentage rates: 100,000 @ 12.5% -> 12,500; 99,999 @ 12.55% -> FLOOR(12549.8745) = 12,549
    const rDec1 = calculateCheckoutMonetaryBreakdown({
      coursePrice: 100000,
      coupon: { type: 'PERCENTAGE', value: 12.5 }
    })
    assert.equal(rDec1.exact.discountAmount, 12500n)
    assert.equal(rDec1.exact.finalTotal, 87500n)

    const rDec2 = calculateCheckoutMonetaryBreakdown({
      coursePrice: 99999,
      coupon: { type: 'PERCENTAGE', value: '12.55' }
    })
    assert.equal(rDec2.exact.discountAmount, 12549n)
    assert.equal(rDec2.exact.finalTotal, 87450n)

    // Tiny base: 1 VND @ 10% -> FLOOR(0.1) = 0, total = 1
    const rTiny = calculateCheckoutMonetaryBreakdown({
      coursePrice: 1,
      coupon: { type: 'PERCENTAGE', value: 10 }
    })
    assert.equal(rTiny.exact.discountAmount, 0n)
    assert.equal(rTiny.exact.finalTotal, 1n)
  })

  await check('unit', 'U6. Maximum discount clamping, Free Orders, Full-Discount Orders & exact commission calculator compatibility', () => {
    // Fixed coupon exceeding course price is clamped so discount == gross and total == 0
    const overFixed = calculateCheckoutMonetaryBreakdown({
      coursePrice: 100000,
      coupon: { type: 'NUMBER', value: 250000 }
    })
    assert.equal(overFixed.exact.grossAmount, 100000n)
    assert.equal(overFixed.exact.discountAmount, 100000n)
    assert.equal(overFixed.exact.finalTotal, 0n)

    // 100% coupon -> full discount, total == 0
    const fullPct = calculateCheckoutMonetaryBreakdown({
      coursePrice: 499999,
      coupon: { type: 'PERCENTAGE', value: 100 }
    })
    assert.equal(fullPct.exact.discountAmount, 499999n)
    assert.equal(fullPct.exact.finalTotal, 0n)

    // Free course (price = 0)
    const freeOrder = calculateCheckoutMonetaryBreakdown({ coursePrice: 0, coupon: null })
    assert.equal(freeOrder.exact.grossAmount, 0n)
    assert.equal(freeOrder.exact.discountAmount, 0n)
    assert.equal(freeOrder.exact.finalTotal, 0n)

    // Commission calculator compatibility on floored 99,999 @ 10% -> base 90,000 @ 7000/3000
    const b = calculateCheckoutMonetaryBreakdown({ coursePrice: 99999, coupon: { type: 'PERCENTAGE', value: 10 } })
    const split = calculateCommissionSplit({ commissionBase: b.finalTotal, teacherRateBps: 7000, platformRateBps: 3000 })
    assert.equal(split.serialized.commissionBase, '90000')
    assert.equal(split.serialized.teacherAmount, '63000')
    assert.equal(split.serialized.platformAmount, '27000')
  })

  // =========================================================================
  // SEED FIXTURE ACTORS FOR INTEGRATION & DB HARDENING TESTS
  // =========================================================================
  const adminId = randomUUID()
  const teacherAId = randomUUID()
  const teacherBId = randomUUID()
  const buyer1Id = randomUUID()
  const buyer2Id = randomUUID()
  const buyer3Id = randomUUID()

  await prisma.user.createMany({
    data: [
      { id: adminId, email: `admin-${adminId}@step0911.invalid`, username: 'Step0911Admin', password: 'x', role: 'ADMIN', status: 'ACTIVE', isVerified: true },
      { id: teacherAId, email: `ta-${teacherAId}@step0911.invalid`, username: 'TeacherA', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true },
      { id: teacherBId, email: `tb-${teacherBId}@step0911.invalid`, username: 'TeacherB', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true },
      { id: buyer1Id, email: `b1-${buyer1Id}@step0911.invalid`, username: 'Buyer1', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true },
      { id: buyer2Id, email: `b2-${buyer2Id}@step0911.invalid`, username: 'Buyer2', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true },
      { id: buyer3Id, email: `b3-${buyer3Id}@step0911.invalid`, username: 'Buyer3', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true }
    ]
  })

  const boot = await bootstrapInitialCommissionPolicyService({
    actorUserId: adminId,
    effectiveFrom: new Date('2026-11-01T00:00:00.000Z')
  })
  const policyV1Id = boot.policy.id

  // =========================================================================
  // PART 2: COURSE, COUPON & CHECKOUT COMPATIBILITY INTEGRATION TESTS
  // =========================================================================
  console.log('\n--- PART 2: Course, Coupon & Checkout Compatibility Integration Tests ---')

  let course99999Id = ''
  await check('integration', 'I1. Course create/update services accept whole VND and reject fractional price & old_price (400)', async () => {
    const badCreate = await createCourseService({
      author: teacherAId,
      role: 'TEACHER',
      payload: { title: 'Fractional Course', slug: `frac-${randomUUID().slice(0, 8)}`, price: 100000.5 }
    })
    assert.equal(badCreate.success, false)
    assert.equal(badCreate.statusCode, 400)

    const goodCreate = await createCourseService({
      author: teacherAId,
      role: 'ADMIN',
      payload: { title: 'Course 99999', slug: `c99999-${randomUUID().slice(0, 8)}`, price: 99999, old_price: 150000 }
    })
    assert.equal(goodCreate.success, true)
    course99999Id = goodCreate.data!.id

    const badTeacherUpd = await updateCourseByTeacherService({
      courseId: course99999Id,
      teacherId: teacherAId,
      payload: { price: 99999.25 }
    })
    assert.equal(badTeacherUpd.success, false)
    assert.equal(badTeacherUpd.statusCode, 400)

    const badAdminUpd = await updateCourseByAdminService({
      courseId: course99999Id,
      payload: { old_price: 150000.75 }
    })
    assert.equal(badAdminUpd.success, false)
    assert.equal(badAdminUpd.statusCode, 400)
  })

  let pct10Code = ''
  await check('integration', 'I2. Coupon create/update/check services reject fractional NUMBER, allow decimal PERCENTAGE, block type-switch with fractional value, and floor checkCouponService consistently', async () => {
    // Reject fractional fixed NUMBER coupon
    const badFixed = await createCouponService({
      userId: adminId,
      role: 'ADMIN',
      payload: { title: 'Bad Fixed', code: `BFIX-${randomUUID().slice(0, 6)}`, type: 'NUMBER', value: 10000.5, active: true }
    })
    assert.equal(badFixed.success, false)
    assert.equal(badFixed.statusCode, 400)

    // Accept decimal PERCENTAGE coupon (12.5%)
    const decCode = `DEC125-${randomUUID().slice(0, 6)}`
    const goodDec = await createCouponService({
      userId: adminId,
      role: 'ADMIN',
      payload: { title: 'Decimal 12.5%', code: decCode, type: 'PERCENTAGE', value: 12.5, active: true }
    })
    assert.equal(goodDec.success, true)

    // Reject switching decimal PERCENTAGE coupon (12.5) to NUMBER without whole-VND value
    const badSwitch = await updateCouponService({
      id: goodDec.data.id,
      userId: adminId,
      role: 'ADMIN',
      payload: { type: 'NUMBER' }
    })
    assert.equal(badSwitch.success, false)
    assert.equal(badSwitch.statusCode, 400)

    // Create 10% coupon and verify checkCouponService on 99,999 VND
    pct10Code = `PCT10-${randomUUID().slice(0, 6)}`
    const good10 = await createCouponService({
      userId: adminId,
      role: 'ADMIN',
      payload: { title: '10 Percent', code: pct10Code, type: 'PERCENTAGE', value: 10, active: true }
    })
    assert.equal(good10.success, true)

    const preview = await checkCouponService({ code: pct10Code, courseId: course99999Id })
    assert.equal(preview.success, true)
    assert.equal(preview.data.coursePrice, 99999)
    assert.equal(preview.data.discount, 9999)
    assert.equal(preview.data.finalPrice, 90000)
  })

  await check('integration', 'I3. H3 Blocker Resolution: Incompatible legacy fractional course/coupon CANNOT create new SePay or manual Orders (HTTP 400)', async () => {
    // Seed legacy fractional course & legacy fractional fixed coupon directly via Prisma (simulating pre-existing dirty catalog)
    const legacyFracCourseId = randomUUID()
    const legacyFracCouponCode = `LEGFIX-${randomUUID().slice(0, 6)}`
    await prisma.course.create({
      data: {
        id: legacyFracCourseId,
        title: 'Legacy Fractional Course',
        slug: `leg-frac-${legacyFracCourseId}`,
        authorId: teacherAId,
        status: 'APPROVED',
        price: new Prisma.Decimal('100000.50')
      }
    })
    await prisma.coupon.create({
      data: {
        title: 'Legacy Fractional Fixed',
        code: legacyFracCouponCode,
        type: 'NUMBER',
        value: new Prisma.Decimal('10000.50'),
        active: true
      }
    })

    // SePay checkout rejects creating new incompatible order
    await assert.rejects(
      () => createSepayOrderService(buyer1Id, { courseId: legacyFracCourseId, couponCode: legacyFracCouponCode }),
      CommissionValidationError
    )
    // HTTP wrapper maps cleanly to 400 Bad Request
    await assert.rejects(
      () => createPaymentCheckoutService(buyer1Id, { courseId: legacyFracCourseId, couponCode: legacyFracCouponCode }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 400
    )
    // Manual checkout rejects legacy fractional fixed coupon cleanly with 400
    const manualRes = await createOrderService({
      userId: buyer1Id,
      courseId: legacyFracCourseId,
      couponCode: legacyFracCouponCode
    })
    assert.equal(manualRes.success, false)
    assert.equal(manualRes.statusCode, 400)

    // Manual checkout on whole-VND course (99,999 + 10%) uses exact floored whole-VND calculation (discount=9,999, total=90,000)
    const manualBuyerId = randomUUID()
    await prisma.user.create({
      data: { id: manualBuyerId, email: `man-${manualBuyerId}@step0911.invalid`, username: 'ManualBuyer', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true }
    })
    const manualFloored = await createOrderService({
      userId: manualBuyerId,
      courseId: course99999Id,
      couponCode: pct10Code
    })
    assert.equal(manualFloored.success, true)
    assert.equal(manualFloored.data.amount, 99999)
    assert.equal(manualFloored.data.discount, 9999)
    assert.equal(manualFloored.data.total, 90000)

    // Also test whole-VND course with legacy fractional fixed coupon on SePay -> rejected!
    await assert.rejects(
      () => createSepayOrderService(buyer1Id, { courseId: course99999Id, couponCode: legacyFracCouponCode }),
      CommissionValidationError
    )
  })

  await check('integration', 'I4. New SePay Order (99,999 VND + 10% -> discount=9,999, total=90,000) settles & passes ALL STEP 09.1/09.1.1/09.2 TeacherEarning + Ledger constraints', async () => {
    // Enable commission window covering 2026-11-01..NULL (non-overlapping with D2's Oct 2026 range)
    // so STEP 09.2 automatic recognition + Migration #20 activation check execute end-to-end.
    await prisma.$transaction((tx) =>
      commissionRepo.createActivationWindow(
        {
          enabled: true,
          effectiveFrom: new Date('2026-11-01T00:00:00.000Z'),
          effectiveUntil: null,
          changedById: adminId,
          reason: 'STEP 09.1.1 I4 enabled commission fixture'
        },
        tx
      )
    )
    const checkout = await createSepayOrderService(buyer1Id, { courseId: course99999Id, couponCode: pct10Code })
    assert.equal(checkout.order.amount, 99999)
    assert.equal(checkout.order.discount, 9999)
    assert.equal(checkout.order.total, 90000)

    const rawPayload = {
      id: nextSepayTxId(),
      gateway: 'MBBank',
      transactionDate: '2026-11-20 20:00:00',
      accountNumber: 'STEP0911ACC',
      subAccount: null,
      code: checkout.order.paymentCode,
      content: `Pay ${checkout.order.paymentCode}`,
      transferType: 'in',
      transferAmount: 90000,
      accumulated: 90000,
      referenceCode: `REF-${randomUUID().slice(0, 8)}`,
      description: 'STEP 09.1.1 floored percentage test'
    }
    const auth = authenticateSepayApiKeyPayment(Buffer.from(JSON.stringify(rawPayload), 'utf8'), 'Apikey step0911-test-key')
    const settled = await processSepayPayment(auth)
    assert.equal(settled.transaction?.status, 'SUCCESS')

    const earning = await commissionRepo.findTeacherEarningWithLedgerByOrderId(checkout.order.id)
    assert(earning, 'STEP 09.2 must automatically create TeacherEarning + EARNING_RECOGNIZED on enabled settlement')
    assert.equal(earning.teacherAmount.toFixed(0), '63000')
    assert.equal(earning.platformAmount.toFixed(0), '27000')
    assert.equal(earning.ledgerEntries.length, 1)
  })

  await check('integration', 'I5. Full-discount clamped SePay & manual checkout produce COMPLETED FREE orders with discount === amount and total === 0', async () => {
    const overCouponCode = `OVERFIX-${randomUUID().slice(0, 6)}`
    await createCouponService({
      userId: adminId,
      role: 'ADMIN',
      payload: { title: 'Over Fixed 500k', code: overCouponCode, type: 'NUMBER', value: 500000, active: true }
    })

    const sepayFree = await createSepayOrderService(buyer2Id, { courseId: course99999Id, couponCode: overCouponCode })
    assert.equal(String(sepayFree.order.status).toUpperCase(), 'COMPLETED')
    assert.equal(String(sepayFree.order.paymentMethod).toUpperCase(), 'FREE')
    assert.equal(sepayFree.order.amount, 99999)
    assert.equal(sepayFree.order.discount, 99999)
    assert.equal(sepayFree.order.total, 0)

    const manualFree = await createOrderService({ userId: buyer3Id, courseId: course99999Id, couponCode: overCouponCode })
    assert.equal(manualFree.success, true)
    assert.equal(String(manualFree.data.status).toUpperCase(), 'COMPLETED')
    assert.equal(manualFree.data.amount, 99999)
    assert.equal(manualFree.data.discount, 99999)
    assert.equal(manualFree.data.total, 0)
  })

  await check('integration', 'I6. Existing Pending Order Preservation (Section 5): pre-existing fractional pending SePay Order is reused untouched and settles cleanly while commission is disabled', async () => {
    // Pause commission to model pre-activation pending order settlement (pre-activation gate forbids enabling with incompatible pending orders)
    const openWin = await commissionRepo.findCurrentActivationWindow()
    if (openWin && openWin.enabled) {
      const pauseAt = new Date(Date.now() - 5000)
      await prisma.$transaction(async (tx) => {
        await commissionRepo.closeActivationWindow(openWin.id, pauseAt, tx)
        await commissionRepo.createActivationWindow(
          { enabled: false, effectiveFrom: pauseAt, effectiveUntil: null, changedById: adminId, reason: 'Pre-activation pause for I6' },
          tx
        )
      })
    }
    const preCourseId = randomUUID()
    const preOrderId = randomUUID()
    const prePaymentCode = `DH${randomInt(10000000, 99999999)}`
    const preBuyerId = randomUUID()
    await prisma.user.create({
      data: { id: preBuyerId, email: `pre-${preBuyerId}@step0911.invalid`, username: 'PreBuyer', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true }
    })
    await prisma.course.create({
      data: { id: preCourseId, title: 'Pre-existing Pending Course', slug: `pre-${preCourseId}`, authorId: teacherAId, status: 'APPROVED', price: new Prisma.Decimal('100000.50') }
    })
    const preCouponId = randomUUID()
    await prisma.coupon.create({
      data: { id: preCouponId, title: 'Pre-existing Fractional Coupon', code: `PRE-${preCouponId.slice(0, 6)}`, type: 'NUMBER', value: new Prisma.Decimal('10000.50'), active: true }
    })
    // Simulate a pending SePay order created BEFORE STEP 09.1.1 hardening
    await prisma.order.create({
      data: {
        id: preOrderId,
        code: `DH-${randomInt(1000000, 9999999)}`,
        userId: preBuyerId,
        courseId: preCourseId,
        couponId: preCouponId,
        amount: new Prisma.Decimal('100000.50'),
        discount: new Prisma.Decimal('10000.50'),
        total: new Prisma.Decimal('90000.00'),
        status: 'PENDING',
        paymentMethod: 'SEPAY_BANK_TRANSFER',
        paymentCode: prePaymentCode,
        expiresAt: new Date(Date.now() + 30 * 60000)
      }
    })

    // Reusing the pending checkout preserves existing amount/discount/total & VietQR untouched
    const reused = await createSepayOrderService(preBuyerId, { courseId: preCourseId })
    assert.equal(reused.reused, true)
    assert.equal(reused.order.id, preOrderId)
    assert.equal(reused.order.amount, 100000.5)
    assert.equal(reused.order.discount, 10000.5)
    assert.equal(reused.order.total, 90000)
    assert.equal(reused.payment?.amount, '90000')

    // Legitimately transferred funds (90,000 VND) STILL settle cleanly without being lost!
    const rawPayload = {
      id: nextSepayTxId(),
      gateway: 'MBBank',
      transactionDate: '2026-11-20 20:05:00',
      accountNumber: 'STEP0911ACC',
      subAccount: null,
      code: prePaymentCode,
      content: `Pay ${prePaymentCode}`,
      transferType: 'in',
      transferAmount: 90000,
      accumulated: 180000,
      referenceCode: `REF-${randomUUID().slice(0, 8)}`,
      description: 'Pre-existing pending order settlement'
    }
    const auth = authenticateSepayApiKeyPayment(Buffer.from(JSON.stringify(rawPayload), 'utf8'), 'Apikey step0911-test-key')
    const settled = await processSepayPayment(auth)
    assert.equal(settled.transaction?.status, 'SUCCESS')
    const orderAfter = await prisma.order.findUniqueOrThrow({ where: { id: preOrderId } })
    assert.equal(orderAfter.status, 'COMPLETED')
    assert.equal(orderAfter.amount.toFixed(2), '100000.50')
    assert.equal(orderAfter.discount.toFixed(2), '10000.50')
    assert.equal(orderAfter.total.toFixed(2), '90000.00')
    // Re-enable commission window for D4/D5 DB hardening checks
    const curDisabled = await commissionRepo.findCurrentActivationWindow()
    if (curDisabled && !curDisabled.enabled) {
      const reAt = new Date()
      await prisma.$transaction(async (tx) => {
        await commissionRepo.closeActivationWindow(curDisabled.id, reAt, tx)
        await commissionRepo.createActivationWindow(
          { enabled: true, effectiveFrom: reAt, effectiveUntil: null, changedById: adminId, reason: 'Re-enable for D4/D5' },
          tx
        )
      })
    }
  })

  // =========================================================================
  // PART 3: SECTION 6 ADDITIVE DATABASE INTEGRITY HARDENING TESTS (MIGRATION #19)
  // =========================================================================
  console.log('\n--- PART 3: Section 6 Additive Commission DB Hardening Tests (Migration #19) ---')

  await check('db', 'D1. Migration #19 GiST EXCLUDE constraints & deferred constraint trigger installed', async () => {
    const cons = await prisma.$queryRaw<Array<{ conname: string; contype: string }>>`
      SELECT conname, contype::text
        FROM pg_constraint
       WHERE conname IN ('excl_commission_activation_no_overlap', 'excl_commission_policies_no_overlap')
    `
    assert.equal(cons.length, 2)
    assert(cons.every((c) => c.contype === 'x'))

    const trgs = await prisma.$queryRaw<Array<{ tgname: string; tgdeferrable: boolean; tginitdeferred: boolean }>>`
      SELECT tgname, tgdeferrable, tginitdeferred
        FROM pg_trigger
       WHERE tgname = 'trg_teacher_earnings_require_release_ledger'
    `
    assert.equal(trgs.length, 1)
    assert.equal(trgs[0].tgdeferrable, true)
    assert.equal(trgs[0].tginitdeferred, true)
  })

  await check('db', 'D2. Concurrent READ COMMITTED overlapping CommissionActivationWindow inserts: GiST EXCLUDE allows exactly 1 winner and rejects 1 with 23P01', async () => {
    let tx1Inserted!: () => void
    let releaseTx1!: () => void
    const pTx1Inserted = new Promise<void>((r) => (tx1Inserted = r))
    const pReleaseTx1 = new Promise<void>((r) => (releaseTx1 = r))

    const tx1 = prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`
          INSERT INTO commission_activation_windows (id, enabled, effective_from, effective_until, changed_by_id, reason)
          VALUES (${randomUUID()}::uuid, false, '2026-10-01 00:00:00'::timestamp, '2026-10-10 00:00:00'::timestamp, ${adminId}::uuid, 'Concurrent Window 1')
        `
        tx1Inserted()
        await pReleaseTx1
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
    )

    await pTx1Inserted
    // Tx 2 runs concurrently BEFORE Tx 1 commits -> trigger IF EXISTS cannot see Tx 1's uncommitted row,
    // so PostgreSQL GiST EXCLUDE index blocks Tx 2 until Tx 1 commits, then rejects Tx 2 with 23P01!
    const tx2 = prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`
          INSERT INTO commission_activation_windows (id, enabled, effective_from, effective_until, changed_by_id, reason)
          VALUES (${randomUUID()}::uuid, true, '2026-10-05 00:00:00'::timestamp, '2026-10-15 00:00:00'::timestamp, ${adminId}::uuid, 'Concurrent Window 2 Overlap')
        `
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
    )

    await new Promise((r) => setTimeout(r, 150))
    releaseTx1()

    const results = await Promise.allSettled([tx1, tx2])
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined
    assert(rejected)
    assert.match(String(rejected.reason), /excl_commission_activation_no_overlap|23P01/i)
  })

  await check('db', 'D3. Concurrent READ COMMITTED overlapping CommissionPolicy inserts: GiST EXCLUDE allows exactly 1 winner and rejects 1 with 23P01', async () => {
    let tx1Inserted!: () => void
    let releaseTx1!: () => void
    const pTx1Inserted = new Promise<void>((r) => (tx1Inserted = r))
    const pReleaseTx1 = new Promise<void>((r) => (releaseTx1 = r))

    const tx1 = prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`
          INSERT INTO commission_policies (id, version, name, teacher_rate_bps, platform_rate_bps, holding_period_days, status, effective_from, effective_until, created_by_id)
          VALUES (${randomUUID()}::uuid, 91, 'Hist Policy A', 7000, 3000, 7, 'superseded'::commission_policy_statuses, '2026-09-01 00:00:00'::timestamp, '2026-09-10 00:00:00'::timestamp, ${adminId}::uuid)
        `
        tx1Inserted()
        await pReleaseTx1
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
    )

    await pTx1Inserted
    const tx2 = prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`
          INSERT INTO commission_policies (id, version, name, teacher_rate_bps, platform_rate_bps, holding_period_days, status, effective_from, effective_until, created_by_id)
          VALUES (${randomUUID()}::uuid, 92, 'Hist Policy B Overlap', 7000, 3000, 7, 'superseded'::commission_policy_statuses, '2026-09-05 00:00:00'::timestamp, '2026-09-15 00:00:00'::timestamp, ${adminId}::uuid)
        `
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
    )

    await new Promise((r) => setTimeout(r, 150))
    releaseTx1()

    const results = await Promise.allSettled([tx1, tx2])
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined
    assert(rejected)
    assert.match(String(rejected.reason), /excl_commission_policies_no_overlap|23P01/i)
  })

  await check('db', 'D4. TeacherEarning misattribution to another course owner or wrong course rejected by hardened insert trigger', async () => {
    const courseBId = randomUUID()
    await prisma.course.create({
      data: { id: courseBId, title: 'Teacher B Course', slug: `cb-${courseBId}`, authorId: teacherBId, status: 'APPROVED', price: 200000 }
    })

    // Seed completed SePay order for Teacher A's course99999Id
    const orderId = randomUUID()
    const ptId = randomUUID()
    const payCode = `DH${randomInt(10000000, 99999999)}`
    const now = new Date('2026-11-20T14:00:00.000Z')
    // Use current timestamp inside the enabled activation window for D4 trigger test
    const activeNow = new Date(Date.now() + 1000)
    await prisma.order.create({
      data: {
        id: orderId,
        code: `DH-${randomInt(1000000, 9999999)}`,
        userId: buyer3Id,
        courseId: course99999Id,
        amount: 99999,
        discount: 0,
        total: 99999,
        status: 'COMPLETED',
        paymentMethod: 'SEPAY_BANK_TRANSFER',
        paymentCode: payCode,
        paidAt: activeNow
      }
    })
    await prisma.paymentTransaction.create({
      data: {
        id: ptId,
        provider: 'sepay',
        sepayTransactionId: BigInt(nextSepayTxId()),
        orderId,
        accountNumber: 'STEP0911ACC',
        transferType: 'in',
        transferAmount: 99999,
        paymentCode: payCode,
        content: `Pay ${payCode}`,
        status: 'SUCCESS',
        rawPayload: { fixture: true },
        processedAt: activeNow
      }
    })
    void now

    // Attempt 1: Wrong teacherId (Teacher B instead of Teacher A who owns course99999Id) -> REJECTED!
    await expectRejection(
      () =>
        prisma.$transaction((tx) =>
          commissionRepo.createTeacherEarning(
            {
              orderId,
              paymentTransactionId: ptId,
              teacherId: teacherBId,
              courseId: course99999Id,
              originalCourseId: course99999Id,
              courseTitleSnapshot: 'Course 99999',
              commissionPolicyId: policyV1Id,
              commissionPolicyVersion: 1,
              holdingPeriodDaysSnapshot: 7,
              completionSource: 'SEPAY_WEBHOOK',
              paymentMethodSnapshot: 'SEPAY_BANK_TRANSFER',
              currency: 'VND',
              grossAmount: 99999,
              discountAmount: 0,
              commissionBase: 99999,
              teacherRateBps: 7000,
              platformRateBps: 3000,
              teacherAmount: 69999,
              platformAmount: 30000,
              status: 'PENDING',
              recognizedAt: activeNow,
              availableAt: new Date(activeNow.getTime() + 7 * 86_400_000)
            },
            tx
          )
        ),
      /TeacherEarning\.teacher_id must match the Course author/,
      'misattributed teacherId'
    )

    // Attempt 2: Wrong originalCourseId (Course B instead of Order.courseId = course99999Id) -> REJECTED!
    await expectRejection(
      () =>
        prisma.$transaction((tx) =>
          commissionRepo.createTeacherEarning(
            {
              orderId,
              paymentTransactionId: ptId,
              teacherId: teacherBId,
              courseId: courseBId,
              originalCourseId: courseBId,
              courseTitleSnapshot: 'Teacher B Course',
              commissionPolicyId: policyV1Id,
              commissionPolicyVersion: 1,
              holdingPeriodDaysSnapshot: 7,
              completionSource: 'SEPAY_WEBHOOK',
              paymentMethodSnapshot: 'SEPAY_BANK_TRANSFER',
              currency: 'VND',
              grossAmount: 99999,
              discountAmount: 0,
              commissionBase: 99999,
              teacherRateBps: 7000,
              platformRateBps: 3000,
              teacherAmount: 69999,
              platformAmount: 30000,
              status: 'PENDING',
              recognizedAt: activeNow,
              availableAt: new Date(activeNow.getTime() + 7 * 86_400_000)
            },
            tx
          )
        ),
      /TeacherEarning\.original_course_id must match Order\.course_id/,
      'mismatched originalCourseId'
    )
  })

  await check('db', 'D5. Deferred constraint trigger blocks silent PENDING -> AVAILABLE without EARNING_RELEASED ledger entry, and permits complete atomic release', async () => {
    const pendingEarning = await prisma.teacherEarning.findFirstOrThrow({
      where: { status: 'PENDING', teacherId: teacherAId }
    })

    // Silent status-only update WITHOUT EARNING_RELEASED ledger row -> REJECTED at COMMIT!
    await expectRejection(
      () =>
        prisma.$transaction(async (tx) => {
          await tx.teacherEarning.update({
            where: { id: pendingEarning.id },
            data: { status: 'AVAILABLE', releasedAt: new Date(pendingEarning.availableAt.getTime() + 60_000) }
          })
        }),
      /cannot transition PENDING -> AVAILABLE without a matching EARNING_RELEASED ledger entry/,
      'silent PENDING -> AVAILABLE without ledger'
    )

    // Verify status stayed PENDING
    const stillPending = await prisma.teacherEarning.findUniqueOrThrow({ where: { id: pendingEarning.id } })
    assert.equal(stillPending.status, 'PENDING')

    // Complete atomic workflow (UPDATE + EARNING_RELEASED in same transaction) -> COMMITS CLEANLY!
    await prisma.$transaction(async (tx) => {
      await tx.teacherEarning.update({
        where: { id: pendingEarning.id },
        data: { status: 'AVAILABLE', releasedAt: new Date(pendingEarning.availableAt.getTime() + 60_000) }
      })
      await commissionRepo.appendTeacherLedgerEntry(
        {
          teacherId: pendingEarning.teacherId,
          earningId: pendingEarning.id,
          entryType: 'EARNING_RELEASED',
          currency: 'VND',
          pendingDelta: pendingEarning.teacherAmount.neg(),
          availableDelta: pendingEarning.teacherAmount,
          idempotencyKey: `earning:${pendingEarning.id}:released`
        },
        tx
      )
    })

    const released = await prisma.teacherEarning.findUniqueOrThrow({ where: { id: pendingEarning.id } })
    assert.equal(released.status, 'AVAILABLE')
  })

  const total = unitPassed + dbPassed + integrationPassed
  console.log('\n====================================================================')
  console.log('STEP 09.1.1 MONETARY & INTEGRITY HARDENING SUMMARY')
  console.log(`  Unit checks passed:        ${unitPassed}`)
  console.log(`  DB hardening checks:       ${dbPassed}`)
  console.log(`  Integration checks passed: ${integrationPassed}`)
  console.log(`  TOTAL PASSED:              ${total}`)
  console.log(`  TOTAL FAILED:              ${failed}`)
  console.log('====================================================================')
  assert.equal(failed, 0, `${failed} STEP 09.1.1 checks failed`)
}

main()
  .catch((err) => {
    console.error('STEP 09.1.1 hardening suite failed:', err)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
