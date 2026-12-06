import 'dotenv/config'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { prisma } from '~/config/prisma'
import { bootstrapInitialCommissionPolicyService } from '~/services/commissionBootstrap.service'
import { setCommissionActivationStateService } from '~/services/commissionConfig.service'
import { getPlatformTeacherLiabilitiesService, getTeacherWalletBalanceService } from '~/services/teacherWallet.service'
import { createCommissionReleaseWorker } from '~/services/commissionReleaseWorker.service'
import { runCommissionReconciliationService } from '~/services/commissionReconciliation.service'
import { getDbAuthoritativeTimestamp } from '~/repositories/commission.repository'

/**
 * TMDEMY — STEP 09.3 ISOLATED 10,000-EARNING PERFORMANCE & EXPLAIN BENCHMARK (Section 26)
 *
 * Strictly verifies `SELECT current_database()` begins with `tmdemy_step093_perf_`.
 * Seeds 10,000 TeacherEarnings + 15,000 TeacherLedgerEntries across 50 Teachers,
 * runs ANALYZE, captures actual EXPLAIN (ANALYZE, BUFFERS) plans, and measures
 * real local timings without inventing synthetic percentiles.
 */

const DAY_MS = 86_400_000
const TEACHER_COUNT = 50
const TOTAL_EARNINGS = 10_000
const RELEASED_COUNT = 5_000
const DUE_PENDING_COUNT = 500

async function main(): Promise<void> {
  const dbRows = await prisma.$queryRaw<Array<{ db: string; ver: string }>>`
    SELECT current_database() AS db, version() AS ver
  `
  const dbName = dbRows[0]?.db ?? ''
  assert(
    dbName.startsWith('tmdemy_step093_perf_') && dbName !== 'tmdemy',
    `REFUSING TO RUN PERF BENCHMARK ON "${dbName}"`
  )

  console.log(`=== STEP 09.3 ISOLATED 10,000-EARNING PERFORMANCE BENCHMARK ===`)
  console.log(`Database:   ${dbName}`)
  console.log(`PostgreSQL: ${dbRows[0].ver}`)

  const adminId = randomUUID()
  const buyerId = randomUUID()
  const categoryId = randomUUID()
  const teacherIds = Array.from({ length: TEACHER_COUNT }, () => randomUUID())
  const courseIds = Array.from({ length: TEACHER_COUNT }, () => randomUUID())

  await prisma.user.createMany({
    data: [
      { id: adminId, email: `admin-perf@s093.invalid`, username: 'PerfAdmin', password: 'x', role: 'ADMIN', status: 'ACTIVE', isVerified: true },
      { id: buyerId, email: `buyer-perf@s093.invalid`, username: 'PerfBuyer', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true },
      ...teacherIds.map((id, i) => ({
        id,
        email: `tperf-${i}@s093.invalid`,
        username: `PerfTeacher_${i}`,
        password: 'x',
        role: 'TEACHER' as const,
        status: 'ACTIVE' as const,
        isVerified: true
      }))
    ]
  })
  await prisma.category.create({ data: { id: categoryId, name: 'PerfCat', slug: 'perf-cat' } })
  await prisma.course.createMany({
    data: courseIds.map((id, i) => ({
      id,
      title: `Perf Course ${i}`,
      slug: `perf-course-${i}`,
      price: 100000,
      status: 'APPROVED',
      categoryId,
      authorId: teacherIds[i]
    }))
  })

  const startAt = new Date(Date.now() - 40 * DAY_MS)
  const v1 = await bootstrapInitialCommissionPolicyService({ actorUserId: adminId, effectiveFrom: startAt })
  await setCommissionActivationStateService({
    actorUserId: adminId,
    enabled: true,
    reason: 'Perf benchmark activation',
    effectiveFrom: startAt
  })

  // Bulk-seed 10,000 valid Orders, PaymentTransactions, TeacherEarnings & 15,000 TeacherLedgerEntries
  // inside ONE SQL transaction so Migration #19/#20 deferred triggers validate every single row cleanly!
  const seedT0 = performance.now()
  await prisma.$transaction(
    async (tx) => {
      // Materialize 10,000 rows into a transaction-local TEMP table so each sequential INSERT
      // sees the previous table's rows through all PostgreSQL BEFORE INSERT integrity triggers!
      await tx.$executeRaw`
        CREATE TEMP TABLE _perf_seed ON COMMIT DROP AS
        SELECT g AS n,
               gen_random_uuid() AS order_id,
               gen_random_uuid() AS pt_id,
               gen_random_uuid() AS earning_id,
               (${teacherIds}::uuid[])[((g - 1) % ${TEACHER_COUNT}) + 1] AS teacher_id,
               (${courseIds}::uuid[])[((g - 1) % ${TEACHER_COUNT}) + 1] AS course_id,
               CASE
                 WHEN g <= ${RELEASED_COUNT} THEN (NOW() - INTERVAL '15 days' + (g * INTERVAL '1 second'))
                 WHEN g <= ${RELEASED_COUNT + DUE_PENDING_COUNT} THEN (NOW() - INTERVAL '8 days' + (g * INTERVAL '1 second'))
                 ELSE (NOW() - INTERVAL '2 days' + (g * INTERVAL '1 second'))
               END AS rec_at
          FROM generate_series(1, ${TOTAL_EARNINGS}) AS g
      `
      await tx.$executeRaw`
        INSERT INTO "orders" (id, code, user_id, course_id, amount, discount, total, status, payment_method, payment_code, paid_at, created_at, updated_at)
        SELECT order_id, 'PERF-' || n, ${buyerId}::uuid, course_id, 100000, 0, 100000,
               'completed'::"EOrderStatus", 'sepay_bank_transfer'::"payment_methods", 'DHPERF' || n,
               rec_at, rec_at, rec_at
          FROM _perf_seed
      `
      await tx.$executeRaw`
        INSERT INTO "payment_transactions" (id, sepay_transaction_id, order_id, gateway, account_number, transfer_type, transfer_amount, content, status, raw_payload, processed_at, created_at)
        SELECT pt_id, (9500000000::bigint + n), order_id, 'MBBank', '0123456789', 'in', 100000,
               'Perf ' || n, 'success'::"payment_transaction_statuses", '{"perf":true}'::jsonb, rec_at, rec_at
          FROM _perf_seed
      `
      await tx.$executeRaw`
        INSERT INTO "teacher_earnings" (
          id, order_id, payment_transaction_id, teacher_id, course_id, original_course_id,
          course_title_snapshot, commission_policy_id, commission_policy_version, holding_period_days_snapshot,
          completion_source, payment_method_snapshot, currency,
          gross_amount, discount_amount, commission_base, teacher_rate_bps, platform_rate_bps,
          teacher_amount, platform_amount, status, recognized_at, available_at, released_at, created_at, updated_at
        )
        SELECT earning_id, order_id, pt_id, teacher_id, course_id, course_id,
               'Perf Course', ${v1.policy.id}::uuid, 1, 7,
               'sepay_webhook'::"commission_completion_sources", 'sepay_bank_transfer'::"payment_methods", 'VND',
               100000, 0, 100000, 7000, 3000, 70000, 30000,
               'pending'::"teacher_earning_statuses",
               rec_at, rec_at + INTERVAL '7 days', NULL,
               rec_at, rec_at
          FROM _perf_seed
      `
      await tx.$executeRaw`
        INSERT INTO "teacher_ledger_entries" (
          id, teacher_id, earning_id, entry_type, currency,
          pending_delta, available_delta, reserved_delta, paid_out_delta,
          idempotency_key, reason, created_at
        )
        SELECT gen_random_uuid(), teacher_id, id, 'earning_recognized'::"teacher_ledger_entry_types", 'VND',
               70000, 0, 0, 0,
               'earning:' || id::text || ':recognized', 'Perf seed', recognized_at
          FROM "teacher_earnings"
      `
      await tx.$executeRaw`
        UPDATE "teacher_earnings" te
           SET status = 'available'::"teacher_earning_statuses",
               released_at = te.available_at + INTERVAL '30 seconds',
               updated_at = NOW()
          FROM _perf_seed ps
         WHERE te.id = ps.earning_id
           AND ps.n <= ${RELEASED_COUNT}
      `
      await tx.$executeRaw`
        INSERT INTO "teacher_ledger_entries" (
          id, teacher_id, earning_id, entry_type, currency,
          pending_delta, available_delta, reserved_delta, paid_out_delta,
          idempotency_key, reason, created_at
        )
        SELECT gen_random_uuid(), teacher_id, id, 'earning_released'::"teacher_ledger_entry_types", 'VND',
               -70000, 70000, 0, 0,
               'earning:' || id::text || ':released', 'Perf seed release', released_at
          FROM "teacher_earnings"
         WHERE status = 'available'::"teacher_earning_statuses"
      `
    },
    { timeout: 60000 }
  )
  await prisma.$executeRawUnsafe(`ANALYZE "teacher_earnings"`)
  await prisma.$executeRawUnsafe(`ANALYZE "teacher_ledger_entries"`)
  console.log(`Seeded ${TOTAL_EARNINGS} earnings + ${TOTAL_EARNINGS + RELEASED_COUNT} ledger entries across ${TEACHER_COUNT} teachers in ${(performance.now() - seedT0).toFixed(1)}ms`)

  // Verify exact counts
  const [eCnt, lCnt] = await Promise.all([prisma.teacherEarning.count(), prisma.teacherLedgerEntry.count()])
  assert.equal(eCnt, TOTAL_EARNINGS)
  assert.equal(lCnt, TOTAL_EARNINGS + RELEASED_COUNT)

  const explain = async (label: string, sql: string) => {
    console.log(`\n--- EXPLAIN (ANALYZE, BUFFERS): ${label} ---`)
    const rows = await prisma.$queryRawUnsafe<Array<{ 'QUERY PLAN': string }>>(`EXPLAIN (ANALYZE, BUFFERS) ${sql}`)
    for (const r of rows) console.log(r['QUERY PLAN'])
  }

  const targetTeacher = teacherIds[0]
  const dbNow = await getDbAuthoritativeTimestamp()

  await explain(
    'Single-Teacher Wallet Ledger Aggregation',
    `SELECT COALESCE(SUM(pending_delta),0)::text, COALESCE(SUM(available_delta),0)::text, COALESCE(SUM(reserved_delta),0)::text, COALESCE(SUM(paid_out_delta),0)::text, COUNT(*)::bigint FROM "teacher_ledger_entries" WHERE teacher_id = '${targetTeacher}'::uuid`
  )
  await explain(
    'Platform-Wide Ledger Liability Aggregation',
    `SELECT COALESCE(SUM(pending_delta),0)::text, COALESCE(SUM(available_delta),0)::text, COALESCE(SUM(reserved_delta),0)::text, COALESCE(SUM(paid_out_delta),0)::text, COUNT(*)::bigint FROM "teacher_ledger_entries"`
  )
  await explain(
    'Due Pending Earning Candidate Lookup (LIMIT 50)',
    `SELECT id::text, available_at FROM "teacher_earnings" WHERE status = 'pending'::"teacher_earning_statuses" AND teacher_amount > 0 AND available_at <= '${dbNow.toISOString()}' ORDER BY available_at ASC, id ASC LIMIT 50`
  )

  // Real service timings
  const wT0 = performance.now()
  const w0 = await getTeacherWalletBalanceService(targetTeacher)
  const wMs = performance.now() - wT0
  assert.equal(BigInt(w0.pendingBalance) + BigInt(w0.availableBalance), BigInt(w0.lifetimeRecognizedEarnings))

  const pT0 = performance.now()
  const plat = await getPlatformTeacherLiabilitiesService()
  const pMs = performance.now() - pT0
  assert.equal(plat.lifetimeRecognizedEarnings, '700000000') // 10,000 * 70,000 VND = 700,000,000 VND!

  // Batch release sweep (batchSize = 50, concurrency = 4)
  const worker = createCommissionReleaseWorker({
    enabled: true,
    pollIntervalMs: 60000,
    batchSize: 50,
    concurrency: 4,
    failureCooldownMs: 300000,
    overdueAlertThresholdMs: 300000
  })
  const bT0 = performance.now()
  const sweep = await worker.runSweepOnce()
  const bMs = performance.now() - bT0
  assert.equal(sweep?.releasedCount, 50)

  // Bounded reconciliation (10,000 full scan)
  const rT0 = performance.now()
  const recon = await runCommissionReconciliationService({ orderLimit: 10_000, earningLimit: 10_000, maxAnomalies: 200 })
  const rMs = performance.now() - rT0
  assert.equal(recon.completeness.complete, true)
  assert.equal(recon.discrepancies.signedAmount, '0')
  assert.equal(recon.discrepancies.absoluteAmount, '0')

  console.log('\n=== MEASURED LOCAL TIMINGS (10,000 Earnings / 15,000+ Ledger Entries / 50 Teachers) ===')
  console.log(`  Single-Teacher Wallet Service:    ${wMs.toFixed(2)} ms`)
  console.log(`  Platform Liabilities Service:     ${pMs.toFixed(2)} ms`)
  console.log(`  Batch Release Sweep (50 rows):    ${bMs.toFixed(2)} ms`)
  console.log(`  Full 10,000-Row Reconciliation:   ${rMs.toFixed(2)} ms`)
  console.log('PERF_BENCHMARK_PASSED=1')
}

main()
  .catch((err) => {
    console.error('STEP 09.3 perf benchmark FAILED:', err)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
