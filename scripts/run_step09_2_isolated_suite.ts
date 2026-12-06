/**
 * STEP 09.2 — Master Isolated Verification & Full 14-Suite Regression Orchestrator
 *
 * SAFETY: Never mutates `/tmdemy`! Creates dedicated isolated local PostgreSQL test databases
 * (all cleanly dropped in `finally`) and writes logs under `docs/commission/logs/STEP_09_2_*.log`.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prisma } from '~/config/prisma'

const MIGRATIONS_AFTER_17 = new Set([
  '20261120194500_add_commission_foundation',
  '20261120203000_harden_commission_integrity',
  '20261120210000_commission_recognition_coordination_and_invariants'
])
const MIGRATION_20 = '20261120210000_commission_recognition_coordination_and_invariants'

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
  await writeFile(`docs/commission/logs/STEP_09_2_${logName}.log`, output, 'utf8')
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

async function stageMigrationsExcluding(exclude: Set<string>, expectedCount: number) {
  const tempRoot = await mkdtemp(join(tmpdir(), `tmdemy-step092-base${expectedCount}-`))
  const prismaDir = join(tempRoot, 'prisma')
  const migDir = join(prismaDir, 'migrations')
  await mkdir(migDir, { recursive: true })
  await cp('prisma/schema.prisma', join(prismaDir, 'schema.prisma'))
  const entries = await readdir('prisma/migrations')
  let count = 0
  for (const entry of entries) {
    if (exclude.has(entry)) continue
    await cp(join('prisma/migrations', entry), join(migDir, entry), { recursive: true })
    if (entry !== 'migration_lock.toml') count++
  }
  assert.equal(count, expectedCount, `Expected ${expectedCount} staged migrations, got ${count}`)
  return { tempRoot, schemaPath: join(prismaDir, 'schema.prisma') }
}

async function main() {
  const baseDb = new URL(process.env.DATABASE_URL ?? '')
  assert(process.env.NODE_ENV !== 'production', 'Refusing to run in production')
  assert(['localhost', '127.0.0.1', '[::1]'].includes(baseDb.hostname), 'Isolated DB must be local')
  assert.equal(baseDb.pathname, '/tmdemy', 'Runner must derive isolated DBs from /tmdemy')

  const suffix = () => randomUUID().replaceAll('-', '').slice(0, 12)
  const step092Db = `tmdemy_step092_test_${suffix()}`
  const upg19to20Db = `tmdemy_step092_upg_${suffix()}`
  const step091Db = `tmdemy_step091_test_${suffix()}`
  const step091UpgDb = `tmdemy_step091_upg_${suffix()}`
  const step0911Db = `tmdemy_step0911_test_${suffix()}`
  const reg072Db = `tmdemy_step072_test_${suffix()}`
  const reg082Db = `tmdemy_step082_test_${suffix()}`
  const reg085Db = `tmdemy_step085_test_${suffix()}`

  const createdDbs: string[] = []
  const tempDirs: string[] = []
  const snap17Path = join(tmpdir(), `${step091UpgDb}-snap.json`)

  try {
    // -----------------------------------------------------------------------
    // 1. Clean 20-Migration Install + STEP 09.2 Commission Recognition Suite
    // -----------------------------------------------------------------------
    console.log(`\n=== [1/6] STEP 09.2 Commission Engine, Concurrency & Recovery Suite (${step092Db}) ===`)
    const env092 = await createTempDb(step092Db, baseDb)
    createdDbs.push(step092Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'clean20_migrate_deploy', env092)
    await runCmd('npx.cmd --no-install prisma migrate status', 'clean20_migrate_status', env092)
    const res092 = await runCmd(
      'npx.cmd --no-install tsx scripts/test_step09_2_commission_recognition.ts',
      'commission_recognition_suite',
      env092
    )
    console.log(res092.output.split('\n').slice(-12).join('\n'))

    // -----------------------------------------------------------------------
    // 2. Upgrade 19 -> 20 Verification (from STEP 09.1.1 baseline to STEP 09.2)
    // -----------------------------------------------------------------------
    console.log(`\n=== [2/6] Upgrade 19 -> 20 Migration Verification (${upg19to20Db}) ===`)
    const base19 = await stageMigrationsExcluding(new Set([MIGRATION_20]), 19)
    tempDirs.push(base19.tempRoot)
    const envUpg19 = await createTempDb(upg19to20Db, baseDb)
    createdDbs.push(upg19to20Db)
    await runCmd(`npx.cmd --no-install prisma migrate deploy --schema=${base19.schemaPath}`, 'upg19_deploy_19', envUpg19)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'upg19_deploy_20', envUpg19)
    await runCmd('npx.cmd --no-install prisma migrate status', 'upg19_status_20', envUpg19)

    // -----------------------------------------------------------------------
    // 3. STEP 09.1 & STEP 09.1.1 Commission Regression Suites (on 20-Migration Schema)
    // -----------------------------------------------------------------------
    console.log(`\n=== [3/6] STEP 09.1 & STEP 09.1.1 Commission Regressions (${step091Db}, ${step091UpgDb}, ${step0911Db}) ===`)
    const env091 = await createTempDb(step091Db, baseDb)
    createdDbs.push(step091Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg091_migrate_deploy', env091)
    await runCmd('npx.cmd --no-install tsx scripts/test_step09_1_commission_foundation.ts', 'reg_test_step09_1_commission_foundation', env091)

    const base17 = await stageMigrationsExcluding(MIGRATIONS_AFTER_17, 17)
    tempDirs.push(base17.tempRoot)
    const env091Upg = await createTempDb(step091UpgDb, baseDb)
    createdDbs.push(step091UpgDb)
    await runCmd(`npx.cmd --no-install prisma migrate deploy --schema=${base17.schemaPath}`, 'reg091upg_deploy_17', env091Upg)
    await runCmd(`npx.cmd --no-install tsx scripts/test_step09_1_upgrade_preservation.ts --seed-baseline ${snap17Path}`, 'reg091upg_seed', env091Upg)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg091upg_deploy_20', env091Upg)
    await runCmd(`npx.cmd --no-install tsx scripts/test_step09_1_upgrade_preservation.ts --verify-upgraded ${snap17Path}`, 'reg_test_step09_1_upgrade_preservation', env091Upg)

    const env0911 = await createTempDb(step0911Db, baseDb)
    createdDbs.push(step0911Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg0911_migrate_deploy', env0911)
    await runCmd('npx.cmd --no-install tsx scripts/test_step09_1_1_monetary_hardening.ts', 'reg_test_step09_1_1_monetary_hardening', env0911)

    // -----------------------------------------------------------------------
    // 4. Existing 9 Payment, Commerce & Teacher Regressions (on 20-Migration Schema)
    // -----------------------------------------------------------------------
    console.log(`\n=== [4/6] Existing Payment, Commerce & Teacher Regressions (${reg072Db}) ===`)
    const env072 = { ...(await createTempDb(reg072Db, baseDb)), STEP081: 'true' }
    createdDbs.push(reg072Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg072_migrate_deploy', env072)
    await runCmd('npx.cmd --no-install tsx scripts/run_step07_2_isolated_regressions.ts --seed', 'reg072_seed', env072)
    await runCmd('npx.cmd --no-install tsx scripts/run_step08_2_isolated_suite.ts --seed-zero-teacher', 'reg072_seed_zero_teacher', env072)
    for (const suite of [
      'test_step03_sepay_payment_core',
      'test_step04_sepay_webhook',
      'test_step05_payment_reliability',
      'test_order_eligibility',
      'test_step07_2_payment_instructions',
      'test_step07_3_acceptance',
      'test_step08_1_commerce',
      'test_step08_1_admin_http',
      'test_teacher_statistics_suite'
    ]) {
      await runCmd(`npx.cmd --no-install tsx scripts/${suite}.ts`, `reg_${suite}`, env072)
    }

    // -----------------------------------------------------------------------
    // 5. STEP 08.2 Financial Analytics Regression
    // -----------------------------------------------------------------------
    console.log(`\n=== [5/6] STEP 08.2 Financial Analytics Regression (${reg082Db}) ===`)
    const env082 = await createTempDb(reg082Db, baseDb)
    createdDbs.push(reg082Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg082_migrate_deploy', env082)
    await runCmd('npx.cmd --no-install tsx scripts/test_step08_2_financial_analytics.ts', 'reg_test_step08_2_financial_analytics', env082)

    // -----------------------------------------------------------------------
    // 6. STEP 08.5 Acceptance & Reconciliation Regression
    // -----------------------------------------------------------------------
    console.log(`\n=== [6/6] STEP 08.5 Acceptance & Reconciliation Regression (${reg085Db}) ===`)
    const env085 = await createTempDb(reg085Db, baseDb)
    createdDbs.push(reg085Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg085_migrate_deploy', env085)
    await runCmd('npx.cmd --no-install tsx scripts/test_step08_5_acceptance_reconciliation.ts', 'reg_test_step08_5_acceptance_reconciliation', env085)

    console.log('\n====================================================================')
    console.log('ALL STEP 09.2 ENGINE, UPGRADE & 14 REGRESSION SUITES PASSED!')
    console.log('Isolated DBs used (all dropped on exit; dev DB /tmdemy UNTOUCHED):')
    console.log(`  STEP 09.2 Engine DB:    ${step092Db}`)
    console.log(`  Upgrade 19->20 DB:      ${upg19to20Db}`)
    console.log(`  Reg STEP 09.1 DB:       ${step091Db}`)
    console.log(`  Reg STEP 09.1 Upg DB:   ${step091UpgDb}`)
    console.log(`  Reg STEP 09.1.1 DB:     ${step0911Db}`)
    console.log(`  Reg Payment/072 DB:     ${reg072Db}`)
    console.log(`  Reg Analytics/082 DB:   ${reg082Db}`)
    console.log(`  Reg Acceptance/085 DB:  ${reg085Db}`)
    console.log('====================================================================')
  } finally {
    for (const d of tempDirs) await rm(d, { recursive: true, force: true }).catch(() => {})
    await rm(snap17Path, { force: true }).catch(() => {})
    for (const dbName of createdDbs) await dropTempDb(dbName)
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error('STEP 09.2 isolated orchestrator FAILED:', err)
  process.exitCode = 1
})
