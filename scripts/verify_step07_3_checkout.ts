import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { z } from 'zod'
import { prisma } from '../src/config/prisma'
import { getSepayConfig } from '../src/services/sepay.service'

const manifestPath = join(tmpdir(), 'tmdemy-step07-3-local.json')
let stage = 'environment guards'
const manifestSchema = z.object({
  buyerId: z.string().uuid(), authorId: z.string().uuid(), courseId: z.string().uuid(),
  slug: z.string(), email: z.string(), password: z.string(), orderId: z.string().uuid().optional()
})
async function main() {
  const db = new URL(process.env.DATABASE_URL ?? '')
  assert(process.env.NODE_ENV !== 'production')
  assert(['localhost', '127.0.0.1', '[::1]'].includes(db.hostname))
  assert(/^\/(tmdemy|[A-Za-z0-9_]*test[A-Za-z0-9_]*)$/.test(db.pathname))
  if (process.argv.includes('--inspect')) {
    const fixture = manifestSchema.parse(JSON.parse(await readFile(manifestPath, 'utf8')))
    assert(fixture.orderId)
    const order = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } })
    assert(order.paymentCode, 'Retained fixture must have a payment code')
    const payments = await prisma.paymentTransaction.findMany({ where: { orderId: order.id } })
    const events = await prisma.paymentWebhookEvent.findMany({ where: { OR: [
      { providerTransactionId: { in: payments.map(p => p.sepayTransactionId) } },
      { payload: { path: ['code'], equals: order.paymentCode } }
    ] } })
    console.log(JSON.stringify({ orderId: order.id, paymentCode: order.paymentCode, amount: order.total.toFixed(0), status: order.status, paidAt: order.paidAt, expiresAt: order.expiresAt,
      transactions: payments.map(p => ({ providerId: p.sepayTransactionId.toString(), status: p.status, notes: p.notes, accountMatches: p.accountNumber === getSepayConfig().bankAccount, codeMatches: p.paymentCode === order.paymentCode, amountMatches: p.transferAmount.eq(order.total), direction: p.transferType })),
      inbox: events.map(e => ({ providerId: e.providerTransactionId.toString(), status: e.status, receivedAt: e.receivedAt, processedAt: e.processedAt, attempts: e.attemptCount })),
      enrollments: await prisma.enrollment.findMany({ where: { userId: fixture.buyerId, courseId: fixture.courseId }, select: { status: true } }),
      sold: (await prisma.course.findUniqueOrThrow({ where: { id: fixture.courseId } })).sold,
      studentNotifications: await prisma.notification.count({ where: { receiverId: fixture.buyerId, relatedId: order.id } }) }, null, 2))
    return
  }
  // A retained manifest makes re-runs reuse the exact authorized local fixture.
  let fixture: z.infer<typeof manifestSchema>
  try { fixture = manifestSchema.parse(JSON.parse(await readFile(manifestPath, 'utf8'))) }
  catch (error: unknown) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
    const buyerId = randomUUID(), authorId = randomUUID(), courseId = randomUUID()
    fixture = { buyerId, authorId, courseId, slug: `step07-3-${courseId}`, email: `${buyerId}@step073.invalid`, password: randomUUID() + '!Qa7' }
    await prisma.$transaction(async tx => {
      await tx.user.create({ data: { id: authorId, email: `${authorId}@step07.invalid`, username: 'STEP07 fixture author', password: 'not-a-login-hash', isVerified: true } })
      await tx.user.create({ data: { id: buyerId, email: fixture.email, username: 'STEP07 local student', password: await bcrypt.hash(fixture.password, 10), isVerified: true } })
      await tx.course.create({ data: { id: courseId, slug: fixture.slug, title: 'STEP 07.3 local payment acceptance', authorId, status: 'APPROVED', price: 100000, description: 'Local acceptance fixture. No provider simulation or real transfer.' } })
    })
    await writeFile(manifestPath, JSON.stringify(fixture), { mode: 0o600 })
  }
  const base = 'http://localhost:3002'
  stage = 'real password login'
  const login = await fetch(base + '/api/users/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: fixture.email, password: fixture.password }), signal: AbortSignal.timeout(15000) })
  assert.equal(login.status, 200, 'Fixture login must return 200')
  const auth = z.object({ success: z.literal(true), access_token: z.string() }).parse(await login.json())
  console.log('Actual password login for generated local student: HTTP 200')
  for (let attempt = 0; attempt < 2; attempt++) {
    stage = `checkout attempt ${attempt + 1}`
    const response = await fetch(base + '/api/payments/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.access_token}` }, body: JSON.stringify({ courseId: fixture.courseId }), signal: AbortSignal.timeout(15000) })
    const result = z.object({ data: z.object({ reused: z.boolean(), order: z.object({ id: z.string().uuid() }), payment: z.object({ qrUrl: z.string(), amount: z.string(), paymentCode: z.string(), transferContent: z.string(), expiresAt: z.string() }) }) }).parse(await response.json())
    assert.equal(response.status, fixture.orderId ? 200 : 201)
    if (fixture.orderId) assert.equal(result.data.order.id, fixture.orderId)
    fixture.orderId = result.data.order.id
    await writeFile(manifestPath, JSON.stringify(fixture), { mode: 0o600 })
    const order = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } })
    assert.equal(order.status, 'PENDING'); assert.equal(order.paymentMethod, 'SEPAY_BANK_TRANSFER')
    assert.equal(order.userId, fixture.buyerId); assert.equal(order.courseId, fixture.courseId)
    assert.equal(order.total.toFixed(0), '100000'); assert.equal(order.paidAt, null)
    assert.match(order.paymentCode ?? '', /^DH[0-9]{8}$/)
    const config = getSepayConfig(), qr = new URL(result.data.payment.qrUrl)
    assert.equal(qr.origin, 'https://img.vietqr.io')
    assert.equal(qr.pathname, `/image/${config.bankBin}-${config.bankAccount}-${config.qrTemplate}.svg`)
    assert.equal(qr.searchParams.get('accountName'), config.accountName)
    assert.equal(qr.searchParams.get('amount'), order.total.toFixed(0))
    assert.equal(qr.searchParams.get('addInfo'), order.paymentCode)
    assert.equal(result.data.payment.transferContent, order.paymentCode)
    assert.equal(result.data.payment.paymentCode, order.paymentCode)
    assert.equal(result.data.payment.amount, order.total.toFixed(0))
    assert.equal(result.data.payment.expiresAt, order.expiresAt?.toISOString())
    assert.equal(order.expiresAt!.getTime() - order.createdAt.getTime(), 1800000)
    assert.equal(await prisma.order.count({ where: { userId: fixture.buyerId, courseId: fixture.courseId } }), 1)
    assert.equal(await prisma.enrollment.count({ where: { userId: fixture.buyerId, courseId: fixture.courseId } }), 0)
    const recovery = await fetch(`${base}/api/payments/orders/${order.id}/instructions`, { headers: { Authorization: `Bearer ${auth.access_token}` }, signal: AbortSignal.timeout(15000) })
    assert.equal(recovery.status, 200)
    assert.equal(recovery.headers.get('cache-control'), 'no-store')
    const restored = z.object({ data: z.object({ order: z.object({ id: z.string(), total: z.number() }), payment: z.object({ qrUrl: z.string(), paymentCode: z.string(), amount: z.string(), expiresAt: z.string() }) }) }).parse(await recovery.json())
    assert.equal(restored.data.order.id, order.id); assert.equal(restored.data.order.total, Number(order.total))
    assert.deepEqual(restored.data.payment, { qrUrl: result.data.payment.qrUrl, paymentCode: order.paymentCode, amount: order.total.toFixed(0), expiresAt: order.expiresAt!.toISOString() })
    console.log(`Checkout ${attempt + 1}: HTTP ${response.status}; exact pending Order/QR/amount/expiry/no enrollment PASS`)
  }
  const secret = process.env.JWT_SECRECT_ACCESS_TOKEN
  assert(secret)
  const otherStudentToken = jwt.sign({ userId: fixture.authorId, role: 'USER' }, secret, { expiresIn: '2m' })
  const deniedStatus = await fetch(`${base}/api/payments/orders/${fixture.orderId}/status`, {
    headers: { Authorization: `Bearer ${otherStudentToken}` }, signal: AbortSignal.timeout(10000)
  })
  assert.equal(deniedStatus.status, 403)
  const deniedAdmin = await fetch(`${base}/api/payments/admin/diagnostics`, {
    headers: { Authorization: `Bearer ${auth.access_token}` }, signal: AbortSignal.timeout(10000)
  })
  assert.equal(deniedAdmin.status, 403)
  console.log('Real HTTP cross-student status and student admin diagnostics: 403/403 PASS (other fixture identity uses server-signed test JWT)')
  console.log('Actual readonly instructions GET restores original code/amount/recipient/QR/deadline: PASS')
  console.log('Retained pending local fixture:', JSON.stringify({ orderId: fixture.orderId, amountVnd: 100000, checkoutUrl: `http://localhost:3100/checkout?course=${fixture.slug}` }))
  console.log('Private fixture login manifest retained in OS temp; no credentials printed. No external transfer initiated.')
}
main().catch((error: unknown) => {
  console.error('STEP07.2 recovery verification failed:', stage, error instanceof Error ? error.name : 'unknown')
  if (error && typeof error === 'object' && 'actual' in error && typeof error.actual === 'number') console.error('Actual numeric HTTP/assertion value:', error.actual)
  process.exitCode = 1
}).finally(() => prisma.$disconnect())
