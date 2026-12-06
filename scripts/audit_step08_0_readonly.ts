import { prisma, PrismaTransactionClient } from '../src/config/prisma'
import * as teacher from '../src/services/teacherStatistic.service'
import * as admin from '../src/services/adminStatistic.service'
import { Prisma } from '@prisma/client'

// Audit only: every database operation is enclosed in a PostgreSQL READ ONLY
// transaction. No fixture creation, webhook replay or financial mutation.
const readonly = async <T>(work: (tx: PrismaTransactionClient) => Promise<T>) =>
  prisma.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`
    return work(tx)
  }, { timeout: 30000 })

let passed = 0, failed = 0, skipped = 0
const check = async (name: string, work: (tx: PrismaTransactionClient) => Promise<unknown>) => {
  try {
    const result = await readonly(work)
    if (result && typeof result === 'object' && 'success' in result && result.success === false) {
      failed++
      console.log(JSON.stringify({ name, outcome: 'FAIL', reason: 'service returned success=false' }))
    } else {
      passed++
      console.log(JSON.stringify({ name, outcome: 'PASS', responseKeys: result && typeof result === 'object' ? Object.keys(result) : [] }))
    }
  } catch (error: unknown) {
    failed++
    console.log(JSON.stringify({ name, outcome: 'FAIL', code: error instanceof Prisma.PrismaClientKnownRequestError ? error.code : 'UNCLASSIFIED',
      databaseCode: error instanceof Prisma.PrismaClientKnownRequestError && error.meta ? error.meta.code : undefined }))
  }
}

async function main() {
  const db = new URL(process.env.DATABASE_URL ?? '')
  if (process.env.NODE_ENV === 'production' || !['localhost', '127.0.0.1', '[::1]'].includes(db.hostname)) {
    throw new Error('Audit requires the local non-production database')
  }
  const identities = await readonly(async tx => {
    const actor = await tx.user.findFirst({ where: { role: 'TEACHER', status: 'ACTIVE' }, select: { id: true } })
    const course = actor ? await tx.course.findFirst({ where: { authorId: actor.id, isDestroyed: false }, select: { id: true } }) : null
    const foreignCourse = actor ? await tx.course.findFirst({ where: { authorId: { not: actor.id }, isDestroyed: false }, select: { id: true } }) : null
    console.log(JSON.stringify({ transaction: await tx.$queryRaw`SHOW transaction_read_only` }))
    console.log(JSON.stringify({ paymentOrderForeignKeys: await tx.$queryRaw`
      SELECT confdeltype::text AS delete_action FROM pg_constraint
      WHERE contype = 'f' AND conrelid = 'payment_transactions'::regclass AND confrelid = 'orders'::regclass
    ` }))
    return { actor, course, foreignCourse }
  })
  await check('admin financial', tx => admin.getAdminFinancialStatsService({}, tx))
  await check('admin dashboard summary', tx => admin.getAdminDashboardSummaryService(tx))
  await check('admin coupon statistics', tx => admin.getAdminCouponStatsService(tx))
  if (identities.actor) {
    const teacherId = identities.actor.id
    await check('teacher overview', tx => teacher.getTeacherOverviewService(teacherId, tx))
    await check('teacher revenue', tx => teacher.getTeacherRevenueService({ teacherId, period: '30days' }, tx))
    await check('teacher courses unfiltered', tx => teacher.getTeacherCoursesStatsService({ teacherId, limit: 5 }, tx))
    await check('teacher courses approved filter', tx => teacher.getTeacherCoursesStatsService({ teacherId, status: 'approved', limit: 5 }, tx))
    await check('teacher enrollments', tx => teacher.getTeacherEnrollmentStatsService({ teacherId }, tx))
    await check('teacher learning', tx => teacher.getTeacherLearningStatsService({ teacherId }, tx))
    if (identities.course) await check('teacher course performance', tx => teacher.getCoursePerformanceService({ teacherId, courseId: identities.course!.id }, tx))
    else { skipped++; console.log('SKIP teacher performance: no owned course available') }
    if (identities.foreignCourse) await check('teacher foreign-course denied', async tx => {
      const result = await teacher.getTeacherRevenueService({ teacherId, courseId: identities.foreignCourse!.id }, tx)
      if (result.success || result.statusCode !== 403) throw new Error('Expected ownership denial')
      return { denied: true }
    })
  } else { skipped += 7; console.log('SKIP teacher read checks: no existing active teacher available') }
  console.log(`READONLY AUDIT RESULT ${passed} passed; ${failed} failed; ${skipped} skipped`)
  if (failed) process.exitCode = 1
}
main().catch(() => { console.error('Read-only audit aborted; details withheld'); process.exitCode = 1 }).finally(() => prisma.$disconnect())
