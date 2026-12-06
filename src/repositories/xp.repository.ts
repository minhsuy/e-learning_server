import { randomUUID } from 'crypto'
import { Prisma, StreakDayStatus } from '@prisma/client'
import { CourseActivityType } from '~/models/studyReminder.model'
import { XPTransactionType } from '~/models/xp.model'
import { prisma, PrismaTransactionClient } from '~/config/prisma'

/**
 * TMDEMY — FUNCTIONAL REPOSITORY: XP & GAMIFICATION
 *
 * Provides database operations on PostgreSQL `xp_transactions` and `users.xp_total`
 * via Prisma Client singleton.
 * Conforms to AGENTS.md Functional Repository standards:
 * - Pure exported async functions
 * - No class, no `this`, no BaseRepository
 * - Prisma Client singleton from ~/config/prisma
 * - Optional transaction client support (tx?: PrismaTransactionClient)
 */

// ==========================================
// 1. PRISMA PROJECTION SELECT CONSTANTS
// ==========================================

export const XP_TRANSACTION_PUBLIC_SELECT = {
  id: true,
  userId: true,
  amount: true,
  type: true,
  eventKey: true,
  createdAt: true
} as const satisfies Prisma.XPTransactionSelect

export type XPTransactionPublicPayload = Prisma.XPTransactionGetPayload<{
  select: typeof XP_TRANSACTION_PUBLIC_SELECT
}>

// ==========================================
// 2. QUERY & MUTATION FUNCTIONS
// ==========================================

/**
 * Find an XP transaction by its unique deterministic eventKey.
 */
export const findXPTransactionByEventKey = async (
  eventKey: string,
  tx?: PrismaTransactionClient
): Promise<XPTransactionPublicPayload | null> => {
  const client = tx || prisma
  return client.xPTransaction.findUnique({
    where: { eventKey },
    select: XP_TRANSACTION_PUBLIC_SELECT
  })
}

/**
 * Idempotently create a new XP transaction record using ON CONFLICT DO NOTHING
 * (`skipDuplicates: true`), returning `true` if inserted and `false` if duplicate.
 * Safe to invoke inside an outer caller transaction without triggering PostgreSQL 25P02 aborts.
 */
export const createXPTransactionIfNotExists = async (
  data: {
    userId: string
    amount: number
    type: XPTransactionType
    eventKey: string
  },
  tx?: PrismaTransactionClient
): Promise<boolean> => {
  const client = tx || prisma
  const result = await client.xPTransaction.createMany({
    data: [
      {
        userId: data.userId,
        amount: data.amount,
        type: data.type,
        eventKey: data.eventKey
      }
    ],
    skipDuplicates: true
  })
  return result.count === 1
}

/**
 * Create a new XP transaction record.
 */
export const createXPTransaction = async (
  data: {
    userId: string
    amount: number
    type: XPTransactionType
    eventKey: string
  },
  tx?: PrismaTransactionClient
): Promise<XPTransactionPublicPayload> => {
  const client = tx || prisma
  return client.xPTransaction.create({
    data: {
      userId: data.userId,
      amount: data.amount,
      type: data.type,
      eventKey: data.eventKey
    },
    select: XP_TRANSACTION_PUBLIC_SELECT
  })
}

/**
 * Atomically increment a user's xpTotal.
 */
export const incrementUserXp = async (
  userId: string,
  amount: number,
  tx?: PrismaTransactionClient
): Promise<{ id: string; xpTotal: number }> => {
  const client = tx || prisma
  return client.user.update({
    where: { id: userId },
    data: {
      xpTotal: {
        increment: amount
      }
    },
    select: {
      id: true,
      xpTotal: true
    }
  })
}

/**
 * Find XP transactions for a user, ordered by creation date descending.
 */
export const findXPTransactionsByUser = async (
  userId: string,
  options?: {
    limit?: number
    skip?: number
    type?: XPTransactionType
  },
  tx?: PrismaTransactionClient
): Promise<XPTransactionPublicPayload[]> => {
  const client = tx || prisma
  return client.xPTransaction.findMany({
    where: {
      userId,
      ...(options?.type ? { type: options.type } : {})
    },
    select: XP_TRANSACTION_PUBLIC_SELECT,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: options?.limit,
    skip: options?.skip
  })
}

/**
 * Count total XP transactions for a user.
 */
export const countXPTransactionsByUser = async (
  userId: string,
  type?: XPTransactionType,
  tx?: PrismaTransactionClient
): Promise<number> => {
  const client = tx || prisma
  return client.xPTransaction.count({
    where: {
      userId,
      ...(type ? { type } : {})
    }
  })
}

export interface UpdateUserStreakData {
  currentStreak: number
  longestStreak: number
  lastActivityAt?: Date | null
  xpIncrement?: number
}

export interface UserStreakInfoPayload {
  id: string
  currentStreak: number
  longestStreak: number
  lastActivityAt: Date | null
  xpTotal: number
}

/**
 * Fetch a user's streak and XP status.
 */
export const getUserStreakInfo = async (
  userId: string,
  tx?: PrismaTransactionClient
): Promise<UserStreakInfoPayload | null> => {
  const client = tx || prisma
  return client.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      currentStreak: true,
      longestStreak: true,
      lastActivityAt: true,
      xpTotal: true
    }
  })
}

/**
 * Fetch a user's streak and XP status while holding a PostgreSQL row-level `FOR UPDATE` lock.
 * Must be executed inside an active Prisma transaction (`tx`) to serialize concurrent streak updates.
 */
export const getUserStreakInfoForUpdate = async (
  userId: string,
  tx: PrismaTransactionClient
): Promise<UserStreakInfoPayload | null> => {
  const rows = await tx.$queryRaw<UserStreakInfoPayload[]>(
    Prisma.sql`
      SELECT
        id,
        current_streak AS "currentStreak",
        longest_streak AS "longestStreak",
        last_activity_at AS "lastActivityAt",
        xp_total AS "xpTotal"
      FROM users
      WHERE id = ${userId}::uuid
      FOR UPDATE
    `
  )
  return rows[0] ?? null
}

/**
 * Atomically update a user's currentStreak, longestStreak, lastActivityAt,
 * and optionally increment xpTotal if daily streak XP was awarded.
 */
export const updateUserStreakAndXp = async (
  userId: string,
  data: UpdateUserStreakData,
  tx?: PrismaTransactionClient
): Promise<UserStreakInfoPayload> => {
  const client = tx || prisma
  return client.user.update({
    where: { id: userId },
    data: {
      currentStreak: data.currentStreak,
      longestStreak: data.longestStreak,
      ...(data.lastActivityAt !== undefined ? { lastActivityAt: data.lastActivityAt } : {}),
      ...(data.xpIncrement && data.xpIncrement > 0 ? { xpTotal: { increment: data.xpIncrement } } : {})
    },
    select: {
      id: true,
      currentStreak: true,
      longestStreak: true,
      lastActivityAt: true,
      xpTotal: true
    }
  })
}

// ==========================================
// 3. DAILY STREAK LOGS (STREAK V2 PHASE 2)
// ==========================================

export const USER_DAILY_STREAK_LOG_SELECT = {
  id: true,
  userId: true,
  activityDate: true,
  status: true,
  streakDayNumber: true,
  activityCount: true,
  lessonCount: true,
  quizCount: true,
  codingCount: true,
  xpAwarded: true,
  firstActivityAt: true,
  lastActivityAt: true,
  createdAt: true,
  updatedAt: true
} as const satisfies Prisma.UserDailyStreakLogSelect

export type UserDailyStreakLogPayload = Prisma.UserDailyStreakLogGetPayload<{
  select: typeof USER_DAILY_STREAK_LOG_SELECT
}>

export interface UpsertUserDailyStreakLogInput {
  userId: string
  activityDate: string // YYYY-MM-DD (Asia/Ho_Chi_Minh)
  activityType?: CourseActivityType
  streakDayNumber: number
  updateStreakDayNumber: boolean
  xpAwarded: number
  activityAt: Date
}

/**
 * Atomically upserts a daily streak log row for `(userId, activityDate)`.
 * - Increments `activity_count` and per-type counter (`lesson_count` / `quiz_count` / `coding_count`).
 * - Updates `streak_day_number` when `updateStreakDayNumber` is true (`diffInDays >= 0`),
 *   otherwise preserves the existing day's `streak_day_number` (out-of-order late event).
 * - Maintains monotonic timestamps via PostgreSQL `LEAST` / `GREATEST`.
 */
export const upsertUserDailyStreakLog = async (
  input: UpsertUserDailyStreakLogInput,
  tx?: PrismaTransactionClient
): Promise<UserDailyStreakLogPayload> => {
  const client = tx || prisma
  const id = randomUUID()
  const now = new Date()
  const lessonInc = input.activityType === 'LESSON_COMPLETED' ? 1 : 0
  const quizInc = input.activityType === 'QUIZ_COMPLETED' ? 1 : 0
  const codingInc = input.activityType === 'CODING_EXERCISE_COMPLETED' ? 1 : 0
  const safeInsertStreakDayNumber = input.updateStreakDayNumber ? Math.max(1, Math.trunc(input.streakDayNumber)) : 1
  const safeXpAwarded = Math.max(0, Math.trunc(input.xpAwarded))

  const rows = await client.$queryRaw<
    Array<{
      id: string
      userId: string
      activityDate: string
      status: StreakDayStatus
      streakDayNumber: number
      activityCount: number
      lessonCount: number
      quizCount: number
      codingCount: number
      xpAwarded: number
      firstActivityAt: Date
      lastActivityAt: Date
      createdAt: Date
      updatedAt: Date
    }>
  >(
    Prisma.sql`
      INSERT INTO user_daily_streak_logs (
        id,
        user_id,
        activity_date,
        status,
        streak_day_number,
        activity_count,
        lesson_count,
        quiz_count,
        coding_count,
        xp_awarded,
        first_activity_at,
        last_activity_at,
        created_at,
        updated_at
      )
      VALUES (
        ${id}::uuid,
        ${input.userId}::uuid,
        ${input.activityDate},
        'completed'::streak_day_statuses,
        ${safeInsertStreakDayNumber},
        1,
        ${lessonInc},
        ${quizInc},
        ${codingInc},
        ${safeXpAwarded},
        (${input.activityAt}::timestamptz AT TIME ZONE 'UTC'),
        (${input.activityAt}::timestamptz AT TIME ZONE 'UTC'),
        (${now}::timestamptz AT TIME ZONE 'UTC'),
        (${now}::timestamptz AT TIME ZONE 'UTC')
      )
      ON CONFLICT (user_id, activity_date)
      DO UPDATE SET
        status = 'completed'::streak_day_statuses,
        streak_day_number = CASE
          WHEN ${input.updateStreakDayNumber} THEN EXCLUDED.streak_day_number
          ELSE user_daily_streak_logs.streak_day_number
        END,
        activity_count = user_daily_streak_logs.activity_count + 1,
        lesson_count = user_daily_streak_logs.lesson_count + EXCLUDED.lesson_count,
        quiz_count = user_daily_streak_logs.quiz_count + EXCLUDED.quiz_count,
        coding_count = user_daily_streak_logs.coding_count + EXCLUDED.coding_count,
        xp_awarded = user_daily_streak_logs.xp_awarded + EXCLUDED.xp_awarded,
        first_activity_at = LEAST(user_daily_streak_logs.first_activity_at, EXCLUDED.first_activity_at),
        last_activity_at = GREATEST(user_daily_streak_logs.last_activity_at, EXCLUDED.last_activity_at),
        updated_at = EXCLUDED.updated_at
      RETURNING
        id,
        user_id AS "userId",
        activity_date AS "activityDate",
        CASE status
          WHEN 'frozen'::streak_day_statuses THEN 'FROZEN'
          ELSE 'COMPLETED'
        END AS "status",
        streak_day_number AS "streakDayNumber",
        activity_count AS "activityCount",
        lesson_count AS "lessonCount",
        quiz_count AS "quizCount",
        coding_count AS "codingCount",
        xp_awarded AS "xpAwarded",
        first_activity_at AS "firstActivityAt",
        last_activity_at AS "lastActivityAt",
        created_at AS "createdAt",
        updated_at AS "updatedAt"
    `
  )

  return rows[0]
}

/**
 * Fetch a user's daily streak logs within an inclusive YYYY-MM-DD range (Asia/Ho_Chi_Minh).
 */
export const findUserDailyStreakLogsByDateRange = async (
  userId: string,
  startDate: string,
  endDate: string,
  tx?: PrismaTransactionClient
): Promise<UserDailyStreakLogPayload[]> => {
  const client = tx || prisma
  return client.userDailyStreakLog.findMany({
    where: {
      userId,
      activityDate: {
        gte: startDate,
        lte: endDate
      }
    },
    select: USER_DAILY_STREAK_LOG_SELECT,
    orderBy: { activityDate: 'asc' }
  })
}
