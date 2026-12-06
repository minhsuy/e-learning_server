import { prisma, PrismaTransactionClient } from '~/config/prisma'

/**
 * TMDEMY — STUDY REMINDER V2 COURSE ACTIVITY REPOSITORY
 *
 * Functional Prisma repository managing per-(userId, courseId) meaningful
 * learning activity timestamps and per-course reminder rotation timestamps.
 */

export interface UpsertUserCourseActivityInput {
  userId: string
  courseId: string
  activityType: string
  activityAt: Date
}

export const upsertUserCourseActivity = async (input: UpsertUserCourseActivityInput, tx?: PrismaTransactionClient) => {
  const client = tx ?? prisma
  const existing = await client.userCourseActivity.findUnique({
    where: {
      userId_courseId: {
        userId: input.userId,
        courseId: input.courseId
      }
    },
    select: {
      id: true,
      lastActivityAt: true
    }
  })

  if (!existing) {
    return client.userCourseActivity.create({
      data: {
        userId: input.userId,
        courseId: input.courseId,
        lastActivityAt: input.activityAt,
        lastActivityType: input.activityType
      }
    })
  }

  // Never regress lastActivityAt on out-of-order events
  const effectiveAt =
    !existing.lastActivityAt || input.activityAt.getTime() >= existing.lastActivityAt.getTime()
      ? input.activityAt
      : existing.lastActivityAt

  return client.userCourseActivity.update({
    where: { id: existing.id },
    data: {
      lastActivityAt: effectiveAt,
      lastActivityType: input.activityType
    }
  })
}

export const upsertUserCourseLastRemindedAt = async (
  userId: string,
  courseId: string,
  remindedAt: Date,
  tx?: PrismaTransactionClient
) => {
  const client = tx ?? prisma
  return client.userCourseActivity.upsert({
    where: {
      userId_courseId: { userId, courseId }
    },
    create: {
      userId,
      courseId,
      lastActivityAt: null,
      lastActivityType: null,
      lastRemindedAt: remindedAt
    },
    update: {
      lastRemindedAt: remindedAt
    }
  })
}

export const findUserCourseActivity = async (userId: string, courseId: string, tx?: PrismaTransactionClient) => {
  const client = tx ?? prisma
  return client.userCourseActivity.findUnique({
    where: {
      userId_courseId: { userId, courseId }
    }
  })
}

export const findUserCourseActivitiesByUserIds = async (userIds: string[], tx?: PrismaTransactionClient) => {
  if (userIds.length === 0) return []
  const client = tx ?? prisma
  return client.userCourseActivity.findMany({
    where: { userId: { in: userIds } },
    select: {
      userId: true,
      courseId: true,
      lastActivityAt: true,
      lastActivityType: true,
      lastRemindedAt: true
    }
  })
}
