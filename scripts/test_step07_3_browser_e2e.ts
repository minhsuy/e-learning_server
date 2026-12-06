import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import http from 'node:http'
import bcrypt from 'bcryptjs'
import { prisma } from '../src/config/prisma'
import { createApp } from '../src/app'
import { createSepayOrderService } from '../src/services/sepayOrder.service'
import { createSepayWebhookWorker } from '../src/services/sepayWebhookWorker.service'

const users = [randomUUID(), randomUUID()], courseId = randomUUID()
const providerId = BigInt(Date.now()) * 1000n + 73n
const snapshot = async () => createHash('sha256').update(JSON.stringify(await prisma.$transaction([
  prisma.order.findMany({ orderBy: { id: 'asc' } }), prisma.enrollment.findMany({ orderBy: { id: 'asc' } }),
  prisma.paymentTransaction.findMany({ orderBy: { id: 'asc' } }), prisma.paymentWebhookEvent.findMany({ orderBy: { id: 'asc' } })
]), (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value)).digest('hex')
async function main() {
  const db = new URL(process.env.DATABASE_URL ?? '')
  assert(process.env.NODE_ENV !== 'production'); assert(['localhost', '127.0.0.1', '[::1]'].includes(db.hostname))
  assert(/^\/tmdemy_step072_test_[a-f0-9]{12}$/.test(db.pathname))
  process.env.JWT_SECRECT_ACCESS_TOKEN = randomUUID(); process.env.JWT_SECRECT_REFRESH_TOKEN = randomUUID()
  process.env.SEPAY_API_KEY = randomUUID(); process.env.SEPAY_BANK_BIN = '970422'
  process.env.SEPAY_BANK_ACCOUNT = 'STEP073LOCAL'; process.env.SEPAY_BANK_ACCOUNT_NAME = 'LOCAL E2E FIXTURE'
  process.env.SEPAY_PAYMENT_CODE_PREFIX = 'DH'; process.env.SEPAY_PAYMENT_EXPIRY_MINUTES = '30'
  const before = await snapshot()
  const server = http.createServer(createApp())
  const worker = createSepayWebhookWorker({ enabled: true, pollIntervalMs: 100, batchSize: 1, concurrency: 1, maxAttempts: 3 }, [providerId])
  try {
    const password = randomUUID() + '!Test7', slug = `step073-local-e2e-${courseId}`
    await prisma.user.create({ data: { id: users[0], email: `${users[0]}@local-e2e.invalid`, username: 'Local E2E author', password: 'not-a-login-hash', isVerified: true, role: 'TEACHER' } })
    await prisma.user.create({ data: { id: users[1], email: `${users[1]}@local-e2e.invalid`, username: 'Local E2E student', password: await bcrypt.hash(password, 10), isVerified: true } })
    await prisma.course.create({ data: { id: courseId, authorId: users[0], title: 'Local browser payment acceptance', slug, status: 'APPROVED', price: 100000 } })
    const chapter = await prisma.chapter.create({ data: { courseId, title: 'Acceptance chapter' } })
    const lesson = await prisma.lesson.create({ data: { chapterId: chapter.id, courseId, authorId: users[0], title: 'Acceptance learning text', slug: 'acceptance-learning-text', type: 'TEXT', content: '<p>Acceptance learning text</p>' } })
    const purchase = await createSepayOrderService(users[1], { courseId })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address(); assert(address && typeof address !== 'string')
    worker.start()
    const manifest = join(tmpdir(), `tmdemy-step073-isolated-${courseId}.json`)
    await writeFile(manifest, JSON.stringify({ authorId: users[0], buyerId: users[1], courseId, lessonId: lesson.id, orderId: purchase.order.id, email: `${users[1]}@local-e2e.invalid`, password, slug }), { mode: 0o600 })
    const code = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(process.execPath, ['scripts/verify_step07_3_browser.mjs'], { windowsHide: true, stdio: 'inherit', env: { ...process.env, PAYMENT_ACCEPTANCE_BACKEND_URL: `http://127.0.0.1:${address.port}`, PAYMENT_ACCEPTANCE_FIXTURE_MANIFEST: manifest, PAYMENT_LOCAL_SETTLEMENT_KEY: process.env.SEPAY_API_KEY, PAYMENT_LOCAL_PROVIDER_ID: providerId.toString() } })
      child.on('error', reject); child.on('exit', resolve)
    })
    assert.equal(code, 0)
    const order = await prisma.order.findUniqueOrThrow({ where: { id: purchase.order.id } })
    assert.equal(order.status, 'COMPLETED'); assert(order.paidAt)
    assert.equal((await prisma.paymentTransaction.findUniqueOrThrow({ where: { sepayTransactionId: providerId } })).status, 'SUCCESS')
    assert.equal((await prisma.paymentWebhookEvent.findUniqueOrThrow({ where: { providerTransactionId: providerId } })).status, 'PROCESSED')
    assert.equal(await prisma.enrollment.count({ where: { userId: users[1], courseId, status: 'ACTIVE' } }), 1)
    assert.equal((await prisma.course.findUniqueOrThrow({ where: { id: courseId } })).sold, 1)
    assert.equal(await prisma.notification.count({ where: { receiverId: users[1], relatedId: order.id } }), 1)
    console.log('PASS Exact SUCCESS/COMPLETED/ACTIVE association; one sold/notification despite duplicate delivery')
  } finally {
    await worker.stop()
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
    await prisma.paymentWebhookEvent.deleteMany({ where: { providerTransactionId: providerId } })
    await prisma.paymentTransaction.deleteMany({ where: { sepayTransactionId: providerId } })
    await prisma.notification.deleteMany({ where: { OR: [{ senderId: { in: users } }, { receiverId: { in: users } }] } })
    await prisma.conversation.deleteMany({ where: { courseId } })
    await prisma.enrollment.deleteMany({ where: { userId: { in: users } } })
    await prisma.order.deleteMany({ where: { userId: { in: users } } })
    await prisma.course.deleteMany({ where: { id: courseId } })
    await prisma.user.deleteMany({ where: { id: { in: users } } })
    assert.equal(await snapshot(), before)
    console.log('PASS Exact local synthetic E2E cleanup; original isolated snapshot preserved')
  }
}
main().catch((error: unknown) => { console.error('Local isolated E2E failed:', error instanceof Error ? error.message : 'Unknown failure'); process.exitCode = 1 }).finally(() => prisma.$disconnect())
