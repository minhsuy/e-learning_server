import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import jwt from 'jsonwebtoken'
import { prisma } from '../src/config/prisma'
import { getSepayConfig } from '../src/services/sepay.service'
import { orderPublicSchema } from '../src/models/order.model'
import { z, ZodError } from 'zod'

// Hash full protected rows privately, including BigInt provider identities.
const protectedSnapshot = async () => {
  const rows = await prisma.$transaction([
    prisma.order.findMany({ orderBy: { id: 'asc' } }),
    prisma.coupon.findMany({ orderBy: { id: 'asc' } }),
    prisma.couponCourse.findMany({ orderBy: [{ couponId: 'asc' }, { courseId: 'asc' }] }),
    prisma.enrollment.findMany({ orderBy: [{ userId: 'asc' }, { courseId: 'asc' }] }),
    prisma.paymentTransaction.findMany({ orderBy: { id: 'asc' } }),
    prisma.paymentWebhookEvent.findMany({ orderBy: { id: 'asc' } })
  ])
  return createHash('sha256')
    .update(JSON.stringify(rows, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value)))
    .digest('hex')
}

// Uses the owner's environment unchanged. Never prints JWTs, recipient data or QR URLs.
async function main() {
  const db = new URL(process.env.DATABASE_URL ?? '')
  assert(process.env.NODE_ENV !== 'production')
  assert(['localhost', '127.0.0.1', '[::1]'].includes(db.hostname))
  assert(/^\/(tmdemy|[A-Za-z0-9_]*test[A-Za-z0-9_]*)$/.test(db.pathname))
  await prisma.$queryRaw`SELECT 1`
  console.log('PostgreSQL SELECT 1: PASS')
  let validConfig = true
  try {
    getSepayConfig()
    console.log('Configuration validation: PASS (existing Zod schema)')
  } catch (error: unknown) {
    if (!(error instanceof ZodError)) throw error
    validConfig = false
    console.log(
      'Configuration validation: ' + JSON.stringify(error.issues.map((i) => ({ path: i.path, code: i.code })))
    )
  }
  const ids = [randomUUID(), randomUUID()]
  const courseId = randomUUID()
  const before = await Promise.all([prisma.order.count(), prisma.enrollment.count()])
  const originalSnapshot = await protectedSnapshot()
  let firstOrderId: string | undefined
  try {
    for (const [index, id] of ids.entries()) {
      await prisma.user.create({
        data: {
          id,
          email: `${id}@checkout-config.invalid`,
          username: `checkout-config-${index}`,
          password: 'not-a-login-hash'
        }
      })
    }
    await prisma.course.create({
      data: {
        id: courseId,
        title: 'Checkout config verification fixture',
        slug: `checkout-config-${courseId}`,
        authorId: ids[0],
        status: 'APPROVED',
        price: 100000
      }
    })
    const secret = process.env.JWT_SECRECT_ACCESS_TOKEN
    assert(secret, 'Backend JWT configuration required')
    const token = jwt.sign({ userId: ids[1], role: 'USER' }, secret, { expiresIn: '2m' })
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await fetch(`http://127.0.0.1:${process.env.PORT}/api/payments/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ courseId }),
        signal: AbortSignal.timeout(15000)
      })
      const body: unknown = await response.json()
      console.log(`Real configured backend checkout attempt ${attempt + 1}: HTTP ${response.status}`)
      if (!validConfig) {
        assert.equal(response.status, 503)
        assert.deepEqual(body, { success: false, error: 'Payment service temporarily unavailable' })
        assert.equal(await prisma.order.count({ where: { userId: ids[1], courseId } }), 0)
        console.log('Invalid configuration reproduced; transaction created no Order: PASS')
      } else {
        // Reuse application schemas rather than reflecting the raw response.
        // No existing QR response schema exists; this test projection checks only
        // the transport fields required for recipient/amount/content assertions.
        const paymentInfoSchema = z.object({
          qrUrl: z.string().url(),
          transferContent: z.string(),
          paymentCode: z.string(),
          amount: z.string(),
          expiresAt: z.string().datetime(),
          bankAccount: z.object({ bankName: z.string(), accountNumber: z.string(), accountName: z.string() })
        })
        // Domain timestamps are Date objects before JSON serialization. Only
        // select the existing model fields this HTTP diagnostic consumes.
        const checkoutOrderSchema = orderPublicSchema.pick({ id: true, total: true, paymentCode: true })
        const result = z
          .object({
            success: z.literal(true),
            data: z.object({ order: checkoutOrderSchema, payment: paymentInfoSchema, reused: z.boolean() })
          })
          .parse(body)
        assert.equal(response.status, attempt === 0 ? 201 : 200)
        assert.equal(result.data.reused, attempt === 1)
        const order = await prisma.order.findUniqueOrThrow({ where: { id: result.data.order.id } })
        const qr = new URL(result.data.payment.qrUrl)
        const config = getSepayConfig()
        if (attempt === 0) firstOrderId = order.id
        else assert.equal(order.id, firstOrderId)
        assert.equal(order.userId, ids[1])
        assert.equal(order.courseId, courseId)
        assert.equal(order.status, 'PENDING')
        assert.equal(order.paymentMethod, 'SEPAY_BANK_TRANSFER')
        assert.equal(order.paidAt, null)
        assert.equal(result.data.order.total, Number(order.total))
        assert.equal(result.data.order.paymentCode, order.paymentCode)
        assert.match(order.paymentCode ?? '', /^DH\d{8}$/)
        assert.equal(qr.protocol, 'https:')
        assert.equal(qr.hostname, 'img.vietqr.io')
        assert.equal(qr.pathname, `/image/${config.bankBin}-${config.bankAccount}-${config.qrTemplate}.svg`)
        assert.equal(qr.searchParams.get('amount'), order.total.toFixed(0))
        assert.equal(qr.searchParams.get('addInfo'), order.paymentCode)
        assert.equal(qr.searchParams.get('accountName'), config.accountName)
        assert.equal(qr.searchParams.size, 3)
        assert.equal(qr.username, '')
        assert.equal(qr.password, '')
        assert.equal(qr.hash, '')
        assert.equal(result.data.payment.paymentCode, order.paymentCode)
        assert.equal(result.data.payment.amount, order.total.toFixed(0))
        assert.equal(result.data.payment.bankAccount.bankName, config.bankBin)
        assert.equal(result.data.payment.bankAccount.accountNumber, config.bankAccount)
        assert.equal(result.data.payment.bankAccount.accountName, config.accountName)
        assert.equal(result.data.payment.transferContent, order.paymentCode)
        assert(order.expiresAt)
        assert.equal(result.data.payment.expiresAt, order.expiresAt.toISOString())
        assert.equal(order.expiresAt.getTime() - order.createdAt.getTime(), config.expiryMinutes * 60000)
        assert.equal(await prisma.order.count({ where: { userId: ids[1], courseId } }), 1)
        console.log('Same pending Order/paymentCode/QR recipient/name/amount/content/encoding/template/expiry: PASS')
      }
      assert.equal(await prisma.enrollment.count({ where: { userId: ids[1], courseId } }), 0)
      console.log('No enrollment before payment: PASS')
    }
  } finally {
    await prisma.notification.deleteMany({ where: { senderId: { in: ids } } })
    await prisma.order.deleteMany({ where: { userId: ids[1], courseId } })
    await prisma.course.deleteMany({ where: { id: courseId } })
    await prisma.user.deleteMany({ where: { id: { in: ids } } })
    assert.deepEqual(await Promise.all([prisma.order.count(), prisma.enrollment.count()]), before)
    assert.equal(await protectedSnapshot(), originalSnapshot)
    console.log('Exact generated fixture cleanup and original counts: PASS')
    console.log('Original Orders/Coupons/CouponCourses/Enrollments/payment transactions/webhook rows unchanged: PASS')
  }
}
main()
  .catch(() => {
    console.error('Verification failed (details suppressed to protect environment/response data)')
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
