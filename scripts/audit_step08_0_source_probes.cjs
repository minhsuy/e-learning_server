// Executes actual service source with in-memory dependencies only. No database,
// network, environment loading, webhook authentication or settlement execution.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const ts = require('typescript')
const root = path.resolve(__dirname, '..')
const load = (file, mocks) => {
  const compiled = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const result = { exports: {} }
  const requireMock = name => {
    if (name === '@prisma/client') return require('@prisma/client')
    if (Object.hasOwn(mocks, name)) return mocks[name]
    return {}
  }
  new Function('require', 'module', 'exports', compiled)(requireMock, result, result.exports)
  return result.exports
}
const courseId = '11111111-1111-4111-8111-111111111111'
const userId = '22222222-2222-4222-8222-222222222222'
const orderId = '33333333-3333-4333-8333-333333333333'
const utils = { isValidUUID: value => /^[a-f0-9-]{36}$/.test(value), withCompatId: value => ({ ...value, _id: value.id }) }
const setup = (method, initial = 'COMPLETED', orphan = false) => {
  let state = { id: orderId, courseId: orphan ? null : courseId, userId, code: 'AUDIT_ONLY', status: initial, amount: 100, discount: 0, total: 100, course: orphan ? null : { id: courseId, authorId: userId, price: 100 }, couponId: null }
  let soldEffects = 0, enrollEffects = 0, writes = 0
  const update = async (_id, status) => { writes++; state = { ...state, status }; return { ...state } }
  const api = load('src/services/order.service.ts', {
    '~/utils/uuid': utils,
    '~/types/enum': { ENotificationType: { ORDER: 'ORDER' } },
    '~/config/prisma': { prisma: { $transaction: async fn => fn({}) } },
    '~/repositories/order.repository': { findOrderById: async () => ({ ...state }), updateOrderStatus: update },
    '~/repositories/payment.repository': { findPaymentOrderById: async () => ({ paymentMethod: method }) },
    '~/repositories/course.repository': { findCourseById: async () => ({ id: courseId, authorId: userId }), incrementCourseSoldCount: async () => soldEffects++ },
    '~/repositories/enrollment.repository': { upsertEnrollment: async () => enrollEffects++ },
    '~/repositories/conversation.repository': { findCourseGroupConversation: async () => ({ id: 'chat' }) },
    '~/repositories/conversationParticipant.repository': { addParticipant: async () => {} },
    './notification.service': { pushNotificationService: async () => {} }
  })
  return { call: status => api.updateOrderStatusService({ orderId, status, userId, role: 'admin' }), effects: () => ({ soldEffects, enrollEffects, writes, status: state.status }) }
}
async function main() {
  let checks = 0
  for (const orphan of [false, true]) {
    const test = setup('SEPAY_BANK_TRANSFER', 'COMPLETED', orphan)
    const result = await test.call('rejected')
    assert.equal(result.statusCode, 400)
    assert.equal(test.effects().writes, 0)
    console.log(`PASS actual legacy service blocks SePay status mutation; orphan=${orphan}`); checks++
  }
  const reset = setup('MANUAL_BANK_TRANSFER')
  assert.equal((await reset.call('pending')).success, true)
  assert.equal(reset.effects().status, 'PENDING')
  assert.equal((await reset.call('completed')).success, true)
  assert.equal(reset.effects().soldEffects, 1)
  assert.equal(reset.effects().enrollEffects, 1)
  console.log('CONFIRMED manual COMPLETED -> PENDING -> COMPLETED reruns sold/enrollment effects without reversing the first fulfillment'); checks++
  const concurrent = setup(null, 'PENDING')
  const results = await Promise.all([concurrent.call('completed'), concurrent.call('completed')])
  assert(results.every(result => result.success))
  assert.equal(concurrent.effects().soldEffects, 2)
  console.log('CONFIRMED two concurrent legacy approvals both execute fulfillment effects in the actual service with mocked repositories'); checks++
  let deletion
  const enrollment = load('src/services/enrollment.service.ts', {
    '~/utils/uuid': utils,
    '~/config/prisma': { prisma: { $transaction: async fn => fn({ order: { deleteMany: async args => { deletion = args; return { count: 1 } } } }) } },
    '~/repositories/course.repository': { findCourseById: async () => ({ authorId: userId }), incrementCourseSoldCount: async () => {} },
    '~/repositories/enrollment.repository': { deleteEnrollment: async () => ({ id: 'enrollment' }) }
  })
  assert.equal((await enrollment.removeStudentFromCourseService({ courseId, targetUserId: userId, userId, role: 'teacher' })).success, true)
  assert.deepEqual(deletion, { where: { userId, courseId } })
  console.log('CONFIRMED actual removal service requests deletion of all purchase Orders for the pair, with no payment/status exclusion; actual FK behavior checked separately read-only'); checks++
  let teacherRange
  const teacher = load('src/services/teacherStatistic.service.ts', {
    '~/utils/uuid': utils,
    '~/repositories/teacherStatistic.repository': { getTeacherRevenueStats: async args => { teacherRange = args; return {} } }
  })
  for (const [period, days] of [['7days', 8], ['30days', 31]]) {
    await teacher.getTeacherRevenueService({ teacherId: userId, period })
    assert.equal((teacherRange.endDate - teacherRange.startDate) / 86400000, days)
    console.log(`CONFIRMED ${period} range spans ${days} UTC calendar days`); checks++
  }
  let adminRange
  const admin = load('src/services/adminStatistic.service.ts', {
    '~/repositories/adminStatistic.repository': { getAdminFinancialStatsRepo: async args => { adminRange = args; return {} } }
  })
  await admin.getAdminFinancialStatsService({ endDate: '2026-11-18T15:00:00Z' })
  assert.equal(adminRange.endDate.toISOString(), '2026-11-19T15:00:00.000Z')
  console.log('CONFIRMED admin exact ISO endDate is advanced by one day despite validator allowing timestamps'); checks++
  console.log(`SOURCE PROBES ${checks} passed; 0 failed; all state in memory only`)
}
main().catch(error => { console.error(error); process.exitCode = 1 })
