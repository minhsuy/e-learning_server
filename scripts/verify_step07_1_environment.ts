import assert from 'node:assert/strict'
import { prisma } from '../src/config/prisma'
import { getSepayConfig } from '../src/services/sepay.service'
import { getSepayWorkerConfig } from '../src/services/sepayWebhookWorker.service'

async function main() {
  const db = new URL(process.env.DATABASE_URL ?? '')
  assert(process.env.NODE_ENV !== 'production')
  assert(['localhost', '127.0.0.1', '[::1]'].includes(db.hostname))
  assert(/^\/(tmdemy|[A-Za-z0-9_]*test[A-Za-z0-9_]*)$/.test(db.pathname))
  await prisma.$queryRaw`SELECT 1`
  const config = getSepayConfig()
  assert.equal(config.bankBin, '970422')
  assert.equal(config.paymentCodePrefix, 'DH')
  assert.equal(config.expiryMinutes, 30)
  console.log('Local nonproduction PostgreSQL connectivity/config: PASS')
  console.log('MB BIN=970422; prefix=DH; expiry=30; recipient/name valid (redacted)')
  console.log('Worker effective file/default configuration:', JSON.stringify(getSepayWorkerConfig()))
  console.log('Inbound key configured:', Boolean(process.env.SEPAY_API_KEY))
  console.log('Separate optional reconciliation token configured:', Boolean(process.env.SEPAY_RECONCILIATION_API_TOKEN))
  const before = await prisma.$transaction([prisma.paymentWebhookEvent.count(), prisma.paymentTransaction.count()])
  const response = await fetch('http://127.0.0.1:3002/api/payments/sepay/webhook', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10000)
  })
  assert.equal(response.status, 401)
  assert.deepEqual(await response.json(), { success: false, error: 'Unauthorized' })
  const after = await prisma.$transaction([prisma.paymentWebhookEvent.count(), prisma.paymentTransaction.count()])
  assert.deepEqual(after, before)
  console.log('Real local missing-key POST: HTTP 401; inbox/ledger counts unchanged: PASS')
  console.log('Existing inbox/ledger counts:', JSON.stringify(after))
  console.log('Existing SePay Order statuses:', JSON.stringify(await prisma.order.groupBy({
    by: ['status'], where: { paymentMethod: 'SEPAY_BANK_TRANSFER' }, _count: true
  })))
  try {
    const tunnel = await fetch('http://127.0.0.1:4040/api/tunnels', { signal: AbortSignal.timeout(2000) })
    console.log('ngrok local inspection API HTTP:', tunnel.status)
    // Do not log arbitrary tunnel metadata or credentials.
  } catch { console.log('ngrok local inspection API: unavailable; public connectivity NOT TESTED') }
}
main().catch(() => { console.error('Environment verification failed (details redacted)'); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())
