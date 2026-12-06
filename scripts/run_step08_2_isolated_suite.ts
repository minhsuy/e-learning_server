import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { prisma } from '../src/config/prisma'

async function runCmd(commandText: string, logName: string, env: NodeJS.ProcessEnv) {
  const output: Buffer[] = []
  const startedAt = Date.now()
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn('cmd.exe', ['/d', '/s', '/c', commandText], { env, windowsHide: true })
    child.stdout.on('data', (data: Buffer) => output.push(data))
    child.stderr.on('data', (data: Buffer) => output.push(data))
    child.on('error', reject)
    child.on('exit', resolve)
  })
  const elapsedMs = Date.now() - startedAt
  await mkdir('docs/payment/logs', { recursive: true })
  await writeFile(`docs/payment/logs/STEP_08_2_${logName}.log`, Buffer.concat(output))
  console.log(`${commandText} -> exit=${code} (${elapsedMs}ms)`)
  assert.equal(code, 0, `Isolated command failed (${logName}):\n${Buffer.concat(output).toString('utf8').slice(-2000)}`)
}

async function main() {
  if (process.argv.includes('--seed-zero-teacher')) {
    const dbCheck = new URL(process.env.DATABASE_URL ?? '')
    assert(/^\/tmdemy_step072_test_[a-f0-9]{12}$/.test(dbCheck.pathname))
    await prisma.user.upsert({
      where: { id: '00000000-0000-4000-8000-000000000001' },
      update: {},
      create: {
        id: '00000000-0000-4000-8000-000000000001',
        email: 'zero-teacher@isolated-step082.invalid',
        username: 'IsolatedZeroTeacher',
        password: 'not-a-login-hash',
        role: 'TEACHER',
        status: 'ACTIVE'
      }
    })
    return
  }

  const baseDb = new URL(process.env.DATABASE_URL ?? '')
  assert(process.env.NODE_ENV !== 'production')
  assert(['localhost', '127.0.0.1', '[::1]'].includes(baseDb.hostname))
  assert.equal(baseDb.pathname, '/tmdemy', 'Runner must start from dev DATABASE_URL to derive isolated DBs')

  // 1. Dedicated isolated DB for STEP 08.2 exact financial analytics suite (starts with 0 rows)
  const analyticsDbName = `tmdemy_step082_test_${randomUUID().replaceAll('-', '').slice(0, 12)}`
  assert(/^tmdemy_step082_test_[a-f0-9]{12}$/.test(analyticsDbName))
  await prisma.$executeRawUnsafe(`CREATE DATABASE "${analyticsDbName}"`)

  const analyticsUrl = new URL(baseDb.toString())
  analyticsUrl.pathname = '/' + analyticsDbName
  const analyticsEnv = { ...process.env, DATABASE_URL: analyticsUrl.toString(), NODE_ENV: 'test' }

  console.log(`\n[1/2] STEP 08.2 Isolated Analytics Database: ${analyticsDbName}`)
  await runCmd('npx.cmd --no-install prisma migrate deploy', 'analytics_migrations', analyticsEnv)
  await runCmd('npx.cmd --no-install tsx scripts/test_step08_2_financial_analytics.ts', 'financial_analytics', analyticsEnv)

  // 2. Dedicated isolated DB for full regression suites (matches step072 naming check in existing suites)
  const regDbName = `tmdemy_step072_test_${randomUUID().replaceAll('-', '').slice(0, 12)}`
  assert(/^tmdemy_step072_test_[a-f0-9]{12}$/.test(regDbName))
  await prisma.$executeRawUnsafe(`CREATE DATABASE "${regDbName}"`)

  const regUrl = new URL(baseDb.toString())
  regUrl.pathname = '/' + regDbName
  const regEnv = {
    ...process.env,
    DATABASE_URL: regUrl.toString(),
    NODE_ENV: 'test',
    STEP081: 'true'
  }

  console.log(`\n[2/2] STEP 08.2 Isolated Regression Database: ${regDbName}`)
  await runCmd('npx.cmd --no-install prisma migrate deploy', 'regression_migrations', regEnv)
  await runCmd('npx.cmd --no-install tsx scripts/run_step07_2_isolated_regressions.ts --seed', 'regression_seed', regEnv)
  await runCmd('npx.cmd --no-install tsx scripts/run_step08_2_isolated_suite.ts --seed-zero-teacher', 'regression_seed_zero_teacher', regEnv)

  const regressionSuites = [
    'test_teacher_statistics_suite',
    'test_step08_1_commerce',
    'test_step08_1_admin_http',
    'test_step03_sepay_payment_core',
    'test_step04_sepay_webhook',
    'test_step05_payment_reliability',
    'test_order_eligibility',
    'test_step07_2_payment_instructions'
  ]

  for (const suite of regressionSuites) {
    await runCmd(`npx.cmd --no-install tsx scripts/${suite}.ts`, `${suite}`, regEnv)
  }

  console.log(`\nALL STEP 08.2 ISOLATED ANALYTICS & REGRESSION SUITES PASSED!`)
  console.log(`Analytics DB: ${analyticsDbName} | Regression DB: ${regDbName} (retained; dev DB 'tmdemy' untouched)`)
}

main()
  .catch((err) => {
    console.error('STEP 08.2 isolated runner failed:', err)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
