import { CourseStatus, EEnrollmentStatus, Prisma, UserStatus } from '@prisma/client'
import { prisma, PrismaTransactionClient } from '~/config/prisma'
import { MAX_DELIVERY_RETRY_ATTEMPTS, STALE_CLAIM_RECOVERY_MS } from '~/models/studyReminder.model'
import { findUserCourseActivitiesByUserIds } from '~/repositories/studyReminderActivity.repository'

/**
 * TMDEMY — STUDY REMINDER V2 FUNCTIONAL REPOSITORY
 *
 * Pure functional Prisma data-access layer:
 * - StudyReminderSetting CRUD, due-setting discovery & distributed processing locks
 * - Strictly Enrollment-grounded batch loader
 * - StudyReminderDelivery atomic claim, abandoned-claim recovery, bounded retry & history
 */

export const DUE_SETTING_WITH_USER_INCLUDE = {
  user: {
    select: {
      id: true,
      username: true,
      email: true,
      status: true,
      isVerified: true,
      currentStreak: true,
      longestStreak: true,
      lastActivityAt: true
    }
  }
} as const satisfies Prisma.StudyReminderSettingInclude

export type DueStudyReminderSettingPayload = Prisma.StudyReminderSettingGetPayload<{
  include: typeof DUE_SETTING_WITH_USER_INCLUDE
}>

export interface ReminderUserMeta {
  id: string
  username: string
  email: string
  status: UserStatus
  isVerified: boolean
  currentStreak: number
  longestStreak: number
  lastActivityAt: Date | null
}

export interface RawEnrollmentCandidateRow {
  enrollmentId: string
  userId: string
  courseId: string
  progress: number
  status: EEnrollmentStatus
  enrolledAt: Date
  createdAt: Date
  completedAt: Date | null
  course: {
    id: string
    title: string
    slug: string
    image: string
    status: CourseStatus
    isDestroyed: boolean
  }
}

export interface UserReminderBatchData {
  enrollments: RawEnrollmentCandidateRow[]
  certificateCourseIds: Set<string>
  courseLastActivityMap: Map<string, Date>
  courseLastRemindedMap: Map<string, Date>
}

export interface UpsertStudyReminderSettingRepoInput {
  isEnabled: boolean
  reminderTime: string
  daysOfWeek: number[]
  timezone: string
  channelInApp: boolean
  channelEmail: boolean
  streakAtRiskEnabled: boolean
  inactivityDaysThreshold: number
  nextRunAt: Date | null
}

export interface ClaimDeliveryRepoInput {
  userId: string
  settingId: string
  selectedCourseId: string | null
  reminderType: string
  channel: string
  periodKey: string
  metadata?: Prisma.InputJsonValue
  referenceDate: Date
  allowRetryOnFailed?: boolean
}

export type ClaimDeliveryOutcome =
  | { claimed: true; id: string; attemptCount: number; recovered: boolean }
  | { claimed: false; reason: 'ALREADY_TERMINAL' | 'ACTIVE_CLAIM' | 'MAX_RETRIES_EXCEEDED' }

export interface FinalizeDeliveryRepoInput {
  status: 'DELIVERED' | 'SKIPPED' | 'FAILED'
  skipOrFailureReason?: string | null
  metadata?: Prisma.InputJsonValue
  sentAt?: Date | null
}

// ==========================================
// 1. SETTINGS & DISTRIBUTED EXECUTION LOCKS
// ==========================================

export const findStudyReminderSettingByUserId = async (userId: string, tx?: PrismaTransactionClient) => {
  const client = tx ?? prisma
  return client.studyReminderSetting.findUnique({
    where: { userId }
  })
}

export const upsertStudyReminderSetting = async (
  userId: string,
  data: UpsertStudyReminderSettingRepoInput,
  tx?: PrismaTransactionClient
) => {
  const client = tx ?? prisma
  return client.studyReminderSetting.upsert({
    where: { userId },
    create: {
      userId,
      isEnabled: data.isEnabled,
      reminderTime: data.reminderTime,
      daysOfWeek: data.daysOfWeek,
      timezone: data.timezone,
      channelInApp: data.channelInApp,
      channelEmail: data.channelEmail,
      streakAtRiskEnabled: data.streakAtRiskEnabled,
      inactivityDaysThreshold: data.inactivityDaysThreshold,
      nextRunAt: data.nextRunAt
    },
    update: {
      isEnabled: data.isEnabled,
      reminderTime: data.reminderTime,
      daysOfWeek: data.daysOfWeek,
      timezone: data.timezone,
      channelInApp: data.channelInApp,
      channelEmail: data.channelEmail,
      streakAtRiskEnabled: data.streakAtRiskEnabled,
      inactivityDaysThreshold: data.inactivityDaysThreshold,
      nextRunAt: data.nextRunAt
    }
  })
}

export const findDueStudyReminderSettings = async (
  referenceDate: Date,
  limit: number = 50,
  tx?: PrismaTransactionClient
): Promise<DueStudyReminderSettingPayload[]> => {
  const client = tx ?? prisma
  const staleCutoff = new Date(referenceDate.getTime() - STALE_CLAIM_RECOVERY_MS)

  return client.studyReminderSetting.findMany({
    where: {
      isEnabled: true,
      nextRunAt: { lte: referenceDate },
      OR: [{ processingLockedAt: null }, { processingLockedAt: { lt: staleCutoff } }],
      user: {
        status: UserStatus.ACTIVE,
        isVerified: true
      }
    },
    include: DUE_SETTING_WITH_USER_INCLUDE,
    orderBy: {
      nextRunAt: 'asc'
    },
    take: limit
  })
}

export const acquireSettingProcessingLock = async (
  settingId: string,
  lockId: string,
  referenceDate: Date,
  tx?: PrismaTransactionClient
): Promise<boolean> => {
  const client = tx ?? prisma
  const staleCutoff = new Date(referenceDate.getTime() - STALE_CLAIM_RECOVERY_MS)
  const result = await client.studyReminderSetting.updateMany({
    where: {
      id: settingId,
      OR: [{ processingLockedAt: null }, { processingLockedAt: { lt: staleCutoff } }]
    },
    data: {
      processingLockedAt: referenceDate,
      processingLockId: lockId
    }
  })
  return result.count === 1
}

export const releaseSettingLockAndAdvanceSchedule = async (
  settingId: string,
  lockId: string | null,
  data: {
    nextRunAt?: Date | null
    lastRemindedAt?: Date
  },
  tx?: PrismaTransactionClient
) => {
  const client = tx ?? prisma
  return client.studyReminderSetting.updateMany({
    where: {
      id: settingId,
      ...(lockId ? { processingLockId: lockId } : {})
    },
    data: {
      processingLockedAt: null,
      processingLockId: null,
      ...(data.nextRunAt !== undefined ? { nextRunAt: data.nextRunAt } : {}),
      ...(data.lastRemindedAt !== undefined ? { lastRemindedAt: data.lastRemindedAt } : {})
    }
  })
}

export const findUserWithReminderMetaById = async (
  userId: string,
  tx?: PrismaTransactionClient
): Promise<ReminderUserMeta | null> => {
  const client = tx ?? prisma
  return client.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      username: true,
      email: true,
      status: true,
      isVerified: true,
      currentStreak: true,
      longestStreak: true,
      lastActivityAt: true
    }
  })
}

// ==========================================
// 2. REAL ENROLLMENT & COURSE-ACTIVITY BATCH LOADER
// ==========================================

/**
 * Loads strictly Enrollment-grounded data for a batch of users:
 * - All enrollments with course eligibility metadata
 * - All certificates for exclusion
 * - Per-course activity & lastRemindedAt from `user_course_activities`
 * - Real completed `progress` timestamps (merged conservatively; never fabricated)
 * - Fallback per-course `DELIVERED` timestamps from `study_reminder_deliveries` (non-TEST)
 */
export const findReminderBatchDataForUsers = async (
  userIds: string[],
  tx?: PrismaTransactionClient
): Promise<Map<string, UserReminderBatchData>> => {
  const map = new Map<string, UserReminderBatchData>()
  for (const uid of userIds) {
    map.set(uid, {
      enrollments: [],
      certificateCourseIds: new Set<string>(),
      courseLastActivityMap: new Map<string, Date>(),
      courseLastRemindedMap: new Map<string, Date>()
    })
  }

  if (userIds.length === 0) {
    return map
  }

  const client = tx ?? prisma
  const [enrollments, certificates, activities, completedProgressGroups, deliveredReminderGroups] = await Promise.all([
    client.enrollment.findMany({
      where: {
        userId: { in: userIds }
      },
      select: {
        id: true,
        userId: true,
        courseId: true,
        progress: true,
        status: true,
        enrolledAt: true,
        createdAt: true,
        completedAt: true,
        course: {
          select: {
            id: true,
            title: true,
            slug: true,
            image: true,
            status: true,
            isDestroyed: true
          }
        }
      }
    }),
    client.certificate.findMany({
      where: { userId: { in: userIds } },
      select: { userId: true, courseId: true }
    }),
    findUserCourseActivitiesByUserIds(userIds, tx),
    client.progress.groupBy({
      by: ['userId', 'courseId'],
      where: {
        userId: { in: userIds },
        completed: true
      },
      _max: {
        updatedAt: true
      }
    }),
    client.studyReminderDelivery.groupBy({
      by: ['userId', 'selectedCourseId'],
      where: {
        userId: { in: userIds },
        selectedCourseId: { not: null },
        status: 'DELIVERED',
        sentAt: { not: null },
        NOT: {
          periodKey: {
            startsWith: 'TEST:'
          }
        }
      },
      _max: {
        sentAt: true
      }
    })
  ])

  for (const enr of enrollments) {
    const entry = map.get(enr.userId)
    if (entry) {
      entry.enrollments.push({
        enrollmentId: enr.id,
        userId: enr.userId,
        courseId: enr.courseId,
        progress: enr.progress,
        status: enr.status,
        enrolledAt: enr.enrolledAt,
        createdAt: enr.createdAt,
        completedAt: enr.completedAt,
        course: enr.course
      })
    }
  }

  for (const cert of certificates) {
    const entry = map.get(cert.userId)
    if (entry) {
      entry.certificateCourseIds.add(cert.courseId)
    }
  }

  const mergeLatestDate = (targetMap: Map<string, Date>, courseId: string, candidate: Date | null | undefined) => {
    if (!candidate) return
    const prev = targetMap.get(courseId)
    if (!prev || candidate.getTime() > prev.getTime()) {
      targetMap.set(courseId, candidate)
    }
  }

  for (const act of activities) {
    const entry = map.get(act.userId)
    if (entry) {
      mergeLatestDate(entry.courseLastActivityMap, act.courseId, act.lastActivityAt)
      mergeLatestDate(entry.courseLastRemindedMap, act.courseId, act.lastRemindedAt)
    }
  }

  for (const grp of completedProgressGroups) {
    const entry = map.get(grp.userId)
    if (entry) {
      mergeLatestDate(entry.courseLastActivityMap, grp.courseId, grp._max.updatedAt)
    }
  }

  for (const grp of deliveredReminderGroups) {
    if (!grp.selectedCourseId) continue
    const entry = map.get(grp.userId)
    if (entry) {
      mergeLatestDate(entry.courseLastRemindedMap, grp.selectedCourseId, grp._max.sentAt)
    }
  }

  return map
}

// ==========================================
// 3. ATOMIC DELIVERY CLAIM, RECOVERY & HISTORY
// ==========================================

/**
 * Claims a delivery slot under `@@unique([userId, reminderType, channel, periodKey])`.
 * Supports atomic recovery of abandoned `CLAIMED` rows (>5 min stale) and bounded retries
 * of `FAILED` rows (`attemptCount < MAX_DELIVERY_RETRY_ATTEMPTS`).
 */
export const claimOrRecoverDelivery = async (
  input: ClaimDeliveryRepoInput,
  tx?: PrismaTransactionClient
): Promise<ClaimDeliveryOutcome> => {
  const client = tx ?? prisma
  try {
    const created = await client.studyReminderDelivery.create({
      data: {
        userId: input.userId,
        settingId: input.settingId,
        selectedCourseId: input.selectedCourseId,
        reminderType: input.reminderType,
        channel: input.channel,
        periodKey: input.periodKey,
        status: 'CLAIMED',
        attemptCount: 1,
        claimedAt: input.referenceDate,
        ...(input.metadata !== undefined ? { metadata: input.metadata } : {})
      },
      select: { id: true, attemptCount: true }
    })
    return { claimed: true, id: created.id, attemptCount: created.attemptCount, recovered: false }
  } catch (err: unknown) {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') {
      throw err
    }

    const existing = await client.studyReminderDelivery.findUnique({
      where: {
        userId_reminderType_channel_periodKey: {
          userId: input.userId,
          reminderType: input.reminderType,
          channel: input.channel,
          periodKey: input.periodKey
        }
      }
    })

    if (!existing) {
      return { claimed: false, reason: 'ACTIVE_CLAIM' }
    }

    if (existing.status === 'DELIVERED' || existing.status === 'SKIPPED') {
      return { claimed: false, reason: 'ALREADY_TERMINAL' }
    }

    if (existing.attemptCount >= MAX_DELIVERY_RETRY_ATTEMPTS) {
      return { claimed: false, reason: 'MAX_RETRIES_EXCEEDED' }
    }

    const staleCutoff = new Date(input.referenceDate.getTime() - STALE_CLAIM_RECOVERY_MS)
    const isAbandonedClaim = existing.status === 'CLAIMED' && existing.claimedAt.getTime() < staleCutoff.getTime()
    const isRetryableFailure = existing.status === 'FAILED' && (input.allowRetryOnFailed ?? true)

    if (!isAbandonedClaim && !isRetryableFailure) {
      return { claimed: false, reason: 'ACTIVE_CLAIM' }
    }

    const updated = await client.studyReminderDelivery.updateMany({
      where: {
        id: existing.id,
        status: existing.status,
        attemptCount: existing.attemptCount
      },
      data: {
        status: 'CLAIMED',
        attemptCount: existing.attemptCount + 1,
        claimedAt: input.referenceDate,
        selectedCourseId: input.selectedCourseId,
        skipOrFailureReason: null,
        ...(input.metadata !== undefined ? { metadata: input.metadata } : {})
      }
    })

    if (updated.count === 1) {
      return { claimed: true, id: existing.id, attemptCount: existing.attemptCount + 1, recovered: true }
    }

    return { claimed: false, reason: 'ACTIVE_CLAIM' }
  }
}

export const finalizeDelivery = async (id: string, data: FinalizeDeliveryRepoInput, tx?: PrismaTransactionClient) => {
  const client = tx ?? prisma
  return client.studyReminderDelivery.update({
    where: { id },
    data: {
      status: data.status,
      ...(data.skipOrFailureReason !== undefined ? { skipOrFailureReason: data.skipOrFailureReason } : {}),
      ...(data.metadata !== undefined ? { metadata: data.metadata } : {}),
      ...(data.sentAt !== undefined ? { sentAt: data.sentAt } : {})
    }
  })
}

export const findRecentStudyReminderDeliveriesByUserId = async (
  userId: string,
  limit: number = 20,
  tx?: PrismaTransactionClient
) => {
  const client = tx ?? prisma
  return client.studyReminderDelivery.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: limit,
    include: {
      selectedCourse: {
        select: {
          id: true,
          title: true,
          slug: true,
          image: true
        }
      }
    }
  })
}

/**
 * Reclaims stale `CLAIMED` delivery rows older than `STALE_CLAIM_RECOVERY_MS`
 * by marking them `FAILED` (reason: `STALE_CLAIM_RECOVERED`) so retries or audit
 * visibility never leave permanently stuck claims.
 */
export const markAbandonedClaimsAsFailed = async (
  referenceDate: Date,
  tx?: PrismaTransactionClient
): Promise<number> => {
  const client = tx ?? prisma
  const staleCutoff = new Date(referenceDate.getTime() - STALE_CLAIM_RECOVERY_MS)
  const result = await client.studyReminderDelivery.updateMany({
    where: {
      status: 'CLAIMED',
      claimedAt: { lt: staleCutoff }
    },
    data: {
      status: 'FAILED',
      skipOrFailureReason: 'STALE_CLAIM_RECOVERED'
    }
  })
  return result.count
}
