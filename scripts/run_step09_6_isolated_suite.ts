import 'dotenv/config'
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { cp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { prisma } from '~/config/prisma'

/**
 * TMDEMY — STEP 09.6 FINAL ACCEPTANCE & FULL CROSS-PHASE REGRESSION ORCHESTRATOR
 *
 * Runs STEP 09.6 5-Stage E2E Acceptance + ALL 18 existing Backend suites
 * (STEP 03 through STEP 09.4) on isolated ephemeral PostgreSQL 16.11 DBs.
 * Drops every temp DB in finally and leaves local dev DB `tmdemy` 100% untouched.
 */

const LOG_DIR = path.resolve(process.cwd(), 'docs', 'commission', 'logs')

const runCmd = async (command: string, label: string, env: NodeJS.ProcessEnv): Promise<string> => {
  const started = Date.now()
  let stdout = ''
  let exitCode = 0
  try {
    stdout = execSync(command, {
      cwd: process.cwd(),
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 25 * 1024 * 1024
    })
  } catch (err: unknown) {
    const e = err as { status?: number; stdout?: string; stderr?: string; message?: string }
    exitCode = e.status ?? 1
    stdout = `${e.stdout ?? ''}\n${e.stderr ?? ''}\n${e.message ?? ''}`
  }
  await writeFile(path.join(LOG_DIR, `STEP_09_6_${label}.log`), stdout, 'utf8')
  console.log(`[${label}] exit=${exitCode} (${Date.now() - started}ms)`)
  assert.equal(exitCode, 0, `Command failed (${label}):\n${stdout.slice(-2000)}`)
  return stdout
}

const createTempDb = async (dbName: string, baseUrl: URL): Promise<NodeJS.ProcessEnv> => {
  await prisma.$executeRawUnsafe(`CREATE DATABASE "${dbName}"`)
  const tempUrl = new URL(baseUrl.toString())
  tempUrl.pathname = `/${dbName}`
  return {
    ...process.env,
    DATABASE_URL: tempUrl.toString(),
    NODE_ENV: 'test',
    JWT_SECRECT_ACCESS_TOKEN: process.env.JWT_SECRECT_ACCESS_TOKEN || 'step096-test-jwt-secret',
    SEPAY_API_KEY: process.env.SEPAY_API_KEY || 'test-sepay-api-key-step096',
    SEPAY_BANK_BIN: process.env.SEPAY_BANK_BIN || '970422',
    SEPAY_BANK_ACCOUNT: process.env.SEPAY_BANK_ACCOUNT || '0123456789',
    SEPAY_BANK_ACCOUNT_NAME: process.env.SEPAY_BANK_ACCOUNT_NAME || 'TMDEMY ACCEPTANCE',
    SEPAY_PAYMENT_CODE_PREFIX: process.env.SEPAY_PAYMENT_CODE_PREFIX || 'DH',
    SEPAY_PAYMENT_EXPIRY_MINUTES: process.env.SEPAY_PAYMENT_EXPIRY_MINUTES || '30'
  }
}

const dropTempDb = async (dbName: string): Promise<void> => {
  await prisma
    .$executeRawUnsafe(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${dbName}' AND pid <> pg_backend_pid()`
    )
    .catch(() => {})
  await prisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${dbName}"`).catch(() => {})
}

const createTempPrismaCopyWithout = async (excludeMigrations: string[]): Promise<{ dir: string; schemaPath: string }> => {
  const dir = path.join(tmpdir(), `tmdemy-step096-prisma-${randomBytes(6).toString('hex')}`)
  await cp(path.resolve(process.cwd(), 'prisma'), dir, { recursive: true })
  for (const mig of excludeMigrations) {
    await rm(path.join(dir, 'migrations', mig), { recursive: true, force: true })
  }
  return { dir, schemaPath: path.join(dir, 'schema.prisma') }
}

async function main(): Promise<void> {
  assert(process.env.DATABASE_URL, 'DATABASE_URL is required')
  await mkdir(LOG_DIR, { recursive: true })

  const baseDb = new URL(process.env.DATABASE_URL)
  const suffix = randomBytes(6).toString('hex')
  const createdDbs: string[] = []
  const tempDirs: string[] = []
  const snap17Path = path.join(tmpdir(), `step096-snap17-${suffix}.json`)

  const step096Db = `tmdemy_step096_test_${suffix}`
  const step094Db = `tmdemy_step094_test_${suffix}`
  const step093Db = `tmdemy_step093_test_${suffix}`
  const corruptDb = `tmdemy_step093_corrupt_${suffix}`
  const step092Db = `tmdemy_step092_test_${suffix}`
  const step091Db = `tmdemy_step091_test_${suffix}`
  const step091UpgDb = `tmdemy_step091_upg_${suffix}`
  const step0911Db = `tmdemy_step0911_test_${suffix}`
  const reg072Db = `tmdemy_step072_test_${suffix}`
  const reg082Db = `tmdemy_step082_test_${suffix}`
  const reg085Db = `tmdemy_step085_test_${suffix}`

  try {
    // 1. STEP 09.6 5-Stage Final E2E Acceptance Suite
    console.log(`\n=== [1/4] STEP 09.6 Final E2E Acceptance Suite (${step096Db}) ===`)
    const env096 = await createTempDb(step096Db, baseDb)
    createdDbs.push(step096Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'clean20_migrate_deploy', env096)
    const out096 = await runCmd(
      'npx.cmd --no-install tsx scripts/test_step09_6_final_acceptance.ts',
      'final_acceptance',
      env096
    )
    console.log(out096.split('\n').slice(-12).join('\n'))

    // 2. All PHASE 09 Commission Suites (STEP 09.1 -> STEP 09.4)
    console.log(`\n=== [2/4] PHASE 09 Commission Regression Suites (STEP 09.1 -> STEP 09.4) ===`)
    const env094 = await createTempDb(step094Db, baseDb)
    createdDbs.push(step094Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg094_migrate_deploy', env094)
    await runCmd('npx.cmd --no-install tsx scripts/test_step09_4_earnings_apis.ts', 'reg_test_step09_4_earnings_apis', env094)

    const env093 = await createTempDb(step093Db, baseDb)
    createdDbs.push(step093Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg093_migrate_deploy', env093)
    await runCmd('npx.cmd --no-install tsx scripts/test_step09_3_ledger_wallet_release.ts', 'reg_test_step09_3_ledger_wallet_release', env093)

    const envCorrupt = await createTempDb(corruptDb, baseDb)
    createdDbs.push(corruptDb)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg093_corrupt_migrate_deploy', envCorrupt)
    await runCmd('npx.cmd --no-install tsx scripts/test_step09_3_ledger_wallet_release.ts --corruption-mode', 'reg_test_step09_3_corruption', envCorrupt)

    const env092 = await createTempDb(step092Db, baseDb)
    createdDbs.push(step092Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg092_migrate_deploy', env092)
    await runCmd('npx.cmd --no-install tsx scripts/test_step09_2_commission_recognition.ts', 'reg_test_step09_2_commission_recognition', env092)

    const env091 = await createTempDb(step091Db, baseDb)
    createdDbs.push(step091Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg091_migrate_deploy', env091)
    await runCmd('npx.cmd --no-install tsx scripts/test_step09_1_commission_foundation.ts', 'reg_test_step09_1_commission_foundation', env091)

    const base17 = await createTempPrismaCopyWithout([
      '20261120194500_add_commission_foundation',
      '20261120203000_harden_commission_integrity',
      '20261120210000_commission_recognition_coordination_and_invariants'
    ])
    tempDirs.push(base17.dir)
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

    // 3. Payment, Commerce & Teacher Regressions (9 suites)
    console.log(`\n=== [3/4] Existing Payment, Commerce & Teacher Regressions (${reg072Db}) ===`)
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

    // 4. Financial Analytics & Acceptance Regressions (2 suites)
    console.log(`\n=== [4/4] STEP 08.2 Financial Analytics & STEP 08.5 Acceptance Regressions ===`)
    const env082 = await createTempDb(reg082Db, baseDb)
    createdDbs.push(reg082Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg082_migrate_deploy', env082)
    await runCmd('npx.cmd --no-install tsx scripts/test_step08_2_financial_analytics.ts', 'reg_test_step08_2_financial_analytics', env082)

    const env085 = await createTempDb(reg085Db, baseDb)
    createdDbs.push(reg085Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg085_migrate_deploy', env085)
    await runCmd('npx.cmd --no-install tsx scripts/test_step08_5_acceptance_reconciliation.ts', 'reg_test_step08_5_acceptance_reconciliation', env085)

    console.log('\n====================================================================')
    console.log('ALL STEP 09.6 FINAL ACCEPTANCE & 18 CROSS-PHASE REGRESSION SUITES PASSED!')
    console.log('Isolated DBs used (all dropped on exit; dev DB /tmdemy UNTOUCHED):')
    for (const d of createdDbs) console.log(`  - ${d}`)
    console.log('====================================================================')
  } finally {
    for (const d of tempDirs) await rm(d, { recursive: true, force: true }).catch(() => {})
    await rm(snap17Path, { force: true }).catch(() => {})
    for (const dbName of createdDbs) await dropTempDb(dbName)
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error('STEP 09.6 final acceptance orchestrator FAILED:', err)
  process.exitCode = 1
})
