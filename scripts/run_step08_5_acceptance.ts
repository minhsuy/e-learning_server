/**
 * STEP 08.5 — Isolated Acceptance & Full Local Browser E2E Orchestrator
 *
 * 1. Creates dedicated empty PostgreSQL DB: tmdemy_step085_test_<12hex> (dev DB /tmdemy untouched)
 * 2. Runs `prisma migrate deploy` on the isolated DB
 * 3. Runs `test_step08_5_acceptance_reconciliation.ts --serve-for-browser <manifest>`
 *    (executes all 14 cross-layer acceptance/reconciliation/security assertions, then serves Express on 127.0.0.1:3185)
 * 4. Runs `verify_step08_5_browser_e2e.mjs` (headless Edge CDP against real Next.js + isolated Express)
 * 5. Shuts down isolated Express and drops ONLY the temporary `tmdemy_step085_test_<12hex>` database.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prisma } from '../src/config/prisma'

function runSyncLike(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number; output: string }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    const child = spawn(cmd, args, { env, windowsHide: true })
    child.stdout.on('data', (d: Buffer) => {
      chunks.push(d)
      process.stdout.write(d)
    })
    child.stderr.on('data', (d: Buffer) => {
      chunks.push(d)
      process.stderr.write(d)
    })
    child.on('error', reject)
    child.on('exit', (code) => resolve({ code: code ?? 1, output: Buffer.concat(chunks).toString('utf8') }))
  })
}

async function main() {
  const baseDb = new URL(process.env.DATABASE_URL ?? '')
  assert(process.env.NODE_ENV !== 'production', 'Refusing to run in production')
  assert(['localhost', '127.0.0.1', '[::1]'].includes(baseDb.hostname), 'Isolated DB must be local')
  assert.equal(baseDb.pathname, '/tmdemy', 'Runner must start from dev DATABASE_URL to derive isolated DB')

  const dbName = `tmdemy_step085_test_${randomUUID().replaceAll('-', '').slice(0, 12)}`
  assert(/^tmdemy_step085_test_[a-f0-9]{12}$/.test(dbName))
  const isoUrl = new URL(baseDb.toString())
  isoUrl.pathname = '/' + dbName
  const isoEnv: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: isoUrl.toString(),
    NODE_ENV: 'test',
    STEP085_BACKEND_PORT: '3185'
  }
  const manifestPath = join(tmpdir(), `${dbName}-manifest.json`)

  await mkdir('docs/payment/logs', { recursive: true })
  console.log(`\n[STEP 08.5] Creating isolated PostgreSQL database: ${dbName}`)
  await prisma.$executeRawUnsafe(`CREATE DATABASE "${dbName}"`)

  let serverChild: ReturnType<typeof spawn> | undefined
  try {
    console.log(`[STEP 08.5] Deploying Prisma migrations to ${dbName}...`)
    const mig = await runSyncLike('cmd.exe', ['/d', '/s', '/c', 'npx.cmd --no-install prisma migrate deploy'], isoEnv)
    await writeFile('docs/payment/logs/STEP_08_5_migrations.log', mig.output, 'utf8')
    assert.equal(mig.code, 0, 'Prisma migrate deploy failed on isolated DB')

    console.log(`[STEP 08.5] Running Backend Acceptance, Financial Reconciliation & Security Suite...`)
    const backendChunks: Buffer[] = []
    serverChild = spawn(
      'cmd.exe',
      ['/d', '/s', '/c', `npx.cmd --no-install tsx scripts/test_step08_5_acceptance_reconciliation.ts --serve-for-browser`],
      { env: { ...isoEnv, STEP085_MANIFEST_PATH: manifestPath }, windowsHide: true }
    )

    const ready = await new Promise<boolean>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timeout waiting for STEP085_E2E_READY')), 60000)
      const onData = (d: Buffer) => {
        backendChunks.push(d)
        process.stdout.write(d)
        if (d.toString('utf8').includes('STEP085_E2E_READY')) {
          clearTimeout(timer)
          resolve(true)
        }
      }
      serverChild!.stdout?.on('data', onData)
      serverChild!.stderr?.on('data', (d: Buffer) => {
        backendChunks.push(d)
        process.stderr.write(d)
      })
      serverChild!.on('exit', (code) => {
        clearTimeout(timer)
        resolve(code === 0 ? false : (reject(new Error(`Backend acceptance exited early with code ${code}`)), false))
      })
    })
    assert.equal(ready, true, 'Isolated backend failed to enter E2E ready state')
    await writeFile('docs/payment/logs/STEP_08_5_backend_acceptance.log', Buffer.concat(backendChunks).toString('utf8'), 'utf8')

    console.log(`\n[STEP 08.5] Running Full Local Browser E2E Suite (Headless Edge CDP)...`)
    const browserRes = await runSyncLike(
      'node',
      ['scripts/verify_step08_5_browser_e2e.mjs'],
      { ...process.env, STEP085_MANIFEST_PATH: manifestPath, STEP085_FRONTEND_URL: 'http://localhost:3000' }
    )
    await writeFile('docs/payment/logs/STEP_08_5_browser_e2e.log', browserRes.output, 'utf8')
    assert.equal(browserRes.code, 0, 'Browser E2E suite failed')

    console.log(`\n[STEP 08.5] ALL BACKEND ACCEPTANCE + RECONCILIATION + SECURITY + BROWSER E2E CHECKS PASSED!`)
  } finally {
    if (serverChild && serverChild.pid) {
      await runSyncLike('taskkill', ['/PID', String(serverChild.pid), '/T', '/F'], process.env).catch(() => {})
      await new Promise((r) => setTimeout(r, 400))
    }
    await rm(manifestPath, { force: true }).catch(() => {})
    try {
      await prisma.$executeRawUnsafe(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${dbName}' AND pid <> pg_backend_pid()`
      )
      await prisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${dbName}"`)
      console.log(`[STEP 08.5] Dropped temporary isolated database: ${dbName} (dev DB 'tmdemy' untouched)`)
    } catch (dropErr) {
      console.warn(`[STEP 08.5] Could not drop temp DB ${dbName}:`, dropErr)
    }
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error('STEP 08.5 orchestrator failed:', err)
  process.exit(1)
})
