/**
 * TMdemy PHASE 10 — STEP 10.2: Teacher & Admin Payout HTTP APIs Integration Suite
 *
 * Executes live HTTP requests against Express `createApp()` backed by an isolated
 * ephemeral PostgreSQL 16.11 database (`21` migrations).
 *
 * Covers:
 *   1. Auth, RBAC, persisted INACTIVE user blocking & `Cache-Control: no-store` on all responses
 *   2. Strict Zod `.strict()` validation, whole-VND string enforcement & route precedence (`/payouts/summary`)
 *   3. End-to-end SePay earning -> holding-period release -> Teacher payout request (`201`) -> cross-teacher `403` -> Teacher cancel (`200`)
 *   4. Admin summary/list/detail -> `approve` (`200`, blocks teacher cancel `409`) -> `reject` (`200`, restores available)
 *   5. Admin `mark-paid` (`200`, moves `reserved -> paidOut`), duplicate `paymentReference` (`409`), terminal state guards (`409`)
 *   6. Cross-module verification: `/api/teacher/earnings/overview`, `/api/teacher/earnings/transactions`, `/api/admin/earnings/statistics`, `/api/admin/earnings/reconciliation` (`CONSISTENT`)
 */
import 'dotenv/config'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import jwt from 'jsonwebtoken'
import { Prisma } from '@prisma/client'
import { createApp } from '~/app'
import { prisma } from '~/config/prisma'
import { releaseTeacherEarningService } from '~/services/commissionRelease.service'
import { processSepayPayment } from '~/services/payment.service'
import { authenticateSepayApiKeyPayment } from '~/services/sepay.service'
import { createSepayOrderService } from '~/services/sepayOrder.service'

const assertIsolatedDb = async (): Promise<string> => {
  assert(process.env.NODE_ENV !== 'production', 'Refusing to run in production')
  const dbUrl = new URL(process.env.DATABASE_URL ?? '')
  assert(['localhost', '127.0.0.1', '[::1]'].includes(dbUrl.hostname), 'Database must be local')
  assert(/^\/tmdemy_step102_test_[a-f0-9]{12}$/.test(dbUrl.pathname), `Unsafe DB pathname: ${dbUrl.pathname}`)
  const rows = await prisma.$queryRaw<Array<{ current_database: string }>>`SELECT current_database()`
  const actual = rows[0]?.current_database ?? ''
  assert.equal(`/${actual}`, dbUrl.pathname, 'SELECT current_database() mismatch')
  return actual
}

const signToken = (userId: string, role: 'ADMIN' | 'TEACHER' | 'USER'): string => {
  const secret = process.env.JWT_SECRECT_ACCESS_TOKEN || 'step102-test-jwt-secret'
  return jwt.sign({ userId, role }, secret, { expiresIn: '1h' })
}

const apiCall = async (
  baseUrl: string,
  method: string,
  path: string,
  options?: { token?: string; body?: unknown }
) => {
  const headers: Record<string, string> = {}
  if (options?.token) headers.Authorization = `Bearer ${options.token}`
  if (options?.body !== undefined) headers['Content-Type'] = 'application/json'

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: options?.body !== undefined ? JSON.stringify(options.body) : undefined
  })
  const text = await res.text()
  let json: Record<string, unknown> = {}
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {}
  } catch {
    json = { rawText: text }
  }
  return { status: res.status, headers: res.headers, json }
}

const assertNoStore = (headers: Headers, label: string) => {
  assert.equal(headers.get('cache-control'), 'no-store', `[${label}] Missing Cache-Control: no-store`)
}

async function main(): Promise<void> {
  const dbName = await assertIsolatedDb()
  console.log(`=== STEP 10.2 TEACHER & ADMIN PAYOUT HTTP API SUITE (DB: ${dbName}) ===`)

  const app = createApp()
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  const port = (server.address() as AddressInfo).port
  const baseUrl = `http://127.0.0.1:${port}`

  let passed = 0
  let failed = 0
  const check = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn()
      passed++
      console.log(`PASS [STEP10.2] ${name}`)
    } catch (err) {
      failed++
      console.error(`FAIL [STEP10.2] ${name}:`, err)
      throw err
    }
  }

  try {
    // Seed users, category & courses
    const adminId = randomUUID()
    const inactiveAdminId = randomUUID()
    const teacherAId = randomUUID()
    const teacherBId = randomUUID()
    const inactiveTeacherId = randomUUID()
    const studentId = randomUUID()
    const catId = randomUUID()
    const courseA1Id = randomUUID()
    const courseA2Id = randomUUID()

    await prisma.user.createMany({
      data: [
        { id: adminId, username: 'Admin102', email: 'admin102@step102.invalid', password: 'x', role: 'ADMIN', status: 'ACTIVE', isVerified: true },
        { id: inactiveAdminId, username: 'InactiveAdmin102', email: 'inact-admin102@step102.invalid', password: 'x', role: 'ADMIN', status: 'INACTIVE', isVerified: true },
        { id: teacherAId, username: 'TeacherA102', email: 'teachera102@step102.invalid', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true },
        { id: teacherBId, username: 'TeacherB102', email: 'teacherb102@step102.invalid', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true },
        { id: inactiveTeacherId, username: 'InactiveTeacher102', email: 'inact-teacher102@step102.invalid', password: 'x', role: 'TEACHER', status: 'INACTIVE', isVerified: true },
        { id: studentId, username: 'Student102', email: 'student102@step102.invalid', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true }
      ]
    })

    await prisma.category.create({
      data: { id: catId, name: 'Payout API Cat', slug: 'payout-api-cat', createdById: adminId }
    })
    await prisma.course.createMany({
      data: [
        {
          id: courseA1Id,
          title: 'STEP 10.2 Course A1',
          slug: 'step-10-2-course-a1',
          price: new Prisma.Decimal('500000'),
          status: 'APPROVED',
          type: 'PAID',
          categoryId: catId,
          authorId: teacherAId
        },
        {
          id: courseA2Id,
          title: 'STEP 10.2 Course A2',
          slug: 'step-10-2-course-a2',
          price: new Prisma.Decimal('500000'),
          status: 'APPROVED',
          type: 'PAID',
          categoryId: catId,
          authorId: teacherAId
        }
      ]
    })

    const tokAdmin = signToken(adminId, 'ADMIN')
    const tokInactiveAdmin = signToken(inactiveAdminId, 'ADMIN')
    const tokTeacherA = signToken(teacherAId, 'TEACHER')
    const tokTeacherB = signToken(teacherBId, 'TEACHER')
    const tokInactiveTeacher = signToken(inactiveTeacherId, 'TEACHER')
    const tokStudent = signToken(studentId, 'USER')

    // -----------------------------------------------------------------
    // 1. AUTH, RBAC, PERSISTED INACTIVE BLOCKING & CACHE-CONTROL: NO-STORE
    // -----------------------------------------------------------------
    await check('1. Auth & RBAC: 401 unauthenticated, 403 USER/wrong-role/INACTIVE TEACHER/INACTIVE ADMIN, Cache-Control: no-store on all responses', async () => {
      const unauthT = await apiCall(baseUrl, 'GET', '/api/teacher/payouts/summary')
      assert.equal(unauthT.status, 401)
      assertNoStore(unauthT.headers, 'unauth teacher summary')

      const unauthA = await apiCall(baseUrl, 'GET', '/api/admin/payouts/summary')
      assert.equal(unauthA.status, 401)
      assertNoStore(unauthA.headers, 'unauth admin summary')

      // Student calling teacher/admin payout routes -> 403
      const stuT = await apiCall(baseUrl, 'GET', '/api/teacher/payouts', { token: tokStudent })
      assert.equal(stuT.status, 403)
      assertNoStore(stuT.headers, 'student teacher payouts')

      const stuA = await apiCall(baseUrl, 'GET', '/api/admin/payouts', { token: tokStudent })
      assert.equal(stuA.status, 403)
      assertNoStore(stuA.headers, 'student admin payouts')

      // Active Teacher calling Admin payout routes -> 403
      const tCallsAdmin = await apiCall(baseUrl, 'GET', '/api/admin/payouts/summary', { token: tokTeacherA })
      assert.equal(tCallsAdmin.status, 403)
      assertNoStore(tCallsAdmin.headers, 'teacher calling admin payouts')

      // Active Admin calling Teacher payout routes -> 403
      const aCallsTeacher = await apiCall(baseUrl, 'GET', '/api/teacher/payouts/summary', { token: tokAdmin })
      assert.equal(aCallsTeacher.status, 403)
      assertNoStore(aCallsTeacher.headers, 'admin calling teacher payouts')

      // Persisted INACTIVE Teacher blocked (403) on GET & POST
      const inactT1 = await apiCall(baseUrl, 'GET', '/api/teacher/payouts/summary', { token: tokInactiveTeacher })
      assert.equal(inactT1.status, 403)
      assertNoStore(inactT1.headers, 'inactive teacher summary')

      const inactT2 = await apiCall(baseUrl, 'POST', '/api/teacher/payouts', {
        token: tokInactiveTeacher,
        body: {
          amount: '100000',
          bankName: 'Vietcombank',
          bankAccountNumber: '0123456789',
          bankAccountHolder: 'INACTIVE TEACHER'
        }
      })
      assert.equal(inactT2.status, 403)
      assertNoStore(inactT2.headers, 'inactive teacher create payout')

      // Persisted INACTIVE Admin blocked (403)
      const inactA = await apiCall(baseUrl, 'GET', '/api/admin/payouts/summary', { token: tokInactiveAdmin })
      assert.equal(inactA.status, 403)
      assertNoStore(inactA.headers, 'inactive admin summary')
    })

    // -----------------------------------------------------------------
    // 2. STRICT ZOD .strict() VALIDATION & ROUTE PRECEDENCE (/payouts/summary)
    // -----------------------------------------------------------------
    await check('2. Zod .strict() validation, whole-VND string enforcement & route precedence (/payouts/summary never collides with /:id)', async () => {
      // Route precedence check: /payouts/summary MUST return 200 summary, never 400 invalid UUID
      const tSum = await apiCall(baseUrl, 'GET', '/api/teacher/payouts/summary', { token: tokTeacherA })
      assert.equal(tSum.status, 200)
      assertNoStore(tSum.headers, 'teacher summary')
      const tSumData = tSum.json.data as Record<string, unknown>
      assert.equal(tSumData.currency, 'VND')
      assert.equal(tSumData.availableBalance, '0')
      assert.equal(tSumData.minPayoutAmountVnd, '100000')
      assert.equal(tSumData.maxPayoutAmountVnd, '9999999999')

      const aSum = await apiCall(baseUrl, 'GET', '/api/admin/payouts/summary', { token: tokAdmin })
      assert.equal(aSum.status, 200)
      assertNoStore(aSum.headers, 'admin summary')
      const aSumData = aSum.json.data as Record<string, unknown>
      assert.equal(aSumData.totalReservedLiability, '0')
      assert.equal(aSumData.totalPaidOutDisbursed, '0')

      // Caller-supplied teacherId query param rejected with 400 on ALL teacher payout routes
      const badQ1 = await apiCall(baseUrl, 'GET', `/api/teacher/payouts/summary?teacherId=${teacherBId}`, { token: tokTeacherA })
      assert.equal(badQ1.status, 400)
      assertNoStore(badQ1.headers, 'teacher summary unknown query')

      const badQ2 = await apiCall(baseUrl, 'GET', `/api/teacher/payouts?teacherId=${teacherBId}`, { token: tokTeacherA })
      assert.equal(badQ2.status, 400)
      assertNoStore(badQ2.headers, 'teacher list teacherId query')

      // Caller-supplied teacherId in POST body rejected 400
      const badBody1 = await apiCall(baseUrl, 'POST', '/api/teacher/payouts', {
        token: tokTeacherA,
        body: {
          teacherId: teacherBId,
          amount: '100000',
          bankName: 'VCB',
          bankAccountNumber: '123456',
          bankAccountHolder: 'TEACHER A'
        }
      })
      assert.equal(badBody1.status, 400)

      // Fractional, negative, zero, non-string, and below-minimum amounts rejected 400
      for (const badAmount of ['150000.50', '-100000', '0', 'abc', 100000, '50000']) {
        const res = await apiCall(baseUrl, 'POST', '/api/teacher/payouts', {
          token: tokTeacherA,
          body: {
            amount: badAmount,
            bankName: 'VCB',
            bankAccountNumber: '123456',
            bankAccountHolder: 'TEACHER A'
          }
        })
        assert.equal(res.status, 400, `Expected 400 for badAmount=${String(badAmount)}, got ${res.status}`)
        assertNoStore(res.headers, `badAmount=${String(badAmount)}`)
      }

      // Invalid UUID params rejected 400
      assert.equal((await apiCall(baseUrl, 'GET', '/api/teacher/payouts/not-a-uuid', { token: tokTeacherA })).status, 400)
      assert.equal((await apiCall(baseUrl, 'POST', '/api/teacher/payouts/not-a-uuid/cancel', { token: tokTeacherA })).status, 400)
      assert.equal((await apiCall(baseUrl, 'GET', '/api/admin/payouts/not-a-uuid', { token: tokAdmin })).status, 400)
      assert.equal((await apiCall(baseUrl, 'POST', '/api/admin/payouts/not-a-uuid/approve', { token: tokAdmin })).status, 400)

      // Missing rejectionReason / paymentReference rejected 400
      const randomPid = randomUUID()
      assert.equal(
        (await apiCall(baseUrl, 'POST', `/api/admin/payouts/${randomPid}/reject`, { token: tokAdmin, body: { rejectionReason: '   ' } })).status,
        400
      )
      assert.equal(
        (await apiCall(baseUrl, 'POST', `/api/admin/payouts/${randomPid}/mark-paid`, { token: tokAdmin, body: { paymentReference: '' } })).status,
        400
      )
      // Unknown body key on cancel / approve / reject / mark-paid rejected 400
      assert.equal(
        (await apiCall(baseUrl, 'POST', `/api/teacher/payouts/${randomPid}/cancel`, { token: tokTeacherA, body: { force: true } })).status,
        400
      )
      assert.equal(
        (await apiCall(baseUrl, 'POST', `/api/admin/payouts/${randomPid}/approve`, { token: tokAdmin, body: { unknownField: 1 } })).status,
        400
      )
    })

    // -----------------------------------------------------------------
    // 3. SEED EARNINGS VIA LIVE ADMIN POLICY + SEPAY CHECKOUT/WEBHOOK + RELEASE
    // -----------------------------------------------------------------
    // Create Commission Policy v1 (70/30, 7-day holding) & activate via HTTP API
    const createPol = await apiCall(baseUrl, 'POST', '/api/admin/commissions/policies', {
      token: tokAdmin,
      body: { name: 'STEP 10.2 Standard 70/30', teacherRateBps: 7000, platformRateBps: 3000, holdingPeriodDays: 7 }
    })
    assert.equal(createPol.status, 201)

    const actRes = await apiCall(baseUrl, 'POST', '/api/admin/commissions/activation', {
      token: tokAdmin,
      body: { enabled: true, reason: 'Activate for STEP 10.2 HTTP payout lifecycle test' }
    })
    assert.equal(actRes.status, 200)

    // Two SePay checkouts & settlements for Teacher A (each 500,000 VND -> 350,000 VND teacher share)
    // Earning #1: released to AVAILABLE (350,000 VND)
    // Earning #2: kept PENDING (350,000 VND) to test mixed PENDING + AVAILABLE + RESERVED + PAID_OUT
    const settleSepayCourse = async (courseId: string, txId: number) => {
      const checkout = await createSepayOrderService(studentId, { courseId })
      const raw = {
        id: txId,
        gateway: 'MBBank',
        transactionDate: '2026-11-22 12:00:00',
        accountNumber: process.env.SEPAY_BANK_ACCOUNT || '0123456789',
        subAccount: '',
        code: checkout.order.paymentCode!,
        content: `Thanh toan ${checkout.order.paymentCode}`,
        transferType: 'in' as const,
        description: 'STEP 10.2 payout API test payment',
        transferAmount: 500000,
        accumulated: 500000,
        referenceCode: `FT${txId}`
      }
      const auth = authenticateSepayApiKeyPayment(
        Buffer.from(JSON.stringify(raw), 'utf8'),
        `Apikey ${process.env.SEPAY_API_KEY || 'test-sepay-api-key-step102'}`
      )
      const settled = await processSepayPayment(auth)
      assert.equal(settled.duplicate, false)
      assert.equal(settled.transaction?.status, 'SUCCESS')
      return checkout.order.id
    }

    const order1Id = await settleSepayCourse(courseA1Id, 9102001)
    await settleSepayCourse(courseA2Id, 9102002)

    // Mature Earning #1 and release via Release Worker (PENDING -> AVAILABLE = 350,000 VND)
    const earning1 = await prisma.teacherEarning.findUniqueOrThrow({ where: { orderId: order1Id } })
    await prisma.$executeRawUnsafe(`ALTER TABLE "teacher_earnings" DISABLE TRIGGER trg_teacher_earnings_protect_snapshot`)
    try {
      await prisma.$executeRaw`
        UPDATE "teacher_earnings"
           SET available_at = recognized_at + INTERVAL '1 millisecond'
         WHERE id = ${earning1.id}::uuid
      `
    } finally {
      await prisma.$executeRawUnsafe(`ALTER TABLE "teacher_earnings" ENABLE TRIGGER trg_teacher_earnings_protect_snapshot`)
    }
    const relOutcome = await releaseTeacherEarningService(earning1.id)
    assert.equal(relOutcome.status, 'RELEASED')

    // -----------------------------------------------------------------
    // 4. TEACHER LIFECYCLE: POST /payouts (201) -> CROSS-TEACHER 403 -> DETAIL -> CANCEL (200)
    // -----------------------------------------------------------------
    await check('3. Teacher HTTP lifecycle: POST /api/teacher/payouts (201), cross-teacher GET/cancel 403, detail + ledger, POST /cancel (200) -> 409 on re-cancel', async () => {
      // Request 200,000 VND out of 350,000 VND available
      const req1 = await apiCall(baseUrl, 'POST', '/api/teacher/payouts', {
        token: tokTeacherA,
        body: {
          amount: '200000',
          bankName: 'Vietcombank',
          bankAccountNumber: '0123456789',
          bankAccountHolder: 'TEACHER A',
          bankBranch: 'Hanoi',
          teacherNote: 'First withdrawal'
        }
      })
      assert.equal(req1.status, 201)
      assertNoStore(req1.headers, 'create payout 1')
      const p1 = (req1.json.data as { payout: Record<string, unknown> }).payout
      assert.equal(p1.status, 'requested')
      assert.equal(p1.amount, '200000')
      assert.equal(p1.currency, 'VND')
      const p1Id = String(p1.id)

      // Teacher summary reflects reserved=200k, available=150k, pending=350k
      const sumAfterReq = await apiCall(baseUrl, 'GET', '/api/teacher/payouts/summary', { token: tokTeacherA })
      assert.equal(sumAfterReq.status, 200)
      const sData = sumAfterReq.json.data as {
        availableBalance: string
        reservedBalance: string
        paidOutBalance: string
        pendingBalance: string
        payoutCounts: Record<string, number>
      }
      assert.equal(sData.availableBalance, '150000')
      assert.equal(sData.reservedBalance, '200000')
      assert.equal(sData.paidOutBalance, '0')
      assert.equal(sData.pendingBalance, '350000')
      assert.equal(sData.payoutCounts.requested, 1)

      // Cross-teacher GET & cancel -> 403 Forbidden
      const crossGet = await apiCall(baseUrl, 'GET', `/api/teacher/payouts/${p1Id}`, { token: tokTeacherB })
      assert.equal(crossGet.status, 403)
      assertNoStore(crossGet.headers, 'cross-teacher get payout')

      const crossCancel = await apiCall(baseUrl, 'POST', `/api/teacher/payouts/${p1Id}/cancel`, { token: tokTeacherB })
      assert.equal(crossCancel.status, 403)
      assertNoStore(crossCancel.headers, 'cross-teacher cancel payout')

      // Missing UUID -> 404
      assert.equal((await apiCall(baseUrl, 'GET', `/api/teacher/payouts/${randomUUID()}`, { token: tokTeacherA })).status, 404)

      // Owner GET detail returns payout + PAYOUT_REQUESTED ledger entry
      const detail = await apiCall(baseUrl, 'GET', `/api/teacher/payouts/${p1Id}`, { token: tokTeacherA })
      assert.equal(detail.status, 200)
      assertNoStore(detail.headers, 'teacher payout detail')
      const detailData = detail.json.data as {
        payout: { id: string; status: string; amount: string }
        ledgerEntries: Array<{ entryType: string; availableDelta: string; reservedDelta: string }>
      }
      assert.equal(detailData.payout.id, p1Id)
      assert.equal(detailData.ledgerEntries.length, 1)
      assert.equal(detailData.ledgerEntries[0].entryType, 'payout_requested')
      assert.equal(detailData.ledgerEntries[0].availableDelta, '-200000')
      assert.equal(detailData.ledgerEntries[0].reservedDelta, '200000')

      // Owner POST /cancel (empty body) -> 200 OK, returns funds to available
      const cancelRes = await apiCall(baseUrl, 'POST', `/api/teacher/payouts/${p1Id}/cancel`, { token: tokTeacherA })
      assert.equal(cancelRes.status, 200)
      assertNoStore(cancelRes.headers, 'cancel payout 1')
      const canceledP1 = (cancelRes.json.data as { payout: Record<string, unknown> }).payout
      assert.equal(canceledP1.status, 'canceled')
      assert(typeof canceledP1.canceledAt === 'string')

      // Re-cancel -> 409 Conflict
      const reCancel = await apiCall(baseUrl, 'POST', `/api/teacher/payouts/${p1Id}/cancel`, { token: tokTeacherA })
      assert.equal(reCancel.status, 409)
      assertNoStore(reCancel.headers, 're-cancel payout 1')

      // Summary returns available=350k, reserved=0
      const sumAfterCancel = await apiCall(baseUrl, 'GET', '/api/teacher/payouts/summary', { token: tokTeacherA })
      const scData = sumAfterCancel.json.data as { availableBalance: string; reservedBalance: string; payoutCounts: Record<string, number> }
      assert.equal(scData.availableBalance, '350000')
      assert.equal(scData.reservedBalance, '0')
      assert.equal(scData.payoutCounts.canceled, 1)
      assert.equal(scData.payoutCounts.requested, 0)
    })

    // -----------------------------------------------------------------
    // 5. ADMIN LIFECYCLE: APPROVE (200) -> BLOCKS TEACHER CANCEL (409) -> REJECT (200)
    // -----------------------------------------------------------------
    await check('4. Admin HTTP review lifecycle: GET list/detail -> POST /approve (200) -> blocks teacher cancel (409) -> POST /reject (200, restores available)', async () => {
      const req2 = await apiCall(baseUrl, 'POST', '/api/teacher/payouts', {
        token: tokTeacherA,
        body: {
          amount: '150000',
          bankName: 'Techcombank',
          bankAccountNumber: '1900112233',
          bankAccountHolder: 'TEACHER A'
        }
      })
      assert.equal(req2.status, 201)
      const p2 = (req2.json.data as { payout: { id: string; code: string } }).payout

      // Admin list with status, teacherId & code filters
      const admList = await apiCall(
        baseUrl,
        'GET',
        `/api/admin/payouts?status=requested&teacherId=${teacherAId}&code=${encodeURIComponent(p2.code)}`,
        { token: tokAdmin }
      )
      assert.equal(admList.status, 200)
      assertNoStore(admList.headers, 'admin payouts list')
      const admListData = admList.json.data as {
        payouts: Array<{ id: string; teacher: { id: string; username: string; email: string; status: string } }>
        pagination: { total: number }
      }
      assert.equal(admListData.pagination.total, 1)
      assert.equal(admListData.payouts[0].id, p2.id)
      assert.equal(admListData.payouts[0].teacher.id, teacherAId)

      // Admin POST /approve (200)
      const appRes = await apiCall(baseUrl, 'POST', `/api/admin/payouts/${p2.id}/approve`, {
        token: tokAdmin,
        body: { adminNote: 'Reviewed KYC & bank details' }
      })
      assert.equal(appRes.status, 200)
      assertNoStore(appRes.headers, 'admin approve payout')
      assert.equal((appRes.json.data as { payout: { status: string } }).payout.status, 'approved')

      // Re-approve -> 409
      assert.equal(
        (await apiCall(baseUrl, 'POST', `/api/admin/payouts/${p2.id}/approve`, { token: tokAdmin })).status,
        409
      )

      // Teacher CANNOT cancel once APPROVED -> 409 Conflict
      assert.equal(
        (await apiCall(baseUrl, 'POST', `/api/teacher/payouts/${p2.id}/cancel`, { token: tokTeacherA })).status,
        409
      )

      // Admin POST /reject (200) -> releases reserved back to available
      const rejRes = await apiCall(baseUrl, 'POST', `/api/admin/payouts/${p2.id}/reject`, {
        token: tokAdmin,
        body: { rejectionReason: 'Bank branch mismatch', adminNote: 'Please resubmit' }
      })
      assert.equal(rejRes.status, 200)
      assertNoStore(rejRes.headers, 'admin reject payout')
      const rejPayout = (rejRes.json.data as { payout: { status: string; rejectionReason: string } }).payout
      assert.equal(rejPayout.status, 'rejected')
      assert.equal(rejPayout.rejectionReason, 'Bank branch mismatch')

      // Re-reject -> 409
      assert.equal(
        (
          await apiCall(baseUrl, 'POST', `/api/admin/payouts/${p2.id}/reject`, {
            token: tokAdmin,
            body: { rejectionReason: 'Again' }
          })
        ).status,
        409
      )

      // Admin detail includes reviewedByAdmin & 2 ledger entries (requested + released)
      const admDetail = await apiCall(baseUrl, 'GET', `/api/admin/payouts/${p2.id}`, { token: tokAdmin })
      assert.equal(admDetail.status, 200)
      const adData = admDetail.json.data as {
        reviewedByAdmin: { id: string } | null
        ledgerEntries: Array<{ entryType: string }>
      }
      assert.equal(adData.reviewedByAdmin?.id, adminId)
      assert.equal(adData.ledgerEntries.length, 2)
      assert.deepEqual(
        adData.ledgerEntries.map((l) => l.entryType),
        ['payout_requested', 'payout_released']
      )
    })

    // -----------------------------------------------------------------
    // 6. ADMIN MARK-PAID + DUPLICATE PAYMENT REFERENCE (409) + CROSS-MODULE RECONCILIATION
    // -----------------------------------------------------------------
    await check('5. Admin POST /mark-paid (200), duplicate paymentReference (409), terminal guard (409), & cross-module Earnings/Reconciliation CONSISTENT', async () => {
      // Teacher requests 2 payouts totaling 300k out of 350k available (leaving 50k available)
      const req3 = await apiCall(baseUrl, 'POST', '/api/teacher/payouts', {
        token: tokTeacherA,
        body: {
          amount: '180000',
          bankName: 'MBBank',
          bankAccountNumber: '0988776655',
          bankAccountHolder: 'TEACHER A'
        }
      })
      assert.equal(req3.status, 201)
      const p3Id = String((req3.json.data as { payout: { id: string } }).payout.id)

      const req4 = await apiCall(baseUrl, 'POST', '/api/teacher/payouts', {
        token: tokTeacherA,
        body: {
          amount: '120000',
          bankName: 'MBBank',
          bankAccountNumber: '0988776655',
          bankAccountHolder: 'TEACHER A'
        }
      })
      assert.equal(req4.status, 201)
      const p4Id = String((req4.json.data as { payout: { id: string } }).payout.id)

      // Overdraft attempt (100k > 50k available) -> 400 INSUFFICIENT_AVAILABLE_BALANCE
      const overdraft = await apiCall(baseUrl, 'POST', '/api/teacher/payouts', {
        token: tokTeacherA,
        body: {
          amount: '100000',
          bankName: 'MBBank',
          bankAccountNumber: '0988776655',
          bankAccountHolder: 'TEACHER A'
        }
      })
      assert.equal(overdraft.status, 400)
      assert.equal(overdraft.json.errorCode, 'INSUFFICIENT_AVAILABLE_BALANCE')

      // Mark p3 PAID with unique paymentReference
      const paid3 = await apiCall(baseUrl, 'POST', `/api/admin/payouts/${p3Id}/mark-paid`, {
        token: tokAdmin,
        body: {
          paymentReference: 'FT26326000888999',
          paymentProofUrl: 'https://cdn.tmdemy.vn/payouts/ft26326000888999.png',
          adminNote: 'Transferred via MBBank'
        }
      })
      assert.equal(paid3.status, 200)
      assertNoStore(paid3.headers, 'mark paid p3')
      const paid3Data = (paid3.json.data as { payout: Record<string, unknown> }).payout
      assert.equal(paid3Data.status, 'paid')
      assert.equal(paid3Data.paymentReference, 'FT26326000888999')
      assert.equal(paid3Data.paidByAdminId, adminId)

      // Duplicate paymentReference on p4 (exact & case/whitespace variant) -> 409 Conflict
      const dup1 = await apiCall(baseUrl, 'POST', `/api/admin/payouts/${p4Id}/mark-paid`, {
        token: tokAdmin,
        body: { paymentReference: 'FT26326000888999' }
      })
      assert.equal(dup1.status, 409)
      assert.equal(dup1.json.errorCode, 'DUPLICATE_PAYMENT_REFERENCE')
      assertNoStore(dup1.headers, 'duplicate paymentReference exact')

      const dup2 = await apiCall(baseUrl, 'POST', `/api/admin/payouts/${p4Id}/mark-paid`, {
        token: tokAdmin,
        body: { paymentReference: '  ft26326000888999  ' }
      })
      assert.equal(dup2.status, 409)
      assert.equal(dup2.json.errorCode, 'DUPLICATE_PAYMENT_REFERENCE')

      // Terminal PAID payout cannot be marked paid again -> 409
      const rePay = await apiCall(baseUrl, 'POST', `/api/admin/payouts/${p3Id}/mark-paid`, {
        token: tokAdmin,
        body: { paymentReference: 'FT-NEW-UNIQUE' }
      })
      assert.equal(rePay.status, 409)

      // Verify Admin payout summary:
      // pending=350k, available=50k, reserved=120k (p4), paidOut=180k (p3)
      const admSum = await apiCall(baseUrl, 'GET', '/api/admin/payouts/summary', { token: tokAdmin })
      assert.equal(admSum.status, 200)
      assertNoStore(admSum.headers, 'admin summary final')
      const aSum = admSum.json.data as {
        totalReservedLiability: string
        totalPaidOutDisbursed: string
        availableUnclaimedLiability: string
        pendingHoldLiability: string
        countsByStatus: Record<string, number>
      }
      assert.equal(aSum.pendingHoldLiability, '350000')
      assert.equal(aSum.availableUnclaimedLiability, '50000')
      assert.equal(aSum.totalReservedLiability, '120000')
      assert.equal(aSum.totalPaidOutDisbursed, '180000')
      assert.equal(aSum.countsByStatus.requested, 1)
      assert.equal(aSum.countsByStatus.paid, 1)
      assert.equal(aSum.countsByStatus.rejected, 1)
      assert.equal(aSum.countsByStatus.canceled, 1)
      assert.equal(aSum.countsByStatus.total, 4)

      // Verify Teacher paginated list & filter
      const tList = await apiCall(baseUrl, 'GET', '/api/teacher/payouts?page=1&limit=10', { token: tokTeacherA })
      assert.equal(tList.status, 200)
      assert.equal((tList.json.data as { pagination: { total: number } }).pagination.total, 4)

      // Verify cross-module STEP 09.4 Earnings APIs reflect exact non-zero reserved & paidOut!
      const ov = await apiCall(baseUrl, 'GET', '/api/teacher/earnings/overview', { token: tokTeacherA })
      assert.equal(ov.status, 200)
      const ovBal = (ov.json.data as { currentBalances: Record<string, string> }).currentBalances
      assert.equal(ovBal.lifetimeRecognized, '700000')
      assert.equal(ovBal.pendingBalance, '350000')
      assert.equal(ovBal.availableBalance, '50000')
      assert.equal(ovBal.reservedBalance, '120000')
      assert.equal(ovBal.paidOutBalance, '180000')

      // Transactions endpoint returns payout ledger entries with payoutId
      const txs = await apiCall(baseUrl, 'GET', '/api/teacher/earnings/transactions?entryType=payout_paid', { token: tokTeacherA })
      assert.equal(txs.status, 200)
      const txItems = (txs.json.data as { transactions: Array<{ entryType: string; payoutId: string; reservedDelta: string; paidOutDelta: string }> }).transactions
      assert.equal(txItems.length, 1)
      assert.equal(txItems[0].entryType, 'payout_paid')
      assert.equal(txItems[0].payoutId, p3Id)
      assert.equal(txItems[0].reservedDelta, '-180000')
      assert.equal(txItems[0].paidOutDelta, '180000')

      // Admin earnings statistics reflects settledDisbursements & outstandingLiabilities
      const admStats = await apiCall(baseUrl, 'GET', '/api/admin/earnings/statistics?period=all', { token: tokAdmin })
      assert.equal(admStats.status, 200)
      const stData = admStats.json.data as {
        outstandingLiabilities: Record<string, string>
        settledDisbursements: { paidOutBalance: string }
      }
      assert.equal(stData.outstandingLiabilities.pendingBalance, '350000')
      assert.equal(stData.outstandingLiabilities.availableBalance, '50000')
      assert.equal(stData.outstandingLiabilities.reservedBalance, '120000')
      assert.equal(stData.outstandingLiabilities.totalOutstanding, '520000')
      assert.equal(stData.settledDisbursements.paidOutBalance, '180000')

      // Admin reconciliation returns CONSISTENT with 0 anomalies & 0 VND drift
      const recon = await apiCall(baseUrl, 'GET', '/api/admin/earnings/reconciliation?limit=200', { token: tokAdmin })
      assert.equal(recon.status, 200)
      assertNoStore(recon.headers, 'admin reconciliation')
      const rData = recon.json.data as {
        automaticRepair: boolean
        status: string
        summary: {
          discrepancyCount: number
          totalAbsoluteDiscrepancyVnd: string
          netSignedDiscrepancyVnd: string
          totals: Record<string, string>
        }
      }
      assert.equal(rData.automaticRepair, false)
      assert.equal(rData.status, 'CONSISTENT')
      assert.equal(rData.summary.discrepancyCount, 0)
      assert.equal(rData.summary.totalAbsoluteDiscrepancyVnd, '0')
      assert.equal(rData.summary.netSignedDiscrepancyVnd, '0')
      assert.equal(rData.summary.totals.reservedLiability, '120000')
      assert.equal(rData.summary.totals.paidOutTotal, '180000')
      assert.equal(rData.summary.totals.outstandingLiability, '520000')
    })

    console.log('\n====================================================================')
    console.log('STEP 10.2 TEACHER & ADMIN PAYOUT HTTP API TEST SUMMARY')
    console.log(`  TOTAL PASSED: ${passed}`)
    console.log(`  TOTAL FAILED: ${failed}`)
    console.log('====================================================================')
    assert.equal(failed, 0)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error('STEP 10.2 payout HTTP API test suite FAILED:', err)
  process.exitCode = 1
})
