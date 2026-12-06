import { PrismaTransactionClient } from '~/config/prisma'
import { CourseActivityType } from '~/models/studyReminder.model'
import {
  upsertUserCourseActivity,
  upsertUserCourseLastRemindedAt
} from '~/repositories/studyReminderActivity.repository'
import { isValidUUID } from '~/utils/uuid'

/**
 * TMDEMY — STUDY REMINDER V2 COURSE-SPECIFIC ACTIVITY TRACKING SERVICE
 *
 * Records meaningful learning actions per `(userId, courseId)` so Study Reminder V2
 * evaluates course inactivity and daily study status per enrolled course rather than
 * relying on account-level `User.lastActivityAt`.
 *
 * Invariants:
 * - Studying Course A updates ONLY `(userId, courseA)` and never marks Course B studied.
 * - Homepage visits, catalog browsing, or target previews never call this service.
 */

export interface RecordCourseLearningActivityInput {
  userId: string
  courseId: string
  activityType: CourseActivityType
  activityAt?: Date
}

export const recordCourseLearningActivityService = async (
  input: RecordCourseLearningActivityInput,
  tx?: PrismaTransactionClient
): Promise<{ recorded: boolean }> => {
  if (!isValidUUID(input.userId) || !isValidUUID(input.courseId)) {
    return { recorded: false }
  }

  await upsertUserCourseActivity(
    {
      userId: input.userId,
      courseId: input.courseId,
      activityType: input.activityType,
      activityAt: input.activityAt ?? new Date()
    },
    tx
  )

  return { recorded: true }
}

export const recordCourseRemindedTimestampService = async (
  userId: string,
  courseId: string,
  remindedAt: Date,
  tx?: PrismaTransactionClient
): Promise<void> => {
  if (!isValidUUID(userId) || !isValidUUID(courseId)) {
    return
  }
  await upsertUserCourseLastRemindedAt(userId, courseId, remindedAt, tx)
}
