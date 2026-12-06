/**
 * STEP 09.1 — Master Isolated Verification Orchestrator
 *
 * SAFETY:
 * - Never mutates `/tmdemy`!
 * - Creates fresh dedicated local PostgreSQL test databases:
 *   1. `tmdemy_step091_test_<12hex>`  — Clean 18-migration install + Groups A–H foundation suite + CLI bootstrap smoke test
 *   2. `tmdemy_step091_upg_<12hex>`   — 17-migration baseline -> fixture seed + SHA-256 -> upgrade to 18 migrations -> preservation verify
 *   3. `tmdemy_step072_test_<12hex>`  — Full 18-migration schema + 9 existing payment/commerce/teacher regression suites
 *   4. `tmdemy_step082_test_<12hex>`  — Full 18-migration schema + STEP 08.2 exact financial analytics suite
 *   5. `tmdemy_step085_test_<12hex>`  — Full 18-migration schema + STEP 08.5 acceptance & reconciliation suite
 * - Drops all temporary isolated databases cleanly in `finally`.
 * - Writes all logs under `docs/commission/logs/STEP_09_1_*.log`.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prisma } from '~/config/prisma'

const NEW_MIGRATION_NAME = '20261120194500_add_commission_foundation'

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
  await writeFile(`docs/commission/logs/STEP_09_1_${logName}.log`, output, 'utf8')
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

async function stageBaseline17Migrations(): Promise<{ tempRoot: string; schemaPath: string }> {
  const tempRoot = await mkdtemp(join(tmpdir(), 'tmdemy-step091-baseline17-'))
  const prismaDir = join(tempRoot, 'prisma')
  const migDir = join(prismaDir, 'migrations')
  await mkdir(migDir, { recursive: true })
  await cp('prisma/schema.prisma', join(prismaDir, 'schema.prisma'))
  const entries = await readdir('prisma/migrations')
  let copiedMigrations = 0
  for (const entry of entries) {
    if (entry === NEW_MIGRATION_NAME) continue
    await cp(join('prisma/migrations', entry), join(migDir, entry), { recursive: true })
    if (entry !== 'migration_lock.toml') copiedMigrations++
  }
  assert.equal(copiedMigrations, 17, `Expected 17 baseline migrations, staged ${copiedMigrations}`)
  return { tempRoot, schemaPath: join(prismaDir, 'schema.prisma') }
}

async function main() {
  if (process.argv.includes('--seed-cli-admin')) {
    const dbUrl = new URL(process.env.DATABASE_URL ?? '')
    assert(/^\/tmdemy_step091_test_[a-f0-9]{12}$/.test(dbUrl.pathname))
    const rows = await prisma.$queryRaw<Array<{ current_database: string }>>`SELECT current_database()`
    assert.equal(`/${rows[0]?.current_database}`, dbUrl.pathname)
    await prisma.user.create({
      data: {
        email: 'cli-admin@step091.invalid',
        username: 'CliAdmin',
        password: 'x',
        role: 'ADMIN',
        status: 'ACTIVE',
        isVerified: true
      }
    })
    console.log('SEEDED_CLI_ADMIN=ok')
    return
  }

  const baseDb = new URL(process.env.DATABASE_URL ?? '')
  assert(process.env.NODE_ENV !== 'production', 'Refusing to run in production')
  assert(['localhost', '127.0.0.1', '[::1]'].includes(baseDb.hostname), 'Isolated DB must be local')
  assert.equal(baseDb.pathname, '/tmdemy', 'Runner must derive isolated DBs from local dev DATABASE_URL (/tmdemy)')

  const suffix = () => randomUUID().replaceAll('-', '').slice(0, 12)
  const cleanDbName = `tmdemy_step091_test_${suffix()}`
  const cliDbName = `tmdemy_step091_test_${suffix()}`
  const upgDbName = `tmdemy_step091_upg_${suffix()}`
  const reg072DbName = `tmdemy_step072_test_${suffix()}`
  const reg082DbName = `tmdemy_step082_test_${suffix()}`
  const reg085DbName = `tmdemy_step085_test_${suffix()}`

  const createdDbs: string[] = []
  let tempBaselineDir: string | null = null
  const snapshotPath = join(tmpdir(), `${upgDbName}-snapshot.json`)

  try {
    // -----------------------------------------------------------------------
    // 1. Clean 18-migration install + Groups A–H Foundation Suite
    // -----------------------------------------------------------------------
    console.log(`\n=== [1/5] Clean 18-Migration Install & STEP 09.1 Foundation Suite (${cleanDbName}) ===`)
    const cleanEnv = await createTempDb(cleanDbName, baseDb)
    createdDbs.push(cleanDbName)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'clean_migrate_deploy', cleanEnv)
    await runCmd('npx.cmd --no-install prisma migrate status', 'clean_migrate_status', cleanEnv)
    const foundationRes = await runCmd(
      'npx.cmd --no-install tsx scripts/test_step09_1_commission_foundation.ts',
      'foundation_suite',
      cleanEnv
    )
    console.log(foundationRes.output.split('\n').slice(-10).join('\n'))

    // -----------------------------------------------------------------------
    // 2. CLI Bootstrap Script Isolated Verification
    // -----------------------------------------------------------------------
    console.log(`\n=== [2/5] CLI Bootstrap Script Verification (${cliDbName}) ===`)
    const cliEnv = await createTempDb(cliDbName, baseDb)
    createdDbs.push(cliDbName)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'cli_migrate_deploy', cliEnv)
    await runCmd('npx.cmd --no-install tsx scripts/run_step09_1_isolated_suite.ts --seed-cli-admin', 'cli_seed_admin', cliEnv)
    await runCmd(
      `npx.cmd --no-install tsx scripts/bootstrap_commission_policy_v1.ts --admin-email cli-admin@step091.invalid --confirm-db ${cliDbName}`,
      'cli_bootstrap_first',
      cliEnv
    )
    await runCmd(
      `npx.cmd --no-install tsx scripts/bootstrap_commission_policy_v1.ts --admin-email cli-admin@step091.invalid --confirm-db ${cliDbName}`,
      'cli_bootstrap_second_idempotent',
      cliEnv
    )

    // -----------------------------------------------------------------------
    // 3. Upgrade Preservation (17 baseline -> seed + SHA-256 -> 18th migration -> verify)
    // -----------------------------------------------------------------------
    console.log(`\n=== [3/5] Upgrade Migration Data Preservation (${upgDbName}) ===`)
    const staged = await stageBaseline17Migrations()
    tempBaselineDir = staged.tempRoot
    const upgEnv = await createTempDb(upgDbName, baseDb)
    createdDbs.push(upgDbName)
    await runCmd(`npx.cmd --no-install prisma migrate deploy --schema=${staged.schemaPath}`, 'upgrade_deploy_17', upgEnv)
    await runCmd(
      `npx.cmd --no-install tsx scripts/test_step09_1_upgrade_preservation.ts --seed-baseline ${snapshotPath}`,
      'upgrade_seed_baseline',
      upgEnv
    )
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'upgrade_deploy_18', upgEnv)
    const upgVerify = await runCmd(
      `npx.cmd --no-install tsx scripts/test_step09_1_upgrade_preservation.ts --verify-upgraded ${snapshotPath}`,
      'upgrade_verify_preserved',
      upgEnv
    )
    console.log(upgVerify.output.trim())

    // -----------------------------------------------------------------------
    // 4. Existing Payment & Commerce Regressions (9 suites on 18-migration schema)
    // -----------------------------------------------------------------------
    console.log(`\n=== [4/5] Existing Payment, Commerce & Teacher Regressions (${reg072DbName}) ===`)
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

    // -----------------------------------------------------------------------
    // 5. Existing STEP 08.2 Financial Analytics & STEP 08.5 Acceptance Reconciliation
    // -----------------------------------------------------------------------
    console.log(`\n=== [5/5] STEP 08.2 Financial Analytics (${reg082DbName}) & STEP 08.5 Acceptance (${reg085DbName}) ===`)
    const reg082Env = await createTempDb(reg082DbName, baseDb)
    createdDbs.push(reg082DbName)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg082_migrate_deploy', reg082Env)
    await runCmd('npx.cmd --no-install tsx scripts/test_step08_2_financial_analytics.ts', 'reg_test_step08_2_financial_analytics', reg082Env)

    const reg085Env = await createTempDb(reg085DbName, baseDb)
    createdDbs.push(reg085DbName)
    await runCmd('npx.cmd --no-install prisma migrate deploy', 'reg085_migrate_deploy', reg085Env)
    await runCmd(
      'npx.cmd --no-install tsx scripts/test_step08_5_acceptance_reconciliation.ts',
      'reg_test_step08_5_acceptance_reconciliation',
      reg085Env
    )

    console.log('\n====================================================================')
    console.log('ALL STEP 09.1 CLEAN, UPGRADE, BOOTSTRAP & 11 REGRESSION SUITES PASSED!')
    console.log(`Isolated DBs used (all dropped on exit; dev DB /tmdemy UNTOUCHED):`)
    console.log(`  Clean Foundation DB:  ${cleanDbName}`)
    console.log(`  CLI Bootstrap DB:     ${cliDbName}`)
    console.log(`  Upgrade 17->18 DB:    ${upgDbName}`)
    console.log(`  Regressions 072 DB:   ${reg072DbName}`)
    console.log(`  Regressions 082 DB:   ${reg082DbName}`)
    console.log(`  Regressions 085 DB:   ${reg085DbName}`)
    console.log('====================================================================')
  } finally {
    if (tempBaselineDir) await rm(tempBaselineDir, { recursive: true, force: true }).catch(() => {})
    await rm(snapshotPath, { force: true }).catch(() => {})
    for (const dbName of createdDbs) {
      await dropTempDb(dbName)
    }
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error('STEP 09.1 isolated verification orchestrator FAILED:', err)
  process.exitCode = 1
})
