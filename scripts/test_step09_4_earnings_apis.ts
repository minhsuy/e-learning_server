import 'dotenv/config'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import http from 'node:http'
import { AddressInfo } from 'node:net'
import jwt from 'jsonwebtoken'
import { createApp } from '~/app'
import { prisma } from '~/config/prisma'
import * as commissionRepo from '~/repositories/commission.repository'
import { releaseTeacherEarningService } from '~/services/commissionRelease.service'
import { createSepayOrderService } from '~/services/sepayOrder.service'
import { processSepayPayment } from '~/services/payment.service'
import { authenticateSepayApiKeyPayment } from '~/services/sepay.service'

/**
 * TMDEMY — STEP 09.4 TEACHER & ADMIN EARNINGS HTTP API TEST SUITE
 *
 * Executes live HTTP requests against Express `createApp()` bound to an ephemeral
 * localhost port (`0`) backed by an isolated PostgreSQL 16.11 database.
 * Strictly verifies `SELECT current_database()` begins with `tmdemy_step094_test_`.
 */

const DAY_MS = 86_400_000

process.env.JWT_SECRECT_ACCESS_TOKEN = process.env.JWT_SECRECT_ACCESS_TOKEN || 'step094-test-jwt-secret'
process.env.SEPAY_API_KEY = process.env.SEPAY_API_KEY || 'test-sepay-api-key-step094'
process.env.SEPAY_BANK_BIN = process.env.SEPAY_BANK_BIN || '970422'
process.env.SEPAY_BANK_ACCOUNT = process.env.SEPAY_BANK_ACCOUNT || '0123456789'
process.env.SEPAY_BANK_ACCOUNT_NAME = process.env.SEPAY_BANK_ACCOUNT_NAME || 'TMDEMY TEST'
process.env.SEPAY_PAYMENT_CODE_PREFIX = process.env.SEPAY_PAYMENT_CODE_PREFIX || 'DH'
process.env.SEPAY_PAYMENT_EXPIRY_MINUTES = process.env.SEPAY_PAYMENT_EXPIRY_MINUTES || '30'

let passed = 0
let failed = 0

const check = async (name: string, fn: () => Promise<void>): Promise<void> => {
  try {
    await fn()
    passed++
    console.log(`PASS [STEP09.4] ${name}`)
  } catch (err) {
    failed++
    console.error(`FAIL [STEP09.4] ${name}:`, err instanceof Error ? err.message : err)
    if (err instanceof Error && err.stack) console.error(err.stack)
  }
}

const signToken = (userId: string, role: string): string =>
  jwt.sign({ userId, role }, process.env.JWT_SECRECT_ACCESS_TOKEN!, { expiresIn: '1h' })

let sepaySeq = 9_400_000_000
const nextSepayTxId = (): number => ++sepaySeq

const makeAuthSepayPayment = (code: string, transferAmount: number) => {
  const id = nextSepayTxId()
  const raw = {
    id,
    gateway: 'MBBank',
    transactionDate: '2026-11-21 12:00:00',
    accountNumber: process.env.SEPAY_BANK_ACCOUNT!,
    subAccount: '',
    code,
    content: `Thanh toan ${code}`,
    transferType: 'in' as const,
    description: 'STEP 09.4 HTTP test payment',
    transferAmount,
    accumulated: transferAmount,
    referenceCode: `FT${id}`
  }
  return {
    raw,
    auth: authenticateSepayApiKeyPayment(Buffer.from(JSON.stringify(raw), 'utf8'), `Apikey ${process.env.SEPAY_API_KEY}`)
  }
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
    json = JSON.parse(text) as Record<string, unknown>
  } catch {
    json = { rawText: text }
  }
  return { status: res.status, headers: res.headers, json, rawText: text }
}

async function main(): Promise<void> {
  const dbRows = await prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`
  const dbName = dbRows[0]?.db ?? ''
  assert(
    dbName.startsWith('tmdemy_step094_test_') && dbName !== 'tmdemy',
    `REFUSING TO RUN ON NON-ISOLATED DB: "${dbName}"`
  )
  console.log(`=== STEP 09.4 TEACHER & ADMIN EARNINGS HTTP API SUITE (DB: ${dbName}) ===`)

  const app = createApp()
  const server = http.createServer(app)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const { port } = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${port}`

  try {
    // Seed users & category
    const adminActiveId = randomUUID()
    const adminInactiveId = randomUUID()
    const teacherAId = randomUUID()
    const teacherBId = randomUUID()
    const teacherInactiveId = randomUUID()
    const studentId = randomUUID()
    const categoryId = randomUUID()

    await prisma.user.createMany({
      data: [
        { id: adminActiveId, email: `admin-a@s094.invalid`, username: 'AdminActive', password: 'x', role: 'ADMIN', status: 'ACTIVE', isVerified: true },
        { id: adminInactiveId, email: `admin-i@s094.invalid`, username: 'AdminInactive', password: 'x', role: 'ADMIN', status: 'INACTIVE', isVerified: true },
        { id: teacherAId, email: `ta@s094.invalid`, username: 'TeacherA', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true },
        { id: teacherBId, email: `tb@s094.invalid`, username: 'TeacherB', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true },
        { id: teacherInactiveId, email: `ti@s094.invalid`, username: 'TeacherInactive', password: 'x', role: 'TEACHER', status: 'INACTIVE', isVerified: true },
        { id: studentId, email: `stu@s094.invalid`, username: 'Student1', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true }
      ]
    })
    await prisma.category.create({ data: { id: categoryId, name: 'Cat094', slug: `cat094-${categoryId.slice(0, 8)}` } })

    const tokAdmin = signToken(adminActiveId, 'admin')
    const tokAdminInactive = signToken(adminInactiveId, 'admin')
    const tokTeacherA = signToken(teacherAId, 'teacher')
    const tokTeacherB = signToken(teacherBId, 'teacher')
    const tokTeacherInactive = signToken(teacherInactiveId, 'teacher')
    const tokStudent = signToken(studentId, 'user')

    // -----------------------------------------------------------------
    // 1. AUTH & RBAC (Persisted DB status & role enforcement)
    // -----------------------------------------------------------------
    await check('1. Auth & RBAC: 401 unauth, 403 USER, 403 INACTIVE TEACHER, 403 INACTIVE ADMIN, 403 cross-role', async () => {
      assert.equal((await apiCall(baseUrl, 'GET', '/api/teacher/earnings/overview')).status, 401)
      assert.equal((await apiCall(baseUrl, 'GET', '/api/admin/commissions/policies')).status, 401)

      assert.equal((await apiCall(baseUrl, 'GET', '/api/teacher/earnings/overview', { token: tokStudent })).status, 403)
      assert.equal((await apiCall(baseUrl, 'GET', '/api/teacher/earnings/overview', { token: tokAdmin })).status, 403)
      assert.equal((await apiCall(baseUrl, 'GET', '/api/admin/commissions/policies', { token: tokTeacherA })).status, 403)
      assert.equal((await apiCall(baseUrl, 'GET', '/api/admin/earnings', { token: tokStudent })).status, 403)

      // Persisted DB status=INACTIVE MUST be rejected with 403 even with valid JWT!
      const inactT = await apiCall(baseUrl, 'GET', '/api/teacher/earnings/overview', { token: tokTeacherInactive })
      assert.equal(inactT.status, 403)
      assert.equal(inactT.headers.get('cache-control'), 'no-store')

      const inactA = await apiCall(baseUrl, 'GET', '/api/admin/commissions/policies', { token: tokAdminInactive })
      assert.equal(inactA.status, 403)
      assert.equal(inactA.headers.get('cache-control'), 'no-store')

      // STEP 10.2 Payout endpoints mounted with strict RBAC & Cache-Control: no-store
      const tPayout = await apiCall(baseUrl, 'GET', '/api/teacher/payouts', { token: tokTeacherA })
      assert.equal(tPayout.status, 200)
      assert.equal(tPayout.headers.get('cache-control'), 'no-store')
      const aPayout = await apiCall(baseUrl, 'GET', '/api/admin/payouts', { token: tokAdmin })
      assert.equal(aPayout.status, 200)
      assert.equal(aPayout.headers.get('cache-control'), 'no-store')
    })

    // -----------------------------------------------------------------
    // 2. STRICT ZOD .strict() VALIDATION & ROUTE PRECEDENCE
    // -----------------------------------------------------------------
    await check('2. Strict Zod validation: rejects teacherId query param, bad UUIDs, invalid calendar dates, bad holdingPeriodDays/BPS, oversized recon range', async () => {
      // Caller-supplied teacherId rejected with 400 on ALL teacher earnings routes!
      assert.equal((await apiCall(baseUrl, 'GET', `/api/teacher/earnings/overview?teacherId=${teacherBId}`, { token: tokTeacherA })).status, 400)
      assert.equal((await apiCall(baseUrl, 'GET', `/api/teacher/earnings?teacherId=${teacherBId}`, { token: tokTeacherA })).status, 400)
      assert.equal((await apiCall(baseUrl, 'GET', `/api/teacher/earnings/statistics?teacherId=${teacherBId}`, { token: tokTeacherA })).status, 400)
      assert.equal((await apiCall(baseUrl, 'GET', `/api/teacher/earnings/transactions?teacherId=${teacherBId}`, { token: tokTeacherA })).status, 400)

      // Invalid UUID param -> 400
      assert.equal((await apiCall(baseUrl, 'GET', '/api/teacher/earnings/not-a-valid-uuid', { token: tokTeacherA })).status, 400)
      assert.equal((await apiCall(baseUrl, 'GET', '/api/admin/earnings/not-a-valid-uuid', { token: tokAdmin })).status, 400)
      assert.equal((await apiCall(baseUrl, 'GET', '/api/admin/teachers/not-a-valid-uuid/earnings', { token: tokAdmin })).status, 400)

      // Invalid calendar date (Feb 31) -> 400
      assert.equal(
        (await apiCall(baseUrl, 'GET', '/api/teacher/earnings/statistics?period=custom&startDate=2026-02-31&endDate=2026-03-05', { token: tokTeacherA })).status,
        400
      )
      // Invalid policy holdingPeriodDays (31, -1) and BPS sum != 10000 and unknown body field -> 400
      assert.equal(
        (await apiCall(baseUrl, 'POST', '/api/admin/commissions/policies', {
          token: tokAdmin,
          body: { name: 'Bad31', teacherRateBps: 7000, platformRateBps: 3000, holdingPeriodDays: 31 }
        })).status,
        400
      )
      assert.equal(
        (await apiCall(baseUrl, 'POST', '/api/admin/commissions/policies', {
          token: tokAdmin,
          body: { name: 'BadNeg', teacherRateBps: 7000, platformRateBps: 3000, holdingPeriodDays: -1 }
        })).status,
        400
      )
      assert.equal(
        (await apiCall(baseUrl, 'POST', '/api/admin/commissions/policies', {
          token: tokAdmin,
          body: { name: 'BadSum', teacherRateBps: 7000, platformRateBps: 2000, holdingPeriodDays: 7 }
        })).status,
        400
      )
      assert.equal(
        (await apiCall(baseUrl, 'POST', '/api/admin/commissions/policies', {
          token: tokAdmin,
          body: { name: 'ExtraField', teacherRateBps: 7000, platformRateBps: 3000, holdingPeriodDays: 7, evil: true }
        })).status,
        400
      )
      // Reconciliation window > 31 days -> 400
      assert.equal(
        (await apiCall(baseUrl, 'GET', '/api/admin/earnings/reconciliation?from=2026-01-01&to=2026-03-01', { token: tokAdmin })).status,
        400
      )
    })

    // -----------------------------------------------------------------
    // 3. POLICY & ACTIVATION LIFECYCLE + OPTIMISTIC CONCURRENCY (409)
    // -----------------------------------------------------------------
    let policyV1Id = ''
    await check('3. Admin Policy & Activation HTTP lifecycle: 409 enable without policy, 201 create v1, 200 activate, 409 stale expectedCurrentVersion, 201 v2 & v3', async () => {
      // Initial activation state is disabled
      const actInit = await apiCall(baseUrl, 'GET', '/api/admin/commissions/activation', { token: tokAdmin })
      assert.equal(actInit.status, 200)
      assert.equal(actInit.headers.get('cache-control'), 'no-store')
      assert.equal((actInit.json.data as { currentState: { enabled: boolean } }).currentState.enabled, false)

      // Enabling before any policy exists -> 409 Conflict!
      const actFail = await apiCall(baseUrl, 'POST', '/api/admin/commissions/activation', {
        token: tokAdmin,
        body: { enabled: true, reason: 'Try enable without policy' }
      })
      assert.equal(actFail.status, 409)

      // Create policy v1 (70/30, 7d) -> 201 Created
      const p1 = await apiCall(baseUrl, 'POST', '/api/admin/commissions/policies', {
        token: tokAdmin,
        body: { name: 'Standard 70/30 v1', teacherRateBps: 7000, platformRateBps: 3000, holdingPeriodDays: 7, expectedCurrentVersion: 0 }
      })
      assert.equal(p1.status, 201)
      const p1Data = p1.json.data as { policy: { id: string; version: number }; supersededPolicyId: string | null }
      assert.equal(p1Data.policy.version, 1)
      assert.equal(p1Data.supersededPolicyId, null)
      policyV1Id = p1Data.policy.id

      // Enable commission -> 200 OK
      const actOk = await apiCall(baseUrl, 'POST', '/api/admin/commissions/activation', {
        token: tokAdmin,
        body: { enabled: true, reason: 'STEP 09.4 test activation' }
      })
      assert.equal(actOk.status, 200)
      assert.equal((actOk.json.data as { enabled: boolean }).enabled, true)

      // Create policy v2 (80/20, 0d) with matching expectedCurrentVersion: 1 -> 201 Created
      const p2 = await apiCall(baseUrl, 'POST', '/api/admin/commissions/policies', {
        token: tokAdmin,
        body: { name: 'Promo 80/20 0d v2', teacherRateBps: 8000, platformRateBps: 2000, holdingPeriodDays: 0, expectedCurrentVersion: 1 }
      })
      assert.equal(p2.status, 201)
      assert.equal((p2.json.data as { policy: { version: number }; supersededPolicyId: string }).policy.version, 2)
      assert.equal((p2.json.data as { supersededPolicyId: string }).supersededPolicyId, policyV1Id)

      // Stale expectedCurrentVersion: 1 -> 409 Conflict!
      const pStale = await apiCall(baseUrl, 'POST', '/api/admin/commissions/policies', {
        token: tokAdmin,
        body: { name: 'Stale', teacherRateBps: 7000, platformRateBps: 3000, holdingPeriodDays: 7, expectedCurrentVersion: 1 }
      })
      assert.equal(pStale.status, 409)

      // Valid expectedCurrentVersion: 2 -> 201 Created (v3: 70/30, 7d)
      const p3 = await apiCall(baseUrl, 'POST', '/api/admin/commissions/policies', {
        token: tokAdmin,
        body: { name: 'Standard 70/30 v3', teacherRateBps: 7000, platformRateBps: 3000, holdingPeriodDays: 7, expectedCurrentVersion: 2 }
      })
      assert.equal(p3.status, 201)
      assert.equal((p3.json.data as { policy: { version: number } }).policy.version, 3)

      // GET policies lists newest first with activePolicy v3
      const list = await apiCall(baseUrl, 'GET', '/api/admin/commissions/policies', { token: tokAdmin })
      assert.equal(list.status, 200)
      const listData = list.json.data as { activePolicy: { version: number }; policies: Array<{ version: number }> }
      assert.equal(listData.activePolicy.version, 3)
      assert.deepEqual(listData.policies.map((p) => p.version), [3, 2, 1])
    })

    // -----------------------------------------------------------------
    // 4. END-TO-END MONEY FLOW VIA HTTP, OWNERSHIP ISOLATION & SANITIZATION
    // -----------------------------------------------------------------
    const courseAId = randomUUID()
    const courseBId = randomUUID()
    const courseInactiveId = randomUUID()
    await prisma.course.createMany({
      data: [
        { id: courseAId, title: 'TypeScript Pro', slug: `ts-pro-${courseAId.slice(0, 8)}`, price: 500000, status: 'APPROVED', categoryId, authorId: teacherAId },
        { id: courseBId, title: 'Prisma Mastery', slug: `prisma-m-${courseBId.slice(0, 8)}`, price: 200000, status: 'APPROVED', categoryId, authorId: teacherBId },
        { id: courseInactiveId, title: 'Legacy Inactive Course', slug: `inact-c-${courseInactiveId.slice(0, 8)}`, price: 300000, status: 'APPROVED', categoryId, authorId: teacherInactiveId }
      ]
    })

    const couponCode = `C094-${randomUUID().slice(0, 6)}`
    await prisma.coupon.create({ data: { title: '100k off', code: couponCode, type: 'NUMBER', value: 100000, active: true } })

    const buyer1 = randomUUID()
    const buyer2 = randomUUID()
    const buyer3 = randomUUID()
    await prisma.user.createMany({
      data: [
        { id: buyer1, email: `b1@s094.invalid`, username: 'B1', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true },
        { id: buyer2, email: `b2@s094.invalid`, username: 'B2', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true },
        { id: buyer3, email: `b3@s094.invalid`, username: 'B3', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true }
      ]
    })

    // Settle Order A for Teacher A (500k - 100k = 400k @ 70/30 7d -> 280k PENDING)
    const coA = await createSepayOrderService(buyer1, { courseId: courseAId, couponCode })
    await processSepayPayment(makeAuthSepayPayment(coA.order.paymentCode!, 400000).auth)
    const earnA = await commissionRepo.findTeacherEarningByOrderId(coA.order.id)
    assert(earnA)

    // Settle Order for INACTIVE Teacher (300k @ 70/30 7d -> 210k PENDING)
    const coInact = await createSepayOrderService(buyer3, { courseId: courseInactiveId })
    await processSepayPayment(makeAuthSepayPayment(coInact.order.paymentCode!, 300000).auth)
    const earnInact = await commissionRepo.findTeacherEarningByOrderId(coInact.order.id)
    assert(earnInact)

    // Switch to 0-day immediate policy v4 (80/20 0d) and settle Order B for Teacher B (200k -> 160k AVAILABLE)
    const p4 = await apiCall(baseUrl, 'POST', '/api/admin/commissions/policies', {
      token: tokAdmin,
      body: { name: 'Immediate 80/20 v4', teacherRateBps: 8000, platformRateBps: 2000, holdingPeriodDays: 0, expectedCurrentVersion: 3 }
    })
    assert.equal(p4.status, 201)
    const coB = await createSepayOrderService(buyer2, { courseId: courseBId })
    await processSepayPayment(makeAuthSepayPayment(coB.order.paymentCode!, 200000).auth)
    const earnB = await commissionRepo.findTeacherEarningByOrderId(coB.order.id)
    assert(earnB)

    // Also seed a matured historical PENDING earning for Teacher A under policy v3/v1? Wait: policy v1 started moments ago.
    // Let's seed an earlier activation/policy? No — we already have earnA (PENDING 280k) and earnB (AVAILABLE 160k);
    // let's create a 2nd 0d immediate earning for Teacher A (500k @ 80/20 -> 400k AVAILABLE) so Teacher A has BOTH pending (280k) AND available (400k),
    // AND let's also verify a real PENDING -> AVAILABLE release flow by backdating an isolated past policy window!
    const buyer4 = randomUUID()
    await prisma.user.create({ data: { id: buyer4, email: `b4@s094.invalid`, username: 'B4', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true } })
    const coA2 = await createSepayOrderService(buyer4, { courseId: courseAId })
    await processSepayPayment(makeAuthSepayPayment(coA2.order.paymentCode!, 500000).auth)
    const earnA2 = await commissionRepo.findTeacherEarningByOrderId(coA2.order.id)
    assert(earnA2 && earnA2.status === 'AVAILABLE')

    await check('4. Teacher HTTP endpoints: overview, list, detail, statistics (zero-filled), transactions, exact whole-VND strings, no-store, zero writes, sanitization', async () => {
      const ledgerBefore = await prisma.teacherLedgerEntry.count()

      // Overview
      const ov = await apiCall(baseUrl, 'GET', '/api/teacher/earnings/overview', { token: tokTeacherA })
      assert.equal(ov.status, 200)
      assert.equal(ov.headers.get('cache-control'), 'no-store')
      const ovData = ov.json.data as {
        currency: string
        activePolicy: { version: number }
        currentBalances: Record<string, string>
        counts: { totalEarnings: number; pendingEarnings: number; availableEarnings: number }
      }
      assert.equal(ovData.currency, 'VND')
      assert.equal(ovData.activePolicy.version, 4)
      assert.equal(ovData.currentBalances.pendingBalance, '280000')
      assert.equal(ovData.currentBalances.availableBalance, '400000')
      assert.equal(ovData.currentBalances.reservedBalance, '0')
      assert.equal(ovData.currentBalances.paidOutBalance, '0')
      assert.equal(ovData.currentBalances.lifetimeRecognized, '680000')
      assert.equal(ovData.counts.totalEarnings, 2)
      assert.equal(ovData.counts.pendingEarnings, 1)
      assert.equal(ovData.counts.availableEarnings, 1)

      // List + pagination + status filter
      const list = await apiCall(baseUrl, 'GET', '/api/teacher/earnings?page=1&limit=10&sortBy=teacherAmount&order=desc', { token: tokTeacherA })
      assert.equal(list.status, 200)
      assert.equal(list.headers.get('cache-control'), 'no-store')
      const listData = list.json.data as { earnings: Array<{ id: string; teacherAmount: string; status: string }>; pagination: { total: number } }
      assert.equal(listData.pagination.total, 2)
      assert.equal(listData.earnings[0].teacherAmount, '400000')
      assert.equal(listData.earnings[1].teacherAmount, '280000')

      // Detail + Sanitization (ZERO rawPayload, referenceCode, accountNumber!)
      const det = await apiCall(baseUrl, 'GET', `/api/teacher/earnings/${earnA.id}`, { token: tokTeacherA })
      assert.equal(det.status, 200)
      assert.equal(det.headers.get('cache-control'), 'no-store')
      assert(!det.rawText.includes('rawPayload'), 'rawPayload leaked in teacher detail!')
      assert(!det.rawText.includes('referenceCode'), 'referenceCode leaked in teacher detail!')
      assert(!det.rawText.includes(process.env.SEPAY_BANK_ACCOUNT!), 'bank account leaked in teacher detail!')
      const detData = det.json.data as { earning: { grossAmount: string; teacherAmount: string }; ledgerEntries: unknown[] }
      assert.equal(detData.earning.grossAmount, '500000')
      assert.equal(detData.earning.teacherAmount, '280000')
      assert.equal(detData.ledgerEntries.length, 1)

      // Statistics (7days zero-filled in Asia/Ho_Chi_Minh)
      const st = await apiCall(baseUrl, 'GET', '/api/teacher/earnings/statistics?period=7days&timezone=Asia/Ho_Chi_Minh', { token: tokTeacherA })
      assert.equal(st.status, 200)
      assert.equal(st.headers.get('cache-control'), 'no-store')
      const stData = st.json.data as {
        periodSummary: { totalCommissionBase: string; totalTeacherEarnings: string; totalPlatformShare: string; earningCount: number }
        currentBalances: Record<string, string>
        timeline: Array<{ date: string; teacherEarnings: string; platformShare: string; earningCount: number }>
        byCourse: Array<{ courseId: string; teacherEarnings: string; earningCount: number }>
      }
      assert.equal(stData.periodSummary.totalCommissionBase, '900000')
      assert.equal(stData.periodSummary.totalTeacherEarnings, '680000')
      assert.equal(stData.periodSummary.totalPlatformShare, '220000')
      assert.equal(stData.periodSummary.earningCount, 2)
      assert.equal(stData.timeline.length, 7) // Exactly 7 zero-filled daily buckets!
      assert.equal(stData.byCourse.length, 1)
      assert.equal(stData.byCourse[0].courseId, courseAId)
      assert.equal(stData.byCourse[0].teacherEarnings, '680000')

      // Transactions (append-only ledger history)
      const txList = await apiCall(baseUrl, 'GET', '/api/teacher/earnings/transactions?entryType=earning_recognized', { token: tokTeacherA })
      assert.equal(txList.status, 200)
      assert.equal(txList.headers.get('cache-control'), 'no-store')
      const txData = txList.json.data as { transactions: Array<{ entryType: string; pendingDelta: string; availableDelta: string }>; pagination: { total: number } }
      assert.equal(txData.pagination.total, 2)
      assert(txData.transactions.every((t) => t.entryType === 'earning_recognized'))

      // GET endpoints performed ZERO financial writes
      assert.equal(await prisma.teacherLedgerEntry.count(), ledgerBefore)
    })

    // -----------------------------------------------------------------
    // 5. OWNERSHIP ISOLATION & COURSE AUTHOR TRANSFER IMMUTABILITY
    // -----------------------------------------------------------------
    await check('5. Ownership isolation: cross-teacher detail 403, missing 404, course ownership transfer preserves historical TeacherEarning visibility', async () => {
      assert.equal((await apiCall(baseUrl, 'GET', `/api/teacher/earnings/${earnB.id}`, { token: tokTeacherA })).status, 403)
      assert.equal((await apiCall(baseUrl, 'GET', `/api/teacher/earnings/${randomUUID()}`, { token: tokTeacherA })).status, 404)

      // Transfer Course A ownership from Teacher A -> Teacher B!
      await prisma.course.update({ where: { id: courseAId }, data: { authorId: teacherBId } })

      // Teacher A STILL owns & sees historical earnA; Teacher B STILL gets 403!
      assert.equal((await apiCall(baseUrl, 'GET', `/api/teacher/earnings/${earnA.id}`, { token: tokTeacherA })).status, 200)
      assert.equal((await apiCall(baseUrl, 'GET', `/api/teacher/earnings/${earnA.id}`, { token: tokTeacherB })).status, 403)
      const listB = await apiCall(baseUrl, 'GET', '/api/teacher/earnings', { token: tokTeacherB })
      const idsB = (listB.json.data as { earnings: Array<{ id: string }> }).earnings.map((e) => e.id)
      assert.deepEqual(idsB, [earnB.id])
    })

    // -----------------------------------------------------------------
    // 6. END-TO-END PENDING -> AVAILABLE RELEASE REFLECTED VIA HTTP
    // -----------------------------------------------------------------
    await check('6. End-to-end release reflected via HTTP overview & transactions (real PostgreSQL release flow)', async () => {
      // Seed a historical matured PENDING earning for Teacher B inside a past enabled window & policy
      const pastStart = new Date(Date.now() - 20 * DAY_MS)
      const firstWin = (await commissionRepo.listActivationWindows())[0]
      const firstPol = (await commissionRepo.listCommissionPolicies()).find((p) => p.version === 1)!
      // Create non-overlapping earlier historical policy v0? No: version >= 1 and GiST excludes overlaps!
      // Instead create a brand new policy v5 with holdingPeriodDays = 1? Even cleaner: verify releaseTeacherEarningService
      // on a newly inserted non-overlapping historical policy (version 5, effectiveFrom = pastStart, effectiveUntil = firstPol.effectiveFrom)
      // and non-overlapping earlier activation window [pastStart, firstWin.effectiveFrom)!
      const histPol = await prisma.commissionPolicy.create({
        data: {
          version: 5,
          name: 'Hist Release Policy',
          teacherRateBps: 7000,
          platformRateBps: 3000,
          holdingPeriodDays: 7,
          status: 'SUPERSEDED',
          effectiveFrom: pastStart,
          effectiveUntil: firstPol.effectiveFrom,
          createdById: adminActiveId
        }
      })
      await prisma.commissionActivationWindow.create({
        data: {
          enabled: true,
          effectiveFrom: pastStart,
          effectiveUntil: firstWin.effectiveFrom,
          changedById: adminActiveId,
          reason: 'Hist window for HTTP release check'
        }
      })
      const recAt = new Date(Date.now() - 10 * DAY_MS)
      const availAt = new Date(Date.now() - 3 * DAY_MS)
      const histOrdId = randomUUID()
      const histPtId = randomUUID()
      const histEarnId = randomUUID()
      const histSepId = BigInt(nextSepayTxId())
      await prisma.$transaction(async (tx) => {
        await tx.order.create({
          data: {
            id: histOrdId,
            code: `H094-${histOrdId.slice(0, 6)}`,
            userId: buyer1,
            courseId: courseBId,
            amount: 100000,
            discount: 0,
            total: 100000,
            status: 'COMPLETED',
            paymentMethod: 'SEPAY_BANK_TRANSFER',
            paymentCode: `DH${histSepId.toString().slice(-8)}`,
            paidAt: recAt,
            createdAt: recAt
          }
        })
        await tx.paymentTransaction.create({
          data: {
            id: histPtId,
            sepayTransactionId: histSepId,
            orderId: histOrdId,
            gateway: 'MBBank',
            accountNumber: process.env.SEPAY_BANK_ACCOUNT!,
            transferType: 'in',
            transferAmount: 100000,
            content: 'Hist release check',
            status: 'SUCCESS',
            rawPayload: { id: Number(histSepId) },
            processedAt: recAt
          }
        })
        await commissionRepo.createTeacherEarning(
          {
            id: histEarnId,
            orderId: histOrdId,
            paymentTransactionId: histPtId,
            teacherId: teacherBId,
            courseId: courseBId,
            originalCourseId: courseBId,
            courseTitleSnapshot: 'Prisma Mastery',
            commissionPolicyId: histPol.id,
            commissionPolicyVersion: 5,
            holdingPeriodDaysSnapshot: 7,
            completionSource: 'SEPAY_WEBHOOK',
            paymentMethodSnapshot: 'SEPAY_BANK_TRANSFER',
            currency: 'VND',
            grossAmount: 100000,
            discountAmount: 0,
            commissionBase: 100000,
            teacherRateBps: 7000,
            platformRateBps: 3000,
            teacherAmount: 70000,
            platformAmount: 30000,
            status: 'PENDING',
            recognizedAt: recAt,
            availableAt: availAt,
            releasedAt: null
          },
          tx
        )
        await commissionRepo.appendTeacherLedgerEntry(
          {
            teacherId: teacherBId,
            earningId: histEarnId,
            entryType: 'EARNING_RECOGNIZED',
            currency: 'VND',
            pendingDelta: 70000,
            availableDelta: 0,
            reservedDelta: 0,
            paidOutDelta: 0,
            idempotencyKey: `earning:${histEarnId}:recognized`,
            reason: 'Hist rec',
            createdById: null
          },
          tx
        )
      })

      // Before release: Teacher B overview shows pending=70000, available=160000
      const beforeOv = await apiCall(baseUrl, 'GET', '/api/teacher/earnings/overview', { token: tokTeacherB })
      const bBal = (beforeOv.json.data as { currentBalances: Record<string, string> }).currentBalances
      assert.equal(bBal.pendingBalance, '70000')
      assert.equal(bBal.availableBalance, '160000')

      // Release matured earning
      const rel = await releaseTeacherEarningService(histEarnId)
      assert.equal(rel.status, 'RELEASED')

      // After release: Teacher B overview shows pending=0, available=230000 & transactions has earning_released!
      const afterOv = await apiCall(baseUrl, 'GET', '/api/teacher/earnings/overview', { token: tokTeacherB })
      const aBal = (afterOv.json.data as { currentBalances: Record<string, string> }).currentBalances
      assert.equal(aBal.pendingBalance, '0')
      assert.equal(aBal.availableBalance, '230000')

      const relTx = await apiCall(baseUrl, 'GET', '/api/teacher/earnings/transactions?entryType=earning_released', { token: tokTeacherB })
      const relItems = (relTx.json.data as { transactions: Array<{ pendingDelta: string; availableDelta: string }> }).transactions
      assert.equal(relItems.length, 1)
      assert.equal(relItems[0].pendingDelta, '-70000')
      assert.equal(relItems[0].availableDelta, '70000')
    })

    // -----------------------------------------------------------------
    // 7. ADMIN EARNINGS INSPECTION, INACTIVE TEACHER & RECONCILIATION
    // -----------------------------------------------------------------
    await check('7. Admin HTTP endpoints: /earnings, /earnings/:id (sanitized), /earnings/statistics, /teachers/:teacherId/earnings (INACTIVE teacher), /earnings/reconciliation (CONSISTENT, read-only)', async () => {
      // Platform list
      const admList = await apiCall(baseUrl, 'GET', '/api/admin/earnings?limit=20', { token: tokAdmin })
      assert.equal(admList.status, 200)
      assert.equal(admList.headers.get('cache-control'), 'no-store')
      assert.equal((admList.json.data as { pagination: { total: number } }).pagination.total, 5)

      // Admin detail + sanitization
      const admDet = await apiCall(baseUrl, 'GET', `/api/admin/earnings/${earnA.id}`, { token: tokAdmin })
      assert.equal(admDet.status, 200)
      assert(!admDet.rawText.includes('rawPayload'), 'rawPayload leaked in admin detail!')
      assert(!admDet.rawText.includes('referenceCode'), 'referenceCode leaked in admin detail!')
      assert(!admDet.rawText.includes(process.env.SEPAY_BANK_ACCOUNT!), 'bank account leaked in admin detail!')
      assert.equal((admDet.json.data as { paymentEvidence: { transferAmount: string } }).paymentEvidence.transferAmount, '400000')

      // Admin statistics (separates outstandingLiabilities from settledDisbursements)
      const admSt = await apiCall(baseUrl, 'GET', '/api/admin/earnings/statistics', { token: tokAdmin })
      assert.equal(admSt.status, 200)
      const admStData = admSt.json.data as {
        outstandingLiabilities: { pendingBalance: string; availableBalance: string; reservedBalance: string; totalOutstanding: string }
        settledDisbursements: { paidOutBalance: string }
      }
      // Pending: 280k (A) + 210k (Inactive) = 490k; Available: 400k (A2) + 160k (B) + 70k (B hist) = 630k; Total = 1,120,000
      assert.equal(admStData.outstandingLiabilities.pendingBalance, '490000')
      assert.equal(admStData.outstandingLiabilities.availableBalance, '630000')
      assert.equal(admStData.outstandingLiabilities.reservedBalance, '0')
      assert.equal(admStData.outstandingLiabilities.totalOutstanding, '1120000')
      assert.equal(admStData.settledDisbursements.paidOutBalance, '0')

      // Admin inspecting INACTIVE teacher earnings -> 200 OK with preserved obligations!
      const admInact = await apiCall(baseUrl, 'GET', `/api/admin/teachers/${teacherInactiveId}/earnings`, { token: tokAdmin })
      assert.equal(admInact.status, 200)
      const inactData = admInact.json.data as {
        teacher: { status: string }
        currentBalances: { pendingBalance: string; lifetimeRecognized: string }
        earnings: unknown[]
      }
      assert.equal(inactData.teacher.status, 'INACTIVE')
      assert.equal(inactData.currentBalances.pendingBalance, '210000')
      assert.equal(inactData.currentBalances.lifetimeRecognized, '210000')
      assert.equal(inactData.earnings.length, 1)

      // Admin inspecting missing teacher -> 404
      assert.equal((await apiCall(baseUrl, 'GET', `/api/admin/teachers/${randomUUID()}/earnings`, { token: tokAdmin })).status, 404)

      // Admin read-only reconciliation -> 200 OK, automaticRepair=false, CONSISTENT, 0 drift
      const recon = await apiCall(baseUrl, 'GET', '/api/admin/earnings/reconciliation?limit=200', { token: tokAdmin })
      assert.equal(recon.status, 200)
      assert.equal(recon.headers.get('cache-control'), 'no-store')
      const rData = recon.json.data as {
        automaticRepair: boolean
        status: string
        scan: { complete: boolean }
        summary: { discrepancyCount: number; totalAbsoluteDiscrepancyVnd: string; netSignedDiscrepancyVnd: string }
      }
      assert.equal(rData.automaticRepair, false)
      assert.equal(rData.status, 'CONSISTENT')
      assert.equal(rData.scan.complete, true)
      assert.equal(rData.summary.discrepancyCount, 0)
      assert.equal(rData.summary.totalAbsoluteDiscrepancyVnd, '0')
      assert.equal(rData.summary.netSignedDiscrepancyVnd, '0')
    })

    console.log('\n====================================================================')
    console.log('STEP 09.4 TEACHER & ADMIN EARNINGS HTTP API TEST SUMMARY')
    console.log(`  TOTAL PASSED: ${passed}`)
    console.log(`  TOTAL FAILED: ${failed}`)
    console.log('====================================================================')
    assert.equal(failed, 0, `${failed} STEP 09.4 HTTP tests failed`)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error('STEP 09.4 HTTP API suite FAILED:', err)
  process.exitCode = 1
})
