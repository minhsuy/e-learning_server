import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { prisma } from '../src/config/prisma'

async function command(commandText: string, logName: string, env: NodeJS.ProcessEnv) {
  const output: Buffer[] = []
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn('cmd.exe', ['/d', '/s', '/c', commandText], { env, windowsHide: true })
    child.stdout.on('data', (data: Buffer) => output.push(data))
    child.stderr.on('data', (data: Buffer) => output.push(data))
    child.on('error', reject); child.on('exit', resolve)
  })
  const prefix = process.env.PAYMENT_TEST_LOG_PREFIX || 'STEP_07_2'
  assert(/^(STEP_07_[23]|STEP_08_1)$/.test(prefix))
  await writeFile(`docs/payment/logs/${prefix}_${logName}.log`, Buffer.concat(output))
  console.log(`${commandText}: exit=${code}`)
  assert.equal(code, 0, `Isolated command failed; see ${logName} log`)
}
async function main() {
  const db = new URL(process.env.DATABASE_URL ?? '')
  assert(process.env.NODE_ENV !== 'production')
  assert(['localhost', '127.0.0.1', '[::1]'].includes(db.hostname))
  if (process.argv.includes('--seed')) {
    assert(/^\/tmdemy_step072_test_[a-f0-9]{12}$/.test(db.pathname))
    // The legacy Order suite requires these IDs. They are synthetic users in this
    // new empty test database, not copies of existing students or credentials.
    for (const [id, role] of [
      ['c55de839-f059-519c-8820-b16aa17fb9c3', 'ADMIN'],
      ['02e8e13a-dab2-5fb6-a14f-933ac125edca', 'USER'],
      ['13608f92-8acf-53e3-adcb-0d832e9cb1d4', 'TEACHER'],
      ['6dd1ccd9-420b-5c6d-8322-75223e67e549', 'TEACHER']
    ] as const) await prisma.user.upsert({ where: { id }, update: {}, create: { id, email: `${id}@isolated-step072.invalid`, username: 'Isolated regression fixture', password: 'not-a-login-hash', role } })
    // Synthetic equivalents of the legacy suite's explicit historical preconditions.
    // None of these records is read/copied from the development database.
    const courseId = 'f0dde7bb-1bf6-5602-a489-cd324132c68a'
    await prisma.course.upsert({ where: { id: courseId }, update: {}, create: { id: courseId, slug: 'isolated-order-regression', title: 'Isolated regression course', authorId: '13608f92-8acf-53e3-adcb-0d832e9cb1d4', status: 'APPROVED', price: 100000 } })
    for (const [id, code, linkedCourse, status] of [
      ['11111111-0720-4072-8072-111111111111', 'ISOLATED-COMPLETED', courseId, 'COMPLETED'],
      ['5bc2c64a-9759-5776-bc4e-693908008d91', 'ISOLATED-ORPHAN', null, 'PENDING']
    ] as const) await prisma.order.upsert({ where: { id }, update: {}, create: { id, code, courseId: linkedCourse, userId: 'c55de839-f059-519c-8820-b16aa17fb9c3', amount: 100000, total: 100000, status } })
    if (process.env.STEP081 === 'true') {
      const second = await prisma.course.create({ data: { title: 'Isolated second teacher course', slug: `isolated-second-${randomUUID()}`, authorId: '6dd1ccd9-420b-5c6d-8322-75223e67e549', status: 'APPROVED', price: 100000 } })
      await prisma.order.create({ data: { code: `ISOLATED-PENDING-${randomUUID().slice(0, 8)}`, userId: '02e8e13a-dab2-5fb6-a14f-933ac125edca', courseId: second.id, amount: 100000, total: 100000 } })
      const category = await prisma.category.create({ data: { name: 'Isolated category', slug: `isolated-category-${randomUUID()}` } })
      const chapter = await prisma.chapter.create({ data: { courseId, title: 'Isolated chapter' } })
      const lesson = await prisma.lesson.create({ data: { courseId, chapterId: chapter.id, authorId: '13608f92-8acf-53e3-adcb-0d832e9cb1d4', title: 'Isolated text', slug: `isolated-text-${randomUUID()}`, type: 'TEXT', content: 'Test only' } })
      await prisma.comment.create({ data: { courseId, lessonId: lesson.id, userId: '02e8e13a-dab2-5fb6-a14f-933ac125edca', content: `Isolated comment ${category.id}` } })
    }
    return
  }
  assert.equal(db.pathname, '/tmdemy')
  const name = process.env.STEP072_TEST_DATABASE || `tmdemy_step072_test_${randomUUID().replaceAll('-', '').slice(0, 12)}`
  assert(/^tmdemy_step072_test_[a-f0-9]{12}$/.test(name))
  // Identifier is generated and strictly checked; no caller input enters SQL.
  if (!process.env.STEP072_TEST_DATABASE) await prisma.$executeRawUnsafe(`CREATE DATABASE "${name}"`)
  db.pathname = '/' + name
  const env = { ...process.env, DATABASE_URL: db.toString(), NODE_ENV: 'test' }
  console.log(`Dedicated new local fixture database: ${name}; retained, never reset/dropped`)
  await command('npx.cmd --no-install prisma migrate deploy', 'isolated_migrations', env)
  await command('npx.cmd --no-install tsx scripts/run_step07_2_isolated_regressions.ts --seed', 'isolated_seed', env)
  const suites = process.env.STEP073_ACCEPTANCE_ONLY === 'true' ? [] : ['test_step07_2_payment_instructions', 'test_step03_sepay_payment_core', 'test_step04_sepay_webhook', 'test_step05_payment_reliability', 'test_order_eligibility']
  if (process.env.STEP073_ACCEPTANCE === 'true') suites.push('test_step07_3_acceptance')
  if (process.env.STEP073_BROWSER_E2E === 'true') suites.push('test_step07_3_browser_e2e')
  if (process.env.STEP081 === 'true') suites.push('test_step08_1_commerce', 'test_teacher_statistics_suite', 'test_step08_1_admin_http')
  for (const suite of suites) {
    await command(`npx.cmd --no-install tsx scripts/${suite}.ts`, `${suite}_isolated`, env)
  }
  console.log('All isolated suites passed. Normal development worker cannot see fixture database events.')
}
main().catch(() => { console.error('Isolated regression runner failed; see retained logs. No development reset/cleanup performed.'); process.exitCode = 1 }).finally(() => prisma.$disconnect())
