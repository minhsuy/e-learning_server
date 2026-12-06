import { z } from 'zod'

/**
 * TMDEMY — STUDY REMINDER V2 MODELS, ZOD SCHEMAS & STRICT DTOs
 *
 * Grounded strictly in real Enrollment records and per-course learning activity
 * (`UserCourseActivity`).
 */

export const REMINDER_TIME_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/
export const DEFAULT_REMINDER_TIME = '20:00'
export const DEFAULT_REMINDER_DAYS: number[] = [1, 2, 3, 4, 5, 6, 7]
export const DEFAULT_REMINDER_TIMEZONE = 'Asia/Ho_Chi_Minh'
export const DEFAULT_INACTIVITY_THRESHOLD_DAYS = 3
export const MAX_DELIVERY_RETRY_ATTEMPTS = 3
export const STALE_CLAIM_RECOVERY_MS = 5 * 60 * 1000 // 5 minutes

export const CourseActivityTypeEnum = z.enum([
  'LESSON_COMPLETED',
  'LESSON_PROGRESS_UPDATED',
  'QUIZ_COMPLETED',
  'CODING_EXERCISE_COMPLETED'
])
export type CourseActivityType = z.infer<typeof CourseActivityTypeEnum>

export const StudyReminderTriggerTypeEnum = z.enum(['INACTIVITY_NUDGE', 'STREAK_AT_RISK', 'DAILY_STUDY'])
export type StudyReminderTriggerType = z.infer<typeof StudyReminderTriggerTypeEnum>

export const StudyReminderChannelEnum = z.enum(['IN_APP', 'EMAIL'])
export type StudyReminderChannel = z.infer<typeof StudyReminderChannelEnum>

export const StudyReminderDeliveryChannelEnum = z.enum(['IN_APP', 'EMAIL', 'SYSTEM'])
export type StudyReminderDeliveryChannel = z.infer<typeof StudyReminderDeliveryChannelEnum>

export const StudyReminderDeliveryStatusEnum = z.enum(['CLAIMED', 'DELIVERED', 'SKIPPED', 'FAILED'])
export type StudyReminderDeliveryStatus = z.infer<typeof StudyReminderDeliveryStatusEnum>

export const StudyReminderSkipReasonEnum = z.enum([
  'NO_ELIGIBLE_ENROLLMENT',
  'COURSE_STUDIED_TODAY',
  'ALL_CHANNELS_DISABLED'
])
export type StudyReminderSkipReason = z.infer<typeof StudyReminderSkipReasonEnum>

export const UpdateStudyReminderSettingSchema = z.object({
  isEnabled: z.boolean().optional(),
  reminderTime: z.string().regex(REMINDER_TIME_REGEX, 'reminderTime must be in HH:mm (24h) format').optional(),
  daysOfWeek: z
    .array(z.number().int().min(1).max(7))
    .min(1, 'daysOfWeek must contain at least one day (1..7)')
    .max(7, 'daysOfWeek can contain at most 7 days')
    .refine((arr) => new Set(arr).size === arr.length, 'daysOfWeek must contain unique values')
    .optional(),
  timezone: z.string().trim().min(1).max(50).optional(),
  channelInApp: z.boolean().optional(),
  channelEmail: z.boolean().optional(),
  streakAtRiskEnabled: z.boolean().optional(),
  inactivityDaysThreshold: z.number().int().min(2).max(14).optional()
})

export type UpdateStudyReminderSettingInput = z.infer<typeof UpdateStudyReminderSettingSchema>

export interface StudyReminderTargetCourseDTO {
  courseId: string
  slug: string
  title: string
  image: string
  progress: number
  ctaUrl: string
  selectionTier: 'IN_PROGRESS' | 'NOT_STARTED'
  selectionReason: string
  enrolledAt: Date
  lastCourseActivityAt: Date | null
  lastRemindedAt: Date | null
}

export interface StudyReminderTargetPreviewDTO {
  hasEligibleCourse: boolean
  eligibleCourseCount: number
  selectedCourse: StudyReminderTargetCourseDTO | null
  projectedTriggerType: StudyReminderTriggerType | null
  wouldSkipReason: StudyReminderSkipReason | null
  selectionExplanation: string
}

export interface StudyReminderSettingDTO {
  id: string | null
  userId: string
  isEnabled: boolean
  reminderTime: string
  daysOfWeek: number[]
  timezone: string
  channelInApp: boolean
  channelEmail: boolean
  streakAtRiskEnabled: boolean
  inactivityDaysThreshold: number
  nextRunAt: Date | null
  lastRemindedAt: Date | null
  createdAt: Date | null
  updatedAt: Date | null
}

export interface StudyReminderDeliveryDTO {
  id: string
  userId: string
  settingId: string
  selectedCourseId: string | null
  selectedCourse: {
    id: string
    title: string
    slug: string
    image: string
  } | null
  reminderType: StudyReminderTriggerType
  channel: StudyReminderDeliveryChannel
  periodKey: string
  status: StudyReminderDeliveryStatus
  attemptCount: number
  skipOrFailureReason: string | null
  metadata: Record<string, unknown> | null
  claimedAt: Date
  sentAt: Date | null
  createdAt: Date
  updatedAt: Date
}

export interface StudyReminderChannelOutcome {
  channel: StudyReminderDeliveryChannel
  status: 'DELIVERED' | 'SKIPPED' | 'FAILED' | 'DUPLICATE'
  deliveryId?: string
  attemptCount?: number
  skipOrFailureReason?: string | null
}

export interface StudyReminderExecutionResult {
  userId: string
  settingId: string
  periodKey: string
  outcome: 'DELIVERED' | 'PARTIAL_FAILURE' | 'FAILED' | 'SKIPPED' | 'DUPLICATE'
  reminderType: StudyReminderTriggerType
  skipReason: StudyReminderSkipReason | null
  targetUrl: string | null
  courseId: string | null
  courseSlug: string | null
  selectedCourse: {
    courseId: string
    slug: string
    title: string
    progress: number
    ctaUrl: string
    selectionTier: 'IN_PROGRESS' | 'NOT_STARTED'
  } | null
  channels: StudyReminderChannelOutcome[]
}

export interface StudyReminderSweepSummary {
  referenceDate: Date
  dueCount: number
  processedCount: number
  deliveredCount: number
  skippedCount: number
  failedCount: number
  duplicateCount: number
  lockContentionCount: number
  outcomes: StudyReminderExecutionResult[]
}
