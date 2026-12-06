/**
 * STEP 09.1.1 — Master Isolated Verification & Regression Orchestrator
 *
 * SAFETY: Never mutates `/tmdemy`! Creates fresh temporary isolated PostgreSQL databases
 * (all dropped on exit) and writes execution logs to `docs/commission/logs/STEP_09_1_1_*.log`:
 *   1. `tmdemy_step0911_test_<12hex>` — Clean 19-migration install + `test_step09_1_1_monetary_hardening.ts`
 *   2. `tmdemy_step072_test_<12hex>`  — Clean 19-migration install + 9 existing payment/commerce/teacher regressions
 *   3. `tmdemy_step082_test_<12hex>`  — Clean 19-migration install + STEP 08.2 financial analytics regression
 *   4. `tmdemy_step085_test_<12hex>`  — Clean 19-migration install + STEP 08.5 acceptance & reconciliation regression
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { prisma } from '~/config/prisma'

async function runCmd(
  commandText: string,
  logName: string,
  env: NodeJS.ProcessEnv
): Promise<{ code: number; output: string; elapsedMs: number }> {
  const chunks: Buffer[] = []
  const startedAt = Date.now()
  const code = await new Promise<number>((resolve, reject) => {
    const child = spawn('cmd.exe', ['/d', '/s', '/c', commandText], { env, windowsHide: true })
    child.stdout.on('data', (d: Buffer) => chunks.push(d))
    child.stderr.on('data', (d: Buffer) => chunks.push(d))
    child.on('error', reject)
    child.on('exit', (c) => resolve(c ?? 1))
  })
  const elapsedMs = Date.now() - startedAt
  const output = Buffer.concat(chunks).toString('utf8')
  await mkdir('docs/commission/logs', { recursive: true })
  await writeFile(`docs/commission/logs/STEP_09_1_1_${logName}.log`, output, 'utf8')
  console.log(`[${logName}] exit=${code} (${elapsedMs}ms)`)
  assert.equal(code, 0, `Command failed (${logName}):\n${output.slice(-2500)}`)
  return { code, output, elapsedMs }
}

async function createTempDb(dbName: string, baseDb: URL): Promise<NodeJS.ProcessEnv> {
  await prisma.$executeRawUnsafe(`CREATE DATABASE "${dbName}"`)
  const url = new URL(baseDb.toString())
  url.pathname = '/' + dbName
  return { ...process.env, DATABASE_URL: url.toString(), NODE_ENV: 'test' }
}

async function dropTempDb(dbName: string) {
  try {
    await prisma.$executeRawUnsafe(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${dbName}' AND pid <> pg_backend_pid()`
    )
    await prisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${dbName}"`)
  } catch (err) {
    console.warn(`[WARN] Could not drop temp DB ${dbName}:`, err)
  }
}

async function main() {
  const baseDb = new URL(process.env.DATABASE_URL ?? '')
  assert(process.env.NODE_ENV !== 'production', 'Refusing to run in production')
  assert(['localhost', '127.0.0.1', '[::1]'].includes(baseDb.hostname), 'Isolated DB must be local')
  assert.equal(baseDb.pathname, '/tmdemy', 'Runner must derive isolated DBs from /tmdemy')

  const suffix = () => randomUUID().replaceAll('-', '').slice(0, 12)
  const hardenDbName = `tmdemy_step0911_test_${suffix()}`
  const reg072DbName = `tmdemy_step072_test_${suffix()}`
  const reg082DbName = `tmdemy_step082_test_${suffix()}`
  const reg085DbName = `tmdemy_step085_test_${suffix()}`
  const createdDbs: string[] = []

  try {
    // 1. Clean 19-migration install + STEP 09.1.1 Monetary & Integrity Hardening Suite
    console.log(`\n=== [1/4] STEP 09.1.1 Monetary & Integrity Hardening Suite (${hardenDbName}) ===`)
    const hardenEnv = await createTempDb(hardenDbName, baseDb)
    createdDbs.push(hardenDbName)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'harden_migrate_deploy', hardenEnv)
    await runCmd('npx.cmd --no-install prisma migrate status', 'harden_migrate_status', hardenEnv)
    const hardenRes = await runCmd(
      'npx.cmd --no-install tsx scripts/test_step09_1_1_monetary_hardening.ts',
      'monetary_hardening_suite',
      hardenEnv
    )
    console.log(hardenRes.output.split('\n').slice(-10).join('\n'))

    // 2. Existing 9 Payment/Commerce/Teacher Regressions on 19-migration schema
    console.log(`\n=== [2/4] Existing Payment, Commerce & Teacher Regressions (${reg072DbName}) ===`)
    const reg072Env = { ...(await createTempDb(reg072DbName, baseDb)), STEP081: 'true' }
    createdDbs.push(reg072DbName)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg072_migrate_deploy', reg072Env)
    await runCmd('npx.cmd --no-install tsx scripts/run_step07_2_isolated_regressions.ts --seed', 'reg072_seed', reg072Env)
    await runCmd(
      'npx.cmd --no-install tsx scripts/run_step08_2_isolated_suite.ts --seed-zero-teacher',
      'reg072_seed_zero_teacher',
      reg072Env
    )
    const reg072Suites = [
      'test_step03_sepay_payment_core',
      'test_step04_sepay_webhook',
      'test_step05_payment_reliability',
      'test_order_eligibility',
      'test_step07_2_payment_instructions',
      'test_step07_3_acceptance',
      'test_step08_1_commerce',
      'test_step08_1_admin_http',
      'test_teacher_statistics_suite'
    ]
    for (const suite of reg072Suites) {
      await runCmd(`npx.cmd --no-install tsx scripts/${suite}.ts`, `reg_${suite}`, reg072Env)
    }

    // 3. STEP 08.2 Exact Financial Analytics Regression
    console.log(`\n=== [3/4] STEP 08.2 Financial Analytics Regression (${reg082DbName}) ===`)
    const reg082Env = await createTempDb(reg082DbName, baseDb)
    createdDbs.push(reg082DbName)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg082_migrate_deploy', reg082Env)
    await runCmd(
      'npx.cmd --no-install tsx scripts/test_step08_2_financial_analytics.ts',
      'reg_test_step08_2_financial_analytics',
      reg082Env
    )

    // 4. STEP 08.5 Acceptance & Reconciliation Regression
    console.log(`\n=== [4/4] STEP 08.5 Acceptance & Reconciliation Regression (${reg085DbName}) ===`)
    const reg085Env = await createTempDb(reg085DbName, baseDb)
    createdDbs.push(reg085DbName)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg085_migrate_deploy', reg085Env)
    await runCmd(
      'npx.cmd --no-install tsx scripts/test_step08_5_acceptance_reconciliation.ts',
      'reg_test_step08_5_acceptance_reconciliation',
      reg085Env
    )

    console.log('\n====================================================================')
    console.log('ALL STEP 09.1.1 HARDENING & 11 REGRESSION SUITES PASSED!')
    console.log('Isolated DBs used (all dropped on exit; dev DB /tmdemy UNTOUCHED):')
    console.log(`  Hardening DB:       ${hardenDbName}`)
    console.log(`  Regressions 072 DB: ${reg072DbName}`)
    console.log(`  Regressions 082 DB: ${reg082DbName}`)
    console.log(`  Regressions 085 DB: ${reg085DbName}`)
    console.log('====================================================================')
  } finally {
    for (const dbName of createdDbs) {
      await dropTempDb(dbName)
    }
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error('STEP 09.1.1 isolated orchestrator FAILED:', err)
  process.exitCode = 1
})
