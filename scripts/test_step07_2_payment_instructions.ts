import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import http from 'node:http'
import jwt from 'jsonwebtoken'
import { prisma } from '../src/config/prisma'
import { createApp } from '../src/app'
import { createSepayOrderService } from '../src/services/sepayOrder.service'

const users = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
const courseId = randomUUID(), secret = randomUUID()
const ids: string[] = []
let base = '', passed = 0
const token = (index: number, role = 'USER') => jwt.sign({ userId: users[index], role }, secret, { expiresIn: '5m' })
const snapshot = async () => createHash('sha256').update(JSON.stringify(await prisma.$transaction([
  prisma.order.findMany({ orderBy: { id: 'asc' } }), prisma.enrollment.findMany({ orderBy: { id: 'asc' } }),
  prisma.coupon.findMany({ orderBy: { id: 'asc' } }), prisma.paymentTransaction.findMany({ orderBy: { id: 'asc' } }),
  prisma.paymentWebhookEvent.findMany({ orderBy: { id: 'asc' } })
]), (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value)).digest('hex')
async function check(name: string, work: () => Promise<void>) { await work(); passed++; console.log(`PASS ${name}`) }
async function get(id: string, bearer?: string) {
  const response = await fetch(`${base}/api/payments/orders/${id}/instructions`, {
    headers: bearer ? { Authorization: `Bearer ${bearer}` } : {}, signal: AbortSignal.timeout(10000)
  })
  return { response, body: await response.json() }
}
async function main() {
  const db = new URL(process.env.DATABASE_URL ?? '')
  assert(process.env.NODE_ENV !== 'production')
  assert(['localhost', '127.0.0.1', '[::1]'].includes(db.hostname))
  assert(/^\/(tmdemy|[A-Za-z0-9_]*test[A-Za-z0-9_]*)$/.test(db.pathname))
  process.env.JWT_SECRECT_ACCESS_TOKEN = secret
  process.env.SEPAY_BANK_BIN = '970422'
  process.env.SEPAY_BANK_ACCOUNT = 'STEP072ACCOUNT'
  process.env.SEPAY_BANK_ACCOUNT_NAME = 'LOCAL FIXTURE ONLY'
  process.env.SEPAY_PAYMENT_CODE_PREFIX = 'DH'
  process.env.SEPAY_PAYMENT_EXPIRY_MINUTES = '30'
  const original = await snapshot()
  const server = http.createServer(createApp())
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address(); assert(address && typeof address !== 'string')
  base = `http://127.0.0.1:${address.port}`
  try {
    for (const [i, id] of users.entries()) await prisma.user.create({ data: { id, email: `${id}@step072.invalid`, username: 'STEP072 fixture', password: 'fixture-not-a-login', role: i === 3 ? 'ADMIN' : 'USER' } })
    await prisma.course.create({ data: { id: courseId, authorId: users[0], slug: `step072-${courseId}`, title: 'Instructions endpoint fixture', status: 'APPROVED', price: 100000 } })
    const checkout = await createSepayOrderService(users[1], { courseId })
    const id = checkout.order.id; ids.push(id)
    const before = await snapshot()
    await check('01 Owner restores exact persisted instructions without writes', async () => {
      const { response, body } = await get(id, token(1)); assert.equal(response.status, 200)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.equal(body.data.order.id, id); assert.equal(body.data.status.orderId, id)
      assert.equal(body.data.payment.paymentCode, checkout.payment?.paymentCode)
      assert.equal(body.data.payment.amount, '100000'); assert.equal(body.data.order.total, 100000)
      assert.deepEqual(body.data.payment, checkout.payment)
      assert.equal(body.data.payment.bankAccount.accountNumber, 'STEP072ACCOUNT')
      assert.equal(await snapshot(), before)
    })
    await check('02 Anonymous and invalid JWT denied', async () => {
      assert.equal((await get(id)).response.status, 401)
      assert.equal((await get(id, 'invalid')).response.status, 401)
    })
    await check('03 Other student and forged ADMIN claim denied', async () => {
      for (const role of ['USER', 'ADMIN']) {
        const { response, body } = await get(id, token(2, role)); assert.equal(response.status, 403)
        assert.equal(body.data, undefined); assert(!JSON.stringify(body).includes('STEP072ACCOUNT'))
      }
    })
    await check('04 Persisted active ADMIN allowed', async () => { assert.equal((await get(id, token(3))).response.status, 200) })
    await check('05 Missing Order and invalid UUID', async () => {
      assert.equal((await get(randomUUID(), token(1))).response.status, 404)
      assert.equal((await get('invalid', token(1))).response.status, 400)
    })
    await check('06 Repeated reads preserve total/code/deadline/enrollment/ledger', async () => {
      for (let i = 0; i < 3; i++) assert.equal((await get(id, token(1))).response.status, 200)
      assert.equal(await snapshot(), before)
      assert.equal(await prisma.enrollment.count({ where: { userId: users[1], courseId } }), 0)
    })
    await check('07 Expired fixture returns null instructions and expired status', async () => {
      await prisma.order.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } })
      const snap = await snapshot(), { body } = await get(id, token(1))
      assert.equal(body.data.status.paymentState, 'expired'); assert.equal(body.data.payment, null)
      assert.equal(await snapshot(), snap)
    })
    await check('08 Completed fixture returns null instructions, no invented entitlement', async () => {
      await prisma.order.update({ where: { id }, data: { status: 'COMPLETED', paidAt: new Date() } })
      const snap = await snapshot(), { body } = await get(id, token(1))
      assert.equal(body.data.status.paymentState, 'completed'); assert.equal(body.data.payment, null)
      assert.equal(body.data.status.courseAccessGranted, false); assert.equal(await snapshot(), snap)
    })
    await check('09 Rejected fixture returns no stale QR', async () => {
      await prisma.order.update({ where: { id }, data: { status: 'REJECTED' } })
      const { body } = await get(id, token(1)); assert.equal(body.data.status.paymentState, 'rejected'); assert.equal(body.data.payment, null)
    })
    await check('10 Legacy manual pending fixture exposes no bank config', async () => {
      await prisma.order.update({ where: { id }, data: { status: 'PENDING', paymentMethod: 'MANUAL_BANK_TRANSFER', expiresAt: null } })
      const { body } = await get(id, token(1)); assert.equal(body.data.payment, null)
    })
    await check('11 Manual-review synthetic ledger blocks QR', async () => {
      await prisma.order.update({ where: { id }, data: { paymentMethod: 'SEPAY_BANK_TRANSFER', expiresAt: new Date(Date.now() + 60000) } })
      await prisma.paymentTransaction.create({ data: { sepayTransactionId: BigInt(Date.now()) * 1000n, orderId: id, accountNumber: 'STEP072ACCOUNT', transferType: 'in', transferAmount: 1, content: 'local negative fixture', status: 'PENDING_MANUAL_REVIEW', rawPayload: {} } })
      const snap = await snapshot(), { body } = await get(id, token(1))
      assert.equal(body.data.status.paymentState, 'manual_review'); assert.equal(body.data.payment, null); assert.equal(await snapshot(), snap)
    })
    await check('12 Inactive owner denied before returning recipient', async () => {
      await prisma.user.update({ where: { id: users[1] }, data: { status: 'INACTIVE' } })
      assert.equal((await get(id, token(1))).response.status, 401)
    })
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    // Only generated UUIDs in this run. These are synthetic fixtures, never provider deliveries.
    await prisma.paymentTransaction.deleteMany({ where: { orderId: { in: ids } } })
    await prisma.notification.deleteMany({ where: { relatedId: { in: ids } } })
    await prisma.order.deleteMany({ where: { userId: { in: users }, courseId } })
    await prisma.course.deleteMany({ where: { id: courseId } })
    await prisma.user.deleteMany({ where: { id: { in: users } } })
    assert.equal(await snapshot(), original)
    console.log('PASS Exact fixture cleanup restores original financial/business rows')
  }
  console.log(`RESULT ${passed} endpoint cases passed; original snapshots preserved`)
}
main().catch(() => { console.error('Instructions suite failed; inspect exact local fixtures/config (details redacted)'); process.exitCode = 1 }).finally(() => prisma.$disconnect())
