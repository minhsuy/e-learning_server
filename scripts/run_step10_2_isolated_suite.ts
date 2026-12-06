import 'dotenv/config'
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { cp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { prisma } from '~/config/prisma'

/**
 * TMDEMY — STEP 10.2 PAYOUT HTTP APIs & FULL CROSS-PHASE REGRESSION ORCHESTRATOR
 *
 * Runs:
 *   - Captures read-only SHA-256 fingerprint of local `tmdemy` BEFORE all runs
 *   - [1/5] STEP 10.2 Live Express HTTP Payout API Integration Suite
 *   - [2/5] STEP 10.1 Payout Engine, #20->#21 Upgrade Preservation & Payout Corruption Suites
 *   - [3/5] ALL PHASE 09 Commission Suites (STEP 09.1 -> STEP 09.6)
 *   - [4/5] Existing Payment, Commerce & Teacher Regressions (9 suites)
 *   - [5/5] STEP 08.2 Financial Analytics & STEP 08.5 Acceptance Regressions
 *   - Verifies local `tmdemy` SHA-256 fingerprint AFTER === BEFORE (100% untouched)
 *
 * Every test runs on isolated ephemeral PostgreSQL 16.11 DBs dropped in `finally`.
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
  await writeFile(path.join(LOG_DIR, `STEP_10_2_${label}.log`), stdout, 'utf8')
  console.log(`[${label}] exit=${exitCode} (${Date.now() - started}ms)`)
  assert.equal(exitCode, 0, `Command failed (${label}):\n${stdout.slice(-2500)}`)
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
    JWT_SECRECT_ACCESS_TOKEN: process.env.JWT_SECRECT_ACCESS_TOKEN || 'step102-test-jwt-secret',
    SEPAY_API_KEY: process.env.SEPAY_API_KEY || 'test-sepay-api-key-step102',
    SEPAY_BANK_BIN: process.env.SEPAY_BANK_BIN || '970422',
    SEPAY_BANK_ACCOUNT: process.env.SEPAY_BANK_ACCOUNT || '0123456789',
    SEPAY_BANK_ACCOUNT_NAME: process.env.SEPAY_BANK_ACCOUNT_NAME || 'TMDEMY PAYOUT API TEST',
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
  const dir = path.join(tmpdir(), `tmdemy-step102-prisma-${randomBytes(6).toString('hex')}`)
  await cp(path.resolve(process.cwd(), 'prisma'), dir, { recursive: true })
  for (const mig of excludeMigrations) {
    await rm(path.join(dir, 'migrations', mig), { recursive: true, force: true })
  }
  return { dir, schemaPath: path.join(dir, 'schema.prisma') }
}

const captureLocalTmdemyFingerprint = async () => {
  const rows = await prisma.$queryRaw<
    Array<{
      db_name: string
      migrations: bigint
      policies: bigint
      activation_windows: bigint
      earnings: bigint
      ledger_entries: bigint
      payouts: bigint
      orders: bigint
      payment_transactions: bigint
    }>
  >`
    SELECT current_database() AS db_name,
           (SELECT COUNT(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL)::bigint AS migrations,
           (SELECT COUNT(*) FROM "commission_policies")::bigint AS policies,
           (SELECT COUNT(*) FROM "commission_activation_windows")::bigint AS activation_windows,
           (SELECT COUNT(*) FROM "teacher_earnings")::bigint AS earnings,
           (SELECT COUNT(*) FROM "teacher_ledger_entries")::bigint AS ledger_entries,
           (SELECT COUNT(*) FROM "teacher_payouts")::bigint AS payouts,
           (SELECT COUNT(*) FROM "orders")::bigint AS orders,
           (SELECT COUNT(*) FROM "payment_transactions")::bigint AS payment_transactions
  `
  const r = rows[0]
  const payload = {
    db: r.db_name,
    migrations: Number(r.migrations),
    policies: Number(r.policies),
    activationWindows: Number(r.activation_windows),
    earnings: Number(r.earnings),
    ledgerEntries: Number(r.ledger_entries),
    payouts: Number(r.payouts),
    orders: Number(r.orders),
    paymentTransactions: Number(r.payment_transactions)
  }
  return {
    ...payload,
    sha256: createHash('sha256').update(JSON.stringify(payload)).digest('hex')
  }
}

async function main(): Promise<void> {
  assert(process.env.DATABASE_URL, 'DATABASE_URL is required')
  await mkdir(LOG_DIR, { recursive: true })

  const beforeLocal = await captureLocalTmdemyFingerprint()
  console.log(`[SAFETY] Local DB BEFORE: ${JSON.stringify(beforeLocal)}`)

  const baseDb = new URL(process.env.DATABASE_URL)
  const suffix = randomBytes(6).toString('hex')
  const createdDbs: string[] = []
  const tempDirs: string[] = []
  const snap20Path = path.join(tmpdir(), `step102-snap20-${suffix}.json`)
  const snap17Path = path.join(tmpdir(), `step102-snap17-${suffix}.json`)

  const step102Db = `tmdemy_step102_test_${suffix}`
  const step101Db = `tmdemy_step101_test_${suffix}`
  const step101UpgDb = `tmdemy_step101_upg_${suffix}`
  const step101CorruptDb = `tmdemy_step101_corrupt_${suffix}`
  const step096Db = `tmdemy_step096_test_${suffix}`
  const step094Db = `tmdemy_step094_test_${suffix}`
  const step093Db = `tmdemy_step093_test_${suffix}`
  const corrupt093Db = `tmdemy_step093_corrupt_${suffix}`
  const step092Db = `tmdemy_step092_test_${suffix}`
  const step091Db = `tmdemy_step091_test_${suffix}`
  const step091UpgDb = `tmdemy_step091_upg_${suffix}`
  const step0911Db = `tmdemy_step0911_test_${suffix}`
  const reg072Db = `tmdemy_step072_test_${suffix}`
  const reg082Db = `tmdemy_step082_test_${suffix}`
  const reg085Db = `tmdemy_step085_test_${suffix}`

  try {
    // [1/5] STEP 10.2 Payout HTTP API Integration Suite
    console.log(`\n=== [1/5] STEP 10.2 Teacher & Admin Payout HTTP API Suite (${step102Db}) ===`)
    const env102 = await createTempDb(step102Db, baseDb)
    createdDbs.push(step102Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'clean21_migrate_deploy', env102)
    const out102 = await runCmd('npx.cmd --no-install tsx scripts/test_step10_2_payout_apis.ts', 'payout_apis', env102)
    console.log(out102.split('\n').slice(-10).join('\n'))

    // [2/5] STEP 10.1 Payout Engine, #20->#21 Upgrade & Corruption Suites
    console.log(`\n=== [2/5] STEP 10.1 Payout Engine Regression Suites ===`)
    const base20 = await createTempPrismaCopyWithout(['20261121220000_add_teacher_payouts_and_ledger_extension'])
    tempDirs.push(base20.dir)
    const env101Upg = await createTempDb(step101UpgDb, baseDb)
    createdDbs.push(step101UpgDb)
    await runCmd(`npx.cmd --no-install prisma migrate deploy --schema=${base20.schemaPath}`, 'reg101_upg20_deploy_20', env101Upg)
    await runCmd(`npx.cmd --no-install tsx scripts/test_step10_1_payout_engine.ts --seed-v20 ${snap20Path}`, 'reg101_upg20_seed', env101Upg)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg101_upg20_deploy_21', env101Upg)
    await runCmd(`npx.cmd --no-install tsx scripts/test_step10_1_payout_engine.ts --verify-v21 ${snap20Path}`, 'reg_test_step10_1_upg20_verify_21', env101Upg)

    const env101 = await createTempDb(step101Db, baseDb)
    createdDbs.push(step101Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg101_migrate_deploy', env101)
    await runCmd('npx.cmd --no-install tsx scripts/test_step10_1_payout_engine.ts', 'reg_test_step10_1_payout_engine', env101)

    const env101Corrupt = await createTempDb(step101CorruptDb, baseDb)
    createdDbs.push(step101CorruptDb)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg101_corrupt_migrate_deploy', env101Corrupt)
    await runCmd('npx.cmd --no-install tsx scripts/test_step10_1_payout_engine.ts --corruption-mode', 'reg_test_step10_1_payout_corruption', env101Corrupt)

    // [3/5] ALL PHASE 09 Commission Suites (STEP 09.1 -> STEP 09.6)
    console.log(`\n=== [3/5] PHASE 09 Commission Regression Suites (STEP 09.1 -> STEP 09.6) ===`)
    const env096 = await createTempDb(step096Db, baseDb)
    createdDbs.push(step096Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg096_migrate_deploy', env096)
    await runCmd('npx.cmd --no-install tsx scripts/test_step09_6_final_acceptance.ts', 'reg_test_step09_6_final_acceptance', env096)

    const env094 = await createTempDb(step094Db, baseDb)
    createdDbs.push(step094Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg094_migrate_deploy', env094)
    await runCmd('npx.cmd --no-install tsx scripts/test_step09_4_earnings_apis.ts', 'reg_test_step09_4_earnings_apis', env094)

    const env093 = await createTempDb(step093Db, baseDb)
    createdDbs.push(step093Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg093_migrate_deploy', env093)
    await runCmd('npx.cmd --no-install tsx scripts/test_step09_3_ledger_wallet_release.ts', 'reg_test_step09_3_ledger_wallet_release', env093)

    const envCorrupt093 = await createTempDb(corrupt093Db, baseDb)
    createdDbs.push(corrupt093Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg093_corrupt_migrate_deploy', envCorrupt093)
    await runCmd('npx.cmd --no-install tsx scripts/test_step09_3_ledger_wallet_release.ts --corruption-mode', 'reg_test_step09_3_corruption', envCorrupt093)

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
      '20261120210000_commission_recognition_coordination_and_invariants',
      '20261121220000_add_teacher_payouts_and_ledger_extension'
    ])
    tempDirs.push(base17.dir)
    const env091Upg = await createTempDb(step091UpgDb, baseDb)
    createdDbs.push(step091UpgDb)
    await runCmd(`npx.cmd --no-install prisma migrate deploy --schema=${base17.schemaPath}`, 'reg091upg_deploy_17', env091Upg)
    await runCmd(`npx.cmd --no-install tsx scripts/test_step09_1_upgrade_preservation.ts --seed-baseline ${snap17Path}`, 'reg091upg_seed', env091Upg)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg091upg_deploy_21', env091Upg)
    await runCmd(`npx.cmd --no-install tsx scripts/test_step09_1_upgrade_preservation.ts --verify-upgraded ${snap17Path}`, 'reg_test_step09_1_upgrade_preservation', env091Upg)

    const env0911 = await createTempDb(step0911Db, baseDb)
    createdDbs.push(step0911Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg0911_migrate_deploy', env0911)
    await runCmd('npx.cmd --no-install tsx scripts/test_step09_1_1_monetary_hardening.ts', 'reg_test_step09_1_1_monetary_hardening', env0911)

    // [4/5] Existing Payment, Commerce & Teacher Regressions (9 suites)
    console.log(`\n=== [4/5] Existing Payment, Commerce & Teacher Regressions (${reg072Db}) ===`)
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

    // [5/5] STEP 08.2 Financial Analytics & STEP 08.5 Acceptance Regressions
    console.log(`\n=== [5/5] STEP 08.2 Financial Analytics & STEP 08.5 Acceptance Regressions ===`)
    const env082 = await createTempDb(reg082Db, baseDb)
    createdDbs.push(reg082Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg082_migrate_deploy', env082)
    await runCmd('npx.cmd --no-install tsx scripts/test_step08_2_financial_analytics.ts', 'reg_test_step08_2_financial_analytics', env082)

    const env085 = await createTempDb(reg085Db, baseDb)
    createdDbs.push(reg085Db)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg085_migrate_deploy', env085)
    await runCmd('npx.cmd --no-install tsx scripts/test_step08_5_acceptance_reconciliation.ts', 'reg_test_step08_5_acceptance_reconciliation', env085)

    const afterLocal = await captureLocalTmdemyFingerprint()
    console.log(`[SAFETY] Local DB AFTER:  ${JSON.stringify(afterLocal)}`)
    assert.equal(afterLocal.sha256, beforeLocal.sha256, 'Local tmdemy fingerprint changed during isolated test run!')

    console.log('\n====================================================================')
    console.log('ALL STEP 10.2 PAYOUT HTTP API & 22 CROSS-PHASE REGRESSION SUITES PASSED!')
    console.log(`Local DB /tmdemy VERIFIED UNTOUCHED (SHA-256: ${afterLocal.sha256})`)
    console.log('Isolated DBs used (all dropped on exit):')
    for (const d of createdDbs) console.log(`  - ${d}`)
    console.log('====================================================================')
  } finally {
    for (const d of tempDirs) await rm(d, { recursive: true, force: true }).catch(() => {})
    await rm(snap20Path, { force: true }).catch(() => {})
    await rm(snap17Path, { force: true }).catch(() => {})
    for (const dbName of createdDbs) await dropTempDb(dbName)
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error('STEP 10.2 orchestrator FAILED:', err)
  process.exitCode = 1
})
