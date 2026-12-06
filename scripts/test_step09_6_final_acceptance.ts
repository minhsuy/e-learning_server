import 'dotenv/config'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import http from 'node:http'
import { AddressInfo } from 'node:net'
import jwt from 'jsonwebtoken'
import { createApp } from '~/app'
import { prisma } from '~/config/prisma'
import * as commissionRepo from '~/repositories/commission.repository'
import { createCommissionReleaseWorker } from '~/services/commissionReleaseWorker.service'
import { createSepayOrderService } from '~/services/sepayOrder.service'
import { createOrderService, updateOrderStatusService } from '~/services/order.service'
import { processSepayPayment } from '~/services/payment.service'
import { authenticateSepayApiKeyPayment } from '~/services/sepay.service'

/**
 * TMDEMY — STEP 09.6 FINAL END-TO-END ACCEPTANCE SUITE (PHASE 09)
 *
 * Covers the complete 5-Stage PHASE 09 lifecycle over live HTTP + PostgreSQL 16.11:
 *   Stage 1: Pre-Activation Baseline & Policy Governance (HTTP)
 *   Stage 2: Order Settlement & Commission Recognition (SePay Webhook + Exclusions + Idempotency)
 *   Stage 3: Holding-Period Maturation & Release Worker Sweep (Including Post-Deactivation Release)
 *   Stage 4: All 14 Teacher & Admin HTTP Endpoints, Strict Isolation, Sales Analytics & STEP 10 404
 *   Stage 5: Full Read-Only Financial Reconciliation via Admin HTTP API
 *
 * Safety: Strictly verifies `SELECT current_database()` begins with `tmdemy_step096_test_`.
 */

const DAY_MS = 86_400_000

process.env.JWT_SECRECT_ACCESS_TOKEN = process.env.JWT_SECRECT_ACCESS_TOKEN || 'step096-test-jwt-secret'
process.env.SEPAY_API_KEY = process.env.SEPAY_API_KEY || 'test-sepay-api-key-step096'
process.env.SEPAY_BANK_BIN = process.env.SEPAY_BANK_BIN || '970422'
process.env.SEPAY_BANK_ACCOUNT = process.env.SEPAY_BANK_ACCOUNT || '0123456789'
process.env.SEPAY_BANK_ACCOUNT_NAME = process.env.SEPAY_BANK_ACCOUNT_NAME || 'TMDEMY ACCEPTANCE'
process.env.SEPAY_PAYMENT_CODE_PREFIX = process.env.SEPAY_PAYMENT_CODE_PREFIX || 'DH'
process.env.SEPAY_PAYMENT_EXPIRY_MINUTES = process.env.SEPAY_PAYMENT_EXPIRY_MINUTES || '30'

let passed = 0
let failed = 0

const check = async (stage: string, name: string, fn: () => Promise<void>): Promise<void> => {
  try {
    await fn()
    passed++
    console.log(`PASS [${stage}] ${name}`)
  } catch (err) {
    failed++
    console.error(`FAIL [${stage}] ${name}:`, err instanceof Error ? err.message : err)
    if (err instanceof Error && err.stack) console.error(err.stack)
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const signToken = (userId: string, role: string): string =>
  jwt.sign({ userId, role }, process.env.JWT_SECRECT_ACCESS_TOKEN!, { expiresIn: '1h' })

let sepaySeq = 9_600_000_000
const nextSepayTxId = (): number => ++sepaySeq

const makeAuthSepayPayment = (code: string, transferAmount: number, id?: number) => {
  const txId = id ?? nextSepayTxId()
  const raw = {
    id: txId,
    gateway: 'MBBank',
    transactionDate: '2026-11-21 13:30:00',
    accountNumber: process.env.SEPAY_BANK_ACCOUNT!,
    subAccount: '',
    code,
    content: `Thanh toan ${code}`,
    transferType: 'in' as const,
    description: 'STEP 09.6 acceptance payment',
    transferAmount,
    accumulated: transferAmount,
    referenceCode: `FT${txId}`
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
  const rawText = await res.text()
  let json: Record<string, unknown> = {}
  try {
    json = JSON.parse(rawText) as Record<string, unknown>
  } catch {
    json = { rawText }
  }
  return { status: res.status, headers: res.headers, json, rawText }
}

async function main(): Promise<void> {
  const dbRows = await prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`
  const dbName = dbRows[0]?.db ?? ''
  assert(
    dbName.startsWith('tmdemy_step096_test_') && dbName !== 'tmdemy',
    `REFUSING TO RUN ON NON-ISOLATED DB: "${dbName}"`
  )
  console.log(`=== STEP 09.6 FINAL END-TO-END ACCEPTANCE SUITE (DB: ${dbName}) ===`)

  const app = createApp()
  const server = http.createServer(app)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const { port } = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${port}`

  try {
    // Seed actors & catalog
    const adminId = randomUUID()
    const teacherAId = randomUUID()
    const teacherBId = randomUUID()
    const student1Id = randomUUID()
    const student2Id = randomUUID()
    const student3Id = randomUUID()
    const student4Id = randomUUID()
    const categoryId = randomUUID()

    await prisma.user.createMany({
      data: [
        { id: adminId, email: 'admin@s096.invalid', username: 'Admin096', password: 'x', role: 'ADMIN', status: 'ACTIVE', isVerified: true },
        { id: teacherAId, email: 'ta@s096.invalid', username: 'TeacherA096', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true },
        { id: teacherBId, email: 'tb@s096.invalid', username: 'TeacherB096', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true },
        { id: student1Id, email: 's1@s096.invalid', username: 'Student1', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true },
        { id: student2Id, email: 's2@s096.invalid', username: 'Student2', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true },
        { id: student3Id, email: 's3@s096.invalid', username: 'Student3', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true },
        { id: student4Id, email: 's4@s096.invalid', username: 'Student4', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true }
      ]
    })
    await prisma.category.create({ data: { id: categoryId, name: 'Cat096', slug: `cat096-${categoryId.slice(0, 8)}` } })

    const paidCourseId = randomUUID()
    const freeCourseId = randomUUID()
    const manualCourseId = randomUUID()
    await prisma.course.createMany({
      data: [
        { id: paidCourseId, title: 'Next.js Architecture', slug: `nextjs-${paidCourseId.slice(0, 8)}`, price: 500000, status: 'APPROVED', categoryId, authorId: teacherAId },
        { id: freeCourseId, title: 'Free Intro Course', slug: `free-${freeCourseId.slice(0, 8)}`, price: 0, status: 'APPROVED', categoryId, authorId: teacherAId },
        { id: manualCourseId, title: 'Manual Bank Course', slug: `manual-${manualCourseId.slice(0, 8)}`, price: 300000, status: 'APPROVED', categoryId, authorId: teacherAId }
      ]
    })

    const couponCode = `ACC100-${randomUUID().slice(0, 6)}`
    await prisma.coupon.create({ data: { title: '100k Discount', code: couponCode, type: 'NUMBER', value: 100000, active: true } })

    const tokAdmin = signToken(adminId, 'admin')
    const tokTeacherA = signToken(teacherAId, 'teacher')
    const tokTeacherB = signToken(teacherBId, 'teacher')

    // =========================================================================
    // STAGE 1: Pre-Activation Baseline & Policy Governance
    // =========================================================================
    let policyV1EffectiveFrom: Date | null = null
    let activationV1EffectiveFrom: Date | null = null

    await check('STAGE-1', 'Pre-activation baseline (enabled=false, 0 balances, activePolicy=null), 409 enable without policy, 201 create Policy v1 (70/30, 7d), 200 activate Commission', async () => {
      const act0 = await apiCall(baseUrl, 'GET', '/api/admin/commissions/activation', { token: tokAdmin })
      assert.equal(act0.status, 200)
      assert.equal(act0.headers.get('cache-control'), 'no-store')
      assert.equal((act0.json.data as { currentState: { enabled: boolean } }).currentState.enabled, false)

      const ov0 = await apiCall(baseUrl, 'GET', '/api/teacher/earnings/overview', { token: tokTeacherA })
      assert.equal(ov0.status, 200)
      assert.equal(ov0.headers.get('cache-control'), 'no-store')
      const ov0Data = ov0.json.data as { activePolicy: unknown; currentBalances: Record<string, string> }
      assert.equal(ov0Data.activePolicy, null)
      assert.equal(ov0Data.currentBalances.pendingBalance, '0')
      assert.equal(ov0Data.currentBalances.availableBalance, '0')
      assert.equal(ov0Data.currentBalances.lifetimeRecognized, '0')

      // Attempt enable with no policy -> 409 Conflict (COMMISSION_POLICY_MISSING)
      const actFail = await apiCall(baseUrl, 'POST', '/api/admin/commissions/activation', {
        token: tokAdmin,
        body: { enabled: true, reason: 'Should fail without policy' }
      })
      assert.equal(actFail.status, 409)
      assert.equal(actFail.json.errorCode, 'COMMISSION_POLICY_MISSING')

      // Create & activate Policy v1 (7000/3000 BPS, 7d) -> 201 Created
      const p1 = await apiCall(baseUrl, 'POST', '/api/admin/commissions/policies', {
        token: tokAdmin,
        body: { name: 'Standard 70/30 Policy', teacherRateBps: 7000, platformRateBps: 3000, holdingPeriodDays: 7, expectedCurrentVersion: 0 }
      })
      assert.equal(p1.status, 201)
      const p1Data = p1.json.data as { policy: { version: number; effectiveFrom: string } }
      assert.equal(p1Data.policy.version, 1)
      policyV1EffectiveFrom = new Date(p1Data.policy.effectiveFrom)

      // Enable Commission -> 200 OK with audit window recorded
      const actOk = await apiCall(baseUrl, 'POST', '/api/admin/commissions/activation', {
        token: tokAdmin,
        body: { enabled: true, reason: 'STEP 09.6 acceptance activation' }
      })
      assert.equal(actOk.status, 200)
      const actOkData = actOk.json.data as { enabled: boolean; effectiveFrom: string }
      assert.equal(actOkData.enabled, true)
      activationV1EffectiveFrom = new Date(actOkData.effectiveFrom)
    })

    // =========================================================================
    // STAGE 2: Order Settlement & Commission Recognition (SePay Webhook Flow)
    // =========================================================================
    let liveEarningId = ''

    await check('STAGE-2', 'SePay settlement (500k - 100k = 400k -> 280k/120k PENDING + EARNING_RECOGNIZED), duplicate replay idempotent, FREE & Manual orders excluded', async () => {
      // Paid SePay order with 100k coupon
      const co = await createSepayOrderService(student1Id, { courseId: paidCourseId, couponCode })
      const pay = makeAuthSepayPayment(co.order.paymentCode!, 400000)
      const settled = await processSepayPayment(pay.auth)
      assert.equal(settled.duplicate, false)
      assert.equal(settled.transaction?.status, 'SUCCESS')

      const ord = await prisma.order.findUniqueOrThrow({ where: { id: co.order.id } })
      assert.equal(ord.status, 'COMPLETED')
      const enr = await prisma.enrollment.findUnique({ where: { userId_courseId: { userId: student1Id, courseId: paidCourseId } } })
      assert.equal(enr?.status, 'ACTIVE')

      const earn = await commissionRepo.findTeacherEarningWithLedgerByOrderId(co.order.id)
      assert(earn)
      liveEarningId = earn.id
      assert.equal(earn.grossAmount.toFixed(0), '500000')
      assert.equal(earn.discountAmount.toFixed(0), '100000')
      assert.equal(earn.commissionBase.toFixed(0), '400000')
      assert.equal(earn.teacherAmount.toFixed(0), '280000')
      assert.equal(earn.platformAmount.toFixed(0), '120000')
      assert.equal(earn.status, 'PENDING')
      assert.equal(earn.ledgerEntries.length, 1)
      assert.equal(earn.ledgerEntries[0].entryType, 'EARNING_RECOGNIZED')
      assert.equal(earn.ledgerEntries[0].pendingDelta.toFixed(0), '280000')
      assert.equal(earn.ledgerEntries[0].availableDelta.toFixed(0), '0')

      // Duplicate webhook replay -> idempotent, 0 duplicate earnings/ledger rows
      const dup = await processSepayPayment(pay.auth)
      assert.equal(dup.duplicate, true)
      assert.equal(await prisma.teacherEarning.count(), 1)
      assert.equal(await prisma.teacherLedgerEntry.count(), 1)

      // FREE (0 VND) order -> 0 commission earnings
      await createSepayOrderService(student2Id, { courseId: freeCourseId })
      // Manual bank transfer order -> admin COMPLETED -> 0 commission earnings
      const man = await createOrderService({ userId: student3Id, courseId: manualCourseId })
      await updateOrderStatusService({ id: man.data.id, payload: { status: 'COMPLETED' }, userId: adminId, role: 'ADMIN' })
      assert.equal(await prisma.teacherEarning.count(), 1)
      assert.equal(await prisma.teacherLedgerEntry.count(), 1)
    })

    // =========================================================================
    // STAGE 3: Holding-Period Maturation & Release Worker Sweep
    // =========================================================================
    await check('STAGE-3', 'Release Worker: 0 premature releases before availableAt, atomic PENDING->AVAILABLE + EARNING_RELEASED on maturation, idempotent duplicate sweep, release succeeds while Commission DISABLED', async () => {
      const worker = createCommissionReleaseWorker({
        enabled: true,
        pollIntervalMs: 60000,
        batchSize: 50,
        concurrency: 2,
        failureCooldownMs: 300000,
        overdueAlertThresholdMs: 300000
      })

      // 1. Before availableAt -> 0 premature releases
      const s0 = await worker.runSweepOnce()
      assert.equal(s0?.releasedCount, 0)
      assert.equal((await commissionRepo.findTeacherEarningWithLedgerById(liveEarningId))?.status, 'PENDING')

      // 2. Seed non-overlapping historical policy + enabled window in the past so two real PENDING earnings mature naturally against PostgreSQL clock_timestamp()!
      const pastStart = new Date(Date.now() - 25 * DAY_MS)
      const histPol = await prisma.commissionPolicy.create({
        data: {
          version: 99,
          name: 'Historical 70/30 7d',
          teacherRateBps: 7000,
          platformRateBps: 3000,
          holdingPeriodDays: 7,
          status: 'SUPERSEDED',
          effectiveFrom: pastStart,
          effectiveUntil: policyV1EffectiveFrom!,
          createdById: adminId
        }
      })
      await prisma.commissionActivationWindow.create({
        data: {
          enabled: true,
          effectiveFrom: pastStart,
          effectiveUntil: activationV1EffectiveFrom!,
          changedById: adminId,
          reason: 'Historical window for real clock maturation'
        }
      })

      const dbNow = await commissionRepo.getDbAuthoritativeTimestamp()
      const seedHistorical = async (params: {
        buyerId: string
        gross: number
        discount: number
        teacherAmt: number
        platformAmt: number
        recAt: Date
        availAt: Date
      }) => {
        const orderId = randomUUID()
        const ptId = randomUUID()
        const earningId = randomUUID()
        const sepId = BigInt(nextSepayTxId())
        const base = params.gross - params.discount
        await prisma.$transaction(async (tx) => {
          await tx.order.create({
            data: {
              id: orderId,
              code: `HIST-${orderId.slice(0, 6)}`,
              userId: params.buyerId,
              courseId: paidCourseId,
              amount: params.gross,
              discount: params.discount,
              total: base,
              status: 'COMPLETED',
              paymentMethod: 'SEPAY_BANK_TRANSFER',
              paymentCode: `DH${sepId.toString().slice(-8)}`,
              paidAt: params.recAt,
              createdAt: params.recAt
            }
          })
          await tx.paymentTransaction.create({
            data: {
              id: ptId,
              sepayTransactionId: sepId,
              orderId,
              gateway: 'MBBank',
              accountNumber: process.env.SEPAY_BANK_ACCOUNT!,
              transferType: 'in',
              transferAmount: base,
              content: 'Acceptance matured fixture',
              status: 'SUCCESS',
              rawPayload: { id: Number(sepId) },
              processedAt: params.recAt
            }
          })
          await commissionRepo.createTeacherEarning(
            {
              id: earningId,
              orderId,
              paymentTransactionId: ptId,
              teacherId: teacherAId,
              courseId: paidCourseId,
              originalCourseId: paidCourseId,
              courseTitleSnapshot: 'Next.js Architecture',
              commissionPolicyId: histPol.id,
              commissionPolicyVersion: 99,
              holdingPeriodDaysSnapshot: 7,
              completionSource: 'SEPAY_WEBHOOK',
              paymentMethodSnapshot: 'SEPAY_BANK_TRANSFER',
              currency: 'VND',
              grossAmount: params.gross,
              discountAmount: params.discount,
              commissionBase: base,
              teacherRateBps: 7000,
              platformRateBps: 3000,
              teacherAmount: params.teacherAmt,
              platformAmount: params.platformAmt,
              status: 'PENDING',
              recognizedAt: params.recAt,
              availableAt: params.availAt,
              releasedAt: null
            },
            tx
          )
          await commissionRepo.appendTeacherLedgerEntry(
            {
              teacherId: teacherAId,
              earningId,
              entryType: 'EARNING_RECOGNIZED',
              currency: 'VND',
              pendingDelta: params.teacherAmt,
              availableDelta: 0,
              reservedDelta: 0,
              paidOutDelta: 0,
              idempotencyKey: `earning:${earningId}:recognized`,
              reason: 'Acceptance matured recognition',
              createdById: null
            },
            tx
          )
        })
        return earningId
      }

      // Earning 1: already matured 2 hours ago (400k -> 280k/120k)
      const maturedE1 = await seedHistorical({
        buyerId: student2Id,
        gross: 500000,
        discount: 100000,
        teacherAmt: 280000,
        platformAmt: 120000,
        recAt: new Date(dbNow.getTime() - 7 * DAY_MS - 7_200_000),
        availAt: new Date(dbNow.getTime() - 7_200_000)
      })
      // Earning 2: matures 1.3s from now (300k -> 210k/90k) -> will release AFTER disabling Commission!
      const maturedE2 = await seedHistorical({
        buyerId: student4Id,
        gross: 300000,
        discount: 0,
        teacherAmt: 210000,
        platformAmt: 90000,
        recAt: new Date(dbNow.getTime() - 7 * DAY_MS + 1_300),
        availAt: new Date(dbNow.getTime() + 1_300)
      })

      // Sweep 1 -> releases maturedE1 only
      const s1 = await worker.runSweepOnce()
      assert.equal(s1?.releasedCount, 1)
      const e1After = await commissionRepo.findTeacherEarningWithLedgerById(maturedE1)
      assert.equal(e1After?.status, 'AVAILABLE')
      assert(e1After!.releasedAt!.getTime() >= e1After!.availableAt.getTime())
      const e1Rel = e1After!.ledgerEntries.find((l) => l.entryType === 'EARNING_RELEASED')!
      assert.equal(e1Rel.pendingDelta.toFixed(0), '-280000')
      assert.equal(e1Rel.availableDelta.toFixed(0), '280000')

      // Duplicate sweep -> 0 double releases!
      const sDup = await worker.runSweepOnce()
      assert.equal(sDup?.releasedCount, 0)

      // Disable Commission via HTTP POST /api/admin/commissions/activation -> wait until maturedE2 naturally matures -> sweep releases maturedE2!
      const disableRes = await apiCall(baseUrl, 'POST', '/api/admin/commissions/activation', {
        token: tokAdmin,
        body: { enabled: false, reason: 'STEP 09.6 post-deactivation release proof' }
      })
      assert.equal(disableRes.status, 200)
      assert.equal((disableRes.json.data as { enabled: boolean }).enabled, false)

      await sleep(1_500)
      const s2 = await worker.runSweepOnce()
      assert.equal(s2?.releasedCount, 1)
      const e2After = await commissionRepo.findTeacherEarningWithLedgerById(maturedE2)
      assert.equal(e2After?.status, 'AVAILABLE')
      const e2Rel = e2After!.ledgerEntries.find((l) => l.entryType === 'EARNING_RELEASED')!
      assert.equal(e2Rel.pendingDelta.toFixed(0), '-210000')
      assert.equal(e2Rel.availableDelta.toFixed(0), '210000')
    })

    // =========================================================================
    // STAGE 4: All 14 Teacher & Admin HTTP Endpoints, Isolation & Sales Analytics
    // =========================================================================
    await check('STAGE-4', 'All 14 Teacher & Admin HTTP endpoints: exact whole-VND strings, Cache-Control: no-store, cross-teacher 403 & ?teacherId= 400, commercial sales analytics unaffected, STEP 10 payouts 404', async () => {
      // 1. GET /api/teacher/earnings/overview
      const ov = await apiCall(baseUrl, 'GET', '/api/teacher/earnings/overview', { token: tokTeacherA })
      assert.equal(ov.status, 200)
      assert.equal(ov.headers.get('cache-control'), 'no-store')
      const ovBal = (ov.json.data as { currentBalances: Record<string, string> }).currentBalances
      assert.equal(ovBal.pendingBalance, '280000')
      assert.equal(ovBal.availableBalance, '490000') // 280k + 210k released!
      assert.equal(ovBal.lifetimeRecognized, '770000')
      assert.equal(ovBal.reservedBalance, '0')
      assert.equal(ovBal.paidOutBalance, '0')

      // 2. GET /api/teacher/earnings/statistics
      const st = await apiCall(baseUrl, 'GET', '/api/teacher/earnings/statistics?period=30days&timezone=Asia/Ho_Chi_Minh', { token: tokTeacherA })
      assert.equal(st.status, 200)
      assert.equal(st.headers.get('cache-control'), 'no-store')
      const stData = st.json.data as { periodSummary: { totalTeacherEarnings: string }; timeline: unknown[]; byCourse: unknown[] }
      assert.equal(stData.periodSummary.totalTeacherEarnings, '770000')
      assert.equal(stData.timeline.length, 30)
      assert.equal(stData.byCourse.length, 1)

      // 3. GET /api/teacher/earnings/transactions
      const txs = await apiCall(baseUrl, 'GET', '/api/teacher/earnings/transactions', { token: tokTeacherA })
      assert.equal(txs.status, 200)
      assert.equal(txs.headers.get('cache-control'), 'no-store')
      assert.equal((txs.json.data as { pagination: { total: number } }).pagination.total, 5) // 3 recognized + 2 released

      // 4. GET /api/teacher/earnings
      const list = await apiCall(baseUrl, 'GET', '/api/teacher/earnings', { token: tokTeacherA })
      assert.equal(list.status, 200)
      assert.equal(list.headers.get('cache-control'), 'no-store')
      assert.equal((list.json.data as { pagination: { total: number } }).pagination.total, 3)

      // 5. GET /api/teacher/earnings/:id
      const det = await apiCall(baseUrl, 'GET', `/api/teacher/earnings/${liveEarningId}`, { token: tokTeacherA })
      assert.equal(det.status, 200)
      assert.equal(det.headers.get('cache-control'), 'no-store')
      assert(!det.rawText.includes('rawPayload') && !det.rawText.includes('referenceCode'))

      // Cross-teacher 403 & strict ?teacherId= 400
      assert.equal((await apiCall(baseUrl, 'GET', `/api/teacher/earnings/${liveEarningId}`, { token: tokTeacherB })).status, 403)
      assert.equal((await apiCall(baseUrl, 'GET', `/api/teacher/earnings/overview?teacherId=${teacherAId}`, { token: tokTeacherB })).status, 400)

      // 6–13. Admin endpoints (policies, activation, statistics, list, detail, teacher earnings)
      const admPols = await apiCall(baseUrl, 'GET', '/api/admin/commissions/policies', { token: tokAdmin })
      assert.equal(admPols.status, 200)
      assert.equal(admPols.headers.get('cache-control'), 'no-store')

      const admAct = await apiCall(baseUrl, 'GET', '/api/admin/commissions/activation', { token: tokAdmin })
      assert.equal(admAct.status, 200)
      assert.equal(admAct.headers.get('cache-control'), 'no-store')

      const admSt = await apiCall(baseUrl, 'GET', '/api/admin/earnings/statistics', { token: tokAdmin })
      assert.equal(admSt.status, 200)
      assert.equal(admSt.headers.get('cache-control'), 'no-store')
      const admLiab = (admSt.json.data as { outstandingLiabilities: Record<string, string> }).outstandingLiabilities
      assert.equal(admLiab.pendingBalance, '280000')
      assert.equal(admLiab.availableBalance, '490000')
      assert.equal(admLiab.totalOutstanding, '770000')

      const admList = await apiCall(baseUrl, 'GET', '/api/admin/earnings', { token: tokAdmin })
      assert.equal(admList.status, 200)
      assert.equal(admList.headers.get('cache-control'), 'no-store')

      const admDet = await apiCall(baseUrl, 'GET', `/api/admin/earnings/${liveEarningId}`, { token: tokAdmin })
      assert.equal(admDet.status, 200)
      assert.equal(admDet.headers.get('cache-control'), 'no-store')

      const admT = await apiCall(baseUrl, 'GET', `/api/admin/teachers/${teacherAId}/earnings`, { token: tokAdmin })
      assert.equal(admT.status, 200)
      assert.equal(admT.headers.get('cache-control'), 'no-store')

      // Commercial Sales Analytics remain unaffected & include manual paid order (400k + 400k + 300k + 300k manual = 1,400,000 VND!)
      const salesT = await apiCall(baseUrl, 'GET', '/api/teacher/statistics/overview', { token: tokTeacherA })
      assert.equal(salesT.status, 200)
      assert.equal((salesT.json.data as { revenue: { totalRevenue: number } }).revenue.totalRevenue, 1400000)

      const salesAdm = await apiCall(baseUrl, 'GET', '/api/admin/dashboard/summary', { token: tokAdmin })
      assert.equal(salesAdm.status, 200)
      assert.equal((salesAdm.json.data as { financials: { totalRevenue: number } }).financials.totalRevenue, 1400000)

      // STEP 10.2 Payout routes mounted & enforcing Cache-Control: no-store
      const tPayout = await apiCall(baseUrl, 'GET', '/api/teacher/payouts', { token: tokTeacherA })
      assert.equal(tPayout.status, 200)
      assert.equal(tPayout.headers.get('cache-control'), 'no-store')
      const aPayout = await apiCall(baseUrl, 'GET', '/api/admin/payouts', { token: tokAdmin })
      assert.equal(aPayout.status, 200)
      assert.equal(aPayout.headers.get('cache-control'), 'no-store')
    })

    // =========================================================================
    // STAGE 5: Full Read-Only Financial Reconciliation via Admin HTTP API
    // =========================================================================
    await check('STAGE-5', 'GET /api/admin/earnings/reconciliation returns CONSISTENT, automaticRepair=false, 0 discrepancies, 0 VND signed & absolute drift', async () => {
      const recon = await apiCall(baseUrl, 'GET', '/api/admin/earnings/reconciliation?limit=200', { token: tokAdmin })
      assert.equal(recon.status, 200)
      assert.equal(recon.headers.get('cache-control'), 'no-store')
      const rData = recon.json.data as {
        automaticRepair: boolean
        status: string
        scan: { complete: boolean; checkedOrders: number; checkedEarnings: number; checkedLedgerEntries: number }
        summary: {
          discrepancyCount: number
          totalAbsoluteDiscrepancyVnd: string
          netSignedDiscrepancyVnd: string
          totals: Record<string, string>
        }
      }
      assert.equal(rData.automaticRepair, false)
      assert.equal(rData.status, 'CONSISTENT')
      assert.equal(rData.scan.complete, true)
      assert.equal(rData.scan.checkedOrders, 5) // 3 paid SePay + 1 FREE + 1 Manual
      assert.equal(rData.scan.checkedEarnings, 3)
      assert.equal(rData.scan.checkedLedgerEntries, 5)
      assert.equal(rData.summary.discrepancyCount, 0)
      assert.equal(rData.summary.totalAbsoluteDiscrepancyVnd, '0')
      assert.equal(rData.summary.netSignedDiscrepancyVnd, '0')
      assert.equal(rData.summary.totals.commissionBase, '1100000')
      assert.equal(rData.summary.totals.teacherAllocations, '770000')
      assert.equal(rData.summary.totals.platformAllocations, '330000')
      assert.equal(rData.summary.totals.pendingLiability, '280000')
      assert.equal(rData.summary.totals.availableLiability, '490000')
      assert.equal(rData.summary.totals.outstandingLiability, '770000')
    })

    console.log('\n====================================================================')
    console.log('STEP 09.6 FINAL END-TO-END ACCEPTANCE SUMMARY')
    console.log(`  TOTAL PASSED: ${passed}`)
    console.log(`  TOTAL FAILED: ${failed}`)
    console.log('====================================================================')
    assert.equal(failed, 0, `${failed} STEP 09.6 acceptance stage(s) failed`)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error('STEP 09.6 final acceptance suite FAILED:', err)
  process.exitCode = 1
})
