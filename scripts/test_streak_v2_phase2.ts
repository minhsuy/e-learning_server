/**
 * TMDEMY — STREAK V2 PHASE 2 ISOLATED VERIFICATION SUITE
 *
 * Self-isolating test runner:
 * - Provisions an ephemeral PostgreSQL database `tmdemy_streak_p2_test_<hex>`
 * - Applies all Prisma migrations via `npx prisma migrate deploy`
 * - Zero writes / mutations to local `tmdemy` database
 * - Drops the ephemeral database in `finally`
 *
 * Verifies all Phase 2 deliverables:
 *   1. Same-day multi-activity aggregation (lessonCount, quizCount, codingCount, activityCount, xpAwarded)
 *      + monotonic firstActivityAt / lastActivityAt + concurrent deadlock-free lock ordering
 *   2. Out-of-order `diffInDays < 0` event preserving `streakDayNumber` & monotonic timestamps
 *   3. Current week (`T2..CN`) `weeklyActivity` status resolution (`COMPLETED`, `FROZEN`, `TODAY_PENDING`, `MISSED`, `FUTURE`)
 *   4. Milestone progression across `[3, 7, 14, 30, 60, 100]` (including `>= 100` edge case)
 *   5. Live HTTP tests for `GET /api/users/me/streak` and `GET /api/users/me/streak/calendar?days=30`
 *      (`401` unauthenticated, `400` invalid `days=3` / `days=120` / `days=abc`, `200` + `Cache-Control: private, no-store`)
 *   6. Idempotent historical backfill on `daily-streak:{userId}:{YYYY-MM-DD}` without overwriting live logs
 */

import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import crypto from 'node:crypto'
import dotenv from 'dotenv'
import { PrismaClient } from '@prisma/client'

dotenv.config()

const IS_WORKER = process.env.STREAK_P2_TEST_WORKER === '1'

function buildDbUrlWithName(rawUrl: string, dbName: string): string {
  const parsed = new URL(rawUrl)
  parsed.pathname = `/${dbName}`
  return parsed.toString()
}

async function runParentOrchestrator(): Promise<void> {
  const baseUrl = process.env.DATABASE_URL
  if (!baseUrl) {
    throw new Error('DATABASE_URL is not configured in .env')
  }

  const tempDbName = `tmdemy_streak_p2_test_${crypto.randomBytes(4).toString('hex')}`
  const adminUrl = buildDbUrlWithName(baseUrl, 'postgres')
  const testDbUrl = buildDbUrlWithName(baseUrl, tempDbName)

  const adminClient = new PrismaClient({ datasources: { db: { url: adminUrl } } })
  console.log(`[STREAK-P2 Suite] Provisioning isolated ephemeral DB: ${tempDbName}`)

  await adminClient.$executeRawUnsafe(`CREATE DATABASE "${tempDbName}"`)

  try {
    console.log(`[STREAK-P2 Suite] Running prisma migrate deploy on ${tempDbName}...`)
    execSync('npx prisma migrate deploy', {
      env: { ...process.env, DATABASE_URL: testDbUrl },
      stdio: 'pipe'
    })

    console.log(`[STREAK-P2 Suite] Launching isolated test worker...`)
    execSync(`npx tsx scripts/test_streak_v2_phase2.ts`, {
      env: {
        ...process.env,
        DATABASE_URL: testDbUrl,
        STREAK_P2_TEST_WORKER: '1',
        JWT_SECRECT_ACCESS_TOKEN: process.env.JWT_SECRECT_ACCESS_TOKEN || 'test-streak-p2-secret',
        URL_CLIENT: 'https://tmdemy.test'
      },
      stdio: 'inherit'
    })
  } finally {
    console.log(`[STREAK-P2 Suite] Dropping ephemeral DB: ${tempDbName}`)
    await adminClient.$executeRawUnsafe(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${tempDbName}' AND pid <> pg_backend_pid()`
    )
    await adminClient.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${tempDbName}"`)
    await adminClient.$disconnect()
  }
}

async function runWorkerTests(): Promise<void> {
  const http = await import('node:http')
  const jwt = (await import('jsonwebtoken')).default
  const { CourseStatus, StreakDayStatus, UserRole, UserStatus, XPTransactionType } = await import('@prisma/client')
  const { prisma } = await import('../src/config/prisma')
  const { createApp } = await import('../src/app')
  const {
    computeStreakMilestones,
    getHoChiMinhDateString,
    getUserStreakCalendarService,
    getUserStreakService,
    recordMeaningfulLearningActivity,
    shiftYmd
  } = await import('../src/services/streak.service')
  const { backfillDailyStreakLogs } = await import('./backfill_daily_streak_logs')

  let passed = 0
  let failed = 0

  async function test(name: string, fn: () => Promise<void> | void) {
    try {
      await fn()
      passed++
      console.log(`  PASS  ${name}`)
    } catch (err: unknown) {
      failed++
      const msg = err instanceof Error ? err.stack || err.message : String(err)
      console.error(`  FAIL  ${name}\n        ${msg}`)
    }
  }

  async function createTestUser(opts: {
    name: string
    currentStreak?: number
    longestStreak?: number
    lastActivityAt?: Date | null
    xpTotal?: number
  }) {
    const id = crypto.randomUUID()
    const slug = `${opts.name.toLowerCase().replace(/\s+/g, '_')}_${id.slice(0, 8)}`
    return prisma.user.create({
      data: {
        id,
        username: slug,
        email: `${slug}@tmdemy.test`,
        password: 'hashed-password-test',
        role: UserRole.USER,
        status: UserStatus.ACTIVE,
        isVerified: true,
        currentStreak: opts.currentStreak ?? 0,
        longestStreak: opts.longestStreak ?? 0,
        lastActivityAt: opts.lastActivityAt ?? null,
        xpTotal: opts.xpTotal ?? 0
      }
    })
  }

  async function createTestCourse(authorId: string, slugSuffix: string) {
    const category = await prisma.category.create({
      data: {
        name: `Cat ${slugSuffix}`,
        slug: `cat-${slugSuffix}-${crypto.randomBytes(3).toString('hex')}`,
        description: `Description ${slugSuffix}`
      }
    })
    return prisma.course.create({
      data: {
        title: `Course ${slugSuffix}`,
        slug: `course-${slugSuffix}-${crypto.randomBytes(3).toString('hex')}`,
        description: `Course ${slugSuffix}`,
        image: 'https://tmdemy.test/course.png',
        price: 0,
        status: CourseStatus.APPROVED,
        isDestroyed: false,
        categoryId: category.id,
        authorId
      }
    })
  }

  async function httpJson(
    baseUrl: string,
    path: string,
    token?: string
  ): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Record<string, unknown> }> {
    const res = await fetch(`${baseUrl}${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined
    })
    const body = (await res.json()) as Record<string, unknown>
    const headers: http.IncomingHttpHeaders = {}
    res.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v
    })
    return { status: res.status, headers, body }
  }

  // =========================================================================
  // 1. SAME-DAY MULTI-ACTIVITY AGGREGATION & MONOTONIC TIMESTAMPS
  // =========================================================================
  console.log('\n[1] Same-Day Multi-Activity Aggregation & Lock-Ordered Concurrency')

  await test('1.1: Lesson + Quiz + Coding on same day aggregates counts, XP=20, monotonic first/last timestamps', async () => {
    const user = await createTestUser({ name: 'Multi Activity Learner' })
    const course = await createTestCourse(user.id, 'multi-act')

    const ts1400 = new Date('2026-11-25T14:00:00+07:00')
    const ts1100 = new Date('2026-11-25T11:00:00+07:00') // earlier same day -> should become firstActivityAt
    const ts1930 = new Date('2026-11-25T19:30:00+07:00') // later same day -> should become lastActivityAt

    const r1 = await recordMeaningfulLearningActivity({
      userId: user.id,
      courseId: course.id,
      activityType: 'LESSON_COMPLETED',
      activityDate: ts1400
    })
    assert.equal(r1.streak.dailyXpAwarded, 20)
    assert.equal(r1.streak.currentStreak, 1)

    const r2 = await recordMeaningfulLearningActivity({
      userId: user.id,
      courseId: course.id,
      activityType: 'QUIZ_COMPLETED',
      activityDate: ts1100
    })
    assert.equal(r2.streak.dailyXpAwarded, 0)

    const r3 = await recordMeaningfulLearningActivity({
      userId: user.id,
      courseId: course.id,
      activityType: 'CODING_EXERCISE_COMPLETED',
      activityDate: ts1930
    })
    assert.equal(r3.streak.dailyXpAwarded, 0)

    const log = await prisma.userDailyStreakLog.findUnique({
      where: { userId_activityDate: { userId: user.id, activityDate: '2026-11-25' } }
    })
    assert.ok(log, 'UserDailyStreakLog must exist')
    assert.equal(log.status, StreakDayStatus.COMPLETED)
    assert.equal(log.streakDayNumber, 1)
    assert.equal(log.activityCount, 3)
    assert.equal(log.lessonCount, 1)
    assert.equal(log.quizCount, 1)
    assert.equal(log.codingCount, 1)
    assert.equal(log.xpAwarded, 20)
    assert.equal(log.firstActivityAt.toISOString(), ts1100.toISOString())
    assert.equal(log.lastActivityAt.toISOString(), ts1930.toISOString())
  })

  await test('1.2: Concurrent Lesson + Quiz + Coding on day transition serialize cleanly with zero deadlocks', async () => {
    const user = await createTestUser({
      name: 'Concurrent P2 Learner',
      currentStreak: 4,
      longestStreak: 4,
      lastActivityAt: new Date('2026-11-26T18:00:00+07:00'),
      xpTotal: 100
    })
    const course = await createTestCourse(user.id, 'concurrent-p2')
    const nextDay = new Date('2026-11-27T09:15:00+07:00')

    const results = await Promise.all([
      recordMeaningfulLearningActivity({
        userId: user.id,
        courseId: course.id,
        activityType: 'LESSON_COMPLETED',
        activityDate: nextDay
      }),
      recordMeaningfulLearningActivity({
        userId: user.id,
        courseId: course.id,
        activityType: 'QUIZ_COMPLETED',
        activityDate: nextDay
      }),
      recordMeaningfulLearningActivity({
        userId: user.id,
        courseId: course.id,
        activityType: 'CODING_EXERCISE_COMPLETED',
        activityDate: nextDay
      })
    ])

    assert.equal(results.filter((r) => r.streak.dailyXpAwarded === 20).length, 1)

    const log = await prisma.userDailyStreakLog.findUnique({
      where: { userId_activityDate: { userId: user.id, activityDate: '2026-11-27' } }
    })
    assert.ok(log)
    assert.equal(log.streakDayNumber, 5)
    assert.equal(log.activityCount, 3)
    assert.equal(log.lessonCount, 1)
    assert.equal(log.quizCount, 1)
    assert.equal(log.codingCount, 1)
    assert.equal(log.xpAwarded, 20)
  })

  // =========================================================================
  // 2. OUT-OF-ORDER PAST EVENT (diffInDays < 0)
  // =========================================================================
  console.log('\n[2] Out-of-Order Past Event (diffInDays < 0)')

  await test('2.1: diffInDays < 0 preserves past streakDayNumber and monotonic first/last timestamps', async () => {
    const user = await createTestUser({ name: 'Late Event Learner' })
    const course = await createTestCourse(user.id, 'late-event')

    const day1Noon = new Date('2026-11-28T12:00:00+07:00')
    const day2Noon = new Date('2026-11-29T12:00:00+07:00')
    const day1Earlier = new Date('2026-11-28T08:30:00+07:00')

    await recordMeaningfulLearningActivity({
      userId: user.id,
      courseId: course.id,
      activityType: 'LESSON_COMPLETED',
      activityDate: day1Noon
    })
    await recordMeaningfulLearningActivity({
      userId: user.id,
      courseId: course.id,
      activityType: 'LESSON_COMPLETED',
      activityDate: day2Noon
    })

    // Out-of-order late quiz arriving for Day 1 after Day 2 was already recorded
    const lateRes = await recordMeaningfulLearningActivity({
      userId: user.id,
      courseId: course.id,
      activityType: 'QUIZ_COMPLETED',
      activityDate: day1Earlier
    })
    assert.equal(lateRes.streak.currentStreak, 2)
    assert.equal(lateRes.streak.dailyXpAwarded, 0)

    const userAfter = await prisma.user.findUnique({ where: { id: user.id } })
    assert.equal(userAfter?.currentStreak, 2)
    assert.equal(userAfter?.lastActivityAt?.toISOString(), day2Noon.toISOString())

    const day1Log = await prisma.userDailyStreakLog.findUnique({
      where: { userId_activityDate: { userId: user.id, activityDate: '2026-11-28' } }
    })
    assert.ok(day1Log)
    assert.equal(day1Log.streakDayNumber, 1, 'Past day streakDayNumber MUST be preserved as 1, not overwritten to 2')
    assert.equal(day1Log.activityCount, 2)
    assert.equal(day1Log.lessonCount, 1)
    assert.equal(day1Log.quizCount, 1)
    assert.equal(day1Log.xpAwarded, 20)
    assert.equal(day1Log.firstActivityAt.toISOString(), day1Earlier.toISOString())
    assert.equal(day1Log.lastActivityAt.toISOString(), day1Noon.toISOString())
  })

  // =========================================================================
  // 3. WEEKLY ACTIVITY (T2..CN) IN ASIA/HO_CHI_MINH
  // =========================================================================
  console.log('\n[3] Current Week (T2..CN) Weekly Activity Status Resolution')

  await test('3.1: Resolves COMPLETED, FROZEN, MISSED, TODAY_PENDING, FUTURE across T2..CN accurately', async () => {
    // Reference: Thursday 2026-12-03 15:00+07:00
    // Week: T2=2026-11-30, T3=2026-12-01, T4=2026-12-02, T5=2026-12-03 (today), T6=2026-12-04, T7=2026-12-05, CN=2026-12-06
    const refDate = new Date('2026-12-03T15:00:00+07:00')
    const user = await createTestUser({
      name: 'Weekly Grid Learner',
      currentStreak: 2,
      longestStreak: 5,
      lastActivityAt: new Date('2026-12-01T10:00:00+07:00')
    })

    await prisma.userDailyStreakLog.createMany({
      data: [
        {
          userId: user.id,
          activityDate: '2026-11-30',
          status: StreakDayStatus.COMPLETED,
          streakDayNumber: 1,
          activityCount: 2,
          lessonCount: 1,
          quizCount: 1,
          codingCount: 0,
          xpAwarded: 20
        },
        {
          userId: user.id,
          activityDate: '2026-12-01',
          status: StreakDayStatus.FROZEN,
          streakDayNumber: 2,
          activityCount: 0,
          lessonCount: 0,
          quizCount: 0,
          codingCount: 0,
          xpAwarded: 0
        }
      ]
    })

    const res = await getUserStreakService(user.id, undefined, refDate)
    assert.equal(res.success, true)
    const data = res.data as {
      weeklyActivity: Array<{
        date: string
        dayLabel: string
        status: string
        activityCount: number
        lessonCount: number
        quizCount: number
        codingCount: number
        xpAwarded: number
        isToday: boolean
      }>
    }
    assert.equal(data.weeklyActivity.length, 7)
    assert.deepEqual(
      data.weeklyActivity.map((d) => d.dayLabel),
      ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN']
    )
    assert.deepEqual(
      data.weeklyActivity.map((d) => d.date),
      ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']
    )
    assert.deepEqual(
      data.weeklyActivity.map((d) => d.status),
      ['COMPLETED', 'FROZEN', 'MISSED', 'TODAY_PENDING', 'FUTURE', 'FUTURE', 'FUTURE']
    )
    assert.deepEqual(
      data.weeklyActivity.map((d) => d.isToday),
      [false, false, false, true, false, false, false]
    )
    assert.equal(data.weeklyActivity[0].activityCount, 2)
    assert.equal(data.weeklyActivity[0].lessonCount, 1)
    assert.equal(data.weeklyActivity[0].quizCount, 1)
    assert.equal(data.weeklyActivity[0].xpAwarded, 20)
  })

  // =========================================================================
  // 4. MILESTONE PROGRESSION
  // =========================================================================
  console.log('\n[4] Milestone Progression ([3, 7, 14, 30, 60, 100])')

  await test('4.1: Milestone thresholds handle 0, intermediate, broken-with-history, 100, and >100 cleanly', () => {
    const m0 = computeStreakMilestones(0, 0)
    assert.deepEqual(m0, {
      thresholds: [3, 7, 14, 30, 60, 100],
      achievedMilestones: [],
      nextMilestone: 3,
      daysToNextMilestone: 3
    })

    const m7 = computeStreakMilestones(7, 7)
    assert.deepEqual(m7, {
      thresholds: [3, 7, 14, 30, 60, 100],
      achievedMilestones: [3, 7],
      nextMilestone: 14,
      daysToNextMilestone: 7
    })

    const mBrokenWithHistory = computeStreakMilestones(0, 35)
    assert.deepEqual(mBrokenWithHistory, {
      thresholds: [3, 7, 14, 30, 60, 100],
      achievedMilestones: [3, 7, 14, 30],
      nextMilestone: 3,
      daysToNextMilestone: 3
    })

    const m100 = computeStreakMilestones(100, 100)
    assert.deepEqual(m100, {
      thresholds: [3, 7, 14, 30, 60, 100],
      achievedMilestones: [3, 7, 14, 30, 60, 100],
      nextMilestone: null,
      daysToNextMilestone: 0
    })

    const m142 = computeStreakMilestones(142, 142)
    assert.deepEqual(m142, {
      thresholds: [3, 7, 14, 30, 60, 100],
      achievedMilestones: [3, 7, 14, 30, 60, 100],
      nextMilestone: null,
      daysToNextMilestone: 0
    })
  })

  // =========================================================================
  // 5. LIVE HTTP TESTS FOR /me/streak AND /me/streak/calendar
  // =========================================================================
  console.log('\n[5] Live HTTP APIs (/api/users/me/streak & /api/users/me/streak/calendar)')

  await test('5.1: Auth (401), validation (400 for days=3/120/abc), 200 payload & Cache-Control: private, no-store', async () => {
    const now = new Date()
    const todayYmd = getHoChiMinhDateString(now)
    const yesterdayYmd = shiftYmd(todayYmd, -1)
    const twoDaysAgoYmd = shiftYmd(todayYmd, -2)

    const user = await createTestUser({
      name: 'HTTP Calendar Learner',
      currentStreak: 3,
      longestStreak: 12,
      lastActivityAt: now,
      xpTotal: 500
    })

    await prisma.userDailyStreakLog.createMany({
      data: [
        {
          userId: user.id,
          activityDate: twoDaysAgoYmd,
          status: StreakDayStatus.COMPLETED,
          streakDayNumber: 1,
          activityCount: 2,
          lessonCount: 2,
          quizCount: 0,
          codingCount: 0,
          xpAwarded: 20
        },
        {
          userId: user.id,
          activityDate: yesterdayYmd,
          status: StreakDayStatus.COMPLETED,
          streakDayNumber: 2,
          activityCount: 1,
          lessonCount: 0,
          quizCount: 1,
          codingCount: 0,
          xpAwarded: 20
        },
        {
          userId: user.id,
          activityDate: todayYmd,
          status: StreakDayStatus.COMPLETED,
          streakDayNumber: 3,
          activityCount: 3,
          lessonCount: 1,
          quizCount: 1,
          codingCount: 1,
          xpAwarded: 20
        }
      ]
    })

    const app = createApp()
    const server = http.createServer(app)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}`

    try {
      const secret = process.env.JWT_SECRECT_ACCESS_TOKEN || 'test-streak-p2-secret'
      const token = jwt.sign({ userId: user.id, role: user.role }, secret, { expiresIn: '1h' })

      // 401 unauthenticated
      const unauth = await httpJson(baseUrl, '/api/users/me/streak/calendar')
      assert.equal(unauth.status, 401)

      // 400 invalid days values
      const lowDays = await httpJson(baseUrl, '/api/users/me/streak/calendar?days=3', token)
      assert.equal(lowDays.status, 400)
      const highDays = await httpJson(baseUrl, '/api/users/me/streak/calendar?days=120', token)
      assert.equal(highDays.status, 400)
      const nanDays = await httpJson(baseUrl, '/api/users/me/streak/calendar?days=abc', token)
      assert.equal(nanDays.status, 400)

      // 200 GET /api/users/me/streak
      const streakHttp = await httpJson(baseUrl, '/api/users/me/streak', token)
      assert.equal(streakHttp.status, 200)
      assert.equal(streakHttp.headers['cache-control'], 'private, no-store')
      const streakData = streakHttp.body.data as {
        currentStreak: number
        longestStreak: number
        status: string
        hasStudiedToday: boolean
        isAtRisk: boolean
        weeklyActivity: Array<{ date: string; status: string; isToday: boolean }>
        milestones: { achievedMilestones: number[]; nextMilestone: number | null; daysToNextMilestone: number }
      }
      assert.equal(streakData.currentStreak, 3)
      assert.equal(streakData.longestStreak, 12)
      assert.equal(streakData.status, 'ACTIVE_TODAY')
      assert.equal(streakData.hasStudiedToday, true)
      assert.equal(streakData.isAtRisk, false)
      assert.equal(streakData.weeklyActivity.length, 7)
      const todayWeekItem = streakData.weeklyActivity.find((w) => w.isToday)
      assert.ok(todayWeekItem)
      assert.equal(todayWeekItem.date, todayYmd)
      assert.equal(todayWeekItem.status, 'COMPLETED')
      assert.deepEqual(streakData.milestones.achievedMilestones, [3, 7])
      assert.equal(streakData.milestones.nextMilestone, 7)
      assert.equal(streakData.milestones.daysToNextMilestone, 4)

      // 200 GET /api/users/me/streak/calendar?days=30
      const calHttp = await httpJson(baseUrl, '/api/users/me/streak/calendar?days=30', token)
      assert.equal(calHttp.status, 200)
      assert.equal(calHttp.headers['cache-control'], 'private, no-store')
      assert.equal(calHttp.body.message, 'Fetched streak calendar successfully')
      const calData = calHttp.body.data as {
        startDate: string
        endDate: string
        timezone: string
        totalActiveDays: number
        currentStreak: number
        longestStreak: number
        days: Array<{
          date: string
          dayLabel: string
          status: string
          streakDayNumber: number
          activityCount: number
          lessonCount: number
          quizCount: number
          codingCount: number
          xpAwarded: number
          isToday: boolean
        }>
      }
      assert.equal(calData.endDate, todayYmd)
      assert.equal(calData.startDate, shiftYmd(todayYmd, -29))
      assert.equal(calData.timezone, 'Asia/Ho_Chi_Minh')
      assert.equal(calData.totalActiveDays, 3)
      assert.equal(calData.currentStreak, 3)
      assert.equal(calData.longestStreak, 12)
      assert.equal(calData.days.length, 30)
      const lastCalDay = calData.days[calData.days.length - 1]
      assert.equal(lastCalDay.date, todayYmd)
      assert.equal(lastCalDay.isToday, true)
      assert.equal(lastCalDay.status, 'COMPLETED')
      assert.equal(lastCalDay.streakDayNumber, 3)
      assert.equal(lastCalDay.activityCount, 3)
      assert.equal(lastCalDay.lessonCount, 1)
      assert.equal(lastCalDay.quizCount, 1)
      assert.equal(lastCalDay.codingCount, 1)
      assert.equal(lastCalDay.xpAwarded, 20)

      // Also verify direct service validation guard
      const svcInvalid = await getUserStreakCalendarService(user.id, 3)
      assert.equal(svcInvalid.success, false)
      assert.equal(svcInvalid.statusCode, 400)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  // =========================================================================
  // 6. IDEMPOTENT BACKFILL VERIFICATION
  // =========================================================================
  console.log('\n[6] Idempotent Backfill Script Verification')

  await test('6.1: Backfills valid DAILY_STREAK transactions, skips malformed keys, preserves existing logs, 0 inserted on re-run', async () => {
    const user = await createTestUser({ name: 'Backfill Learner' })
    const otherUserId = crypto.randomUUID()

    const tsDay1 = new Date('2026-10-10T09:00:00+07:00')
    const tsDay2 = new Date('2026-10-11T10:00:00+07:00')
    const tsExisting = new Date('2026-10-12T11:00:00+07:00')

    // Pre-existing rich live daily streak log that MUST NOT be overwritten by backfill
    await prisma.userDailyStreakLog.create({
      data: {
        userId: user.id,
        activityDate: '2026-10-12',
        status: StreakDayStatus.COMPLETED,
        streakDayNumber: 5,
        activityCount: 4,
        lessonCount: 2,
        quizCount: 2,
        codingCount: 0,
        xpAwarded: 20,
        firstActivityAt: tsExisting,
        lastActivityAt: tsExisting
      }
    })

    await prisma.xPTransaction.createMany({
      data: [
        {
          userId: user.id,
          amount: 20,
          type: XPTransactionType.DAILY_STREAK,
          eventKey: `daily-streak:${user.id}:2026-10-10`,
          createdAt: tsDay1
        },
        {
          userId: user.id,
          amount: 20,
          type: XPTransactionType.DAILY_STREAK,
          eventKey: `daily-streak:${user.id}:2026-10-11`,
          createdAt: tsDay2
        },
        {
          userId: user.id,
          amount: 20,
          type: XPTransactionType.DAILY_STREAK,
          eventKey: `daily-streak:${user.id}:2026-10-12`,
          createdAt: tsExisting
        },
        // Malformed / invalid calendar date / mismatched userId keys -> MUST be skipped safely
        {
          userId: user.id,
          amount: 20,
          type: XPTransactionType.DAILY_STREAK,
          eventKey: 'daily-streak:not-a-valid-uuid:2026-10-13'
        },
        {
          userId: user.id,
          amount: 20,
          type: XPTransactionType.DAILY_STREAK,
          eventKey: `daily-streak:${user.id}:2026-02-30`
        },
        {
          userId: user.id,
          amount: 20,
          type: XPTransactionType.DAILY_STREAK,
          eventKey: `daily-streak:${otherUserId}:2026-10-14`
        }
      ]
    })

    const run1 = await backfillDailyStreakLogs(prisma, 2)
    assert.equal(run1.skippedMalformed, 3)
    assert.equal(run1.insertedCount, 2, 'Should insert only 2026-10-10 and 2026-10-11')

    const existingLogAfter = await prisma.userDailyStreakLog.findUnique({
      where: { userId_activityDate: { userId: user.id, activityDate: '2026-10-12' } }
    })
    assert.equal(existingLogAfter?.streakDayNumber, 5, 'Live log must NOT be overwritten')
    assert.equal(existingLogAfter?.activityCount, 4, 'Live log activityCount must NOT be overwritten')

    const backfilledLog = await prisma.userDailyStreakLog.findUnique({
      where: { userId_activityDate: { userId: user.id, activityDate: '2026-10-10' } }
    })
    assert.ok(backfilledLog)
    assert.equal(backfilledLog.status, StreakDayStatus.COMPLETED)
    assert.equal(backfilledLog.streakDayNumber, 1)
    assert.equal(backfilledLog.activityCount, 1)
    assert.equal(backfilledLog.xpAwarded, 20)
    assert.equal(backfilledLog.firstActivityAt.toISOString(), tsDay1.toISOString())
    assert.equal(backfilledLog.lastActivityAt.toISOString(), tsDay1.toISOString())

    // Second run must be 100% idempotent
    const run2 = await backfillDailyStreakLogs(prisma, 2)
    assert.equal(run2.insertedCount, 0)
  })

  await prisma.$disconnect()

  console.log('\n====================================================================')
  console.log(`STREAK V2 PHASE 2 TEST SUMMARY: PASSED ${passed} / ${passed + failed} | FAILED ${failed}`)
  console.log('====================================================================')

  if (failed > 0) {
    process.exit(1)
  }
}

if (IS_WORKER) {
  runWorkerTests().catch((err) => {
    console.error('[STREAK-P2 Worker] Fatal error:', err)
    process.exit(1)
  })
} else {
  runParentOrchestrator().catch((err) => {
    console.error('[STREAK-P2 Orchestrator] Fatal error:', err)
    process.exit(1)
  })
}
