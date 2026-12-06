/**
 * TMDEMY — STREAK V2 PHASE 1 ISOLATED VERIFICATION SUITE
 *
 * Self-isolating test runner:
 * - Provisions an ephemeral PostgreSQL database `tmdemy_streak_p1_test_<hex>`
 * - Applies all Prisma migrations via `npx prisma migrate deploy`
 * - Zero writes / mutations to local `tmdemy` database
 * - Drops the ephemeral database in `finally`
 *
 * Verifies all Phase 1 fixes (STK-01, STK-02, STK-04, STK-05, STK-08, STK-09):
 *   1. `computeEffectiveStreakState` for NEW, ACTIVE_TODAY (diff=0), AT_RISK (diff=1), BROKEN (diff>=2)
 *   2. Consistency across GET /api/users/me/streak, GET /api/users/me/xp-summary,
 *      GET /api/leaderboard, and GET /api/users/me/leaderboard-position + Cache-Control: private, no-store
 *   3. Concurrent lesson + quiz completion (`Promise.all` with outer Prisma tx):
 *      zero PostgreSQL 25P02 aborts, exact +20 XP once per day, exact streak increment
 *   4. Out-of-order `diffInDays < 0` event preserves `User.lastActivityAt` monotonically
 *   5. Study Reminder V2 `INACTIVITY_NUDGE` omits broken streak from email HTML & metadata
 *   6. Additive `streak` payload returned from `markLessonCompleteService` & `submitQuizService`
 */

import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import crypto from 'node:crypto'
import dotenv from 'dotenv'
import { PrismaClient } from '@prisma/client'

dotenv.config()

const IS_WORKER = process.env.STREAK_P1_TEST_WORKER === '1'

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

  const tempDbName = `tmdemy_streak_p1_test_${crypto.randomBytes(4).toString('hex')}`
  const adminUrl = buildDbUrlWithName(baseUrl, 'postgres')
  const testDbUrl = buildDbUrlWithName(baseUrl, tempDbName)

  const adminClient = new PrismaClient({ datasources: { db: { url: adminUrl } } })
  console.log(`[STREAK-P1 Suite] Provisioning isolated ephemeral DB: ${tempDbName}`)

  await adminClient.$executeRawUnsafe(`CREATE DATABASE "${tempDbName}"`)

  try {
    console.log(`[STREAK-P1 Suite] Running prisma migrate deploy on ${tempDbName}...`)
    execSync('npx prisma migrate deploy', {
      env: { ...process.env, DATABASE_URL: testDbUrl },
      stdio: 'pipe'
    })

    console.log(`[STREAK-P1 Suite] Launching isolated test worker...`)
    execSync(`npx tsx scripts/test_streak_v2_phase1.ts`, {
      env: {
        ...process.env,
        DATABASE_URL: testDbUrl,
        STREAK_P1_TEST_WORKER: '1',
        JWT_SECRECT_ACCESS_TOKEN: process.env.JWT_SECRECT_ACCESS_TOKEN || 'test-streak-p1-secret',
        URL_CLIENT: 'https://tmdemy.test'
      },
      stdio: 'inherit'
    })
  } finally {
    console.log(`[STREAK-P1 Suite] Dropping ephemeral DB: ${tempDbName}`)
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
  const { CourseStatus, EEnrollmentStatus, UserRole, UserStatus } = await import('@prisma/client')
  const { prisma } = await import('../src/config/prisma')
  const { createApp } = await import('../src/app')
  const { computeEffectiveStreakState, getHoChiMinhDateString, getUserStreakService, recordLearningActivityStreak } =
    await import('../src/services/streak.service')
  const { getUserXpSummaryService } = await import('../src/services/xp.service')
  const { getLeaderboardService, getUserLeaderboardPositionService } =
    await import('../src/services/leaderboard.service')
  const { markLessonCompleteService } = await import('../src/services/progress.service')
  const { submitQuizService } = await import('../src/services/quizSubmission.service')
  const { runStudyReminderSweep } = await import('../src/jobs/studyReminderWorker')
  const { recordCourseLearningActivityService } = await import('../src/services/studyReminderActivity.service')

  let passed = 0
  let failed = 0

  async function test(name: string, fn: () => Promise<void> | void) {
    try {
      await fn()
      passed++
      console.log(`  PASS  ${name}`)
    } catch (err: unknown) {
      failed++
      console.error(`  FAIL  ${name}`)
      console.error(err)
    }
  }

  const now = new Date()
  const MS_PER_DAY = 24 * 60 * 60 * 1000
  const YESTERDAY_REAL = new Date(now.getTime() - MS_PER_DAY)
  const FIVE_DAYS_AGO_REAL = new Date(now.getTime() - 5 * MS_PER_DAY)
  const TWO_DAYS_AGO_REAL = new Date(now.getTime() - 2 * MS_PER_DAY)

  const category = await prisma.category.create({
    data: { name: 'Systems', slug: 'systems', description: 'Systems' }
  })
  const teacher = await prisma.user.create({
    data: {
      username: 'teacher_streak_p1',
      email: 'teacher_streak_p1@tmdemy.test',
      password: 'hashed-password',
      role: UserRole.EXPERT,
      status: UserStatus.ACTIVE,
      isVerified: true
    }
  })

  let seq = 0
  async function createLearner(
    overrides?: Partial<{
      username: string
      currentStreak: number
      longestStreak: number
      lastActivityAt: Date | null
      xpTotal: number
    }>
  ) {
    seq++
    return prisma.user.create({
      data: {
        username: overrides?.username ?? `streak_learner_${seq}`,
        email: `streak_learner_${seq}@tmdemy.test`,
        password: 'hashed-password',
        role: UserRole.USER,
        status: UserStatus.ACTIVE,
        isVerified: true,
        currentStreak: overrides?.currentStreak ?? 0,
        longestStreak: overrides?.longestStreak ?? 0,
        lastActivityAt: overrides?.lastActivityAt ?? null,
        xpTotal: overrides?.xpTotal ?? 0
      }
    })
  }

  let cSeq = 0
  async function createCourse(slugPrefix: string) {
    cSeq++
    return prisma.course.create({
      data: {
        title: `Streak Course #${cSeq}`,
        slug: `${slugPrefix}-${cSeq}`,
        description: 'Course',
        image: 'https://tmdemy.test/course.png',
        price: 0,
        status: CourseStatus.APPROVED,
        isDestroyed: false,
        categoryId: category.id,
        authorId: teacher.id
      }
    })
  }

  // =========================================================================
  // 1. PURE EFFECTIVE STREAK COMPUTATION
  // =========================================================================
  console.log('\n[1] Pure computeEffectiveStreakState (Asia/Ho_Chi_Minh)')

  await test('1.1: NEW when lastActivityAt is null', () => {
    const ref = new Date('2026-12-01T10:00:00.000Z') // 17:00 VN
    const st = computeEffectiveStreakState({
      storedCurrentStreak: 0,
      longestStreak: 0,
      lastActivityAt: null,
      referenceDate: ref
    })
    assert.equal(st.effectiveCurrentStreak, 0)
    assert.equal(st.status, 'NEW')
    assert.equal(st.hasStudiedToday, false)
    assert.equal(st.isAtRisk, false)
    assert.equal(st.expiresAt, null)
  })

  await test('1.2: ACTIVE_TODAY (diff=0) expires at end of tomorrow 23:59:59.999+07:00', () => {
    const ref = new Date('2026-12-01T10:00:00.000Z') // 2026-12-01 17:00 VN
    const st = computeEffectiveStreakState({
      storedCurrentStreak: 5,
      longestStreak: 4, // verify clamping
      lastActivityAt: new Date('2026-12-01T01:00:00.000Z'), // 2026-12-01 08:00 VN
      referenceDate: ref
    })
    assert.equal(st.effectiveCurrentStreak, 5)
    assert.equal(st.longestStreak, 5)
    assert.equal(st.status, 'ACTIVE_TODAY')
    assert.equal(st.hasStudiedToday, true)
    assert.equal(st.isAtRisk, false)
    // End of 2026-12-02 VN (23:59:59.999+07:00) === 2026-12-02T16:59:59.999Z
    assert.equal(st.expiresAt?.toISOString(), '2026-12-02T16:59:59.999Z')
  })

  await test('1.3: AT_RISK (diff=1) expires at end of today 23:59:59.999+07:00', () => {
    const ref = new Date('2026-12-01T10:00:00.000Z') // 2026-12-01 17:00 VN
    const st = computeEffectiveStreakState({
      storedCurrentStreak: 6,
      longestStreak: 10,
      lastActivityAt: new Date('2026-11-30T16:30:00.000Z'), // 2026-11-30 23:30 VN
      referenceDate: ref
    })
    assert.equal(st.effectiveCurrentStreak, 6)
    assert.equal(st.longestStreak, 10)
    assert.equal(st.status, 'AT_RISK')
    assert.equal(st.hasStudiedToday, false)
    assert.equal(st.isAtRisk, true)
    assert.equal(st.expiresAt?.toISOString(), '2026-12-01T16:59:59.999Z')
  })

  await test('1.4: BROKEN (diff>=2) returns effectiveCurrentStreak=0 while preserving longestStreak', () => {
    const ref = new Date('2026-12-01T10:00:00.000Z')
    const st = computeEffectiveStreakState({
      storedCurrentStreak: 7,
      longestStreak: 12,
      lastActivityAt: new Date('2026-11-29T10:00:00.000Z'), // 2 days ago
      referenceDate: ref
    })
    assert.equal(st.effectiveCurrentStreak, 0)
    assert.equal(st.longestStreak, 12)
    assert.equal(st.status, 'BROKEN')
    assert.equal(st.hasStudiedToday, false)
    assert.equal(st.isAtRisk, false)
    assert.equal(st.expiresAt, null)
  })

  // =========================================================================
  // 2. ALL 4 READ PATHS + CACHE-CONTROL HEADER CONSISTENCY
  // =========================================================================
  console.log('\n[2] Read Paths Consistency (me/streak, me/xp-summary, leaderboard, leaderboard-position)')

  await test('2.1: NEW, ACTIVE_TODAY, AT_RISK, BROKEN agree across all 4 read services & SQL leaderboard', async () => {
    const uNew = await createLearner({ currentStreak: 0, longestStreak: 0, lastActivityAt: null, xpTotal: 100 })
    const uActive = await createLearner({ currentStreak: 4, longestStreak: 4, lastActivityAt: now, xpTotal: 400 })
    const uAtRisk = await createLearner({
      currentStreak: 6,
      longestStreak: 9,
      lastActivityAt: YESTERDAY_REAL,
      xpTotal: 300
    })
    const uBroken = await createLearner({
      currentStreak: 8,
      longestStreak: 11,
      lastActivityAt: FIVE_DAYS_AGO_REAL,
      xpTotal: 500
    })

    // me/streak
    const sNew = await getUserStreakService(uNew.id)
    const sActive = await getUserStreakService(uActive.id)
    const sAtRisk = await getUserStreakService(uAtRisk.id)
    const sBroken = await getUserStreakService(uBroken.id)

    assert.equal(sNew.data.currentStreak, 0)
    assert.equal(sNew.data.status, 'NEW')
    assert.equal(sActive.data.currentStreak, 4)
    assert.equal(sActive.data.status, 'ACTIVE_TODAY')
    assert.equal(sActive.data.hasStudiedToday, true)
    assert.equal(sAtRisk.data.currentStreak, 6)
    assert.equal(sAtRisk.data.status, 'AT_RISK')
    assert.equal(sAtRisk.data.isAtRisk, true)
    assert.equal(sBroken.data.currentStreak, 0)
    assert.equal(sBroken.data.longestStreak, 11)
    assert.equal(sBroken.data.status, 'BROKEN')

    // me/xp-summary
    const xBroken = await getUserXpSummaryService(uBroken.id)
    const xAtRisk = await getUserXpSummaryService(uAtRisk.id)
    assert.equal(xBroken.data.currentStreak, 0)
    assert.equal(xBroken.data.longestStreak, 11)
    assert.equal(xAtRisk.data.currentStreak, 6)

    // SQL leaderboard & leaderboard-position
    const lb = await getLeaderboardService({ page: 1, limit: 20, currentUserId: uBroken.id })
    const rows = lb.data.leaderboard as Array<{ userId: string; currentStreak: number }>
    assert.equal(rows.find((r) => r.userId === uBroken.id)?.currentStreak, 0)
    assert.equal(rows.find((r) => r.userId === uAtRisk.id)?.currentStreak, 6)
    assert.equal(rows.find((r) => r.userId === uActive.id)?.currentStreak, 4)
    assert.equal(rows.find((r) => r.userId === uNew.id)?.currentStreak, 0)
    assert.equal(lb.data.currentUser.currentStreak, 0)

    const posBroken = await getUserLeaderboardPositionService(uBroken.id)
    const posAtRisk = await getUserLeaderboardPositionService(uAtRisk.id)
    assert.equal(posBroken.data.currentStreak, 0)
    assert.equal(posAtRisk.data.currentStreak, 6)
  })

  await test('2.2: HTTP personal gamification endpoints return Cache-Control: private, no-store', async () => {
    const app = createApp()
    const server = http.createServer(app)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address()
    assert.ok(addr && typeof addr === 'object')
    const baseUrl = `http://127.0.0.1:${addr.port}`

    try {
      const u = await createLearner({
        currentStreak: 9,
        longestStreak: 15,
        lastActivityAt: FIVE_DAYS_AGO_REAL,
        xpTotal: 250
      })
      const token = jwt.sign(
        { userId: u.id, role: u.role, email: u.email },
        process.env.JWT_SECRECT_ACCESS_TOKEN || 'test-streak-p1-secret',
        { expiresIn: '1h' }
      )
      const headers = { Authorization: `Bearer ${token}` }

      const rStreak = await fetch(`${baseUrl}/api/users/me/streak`, { headers })
      assert.equal(rStreak.status, 200)
      assert.equal(rStreak.headers.get('cache-control'), 'private, no-store')
      const bStreak = (await rStreak.json()) as { data: { currentStreak: number; status: string } }
      assert.equal(bStreak.data.currentStreak, 0)
      assert.equal(bStreak.data.status, 'BROKEN')

      const rXp = await fetch(`${baseUrl}/api/users/me/xp-summary`, { headers })
      assert.equal(rXp.status, 200)
      assert.equal(rXp.headers.get('cache-control'), 'private, no-store')
      const bXp = (await rXp.json()) as { data: { currentStreak: number } }
      assert.equal(bXp.data.currentStreak, 0)

      const rHist = await fetch(`${baseUrl}/api/users/me/xp-history`, { headers })
      assert.equal(rHist.status, 200)
      assert.equal(rHist.headers.get('cache-control'), 'private, no-store')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  // =========================================================================
  // 3. CONCURRENCY, 25P02 SAFETY & ADDITIVE RESPONSE PAYLOADS
  // =========================================================================
  console.log('\n[3] Concurrency Safety (FOR UPDATE, Zero 25P02) & Additive Streak Payloads')

  await test('3.1: Concurrent Lesson + Quiz submission (outer tx) on day transition -> zero 25P02, exact +20 XP once, streak +1', async () => {
    const user = await createLearner({
      currentStreak: 3,
      longestStreak: 3,
      lastActivityAt: YESTERDAY_REAL,
      xpTotal: 200
    })
    const course = await createCourse('concurrent-course')
    await prisma.enrollment.create({
      data: { userId: user.id, courseId: course.id, status: EEnrollmentStatus.ACTIVE, progress: 0 }
    })
    const chapter = await prisma.chapter.create({ data: { courseId: course.id, title: 'Ch 1', order: 1 } })
    const lesson1 = await prisma.lesson.create({
      data: { courseId: course.id, chapterId: chapter.id, authorId: teacher.id, title: 'L1', slug: 'cc-l1', order: 1 }
    })
    const lesson2 = await prisma.lesson.create({
      data: { courseId: course.id, chapterId: chapter.id, authorId: teacher.id, title: 'L2', slug: 'cc-l2', order: 2 }
    })
    const quiz = await prisma.quiz.create({
      data: { title: 'Concurrent Quiz', courseId: course.id, lessonId: lesson2.id, createdById: teacher.id }
    })
    const question = await prisma.question.create({
      data: { quizId: quiz.id, title: '1+1?', answer: '2', points: 1 }
    })

    // Fire lesson completion AND quiz submission simultaneously (quiz runs inside outer prisma.$transaction)
    const [lessonRes, quizRes] = await Promise.all([
      markLessonCompleteService({ userId: user.id, courseId: course.id, lessonId: lesson1.id }),
      submitQuizService({
        userId: user.id,
        quizId: quiz.id,
        answers: [{ question: question.id, selectedAnswer: '2' }]
      })
    ])

    assert.equal(lessonRes.success, true)
    assert.equal(quizRes.success, true)
    assert.ok(lessonRes.data.streak, 'Lesson response should include additive streak payload')
    assert.ok(quizRes.data.streak, 'Quiz response should include additive streak payload')

    const updatedUser = await prisma.user.findUnique({ where: { id: user.id } })
    assert.equal(updatedUser?.currentStreak, 4) // Incremented strictly once (3 -> 4), NOT 5!
    assert.equal(updatedUser?.longestStreak, 4)
    // XP: 200 base + 70 lesson + 100 quiz + 20 daily streak ONCE = 390
    assert.equal(updatedUser?.xpTotal, 390)

    const todayStr = getHoChiMinhDateString(new Date())
    const dailyTxns = await prisma.xPTransaction.count({
      where: { userId: user.id, eventKey: `daily-streak:${user.id}:${todayStr}` }
    })
    assert.equal(dailyTxns, 1)

    const uca = await prisma.userCourseActivity.findUnique({
      where: { userId_courseId: { userId: user.id, courseId: course.id } }
    })
    assert.ok(uca?.lastActivityAt)
  })

  await test('3.2: 5-way concurrent recordLearningActivityStreak calls serialize cleanly via FOR UPDATE', async () => {
    const user = await createLearner({
      currentStreak: 1,
      longestStreak: 2,
      lastActivityAt: YESTERDAY_REAL,
      xpTotal: 100
    })

    const results = await Promise.all(
      Array.from({ length: 5 }, () => recordLearningActivityStreak({ userId: user.id, activityDate: now }))
    )

    assert.ok(results.every((r) => r.success))
    const totalDailyXp = results.reduce((sum, r) => sum + r.dailyXpAwarded, 0)
    assert.equal(totalDailyXp, 20)

    const refreshed = await prisma.user.findUnique({ where: { id: user.id } })
    assert.equal(refreshed?.currentStreak, 2)
    assert.equal(refreshed?.xpTotal, 120)
  })

  // =========================================================================
  // 4. MONOTONIC lastActivityAt GUARD (diffInDays < 0)
  // =========================================================================
  console.log('\n[4] Monotonic lastActivityAt Guard')

  await test('4.1: Out-of-order past activityDate (diffInDays < 0) preserves existing lastActivityAt & streak', async () => {
    const user = await createLearner({
      currentStreak: 5,
      longestStreak: 5,
      lastActivityAt: now,
      xpTotal: 300
    })

    const res = await recordLearningActivityStreak({
      userId: user.id,
      activityDate: TWO_DAYS_AGO_REAL
    })
    assert.equal(res.success, true)
    assert.equal(res.currentStreak, 5)
    assert.equal(res.dailyXpAwarded, 0)
    assert.equal(res.isFirstActivityToday, false)
    assert.equal(res.lastActivityAt?.getTime(), now.getTime())

    const dbUser = await prisma.user.findUnique({ where: { id: user.id } })
    assert.equal(dbUser?.lastActivityAt?.getTime(), now.getTime())
  })

  // =========================================================================
  // 5. STUDY REMINDER V2 — NO BROKEN STREAK LEAK IN EMAIL OR METADATA
  // =========================================================================
  console.log('\n[5] Study Reminder V2 Broken Streak Sanitization')

  await test('5.1: INACTIVITY_NUDGE omits stale broken streak from email HTML & Notification metadata', async () => {
    const refNow = new Date('2026-12-01T13:05:00.000Z') // 20:05 VN
    const fiveDaysBefore = new Date('2026-11-26T10:00:00.000Z')

    const user = await createLearner({
      username: 'broken_streak_learner',
      currentStreak: 10, // Stale broken streak in DB!
      longestStreak: 10,
      lastActivityAt: fiveDaysBefore
    })
    const course = await createCourse('reminder-broken-streak')
    await prisma.enrollment.create({
      data: {
        userId: user.id,
        courseId: course.id,
        status: EEnrollmentStatus.ACTIVE,
        progress: 40,
        enrolledAt: fiveDaysBefore
      }
    })
    await recordCourseLearningActivityService({
      userId: user.id,
      courseId: course.id,
      activityType: 'LESSON_COMPLETED',
      activityAt: fiveDaysBefore
    })
    await prisma.studyReminderSetting.create({
      data: {
        userId: user.id,
        isEnabled: true,
        reminderTime: '20:00',
        daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
        timezone: 'Asia/Ho_Chi_Minh',
        channelInApp: true,
        channelEmail: true,
        streakAtRiskEnabled: true,
        inactivityDaysThreshold: 3,
        nextRunAt: new Date(refNow.getTime() - 60_000)
      }
    })

    const sentEmails: Array<{ html?: string; subject: string }> = []
    const sweep = await runStudyReminderSweep({
      referenceDate: refNow,
      deps: {
        emailSender: async (opts) => {
          sentEmails.push(opts)
        }
      }
    })

    const outcome = sweep.outcomes.find((o) => o.userId === user.id)
    assert.ok(outcome)
    assert.equal(outcome.reminderType, 'INACTIVITY_NUDGE')
    assert.equal(outcome.outcome, 'DELIVERED')
    assert.equal(sentEmails.length, 1)
    assert.ok(
      !sentEmails[0].html?.includes('Chuỗi học hiện tại'),
      'Broken streak must NEVER render the streak badge in INACTIVITY_NUDGE email HTML'
    )
    assert.ok(!sentEmails[0].html?.includes('10 ngày liên tiếp'))

    const notif = await prisma.notification.findFirst({ where: { receiverId: user.id } })
    assert.ok(notif)
    const meta = notif.metadata as Record<string, unknown>
    assert.equal(meta.currentStreak, 0)
  })

  await prisma.$disconnect()

  console.log(`\n====================================================================`)
  console.log(`STREAK V2 PHASE 1 TEST SUMMARY: PASSED ${passed} / ${passed + failed} | FAILED ${failed}`)
  console.log(`====================================================================`)
  if (failed > 0) {
    process.exit(1)
  }
}

if (IS_WORKER) {
  runWorkerTests().catch((err) => {
    console.error('[STREAK-P1 Suite] Worker fatal error:', err)
    process.exit(1)
  })
} else {
  runParentOrchestrator().catch((err) => {
    console.error('[STREAK-P1 Suite] Orchestrator fatal error:', err)
    process.exit(1)
  })
}
