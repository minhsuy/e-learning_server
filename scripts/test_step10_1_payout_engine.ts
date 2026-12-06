/**
 * TMdemy PHASE 10 — STEP 10.1: Payout Schema, Ledger Extension & Atomic Payout Engine Test Suite
 *
 * Modes:
 *   (default)                       Full STEP 10.1 DB integrity, concurrency double-withdrawal,
 *                                   lifecycle (CANCELED / APPROVED / REJECTED / PAID), INACTIVE
 *                                   teacher guard, wallet/liability conservation & reconciliation tests.
 *   --seed-v20 <snapshotFile>       Seeds populated PHASE 09 earnings + ledger rows on a 20-migration DB.
 *   --verify-v21 <snapshotFile>     Verifies 0 data loss & bit-for-bit SHA-256 preservation after #21 deploy.
 *   --corruption-mode               Injects payout ledger corruption on an isolated DB and verifies
 *                                   reconciliation detects every anomaly as INCONSISTENT (read-only).
 */
import 'dotenv/config'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { Prisma } from '@prisma/client'
import { prisma } from '~/config/prisma'
import { getDbAuthoritativeTimestamp } from '~/repositories/commission.repository'
import {
  CommissionConflictError,
  CommissionForbiddenError,
  CommissionIntegrityError,
  CommissionValidationError
} from '~/models/commission.model'
import {
  replaceCommissionPolicyService,
  setCommissionActivationStateService
} from '~/services/commissionConfig.service'
import { runCommissionReconciliationService } from '~/services/commissionReconciliation.service'
import { releaseTeacherEarningService } from '~/services/commissionRelease.service'
import { queryTeacherLedgerEntriesService } from '~/services/teacherLedger.service'
import {
  approveTeacherPayoutService,
  buildPayoutLedgerIdempotencyKey,
  cancelTeacherPayoutService,
  markTeacherPayoutPaidService,
  rejectTeacherPayoutService,
  requestTeacherPayoutService
} from '~/services/teacherPayout.service'
import {
  getPlatformTeacherLiabilitiesService,
  getTeacherWalletBalanceService
} from '~/services/teacherWallet.service'

const assertIsolatedDb = async (allowedPrefixRe: RegExp): Promise<string> => {
  assert(process.env.NODE_ENV !== 'production', 'Refusing to run in production')
  const dbUrl = new URL(process.env.DATABASE_URL ?? '')
  assert(['localhost', '127.0.0.1', '[::1]'].includes(dbUrl.hostname), 'Database must be local')
  assert(allowedPrefixRe.test(dbUrl.pathname), `Unsafe DB pathname: ${dbUrl.pathname}`)
  const rows = await prisma.$queryRaw<Array<{ current_database: string }>>`SELECT current_database()`
  const actual = rows[0]?.current_database ?? ''
  assert.equal(`/${actual}`, dbUrl.pathname, 'SELECT current_database() mismatch')
  return actual
}

const expectRejection = async (
  fn: () => Promise<unknown>,
  expectedErrorOrRegex: RegExp | (new (...args: never[]) => Error),
  label: string,
  expectedCode?: string
): Promise<Error> => {
  try {
    await fn()
    assert.fail(`Expected rejection (${label}) but operation succeeded`)
  } catch (err: unknown) {
    if (err instanceof assert.AssertionError) throw err
    const e = err instanceof Error ? err : new Error(String(err))
    if (expectedErrorOrRegex instanceof RegExp) {
      assert(
        expectedErrorOrRegex.test(e.message),
        `[${label}] Expected error matching ${expectedErrorOrRegex}, got: ${e.message}`
      )
    } else {
      assert(
        e instanceof expectedErrorOrRegex,
        `[${label}] Expected ${expectedErrorOrRegex.name}, got ${e.name}: ${e.message}`
      )
    }
    if (expectedCode) {
      const code = (e as { code?: string }).code
      assert.equal(code, expectedCode, `[${label}] Expected error code ${expectedCode}, got ${code} (${e.message})`)
    }
    return e
  }
}

const canonicalSerialize = (value: unknown): string =>
  JSON.stringify(value, (_k, v: unknown) => {
    if (typeof v === 'bigint') return v.toString(10)
    if (v instanceof Prisma.Decimal) return v.toFixed(2)
    return v
  })

let nextSepayTxId = 9001000n

const seedCompletedOrderWithEarning = async (params: {
  teacherId: string
  studentId: string
  courseId: string
  courseTitle: string
  policyId: string
  policyVersion: number
  teacherRateBps: number
  platformRateBps: number
  holdingPeriodDays: number
  grossVnd: bigint
  status: 'PENDING' | 'AVAILABLE'
  recognizedAt: Date
  availableAt: Date
  releasedAt: Date | null
}) => {
  const orderId = randomUUID()
  const ptId = randomUUID()
  const earningId = randomUUID()
  const sepayTxId = ++nextSepayTxId
  const amountDec = new Prisma.Decimal(params.grossVnd.toString(10))
  const teacherAmountBig = (params.grossVnd * BigInt(params.teacherRateBps)) / 10000n
  const platformAmountBig = params.grossVnd - teacherAmountBig
  const teacherDec = new Prisma.Decimal(teacherAmountBig.toString(10))
  const platformDec = new Prisma.Decimal(platformAmountBig.toString(10))

  await prisma.$transaction(async (tx) => {
    await tx.order.create({
      data: {
        id: orderId,
        code: `ORD-S101-${sepayTxId.toString()}`,
        amount: amountDec,
        discount: new Prisma.Decimal('0'),
        total: amountDec,
        courseId: params.courseId,
        userId: params.studentId,
        status: 'COMPLETED',
        paymentMethod: 'SEPAY_BANK_TRANSFER',
        paymentCode: `DH101${sepayTxId.toString()}`,
        paidAt: params.recognizedAt,
        createdAt: params.recognizedAt
      }
    })

    await tx.paymentTransaction.create({
      data: {
        id: ptId,
        provider: 'sepay',
        sepayTransactionId: sepayTxId,
        orderId,
        gateway: 'MBBank',
        transactionDate: params.recognizedAt,
        accountNumber: '0123456789',
        transferType: 'in',
        transferAmount: amountDec,
        paymentCode: `DH101${sepayTxId.toString()}`,
        content: `DH101${sepayTxId.toString()}`,
        status: 'SUCCESS',
        rawPayload: { id: Number(sepayTxId), transferAmount: Number(params.grossVnd) },
        processedAt: params.recognizedAt
      }
    })

    await tx.teacherEarning.create({
      data: {
        id: earningId,
        orderId,
        paymentTransactionId: ptId,
        teacherId: params.teacherId,
        courseId: params.courseId,
        originalCourseId: params.courseId,
        courseTitleSnapshot: params.courseTitle,
        commissionPolicyId: params.policyId,
        commissionPolicyVersion: params.policyVersion,
        holdingPeriodDaysSnapshot: params.holdingPeriodDays,
        completionSource: 'SEPAY_WEBHOOK',
        paymentMethodSnapshot: 'SEPAY_BANK_TRANSFER',
        currency: 'VND',
        grossAmount: amountDec,
        discountAmount: new Prisma.Decimal('0'),
        commissionBase: amountDec,
        teacherRateBps: params.teacherRateBps,
        platformRateBps: params.platformRateBps,
        teacherAmount: teacherDec,
        platformAmount: platformDec,
        status: params.status,
        recognizedAt: params.recognizedAt,
        availableAt: params.availableAt,
        releasedAt: params.releasedAt
      }
    })

    if (params.holdingPeriodDays === 0) {
      await tx.$executeRaw`
        INSERT INTO "teacher_ledger_entries"
          (id, teacher_id, earning_id, entry_type, currency, pending_delta, available_delta, reserved_delta, paid_out_delta, idempotency_key, reason, created_at)
        VALUES
          (${randomUUID()}::uuid, ${params.teacherId}::uuid, ${earningId}::uuid, 'earning_recognized'::"teacher_ledger_entry_types", 'VND', 0, ${teacherDec}, 0, 0, ${`earning:${earningId}:recognized`}, 'Immediate recognition', ${params.recognizedAt})
      `
    } else {
      await tx.$executeRaw`
        INSERT INTO "teacher_ledger_entries"
          (id, teacher_id, earning_id, entry_type, currency, pending_delta, available_delta, reserved_delta, paid_out_delta, idempotency_key, reason, created_at)
        VALUES
          (${randomUUID()}::uuid, ${params.teacherId}::uuid, ${earningId}::uuid, 'earning_recognized'::"teacher_ledger_entry_types", 'VND', ${teacherDec}, 0, 0, 0, ${`earning:${earningId}:recognized`}, 'Holding recognition', ${params.recognizedAt})
      `
    }
  })

  return { orderId, ptId, earningId, teacherAmount: teacherAmountBig, platformAmount: platformAmountBig }
}

// =========================================================================
// UPGRADE PRESERVATION MODES (#20 -> #21)
// =========================================================================

async function runSeedV20(snapshotPath: string): Promise<void> {
  const dbName = await assertIsolatedDb(/^\/tmdemy_step101_upg_[a-f0-9]{12}$/)
  const adminId = randomUUID()
  const teacherId = randomUUID()
  const studentId = randomUUID()
  const courseId = randomUUID()
  const catId = randomUUID()

  await prisma.user.createMany({
    data: [
      { id: adminId, username: 'UpgAdmin', email: 'upg-admin@step101.invalid', password: 'x', role: 'ADMIN', status: 'ACTIVE', isVerified: true },
      { id: teacherId, username: 'UpgTeacher', email: 'upg-teacher@step101.invalid', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true },
      { id: studentId, username: 'UpgStudent', email: 'upg-student@step101.invalid', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true }
    ]
  })
  await prisma.category.create({
    data: { id: catId, name: 'Step101 Upg Cat', slug: 'step101-upg-cat', createdById: adminId }
  })
  await prisma.course.create({
    data: {
      id: courseId,
      title: 'Step 10.1 Upgrade Course',
      slug: 'step-10-1-upgrade-course',
      price: new Prisma.Decimal('500000'),
      status: 'APPROVED',
      type: 'PAID',
      categoryId: catId,
      authorId: teacherId
    }
  })

  const { policy: pol1 } = await replaceCommissionPolicyService({
    actorUserId: adminId,
    name: 'Standard v1',
    teacherRateBps: 7000,
    platformRateBps: 3000,
    holdingPeriodDays: 7
  })
  await setCommissionActivationStateService({
    actorUserId: adminId,
    enabled: true,
    reason: 'Enable for #20->#21 upgrade test'
  })

  const now = await getDbAuthoritativeTimestamp()
  const e1 = await seedCompletedOrderWithEarning({
    teacherId,
    studentId,
    courseId,
    courseTitle: 'Step 10.1 Upgrade Course',
    policyId: pol1.id,
    policyVersion: pol1.version,
    teacherRateBps: 7000,
    platformRateBps: 3000,
    holdingPeriodDays: 7,
    grossVnd: 500000n, // 350k teacher PENDING
    status: 'PENDING',
    recognizedAt: now,
    availableAt: new Date(now.getTime() + 7 * 86_400_000),
    releasedAt: null
  })

  const { policy: pol2 } = await replaceCommissionPolicyService({
    actorUserId: adminId,
    name: 'Immediate v2',
    teacherRateBps: 8000,
    platformRateBps: 2000,
    holdingPeriodDays: 0
  })
  const now2 = await getDbAuthoritativeTimestamp()
  const e2 = await seedCompletedOrderWithEarning({
    teacherId,
    studentId,
    courseId,
    courseTitle: 'Step 10.1 Upgrade Course',
    policyId: pol2.id,
    policyVersion: pol2.version,
    teacherRateBps: 8000,
    platformRateBps: 2000,
    holdingPeriodDays: 0,
    grossVnd: 250000n, // 200k teacher AVAILABLE
    status: 'AVAILABLE',
    recognizedAt: now2,
    availableAt: now2,
    releasedAt: now2
  })

  const earnings = await prisma.$queryRaw<Array<Record<string, unknown>>>`
    SELECT id::text, order_id::text, payment_transaction_id::text, teacher_id::text,
           commission_base::text, teacher_amount::text, platform_amount::text, status::text
      FROM "teacher_earnings"
     ORDER BY id ASC
  `
  const ledger = await prisma.$queryRaw<Array<Record<string, unknown>>>`
    SELECT id::text, teacher_id::text, earning_id::text, entry_type::text, currency,
           pending_delta::text, available_delta::text, reserved_delta::text, paid_out_delta::text, idempotency_key
      FROM "teacher_ledger_entries"
     ORDER BY id ASC
  `

  const snapshot = {
    dbName,
    teacherId,
    earningIds: [e1.earningId, e2.earningId],
    earningsCount: earnings.length,
    ledgerCount: ledger.length,
    earningsSha256: createHash('sha256').update(canonicalSerialize(earnings)).digest('hex'),
    ledgerSha256: createHash('sha256').update(canonicalSerialize(ledger)).digest('hex')
  }
  await writeFile(snapshotPath, JSON.stringify(snapshot, null, 2), 'utf8')
  console.log(`PASS [UPGRADE #20] Seeded 2 earnings + 2 ledger entries (earningsSha=${snapshot.earningsSha256.slice(0, 12)}..., ledgerSha=${snapshot.ledgerSha256.slice(0, 12)}...)`)
}

async function runVerifyV21(snapshotPath: string): Promise<void> {
  await assertIsolatedDb(/^\/tmdemy_step101_upg_[a-f0-9]{12}$/)
  const snap = JSON.parse(await readFile(snapshotPath, 'utf8')) as {
    teacherId: string
    earningsCount: number
    ledgerCount: number
    earningsSha256: string
    ledgerSha256: string
  }

  const earnings = await prisma.$queryRaw<Array<Record<string, unknown>>>`
    SELECT id::text, order_id::text, payment_transaction_id::text, teacher_id::text,
           commission_base::text, teacher_amount::text, platform_amount::text, status::text
      FROM "teacher_earnings"
     ORDER BY id ASC
  `
  const ledger = await prisma.$queryRaw<Array<Record<string, unknown>>>`
    SELECT id::text, teacher_id::text, earning_id::text, entry_type::text, currency,
           pending_delta::text, available_delta::text, reserved_delta::text, paid_out_delta::text, idempotency_key
      FROM "teacher_ledger_entries"
     ORDER BY id ASC
  `
  const payoutNullCount = await prisma.$queryRaw<Array<{ cnt: bigint }>>`
    SELECT COUNT(*)::bigint AS cnt FROM "teacher_ledger_entries" WHERE payout_id IS NULL
  `

  assert.equal(earnings.length, snap.earningsCount, 'teacher_earnings row count must be unchanged')
  assert.equal(ledger.length, snap.ledgerCount, 'teacher_ledger_entries row count must be unchanged')
  assert.equal(Number(payoutNullCount[0].cnt), snap.ledgerCount, 'All migrated PHASE 09 ledger rows must have payout_id = NULL')
  assert.equal(
    createHash('sha256').update(canonicalSerialize(earnings)).digest('hex'),
    snap.earningsSha256,
    'teacher_earnings SHA-256 changed across #20 -> #21'
  )
  assert.equal(
    createHash('sha256').update(canonicalSerialize(ledger)).digest('hex'),
    snap.ledgerSha256,
    'teacher_ledger_entries SHA-256 changed across #20 -> #21'
  )

  const wallet = await getTeacherWalletBalanceService(snap.teacherId)
  assert.equal(wallet.pendingBalance, '350000')
  assert.equal(wallet.availableBalance, '200000')
  assert.equal(wallet.reservedBalance, '0')
  assert.equal(wallet.paidOutBalance, '0')
  assert.equal(wallet.lifetimeRecognizedEarnings, '550000')
  assert.equal(wallet.outstandingLiability, '550000')

  const recon = await runCommissionReconciliationService()
  assert.equal(recon.status, 'CONSISTENT')
  assert.equal(recon.completeness.anomaliesTotal, 0)
  assert.equal(recon.discrepancies.absoluteAmount, '0')
  assert.equal(recon.completeness.totalPayoutsInScope, 0)

  // Verify new payout engine immediately works on upgraded DB
  const payout = await requestTeacherPayoutService({
    teacherId: snap.teacherId,
    amount: 150000n,
    bankName: 'Vietcombank',
    bankAccountNumber: '0123456789',
    bankAccountHolder: 'UPG TEACHER'
  })
  assert.equal(payout.status, 'REQUESTED')
  const walletAfter = await getTeacherWalletBalanceService(snap.teacherId)
  assert.equal(walletAfter.availableBalance, '50000')
  assert.equal(walletAfter.reservedBalance, '150000')
  const reconAfter = await runCommissionReconciliationService()
  assert.equal(reconAfter.status, 'CONSISTENT')

  console.log('PASS [UPGRADE #20 -> #21] Bit-for-bit SHA-256 preserved, 0 data loss, wallet & payout engine CONSISTENT')
}

// =========================================================================
// CORRUPTION MODE (PAYOUT RECONCILIATION DETECTION)
// =========================================================================

async function runCorruptionMode(): Promise<void> {
  const dbName = await assertIsolatedDb(/^\/tmdemy_step101_corrupt_[a-f0-9]{12}$/)
  console.log(`=== STEP 10.1 PAYOUT CORRUPTION RECONCILIATION SUITE (DB: ${dbName}) ===`)

  const adminId = randomUUID()
  const teacherId = randomUUID()
  const studentId = randomUUID()
  const catId = randomUUID()
  const courseId = randomUUID()

  await prisma.user.createMany({
    data: [
      { id: adminId, username: 'CorrAdmin', email: 'corr-admin@step101.invalid', password: 'x', role: 'ADMIN', status: 'ACTIVE', isVerified: true },
      { id: teacherId, username: 'CorrTeacher', email: 'corr-teacher@step101.invalid', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true },
      { id: studentId, username: 'CorrStudent', email: 'corr-student@step101.invalid', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true }
    ]
  })
  await prisma.category.create({ data: { id: catId, name: 'Corr Cat', slug: 'corr-cat', createdById: adminId } })
  await prisma.course.create({
    data: { id: courseId, title: 'Corr Course', slug: 'corr-course', price: new Prisma.Decimal('1000000'), status: 'APPROVED', type: 'PAID', categoryId: catId, authorId: teacherId }
  })

  const { policy } = await replaceCommissionPolicyService({
    actorUserId: adminId,
    name: 'Corr Policy 0d',
    teacherRateBps: 7000,
    platformRateBps: 3000,
    holdingPeriodDays: 0
  })
  await setCommissionActivationStateService({ actorUserId: adminId, enabled: true, reason: 'Corruption suite' })

  const t0 = await getDbAuthoritativeTimestamp()
  await seedCompletedOrderWithEarning({
    teacherId,
    studentId,
    courseId,
    courseTitle: 'Corr Course',
    policyId: policy.id,
    policyVersion: policy.version,
    teacherRateBps: 7000,
    platformRateBps: 3000,
    holdingPeriodDays: 0,
    grossVnd: 1000000n, // 700k available
    status: 'AVAILABLE',
    recognizedAt: t0,
    availableAt: t0,
    releasedAt: t0
  })

  const pOpen = await requestTeacherPayoutService({
    teacherId,
    amount: 150000n,
    bankName: 'ACB',
    bankAccountNumber: '11112222',
    bankAccountHolder: 'CORR TEACHER'
  })
  const pPaid = await requestTeacherPayoutService({
    teacherId,
    amount: 200000n,
    bankName: 'ACB',
    bankAccountNumber: '11112222',
    bankAccountHolder: 'CORR TEACHER'
  })
  await markTeacherPayoutPaidService({
    payoutId: pPaid.id,
    adminId,
    paymentReference: 'FT-CORR-001'
  })
  const pRej = await requestTeacherPayoutService({
    teacherId,
    amount: 100000n,
    bankName: 'ACB',
    bankAccountNumber: '11112222',
    bankAccountHolder: 'CORR TEACHER'
  })
  await rejectTeacherPayoutService({
    payoutId: pRej.id,
    adminId,
    rejectionReason: 'Bad bank info'
  })

  // Confirm clean baseline first
  const clean = await runCommissionReconciliationService()
  assert.equal(clean.status, 'CONSISTENT')

  // Inject DB-level corruption by temporarily disabling triggers & check constraints
  await prisma.$executeRawUnsafe(`ALTER TABLE "teacher_ledger_entries" DISABLE TRIGGER ALL`)
  await prisma.$executeRawUnsafe(`ALTER TABLE "teacher_ledger_entries" DROP CONSTRAINT IF EXISTS "chk_teacher_ledger_step09_event_shapes"`)
  try {
    // 1. Delete PAYOUT_PAID ledger entry from pPaid
    await prisma.$executeRawUnsafe(`
      DELETE FROM "teacher_ledger_entries"
       WHERE payout_id = '${pPaid.id}'::uuid
         AND entry_type = 'payout_paid'::"teacher_ledger_entry_types"
    `)
    // 2. Delete PAYOUT_RELEASED ledger entry from pRej
    await prisma.$executeRawUnsafe(`
      DELETE FROM "teacher_ledger_entries"
       WHERE payout_id = '${pRej.id}'::uuid
         AND entry_type = 'payout_released'::"teacher_ledger_entry_types"
    `)
    // 3. Tamper reserved_delta on pOpen's PAYOUT_REQUESTED entry
    await prisma.$executeRawUnsafe(`
      UPDATE "teacher_ledger_entries"
         SET reserved_delta = 140000
       WHERE payout_id = '${pOpen.id}'::uuid
         AND entry_type = 'payout_requested'::"teacher_ledger_entry_types"
    `)
  } finally {
    await prisma.$executeRawUnsafe(`ALTER TABLE "teacher_ledger_entries" ENABLE TRIGGER ALL`)
  }

  const corrupted = await runCommissionReconciliationService()
  const codes = new Set(corrupted.anomalies.map((a) => a.code))
  assert.equal(corrupted.automaticRepair, false)
  assert.equal(corrupted.status, 'INCONSISTENT')
  assert(corrupted.discrepancies.affectedPayouts >= 3, `Expected >=3 affectedPayouts, got ${corrupted.discrepancies.affectedPayouts}`)
  assert(BigInt(corrupted.discrepancies.absoluteAmount) > 0n, 'Expected non-zero absolute discrepancy')
  assert(codes.has('MISSING_PAYOUT_PAID_LEDGER'), `Missing MISSING_PAYOUT_PAID_LEDGER in ${[...codes]}`)
  assert(codes.has('MISSING_PAYOUT_RELEASED_LEDGER'), `Missing MISSING_PAYOUT_RELEASED_LEDGER in ${[...codes]}`)
  assert(codes.has('INCORRECT_PAYOUT_REQUESTED_LEDGER'), `Missing INCORRECT_PAYOUT_REQUESTED_LEDGER in ${[...codes]}`)
  assert(codes.has('RESERVED_BALANCE_DRIFT'), `Missing RESERVED_BALANCE_DRIFT in ${[...codes]}`)
  assert(codes.has('PAID_OUT_BALANCE_DRIFT'), `Missing PAID_OUT_BALANCE_DRIFT in ${[...codes]}`)

  // Wallet service MUST refuse to return silently drifted balances
  await expectRejection(
    () => getTeacherWalletBalanceService(teacherId),
    CommissionIntegrityError,
    'wallet rejects payout ledger drift',
    'WALLET_PAYOUT_CONSERVATION_MISMATCH'
  )

  console.log(`PASS [CORRUPTION] Reconciliation detected all payout anomalies (${corrupted.completeness.anomaliesTotal} total, absoluteDrift=${corrupted.discrepancies.absoluteAmount} VND)`)
  console.log('STEP 10.1 CORRUPTION SUMMARY: passed=1, failed=0')
}

// =========================================================================
// MAIN COMPREHENSIVE TEST SUITE
// =========================================================================

async function runMainSuite(): Promise<void> {
  const dbName = await assertIsolatedDb(/^\/tmdemy_step101_test_[a-f0-9]{12}$/)
  console.log(`=== STEP 10.1 PAYOUT SCHEMA, LEDGER EXTENSION & ATOMIC ENGINE SUITE (DB: ${dbName}) ===`)

  let passed = 0
  let failed = 0
  const check = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn()
      passed++
      console.log(`PASS [STEP10.1] ${name}`)
    } catch (err) {
      failed++
      console.error(`FAIL [STEP10.1] ${name}:`, err)
      throw err
    }
  }

  // Seed core users, courses, policy & activation
  const adminId = randomUUID()
  const inactiveAdminId = randomUUID()
  const teacher1Id = randomUUID()
  const teacher2Id = randomUUID()
  const studentId = randomUUID()
  const catId = randomUUID()
  const course1Id = randomUUID()
  const course2Id = randomUUID()

  await prisma.user.createMany({
    data: [
      { id: adminId, username: 'Admin101', email: 'admin@step101.invalid', password: 'x', role: 'ADMIN', status: 'ACTIVE', isVerified: true },
      { id: inactiveAdminId, username: 'InactiveAdmin', email: 'inactive-admin@step101.invalid', password: 'x', role: 'ADMIN', status: 'INACTIVE', isVerified: true },
      { id: teacher1Id, username: 'Teacher1', email: 'teacher1@step101.invalid', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true },
      { id: teacher2Id, username: 'Teacher2', email: 'teacher2@step101.invalid', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true },
      { id: studentId, username: 'Student1', email: 'student1@step101.invalid', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true }
    ]
  })
  await prisma.category.create({ data: { id: catId, name: 'Payout Cat', slug: 'payout-cat', createdById: adminId } })
  await prisma.course.createMany({
    data: [
      { id: course1Id, title: 'Course One', slug: 'course-one-101', price: new Prisma.Decimal('300000'), status: 'APPROVED', type: 'PAID', categoryId: catId, authorId: teacher1Id },
      { id: course2Id, title: 'Course Two', slug: 'course-two-101', price: new Prisma.Decimal('300000'), status: 'APPROVED', type: 'PAID', categoryId: catId, authorId: teacher2Id }
    ]
  })

  // Policy v1: 0-day holding (70/30) so seeded earnings become immediately AVAILABLE
  const { policy: polImm } = await replaceCommissionPolicyService({
    actorUserId: adminId,
    name: 'Payout Test Immediate v1',
    teacherRateBps: 7500,
    platformRateBps: 2500,
    holdingPeriodDays: 0
  })
  await setCommissionActivationStateService({
    actorUserId: adminId,
    enabled: true,
    reason: 'Enable commission for STEP 10.1 payout engine tests'
  })

  const tImm = await getDbAuthoritativeTimestamp()
  // Teacher 1: 400,000 * 75% = 300,000 VND AVAILABLE
  await seedCompletedOrderWithEarning({
    teacherId: teacher1Id,
    studentId,
    courseId: course1Id,
    courseTitle: 'Course One',
    policyId: polImm.id,
    policyVersion: polImm.version,
    teacherRateBps: 7500,
    platformRateBps: 2500,
    holdingPeriodDays: 0,
    grossVnd: 400000n,
    status: 'AVAILABLE',
    recognizedAt: tImm,
    availableAt: tImm,
    releasedAt: tImm
  })
  // Teacher 2: 280,000 * 75% = 210,000 VND AVAILABLE
  await seedCompletedOrderWithEarning({
    teacherId: teacher2Id,
    studentId,
    courseId: course2Id,
    courseTitle: 'Course Two',
    policyId: polImm.id,
    policyVersion: polImm.version,
    teacherRateBps: 7500,
    platformRateBps: 2500,
    holdingPeriodDays: 0,
    grossVnd: 280000n,
    status: 'AVAILABLE',
    recognizedAt: tImm,
    availableAt: tImm,
    releasedAt: tImm
  })

  // Policy v2: 7-day holding (70/30) for mixed PENDING earnings
  const { policy: polHold } = await replaceCommissionPolicyService({
    actorUserId: adminId,
    name: 'Payout Test Holding v2',
    teacherRateBps: 7000,
    platformRateBps: 3000,
    holdingPeriodDays: 7
  })
  const tHold = await getDbAuthoritativeTimestamp()
  // Teacher 1: 100,000 * 70% = 70,000 VND PENDING
  await seedCompletedOrderWithEarning({
    teacherId: teacher1Id,
    studentId,
    courseId: course1Id,
    courseTitle: 'Course One',
    policyId: polHold.id,
    policyVersion: polHold.version,
    teacherRateBps: 7000,
    platformRateBps: 3000,
    holdingPeriodDays: 7,
    grossVnd: 100000n,
    status: 'PENDING',
    recognizedAt: tHold,
    availableAt: new Date(tHold.getTime() + 7 * 86_400_000),
    releasedAt: null
  })
  // Teacher 2: 200,000 * 70% = 140,000 VND PENDING
  await seedCompletedOrderWithEarning({
    teacherId: teacher2Id,
    studentId,
    courseId: course2Id,
    courseTitle: 'Course Two',
    policyId: polHold.id,
    policyVersion: polHold.version,
    teacherRateBps: 7000,
    platformRateBps: 3000,
    holdingPeriodDays: 7,
    grossVnd: 200000n,
    status: 'PENDING',
    recognizedAt: tHold,
    availableAt: new Date(tHold.getTime() + 7 * 86_400_000),
    releasedAt: null
  })

  // -----------------------------------------------------------------------
  // TEST 1: DB Schema, Constraints & Deferred Trigger Enforcement
  // -----------------------------------------------------------------------
  await check('1. DB Schema, CHECK constraints, unique indexes & deferred payout<->ledger triggers enforced', async () => {
    const triggers = await prisma.$queryRaw<Array<{ tgname: string; tgdeferrable: boolean }>>`
      SELECT tgname, tgdeferrable
        FROM pg_trigger
       WHERE NOT tgisinternal
         AND tgrelid = 'teacher_payouts'::regclass
    `
    const tgMap = new Map(triggers.map((t) => [t.tgname, t.tgdeferrable]))
    assert.equal(tgMap.has('trg_teacher_payouts_protect'), true)
    assert.equal(tgMap.has('trg_teacher_payouts_no_truncate'), true)
    assert.equal(tgMap.get('trg_teacher_payouts_require_requested_ledger'), true)
    assert.equal(tgMap.get('trg_teacher_payouts_require_paid_ledger'), true)
    assert.equal(tgMap.get('trg_teacher_payouts_require_released_ledger'), true)

    // 1a. Cannot commit TeacherPayout INSERT without PAYOUT_REQUESTED ledger entry
    await expectRejection(
      () =>
        prisma.$transaction(async (tx) => {
          await tx.$executeRaw`
            INSERT INTO "teacher_payouts"
              (id, code, teacher_id, currency, amount, bank_name, bank_account_number, bank_account_holder, status)
            VALUES
              (${randomUUID()}::uuid, 'PO-TEST-NOLEDGER', ${teacher1Id}::uuid, 'VND', 100000, 'MBBank', '9999', 'TEACHER 1', 'requested'::"teacher_payout_statuses")
          `
        }),
      /without a matching PAYOUT_REQUESTED ledger entry/i,
      'payout insert without ledger entry'
    )

    // 1b. Cannot commit TeacherPayout PAID without payment_reference (CHECK constraint)
    await expectRejection(
      () =>
        prisma.$transaction(async (tx) => {
          const pid = randomUUID()
          await tx.$executeRaw`
            INSERT INTO "teacher_payouts"
              (id, code, teacher_id, currency, amount, bank_name, bank_account_number, bank_account_holder, status, paid_at, paid_by_admin_id)
            VALUES
              (${pid}::uuid, 'PO-TEST-NOREF', ${teacher1Id}::uuid, 'VND', 100000, 'MBBank', '9999', 'TEACHER 1', 'paid'::"teacher_payout_statuses", NOW(), ${adminId}::uuid)
          `
        }),
      /chk_teacher_payout_paid_evidence/i,
      'paid payout without payment_reference'
    )

    // 1c. Cannot insert ledger entry with both earning_id and payout_id null
    await expectRejection(
      () =>
        prisma.$executeRaw`
          INSERT INTO "teacher_ledger_entries"
            (id, teacher_id, earning_id, payout_id, entry_type, currency, pending_delta, available_delta, reserved_delta, paid_out_delta, idempotency_key)
          VALUES
            (${randomUUID()}::uuid, ${teacher1Id}::uuid, NULL, NULL, 'payout_requested'::"teacher_ledger_entry_types", 'VND', 0, -100000, 100000, 0, 'bad-xor-key')
        `,
      /chk_teacher_ledger_reference_xor|chk_teacher_ledger_step09_event_shapes|Payout ledger entry requires payout_id/i,
      'ledger row with neither earning_id nor payout_id'
    )
  })

  // -----------------------------------------------------------------------
  // TEST 2: Concurrent Double-Withdrawal Attack (5 x 200k vs 300k available)
  // -----------------------------------------------------------------------
  let winningPayoutId = ''
  await check('2. Concurrent double-withdrawal attack: 5 x 200,000 VND against 300,000 VND -> strictly 1 succeeds, 4 fail INSUFFICIENT_AVAILABLE_BALANCE', async () => {
    // Validate below-minimum & fractional rejection first
    await expectRejection(
      () =>
        requestTeacherPayoutService({
          teacherId: teacher1Id,
          amount: 50000n,
          bankName: 'Vietcombank',
          bankAccountNumber: '0123456789',
          bankAccountHolder: 'TEACHER ONE'
        }),
      CommissionValidationError,
      'below min payout',
      'PAYOUT_AMOUNT_BELOW_MINIMUM'
    )
    await expectRejection(
      () =>
        requestTeacherPayoutService({
          teacherId: teacher1Id,
          amount: '150000.50',
          bankName: 'Vietcombank',
          bankAccountNumber: '0123456789',
          bankAccountHolder: 'TEACHER ONE'
        }),
      CommissionValidationError,
      'fractional VND payout',
      'FRACTIONAL_VND_NOT_ALLOWED'
    )

    // Launch 5 simultaneous withdrawal requests of 200,000 VND against 300,000 VND availableBalance
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, (_, idx) =>
        requestTeacherPayoutService({
          teacherId: teacher1Id,
          amount: 200000n,
          bankName: 'Vietcombank',
          bankAccountNumber: '0123456789',
          bankAccountHolder: 'TEACHER ONE',
          bankBranch: 'Hanoi',
          teacherNote: `Concurrent attempt #${idx + 1}`
        })
      )
    )

    const fulfilled = results.filter(
      (r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof requestTeacherPayoutService>>> =>
        r.status === 'fulfilled'
    )
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')

    assert.equal(fulfilled.length, 1, `Expected strictly 1 winner, got ${fulfilled.length}`)
    assert.equal(rejected.length, 4, `Expected strictly 4 rejections, got ${rejected.length}`)

    for (const rej of rejected) {
      assert(
        rej.reason instanceof CommissionValidationError,
        `Expected CommissionValidationError, got ${String(rej.reason)}`
      )
      assert.equal(rej.reason.code, 'INSUFFICIENT_AVAILABLE_BALANCE')
    }

    const winner = fulfilled[0].value
    winningPayoutId = winner.id
    assert.equal(winner.status, 'REQUESTED')
    assert.equal(winner.amount, '200000')
    assert(/^PO-\d{8}-[A-Z0-9]{6}$/.test(winner.code), `Unexpected payout code format: ${winner.code}`)

    const wallet = await getTeacherWalletBalanceService(teacher1Id)
    assert.equal(wallet.pendingBalance, '70000')
    assert.equal(wallet.availableBalance, '100000')
    assert.equal(wallet.reservedBalance, '200000')
    assert.equal(wallet.paidOutBalance, '0')
    assert.equal(wallet.lifetimeRecognizedEarnings, '370000')
    assert.equal(wallet.outstandingLiability, '370000')

    // Verify immutable bank snapshot cannot be altered via raw SQL UPDATE/DELETE
    await expectRejection(
      () =>
        prisma.$executeRaw`
          UPDATE "teacher_payouts" SET bank_account_number = 'HACKED' WHERE id = ${winningPayoutId}::uuid
        `,
      /Immutable TeacherPayout snapshot columns cannot be modified/i,
      'immutable bank snapshot protection'
    )
    await expectRejection(
      () => prisma.$executeRaw`DELETE FROM "teacher_payouts" WHERE id = ${winningPayoutId}::uuid`,
      /teacher_payouts records cannot be deleted/i,
      'delete payout protection'
    )
  })

  // -----------------------------------------------------------------------
  // TEST 3: Lifecycle 1 — REQUESTED -> CANCELED (Returns Funds to Available)
  // -----------------------------------------------------------------------
  await check('3. Lifecycle REQUESTED -> CANCELED returns reserved funds to availableBalance & blocks cross-teacher / duplicate cancel', async () => {
    // Teacher 2 cannot cancel Teacher 1's payout
    await expectRejection(
      () => cancelTeacherPayoutService({ payoutId: winningPayoutId, teacherId: teacher2Id }),
      CommissionForbiddenError,
      'cross-teacher cancel',
      'PAYOUT_ACCESS_FORBIDDEN'
    )

    const canceled = await cancelTeacherPayoutService({
      payoutId: winningPayoutId,
      teacherId: teacher1Id
    })
    assert.equal(canceled.status, 'CANCELED')
    assert(canceled.canceledAt instanceof Date)

    const wallet = await getTeacherWalletBalanceService(teacher1Id)
    assert.equal(wallet.availableBalance, '300000')
    assert.equal(wallet.reservedBalance, '0')
    assert.equal(wallet.paidOutBalance, '0')

    // Re-canceling terminal CANCELED payout -> 409
    await expectRejection(
      () => cancelTeacherPayoutService({ payoutId: winningPayoutId, teacherId: teacher1Id }),
      CommissionConflictError,
      'duplicate cancel',
      'PAYOUT_CANNOT_BE_CANCELED'
    )

    // Verify ledger entries for this payout
    const ledger = await queryTeacherLedgerEntriesService({ teacherId: teacher1Id, payoutId: winningPayoutId })
    assert.equal(ledger.pagination.total, 2)
    const types = new Set(ledger.items.map((l) => l.entryType))
    assert(types.has('PAYOUT_REQUESTED'))
    assert(types.has('PAYOUT_RELEASED'))
    const rel = ledger.items.find((l) => l.entryType === 'PAYOUT_RELEASED')!
    assert.equal(rel.availableDelta, '200000')
    assert.equal(rel.reservedDelta, '-200000')
    assert.equal(rel.idempotencyKey, buildPayoutLedgerIdempotencyKey(winningPayoutId, 'released'))
  })

  // -----------------------------------------------------------------------
  // TEST 4: Lifecycle 2 — REQUESTED -> APPROVED -> REJECTED (Blocks teacher cancel once approved)
  // -----------------------------------------------------------------------
  await check('4. Lifecycle REQUESTED -> APPROVED -> REJECTED blocks cancel on APPROVED and restores availableBalance on reject', async () => {
    const req = await requestTeacherPayoutService({
      teacherId: teacher1Id,
      amount: 150000n,
      bankName: 'Techcombank',
      bankAccountNumber: '1900112233',
      bankAccountHolder: 'TEACHER ONE'
    })

    const approved = await approveTeacherPayoutService({
      payoutId: req.id,
      adminId,
      adminNote: 'Verified bank details'
    })
    assert.equal(approved.status, 'APPROVED')
    assert.equal(approved.reviewedByAdminId, adminId)

    // Teacher CANNOT cancel once APPROVED
    await expectRejection(
      () => cancelTeacherPayoutService({ payoutId: req.id, teacherId: teacher1Id }),
      CommissionConflictError,
      'cancel approved payout blocked',
      'PAYOUT_CANNOT_BE_CANCELED'
    )

    // Empty rejectionReason blocked
    await expectRejection(
      () => rejectTeacherPayoutService({ payoutId: req.id, adminId, rejectionReason: '   ' }),
      CommissionValidationError,
      'blank rejection reason'
    )

    // Inactive admin blocked
    await expectRejection(
      () => rejectTeacherPayoutService({ payoutId: req.id, adminId: inactiveAdminId, rejectionReason: 'Valid reason' }),
      CommissionForbiddenError,
      'inactive admin reject',
      'ADMIN_PAYOUT_FORBIDDEN'
    )

    const rejected = await rejectTeacherPayoutService({
      payoutId: req.id,
      adminId,
      rejectionReason: 'Account holder mismatch with bank KYC',
      adminNote: 'Ask teacher to re-submit'
    })
    assert.equal(rejected.status, 'REJECTED')
    assert.equal(rejected.rejectionReason, 'Account holder mismatch with bank KYC')
    assert(rejected.reviewedAt instanceof Date)

    const wallet = await getTeacherWalletBalanceService(teacher1Id)
    assert.equal(wallet.availableBalance, '300000')
    assert.equal(wallet.reservedBalance, '0')
    assert.equal(wallet.paidOutBalance, '0')
  })

  // -----------------------------------------------------------------------
  // TEST 5: Lifecycle 3 — REQUESTED -> PAID + External Bank Reference + Duplicate 409 Guard
  // -----------------------------------------------------------------------
  await check('5. Lifecycle REQUESTED -> PAID moves reserved -> paidOut, enforces mandatory unique paymentReference (409 on duplicate)', async () => {
    // Request 2 concurrent-safe payouts within 300k available: 180k + 120k = 300k
    const p1 = await requestTeacherPayoutService({
      teacherId: teacher1Id,
      amount: 180000n,
      bankName: 'MBBank',
      bankAccountNumber: '0988776655',
      bankAccountHolder: 'TEACHER ONE'
    })
    const p2 = await requestTeacherPayoutService({
      teacherId: teacher1Id,
      amount: 120000n,
      bankName: 'MBBank',
      bankAccountNumber: '0988776655',
      bankAccountHolder: 'TEACHER ONE'
    })

    // Missing paymentReference rejected
    await expectRejection(
      () => markTeacherPayoutPaidService({ payoutId: p1.id, adminId, paymentReference: '   ' }),
      CommissionValidationError,
      'blank paymentReference',
      'PAYMENT_REFERENCE_REQUIRED'
    )

    // Non-admin actor rejected
    await expectRejection(
      () => markTeacherPayoutPaidService({ payoutId: p1.id, adminId: teacher1Id, paymentReference: 'FT-UNAUTH-1' }),
      CommissionForbiddenError,
      'teacher cannot mark own payout paid',
      'ADMIN_PAYOUT_FORBIDDEN'
    )

    // Settle p1 (180k) as PAID
    const paid1 = await markTeacherPayoutPaidService({
      payoutId: p1.id,
      adminId,
      paymentReference: 'FT26325000123456',
      paymentProofUrl: 'https://cdn.tmdemy.vn/receipts/ft26325000123456.png',
      adminNote: 'Transferred via MBBank corporate portal'
    })
    assert.equal(paid1.status, 'PAID')
    assert.equal(paid1.paymentReference, 'FT26325000123456')
    assert.equal(paid1.paidByAdminId, adminId)
    assert(paid1.paidAt instanceof Date)

    // Verify duplicate paymentReference (exact & case/whitespace variant) rejected with 409
    await expectRejection(
      () =>
        markTeacherPayoutPaidService({
          payoutId: p2.id,
          adminId,
          paymentReference: 'FT26325000123456'
        }),
      CommissionConflictError,
      'exact duplicate paymentReference',
      'DUPLICATE_PAYMENT_REFERENCE'
    )
    await expectRejection(
      () =>
        markTeacherPayoutPaidService({
          payoutId: p2.id,
          adminId,
          paymentReference: '  ft26325000123456  '
        }),
      CommissionConflictError,
      'case/whitespace duplicate paymentReference',
      'DUPLICATE_PAYMENT_REFERENCE'
    )

    // Terminal PAID payout cannot be paid again or rejected
    await expectRejection(
      () =>
        markTeacherPayoutPaidService({
          payoutId: p1.id,
          adminId,
          paymentReference: 'FT-OTHER-999'
        }),
      CommissionConflictError,
      'double mark paid',
      'PAYOUT_CANNOT_BE_MARKED_PAID'
    )
    await expectRejection(
      () => rejectTeacherPayoutService({ payoutId: p1.id, adminId, rejectionReason: 'Too late' }),
      CommissionConflictError,
      'reject already paid',
      'PAYOUT_CANNOT_BE_REJECTED'
    )

    const w1 = await getTeacherWalletBalanceService(teacher1Id)
    assert.equal(w1.pendingBalance, '70000')
    assert.equal(w1.availableBalance, '0')
    assert.equal(w1.reservedBalance, '120000')
    assert.equal(w1.paidOutBalance, '180000')
    assert.equal(w1.lifetimeRecognizedEarnings, '370000')
    assert.equal(w1.outstandingLiability, '190000') // 70k pending + 0 avail + 120k reserved

    const p1Ledger = await queryTeacherLedgerEntriesService({ teacherId: teacher1Id, payoutId: p1.id })
    const paidEntry = p1Ledger.items.find((l) => l.entryType === 'PAYOUT_PAID')!
    assert.equal(paidEntry.reservedDelta, '-180000')
    assert.equal(paidEntry.paidOutDelta, '180000')
    assert.equal(paidEntry.idempotencyKey, buildPayoutLedgerIdempotencyKey(p1.id, 'paid'))
  })

  // -----------------------------------------------------------------------
  // TEST 6: INACTIVE Teacher Payout Request Blocked (403) While Earnings Remain Intact
  // -----------------------------------------------------------------------
  await check('6. INACTIVE teacher payout request blocked (403) while existing earnings & wallet balances stay intact', async () => {
    await prisma.user.update({
      where: { id: teacher2Id },
      data: { status: 'INACTIVE' }
    })

    await expectRejection(
      () =>
        requestTeacherPayoutService({
          teacherId: teacher2Id,
          amount: 100000n,
          bankName: 'BIDV',
          bankAccountNumber: '44556677',
          bankAccountHolder: 'TEACHER TWO'
        }),
      CommissionForbiddenError,
      'inactive teacher payout blocked',
      'TEACHER_PAYOUT_FORBIDDEN'
    )

    // Existing earnings & read-only wallet remain 100% intact
    const w2 = await getTeacherWalletBalanceService(teacher2Id)
    assert.equal(w2.pendingBalance, '140000')
    assert.equal(w2.availableBalance, '210000')
    assert.equal(w2.reservedBalance, '0')
    assert.equal(w2.paidOutBalance, '0')
    assert.equal(w2.lifetimeRecognizedEarnings, '350000')
    assert.equal(w2.outstandingLiability, '350000')
  })

  // -----------------------------------------------------------------------
  // TEST 7: Mixed PENDING/AVAILABLE/RESERVED/PAID_OUT Reconciliation & Platform Liabilities
  // -----------------------------------------------------------------------
  await check('7. Platform liabilities & Reconciliation CONSISTENT across mixed PENDING, AVAILABLE, RESERVED, PAID_OUT balances', async () => {
    const plat = await getPlatformTeacherLiabilitiesService()
    // Teacher 1 (370k: 70k pend, 0 avail, 120k res, 180k paidOut) + Teacher 2 (350k: 140k pend, 210k avail, 0 res, 0 paidOut)
    assert.equal(plat.pendingBalance, '210000')
    assert.equal(plat.availableBalance, '210000')
    assert.equal(plat.reservedBalance, '120000')
    assert.equal(plat.paidOutBalance, '180000')
    assert.equal(plat.lifetimeRecognizedEarnings, '720000')
    assert.equal(plat.outstandingLiability, '540000') // 210k + 210k + 120k

    const recon = await runCommissionReconciliationService()
    assert.equal(recon.automaticRepair, false)
    assert.equal(recon.status, 'CONSISTENT', `Unexpected anomalies: ${JSON.stringify(recon.anomalies)}`)
    assert.equal(recon.completeness.complete, true)
    assert.equal(recon.completeness.anomaliesTotal, 0)
    assert.equal(recon.completeness.scannedPayouts, 4) // 1 CANCELED, 1 REJECTED, 1 PAID, 1 REQUESTED
    assert.equal(recon.completeness.totalPayoutsInScope, 4)
    assert.equal(recon.discrepancies.signedAmount, '0')
    assert.equal(recon.discrepancies.absoluteAmount, '0')
    assert.equal(recon.discrepancies.affectedPayouts, 0)
    assert.equal(recon.totals.pendingLiability, '210000')
    assert.equal(recon.totals.availableLiability, '210000')
    assert.equal(recon.totals.reservedLiability, '120000')
    assert.equal(recon.totals.paidOutTotal, '180000')
    assert.equal(recon.totals.outstandingLiability, '540000')

    // Ensure holding-period release still works seamlessly alongside active payouts
    const pendingEarning = await prisma.teacherEarning.findFirstOrThrow({
      where: { teacherId: teacher1Id, status: 'PENDING' }
    })
    await prisma.$executeRawUnsafe(`ALTER TABLE "teacher_earnings" DISABLE TRIGGER trg_teacher_earnings_protect_snapshot`)
    try {
      await prisma.$executeRaw`
        UPDATE "teacher_earnings"
           SET available_at = recognized_at + INTERVAL '1 millisecond'
         WHERE id = ${pendingEarning.id}::uuid
      `
    } finally {
      await prisma.$executeRawUnsafe(`ALTER TABLE "teacher_earnings" ENABLE TRIGGER trg_teacher_earnings_protect_snapshot`)
    }
    const relRes = await releaseTeacherEarningService(pendingEarning.id)
    assert.equal(relRes.status, 'RELEASED')

    const reconPostRelease = await runCommissionReconciliationService()
    assert.equal(reconPostRelease.status, 'CONSISTENT')
    assert.equal(reconPostRelease.totals.pendingLiability, '140000')
    assert.equal(reconPostRelease.totals.availableLiability, '280000')
    assert.equal(reconPostRelease.totals.reservedLiability, '120000')
    assert.equal(reconPostRelease.totals.paidOutTotal, '180000')
  })

  console.log('\n====================================================================')
  console.log('STEP 10.1 PAYOUT ENGINE TEST SUMMARY')
  console.log(`  TOTAL PASSED: ${passed}`)
  console.log(`  TOTAL FAILED: ${failed}`)
  console.log('====================================================================')
  assert.equal(failed, 0)
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  try {
    if (args[0] === '--seed-v20') {
      assert(args[1], '--seed-v20 requires snapshot file path')
      await runSeedV20(args[1])
    } else if (args[0] === '--verify-v21') {
      assert(args[1], '--verify-v21 requires snapshot file path')
      await runVerifyV21(args[1])
    } else if (args[0] === '--corruption-mode') {
      await runCorruptionMode()
    } else {
      await runMainSuite()
    }
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error('STEP 10.1 test suite FAILED:', err)
  process.exitCode = 1
})
