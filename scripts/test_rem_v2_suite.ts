/**
 * TMDEMY — STUDY REMINDER V2 COMPREHENSIVE BACKEND VERIFICATION SUITE
 *
 * Self-isolating test runner:
 * - Provisions an ephemeral PostgreSQL database `tmdemy_rem_v2_test_<hex>`
 * - Applies all Prisma migrations via `npx prisma migrate deploy`
 * - Zero writes / mutations to local `tmdemy` database
 * - Drops the ephemeral database in `finally`
 *
 * Covers:
 *   A. Enrollment Eligibility (zero LearningPath / Roadmap coupling)
 *   B. Deterministic Single-Course Selection, Tie-Breakers & Fair Rotation
 *   C. Course-Specific Activity Tracking & Course A vs Course B Isolation
 *   D. Multi-Channel Consistency, Fail-Open Isolation, Dedup, Retry & Stale Claim Recovery
 *   E. Scheduling, Asia/Ho_Chi_Minh Timezone, Distributed Locking, Overlap Guard, Shutdown & REST APIs
 *   F. Regression & Schema Integrity Checks
 */

import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import crypto from 'node:crypto'
import dotenv from 'dotenv'
import { PrismaClient } from '@prisma/client'

dotenv.config()

const IS_WORKER = process.env.REM_V2_TEST_WORKER === '1'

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

  const tempDbName = `tmdemy_rem_v2_test_${crypto.randomBytes(4).toString('hex')}`
  const adminUrl = buildDbUrlWithName(baseUrl, 'postgres')
  const testDbUrl = buildDbUrlWithName(baseUrl, tempDbName)

  const adminClient = new PrismaClient({ datasources: { db: { url: adminUrl } } })
  console.log(`[REM-V2 Suite] Provisioning isolated ephemeral DB: ${tempDbName}`)

  await adminClient.$executeRawUnsafe(`CREATE DATABASE "${tempDbName}"`)

  try {
    console.log(`[REM-V2 Suite] Running prisma migrate deploy on ${tempDbName}...`)
    execSync('npx prisma migrate deploy', {
      env: { ...process.env, DATABASE_URL: testDbUrl },
      stdio: 'pipe'
    })

    console.log(`[REM-V2 Suite] Launching isolated test worker...`)
    execSync(`npx tsx scripts/test_rem_v2_suite.ts`, {
      env: {
        ...process.env,
        DATABASE_URL: testDbUrl,
        REM_V2_TEST_WORKER: '1',
        JWT_SECRECT_ACCESS_TOKEN: process.env.JWT_SECRECT_ACCESS_TOKEN || 'test-access-secret-v2',
        URL_CLIENT: 'https://tmdemy.test'
      },
      stdio: 'inherit'
    })
  } finally {
    console.log(`[REM-V2 Suite] Dropping ephemeral DB: ${tempDbName}`)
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
  const { CourseStatus, EEnrollmentStatus, ENotificationType, UserRole, UserStatus } = await import('@prisma/client')
  const { prisma } = await import('../src/config/prisma')
  const { createApp } = await import('../src/app')
  const { computeNextReminderRunAt } = await import('../src/utils/studyReminderSchedule')
  const { recordCourseLearningActivityService } = await import('../src/services/studyReminderActivity.service')
  const { selectReminderCourse } = await import('../src/services/studyReminderCourseSelector.service')
  const {
    executeStudyReminderForDueSetting,
    getStudyReminderHistoryService,
    getStudyReminderPreviewTargetService,
    triggerTestStudyReminderService,
    updateStudyReminderSettingsService
  } = await import('../src/services/studyReminder.service')
  const {
    findDueStudyReminderSettings,
    findReminderBatchDataForUsers
  } = await import('../src/repositories/studyReminder.repository')
  const {
    isStudyReminderWorkerRunning,
    runStudyReminderSweep,
    startStudyReminderWorker,
    stopStudyReminderWorker
  } = await import('../src/jobs/studyReminderWorker')
  const { markLessonCompleteService } = await import('../src/services/progress.service')
  const { submitQuizService } = await import('../src/services/quizSubmission.service')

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

  // Reference timestamp: Monday 2026-11-30 20:05:00 Asia/Ho_Chi_Minh (13:05:00 UTC)
  const REF_NOW = new Date('2026-11-30T13:05:00.000Z')
  const NEXT_DAY = new Date('2026-12-01T13:05:00.000Z')
  const YESTERDAY = new Date('2026-11-29T10:00:00.000Z')
  const TWO_DAYS_AGO = new Date('2026-11-28T10:00:00.000Z')
  const FOUR_DAYS_AGO = new Date('2026-11-26T10:00:00.000Z')
  const TEN_DAYS_AGO = new Date('2026-11-20T10:00:00.000Z')

  const category = await prisma.category.create({
    data: { name: 'Web Development', slug: 'web-development', description: 'Web dev' }
  })
  const teacher = await prisma.user.create({
    data: {
      username: 'teacher_v2',
      email: 'teacher_v2@tmdemy.test',
      password: 'hashed-password',
      role: UserRole.EXPERT,
      status: UserStatus.ACTIVE,
      isVerified: true
    }
  })

  let userSeq = 0
  async function createLearner(overrides?: Partial<{
    username: string
    currentStreak: number
    longestStreak: number
    lastActivityAt: Date | null
  }>) {
    userSeq++
    return prisma.user.create({
      data: {
        username: overrides?.username ?? `learner_${userSeq}`,
        email: `learner_${userSeq}@tmdemy.test`,
        password: 'hashed-password',
        role: UserRole.USER,
        status: UserStatus.ACTIVE,
        isVerified: true,
        currentStreak: overrides?.currentStreak ?? 0,
        longestStreak: overrides?.longestStreak ?? 0,
        lastActivityAt: overrides?.lastActivityAt ?? null
      }
    })
  }

  let courseSeq = 0
  async function createCourse(overrides?: Partial<{
    title: string
    slug: string
    status: (typeof CourseStatus)[keyof typeof CourseStatus]
    isDestroyed: boolean
  }>) {
    courseSeq++
    return prisma.course.create({
      data: {
        title: overrides?.title ?? `Course V2 #${courseSeq}`,
        slug: overrides?.slug ?? `course-v2-${courseSeq}`,
        description: 'Test course',
        image: 'https://tmdemy.test/img.png',
        price: 100000,
        status: overrides?.status ?? CourseStatus.APPROVED,
        isDestroyed: overrides?.isDestroyed ?? false,
        categoryId: category.id,
        authorId: teacher.id
      }
    })
  }

  async function createDueSetting(userId: string, overrides?: Partial<{
    isEnabled: boolean
    channelInApp: boolean
    channelEmail: boolean
    streakAtRiskEnabled: boolean
    inactivityDaysThreshold: number
    nextRunAt: Date | null
    daysOfWeek: number[]
    reminderTime: string
  }>) {
    return prisma.studyReminderSetting.create({
      data: {
        userId,
        isEnabled: overrides?.isEnabled ?? true,
        reminderTime: overrides?.reminderTime ?? '20:00',
        daysOfWeek: overrides?.daysOfWeek ?? [1, 2, 3, 4, 5, 6, 7],
        timezone: 'Asia/Ho_Chi_Minh',
        channelInApp: overrides?.channelInApp ?? true,
        channelEmail: overrides?.channelEmail ?? true,
        streakAtRiskEnabled: overrides?.streakAtRiskEnabled ?? true,
        inactivityDaysThreshold: overrides?.inactivityDaysThreshold ?? 3,
        nextRunAt: overrides?.nextRunAt !== undefined ? overrides.nextRunAt : new Date(REF_NOW.getTime() - 60_000)
      }
    })
  }

  // =========================================================================
  // CATEGORY A — ENROLLMENT ELIGIBILITY
  // =========================================================================
  console.log('\n[Category A] Enrollment Eligibility')

  await test('A1: User with zero enrollments is SKIPPED (NO_ELIGIBLE_ENROLLMENT), 0 in-app, 0 email', async () => {
    const user = await createLearner()
    await createDueSetting(user.id)
    const sentEmails: unknown[] = []
    const summary = await runStudyReminderSweep({
      referenceDate: REF_NOW,
      deps: { emailSender: async (opts) => { sentEmails.push(opts) } }
    })
    const outcome = summary.outcomes.find((o) => o.userId === user.id)
    assert.ok(outcome)
    assert.equal(outcome.outcome, 'SKIPPED')
    assert.equal(outcome.skipReason, 'NO_ELIGIBLE_ENROLLMENT')
    assert.equal(outcome.selectedCourse, null)
    assert.equal(sentEmails.length, 0)
    const notifs = await prisma.notification.count({ where: { receiverId: user.id, type: ENotificationType.STUDY_REMINDER } })
    assert.equal(notifs, 0)
  })

  await test('A2: LearningPath-only user without Enrollment is SKIPPED (zero Roadmap fallback)', async () => {
    const user = await createLearner()
    const roadmapCourse = await createCourse({ title: 'Roadmap Only Course', slug: 'roadmap-only-course' })
    const lp = await prisma.learningPath.create({
      data: {
        userId: user.id,
        targetGoal: 'Fullstack Engineer',
        currentLevel: 'BEGINNER',
        weeklyHours: 5,
        strategyUsed: 'HYBRID',
        isActive: true
      }
    })
    await prisma.learningPathItem.create({
      data: {
        learningPathId: lp.id,
        courseId: roadmapCourse.id,
        stepOrder: 1,
        stageIndex: 1,
        stageLabel: 'Foundation',
        estimatedHours: 10,
        relevanceScore: 0.95,
        explanation: 'Foundational course'
      }
    })
    await createDueSetting(user.id)
    const sentEmails: unknown[] = []
    const summary = await runStudyReminderSweep({
      referenceDate: REF_NOW,
      deps: { emailSender: async (opts) => { sentEmails.push(opts) } }
    })
    const outcome = summary.outcomes.find((o) => o.userId === user.id)
    assert.ok(outcome)
    assert.equal(outcome.outcome, 'SKIPPED')
    assert.equal(outcome.skipReason, 'NO_ELIGIBLE_ENROLLMENT')
    assert.equal(sentEmails.length, 0)
    const notifs = await prisma.notification.count({ where: { receiverId: user.id } })
    assert.equal(notifs, 0)
  })

  await test('A3: Excludes CANCELED, COMPLETED, progress=100, completedAt!=null, Certified, Unapproved, Destroyed', async () => {
    const user = await createLearner()
    const cCanceled = await createCourse({ slug: 'c-canceled' })
    const cCompleted = await createCourse({ slug: 'c-completed' })
    const cProg100 = await createCourse({ slug: 'c-prog100' })
    const cCompletedAt = await createCourse({ slug: 'c-completed-at' })
    const cCertified = await createCourse({ slug: 'c-certified' })
    const cPending = await createCourse({ slug: 'c-pending', status: CourseStatus.PENDING })
    const cDestroyed = await createCourse({ slug: 'c-destroyed', isDestroyed: true })

    await prisma.enrollment.createMany({
      data: [
        { userId: user.id, courseId: cCanceled.id, status: EEnrollmentStatus.CANCELED, progress: 20 },
        { userId: user.id, courseId: cCompleted.id, status: EEnrollmentStatus.COMPLETED, progress: 100, completedAt: YESTERDAY },
        { userId: user.id, courseId: cProg100.id, status: EEnrollmentStatus.ACTIVE, progress: 100 },
        { userId: user.id, courseId: cCompletedAt.id, status: EEnrollmentStatus.ACTIVE, progress: 80, completedAt: YESTERDAY },
        { userId: user.id, courseId: cCertified.id, status: EEnrollmentStatus.ACTIVE, progress: 60 },
        { userId: user.id, courseId: cPending.id, status: EEnrollmentStatus.ACTIVE, progress: 40 },
        { userId: user.id, courseId: cDestroyed.id, status: EEnrollmentStatus.ACTIVE, progress: 40 }
      ]
    })
    await prisma.certificate.create({
      data: {
        userId: user.id,
        courseId: cCertified.id,
        code: `CERT-${crypto.randomUUID().slice(0, 8)}`,
        certificateUrl: 'https://tmdemy.test/cert.pdf',
        grade: 9.5
      }
    })

    const preview = await getStudyReminderPreviewTargetService(user.id, REF_NOW)
    assert.equal(preview.success, true)
    assert.equal(preview.data?.hasEligibleCourse, false)
    assert.equal(preview.data?.eligibleCourseCount, 0)
    assert.equal(preview.data?.wouldSkipReason, 'NO_ELIGIBLE_ENROLLMENT')
  })

  await test('A4: Accepts ACTIVE enrollment with 0 < progress < 100 AND progress = 0 (APPROVED, !isDestroyed, no cert)', async () => {
    const uInProg = await createLearner()
    const uNotStarted = await createLearner()
    const c1 = await createCourse({ slug: 'eligible-in-prog' })
    const c2 = await createCourse({ slug: 'eligible-not-started' })

    await prisma.enrollment.create({
      data: { userId: uInProg.id, courseId: c1.id, status: EEnrollmentStatus.ACTIVE, progress: 35, enrolledAt: TWO_DAYS_AGO }
    })
    await prisma.enrollment.create({
      data: { userId: uNotStarted.id, courseId: c2.id, status: EEnrollmentStatus.ACTIVE, progress: 0, enrolledAt: TWO_DAYS_AGO }
    })

    const p1 = await getStudyReminderPreviewTargetService(uInProg.id, REF_NOW)
    assert.equal(p1.data?.hasEligibleCourse, true)
    assert.equal(p1.data?.selectedCourse?.courseId, c1.id)
    assert.equal(p1.data?.selectedCourse?.selectionTier, 'IN_PROGRESS')
    assert.equal(p1.data?.selectedCourse?.ctaUrl, '/courses/eligible-in-prog')

    const p2 = await getStudyReminderPreviewTargetService(uNotStarted.id, REF_NOW)
    assert.equal(p2.data?.hasEligibleCourse, true)
    assert.equal(p2.data?.selectedCourse?.courseId, c2.id)
    assert.equal(p2.data?.selectedCourse?.selectionTier, 'NOT_STARTED')
    assert.equal(p2.data?.selectedCourse?.ctaUrl, '/courses/eligible-not-started')
  })

  // =========================================================================
  // CATEGORY B — SINGLE-COURSE SELECTION PRIORITY, TIE-BREAKERS & ROTATION
  // =========================================================================
  console.log('\n[Category B] Single-Course Selection Priority, Tie-Breakers & Rotation')

  await test('B1: IN_PROGRESS beats NOT_STARTED regardless of enrollment age', () => {
    const res = selectReminderCourse([
      { courseId: 'a', slug: 'a', title: 'A', image: '', progress: 0, enrolledAt: TEN_DAYS_AGO, enrollmentCreatedAt: TEN_DAYS_AGO, lastCourseActivityAt: null, lastRemindedAt: null },
      { courseId: 'b', slug: 'b', title: 'B', image: '', progress: 15, enrolledAt: YESTERDAY, enrollmentCreatedAt: YESTERDAY, lastCourseActivityAt: YESTERDAY, lastRemindedAt: YESTERDAY }
    ])
    assert.equal(res.found, true)
    assert.equal(res.selected.courseId, 'b')
    assert.equal(res.selected.selectionTier, 'IN_PROGRESS')
  })

  await test('B2: Among IN_PROGRESS, oldest course-specific lastCourseActivityAt (null first) wins', () => {
    const res1 = selectReminderCourse([
      { courseId: 'recent', slug: 'recent', title: 'Recent', image: '', progress: 50, enrolledAt: TEN_DAYS_AGO, enrollmentCreatedAt: TEN_DAYS_AGO, lastCourseActivityAt: YESTERDAY, lastRemindedAt: null },
      { courseId: 'stale', slug: 'stale', title: 'Stale', image: '', progress: 50, enrolledAt: YESTERDAY, enrollmentCreatedAt: YESTERDAY, lastCourseActivityAt: FOUR_DAYS_AGO, lastRemindedAt: YESTERDAY }
    ])
    assert.equal(res1.found && res1.selected.courseId, 'stale')

    const res2 = selectReminderCourse([
      { courseId: 'stale', slug: 'stale', title: 'Stale', image: '', progress: 50, enrolledAt: TEN_DAYS_AGO, enrollmentCreatedAt: TEN_DAYS_AGO, lastCourseActivityAt: FOUR_DAYS_AGO, lastRemindedAt: null },
      { courseId: 'no-act', slug: 'no-act', title: 'NoAct', image: '', progress: 20, enrolledAt: YESTERDAY, enrollmentCreatedAt: YESTERDAY, lastCourseActivityAt: null, lastRemindedAt: null }
    ])
    assert.equal(res2.found && res2.selected.courseId, 'no-act')
  })

  await test('B3: IN_PROGRESS tie-breakers -> least recently reminded -> oldest Enrollment.createdAt -> courseId ASC', () => {
    const r1 = selectReminderCourse([
      { courseId: 'reminded', slug: 'r', title: 'R', image: '', progress: 40, enrolledAt: TEN_DAYS_AGO, enrollmentCreatedAt: TEN_DAYS_AGO, lastCourseActivityAt: FOUR_DAYS_AGO, lastRemindedAt: YESTERDAY },
      { courseId: 'never-rem', slug: 'n', title: 'N', image: '', progress: 40, enrolledAt: YESTERDAY, enrollmentCreatedAt: YESTERDAY, lastCourseActivityAt: FOUR_DAYS_AGO, lastRemindedAt: null }
    ])
    assert.equal(r1.found && r1.selected.courseId, 'never-rem')

    const r2 = selectReminderCourse([
      { courseId: 'newer', slug: 'newer', title: 'Newer', image: '', progress: 40, enrolledAt: TWO_DAYS_AGO, enrollmentCreatedAt: TWO_DAYS_AGO, lastCourseActivityAt: FOUR_DAYS_AGO, lastRemindedAt: null },
      { courseId: 'older', slug: 'older', title: 'Older', image: '', progress: 40, enrolledAt: TEN_DAYS_AGO, enrollmentCreatedAt: TEN_DAYS_AGO, lastCourseActivityAt: FOUR_DAYS_AGO, lastRemindedAt: null }
    ])
    assert.equal(r2.found && r2.selected.courseId, 'older')

    const r3 = selectReminderCourse([
      { courseId: 'zzz-course', slug: 'z', title: 'Z', image: '', progress: 40, enrolledAt: TEN_DAYS_AGO, enrollmentCreatedAt: TEN_DAYS_AGO, lastCourseActivityAt: FOUR_DAYS_AGO, lastRemindedAt: null },
      { courseId: 'aaa-course', slug: 'a', title: 'A', image: '', progress: 40, enrolledAt: TEN_DAYS_AGO, enrollmentCreatedAt: TEN_DAYS_AGO, lastCourseActivityAt: FOUR_DAYS_AGO, lastRemindedAt: null }
    ])
    assert.equal(r3.found && r3.selected.courseId, 'aaa-course')
  })

  await test('B4: NOT_STARTED priority -> least recently reminded -> oldest Enrollment.createdAt -> courseId ASC', () => {
    const r1 = selectReminderCourse([
      { courseId: 'c-rem', slug: 'c1', title: 'C1', image: '', progress: 0, enrolledAt: TEN_DAYS_AGO, enrollmentCreatedAt: TEN_DAYS_AGO, lastCourseActivityAt: null, lastRemindedAt: YESTERDAY },
      { courseId: 'c-unrem-new', slug: 'c2', title: 'C2', image: '', progress: 0, enrolledAt: TWO_DAYS_AGO, enrollmentCreatedAt: TWO_DAYS_AGO, lastCourseActivityAt: null, lastRemindedAt: null },
      { courseId: 'c-unrem-old', slug: 'c3', title: 'C3', image: '', progress: 0, enrolledAt: FOUR_DAYS_AGO, enrollmentCreatedAt: FOUR_DAYS_AGO, lastCourseActivityAt: null, lastRemindedAt: null }
    ])
    assert.equal(r1.found, true)
    assert.equal(r1.candidateCount, 3)
    assert.equal(r1.selected.courseId, 'c-unrem-old')
    assert.equal(r1.selected.selectionTier, 'NOT_STARTED')
  })

  await test('B5: Scheduled delivery updates UserCourseActivity.lastRemindedAt so next day rotates to course 2', async () => {
    const user = await createLearner()
    const c1 = await createCourse({ title: 'Rotate 1', slug: 'rotate-1' })
    const c2 = await createCourse({ title: 'Rotate 2', slug: 'rotate-2' })
    await prisma.enrollment.create({
      data: { userId: user.id, courseId: c1.id, status: EEnrollmentStatus.ACTIVE, progress: 0, enrolledAt: FOUR_DAYS_AGO, createdAt: FOUR_DAYS_AGO }
    })
    await prisma.enrollment.create({
      data: { userId: user.id, courseId: c2.id, status: EEnrollmentStatus.ACTIVE, progress: 0, enrolledAt: TWO_DAYS_AGO, createdAt: TWO_DAYS_AGO }
    })
    const setting = await createDueSetting(user.id, { channelInApp: true, channelEmail: false })

    // Day 1: c1 wins (older enrollment) -> lastRemindedAt recorded on UserCourseActivity
    const day1 = await runStudyReminderSweep({ referenceDate: REF_NOW })
    const o1 = day1.outcomes.find((o) => o.userId === user.id)
    assert.equal(o1?.selectedCourse?.courseId, c1.id)

    const act1 = await prisma.userCourseActivity.findUnique({ where: { userId_courseId: { userId: user.id, courseId: c1.id } } })
    assert.ok(act1?.lastRemindedAt)

    // Day 2: c2 wins (never reminded yet)
    await prisma.studyReminderSetting.update({ where: { id: setting.id }, data: { nextRunAt: new Date(NEXT_DAY.getTime() - 1000) } })
    const day2 = await runStudyReminderSweep({ referenceDate: NEXT_DAY })
    const o2 = day2.outcomes.find((o) => o.userId === user.id)
    assert.equal(o2?.selectedCourse?.courseId, c2.id)
  })

  // =========================================================================
  // CATEGORY C — COURSE-SPECIFIC ACTIVITY TRACKING
  // =========================================================================
  console.log('\n[Category C] Course-Specific Activity Tracking')

  await test('C1: markLessonCompleteService updates UserCourseActivity (LESSON_COMPLETED) for that course only', async () => {
    const user = await createLearner()
    const courseA = await createCourse({ slug: 'act-course-a' })
    const courseB = await createCourse({ slug: 'act-course-b' })
    const chapterA = await prisma.chapter.create({ data: { courseId: courseA.id, title: 'Ch 1', order: 1 } })
    const lesson1 = await prisma.lesson.create({
      data: { courseId: courseA.id, chapterId: chapterA.id, authorId: teacher.id, title: 'L1', slug: 'c1-l1', order: 1 }
    })
    await prisma.lesson.create({
      data: { courseId: courseA.id, chapterId: chapterA.id, authorId: teacher.id, title: 'L2', slug: 'c1-l2', order: 2 }
    })
    await prisma.enrollment.createMany({
      data: [
        { userId: user.id, courseId: courseA.id, status: EEnrollmentStatus.ACTIVE, progress: 0, enrolledAt: FOUR_DAYS_AGO },
        { userId: user.id, courseId: courseB.id, status: EEnrollmentStatus.ACTIVE, progress: 30, enrolledAt: FOUR_DAYS_AGO }
      ]
    })

    const res = await markLessonCompleteService({ userId: user.id, courseId: courseA.id, lessonId: lesson1.id })
    assert.equal(res.success, true)

    const actA = await prisma.userCourseActivity.findUnique({ where: { userId_courseId: { userId: user.id, courseId: courseA.id } } })
    const actB = await prisma.userCourseActivity.findUnique({ where: { userId_courseId: { userId: user.id, courseId: courseB.id } } })
    assert.ok(actA?.lastActivityAt)
    assert.equal(actA.lastActivityType, 'LESSON_COMPLETED')
    assert.equal(actB, null)
  })

  await test('C2: submitQuizService atomically updates UserCourseActivity (QUIZ_COMPLETED)', async () => {
    const user = await createLearner()
    const course = await createCourse({ slug: 'quiz-act-course' })
    await prisma.enrollment.create({
      data: { userId: user.id, courseId: course.id, status: EEnrollmentStatus.ACTIVE, progress: 40 }
    })
    const ch = await prisma.chapter.create({ data: { courseId: course.id, title: 'Q Ch 1', order: 1 } })
    const lesson = await prisma.lesson.create({
      data: { courseId: course.id, chapterId: ch.id, authorId: teacher.id, title: 'Q L1', slug: 'q-l1', order: 1 }
    })
    const quiz = await prisma.quiz.create({
      data: { title: 'Quiz 1', courseId: course.id, lessonId: lesson.id, createdById: teacher.id }
    })
    const q = await prisma.question.create({
      data: { quizId: quiz.id, title: '2+2?', answer: '4', points: 1 }
    })

    const subRes = await submitQuizService({
      userId: user.id,
      quizId: quiz.id,
      answers: [{ question: q.id, selectedAnswer: '4' }]
    })
    assert.equal(subRes.success, true)

    const act = await prisma.userCourseActivity.findUnique({ where: { userId_courseId: { userId: user.id, courseId: course.id } } })
    assert.ok(act?.lastActivityAt)
    assert.equal(act.lastActivityType, 'QUIZ_COMPLETED')
  })

  await test('C3: CODING_EXERCISE_COMPLETED updates lastActivityAt and never regresses on older events', async () => {
    const user = await createLearner()
    const course = await createCourse({ slug: 'coding-act-course' })
    await recordCourseLearningActivityService({
      userId: user.id,
      courseId: course.id,
      activityType: 'CODING_EXERCISE_COMPLETED',
      activityAt: YESTERDAY
    })
    await recordCourseLearningActivityService({
      userId: user.id,
      courseId: course.id,
      activityType: 'CODING_EXERCISE_COMPLETED',
      activityAt: FOUR_DAYS_AGO
    })
    const act = await prisma.userCourseActivity.findUnique({ where: { userId_courseId: { userId: user.id, courseId: course.id } } })
    assert.equal(act?.lastActivityAt?.getTime(), YESTERDAY.getTime())
  })

  await test('C4: Studying Course A today does NOT suppress reminders for Course B (stale 4 days -> INACTIVITY_NUDGE)', async () => {
    const user = await createLearner({ currentStreak: 3, lastActivityAt: REF_NOW })
    const courseA = await createCourse({ title: 'Course A Studied Today', slug: 'iso-course-a' })
    const courseB = await createCourse({ title: 'Course B Neglected', slug: 'iso-course-b' })

    await prisma.enrollment.createMany({
      data: [
        { userId: user.id, courseId: courseA.id, status: EEnrollmentStatus.ACTIVE, progress: 50, enrolledAt: TEN_DAYS_AGO },
        { userId: user.id, courseId: courseB.id, status: EEnrollmentStatus.ACTIVE, progress: 30, enrolledAt: TEN_DAYS_AGO }
      ]
    })
    await recordCourseLearningActivityService({ userId: user.id, courseId: courseA.id, activityType: 'LESSON_COMPLETED', activityAt: REF_NOW })
    await recordCourseLearningActivityService({ userId: user.id, courseId: courseB.id, activityType: 'LESSON_COMPLETED', activityAt: FOUR_DAYS_AGO })

    const preview = await getStudyReminderPreviewTargetService(user.id, REF_NOW)
    assert.equal(preview.data?.selectedCourse?.courseId, courseB.id)
    assert.equal(preview.data?.projectedTriggerType, 'INACTIVITY_NUDGE')
    assert.equal(preview.data?.wouldSkipReason, null)
  })

  await test('C5: Single course studied today skips with COURSE_STUDIED_TODAY; browsing/preview creates 0 activity rows', async () => {
    const user = await createLearner({ lastActivityAt: REF_NOW })
    const course = await createCourse({ slug: 'single-studied-today' })
    await prisma.enrollment.create({
      data: { userId: user.id, courseId: course.id, status: EEnrollmentStatus.ACTIVE, progress: 45, enrolledAt: FOUR_DAYS_AGO }
    })
    await recordCourseLearningActivityService({ userId: user.id, courseId: course.id, activityType: 'LESSON_COMPLETED', activityAt: REF_NOW })
    await createDueSetting(user.id)

    const summary = await runStudyReminderSweep({
      referenceDate: REF_NOW,
      deps: { emailSender: async () => { throw new Error('Should not send email when studied today') } }
    })
    const outcome = summary.outcomes.find((o) => o.userId === user.id)
    assert.equal(outcome?.outcome, 'SKIPPED')
    assert.equal(outcome?.skipReason, 'COURSE_STUDIED_TODAY')

    const browserUser = await createLearner()
    const browseCourse = await createCourse({ slug: 'browse-no-act' })
    await prisma.enrollment.create({
      data: { userId: browserUser.id, courseId: browseCourse.id, status: EEnrollmentStatus.ACTIVE, progress: 0, enrolledAt: TWO_DAYS_AGO }
    })
    await getStudyReminderPreviewTargetService(browserUser.id, REF_NOW)
    const count = await prisma.userCourseActivity.count({ where: { userId: browserUser.id } })
    assert.equal(count, 0)
  })

  // =========================================================================
  // CATEGORY D — MULTI-CHANNEL DELIVERY, FAILOVER, DEDUP & RECOVERY
  // =========================================================================
  console.log('\n[Category D] Multi-Channel Consistency, Failover, Dedup & Recovery')

  await test('D1: IN_APP only delivers 1 notification (/courses/:slug) and 0 emails', async () => {
    const user = await createLearner()
    const course = await createCourse({ title: 'React Deep Dive', slug: 'react-deep-dive' })
    await prisma.enrollment.create({
      data: { userId: user.id, courseId: course.id, status: EEnrollmentStatus.ACTIVE, progress: 25, enrolledAt: YESTERDAY }
    })
    await createDueSetting(user.id, { channelInApp: true, channelEmail: false })
    let emailCalls = 0
    const summary = await runStudyReminderSweep({
      referenceDate: REF_NOW,
      deps: { emailSender: async () => { emailCalls++ } }
    })
    const outcome = summary.outcomes.find((o) => o.userId === user.id)
    assert.equal(outcome?.outcome, 'DELIVERED')
    assert.equal(emailCalls, 0)
    const notif = await prisma.notification.findFirst({ where: { receiverId: user.id, type: ENotificationType.STUDY_REMINDER } })
    assert.ok(notif)
    assert.equal(notif.relatedId, course.id)
    const meta = notif.metadata as Record<string, unknown>
    assert.equal(meta.targetUrl, '/courses/react-deep-dive')
  })

  await test('D2: EMAIL only sends HTML-escaped email with /courses/:slug CTA (0 notifications, zero /roadmap)', async () => {
    const user = await createLearner({ username: '<b>Evil_User</b>' })
    const course = await createCourse({ title: 'Node <script>alert(1)</script> Pro', slug: 'node-pro' })
    await prisma.enrollment.create({
      data: { userId: user.id, courseId: course.id, status: EEnrollmentStatus.ACTIVE, progress: 40, enrolledAt: YESTERDAY }
    })
    await createDueSetting(user.id, { channelInApp: false, channelEmail: true })

    const emails: Array<{ to: string; subject: string; html?: string; text?: string }> = []
    const summary = await runStudyReminderSweep({
      referenceDate: REF_NOW,
      deps: { emailSender: async (opts) => { emails.push(opts) } }
    })
    const outcome = summary.outcomes.find((o) => o.userId === user.id)
    assert.equal(outcome?.outcome, 'DELIVERED')
    assert.equal(emails.length, 1)
    assert.ok(emails[0].html?.includes('https://tmdemy.test/courses/node-pro'))
    assert.ok(!emails[0].html?.includes('/roadmap'))
    assert.ok(!emails[0].html?.includes('<script>'))
    assert.ok(emails[0].html?.includes('&lt;script&gt;'))
    assert.ok(emails[0].html?.includes('&lt;b&gt;Evil_User&lt;/b&gt;'))
    const notifs = await prisma.notification.count({ where: { receiverId: user.id } })
    assert.equal(notifs, 0)
  })

  await test('D3: Both IN_APP and EMAIL receive exact same selectedCourseId and /courses/:slug CTA', async () => {
    const user = await createLearner()
    const cOlder = await createCourse({ title: 'Shared Course Target', slug: 'shared-course-target' })
    const cNewer = await createCourse({ title: 'Secondary Course', slug: 'secondary-course' })
    await prisma.enrollment.createMany({
      data: [
        { userId: user.id, courseId: cOlder.id, status: EEnrollmentStatus.ACTIVE, progress: 50, enrolledAt: TEN_DAYS_AGO },
        { userId: user.id, courseId: cNewer.id, status: EEnrollmentStatus.ACTIVE, progress: 60, enrolledAt: YESTERDAY }
      ]
    })
    await recordCourseLearningActivityService({ userId: user.id, courseId: cOlder.id, activityType: 'LESSON_COMPLETED', activityAt: FOUR_DAYS_AGO })
    await recordCourseLearningActivityService({ userId: user.id, courseId: cNewer.id, activityType: 'LESSON_COMPLETED', activityAt: YESTERDAY })
    await createDueSetting(user.id, { channelInApp: true, channelEmail: true })

    const emails: Array<{ html?: string }> = []
    const summary = await runStudyReminderSweep({
      referenceDate: REF_NOW,
      deps: { emailSender: async (opts) => { emails.push(opts) } }
    })
    const outcome = summary.outcomes.find((o) => o.userId === user.id)
    assert.equal(outcome?.outcome, 'DELIVERED')
    assert.equal(outcome?.selectedCourse?.courseId, cOlder.id)

    const deliveries = await prisma.studyReminderDelivery.findMany({ where: { userId: user.id } })
    assert.equal(deliveries.length, 2)
    assert.equal(deliveries[0].selectedCourseId, cOlder.id)
    assert.equal(deliveries[1].selectedCourseId, cOlder.id)
    assert.ok(emails[0].html?.includes('/courses/shared-course-target'))
  })

  await test('D4: Fail-open SMTP failure -> IN_APP succeeds, retry retries only EMAIL, capped at 3 attempts', async () => {
    const user = await createLearner()
    const course = await createCourse({ slug: 'failover-course' })
    await prisma.enrollment.create({
      data: { userId: user.id, courseId: course.id, status: EEnrollmentStatus.ACTIVE, progress: 20, enrolledAt: YESTERDAY }
    })
    const setting = await createDueSetting(user.id, { channelInApp: true, channelEmail: true })

    const s1 = await runStudyReminderSweep({
      referenceDate: REF_NOW,
      deps: { emailSender: async () => { throw new Error('SMTP auth failed with secret_pwd_123') } }
    })
    const o1 = s1.outcomes.find((o) => o.userId === user.id)
    assert.equal(o1?.outcome, 'PARTIAL_FAILURE')
    const emailRow1 = await prisma.studyReminderDelivery.findFirst({ where: { userId: user.id, channel: 'EMAIL' } })
    assert.equal(emailRow1?.status, 'FAILED')
    assert.equal(emailRow1?.attemptCount, 1)
    assert.ok(!emailRow1?.skipOrFailureReason?.includes('secret_pwd_123'))

    // Retry 2: IN_APP must NOT re-send; EMAIL retried
    await prisma.studyReminderSetting.update({ where: { id: setting.id }, data: { nextRunAt: new Date(REF_NOW.getTime() - 1000) } })
    await runStudyReminderSweep({
      referenceDate: REF_NOW,
      deps: { emailSender: async () => { throw new Error('SMTP timeout 2') } }
    })
    assert.equal(await prisma.notification.count({ where: { receiverId: user.id } }), 1)

    // Retry 3: hits cap 3
    await prisma.studyReminderSetting.update({ where: { id: setting.id }, data: { nextRunAt: new Date(REF_NOW.getTime() - 1000) } })
    await runStudyReminderSweep({
      referenceDate: REF_NOW,
      deps: { emailSender: async () => { throw new Error('SMTP timeout 3') } }
    })
    const emailRow3 = await prisma.studyReminderDelivery.findFirst({ where: { userId: user.id, channel: 'EMAIL' } })
    assert.equal(emailRow3?.attemptCount, 3)

    // Attempt 4: blocked by MAX_RETRIES_EXCEEDED
    let attempt4Called = false
    await prisma.studyReminderSetting.update({ where: { id: setting.id }, data: { nextRunAt: new Date(REF_NOW.getTime() - 1000) } })
    await runStudyReminderSweep({
      referenceDate: REF_NOW,
      deps: { emailSender: async () => { attempt4Called = true } }
    })
    assert.equal(attempt4Called, false)
  })

  await test('D5: Abandoned CLAIMED (>5 min) is recovered & delivered; fresh CLAIMED (<5 min) is skipped', async () => {
    const userStale = await createLearner()
    const userFresh = await createLearner()
    const course = await createCourse({ slug: 'recovery-course' })
    await prisma.enrollment.createMany({
      data: [
        { userId: userStale.id, courseId: course.id, status: EEnrollmentStatus.ACTIVE, progress: 30, enrolledAt: YESTERDAY },
        { userId: userFresh.id, courseId: course.id, status: EEnrollmentStatus.ACTIVE, progress: 30, enrolledAt: YESTERDAY }
      ]
    })
    const setStale = await createDueSetting(userStale.id, { channelInApp: true, channelEmail: false })
    const setFresh = await createDueSetting(userFresh.id, { channelInApp: true, channelEmail: false })

    await prisma.studyReminderDelivery.create({
      data: {
        userId: userStale.id,
        settingId: setStale.id,
        selectedCourseId: course.id,
        reminderType: 'DAILY_STUDY',
        channel: 'IN_APP',
        periodKey: '2026-11-30',
        status: 'CLAIMED',
        attemptCount: 1,
        claimedAt: new Date(REF_NOW.getTime() - 6 * 60 * 1000)
      }
    })
    await prisma.studyReminderDelivery.create({
      data: {
        userId: userFresh.id,
        settingId: setFresh.id,
        selectedCourseId: course.id,
        reminderType: 'DAILY_STUDY',
        channel: 'IN_APP',
        periodKey: '2026-11-30',
        status: 'CLAIMED',
        attemptCount: 1,
        claimedAt: new Date(REF_NOW.getTime() - 60 * 1000)
      }
    })

    const summary = await runStudyReminderSweep({ referenceDate: REF_NOW })
    const outStale = summary.outcomes.find((o) => o.userId === userStale.id)
    const outFresh = summary.outcomes.find((o) => o.userId === userFresh.id)
    assert.equal(outStale?.outcome, 'DELIVERED')
    assert.equal(outStale?.channels[0].attemptCount, 2)
    assert.equal(outFresh?.outcome, 'DUPLICATE')
  })

  await test('D6: Trigger Priority (INACTIVITY_NUDGE > STREAK_AT_RISK [diff===1 only] > DAILY_STUDY)', async () => {
    const course = await createCourse({ slug: 'trigger-prio-course' })

    const u1 = await createLearner({ currentStreak: 5, lastActivityAt: YESTERDAY })
    await prisma.enrollment.create({ data: { userId: u1.id, courseId: course.id, status: EEnrollmentStatus.ACTIVE, progress: 20, enrolledAt: TEN_DAYS_AGO } })
    await recordCourseLearningActivityService({ userId: u1.id, courseId: course.id, activityType: 'LESSON_COMPLETED', activityAt: FOUR_DAYS_AGO })
    assert.equal((await getStudyReminderPreviewTargetService(u1.id, REF_NOW)).data?.projectedTriggerType, 'INACTIVITY_NUDGE')

    const u2 = await createLearner({ currentStreak: 5, lastActivityAt: YESTERDAY })
    await prisma.enrollment.create({ data: { userId: u2.id, courseId: course.id, status: EEnrollmentStatus.ACTIVE, progress: 20, enrolledAt: TEN_DAYS_AGO } })
    await recordCourseLearningActivityService({ userId: u2.id, courseId: course.id, activityType: 'LESSON_COMPLETED', activityAt: YESTERDAY })
    assert.equal((await getStudyReminderPreviewTargetService(u2.id, REF_NOW)).data?.projectedTriggerType, 'STREAK_AT_RISK')

    // Streak already broken (2 days ago) -> DAILY_STUDY
    const u3 = await createLearner({ currentStreak: 5, lastActivityAt: TWO_DAYS_AGO })
    await prisma.enrollment.create({ data: { userId: u3.id, courseId: course.id, status: EEnrollmentStatus.ACTIVE, progress: 20, enrolledAt: TEN_DAYS_AGO } })
    await recordCourseLearningActivityService({ userId: u3.id, courseId: course.id, activityType: 'LESSON_COMPLETED', activityAt: TWO_DAYS_AGO })
    assert.equal((await getStudyReminderPreviewTargetService(u3.id, REF_NOW)).data?.projectedTriggerType, 'DAILY_STUDY')
  })

  // =========================================================================
  // CATEGORY E — SCHEDULING, LOCKING, WORKER LIFECYCLE & REST APIs
  // =========================================================================
  console.log('\n[Category E] Scheduling, Locking, Worker Lifecycle & REST APIs')

  await test('E1: Schedule calculator in Asia/Ho_Chi_Minh respects time-of-day and ISO weekday filters', () => {
    const beforeRun = computeNextReminderRunAt('20:00', [1, 3, 5], new Date('2026-11-30T12:00:00.000Z'), true)
    assert.equal(beforeRun?.toISOString(), '2026-11-30T13:00:00.000Z')

    const afterRun = computeNextReminderRunAt('20:00', [1, 3, 5], new Date('2026-11-30T13:05:00.000Z'), true)
    assert.equal(afterRun?.toISOString(), '2026-12-02T13:00:00.000Z')
  })

  await test('E2: Disabled & future settings ignored; due setting advances nextRunAt & clears lock', async () => {
    const uDisabled = await createLearner()
    const uFuture = await createLearner()
    const uDue = await createLearner()
    const course = await createCourse({ slug: 'sched-course' })
    await prisma.enrollment.createMany({
      data: [
        { userId: uDisabled.id, courseId: course.id, status: EEnrollmentStatus.ACTIVE, progress: 10, enrolledAt: YESTERDAY },
        { userId: uFuture.id, courseId: course.id, status: EEnrollmentStatus.ACTIVE, progress: 10, enrolledAt: YESTERDAY },
        { userId: uDue.id, courseId: course.id, status: EEnrollmentStatus.ACTIVE, progress: 10, enrolledAt: YESTERDAY }
      ]
    })
    await createDueSetting(uDisabled.id, { isEnabled: false })
    await createDueSetting(uFuture.id, { isEnabled: true, nextRunAt: new Date(REF_NOW.getTime() + 3600_000) })
    const sDue = await createDueSetting(uDue.id, { isEnabled: true, channelInApp: true, channelEmail: false })

    const summary = await runStudyReminderSweep({ referenceDate: REF_NOW })
    assert.equal(summary.outcomes.some((o) => o.userId === uDisabled.id), false)
    assert.equal(summary.outcomes.some((o) => o.userId === uFuture.id), false)
    assert.equal(summary.outcomes.some((o) => o.userId === uDue.id), true)

    const updated = await prisma.studyReminderSetting.findUnique({ where: { id: sDue.id } })
    assert.ok(updated?.nextRunAt && updated.nextRunAt.getTime() > REF_NOW.getTime())
    assert.equal(updated?.processingLockedAt, null)
    assert.equal(updated?.processingLockId, null)
    assert.ok(updated?.lastRemindedAt)
  })

  await test('E3: Distributed lock contention -> only 1 worker acquires lock & delivers once', async () => {
    const user = await createLearner()
    const course = await createCourse({ slug: 'lock-race-course' })
    await prisma.enrollment.create({
      data: { userId: user.id, courseId: course.id, status: EEnrollmentStatus.ACTIVE, progress: 15, enrolledAt: YESTERDAY }
    })
    await createDueSetting(user.id, { channelInApp: true, channelEmail: false })

    const dueList = await findDueStudyReminderSettings(REF_NOW, 50)
    const due = dueList.find((d) => d.userId === user.id)
    assert.ok(due)
    const batchMap = await findReminderBatchDataForUsers([user.id])
    const batchData = batchMap.get(user.id)!

    const [r1, r2] = await Promise.all([
      executeStudyReminderForDueSetting({ dueSetting: due, batchData, referenceDate: REF_NOW }),
      executeStudyReminderForDueSetting({ dueSetting: due, batchData, referenceDate: REF_NOW })
    ])
    assert.equal([r1, r2].filter((r) => r.lockAcquired).length, 1)
    assert.equal(await prisma.notification.count({ where: { receiverId: user.id } }), 1)
  })

  await test('E4: Overlap guard & graceful start/stop worker lifecycle', async () => {
    const user = await createLearner()
    const course = await createCourse({ slug: 'overlap-course' })
    await prisma.enrollment.create({
      data: { userId: user.id, courseId: course.id, status: EEnrollmentStatus.ACTIVE, progress: 10, enrolledAt: YESTERDAY }
    })
    await createDueSetting(user.id, { channelInApp: false, channelEmail: true })

    const p1 = runStudyReminderSweep({
      referenceDate: REF_NOW,
      deps: {
        emailSender: async () => {
          await new Promise((resolve) => setTimeout(resolve, 60))
        }
      }
    })
    const p2 = runStudyReminderSweep({ referenceDate: REF_NOW })
    const [sum1, sum2] = await Promise.all([p1, p2])
    assert.ok(sum1.dueCount >= 1)
    assert.equal(sum2.dueCount, 0)

    assert.equal(isStudyReminderWorkerRunning(), false)
    startStudyReminderWorker()
    assert.equal(isStudyReminderWorkerRunning(), true)
    await stopStudyReminderWorker()
    assert.equal(isStudyReminderWorkerRunning(), false)
  })

  await test('E5: Test-trigger uses TEST:<uuid> key, preserves nextRunAt & skips when no eligible enrollment', async () => {
    // 1. No enrollment -> SKIPPED (NO_ELIGIBLE_ENROLLMENT), targetUrl === null, 0 notifications
    const uEmpty = await createLearner()
    const emptyTest = await triggerTestStudyReminderService(uEmpty.id, { referenceDate: REF_NOW })
    assert.equal(emptyTest.success, true)
    assert.equal(emptyTest.data?.outcome, 'SKIPPED')
    assert.equal(emptyTest.data?.skipReason, 'NO_ELIGIBLE_ENROLLMENT')
    assert.equal(emptyTest.data?.targetUrl, null)
    assert.equal(emptyTest.data?.courseId, null)
    assert.equal(emptyTest.data?.courseSlug, null)
    assert.ok(emptyTest.data?.periodKey.startsWith('TEST:'))
    assert.equal(await prisma.notification.count({ where: { receiverId: uEmpty.id } }), 0)

    // 2. With eligible enrollment -> delivers isolated TEST:* and does NOT block scheduled run
    const user = await createLearner()
    const course = await createCourse({ slug: 'test-iso-course' })
    await prisma.enrollment.create({
      data: { userId: user.id, courseId: course.id, status: EEnrollmentStatus.ACTIVE, progress: 50, enrolledAt: YESTERDAY }
    })
    const initialNextRun = new Date(REF_NOW.getTime() - 5000)
    const setting = await createDueSetting(user.id, { channelInApp: true, channelEmail: false, nextRunAt: initialNextRun })

    const testRes = await triggerTestStudyReminderService(user.id, { referenceDate: REF_NOW })
    assert.equal(testRes.data?.outcome, 'DELIVERED')
    assert.ok(testRes.data?.periodKey.startsWith('TEST:'))

    const afterTest = await prisma.studyReminderSetting.findUnique({ where: { id: setting.id } })
    assert.equal(afterTest?.nextRunAt?.getTime(), initialNextRun.getTime())

    const sweepRes = await runStudyReminderSweep({ referenceDate: REF_NOW })
    const schedOut = sweepRes.outcomes.find((o) => o.userId === user.id)
    assert.equal(schedOut?.outcome, 'DELIVERED')
    assert.equal(schedOut?.periodKey, '2026-11-30')
  })

  await test('E6: Full HTTP REST API (/api/study-reminders/{settings,history,test-trigger,preview-target})', async () => {
    const app = createApp()
    const server = http.createServer(app)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address()
    assert.ok(addr && typeof addr === 'object')
    const baseUrl = `http://127.0.0.1:${addr.port}`

    try {
      const user = await createLearner()
      const course = await createCourse({ title: 'API Contract Course', slug: 'api-contract-course' })
      await prisma.enrollment.create({
        data: { userId: user.id, courseId: course.id, status: EEnrollmentStatus.ACTIVE, progress: 40, enrolledAt: YESTERDAY }
      })
      // Sign production-format JWT payload containing ONLY `{ userId }` (no `id` or `_id`)
      const token = jwt.sign(
        { userId: user.id, role: user.role, email: user.email },
        process.env.JWT_SECRECT_ACCESS_TOKEN || 'test-access-secret-v2',
        { expiresIn: '1h' }
      )
      const authHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }

      // 1. Unauthenticated -> 401
      const unauth = await fetch(`${baseUrl}/api/study-reminders/settings`)
      assert.equal(unauth.status, 401)

      // 2. GET /settings -> 200 + private, no-store
      const getRes = await fetch(`${baseUrl}/api/study-reminders/settings`, { headers: authHeaders })
      assert.equal(getRes.status, 200)
      assert.equal(getRes.headers.get('cache-control'), 'private, no-store')

      // 3. PUT /settings invalid (enabled with both channels disabled) -> 400
      const badPut = await fetch(`${baseUrl}/api/study-reminders/settings`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ isEnabled: true, channelInApp: false, channelEmail: false })
      })
      assert.equal(badPut.status, 400)

      // 4. PUT /settings valid -> 200
      const goodPut = await fetch(`${baseUrl}/api/study-reminders/settings`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ isEnabled: true, reminderTime: '20:30', daysOfWeek: [1, 3, 5], channelInApp: true, channelEmail: false })
      })
      assert.equal(goodPut.status, 200)
      const goodBody = (await goodPut.json()) as { data: { isEnabled: boolean; reminderTime: string } }
      assert.equal(goodBody.data.isEnabled, true)
      assert.equal(goodBody.data.reminderTime, '20:30')

      // 5. GET /preview-target -> 200 + exact prioritized enrolled course & explanation
      const previewRes = await fetch(`${baseUrl}/api/study-reminders/preview-target`, { headers: authHeaders })
      assert.equal(previewRes.status, 200)
      assert.equal(previewRes.headers.get('cache-control'), 'private, no-store')
      const previewBody = (await previewRes.json()) as {
        data: { selectedCourse: { ctaUrl: string; slug: string }; selectionExplanation: string }
      }
      assert.equal(previewBody.data.selectedCourse.slug, 'api-contract-course')
      assert.equal(previewBody.data.selectedCourse.ctaUrl, '/courses/api-contract-course')
      assert.ok(previewBody.data.selectionExplanation.length > 0)

      // 6. POST /test-trigger -> 200 + TEST:<uuid> + targetUrl === '/courses/:slug'
      const testRes = await fetch(`${baseUrl}/api/study-reminders/test-trigger`, {
        method: 'POST',
        headers: authHeaders
      })
      assert.equal(testRes.status, 200)
      const testBody = (await testRes.json()) as {
        data: {
          outcome: string
          periodKey: string
          targetUrl: string | null
          courseId: string | null
          courseSlug: string | null
          selectedCourse: { slug: string; ctaUrl: string }
        }
      }
      assert.equal(testBody.data.outcome, 'DELIVERED')
      assert.ok(testBody.data.periodKey.startsWith('TEST:'))
      assert.equal(testBody.data.targetUrl, '/courses/api-contract-course')
      assert.equal(testBody.data.courseId, course.id)
      assert.equal(testBody.data.courseSlug, 'api-contract-course')
      assert.equal(testBody.data.selectedCourse.slug, 'api-contract-course')
      assert.equal(testBody.data.selectedCourse.ctaUrl, '/courses/api-contract-course')

      // 7. GET /history -> 200 + 1 row with selectedCourse
      const histRes = await fetch(`${baseUrl}/api/study-reminders/history?limit=10`, { headers: authHeaders })
      assert.equal(histRes.status, 200)
      const histBody = (await histRes.json()) as { data: Array<{ selectedCourse: { slug: string } }> }
      assert.equal(histBody.data.length, 1)
      assert.equal(histBody.data[0].selectedCourse.slug, 'api-contract-course')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  // =========================================================================
  // CATEGORY F — REGRESSION & SCHEMA INTEGRITY
  // =========================================================================
  console.log('\n[Category F] Regression & Schema Integrity')

  await test('F1: Exact V2 tables exist in PostgreSQL (study_reminder_settings, user_course_activities, study_reminder_deliveries)', async () => {
    const rows = await prisma.$queryRawUnsafe<Array<{ table_name: string }>>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('study_reminder_settings', 'study_reminder_deliveries', 'user_course_activities', 'study_reminder_v2_settings', 'study_reminder_v2_deliveries')`
    )
    const names = new Set(rows.map((r) => r.table_name))
    assert.equal(names.has('study_reminder_settings'), true)
    assert.equal(names.has('study_reminder_deliveries'), true)
    assert.equal(names.has('user_course_activities'), true)
    assert.equal(names.has('study_reminder_v2_settings'), false)
    assert.equal(names.has('study_reminder_v2_deliveries'), false)
  })

  await test('F2: Service input validation rejects invalid UUIDs safely', async () => {
    assert.equal((await updateStudyReminderSettingsService('not-a-uuid', { isEnabled: true })).statusCode, 400)
    assert.equal((await getStudyReminderHistoryService('not-a-uuid', 10)).statusCode, 400)
  })

  await prisma.$disconnect()

  console.log(`\n====================================================================`)
  console.log(`REM-V2 STUDY REMINDER TEST SUMMARY: PASSED ${passed} / ${passed + failed} | FAILED ${failed}`)
  console.log(`====================================================================`)
  if (failed > 0) {
    process.exit(1)
  }
}

if (IS_WORKER) {
  runWorkerTests().catch((err) => {
    console.error('[REM-V2 Suite] Worker fatal error:', err)
    process.exit(1)
  })
} else {
  runParentOrchestrator().catch((err) => {
    console.error('[REM-V2 Suite] Orchestrator fatal error:', err)
    process.exit(1)
  })
}
