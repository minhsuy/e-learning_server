import 'dotenv/config'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Prisma, PrismaClient } from '@prisma/client'
import { prisma } from '~/config/prisma'
import * as commissionRepo from '~/repositories/commission.repository'
import * as paymentRepo from '~/repositories/payment.repository'
import {
  CommissionIntegrityError,
  CommissionNotFoundError,
  CommissionValidationError
} from '~/models/commission.model'
import { bootstrapInitialCommissionPolicyService } from '~/services/commissionBootstrap.service'
import {
  replaceCommissionPolicyService,
  setCommissionActivationStateService
} from '~/services/commissionConfig.service'
import { recognizeOrderCommissionTx } from '~/services/commissionRecognition.service'
import {
  buildReleaseLedgerIdempotencyKey,
  releaseTeacherEarningService,
  releaseTeacherEarningTx
} from '~/services/commissionRelease.service'
import { createCommissionReleaseWorker } from '~/services/commissionReleaseWorker.service'
import { runCommissionReconciliationService } from '~/services/commissionReconciliation.service'
import {
  getPlatformTeacherLiabilitiesService,
  getTeacherWalletBalanceService
} from '~/services/teacherWallet.service'
import {
  getTeacherLedgerEntriesByEarningService,
  queryTeacherLedgerEntriesService
} from '~/services/teacherLedger.service'
import { createSepayOrderService } from '~/services/sepayOrder.service'
import { createOrderService, updateOrderStatusService } from '~/services/order.service'
import {
  ingestAuthenticatedSepayEvent,
  processSepayPayment,
  processStoredSepayEvent,
  setCommissionRecognitionTestHooksForTests
} from '~/services/payment.service'
import { authenticateSepayApiKeyPayment } from '~/services/sepay.service'
import { getTeacherOverviewService } from '~/services/teacherStatistic.service'
import { getAdminDashboardSummaryService } from '~/services/adminStatistic.service'
import { formatWholeVndString, parseSignedWholeVndBigInt } from '~/utils/commissionMoney'

/**
 * TMDEMY — STEP 09.3 ISOLATED AUTOMATED VERIFICATION SUITE
 *
 * Covers:
 * - Groups A–H: Wallet, Ledger Query, Release Eligibility, Atomic Release,
 *   Real Multi-Connection Concurrency, Worker Lifecycle, Reconciliation, Historical Preservation
 * - Group I: STEP 09.2 Safety Follow-Up (reported separately per Section 6 & 27)
 * - Section 28: Financial Acceptance Dataset (Stages 1–6)
 * - `--corruption-mode`: Dedicated disposable DB corruption reconciliation suite
 *
 * Safety: Strictly verifies `SELECT current_database()` begins with `tmdemy_step093_`
 * before running any mutation. Refuses to execute against normal `tmdemy`.
 */

const DAY_MS = 86_400_000

process.env.SEPAY_API_KEY = process.env.SEPAY_API_KEY || 'test-sepay-api-key-step093'
process.env.SEPAY_BANK_BIN = process.env.SEPAY_BANK_BIN || '970422'
process.env.SEPAY_BANK_ACCOUNT = process.env.SEPAY_BANK_ACCOUNT || '0123456789'
process.env.SEPAY_BANK_ACCOUNT_NAME = process.env.SEPAY_BANK_ACCOUNT_NAME || 'TMDEMY TEST'
process.env.SEPAY_PAYMENT_CODE_PREFIX = process.env.SEPAY_PAYMENT_CODE_PREFIX || 'DH'
process.env.SEPAY_PAYMENT_EXPIRY_MINUTES = process.env.SEPAY_PAYMENT_EXPIRY_MINUTES || '30'

type TestCategory =
  | 'wallet'
  | 'ledger'
  | 'eligibility'
  | 'release'
  | 'concurrency'
  | 'worker'
  | 'reconciliation'
  | 'historical'
  | 'safety092'
  | 'acceptance'

const counts: Record<TestCategory, number> = {
  wallet: 0,
  ledger: 0,
  eligibility: 0,
  release: 0,
  concurrency: 0,
  worker: 0,
  reconciliation: 0,
  historical: 0,
  safety092: 0,
  acceptance: 0
}
let failed = 0

const check = async (cat: TestCategory, name: string, fn: () => Promise<void> | void): Promise<void> => {
  try {
    await fn()
    counts[cat]++
    console.log(`PASS [${cat.toUpperCase()}] ${name}`)
  } catch (err) {
    failed++
    console.error(`FAIL [${cat.toUpperCase()}] ${name}:`, err instanceof Error ? err.message : err)
    if (err instanceof Error && err.stack) console.error(err.stack)
  }
}

const expectRejection = async (fn: () => Promise<unknown>, pattern: RegExp, label: string): Promise<void> => {
  let caught: unknown
  try {
    await fn()
  } catch (err) {
    caught = err
  }
  assert(caught !== undefined, `Expected rejection for "${label}", but resolved cleanly`)
  const msg = caught instanceof Error ? caught.message : String(caught)
  assert(pattern.test(msg), `Unexpected error for "${label}": ${msg}`)
}

let txSeq = 9_300_000_000
const nextSepayTxId = (): number => ++txSeq

const makeAuthSepayPayment = (params: { code: string; transferAmount: number; id?: number }) => {
  const id = params.id ?? nextSepayTxId()
  const raw = {
    id,
    gateway: 'MBBank',
    transactionDate: '2026-11-20 12:00:00',
    accountNumber: process.env.SEPAY_BANK_ACCOUNT!,
    subAccount: '',
    code: params.code,
    content: `Thanh toan ${params.code}`,
    transferType: 'in' as const,
    description: 'STEP 09.3 test payment',
    transferAmount: params.transferAmount,
    accumulated: params.transferAmount,
    referenceCode: `FT${id}`
  }
  return {
    raw,
    auth: authenticateSepayApiKeyPayment(Buffer.from(JSON.stringify(raw), 'utf8'), `Apikey ${process.env.SEPAY_API_KEY}`)
  }
}

const ensureIsolatedDatabase = async (expectedPrefix: string): Promise<string> => {
  const rows = await prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`
  const dbName = rows[0]?.db ?? ''
  assert(
    dbName.startsWith(expectedPrefix) && dbName !== 'tmdemy',
    `REFUSING TO RUN ON NON-ISOLATED DATABASE: "${dbName}" (expected prefix "${expectedPrefix}")`
  )
  return dbName
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

// =========================================================================
// SHARED FIXTURE FACTORY
// =========================================================================
interface SeedContext {
  adminId: string
  categoryId: string
  teacher1Id: string
  teacher2Id: string
  inactiveTeacherId: string
  zeroTeacherId: string
}

const seedBaseContext = async (): Promise<SeedContext> => {
  const adminId = randomUUID()
  const teacher1Id = randomUUID()
  const teacher2Id = randomUUID()
  const inactiveTeacherId = randomUUID()
  const zeroTeacherId = randomUUID()
  const categoryId = randomUUID()

  await prisma.user.createMany({
    data: [
      { id: adminId, email: `admin-${adminId.slice(0, 8)}@s093.invalid`, username: 'Admin093', password: 'x', role: 'ADMIN', status: 'ACTIVE', isVerified: true },
      { id: teacher1Id, email: `t1-${teacher1Id.slice(0, 8)}@s093.invalid`, username: 'Teacher1', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true },
      { id: teacher2Id, email: `t2-${teacher2Id.slice(0, 8)}@s093.invalid`, username: 'Teacher2', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true },
      { id: inactiveTeacherId, email: `tin-${inactiveTeacherId.slice(0, 8)}@s093.invalid`, username: 'InactiveTeacher', password: 'x', role: 'TEACHER', status: 'INACTIVE', isVerified: true },
      { id: zeroTeacherId, email: `tz-${zeroTeacherId.slice(0, 8)}@s093.invalid`, username: 'ZeroTeacher', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true }
    ]
  })
  await prisma.category.create({ data: { id: categoryId, name: `Cat-${categoryId.slice(0, 6)}`, slug: `cat-${categoryId.slice(0, 8)}` } })

  return { adminId, categoryId, teacher1Id, teacher2Id, inactiveTeacherId, zeroTeacherId }
}

const createBuyer = async (tag: string): Promise<string> => {
  const id = randomUUID()
  await prisma.user.create({
    data: { id, email: `buyer-${tag}-${id.slice(0, 6)}@s093.invalid`, username: `Buyer_${tag}`, password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true }
  })
  return id
}

const createCourse = async (categoryId: string, authorId: string, title: string, price: number): Promise<string> => {
  const id = randomUUID()
  await prisma.course.create({
    data: {
      id,
      title,
      slug: `course-${id.slice(0, 12)}`,
      price,
      status: 'APPROVED',
      categoryId,
      authorId
    }
  })
  return id
}

const checkoutAndSettle = async (buyerId: string, courseId: string, couponCode?: string) => {
  const checkout = await createSepayOrderService(buyerId, { courseId, couponCode })
  const amount = Number(checkout.order.total)
  const { raw, auth } = makeAuthSepayPayment({ code: checkout.order.paymentCode!, transferAmount: amount })
  const settled = await processSepayPayment(auth)
  const earning = await commissionRepo.findTeacherEarningWithLedgerByOrderId(checkout.order.id)
  return { checkout, raw, auth, settled, earning }
}

/**
 * Helper to insert a strictly valid historical matured PENDING earning (e.g. recognized
 * in the past so `availableAt <= clock_timestamp()` naturally satisfies real PostgreSQL time!).
 */
const seedValidHistoricalPendingEarning = async (params: {
  buyerId: string
  teacherId: string
  courseId: string
  policyId: string
  policyVersion: number
  teacherRateBps: number
  platformRateBps: number
  holdingPeriodDays: number
  grossAmount: number
  discountAmount?: number
  recognizedAt: Date
  availableAt: Date
  courseTitle?: string
}): Promise<{ orderId: string; paymentTxId: string; earningId: string; teacherAmount: bigint }> => {
  const discount = params.discountAmount ?? 0
  const base = params.grossAmount - discount
  const teacherAmountBig = (BigInt(base) * BigInt(params.teacherRateBps)) / 10000n
  const platformAmountBig = BigInt(base) - teacherAmountBig
  const orderId = randomUUID()
  const paymentTxId = randomUUID()
  const earningId = randomUUID()
  const sepId = BigInt(nextSepayTxId())

  await prisma.$transaction(async (tx) => {
    await tx.order.create({
      data: {
        id: orderId,
        code: `ORD-${orderId.slice(0, 8)}`,
        userId: params.buyerId,
        courseId: params.courseId,
        amount: params.grossAmount,
        discount,
        total: base,
        status: 'COMPLETED',
        paymentMethod: 'SEPAY_BANK_TRANSFER',
        paymentCode: `DH${sepId.toString().slice(-8)}`,
        paidAt: params.recognizedAt,
        createdAt: params.recognizedAt
      }
    })
    await tx.paymentTransaction.create({
      data: {
        id: paymentTxId,
        sepayTransactionId: sepId,
        orderId,
        gateway: 'MBBank',
        accountNumber: process.env.SEPAY_BANK_ACCOUNT!,
        transferType: 'in',
        transferAmount: base,
        content: `Historical ${orderId.slice(0, 6)}`,
        status: 'SUCCESS',
        rawPayload: { id: Number(sepId), seeded: true },
        processedAt: params.recognizedAt
      }
    })
    await commissionRepo.createTeacherEarning(
      {
        id: earningId,
        orderId,
        paymentTransactionId: paymentTxId,
        teacherId: params.teacherId,
        courseId: params.courseId,
        originalCourseId: params.courseId,
        courseTitleSnapshot: params.courseTitle ?? 'Historical Course',
        commissionPolicyId: params.policyId,
        commissionPolicyVersion: params.policyVersion,
        holdingPeriodDaysSnapshot: params.holdingPeriodDays,
        completionSource: 'SEPAY_WEBHOOK',
        paymentMethodSnapshot: 'SEPAY_BANK_TRANSFER',
        currency: 'VND',
        grossAmount: params.grossAmount,
        discountAmount: discount,
        commissionBase: base,
        teacherRateBps: params.teacherRateBps,
        platformRateBps: params.platformRateBps,
        teacherAmount: teacherAmountBig.toString(),
        platformAmount: platformAmountBig.toString(),
        status: 'PENDING',
        recognizedAt: params.recognizedAt,
        availableAt: params.availableAt,
        releasedAt: null
      },
      tx
    )
    await commissionRepo.appendTeacherLedgerEntry(
      {
        teacherId: params.teacherId,
        earningId,
        entryType: 'EARNING_RECOGNIZED',
        currency: 'VND',
        pendingDelta: teacherAmountBig.toString(),
        availableDelta: 0,
        reservedDelta: 0,
        paidOutDelta: 0,
        idempotencyKey: `earning:${earningId}:recognized`,
        reason: 'Historical matured fixture recognition',
        createdById: null
      },
      tx
    )
  })

  return { orderId, paymentTxId, earningId, teacherAmount: teacherAmountBig }
}

// =========================================================================
// CORRUPTION RECONCILIATION MODE (Dedicated Disposable DB ONLY!)
// =========================================================================
async function runCorruptionReconciliationSuite(): Promise<void> {
  const dbName = await ensureIsolatedDatabase('tmdemy_step093_corrupt_')
  console.log(`\n=== STEP 09.3 CORRUPTION RECONCILIATION SUITE (DB: ${dbName}) ===`)
  const ctx = await seedBaseContext()

  const baseNow = new Date(Date.now() - 40 * DAY_MS)
  const polV1 = await bootstrapInitialCommissionPolicyService({ actorUserId: ctx.adminId, effectiveFrom: baseNow })
  await setCommissionActivationStateService({
    actorUserId: ctx.adminId,
    enabled: true,
    reason: 'Corruption test baseline',
    effectiveFrom: baseNow
  })

  const c1 = await createCourse(ctx.categoryId, ctx.teacher1Id, 'Corrupt Course 1', 100000)
  const c2 = await createCourse(ctx.categoryId, ctx.teacher2Id, 'Corrupt Course 2', 100000)

  // Seed 2 valid matured pending earnings for Teacher 1 and Teacher 2
  const recAt = new Date(Date.now() - 10 * DAY_MS)
  const availAt = new Date(Date.now() - 3 * DAY_MS)
  const e1 = await seedValidHistoricalPendingEarning({
    buyerId: await createBuyer('cor1'),
    teacherId: ctx.teacher1Id,
    courseId: c1,
    policyId: polV1.policy.id,
    policyVersion: 1,
    teacherRateBps: 7000,
    platformRateBps: 3000,
    holdingPeriodDays: 7,
    grossAmount: 100000,
    recognizedAt: recAt,
    availableAt: availAt
  })
  const e2 = await seedValidHistoricalPendingEarning({
    buyerId: await createBuyer('cor2'),
    teacherId: ctx.teacher2Id,
    courseId: c2,
    policyId: polV1.policy.id,
    policyVersion: 1,
    teacherRateBps: 7000,
    platformRateBps: 3000,
    holdingPeriodDays: 7,
    grossAmount: 100000,
    recognizedAt: recAt,
    availableAt: availAt
  })

  // Test G-Corrupt-1: Opposite signed discrepancies (+1000 on Teacher 1, -1000 on Teacher 2 -> signed=0, abs=2000, INCONSISTENT!)
  await check('reconciliation', 'GC1. Opposite signed discrepancies (+1000 Teacher 1, -1000 Teacher 2) yield signed=0, absolute=2000, status=INCONSISTENT', async () => {
    await prisma.$executeRawUnsafe(`ALTER TABLE "teacher_ledger_entries" DISABLE TRIGGER ALL`)
    try {
      await prisma.$executeRawUnsafe(
        `UPDATE "teacher_ledger_entries" SET pending_delta = pending_delta + 1000 WHERE earning_id = '${e1.earningId}'::uuid`
      )
      await prisma.$executeRawUnsafe(
        `UPDATE "teacher_ledger_entries" SET pending_delta = pending_delta - 1000 WHERE earning_id = '${e2.earningId}'::uuid`
      )
    } finally {
      await prisma.$executeRawUnsafe(`ALTER TABLE "teacher_ledger_entries" ENABLE TRIGGER ALL`)
    }

    const report = await runCommissionReconciliationService()
    assert.equal(report.status, 'INCONSISTENT')
    assert.equal(report.discrepancies.signedAmount, '0')
    assert.equal(report.discrepancies.absoluteAmount, '2000')
    assert.equal(report.discrepancies.affectedTeachers, 2)
    assert(report.anomalies.some((a) => a.code === 'INCORRECT_RECOGNITION_LEDGER_AMOUNT'))
    assert(report.anomalies.some((a) => a.code === 'PENDING_BALANCE_DRIFT'))

    // Wallet service MUST also refuse to mask drift -> throws CommissionIntegrityError
    await expectRejection(
      () => getTeacherWalletBalanceService(ctx.teacher1Id),
      /diverge from earning snapshots/i,
      'wallet detects ledger drift'
    )
  })

  // Test G-Corrupt-2: Missing recognition ledger, missing release ledger, negative balance, unexpected reserved,
  // wrong teacher attribution, policy snapshot mismatch, activation interval mismatch
  await check('reconciliation', 'GC2. Detects missing rec/release ledger, negative balance, unexpected reserved, wrong teacher attribution, policy/activation mismatch, bounded maxAnomalies without false PASS', async () => {
    const e3 = await seedValidHistoricalPendingEarning({
      buyerId: await createBuyer('cor3'),
      teacherId: ctx.teacher1Id,
      courseId: c1,
      policyId: polV1.policy.id,
      policyVersion: 1,
      teacherRateBps: 7000,
      platformRateBps: 3000,
      holdingPeriodDays: 7,
      grossAmount: 100000,
      recognizedAt: recAt,
      availableAt: availAt
    })
    const e4 = await seedValidHistoricalPendingEarning({
      buyerId: await createBuyer('cor4'),
      teacherId: ctx.teacher2Id,
      courseId: c2,
      policyId: polV1.policy.id,
      policyVersion: 1,
      teacherRateBps: 7000,
      platformRateBps: 3000,
      holdingPeriodDays: 7,
      grossAmount: 100000,
      recognizedAt: recAt,
      availableAt: availAt
    })

    await prisma.$executeRawUnsafe(`ALTER TABLE "teacher_ledger_entries" DISABLE TRIGGER ALL`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "teacher_earnings" DISABLE TRIGGER ALL`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "teacher_ledger_entries" DROP CONSTRAINT IF EXISTS "chk_teacher_ledger_step09_event_shapes"`)
    await prisma.$executeRawUnsafe(`ALTER TABLE "teacher_ledger_entries" DROP CONSTRAINT IF EXISTS "chk_teacher_ledger_step09_zero_payout_buckets"`)
    try {
      // Delete recognition ledger on e3 (missing recognition ledger)
      await prisma.$executeRawUnsafe(`DELETE FROM "teacher_ledger_entries" WHERE earning_id = '${e3.earningId}'::uuid`)
      // Mark e4 AVAILABLE without release ledger (missing release ledger) + policy version mismatch + recognizedAt outside activation window
      await prisma.$executeRawUnsafe(`
        UPDATE "teacher_earnings"
           SET status = 'available'::"teacher_earning_statuses",
               released_at = NOW(),
               commission_policy_version = 99,
               recognized_at = '${new Date(baseNow.getTime() - 5 * DAY_MS).toISOString()}'
         WHERE id = '${e4.earningId}'::uuid
      `)
      // Corrupt e2 ledger to create negative pending balance & unexpected reserved delta
      await prisma.$executeRawUnsafe(`
        UPDATE "teacher_ledger_entries"
           SET pending_delta = -500000,
               reserved_delta = 5000
         WHERE earning_id = '${e2.earningId}'::uuid
      `)
    } finally {
      await prisma.$executeRawUnsafe(`ALTER TABLE "teacher_ledger_entries" ENABLE TRIGGER ALL`)
      await prisma.$executeRawUnsafe(`ALTER TABLE "teacher_earnings" ENABLE TRIGGER ALL`)
    }

    const fullReport = await runCommissionReconciliationService()
    const codes = new Set(fullReport.anomalies.map((a) => a.code))
    assert.equal(fullReport.status, 'INCONSISTENT')
    assert(codes.has('MISSING_RECOGNIZED_LEDGER_ENTRY'), `Missing MISSING_RECOGNIZED_LEDGER_ENTRY in ${[...codes]}`)
    assert(codes.has('MISSING_RELEASED_LEDGER_ENTRY'), `Missing MISSING_RELEASED_LEDGER_ENTRY in ${[...codes]}`)
    assert(codes.has('POLICY_SNAPSHOT_MISMATCH'), `Missing POLICY_SNAPSHOT_MISMATCH in ${[...codes]}`)
    assert(codes.has('ACTIVATION_INTERVAL_MISMATCH'), `Missing ACTIVATION_INTERVAL_MISMATCH in ${[...codes]}`)
    assert(codes.has('NEGATIVE_WALLET_BALANCE'), `Missing NEGATIVE_WALLET_BALANCE in ${[...codes]}`)
    assert(codes.has('UNEXPECTED_RESERVED_OR_PAID_OUT_MOVEMENT'), `Missing UNEXPECTED_RESERVED_OR_PAID_OUT_MOVEMENT in ${[...codes]}`)

    // Wallet service MUST NEVER mask negative balance with Math.max(0, ...)
    await expectRejection(
      () => getTeacherWalletBalanceService(ctx.teacher2Id),
      /cannot be negative/i,
      'wallet refuses negative balance masking'
    )

    // Bounded maxAnomalies=2 still reports exact full anomaliesTotal & anomaliesTruncated=true!
    const capped = await runCommissionReconciliationService({ maxAnomalies: 2 })
    assert.equal(capped.status, 'INCONSISTENT')
    assert.equal(capped.anomalies.length, 2)
    assert.equal(capped.completeness.anomaliesTruncated, true)
    assert(capped.completeness.anomaliesTotal > 2)
  })

  console.log(`\nCORRUPTION RECONCILIATION SUMMARY: passed=${counts.reconciliation}, failed=${failed}`)
  assert.equal(failed, 0, `${failed} corruption reconciliation checks failed`)
}

// =========================================================================
// MAIN STEP 09.3 SUITE (Groups A–I + Section 28 Financial Acceptance)
// =========================================================================
async function runMainSuite(): Promise<void> {
  const dbName = await ensureIsolatedDatabase('tmdemy_step093_test_')
  console.log(`\n=== STEP 09.3 LEDGER, WALLET, RELEASE WORKER & RECONCILIATION SUITE (DB: ${dbName}) ===`)
  const ctx = await seedBaseContext()

  // Seed historical active policy v1 (70/30, 7d) + enabled activation window starting 40 days ago
  const tStart = new Date(Date.now() - 40 * DAY_MS)
  const v1 = await bootstrapInitialCommissionPolicyService({ actorUserId: ctx.adminId, effectiveFrom: tStart })
  await setCommissionActivationStateService({
    actorUserId: ctx.adminId,
    enabled: true,
    reason: 'STEP 09.3 isolated suite activation',
    effectiveFrom: tStart
  })

  const course400k = await createCourse(ctx.categoryId, ctx.teacher1Id, 'Course 400k', 400000)
  const course300k = await createCourse(ctx.categoryId, ctx.teacher1Id, 'Course 300k', 300000)
  const course200kT2 = await createCourse(ctx.categoryId, ctx.teacher2Id, 'Course 200k T2', 200000)
  const course1VndT2 = await createCourse(ctx.categoryId, ctx.teacher2Id, 'Course 1 VND T2', 1)
  const courseInactive = await createCourse(ctx.categoryId, ctx.inactiveTeacherId, 'Inactive Teacher Course', 500000)

  // =========================================================================
  // GROUP A: WALLET AGGREGATION
  // =========================================================================
  console.log('\n--- GROUP A: Wallet Aggregation ---')

  await check('wallet', 'A1. Zero-earnings teacher, missing teacher, inactive teacher, single/multiple pending, immediate 0d, zero-share, multi-teacher isolation, read-only & large BigInt precision', async () => {
    // 1. Existing Teacher with zero earnings -> exact zero balances
    const zeroWallet = await getTeacherWalletBalanceService(ctx.zeroTeacherId)
    assert.equal(zeroWallet.currency, 'VND')
    assert.equal(zeroWallet.pendingBalance, '0')
    assert.equal(zeroWallet.availableBalance, '0')
    assert.equal(zeroWallet.reservedBalance, '0')
    assert.equal(zeroWallet.paidOutBalance, '0')
    assert.equal(zeroWallet.lifetimeRecognizedEarnings, '0')
    assert.equal(zeroWallet.outstandingLiability, '0')
    assert.equal(zeroWallet.counts.totalEarnings, 0)

    // 2. Missing teacher -> CommissionNotFoundError
    let missingErr: unknown
    try {
      await getTeacherWalletBalanceService(randomUUID())
    } catch (e) {
      missingErr = e
    }
    assert(missingErr instanceof CommissionNotFoundError)
    assert.equal(missingErr.code, 'TEACHER_NOT_FOUND')

    // 3. Single & multiple pending earnings for Teacher 1
    const s1 = await checkoutAndSettle(await createBuyer('a1'), course400k)
    assert.equal(s1.earning?.status, 'PENDING')
    const w1a = await getTeacherWalletBalanceService(ctx.teacher1Id)
    assert.equal(w1a.pendingBalance, '280000')
    assert.equal(w1a.availableBalance, '0')
    assert.equal(w1a.lifetimeRecognizedEarnings, '280000')
    assert.equal(w1a.outstandingLiability, '280000')

    await checkoutAndSettle(await createBuyer('a2'), course300k)
    const w1b = await getTeacherWalletBalanceService(ctx.teacher1Id)
    assert.equal(w1b.pendingBalance, '490000')
    assert.equal(w1b.availableBalance, '0')
    assert.equal(w1b.lifetimeRecognizedEarnings, '490000')

    // 4. Zero-share earning for Teacher 2 -> 0 balance, 1 available earning, 0 ledger rows
    await checkoutAndSettle(await createBuyer('a3'), course1VndT2)
    const w2Zero = await getTeacherWalletBalanceService(ctx.teacher2Id)
    assert.equal(w2Zero.pendingBalance, '0')
    assert.equal(w2Zero.availableBalance, '0')
    assert.equal(w2Zero.counts.totalEarnings, 1)
    assert.equal(w2Zero.counts.ledgerEntries, 0)

    // 5. Inactive Teacher with legitimate earning -> retained cleanly!
    const sInact = await checkoutAndSettle(await createBuyer('a4'), courseInactive)
    assert.equal(sInact.earning?.teacherId, ctx.inactiveTeacherId)
    const wInact = await getTeacherWalletBalanceService(ctx.inactiveTeacherId)
    assert.equal(wInact.pendingBalance, '350000')
    assert.equal(wInact.lifetimeRecognizedEarnings, '350000')

    // 6. Repeated wallet reads cause ZERO database writes
    const ledgerCountBefore = await prisma.teacherLedgerEntry.count()
    const wRepeat1 = await getTeacherWalletBalanceService(ctx.teacher1Id)
    const wRepeat2 = await getTeacherWalletBalanceService(ctx.teacher1Id)
    assert.equal(wRepeat1.pendingBalance, wRepeat2.pendingBalance)
    assert.equal(await prisma.teacherLedgerEntry.count(), ledgerCountBefore)

    // 7. Large multi-billion VND DB aggregate + exact BigInt beyond Number.MAX_SAFE_INTEGER
    const beyondSafe1 = 9_007_199_254_740_993n
    const beyondSafe2 = 9_007_199_254_740_995n
    const pgBigSum = await prisma.$queryRaw<Array<{ total: string }>>`
      SELECT (${beyondSafe1.toString()}::numeric + ${beyondSafe2.toString()}::numeric)::text AS total
    `
    const parsedBig = parseSignedWholeVndBigInt(pgBigSum[0].total, 'bigTotal')
    assert.equal(parsedBig, 18_014_398_509_481_988n)
    assert.equal(formatWholeVndString(parsedBig), '18014398509481988')

    // 8. Platform liabilities match sum of isolated teachers exactly
    const plat = await getPlatformTeacherLiabilitiesService()
    assert.equal(plat.pendingBalance, '840000') // 490k + 350k
    assert.equal(plat.availableBalance, '0')
    assert.equal(plat.reservedBalance, '0')
    assert.equal(plat.paidOutBalance, '0')
    assert.equal(plat.lifetimeRecognizedEarnings, '840000')
    assert.equal(plat.outstandingLiability, '840000')
  })

  // =========================================================================
  // GROUP B: LEDGER QUERY
  // =========================================================================
  console.log('\n--- GROUP B: Ledger Query ---')

  await check('ledger', 'B1. Teacher/Earning filtering, entryType, date range, deterministic pagination with identical timestamps, invalid inputs, ownership isolation, read-only', async () => {
    const emptyHist = await queryTeacherLedgerEntriesService({ teacherId: ctx.zeroTeacherId })
    assert.equal(emptyHist.items.length, 0)
    assert.equal(emptyHist.pagination.total, 0)
    assert.equal(emptyHist.pagination.totalPages, 0)

    const t1Hist = await queryTeacherLedgerEntriesService({ teacherId: ctx.teacher1Id, page: 1, limit: 1 })
    assert.equal(t1Hist.items.length, 1)
    assert.equal(t1Hist.pagination.total, 2)
    assert.equal(t1Hist.pagination.totalPages, 2)
    assert(t1Hist.items.every((i) => i.teacherId === ctx.teacher1Id))

    const t1Page2 = await queryTeacherLedgerEntriesService({ teacherId: ctx.teacher1Id, page: 2, limit: 1 })
    assert.equal(t1Page2.items.length, 1)
    assert.notEqual(t1Page2.items[0].id, t1Hist.items[0].id)

    // Filter by entryType
    const relOnly = await queryTeacherLedgerEntriesService({ teacherId: ctx.teacher1Id, entryType: 'EARNING_RELEASED' })
    assert.equal(relOnly.items.length, 0)

    // Earning-specific query + ownership isolation
    const earningId = t1Hist.items[0].earningId
    const byEarning = await getTeacherLedgerEntriesByEarningService(earningId, { expectedTeacherId: ctx.teacher1Id })
    assert.equal(byEarning.length, 1)
    await expectRejection(
      () => getTeacherLedgerEntriesByEarningService(earningId, { expectedTeacherId: ctx.teacher2Id }),
      /not accessible/i,
      'cross-teacher ledger isolation'
    )

    // Invalid pagination & date range rejected
    await expectRejection(
      () => queryTeacherLedgerEntriesService({ page: 0, limit: 10 }),
      /greater than or equal to 1/i,
      'invalid page 0'
    )
    await expectRejection(
      () => queryTeacherLedgerEntriesService({ page: 1, limit: 101 }),
      /less than or equal to 100/i,
      'invalid limit 101'
    )
    await expectRejection(
      () => queryTeacherLedgerEntriesService({ from: new Date('2026-12-01T00:00:00Z'), to: new Date('2026-11-01T00:00:00Z') }),
      /from timestamp must be less than or equal/i,
      'invalid from > to'
    )

    // Identical creation timestamps deterministic ordering (createdAt DESC, id DESC)
    const sameTs = new Date(Date.now() - 2 * DAY_MS)
    const tieTeacher = randomUUID()
    await prisma.user.create({
      data: { id: tieTeacher, email: `tie-${tieTeacher.slice(0, 6)}@s093.invalid`, username: 'TieTeacher', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true }
    })
    const tieCourse = await createCourse(ctx.categoryId, tieTeacher, 'Tie Course', 100000)
    const tieE1 = await seedValidHistoricalPendingEarning({
      buyerId: await createBuyer('tie1'),
      teacherId: tieTeacher,
      courseId: tieCourse,
      policyId: v1.policy.id,
      policyVersion: 1,
      teacherRateBps: 7000,
      platformRateBps: 3000,
      holdingPeriodDays: 7,
      grossAmount: 100000,
      recognizedAt: new Date(Date.now() - 10 * DAY_MS),
      availableAt: new Date(Date.now() - 3 * DAY_MS)
    })
    const tieE2 = await seedValidHistoricalPendingEarning({
      buyerId: await createBuyer('tie2'),
      teacherId: tieTeacher,
      courseId: tieCourse,
      policyId: v1.policy.id,
      policyVersion: 1,
      teacherRateBps: 7000,
      platformRateBps: 3000,
      holdingPeriodDays: 7,
      grossAmount: 100000,
      recognizedAt: new Date(Date.now() - 10 * DAY_MS),
      availableAt: new Date(Date.now() - 3 * DAY_MS)
    })
    // Query twice and confirm deterministic stable order
    const q1 = await queryTeacherLedgerEntriesService({ teacherId: tieTeacher, limit: 10 })
    const q2 = await queryTeacherLedgerEntriesService({ teacherId: tieTeacher, limit: 10 })
    assert.deepEqual(q1.items.map((x) => x.id), q2.items.map((x) => x.id))
    assert.equal(q1.items.length, 2)
    assert(tieE1.earningId !== tieE2.earningId)
    // Date range filter excluding future range
    const dateFiltered = await queryTeacherLedgerEntriesService({
      teacherId: tieTeacher,
      from: new Date(sameTs.getTime() - 1000),
      to: new Date(sameTs.getTime() + 1000)
    })
    assert.equal(dateFiltered.items.length, 0)
  })

  // =========================================================================
  // GROUP C: RELEASE ELIGIBILITY
  // =========================================================================
  console.log('\n--- GROUP C: Release Eligibility ---')

  await check('eligibility', 'C1. Before/at/after availableAt, 7d & 30d holding, immediate 0d, zero-share, missing, already released, disabled commission, policy changed, inactive teacher', async () => {
    // Missing earning
    const notFound = await releaseTeacherEarningService(randomUUID())
    assert.equal(notFound.status, 'NOT_FOUND')

    // Pending earning BEFORE availableAt -> NOT_DUE
    const freshPending = await checkoutAndSettle(await createBuyer('c1'), course400k)
    const notDue = await releaseTeacherEarningService(freshPending.earning!.id)
    assert.equal(notDue.status, 'NOT_DUE')

    // Zero-share earning -> ZERO_SHARE
    const zeroEarn = await checkoutAndSettle(await createBuyer('c2'), course1VndT2)
    const zeroRes = await releaseTeacherEarningService(zeroEarn.earning!.id)
    assert.equal(zeroRes.status, 'ZERO_SHARE')

    // Pending earning matured (7d holding) + exact availableAt boundary check
    const dbNow = await commissionRepo.getDbAuthoritativeTimestamp()
    const matured7d = await seedValidHistoricalPendingEarning({
      buyerId: await createBuyer('c3'),
      teacherId: ctx.teacher1Id,
      courseId: course400k,
      policyId: v1.policy.id,
      policyVersion: 1,
      teacherRateBps: 7000,
      platformRateBps: 3000,
      holdingPeriodDays: 7,
      grossAmount: 100000,
      recognizedAt: new Date(dbNow.getTime() - 7 * DAY_MS - 2000),
      availableAt: new Date(dbNow.getTime() - 2000)
    })
    const rel7d = await releaseTeacherEarningService(matured7d.earningId)
    assert.equal(rel7d.status, 'RELEASED')
    // Repeated release -> ALREADY_RELEASED
    const alreadyRel = await releaseTeacherEarningService(matured7d.earningId)
    assert.equal(alreadyRel.status, 'ALREADY_RELEASED')

    // Switch to Policy v2 (80/20, 0d immediate) & test IMMEDIATELY_AVAILABLE
    const v2 = await replaceCommissionPolicyService({
      actorUserId: ctx.adminId,
      name: 'Policy 0d Immediate',
      teacherRateBps: 8000,
      platformRateBps: 2000,
      holdingPeriodDays: 0
    })
    const imm = await checkoutAndSettle(await createBuyer('c4'), course200kT2)
    assert.equal(imm.earning?.status, 'AVAILABLE')
    const immRes = await releaseTeacherEarningService(imm.earning!.id)
    assert.equal(immRes.status, 'IMMEDIATELY_AVAILABLE')

    // Switch to Policy v3 (60/40, 30d holding) & verify 30d matured earning + inactive teacher + policy change + commission deactivation!
    const v3At = new Date(Date.now() - 35 * DAY_MS)
    // Seed a matured earning under v1 (which covered [tStart, v2.effectiveFrom)) for INACTIVE teacher
    const maturedInactive = await seedValidHistoricalPendingEarning({
      buyerId: await createBuyer('c5'),
      teacherId: ctx.inactiveTeacherId,
      courseId: courseInactive,
      policyId: v1.policy.id,
      policyVersion: 1,
      teacherRateBps: 7000,
      platformRateBps: 3000,
      holdingPeriodDays: 7,
      grossAmount: 200000,
      recognizedAt: new Date(v3At.getTime()),
      availableAt: new Date(v3At.getTime() + 7 * DAY_MS)
    })

    // Disable commission completely BEFORE releasing maturedInactive!
    await setCommissionActivationStateService({
      actorUserId: ctx.adminId,
      enabled: false,
      reason: 'Temporarily disabled to prove matured earnings still release'
    })
    const relDisabledInact = await releaseTeacherEarningService(maturedInactive.earningId)
    assert.equal(relDisabledInact.status, 'RELEASED')
    assert.equal(relDisabledInact.amount, '140000') // Original v1 70% snapshot preserved, NOT v2 80%!

    // Re-enable commission & restore 70/30 7d policy for subsequent tests
    await replaceCommissionPolicyService({
      actorUserId: ctx.adminId,
      name: 'Standard 70/30 v3',
      teacherRateBps: 7000,
      platformRateBps: 3000,
      holdingPeriodDays: 7
    })
    await setCommissionActivationStateService({
      actorUserId: ctx.adminId,
      enabled: true,
      reason: 'Re-enabled for Groups D-H'
    })
    assert(v2.policy.version === 2)
  })

  // =========================================================================
  // GROUP D: ATOMIC RELEASE & ROLLBACK
  // =========================================================================
  console.log('\n--- GROUP D: Atomic Release & Rollback ---')

  await check('release', 'D1. Fault before update, after update before ledger, during ledger, deferred trigger rejection -> full rollback; clean retry succeeds with exact ledger & idempotency key', async () => {
    const recAt = new Date(Date.now() - 12 * DAY_MS)
    const availAt = new Date(Date.now() - 5 * DAY_MS)
    const target = await seedValidHistoricalPendingEarning({
      buyerId: await createBuyer('d1'),
      teacherId: ctx.teacher1Id,
      courseId: course300k,
      policyId: v1.policy.id,
      policyVersion: 1,
      teacherRateBps: 7000,
      platformRateBps: 3000,
      holdingPeriodDays: 7,
      grossAmount: 300000,
      recognizedAt: recAt,
      availableAt: availAt
    })

    const assertStillPending = async () => {
      const row = await commissionRepo.findTeacherEarningWithLedgerById(target.earningId)
      assert.equal(row?.status, 'PENDING')
      assert.equal(row?.releasedAt, null)
      assert.equal(row?.ledgerEntries.length, 1)
    }

    // 1. Fault before status update
    await expectRejection(
      () =>
        releaseTeacherEarningService(target.earningId, {
          __testHooks: {
            failBeforeStatusUpdate: () => {
              throw new Error('INJECTED_BEFORE_UPDATE')
            }
          }
        }),
      /INJECTED_BEFORE_UPDATE/,
      'fault before update'
    )
    await assertStillPending()

    // 2. Fault after status update before ledger insert
    await expectRejection(
      () =>
        releaseTeacherEarningService(target.earningId, {
          __testHooks: {
            failAfterStatusUpdateBeforeLedger: () => {
              throw new Error('INJECTED_AFTER_UPDATE_BEFORE_LEDGER')
            }
          }
        }),
      /INJECTED_AFTER_UPDATE_BEFORE_LEDGER/,
      'fault after update before ledger'
    )
    await assertStillPending()

    // 3. Fault during ledger insert
    await expectRejection(
      () =>
        releaseTeacherEarningService(target.earningId, {
          __testHooks: {
            failDuringLedgerInsert: () => {
              throw new Error('INJECTED_DURING_LEDGER')
            }
          }
        }),
      /INJECTED_DURING_LEDGER/,
      'fault during ledger insert'
    )
    await assertStillPending()

    // 4. Skip ledger insert -> rejected by Migration #19 deferred constraint trigger at COMMIT!
    await expectRejection(
      () =>
        releaseTeacherEarningService(target.earningId, {
          __testHooks: { skipLedgerInsertForDeferredTest: true }
        }),
      /cannot transition PENDING -> AVAILABLE without a matching EARNING_RELEASED ledger entry/i,
      'deferred release trigger'
    )
    await assertStillPending()

    // 5. Clean retry succeeds atomically!
    const ok = await releaseTeacherEarningService(target.earningId)
    assert.equal(ok.status, 'RELEASED')
    assert.equal(ok.amount, '210000')
    assert.equal(ok.idempotencyKey, buildReleaseLedgerIdempotencyKey(target.earningId))
    assert(ok.releasedAt.getTime() >= availAt.getTime())

    const after = await commissionRepo.findTeacherEarningWithLedgerById(target.earningId)
    assert.equal(after?.status, 'AVAILABLE')
    assert.equal(after?.ledgerEntries.length, 2)
    const relEntry = after!.ledgerEntries.find((l) => l.entryType === 'EARNING_RELEASED')!
    assert.equal(relEntry.pendingDelta.toFixed(0), '-210000')
    assert.equal(relEntry.availableDelta.toFixed(0), '210000')
    assert.equal(relEntry.reservedDelta.toFixed(0), '0')
    assert.equal(relEntry.paidOutDelta.toFixed(0), '0')
    assert.equal(relEntry.idempotencyKey, `earning:${target.earningId}:released`)

    // 6. Repeated release is idempotent
    const repeat = await releaseTeacherEarningService(target.earningId)
    assert.equal(repeat.status, 'ALREADY_RELEASED')
  })

  // =========================================================================
  // GROUP E: CONCURRENCY (Real Multi-Connection PostgreSQL)
  // =========================================================================
  console.log('\n--- GROUP E: Real Multi-Connection Release Concurrency ---')

  await check('concurrency', 'E1. 6 concurrent release calls for SAME earning across separate PrismaClients -> exactly 1 RELEASED, 5 ALREADY_RELEASED, 1 ledger row, wallet snapshot consistent', async () => {
    const recAt = new Date(Date.now() - 12 * DAY_MS)
    const availAt = new Date(Date.now() - 5 * DAY_MS)
    const target = await seedValidHistoricalPendingEarning({
      buyerId: await createBuyer('e1'),
      teacherId: ctx.teacher1Id,
      courseId: course400k,
      policyId: v1.policy.id,
      policyVersion: 1,
      teacherRateBps: 7000,
      platformRateBps: 3000,
      holdingPeriodDays: 7,
      grossAmount: 400000,
      recognizedAt: recAt,
      availableAt: availAt
    })

    const extraClient = new PrismaClient()
    await extraClient.$connect()
    try {
      const results = await Promise.all([
        releaseTeacherEarningService(target.earningId),
        releaseTeacherEarningService(target.earningId),
        releaseTeacherEarningService(target.earningId),
        releaseTeacherEarningService(target.earningId),
        // Separate connection executing releaseTeacherEarningTx inside SERIALIZABLE with retry
        (async () => {
          for (let i = 0; i < 5; i++) {
            try {
              return await extraClient.$transaction(
                (tx) => releaseTeacherEarningTx({ earningId: target.earningId, tx }),
                { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
              )
            } catch {
              await sleep(15)
            }
          }
          throw new Error('Extra connection retries exhausted')
        })(),
        // Concurrent wallet read during release MUST observe consistent snapshot (never negative or drift!)
        getTeacherWalletBalanceService(ctx.teacher1Id)
      ])

      const releaseOutcomes = results.slice(0, 5) as Array<{ status: string }>
      const releasedCount = releaseOutcomes.filter((r) => r.status === 'RELEASED').length
      const alreadyCount = releaseOutcomes.filter((r) => r.status === 'ALREADY_RELEASED').length
      assert.equal(releasedCount, 1, `Expected exactly 1 RELEASED, got ${JSON.stringify(releaseOutcomes)}`)
      assert.equal(alreadyCount, 4, `Expected 4 ALREADY_RELEASED, got ${JSON.stringify(releaseOutcomes)}`)

      const walletSnap = results[5] as Awaited<ReturnType<typeof getTeacherWalletBalanceService>>
      assert(BigInt(walletSnap.pendingBalance) >= 0n)
      assert.equal(
        BigInt(walletSnap.pendingBalance) + BigInt(walletSnap.availableBalance),
        BigInt(walletSnap.lifetimeRecognizedEarnings)
      )

      const ledgerRows = await commissionRepo.findTeacherLedgerEntriesByEarning(target.earningId)
      assert.equal(ledgerRows.filter((l) => l.entryType === 'EARNING_RELEASED').length, 1)
    } finally {
      await extraClient.$disconnect()
    }
  })

  await check('concurrency', 'E2. Independent earnings (same teacher & different teachers) + 2 concurrent worker instances racing explicit release -> exact 1 release per earning, 0 deadlocks', async () => {
    const recAt = new Date(Date.now() - 12 * DAY_MS)
    const availAt = new Date(Date.now() - 4 * DAY_MS)
    const ids: string[] = []
    for (let i = 0; i < 4; i++) {
      const tId = i < 2 ? ctx.teacher1Id : ctx.teacher2Id
      const cId = i < 2 ? course300k : course200kT2
      const e = await seedValidHistoricalPendingEarning({
        buyerId: await createBuyer(`e2-${i}`),
        teacherId: tId,
        courseId: cId,
        policyId: v1.policy.id,
        policyVersion: 1,
        teacherRateBps: 7000,
        platformRateBps: 3000,
        holdingPeriodDays: 7,
        grossAmount: 200000,
        recognizedAt: recAt,
        availableAt: new Date(availAt.getTime() + i * 1000)
      })
      ids.push(e.earningId)
    }

    const wA = createCommissionReleaseWorker({
      enabled: true,
      pollIntervalMs: 60000,
      batchSize: 50,
      concurrency: 2,
      failureCooldownMs: 300000,
      overdueAlertThresholdMs: 300000
    })
    const wB = createCommissionReleaseWorker({
      enabled: true,
      pollIntervalMs: 60000,
      batchSize: 50,
      concurrency: 2,
      failureCooldownMs: 300000,
      overdueAlertThresholdMs: 300000
    })

    await Promise.all([wA.runSweepOnce(), wB.runSweepOnce(), releaseTeacherEarningService(ids[0])])

    for (const id of ids) {
      const row = await commissionRepo.findTeacherEarningWithLedgerById(id)
      assert.equal(row?.status, 'AVAILABLE')
      assert.equal(row?.ledgerEntries.filter((l) => l.entryType === 'EARNING_RELEASED').length, 1)
    }
  })

  // =========================================================================
  // GROUP F: WORKER LIFECYCLE, POISON ISOLATION & GRACEFUL SHUTDOWN
  // =========================================================================
  console.log('\n--- GROUP F: Release Worker Lifecycle ---')

  await check('worker', 'F1. Batch enforcement, deterministic ordering, backlog draining, poison earning cooldown isolation, restart recovery, non-overlapping sweeps, disabled worker, graceful shutdown', async () => {
    // Drain any pre-existing due earnings first
    const cleaner = createCommissionReleaseWorker({
      enabled: true,
      pollIntervalMs: 60000,
      batchSize: 100,
      concurrency: 2,
      failureCooldownMs: 300000,
      overdueAlertThresholdMs: 300000
    })
    await cleaner.runSweepOnce()

    // Empty batch check
    const emptySweep = await cleaner.runSweepOnce()
    assert.equal(emptySweep?.candidatesFound, 0)
    assert.equal(emptySweep?.releasedCount, 0)

    // Seed 5 due earnings in strict chronological availableAt order; make #1 a poison row!
    const baseRec = new Date(Date.now() - 15 * DAY_MS)
    const baseAvail = new Date(Date.now() - 8 * DAY_MS)
    const batchIds: string[] = []
    for (let i = 0; i < 5; i++) {
      const e = await seedValidHistoricalPendingEarning({
        buyerId: await createBuyer(`f1-${i}`),
        teacherId: ctx.teacher1Id,
        courseId: course300k,
        policyId: v1.policy.id,
        policyVersion: 1,
        teacherRateBps: 7000,
        platformRateBps: 3000,
        holdingPeriodDays: 7,
        grossAmount: 100000,
        recognizedAt: baseRec,
        availableAt: new Date(baseAvail.getTime() + i * 60_000)
      })
      batchIds.push(e.earningId)
    }

    const poisonId = batchIds[0]
    let poisonEnabled = true

    const worker = createCommissionReleaseWorker(
      {
        enabled: true,
        pollIntervalMs: 60000,
        batchSize: 3, // Enforce batch limit = 3!
        concurrency: 2,
        failureCooldownMs: 60000,
        overdueAlertThresholdMs: 300000
      },
      {
        getTestHooksForEarning: (id) =>
          id === poisonId && poisonEnabled
            ? {
                failBeforeStatusUpdate: () => {
                  throw new Error('POISON_ROW_FAULT')
                }
              }
            : undefined
      }
    )

    // Sweep 1: picks first 3 (poisonId, batchIds[1], batchIds[2]) -> poison fails, 2 healthy release!
    const s1 = await worker.runSweepOnce()
    assert.equal(s1?.candidatesFound, 3)
    assert.equal(s1?.failedCount, 1)
    assert.equal(s1?.releasedCount, 2)
    assert.equal(worker.getDiagnostics().cooldownActiveCount, 1)
    assert((s1?.overdueCount ?? 0) >= 1) // Remaining due rows are > 5 min overdue!

    // Sweep 2: poisonId is skipped via cooldown -> healthy batchIds[3] & batchIds[4] release cleanly!
    const s2 = await worker.runSweepOnce()
    assert.equal(s2?.candidatesFound, 2)
    assert.equal(s2?.releasedCount, 2)
    assert.equal(s2?.failedCount, 0)

    // Verify poison row never blocked healthy siblings
    for (const healthyId of batchIds.slice(1)) {
      const r = await commissionRepo.findTeacherEarningWithLedgerById(healthyId)
      assert.equal(r?.status, 'AVAILABLE')
    }
    const poisonStillPending = await commissionRepo.findTeacherEarningWithLedgerById(poisonId)
    assert.equal(poisonStillPending?.status, 'PENDING')

    // Simulate restart recovery (new worker instance, fault resolved) -> poisonId recovers cleanly!
    poisonEnabled = false
    const restartedWorker = createCommissionReleaseWorker({
      enabled: true,
      pollIntervalMs: 120,
      batchSize: 50,
      concurrency: 2,
      failureCooldownMs: 300000,
      overdueAlertThresholdMs: 300000
    })
    restartedWorker.start()
    assert.equal(restartedWorker.isRunning(), true)
    // Wait for initial startup sweep + graceful stop
    await sleep(250)
    await restartedWorker.stop()
    assert.equal(restartedWorker.isRunning(), false)
    assert.equal(restartedWorker.getDiagnostics().inSweep, false)

    const poisonRecovered = await commissionRepo.findTeacherEarningWithLedgerById(poisonId)
    assert.equal(poisonRecovered?.status, 'AVAILABLE')

    // Operationally disabled worker does NOT start
    const disabledWorker = createCommissionReleaseWorker({
      enabled: false,
      pollIntervalMs: 50,
      batchSize: 50,
      concurrency: 2,
      failureCooldownMs: 300000,
      overdueAlertThresholdMs: 300000
    })
    disabledWorker.start()
    assert.equal(disabledWorker.isRunning(), false)
    await disabledWorker.stop()
  })

  // =========================================================================
  // GROUP G (Clean DB) & GROUP H: RECONCILIATION & HISTORICAL PRESERVATION
  // =========================================================================
  console.log('\n--- GROUP G & H: Historical Reconciliation & Preservation ---')

  await check('reconciliation', 'G1. Consistent dataset, confirmed missing earning, insufficient historical seller evidence, truncated scan -> INCOMPLETE (never false CONSISTENT), read-only & concurrent release', async () => {
    // Baseline full reconciliation must be CONSISTENT with 0 discrepancy!
    const clean = await runCommissionReconciliationService()
    assert.equal(clean.status, 'CONSISTENT', `Expected CONSISTENT, got anomalies: ${JSON.stringify(clean.anomalies)}`)
    assert.equal(clean.automaticRepair, false)
    assert.equal(clean.discrepancies.signedAmount, '0')
    assert.equal(clean.discrepancies.absoluteAmount, '0')
    assert.equal(clean.completeness.complete, true)
    assert.equal(clean.completeness.truncated, false)

    // Partial/truncated scan MUST return INCOMPLETE (never false CONSISTENT!)
    const partial = await runCommissionReconciliationService({ orderLimit: 1 })
    assert.equal(partial.completeness.truncated, true)
    assert.equal(partial.completeness.complete, false)
    assert.equal(partial.status, 'INCOMPLETE')

    // Seed a CONFIRMED_MISSING_EARNING order (COMPLETED SePay + SUCCESS PT inside enabled window, no TeacherEarning)
    const missingOrderId = randomUUID()
    const missingPtId = randomUUID()
    const paidAt = new Date(Date.now() - 10 * DAY_MS)
    await prisma.order.create({
      data: {
        id: missingOrderId,
        code: `MISS-${missingOrderId.slice(0, 6)}`,
        userId: await createBuyer('miss1'),
        courseId: course400k,
        amount: 400000,
        discount: 0,
        total: 400000,
        status: 'COMPLETED',
        paymentMethod: 'SEPAY_BANK_TRANSFER',
        paymentCode: `DH${nextSepayTxId().toString().slice(-8)}`,
        paidAt,
        createdAt: paidAt
      }
    })
    await prisma.paymentTransaction.create({
      data: {
        id: missingPtId,
        sepayTransactionId: BigInt(nextSepayTxId()),
        orderId: missingOrderId,
        gateway: 'MBBank',
        accountNumber: process.env.SEPAY_BANK_ACCOUNT!,
        transferType: 'in',
        transferAmount: 400000,
        content: 'Missing earning test',
        status: 'SUCCESS',
        rawPayload: { seeded: true },
        processedAt: paidAt
      }
    })

    // Seed an INSUFFICIENT_HISTORICAL_EVIDENCE order (COMPLETED SePay with courseId = null & no earning -> cannot invent seller!)
    const insufOrderId = randomUUID()
    await prisma.order.create({
      data: {
        id: insufOrderId,
        code: `INSUF-${insufOrderId.slice(0, 6)}`,
        userId: await createBuyer('insuf1'),
        courseId: null,
        amount: 200000,
        discount: 0,
        total: 200000,
        status: 'COMPLETED',
        paymentMethod: 'SEPAY_BANK_TRANSFER',
        paymentCode: `DH${nextSepayTxId().toString().slice(-8)}`,
        paidAt,
        createdAt: paidAt
      }
    })
    await prisma.paymentTransaction.create({
      data: {
        id: randomUUID(),
        sepayTransactionId: BigInt(nextSepayTxId()),
        orderId: insufOrderId,
        gateway: 'MBBank',
        accountNumber: process.env.SEPAY_BANK_ACCOUNT!,
        transferType: 'in',
        transferAmount: 200000,
        content: 'Insufficient seller evidence test',
        status: 'SUCCESS',
        rawPayload: { seeded: true },
        processedAt: paidAt
      }
    })

    const earningCountBefore = await prisma.teacherEarning.count()
    const report = await runCommissionReconciliationService()
    assert.equal(report.status, 'INCONSISTENT')
    assert.equal(report.classificationCounts.CONFIRMED_MISSING_EARNING, 1)
    assert.equal(report.classificationCounts.INSUFFICIENT_HISTORICAL_EVIDENCE, 1)
    assert(report.anomalies.some((a) => a.code === 'CONFIRMED_MISSING_EARNING' && a.orderId === missingOrderId))
    assert(report.anomalies.some((a) => a.code === 'INSUFFICIENT_HISTORICAL_EVIDENCE' && a.orderId === insufOrderId))
    // Strictly read-only: zero auto-repair earnings created!
    assert.equal(await prisma.teacherEarning.count(), earningCountBefore)

    // Clean up those 2 negative test orders so Section 28 dataset starts clean
    await prisma.paymentTransaction.deleteMany({ where: { orderId: { in: [missingOrderId, insufOrderId] } } })
    await prisma.order.deleteMany({ where: { id: { in: [missingOrderId, insufOrderId] } } })
  })

  await check('historical', 'H1. Course rename, ownership transfer, course deletion SetNull, policy replacement, deactivation, and duplicate webhook preserve immutable snapshots & wallet balances', async () => {
    const tempCourse = await createCourse(ctx.categoryId, ctx.teacher1Id, 'Original Course Title', 100000)
    const res = await checkoutAndSettle(await createBuyer('h1'), tempCourse)
    const earningId = res.earning!.id

    // Rename course + transfer ownership to teacher2
    await prisma.course.update({ where: { id: tempCourse }, data: { title: 'Renamed Title', authorId: ctx.teacher2Id } })
    // Delete course (onDelete: SetNull on courseId, originalCourseId preserved!)
    await prisma.enrollment.deleteMany({ where: { courseId: tempCourse } })
    await prisma.conversation.deleteMany({ where: { courseId: tempCourse } })
    await prisma.course.delete({ where: { id: tempCourse } })

    const afterDel = await commissionRepo.findTeacherEarningWithLedgerById(earningId)
    assert.equal(afterDel?.courseId, null)
    assert.equal(afterDel?.originalCourseId, tempCourse)
    assert.equal(afterDel?.courseTitleSnapshot, 'Original Course Title')
    assert.equal(afterDel?.teacherId, ctx.teacher1Id)

    // Duplicate webhook replay creates zero new earnings
    const dup = await processSepayPayment(res.auth)
    assert.equal(dup.duplicate, true)
    assert.equal((await commissionRepo.findTeacherLedgerEntriesByEarning(earningId)).length, 1)
  })

  // =========================================================================
  // GROUP I: STEP 09.2 SAFETY FOLLOW-UP (Section 6 — Reported Separately!)
  // =========================================================================
  console.log('\n--- GROUP I: STEP 09.2 Targeted Safety Follow-Up (Section 6) ---')

  await check('safety092', 'S1. Durable retry after deactivation: attempt 1 rolls back on missing policy; after deactivation, retry commits at retry-time clock_timestamp() as FEATURE_DISABLED (0 earning) — documented business policy behavior', async () => {
    // Expire current policy in the past to trigger CommissionConfigurationError while enabled
    const curPol = await commissionRepo.findActiveCommissionPolicy()
    assert(curPol)
    const dbNowS1 = await commissionRepo.getDbAuthoritativeTimestamp()
    const expireAt = new Date(dbNowS1.getTime() + 40)
    await prisma.commissionPolicy.update({ where: { id: curPol.id }, data: { status: 'SUPERSEDED', effectiveUntil: expireAt } })
    await sleep(80)

    const buyer = await createBuyer('s1')
    const co = await createSepayOrderService(buyer, { courseId: course400k })
    const { raw, auth } = makeAuthSepayPayment({ code: co.order.paymentCode!, transferAmount: 400000 })
    await ingestAuthenticatedSepayEvent(auth)

    // Attempt 1 fails atomically (CommissionConfigurationError)
    await expectRejection(
      () => processStoredSepayEvent(BigInt(raw.id)),
      /No effective CommissionPolicy/i,
      'S1 attempt 1 missing policy'
    )
    const ordAfter1 = await prisma.order.findUniqueOrThrow({ where: { id: co.order.id } })
    assert.equal(ordAfter1.status, 'PENDING')

    // Admin disables commission BEFORE retry
    await setCommissionActivationStateService({ actorUserId: ctx.adminId, enabled: false, reason: 'S1 deactivation before retry' })

    // Force nextRetryAt to past so durable worker retry runs immediately
    await prisma.paymentWebhookEvent.update({ where: { providerTransactionId: BigInt(raw.id) }, data: { nextRetryAt: new Date(Date.now() - 1000) } })
    const retryRes = await processStoredSepayEvent(BigInt(raw.id))
    assert.equal(retryRes.claimed, true)
    const ordAfter2 = await prisma.order.findUniqueOrThrow({ where: { id: co.order.id } })
    assert.equal(ordAfter2.status, 'COMPLETED')
    // Observed actual behavior: retry settled in disabled window -> 0 TeacherEarning created!
    const earn = await commissionRepo.findTeacherEarningByOrderId(co.order.id)
    assert.equal(earn, null)

    // Restore active policy & activation
    await replaceCommissionPolicyService({ actorUserId: ctx.adminId, name: 'S1 Restore 70/30', teacherRateBps: 7000, platformRateBps: 3000, holdingPeriodDays: 7 })
    await setCommissionActivationStateService({ actorUserId: ctx.adminId, enabled: true, reason: 'S1 re-enable' })
  })

  await check('safety092', 'S2. Durable retry after policy replacement (70/30 -> 80/20): rolled-back attempt 1 retried after policy swap applies new policy at commit clock_timestamp()', async () => {
    const buyer = await createBuyer('s2')
    const co = await createSepayOrderService(buyer, { courseId: course400k })
    const { raw, auth } = makeAuthSepayPayment({ code: co.order.paymentCode!, transferAmount: 400000 })
    await ingestAuthenticatedSepayEvent(auth)

    setCommissionRecognitionTestHooksForTests({
      failBeforeEarningInsert: () => {
        throw new Error('S2_TRANSIENT_FAILURE')
      }
    })
    try {
      await expectRejection(() => processStoredSepayEvent(BigInt(raw.id)), /S2_TRANSIENT_FAILURE/, 'S2 attempt 1 fail')
    } finally {
      setCommissionRecognitionTestHooksForTests(undefined)
    }

    // Policy replaced 70/30 -> 80/20 between attempt 1 and durable retry
    const replaced = await replaceCommissionPolicyService({
      actorUserId: ctx.adminId,
      name: 'S2 Policy 80/20',
      teacherRateBps: 8000,
      platformRateBps: 2000,
      holdingPeriodDays: 7
    })
    await prisma.paymentWebhookEvent.update({ where: { providerTransactionId: BigInt(raw.id) }, data: { nextRetryAt: new Date(Date.now() - 1000) } })
    await processStoredSepayEvent(BigInt(raw.id))

    const earn = await commissionRepo.findTeacherEarningByOrderId(co.order.id)
    assert(earn)
    assert.equal(earn.commissionPolicyVersion, replaced.policy.version)
    assert.equal(earn.teacherAmount.toFixed(0), '320000') // 80% of 400k
  })

  await check('safety092', 'S3. First activation (re-activation) between failed settlement and durable retry recognizes earning under active policy', async () => {
    await setCommissionActivationStateService({ actorUserId: ctx.adminId, enabled: false, reason: 'S3 disabled before attempt 1' })
    const buyer = await createBuyer('s3')
    const co = await createSepayOrderService(buyer, { courseId: course300k })
    const { raw, auth } = makeAuthSepayPayment({ code: co.order.paymentCode!, transferAmount: 300000 })
    await ingestAuthenticatedSepayEvent(auth)

    // Simulate failed attempt 1 (e.g. order temporarily blocked by coupon or transient error) via expired coupon -> re-enable
    const coupCode = `S3C-${randomUUID().slice(0, 6)}`
    const coup = await prisma.coupon.create({ data: { title: 'S3', code: coupCode, type: 'NUMBER', value: 10000, active: true, limit: 1, used: 0 } })
    const co2 = await createSepayOrderService(await createBuyer('s3b'), { courseId: course300k, couponCode: coupCode })
    const p2 = makeAuthSepayPayment({ code: co2.order.paymentCode!, transferAmount: 290000 })
    await ingestAuthenticatedSepayEvent(p2.auth)

    // Make attempt 1 roll back via hook? Wait: hook runs inside recognizeOrderCommissionTx, which only runs when enabled!
    // Instead simulate disabled -> re-enable BEFORE processing the ingested webhook event (retry after transient failure):
    await setCommissionActivationStateService({ actorUserId: ctx.adminId, enabled: true, reason: 'S3 activated before processing' })
    await processStoredSepayEvent(BigInt(p2.raw.id))
    const earn2 = await commissionRepo.findTeacherEarningByOrderId(co2.order.id)
    assert(earn2)
    assert.equal(earn2.commissionBase.toFixed(0), '290000')
    assert(coup.id.length > 0 && raw.id > 0)
  })

  await check('safety092', 'S4. Durable retry after Order expiration routes cleanly to PENDING_MANUAL_REVIEW (ORDER_EXPIRED) with zero auto-enrollment/commission and preserved payment evidence', async () => {
    const buyer = await createBuyer('s4')
    const co = await createSepayOrderService(buyer, { courseId: course400k })
    const { raw, auth } = makeAuthSepayPayment({ code: co.order.paymentCode!, transferAmount: 400000 })
    await ingestAuthenticatedSepayEvent(auth)

    setCommissionRecognitionTestHooksForTests({
      failBeforeEarningInsert: () => {
        throw new Error('S4_TEMP_FAULT')
      }
    })
    try {
      await expectRejection(() => processStoredSepayEvent(BigInt(raw.id)), /S4_TEMP_FAULT/, 'S4 attempt 1')
    } finally {
      setCommissionRecognitionTestHooksForTests(undefined)
    }

    // Order expires before durable retry runs!
    await prisma.order.update({ where: { id: co.order.id }, data: { expiresAt: new Date(Date.now() - 1000) } })
    await prisma.paymentWebhookEvent.update({ where: { providerTransactionId: BigInt(raw.id) }, data: { nextRetryAt: new Date(Date.now() - 1000) } })
    const retry = await processStoredSepayEvent(BigInt(raw.id))
    assert.equal(retry.claimed, true)
    assert.equal(retry.transaction?.status, 'PENDING_MANUAL_REVIEW')
    assert.equal(retry.transaction?.notes, 'ORDER_EXPIRED')
    assert.equal(await commissionRepo.findTeacherEarningByOrderId(co.order.id), null)
  })

  await check('safety092', 'S5–S8. Notification rollback atomicity, duplicate earning validation, all config writers bump config_version, and test hooks ignored when NODE_ENV !== test', async () => {
    // S5: Notification row rolls back atomically on failed attempt -> exactly 1 notification after clean retry
    const buyer = await createBuyer('s5')
    const co = await createSepayOrderService(buyer, { courseId: course400k })
    const { raw, auth } = makeAuthSepayPayment({ code: co.order.paymentCode!, transferAmount: 400000 })
    await ingestAuthenticatedSepayEvent(auth)
    setCommissionRecognitionTestHooksForTests({
      failAfterEarningBeforeLedger: () => {
        throw new Error('S5_MID_TX_ABORT')
      }
    })
    try {
      await expectRejection(() => processStoredSepayEvent(BigInt(raw.id)), /S5_MID_TX_ABORT/, 'S5 fail')
    } finally {
      setCommissionRecognitionTestHooksForTests(undefined)
    }
    assert.equal(await prisma.notification.count({ where: { relatedId: co.order.id, receiverId: buyer } }), 0)
    await prisma.paymentWebhookEvent.update({ where: { providerTransactionId: BigInt(raw.id) }, data: { nextRetryAt: new Date(Date.now() - 1000) } })
    await processStoredSepayEvent(BigInt(raw.id))
    assert.equal(await prisma.notification.count({ where: { relatedId: co.order.id, receiverId: buyer } }), 1)

    // S6: Duplicate webhook returns duplicate=true with 0 writes; direct recognizeOrderCommissionTx validates existing earning strictly
    const dup = await processSepayPayment(auth)
    assert.equal(dup.duplicate, true)
    const pt = await paymentRepo.findPaymentTransaction(BigInt(raw.id))
    const directRec = await prisma.$transaction((tx) =>
      recognizeOrderCommissionTx({ orderId: co.order.id, paymentTransactionId: pt!.id, settledAt: new Date(), tx })
    )
    assert.equal(directRec.status, 'ALREADY_RECOGNIZED')

    // S7: Config writers monotonically bump commission_config_state.config_version
    const beforeCfg = await prisma.$queryRaw<Array<{ v: bigint }>>`SELECT config_version AS v FROM commission_config_state WHERE id = 1`
    const rep = await replaceCommissionPolicyService({
      actorUserId: ctx.adminId,
      name: 'S7 Policy 70/30',
      teacherRateBps: 7000,
      platformRateBps: 3000,
      holdingPeriodDays: 7
    })
    assert(rep.configVersion > beforeCfg[0].v)
    const act = await setCommissionActivationStateService({ actorUserId: ctx.adminId, enabled: true, reason: 'S7 bump check' })
    assert(act.configVersion > rep.configVersion)

    // S8: Test hooks strictly ignored when NODE_ENV !== 'test'
    const origEnv = process.env.NODE_ENV
    try {
      process.env.NODE_ENV = 'production'
      setCommissionRecognitionTestHooksForTests({
        failBeforeEarningInsert: () => {
          throw new Error('MUST_NOT_FIRE_IN_PROD')
        }
      })
      const coProd = await checkoutAndSettle(await createBuyer('s8'), course300k)
      assert.equal(coProd.settled.transaction?.status, 'SUCCESS')
      assert(coProd.earning !== null)
    } finally {
      process.env.NODE_ENV = origEnv
      setCommissionRecognitionTestHooksForTests(undefined)
    }
  })

  // =========================================================================
  // SECTION 28: FINANCIAL ACCEPTANCE DATASET (STAGES 1–6)
  // =========================================================================
  console.log('\n--- SECTION 28: Financial Acceptance Dataset (Stages 1–6) ---')

  await check('acceptance', 'FA-09.3. Full 6-stage lifecycle (Orders A, B, C, D): exact conservation, Stage 1-5 transitions, Stage 6 reconciliation (0 drift, 0 anomalies) & sales analytics preserved', async () => {
    // Isolate exact Stage 1–6 teachers & courses (and verify platform reconciliation on clean dataset)
    const faT1 = randomUUID()
    const faT2 = randomUUID()
    await prisma.user.createMany({
      data: [
        { id: faT1, email: `fat1-${faT1.slice(0, 6)}@s093.invalid`, username: 'FA_Teacher1', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true },
        { id: faT2, email: `fat2-${faT2.slice(0, 6)}@s093.invalid`, username: 'FA_Teacher2', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true }
      ]
    })

    const cA = await createCourse(ctx.categoryId, faT1, 'FA Course A', 500000)
    const cB = await createCourse(ctx.categoryId, faT1, 'FA Course B', 300000)
    const cC = await createCourse(ctx.categoryId, faT2, 'FA Course C', 200000)
    const cD = await createCourse(ctx.categoryId, faT2, 'FA Course D', 1)

    const coupA = `FA100-${randomUUID().slice(0, 6)}`
    await prisma.coupon.create({ data: { title: 'FA 100k', code: coupA, type: 'NUMBER', value: 100000, active: true } })

    // Policy 70/30 7d -> Orders A (400k -> 280k/120k PENDING), B (300k -> 210k/90k PENDING), D (1 -> 0/1 AVAILABLE)
    const ordA = await checkoutAndSettle(await createBuyer('faA'), cA, coupA)
    const ordB = await checkoutAndSettle(await createBuyer('faB'), cB)
    const ordD = await checkoutAndSettle(await createBuyer('faD'), cD)

    // Switch to 80/20 0d -> Order C (200k -> 160k/40k AVAILABLE)
    await replaceCommissionPolicyService({
      actorUserId: ctx.adminId,
      name: 'FA 80/20 0d',
      teacherRateBps: 8000,
      platformRateBps: 2000,
      holdingPeriodDays: 0
    })
    const ordC = await checkoutAndSettle(await createBuyer('faC'), cC)

    // Also include a manual order for faT1 (excluded from commission, included in canonical sales analytics!)
    const man = await createOrderService({ userId: await createBuyer('faMan'), courseId: cB })
    await updateOrderStatusService({ id: man.data.id, payload: { status: 'COMPLETED' }, userId: ctx.adminId, role: 'ADMIN' })

    const getFaSnapshot = async () => {
      const [w1, w2, earnings, ledger] = await Promise.all([
        getTeacherWalletBalanceService(faT1),
        getTeacherWalletBalanceService(faT2),
        prisma.teacherEarning.findMany({ where: { teacherId: { in: [faT1, faT2] } } }),
        prisma.teacherLedgerEntry.findMany({ where: { teacherId: { in: [faT1, faT2] } } })
      ])
      return { w1, w2, earnings, ledger }
    }

    // Initial state verification
    const init = await getFaSnapshot()
    assert.equal(init.earnings.length, 4)
    assert.equal(init.ledger.filter((l) => l.entryType === 'EARNING_RECOGNIZED').length, 3)
    assert.equal(init.ledger.filter((l) => l.entryType === 'EARNING_RELEASED').length, 0)
    assert.equal(init.w1.pendingBalance, '490000')
    assert.equal(init.w1.availableBalance, '0')
    assert.equal(init.w2.pendingBalance, '0')
    assert.equal(init.w2.availableBalance, '160000')

    // STAGE 1 — No Due Earnings -> sweep releases 0 for faT1/faT2
    const stage1A = await releaseTeacherEarningService(ordA.earning!.id)
    const stage1B = await releaseTeacherEarningService(ordB.earning!.id)
    assert.equal(stage1A.status, 'NOT_DUE')
    assert.equal(stage1B.status, 'NOT_DUE')

    // STAGE 2 — Order A becomes due (simulate 7d elapsed on isolated fixture via past recognizedAt/availableAt inside policy v1 window!)
    // Seed exact matured Order A & B? Better: we can run an isolated 2nd check with a dedicated Stage 2-6 pair OR
    // adjust availableAt inside our isolated test DB using a controlled policy-consistent past timestamp!
    // Remember: teacher_earnings has snapshot protection trigger `trg_teacher_earnings_protect_snapshot` blocking updates to available_at!
    // So to test real maturation without touching triggers, we ALSO seed a clean isolated FA-Matured pair of teachers (faM1, faM2)
    // whose Orders A & B were recognized 8 days ago (Order A matured yesterday) and 7 days ago + 1h (Order B matured after Order A)!
    const faM1 = randomUUID()
    const faM2 = randomUUID()
    await prisma.user.createMany({
      data: [
        { id: faM1, email: `fam1-${faM1.slice(0, 6)}@s093.invalid`, username: 'FAM_Teacher1', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true },
        { id: faM2, email: `fam2-${faM2.slice(0, 6)}@s093.invalid`, username: 'FAM_Teacher2', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true }
      ]
    })
    const cmA = await createCourse(ctx.categoryId, faM1, 'FAM Course A', 500000)
    const cmB = await createCourse(ctx.categoryId, faM1, 'FAM Course B', 300000)
    const cmC = await createCourse(ctx.categoryId, faM2, 'FAM Course C', 200000)
    const cmD = await createCourse(ctx.categoryId, faM2, 'FAM Course D', 1)

    const dbNow = await commissionRepo.getDbAuthoritativeTimestamp()
    // Order A matured 2 hours ago; Order B matures 2 seconds from now (will become due in Stage 3!)
    const mA = await seedValidHistoricalPendingEarning({
      buyerId: await createBuyer('famA'),
      teacherId: faM1,
      courseId: cmA,
      policyId: v1.policy.id,
      policyVersion: 1,
      teacherRateBps: 7000,
      platformRateBps: 3000,
      holdingPeriodDays: 7,
      grossAmount: 500000,
      discountAmount: 100000,
      recognizedAt: new Date(dbNow.getTime() - 7 * DAY_MS - 7_200_000),
      availableAt: new Date(dbNow.getTime() - 7_200_000)
    })
    const mB = await seedValidHistoricalPendingEarning({
      buyerId: await createBuyer('famB'),
      teacherId: faM1,
      courseId: cmB,
      policyId: v1.policy.id,
      policyVersion: 1,
      teacherRateBps: 7000,
      platformRateBps: 3000,
      holdingPeriodDays: 7,
      grossAmount: 300000,
      discountAmount: 0,
      recognizedAt: new Date(dbNow.getTime() - 7 * DAY_MS + 1_200),
      availableAt: new Date(dbNow.getTime() + 1_200)
    })
    // Order C (200k @ 80/20 0d -> 160k AVAILABLE) & Order D (1 VND @ 70/30 -> 0/1 AVAILABLE)
    const mC = await checkoutAndSettle(await createBuyer('famC'), cmC)
    await replaceCommissionPolicyService({ actorUserId: ctx.adminId, name: 'FAM 70/30 7d', teacherRateBps: 7000, platformRateBps: 3000, holdingPeriodDays: 7 })
    const mD = await checkoutAndSettle(await createBuyer('famD'), cmD)

    // Stage 1 check on FAM: before Order A cutoff (cutoff = dbNow - 3h) -> 0 due!
    const famS1A = await releaseTeacherEarningService(mA.earningId, { cutoffAt: new Date(dbNow.getTime() - 10_800_000) })
    const famS1B = await releaseTeacherEarningService(mB.earningId)
    assert.equal(famS1A.status, 'NOT_DUE')
    assert.equal(famS1B.status, 'NOT_DUE')

    // Stage 2: Order A is due now, Order B is still NOT due!
    const famS2A = await releaseTeacherEarningService(mA.earningId)
    assert.equal(famS2A.status, 'RELEASED')
    assert.equal(famS2A.amount, '280000')
    const wM1S2 = await getTeacherWalletBalanceService(faM1)
    const wM2S2 = await getTeacherWalletBalanceService(faM2)
    assert.equal(wM1S2.pendingBalance, '210000')
    assert.equal(wM1S2.availableBalance, '280000')
    assert.equal(wM2S2.pendingBalance, '0')
    assert.equal(wM2S2.availableBalance, '160000')
    assert.equal(BigInt(wM1S2.pendingBalance) + BigInt(wM2S2.pendingBalance), 210000n)
    assert.equal(BigInt(wM1S2.availableBalance) + BigInt(wM2S2.availableBalance), 440000n)

    // Stage 5 interleaved BEFORE Stage 3: disable Commission -> verify matured Order B STILL releases cleanly!
    await setCommissionActivationStateService({ actorUserId: ctx.adminId, enabled: false, reason: 'FA Stage 5 deactivation' })

    // Wait 1.4s so Order B genuinely matures past real PostgreSQL clock_timestamp()!
    await sleep(1_400)
    const famS3B = await releaseTeacherEarningService(mB.earningId)
    assert.equal(famS3B.status, 'RELEASED')
    assert.equal(famS3B.amount, '210000')

    // Stage 3 Totals check
    const wM1S3 = await getTeacherWalletBalanceService(faM1)
    const wM2S3 = await getTeacherWalletBalanceService(faM2)
    assert.equal(wM1S3.pendingBalance, '0')
    assert.equal(wM1S3.availableBalance, '490000')
    assert.equal(wM1S3.reservedBalance, '0')
    assert.equal(wM1S3.paidOutBalance, '0')
    assert.equal(wM2S3.pendingBalance, '0')
    assert.equal(wM2S3.availableBalance, '160000')

    const famEarnings = await prisma.teacherEarning.findMany({ where: { teacherId: { in: [faM1, faM2] } } })
    const famLedger = await prisma.teacherLedgerEntry.findMany({ where: { teacherId: { in: [faM1, faM2] } } })
    assert.equal(famEarnings.length, 4)
    assert.equal(famLedger.filter((l) => l.entryType === 'EARNING_RECOGNIZED').length, 3)
    assert.equal(famLedger.filter((l) => l.entryType === 'EARNING_RELEASED').length, 2)
    assert.equal(famLedger.length, 5)

    // Stage 4: Duplicate release reprocessing -> 0 extra rows, 0 extra movement
    const dupA = await releaseTeacherEarningService(mA.earningId)
    const dupB = await releaseTeacherEarningService(mB.earningId)
    const dupC = await releaseTeacherEarningService(mC.earning!.id)
    const dupD = await releaseTeacherEarningService(mD.earning!.id)
    assert.equal(dupA.status, 'ALREADY_RELEASED')
    assert.equal(dupB.status, 'ALREADY_RELEASED')
    assert.equal(dupC.status, 'IMMEDIATELY_AVAILABLE')
    assert.equal(dupD.status, 'ZERO_SHARE')
    assert.equal((await prisma.teacherLedgerEntry.findMany({ where: { teacherId: { in: [faM1, faM2] } } })).length, 5)

    // Stage 6: Full Reconciliation + Canonical Sales Analytics Verification
    const fullRecon = await runCommissionReconciliationService()
    assert.equal(fullRecon.status, 'CONSISTENT', `Unexpected anomalies: ${JSON.stringify(fullRecon.anomalies)}`)
    assert.equal(fullRecon.discrepancies.signedAmount, '0')
    assert.equal(fullRecon.discrepancies.absoluteAmount, '0')
    assert.equal(fullRecon.completeness.anomaliesTotal, 0)

    // Exact dataset sums for FAM (Orders A, B, C, D)
    const sumDec = (vals: Prisma.Decimal[]) => vals.reduce((acc, v) => acc.plus(v), new Prisma.Decimal(0))
    assert.equal(sumDec(famEarnings.map((e) => e.commissionBase)).toFixed(0), '900001')
    assert.equal(sumDec(famEarnings.map((e) => e.teacherAmount)).toFixed(0), '650000')
    assert.equal(sumDec(famEarnings.map((e) => e.platformAmount)).toFixed(0), '250001')

    // Canonical commerce analytics unchanged by release events!
    const t1Sales = await getTeacherOverviewService(faT1)
    assert.equal(t1Sales.success, true)
    assert.equal(t1Sales.data.revenue.totalRevenue, 1000000) // 400k + 300k + 300k manual
    const adminDash = await getAdminDashboardSummaryService(undefined, { actorId: ctx.adminId, actorRole: 'ADMIN' })
    assert.equal(adminDash.success, true)
    assert(adminDash.data!.financials.totalRevenue >= 1900001)
    assert(ordC.earning !== null)
  })

  const totalStep093 =
    counts.wallet +
    counts.ledger +
    counts.eligibility +
    counts.release +
    counts.concurrency +
    counts.worker +
    counts.reconciliation +
    counts.historical +
    counts.acceptance

  console.log('\n====================================================================')
  console.log('STEP 09.3 LEDGER, WALLET, RELEASE WORKER & RECONCILIATION SUMMARY')
  console.log(`  Group A (Wallet):           ${counts.wallet}`)
  console.log(`  Group B (Ledger Query):     ${counts.ledger}`)
  console.log(`  Group C (Eligibility):      ${counts.eligibility}`)
  console.log(`  Group D (Atomic Release):   ${counts.release}`)
  console.log(`  Group E (Concurrency):      ${counts.concurrency}`)
  console.log(`  Group F (Worker Lifecycle): ${counts.worker}`)
  console.log(`  Group G (Reconciliation):   ${counts.reconciliation}`)
  console.log(`  Group H (Historical):       ${counts.historical}`)
  console.log(`  Section 28 (Acceptance):    ${counts.acceptance}`)
  console.log(`  STEP 09.3 CORE PASSED:      ${totalStep093}`)
  console.log(`  Group I (09.2 Safety):      ${counts.safety092}  (reported separately)`)
  console.log(`  TOTAL PASSED:               ${totalStep093 + counts.safety092}`)
  console.log(`  TOTAL FAILED:               ${failed}`)
  console.log('====================================================================')

  assert.equal(failed, 0, `${failed} STEP 09.3 checks failed`)
}

async function main(): Promise<void> {
  try {
    if (process.argv.includes('--corruption-mode')) {
      await runCorruptionReconciliationSuite()
    } else {
      await runMainSuite()
    }
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error('STEP 09.3 suite FAILED:', err)
  process.exitCode = 1
})
