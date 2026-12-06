import { prisma, PrismaTransactionClient } from '~/config/prisma'
import { CourseActivityType } from '~/models/studyReminder.model'
import {
  BUSINESS_TIMEZONE,
  STREAK_MILESTONE_THRESHOLDS,
  StreakCalendarDay,
  StreakCalendarDayStatus,
  StreakMilestones,
  StreakWeeklyDayStatus,
  WeeklyActivityDay,
  XP_REWARDS,
  XPTransactionType
} from '~/models/xp.model'
import {
  createXPTransactionIfNotExists,
  findUserDailyStreakLogsByDateRange,
  getUserStreakInfo,
  getUserStreakInfoForUpdate,
  updateUserStreakAndXp,
  upsertUserDailyStreakLog,
  UserDailyStreakLogPayload
} from '~/repositories/xp.repository'
import { recordCourseLearningActivityService } from '~/services/studyReminderActivity.service'
import { buildDailyStreakEventKey } from '~/services/xp.service'
import { ServiceResponse } from '~/types/type'
import { isValidUUID } from '~/utils/uuid'

/**
 * TMDEMY — STREAK & MEANINGFUL LEARNING ACTIVITY ENGINE (V2 PHASE 2)
 *
 * Single Source of Truth for:
 * - Asia/Ho_Chi_Minh (UTC+7) calendar date boundaries & weekly/calendar grids
 * - Read-time effective streak computation (`computeEffectiveStreakState`)
 * - Milestone progression (`computeStreakMilestones`)
 * - Row-locked (`FOR UPDATE`), `25P02`-safe, monotonic streak recording (`recordLearningActivityStreak`)
 * - Unified meaningful learning activity orchestration (`recordMeaningfulLearningActivity`)
 *   with strict canonical lock ordering:
 *   users(id) FOR UPDATE -> user_course_activities(userId, courseId) -> user_daily_streak_logs(userId, activityDate)
 */

const MS_PER_DAY = 1000 * 60 * 60 * 24
const VIETNAMESE_DAY_LABELS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'] as const
export type VietnameseDayLabel = (typeof VIETNAMESE_DAY_LABELS)[number]

/**
 * Format a Date into YYYY-MM-DD string in Asia/Ho_Chi_Minh timezone.
 */
export function getHoChiMinhDateString(date: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIMEZONE }).format(date)
}

/**
 * Shift a YYYY-MM-DD calendar date by `deltaDays` days cleanly in UTC calendar arithmetic.
 */
export function shiftYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number)
  const shifted = new Date(Date.UTC(y, m - 1, d + deltaDays))
  const yy = shifted.getUTCFullYear()
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(shifted.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

/**
 * Return Vietnamese weekday label (`T2`..`T7`, `CN`) for a YYYY-MM-DD calendar date.
 */
export function getVietnameseDayLabel(ymd: string): VietnameseDayLabel {
  const [y, m, d] = ymd.split('-').map(Number)
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  return VIETNAMESE_DAY_LABELS[dow]
}

/**
 * Compute Monday (`T2`) through Sunday (`CN`) YYYY-MM-DD dates for the week containing `todayYmd`.
 */
export function getCurrentWeekDates(todayYmd: string): {
  weekStartYmd: string
  weekEndYmd: string
  dates: string[]
} {
  const [y, m, d] = todayYmd.split('-').map(Number)
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay() // 0 = Sun, 1 = Mon, ..., 6 = Sat
  const mondayOffset = dow === 0 ? -6 : 1 - dow
  const weekStartYmd = shiftYmd(todayYmd, mondayOffset)
  const dates: string[] = []
  for (let i = 0; i < 7; i++) {
    dates.push(shiftYmd(weekStartYmd, i))
  }
  return {
    weekStartYmd,
    weekEndYmd: dates[6],
    dates
  }
}

/**
 * Pure deterministic milestone calculation across [3, 7, 14, 30, 60, 100].
 */
export function computeStreakMilestones(effectiveCurrentStreak: number, longestStreak: number): StreakMilestones {
  const safeCurrent = Math.max(0, Math.trunc(effectiveCurrentStreak || 0))
  const safeBest = Math.max(safeCurrent, Math.max(0, Math.trunc(longestStreak || 0)))
  const thresholds = [...STREAK_MILESTONE_THRESHOLDS]
  const achievedMilestones = thresholds.filter((threshold) => threshold <= safeBest)
  const nextMilestone = thresholds.find((threshold) => threshold > safeCurrent) ?? null
  const daysToNextMilestone = nextMilestone !== null ? nextMilestone - safeCurrent : 0

  return {
    thresholds,
    achievedMilestones,
    nextMilestone,
    daysToNextMilestone
  }
}

/**
 * Assemble the 7-day Monday..Sunday (`T2..CN`) weekly activity array for `GET /api/users/me/streak`.
 */
export function buildWeeklyActivity(todayYmd: string, logs: UserDailyStreakLogPayload[]): WeeklyActivityDay[] {
  const { dates } = getCurrentWeekDates(todayYmd)
  const logsByDate = new Map<string, UserDailyStreakLogPayload>()
  for (const log of logs) {
    logsByDate.set(log.activityDate, log)
  }

  return dates.map((date) => {
    const log = logsByDate.get(date)
    let status: StreakWeeklyDayStatus
    if (log) {
      status = log.status === 'FROZEN' ? StreakWeeklyDayStatus.FROZEN : StreakWeeklyDayStatus.COMPLETED
    } else if (date < todayYmd) {
      status = StreakWeeklyDayStatus.MISSED
    } else if (date === todayYmd) {
      status = StreakWeeklyDayStatus.TODAY_PENDING
    } else {
      status = StreakWeeklyDayStatus.FUTURE
    }

    return {
      date,
      dayLabel: getVietnameseDayLabel(date),
      status,
      activityCount: log ? log.activityCount : 0,
      lessonCount: log ? log.lessonCount : 0,
      quizCount: log ? log.quizCount : 0,
      codingCount: log ? log.codingCount : 0,
      xpAwarded: log ? log.xpAwarded : 0,
      isToday: date === todayYmd
    }
  })
}

/**
 * Assemble the inclusive `startDate..endDate` calendar array for `GET /api/users/me/streak/calendar`.
 */
export function buildCalendarDays(
  startDate: string,
  totalDays: number,
  todayYmd: string,
  logs: UserDailyStreakLogPayload[]
): StreakCalendarDay[] {
  const logsByDate = new Map<string, UserDailyStreakLogPayload>()
  for (const log of logs) {
    logsByDate.set(log.activityDate, log)
  }

  const result: StreakCalendarDay[] = []
  for (let i = 0; i < totalDays; i++) {
    const date = shiftYmd(startDate, i)
    const log = logsByDate.get(date)
    let status: StreakCalendarDayStatus
    if (log) {
      status = log.status === 'FROZEN' ? 'FROZEN' : 'COMPLETED'
    } else if (date === todayYmd) {
      status = 'TODAY_PENDING'
    } else {
      status = 'MISSED'
    }

    result.push({
      date,
      dayLabel: getVietnameseDayLabel(date),
      status,
      streakDayNumber: log ? log.streakDayNumber : 0,
      activityCount: log ? log.activityCount : 0,
      lessonCount: log ? log.lessonCount : 0,
      quizCount: log ? log.quizCount : 0,
      codingCount: log ? log.codingCount : 0,
      xpAwarded: log ? log.xpAwarded : 0,
      isToday: date === todayYmd
    })
  }

  return result
}

/**
 * Calculate difference in calendar days between two YYYY-MM-DD date strings.
 * Returns > 0 if toYmd is after fromYmd, 0 if same day, < 0 if earlier.
 */
export function getDayDifference(fromYmd: string, toYmd: string): number {
  const [y1, m1, d1] = fromYmd.split('-').map(Number)
  const [y2, m2, d2] = toYmd.split('-').map(Number)
  const utc1 = Date.UTC(y1, m1 - 1, d1)
  const utc2 = Date.UTC(y2, m2 - 1, d2)
  return Math.round((utc2 - utc1) / MS_PER_DAY)
}

/**
 * Compute end-of-day UTC Date corresponding to `YYYY-MM-DDT23:59:59.999+07:00`
 * shifted by `addDays` calendar days.
 */
function getEndOfHoChiMinhDay(ymd: string, addDays: number = 0): Date {
  const [y, m, d] = ymd.split('-').map(Number)
  // 23:59:59.999+07:00 === 16:59:59.999Z on that calendar date
  return new Date(Date.UTC(y, m - 1, d + addDays, 16, 59, 59, 999))
}

export type StreakStatus = 'NEW' | 'ACTIVE_TODAY' | 'AT_RISK' | 'BROKEN'

export interface EffectiveStreakState {
  effectiveCurrentStreak: number
  storedCurrentStreak: number
  longestStreak: number
  status: StreakStatus
  hasStudiedToday: boolean
  isAtRisk: boolean
  expiresAt: Date | null
  daysSinceLastActivity: number | null
}

/**
 * Pure, deterministic Single Source of Truth for read-time effective streak state
 * in `Asia/Ho_Chi_Minh` (`UTC+7`). Eliminates stale broken streaks without a midnight cron.
 */
export function computeEffectiveStreakState(params: {
  storedCurrentStreak: number | null | undefined
  longestStreak: number | null | undefined
  lastActivityAt: Date | null | undefined
  referenceDate?: Date
}): EffectiveStreakState {
  const stored = Math.max(0, Math.trunc(params.storedCurrentStreak || 0))
  const safeLongest = Math.max(Math.trunc(params.longestStreak || 0), stored)
  const lastActivityAt = params.lastActivityAt ?? null

  if (!lastActivityAt) {
    return {
      effectiveCurrentStreak: 0,
      storedCurrentStreak: stored,
      longestStreak: safeLongest,
      status: 'NEW',
      hasStudiedToday: false,
      isAtRisk: false,
      expiresAt: null,
      daysSinceLastActivity: null
    }
  }

  const referenceDate = params.referenceDate ?? new Date()
  const todayYmd = getHoChiMinhDateString(referenceDate)
  const lastYmd = getHoChiMinhDateString(lastActivityAt)
  const diffInDays = getDayDifference(lastYmd, todayYmd)

  if (diffInDays <= 0) {
    // Studied today (or minor clock skew slightly ahead)
    return {
      effectiveCurrentStreak: stored,
      storedCurrentStreak: stored,
      longestStreak: safeLongest,
      status: 'ACTIVE_TODAY',
      hasStudiedToday: true,
      isAtRisk: false,
      expiresAt: stored > 0 ? getEndOfHoChiMinhDay(todayYmd, 1) : null,
      daysSinceLastActivity: 0
    }
  }

  if (diffInDays === 1) {
    // Studied yesterday, not yet today
    const isAtRisk = stored > 0
    return {
      effectiveCurrentStreak: stored,
      storedCurrentStreak: stored,
      longestStreak: safeLongest,
      status: isAtRisk ? 'AT_RISK' : 'NEW',
      hasStudiedToday: false,
      isAtRisk,
      expiresAt: isAtRisk ? getEndOfHoChiMinhDay(todayYmd, 0) : null,
      daysSinceLastActivity: 1
    }
  }

  // diffInDays > 1: Streak has expired/broken
  return {
    effectiveCurrentStreak: 0,
    storedCurrentStreak: stored,
    longestStreak: safeLongest,
    status: 'BROKEN',
    hasStudiedToday: false,
    isAtRisk: false,
    expiresAt: null,
    daysSinceLastActivity: diffInDays
  }
}

export interface StreakTransitionResult {
  currentStreak: number
  longestStreak: number
  isFirstActivityToday: boolean
  preserveExistingLastActivityAt: boolean
  isOutOfOrderPast: boolean
}

/**
 * Pure transition function calculating streak updates from user state and activity date.
 */
export function calculateStreakTransition(params: {
  currentStreak: number
  longestStreak: number
  lastActivityAt: Date | null
  activityDate: Date
}): StreakTransitionResult {
  const { currentStreak, longestStreak, lastActivityAt, activityDate } = params
  const safeCurrent = Math.max(0, currentStreak || 0)
  const safeLongest = Math.max(longestStreak || 0, safeCurrent)
  const todayStr = getHoChiMinhDateString(activityDate)

  if (!lastActivityAt) {
    const newCurrent = 1
    return {
      currentStreak: newCurrent,
      longestStreak: Math.max(safeLongest, newCurrent),
      isFirstActivityToday: true,
      preserveExistingLastActivityAt: false,
      isOutOfOrderPast: false
    }
  }

  const lastDateStr = getHoChiMinhDateString(lastActivityAt)
  const diffInDays = getDayDifference(lastDateStr, todayStr)

  if (diffInDays === 0) {
    // Same business day: streak does not increment, no new daily reward
    const effectiveCurrent = safeCurrent > 0 ? safeCurrent : 1
    return {
      currentStreak: effectiveCurrent,
      longestStreak: Math.max(safeLongest, effectiveCurrent),
      isFirstActivityToday: false,
      preserveExistingLastActivityAt: activityDate.getTime() < lastActivityAt.getTime(),
      isOutOfOrderPast: false
    }
  }

  if (diffInDays === 1) {
    // Consecutive day: streak increments by 1
    const newCurrent = safeCurrent + 1
    return {
      currentStreak: newCurrent,
      longestStreak: Math.max(safeLongest, newCurrent),
      isFirstActivityToday: true,
      preserveExistingLastActivityAt: false,
      isOutOfOrderPast: false
    }
  }

  if (diffInDays > 1) {
    // Broken streak: streak resets to 1, longest streak preserved
    const newCurrent = 1
    return {
      currentStreak: newCurrent,
      longestStreak: Math.max(safeLongest, newCurrent),
      isFirstActivityToday: true,
      preserveExistingLastActivityAt: false,
      isOutOfOrderPast: false
    }
  }

  // diffInDays < 0: Out-of-order past timestamp — preserve streak AND existing lastActivityAt
  return {
    currentStreak: safeCurrent,
    longestStreak: safeLongest,
    isFirstActivityToday: false,
    preserveExistingLastActivityAt: true,
    isOutOfOrderPast: true
  }
}

export interface RecordStreakResult {
  success: boolean
  currentStreak: number
  longestStreak: number
  lastActivityAt: Date | null
  dailyXpAwarded: number
  isFirstActivityToday: boolean
  isOutOfOrderPast?: boolean
  eventKey?: string
  message: string
}

/**
 * Records a meaningful learning activity for a user, updates streak fields safely under a
 * PostgreSQL row-level `FOR UPDATE` lock, awards Daily Streak XP (+20 XP) idempotently
 * via `skipDuplicates` (zero PostgreSQL `25P02` abort risk), and optionally upserts
 * `user_daily_streak_logs` within the same transaction.
 */
export const recordLearningActivityStreak = async (
  {
    userId,
    activityDate = new Date(),
    activityType,
    skipDailyLogUpsert = false
  }: {
    userId: string
    activityDate?: Date
    activityType?: CourseActivityType
    skipDailyLogUpsert?: boolean
  },
  tx?: PrismaTransactionClient
): Promise<RecordStreakResult> => {
  if (!userId || !isValidUUID(userId)) {
    return {
      success: false,
      currentStreak: 0,
      longestStreak: 0,
      lastActivityAt: null,
      dailyXpAwarded: 0,
      isFirstActivityToday: false,
      message: 'Invalid userId for streak recording'
    }
  }

  const executeLockedStreak = async (clientTx: PrismaTransactionClient): Promise<RecordStreakResult> => {
    // 1. Acquire PostgreSQL row-level lock to serialize concurrent updates for this user
    const user = await getUserStreakInfoForUpdate(userId, clientTx)
    if (!user) {
      return {
        success: false,
        currentStreak: 0,
        longestStreak: 0,
        lastActivityAt: null,
        dailyXpAwarded: 0,
        isFirstActivityToday: false,
        message: 'User not found'
      }
    }

    const todayStr = getHoChiMinhDateString(activityDate)
    const transition = calculateStreakTransition({
      currentStreak: user.currentStreak || 0,
      longestStreak: user.longestStreak || 0,
      lastActivityAt: user.lastActivityAt,
      activityDate
    })

    // 2. Monotonic guard: never move lastActivityAt backward on out-of-order timestamps
    const effectiveLastActivityAt =
      transition.preserveExistingLastActivityAt && user.lastActivityAt ? user.lastActivityAt : activityDate

    // 3. Award Daily Streak XP (+20 XP) idempotently using ON CONFLICT DO NOTHING (zero 25P02 risk)
    let dailyXpAwarded = 0
    let dailyEventKey: string | undefined

    if (transition.isFirstActivityToday) {
      dailyEventKey = buildDailyStreakEventKey(userId, todayStr)
      const inserted = await createXPTransactionIfNotExists(
        {
          userId,
          amount: XP_REWARDS.DAILY_STREAK,
          type: XPTransactionType.DAILY_STREAK,
          eventKey: dailyEventKey
        },
        clientTx
      )
      if (inserted) {
        dailyXpAwarded = XP_REWARDS.DAILY_STREAK
      }
    }

    // 4. Atomically persist streak fields & XP increment while holding row lock
    const updatedUser = await updateUserStreakAndXp(
      userId,
      {
        currentStreak: transition.currentStreak,
        longestStreak: transition.longestStreak,
        lastActivityAt: effectiveLastActivityAt,
        xpIncrement: dailyXpAwarded
      },
      clientTx
    )

    // 5. Upsert daily streak log when invoked directly outside `recordMeaningfulLearningActivity`
    if (!skipDailyLogUpsert) {
      await upsertUserDailyStreakLog(
        {
          userId,
          activityDate: todayStr,
          activityType,
          streakDayNumber: updatedUser.currentStreak,
          updateStreakDayNumber: !transition.isOutOfOrderPast,
          xpAwarded: dailyXpAwarded,
          activityAt: activityDate
        },
        clientTx
      )
    }

    return {
      success: true,
      currentStreak: updatedUser.currentStreak,
      longestStreak: updatedUser.longestStreak,
      lastActivityAt: updatedUser.lastActivityAt,
      dailyXpAwarded,
      isFirstActivityToday: transition.isFirstActivityToday,
      isOutOfOrderPast: transition.isOutOfOrderPast,
      eventKey: dailyEventKey,
      message:
        dailyXpAwarded > 0
          ? `Streak updated to ${updatedUser.currentStreak} (+${dailyXpAwarded} XP daily streak)`
          : `Streak maintained at ${updatedUser.currentStreak}`
    }
  }

  if (tx) {
    return executeLockedStreak(tx)
  }

  return prisma.$transaction(async (clientTx) => {
    return executeLockedStreak(clientTx)
  })
}

export interface RecordMeaningfulLearningActivityInput {
  userId: string
  courseId: string
  activityType: CourseActivityType
  activityDate?: Date
}

export interface RecordMeaningfulLearningActivityResult {
  courseActivityRecorded: boolean
  streak: RecordStreakResult
}

/**
 * Unified coordinator for meaningful learning actions (lesson completion, quiz submission,
 * accepted coding exercise). Atomically updates:
 *   1. `users(id) FOR UPDATE` + `xp_transactions` (Streak & Daily Streak XP)
 *   2. `user_course_activities(userId, courseId)` (Study Reminder V2 course activity)
 *   3. `user_daily_streak_logs(userId, activityDate)` (Daily Streak Log counters & timestamps)
 * in strict canonical lock order to prevent PostgreSQL `40P01` deadlocks under concurrency.
 */
export const recordMeaningfulLearningActivity = async (
  input: RecordMeaningfulLearningActivityInput,
  tx?: PrismaTransactionClient
): Promise<RecordMeaningfulLearningActivityResult> => {
  const activityDate = input.activityDate ?? new Date()
  const activityYmd = getHoChiMinhDateString(activityDate)

  const runInTx = async (clientTx: PrismaTransactionClient): Promise<RecordMeaningfulLearningActivityResult> => {
    // Lock 1: users(id) FOR UPDATE
    const streakRes = await recordLearningActivityStreak(
      {
        userId: input.userId,
        activityDate,
        skipDailyLogUpsert: true
      },
      clientTx
    )

    // Lock 2: user_course_activities(userId, courseId)
    const courseActRes = await recordCourseLearningActivityService(
      {
        userId: input.userId,
        courseId: input.courseId,
        activityType: input.activityType,
        activityAt: activityDate
      },
      clientTx
    )

    // Lock 3: user_daily_streak_logs(userId, activityDate)
    if (streakRes.success) {
      await upsertUserDailyStreakLog(
        {
          userId: input.userId,
          activityDate: activityYmd,
          activityType: input.activityType,
          streakDayNumber: streakRes.currentStreak,
          updateStreakDayNumber: !streakRes.isOutOfOrderPast,
          xpAwarded: streakRes.dailyXpAwarded,
          activityAt: activityDate
        },
        clientTx
      )
    }

    return {
      courseActivityRecorded: courseActRes.recorded,
      streak: streakRes
    }
  }

  if (tx) {
    return runInTx(tx)
  }

  return prisma.$transaction(async (clientTx) => {
    return runInTx(clientTx)
  })
}

/**
 * Read-side service to fetch authenticated user's effective streak status,
 * real Monday..Sunday (`T2..CN`) weekly activity, and milestone progression.
 */
export const getUserStreakService = async (
  userId: string,
  tx?: PrismaTransactionClient,
  referenceDate: Date = new Date()
): Promise<ServiceResponse> => {
  if (!userId || !isValidUUID(userId)) {
    return { success: false, statusCode: 400, message: 'Invalid userId' }
  }

  const user = await getUserStreakInfo(userId, tx)
  if (!user) {
    return { success: false, statusCode: 404, message: 'User not found' }
  }

  const todayYmd = getHoChiMinhDateString(referenceDate)
  const { weekStartYmd, weekEndYmd } = getCurrentWeekDates(todayYmd)
  const weekLogs = await findUserDailyStreakLogsByDateRange(userId, weekStartYmd, weekEndYmd, tx)

  const state = computeEffectiveStreakState({
    storedCurrentStreak: user.currentStreak,
    longestStreak: user.longestStreak,
    lastActivityAt: user.lastActivityAt,
    referenceDate
  })

  const weeklyActivity = buildWeeklyActivity(todayYmd, weekLogs)
  const milestones = computeStreakMilestones(state.effectiveCurrentStreak, state.longestStreak)

  return {
    success: true,
    message: 'Fetched user streak successfully',
    data: {
      userId: user.id,
      currentStreak: state.effectiveCurrentStreak,
      longestStreak: state.longestStreak,
      lastActivityAt: user.lastActivityAt,
      timezone: BUSINESS_TIMEZONE,
      status: state.status,
      hasStudiedToday: state.hasStudiedToday,
      isAtRisk: state.isAtRisk,
      expiresAt: state.expiresAt,
      weeklyActivity,
      milestones
    }
  }
}

/**
 * Read-side service to fetch authenticated user's real N-day streak calendar (`7..90`, default `30`)
 * in `Asia/Ho_Chi_Minh` (`UTC+7`).
 */
export const getUserStreakCalendarService = async (
  userId: string,
  days: number = 30,
  tx?: PrismaTransactionClient,
  referenceDate: Date = new Date()
): Promise<ServiceResponse> => {
  if (!userId || !isValidUUID(userId)) {
    return { success: false, statusCode: 400, message: 'Invalid userId' }
  }

  if (!Number.isInteger(days) || days < 7 || days > 90) {
    return { success: false, statusCode: 400, message: 'days must be an integer between 7 and 90' }
  }

  const user = await getUserStreakInfo(userId, tx)
  if (!user) {
    return { success: false, statusCode: 404, message: 'User not found' }
  }

  const endDate = getHoChiMinhDateString(referenceDate)
  const startDate = shiftYmd(endDate, -(days - 1))

  const logs = await findUserDailyStreakLogsByDateRange(userId, startDate, endDate, tx)
  const state = computeEffectiveStreakState({
    storedCurrentStreak: user.currentStreak,
    longestStreak: user.longestStreak,
    lastActivityAt: user.lastActivityAt,
    referenceDate
  })

  const calendarDays = buildCalendarDays(startDate, days, endDate, logs)
  const totalActiveDays = logs.filter((log) => log.status === 'COMPLETED').length

  return {
    success: true,
    message: 'Fetched streak calendar successfully',
    data: {
      startDate,
      endDate,
      timezone: BUSINESS_TIMEZONE,
      totalActiveDays,
      currentStreak: state.effectiveCurrentStreak,
      longestStreak: state.longestStreak,
      days: calendarDays
    }
  }
}
