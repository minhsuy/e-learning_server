import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { z } from 'zod'
import { prisma } from '../src/config/prisma'

async function files(root: string): Promise<string[]> {
  try {
    const entries = await readdir(root, { withFileTypes: true })
    return (await Promise.all(entries.map(entry => entry.isDirectory() ? files(join(root, entry.name)) : Promise.resolve([join(root, entry.name)])))).flat()
  } catch { return [] }
}
async function main() {
  const db = new URL(process.env.DATABASE_URL ?? '')
  assert(process.env.NODE_ENV !== 'production')
  assert(['localhost', '127.0.0.1', '[::1]'].includes(db.hostname)); assert.equal(db.pathname, '/tmdemy')
  const recent = await prisma.paymentTransaction.findMany({ orderBy: { createdAt: 'desc' }, take: 30, include: { order: true } })
  const rows = await Promise.all(recent.map(async (payment) => {
    const event = await prisma.paymentWebhookEvent.findUnique({ where: { providerTransactionId: payment.sepayTransactionId } })
    const enrollment = payment.order?.courseId ? await prisma.enrollment.findUnique({ where: { userId_courseId: { userId: payment.order.userId, courseId: payment.order.courseId } } }) : null
    return { providerId: payment.sepayTransactionId.toString(), orderId: payment.orderId, gateway: payment.gateway,
      amount: payment.transferAmount.toFixed(0), ledger: payment.status, order: payment.order?.status,
      paidAt: payment.order?.paidAt, codeMatches: payment.paymentCode === payment.order?.paymentCode,
      amountMatches: payment.order?.total.eq(payment.transferAmount) ?? false,
      recipientMatchesCurrentConfig: payment.accountNumber === process.env.SEPAY_BANK_ACCOUNT,
      direction: payment.transferType, enrollment: enrollment?.status ?? null,
      inbox: event?.status ?? null, receivedAt: event?.receivedAt, processedAt: event?.processedAt,
      providerOriginIndependentlyVerified: false }
  }))
  console.log('RETAINED FINANCIAL EVIDENCE (no origin inference):', JSON.stringify(rows))
  try {
    const result = z.object({ tunnels: z.array(z.object({ public_url: z.string(), config: z.object({ addr: z.string() }) })) }).parse(await fetch('http://127.0.0.1:4040/api/tunnels', { signal: AbortSignal.timeout(3000) }).then(r => r.json()))
    console.log('Current HTTPS tunnel origins:', JSON.stringify(result.tunnels.filter(t => t.public_url.startsWith('https://')).map(t => ({ origin: t.public_url, upstreamPort3002: /:3002\/?$/.test(t.config.addr) }))))
    const tunnel = result.tunnels.find(t => t.public_url.startsWith('https://') && /:3002\/?$/.test(t.config.addr))
    if (tunnel) {
      const before = await prisma.paymentWebhookEvent.count()
      const response = await fetch(tunnel.public_url + '/api/payments/sepay/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10000) })
      console.log('Public unauthenticated routing check:', JSON.stringify({ httpStatus: response.status, noStore: response.headers.get('cache-control') === 'no-store', inboxCountUnchanged: await prisma.paymentWebhookEvent.count() === before }))
    }
    const logs = z.object({ requests: z.array(z.object({ start: z.string().optional(), request: z.object({ uri: z.string(), raw: z.string().optional() }), response: z.object({ status_code: z.number().optional() }).optional() })) }).parse(await fetch('http://127.0.0.1:4040/api/requests/http', { signal: AbortSignal.timeout(3000) }).then(r => r.json()))
    const ingress = logs.requests.filter(r => r.request.uri.split('?')[0] === '/api/payments/sepay/webhook').map(r => {
      let providerId: string | null = null
      try {
        const decoded = Buffer.from(r.request.raw ?? '', 'base64').toString('utf8')
        const body = z.object({ id: z.union([z.string(), z.number()]) }).parse(JSON.parse(decoded.slice(decoded.indexOf('\r\n\r\n') + 4)))
        providerId = String(body.id)
      } catch { /* Do not reflect raw requests or Authorization. */ }
      return { timestamp: r.start, httpStatus: r.response?.status_code, providerId, ledgerMatch: rows.some(row => row.providerId === providerId) }
    })
    console.log('Retained public ingress evidence (does not prove provider origin):', JSON.stringify(ingress))
  } catch { console.log('Tunnel inspection/delivery correlation unavailable; provider origin NOT VERIFIED') }

  const secretNames = ['SEPAY_API_KEY', 'SEPAY_RECONCILIATION_API_TOKEN', 'API_TOKEN_SEPAY', 'JWT_SECRECT_ACCESS_TOKEN', 'JWT_SECRECT_REFRESH_TOKEN']
  const scan = [...await files('../e-learning/.next/static'), ...await files('docs'), ...await files('../e-learning/docs'), ...await files('../e-learning/api'), ...await files('api'), '.env.example', '../e-learning/.env.example'].filter(path => /\.(js|json|md|log)$/.test(path) || path.endsWith('.env.example'))
  const findings: { file: string; variable: string }[] = []
  for (const file of scan) {
    const data = await readFile(file, 'utf8')
    for (const variable of secretNames) {
      const value = process.env[variable]
      if (value && value.length >= 8 && data.includes(value)) findings.push({ file, variable })
    }
  }
  console.log('Actual configured secret-value scan (values never printed):', JSON.stringify({ scannedFiles: scan.length, findings }))
  for (const cwd of ['.', '../e-learning']) {
    const tracked = execFileSync('git.exe', ['ls-files', '--', '.env*'], { cwd, encoding: 'utf8' }).trim().split(/\r?\n/).filter(Boolean)
    console.log('Tracked environment file names:', JSON.stringify({ repo: cwd, tracked }))
  }
  console.log('Configuration scope:', JSON.stringify({ nodeEnvProduction: process.env.NODE_ENV === 'production', bankConfigPresent: Boolean(process.env.SEPAY_BANK_ACCOUNT), inboundKeyPresent: Boolean(process.env.SEPAY_API_KEY), reconciliationTokenPresent: Boolean(process.env.SEPAY_RECONCILIATION_API_TOKEN), explicitRuntimePaymentModeProvided: false }))
}
main().catch(() => { console.error('Read-only evidence audit failed; no secrets reflected'); process.exitCode = 1 }).finally(() => prisma.$disconnect())
