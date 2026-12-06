import crypto from 'crypto'
import { ENotificationType, Prisma } from '@prisma/client'
import { PrismaTransactionClient } from '~/config/prisma'
import {
  DEFAULT_INACTIVITY_THRESHOLD_DAYS,
  DEFAULT_REMINDER_DAYS,
  DEFAULT_REMINDER_TIME,
  DEFAULT_REMINDER_TIMEZONE,
  StudyReminderChannel,
  StudyReminderChannelOutcome,
  StudyReminderDeliveryChannel,
  StudyReminderDeliveryDTO,
  StudyReminderDeliveryStatus,
  StudyReminderExecutionResult,
  StudyReminderSettingDTO,
  StudyReminderSkipReason,
  StudyReminderTargetCourseDTO,
  StudyReminderTargetPreviewDTO,
  StudyReminderTriggerType,
  UpdateStudyReminderSettingInput,
  UpdateStudyReminderSettingSchema
} from '~/models/studyReminder.model'
import {
  acquireSettingProcessingLock,
  claimOrRecoverDelivery,
  DueStudyReminderSettingPayload,
  finalizeDelivery,
  findRecentStudyReminderDeliveriesByUserId,
  findReminderBatchDataForUsers,
  findStudyReminderSettingByUserId,
  findUserWithReminderMetaById,
  releaseSettingLockAndAdvanceSchedule,
  ReminderUserMeta,
  upsertStudyReminderSetting,
  UserReminderBatchData
} from '~/repositories/studyReminder.repository'
import { pushNotificationService } from '~/services/notification.service'
import { computeEffectiveStreakState, getDayDifference, getHoChiMinhDateString } from '~/services/streak.service'
import { recordCourseRemindedTimestampService } from '~/services/studyReminderActivity.service'
import { selectReminderCourseFromBatchData } from '~/services/studyReminderCourseSelector.service'
import { studyReminderEmail } from '~/styles/sendEmailTemplate'
import { SendEmailOptions, ServiceResponse } from '~/types/type'
import { sendEmail } from '~/utils/nodeMailer'
import { computeNextReminderRunAt, normalizeReminderDaysOfWeek } from '~/utils/studyReminderSchedule'
import { isValidUUID } from '~/utils/uuid'

/**
 * TMDEMY — STUDY REMINDER V2 BUSINESS DECISION ENGINE & API SERVICE
 *
 * Strictly Enrollment-grounded single-course reminder engine:
 * 1. Real Enrollment Only — strictly targets active enrolled courses (`/courses/:slug`).
 * 2. One Eligible Course Per Execution — shared across In-App and Email (`/courses/:slug`).
 * 3. Course-Specific Activity — per-course `UserCourseActivity` + real `Progress` timestamps.
 * 4. Trigger Priority:
 *      1) INACTIVITY_NUDGE (selected course inactive >= inactivityDaysThreshold days)
 *      2) STREAK_AT_RISK (verified TMdemy streak at risk & no meaningful learning today)
 *      3) DAILY_STUDY (due schedule & selected course not already studied today in Asia/Ho_Chi_Minh)
 * 5. Independent Fail-Open Multi-Channel Delivery with Atomic Deduplication & Stale Claim Recovery.
 */

export type ReminderEmailSender = (options: SendEmailOptions) => Promise<void>
export type ReminderNotificationPusher = typeof pushNotificationService

export interface StudyReminderDeliveryDeps {
  emailSender?: ReminderEmailSender
  notificationPusher?: ReminderNotificationPusher
  tx?: PrismaTransactionClient
}

export interface ReminderDecisionContext {
  inactivityDaysThreshold: number
  streakAtRiskEnabled: boolean
  channelInApp: boolean
  channelEmail: boolean
}

export interface ReminderEvaluation {
  hasEligibleCourse: boolean
  eligibleCourseCount: number
  selectedCourse: StudyReminderTargetCourseDTO | null
  triggerType: StudyReminderTriggerType | null
  skipReason: StudyReminderSkipReason | null
  courseInactiveDays: number | null
  courseStudiedToday: boolean
  selectionExplanation: string
}

interface SharedReminderPayload {
  settingId: string
  userId: string
  username: string
  email: string
  currentStreak: number
  periodKey: string
  reminderType: StudyReminderTriggerType
  course: StudyReminderTargetCourseDTO
  inAppMessage: string
  emailSubject: string
  emailHeadline: string
  emailBody: string
  ctaLabel: string
  courseInactiveDays: number | null
  isTest: boolean
}

const VALID_TRIGGER_TYPES = new Set<string>(['INACTIVITY_NUDGE', 'STREAK_AT_RISK', 'DAILY_STUDY'])
const VALID_CHANNELS = new Set<string>(['IN_APP', 'EMAIL', 'SYSTEM'])
const VALID_STATUSES = new Set<string>(['CLAIMED', 'DELIVERED', 'SKIPPED', 'FAILED'])

function parseTriggerType(raw: string): StudyReminderTriggerType {
  return VALID_TRIGGER_TYPES.has(raw) ? (raw as StudyReminderTriggerType) : 'DAILY_STUDY'
}

function parseChannel(raw: string): StudyReminderDeliveryChannel {
  return VALID_CHANNELS.has(raw) ? (raw as StudyReminderDeliveryChannel) : 'SYSTEM'
}

function parseStatus(raw: string): StudyReminderDeliveryStatus {
  return VALID_STATUSES.has(raw) ? (raw as StudyReminderDeliveryStatus) : 'FAILED'
}

function toRecordOrNull(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return null
}

function getClientBaseUrl(): string {
  const raw = process.env.URL_CLIENT?.trim() || 'http://localhost:3000'
  return raw.replace(/\/+$/, '')
}

function buildDefaultSettingDTO(userId: string): StudyReminderSettingDTO {
  return {
    id: null,
    userId,
    isEnabled: false,
    reminderTime: DEFAULT_REMINDER_TIME,
    daysOfWeek: [...DEFAULT_REMINDER_DAYS],
    timezone: DEFAULT_REMINDER_TIMEZONE,
    channelInApp: true,
    channelEmail: false,
    streakAtRiskEnabled: true,
    inactivityDaysThreshold: DEFAULT_INACTIVITY_THRESHOLD_DAYS,
    nextRunAt: null,
    lastRemindedAt: null,
    createdAt: null,
    updatedAt: null
  }
}

function serializeSettingDTO(row: {
  id: string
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
  createdAt: Date
  updatedAt: Date
}): StudyReminderSettingDTO {
  return {
    id: row.id,
    userId: row.userId,
    isEnabled: row.isEnabled,
    reminderTime: row.reminderTime,
    daysOfWeek: normalizeReminderDaysOfWeek(row.daysOfWeek),
    timezone: row.timezone,
    channelInApp: row.channelInApp,
    channelEmail: row.channelEmail,
    streakAtRiskEnabled: row.streakAtRiskEnabled,
    inactivityDaysThreshold: row.inactivityDaysThreshold,
    nextRunAt: row.nextRunAt,
    lastRemindedAt: row.lastRemindedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  }
}

/**
 * Pure deterministic decision evaluator for target selection, skip conditions,
 * and trigger type priority (`INACTIVITY_NUDGE` > `STREAK_AT_RISK` > `DAILY_STUDY`).
 */
export function evaluateStudyReminderDecision(params: {
  userMeta: ReminderUserMeta
  setting: ReminderDecisionContext
  batchData: UserReminderBatchData
  referenceDate: Date
  ignoreStudiedToday?: boolean
}): ReminderEvaluation {
  const { userMeta, setting, batchData, referenceDate, ignoreStudiedToday = false } = params
  const selection = selectReminderCourseFromBatchData(batchData)

  if (!selection.found) {
    return {
      hasEligibleCourse: false,
      eligibleCourseCount: 0,
      selectedCourse: null,
      triggerType: null,
      skipReason: 'NO_ELIGIBLE_ENROLLMENT',
      courseInactiveDays: null,
      courseStudiedToday: false,
      selectionExplanation:
        'No eligible active enrollment found (requires active, uncompleted, non-certified enrollment in an approved course).'
    }
  }

  const course = selection.selected
  const todayYmd = getHoChiMinhDateString(referenceDate)

  const courseStudiedToday =
    course.lastCourseActivityAt !== null &&
    getDayDifference(getHoChiMinhDateString(course.lastCourseActivityAt), todayYmd) === 0

  const courseAnchorDate = course.lastCourseActivityAt ?? course.enrolledAt
  const courseInactiveDays = Math.max(0, getDayDifference(getHoChiMinhDateString(courseAnchorDate), todayYmd))

  // Priority: 1. INACTIVITY_NUDGE -> 2. STREAK_AT_RISK -> 3. DAILY_STUDY
  let triggerType: StudyReminderTriggerType = 'DAILY_STUDY'

  if (courseInactiveDays >= setting.inactivityDaysThreshold) {
    triggerType = 'INACTIVITY_NUDGE'
  } else {
    // Verified TMdemy streak source: streak is at risk ONLY when effective streak is AT_RISK
    // (storedCurrentStreak > 0 && lastActivityAt was strictly yesterday in Asia/Ho_Chi_Minh).
    const streakState = computeEffectiveStreakState({
      storedCurrentStreak: userMeta.currentStreak,
      longestStreak: userMeta.longestStreak,
      lastActivityAt: userMeta.lastActivityAt,
      referenceDate
    })

    if (setting.streakAtRiskEnabled && streakState.isAtRisk) {
      triggerType = 'STREAK_AT_RISK'
    }
  }

  if (!setting.channelInApp && !setting.channelEmail) {
    return {
      hasEligibleCourse: true,
      eligibleCourseCount: selection.candidateCount,
      selectedCourse: course,
      triggerType,
      skipReason: 'ALL_CHANNELS_DISABLED',
      courseInactiveDays,
      courseStudiedToday,
      selectionExplanation: `${course.selectionReason} Skipped because all delivery channels are disabled.`
    }
  }

  if (courseStudiedToday && !ignoreStudiedToday) {
    return {
      hasEligibleCourse: true,
      eligibleCourseCount: selection.candidateCount,
      selectedCourse: course,
      triggerType,
      skipReason: 'COURSE_STUDIED_TODAY',
      courseInactiveDays,
      courseStudiedToday,
      selectionExplanation: `${course.selectionReason} Selected course was already studied today in Asia/Ho_Chi_Minh.`
    }
  }

  return {
    hasEligibleCourse: true,
    eligibleCourseCount: selection.candidateCount,
    selectedCourse: course,
    triggerType,
    skipReason: null,
    courseInactiveDays,
    courseStudiedToday,
    selectionExplanation: course.selectionReason
  }
}

function buildSharedReminderCopy(params: {
  triggerType: StudyReminderTriggerType
  course: StudyReminderTargetCourseDTO
  currentStreak: number
  courseInactiveDays: number | null
  isTest: boolean
}): {
  inAppMessage: string
  emailSubject: string
  emailHeadline: string
  emailBody: string
  ctaLabel: string
} {
  const { triggerType, course, currentStreak, courseInactiveDays, isTest } = params
  const testPrefix = isTest ? '[Thử nghiệm] ' : ''
  const ctaLabel = course.selectionTier === 'IN_PROGRESS' ? 'Tiếp tục học ngay' : 'Bắt đầu bài học đầu tiên'

  if (triggerType === 'INACTIVITY_NUDGE') {
    const daysText = courseInactiveDays && courseInactiveDays >= 2 ? `${courseInactiveDays} ngày` : 'vài ngày'
    const progressPart =
      course.selectionTier === 'IN_PROGRESS'
        ? `bạn đã hoàn thành ${course.progress}%`
        : 'bạn vẫn chưa bắt đầu bài học đầu tiên'
    return {
      inAppMessage: `${testPrefix}Đã ${daysText} bạn chưa quay lại khóa "${course.title}" (${course.progress}%). Vào học tiếp ngay hôm nay nhé!`,
      emailSubject: `${testPrefix}Đã ${daysText} bạn chưa học "${course.title}" — Quay lại ngay!`,
      emailHeadline: `Khóa học "${course.title}" đang chờ bạn`,
      emailBody: `Đã ${daysText} kể từ lần học gần nhất của bạn ở khóa "${course.title}" (${progressPart}). Chỉ cần 15 phút tập trung hôm nay để giữ nhịp tiến độ!`,
      ctaLabel
    }
  }

  if (triggerType === 'STREAK_AT_RISK') {
    return {
      inAppMessage: `${testPrefix}Chuỗi ${currentStreak} ngày học của bạn sắp gián đoạn! Hoàn thành 1 bài trong "${course.title}" (${course.progress}%) hôm nay để giữ streak.`,
      emailSubject: `${testPrefix}Bảo vệ chuỗi ${currentStreak} ngày học cùng "${course.title}"`,
      emailHeadline: `Đừng để chuỗi ${currentStreak} ngày học bị gián đoạn!`,
      emailBody: `Bạn đang duy trì chuỗi ${currentStreak} ngày học liên tiếp. Hãy quay lại khóa học "${course.title}" (${course.progress}%) và hoàn thành ít nhất một bài học trong hôm nay để giữ vững thành tích.`,
      ctaLabel
    }
  }

  if (course.selectionTier === 'NOT_STARTED') {
    return {
      inAppMessage: `${testPrefix}Đến giờ học rồi! Bắt đầu bài học đầu tiên trong khóa "${course.title}" ngay hôm nay nhé.`,
      emailSubject: `${testPrefix}Đến giờ học: Bắt đầu khóa "${course.title}"`,
      emailHeadline: `Sẵn sàng khởi động khóa "${course.title}"?`,
      emailBody: `Bạn đã ghi danh khóa học "${course.title}". Hãy dành 15–20 phút hôm nay để bắt đầu bài học đầu tiên và tạo đà tiến bộ mỗi ngày.`,
      ctaLabel
    }
  }

  return {
    inAppMessage: `${testPrefix}Đến giờ học rồi! Tiếp tục khóa "${course.title}" (đang ở mức ${course.progress}%) để tiến gần hơn tới chứng chỉ nhé.`,
    emailSubject: `${testPrefix}Đến giờ học: Tiếp tục "${course.title}" (${course.progress}%)`,
    emailHeadline: `Tiếp tục hành trình với "${course.title}"`,
    emailBody: `Bạn đã hoàn thành ${course.progress}% khóa học "${course.title}". Dành một chút thời gian hôm nay để chinh phục bài học tiếp theo nhé!`,
    ctaLabel
  }
}

function getEnabledChannels(setting: { channelInApp: boolean; channelEmail: boolean }): StudyReminderChannel[] {
  const channels: StudyReminderChannel[] = []
  if (setting.channelInApp) channels.push('IN_APP')
  if (setting.channelEmail) channels.push('EMAIL')
  return channels
}

function summarizeOutcome(channels: StudyReminderChannelOutcome[]): StudyReminderExecutionResult['outcome'] {
  const delivered = channels.filter((c) => c.status === 'DELIVERED').length
  const failed = channels.filter((c) => c.status === 'FAILED').length
  const skipped = channels.filter((c) => c.status === 'SKIPPED').length
  const duplicated = channels.filter((c) => c.status === 'DUPLICATE').length

  if (delivered > 0 && failed > 0) return 'PARTIAL_FAILURE'
  if (delivered > 0) return 'DELIVERED'
  if (failed > 0) return 'FAILED'
  if (skipped > 0) return 'SKIPPED'
  if (duplicated > 0) return 'DUPLICATE'
  return 'SKIPPED'
}

async function dispatchInAppAdapter(
  payload: SharedReminderPayload,
  metadata: Prisma.InputJsonValue,
  deps?: StudyReminderDeliveryDeps
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const pusher = deps?.notificationPusher ?? pushNotificationService
  try {
    const res = await pusher({
      senderId: null,
      receiverId: payload.userId,
      type: ENotificationType.STUDY_REMINDER,
      message: payload.inAppMessage,
      relatedId: payload.course.courseId,
      metadata,
      tx: deps?.tx
    })
    if (res.success) {
      return { ok: true }
    }
    return { ok: false, reason: res.message || 'In-app notification dispatch failed.' }
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : String(err)
    console.error(`[StudyReminderService] IN_APP adapter error for user ${payload.userId}: ${rawMsg}`)
    return { ok: false, reason: 'Failed to dispatch in-app notification.' }
  }
}

async function dispatchEmailAdapter(
  payload: SharedReminderPayload,
  deps?: StudyReminderDeliveryDeps
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const hasSmtpConfig = Boolean(process.env.EMAIL_NAME?.trim() && process.env.EMAIL_APP_PASSWORD?.trim())
  if (!deps?.emailSender && !hasSmtpConfig) {
    return { ok: false, reason: 'Email delivery skipped: SMTP credentials are not configured.' }
  }

  try {
    const ctaUrl = `${getClientBaseUrl()}${payload.course.ctaUrl}`
    const template = studyReminderEmail({
      username: payload.username,
      subject: payload.emailSubject,
      headline: payload.emailHeadline,
      bodyMessage: payload.emailBody,
      ctaLabel: payload.ctaLabel,
      ctaUrl,
      courseTitle: payload.course.title,
      courseProgress: payload.course.progress,
      currentStreak: payload.currentStreak
    })

    const mailer = deps?.emailSender ?? sendEmail
    await mailer({
      to: payload.email,
      subject: template.subject,
      text: template.text,
      html: template.html
    })
    return { ok: true }
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : String(err)
    console.error(`[StudyReminderService] EMAIL adapter error for user ${payload.userId}: ${rawMsg}`)
    return { ok: false, reason: 'Email delivery failed due to an upstream SMTP error.' }
  }
}

async function recordSkippedExecution(
  params: {
    userId: string
    settingId: string
    selectedCourseId: string | null
    courseSlug?: string | null
    courseTitle?: string | null
    reminderType: StudyReminderTriggerType
    periodKey: string
    skipReason: StudyReminderSkipReason
    referenceDate: Date
    isTest: boolean
  },
  tx?: PrismaTransactionClient
): Promise<StudyReminderChannelOutcome> {
  const metadata: Prisma.InputJsonValue = {
    version: 2,
    skipReason: params.skipReason,
    courseId: params.selectedCourseId,
    courseSlug: params.courseSlug ?? null,
    courseTitle: params.courseTitle ?? null,
    ...(params.isTest ? { isTest: true } : {})
  }

  const claim = await claimOrRecoverDelivery(
    {
      userId: params.userId,
      settingId: params.settingId,
      selectedCourseId: params.selectedCourseId,
      reminderType: params.reminderType,
      channel: 'SYSTEM',
      periodKey: params.periodKey,
      metadata,
      referenceDate: params.referenceDate,
      allowRetryOnFailed: false
    },
    tx
  )

  if (!claim.claimed) {
    return {
      channel: 'SYSTEM',
      status: 'DUPLICATE',
      skipOrFailureReason: params.skipReason
    }
  }

  await finalizeDelivery(
    claim.id,
    {
      status: 'SKIPPED',
      skipOrFailureReason: params.skipReason,
      metadata,
      sentAt: null
    },
    tx
  )

  return {
    channel: 'SYSTEM',
    status: 'SKIPPED',
    deliveryId: claim.id,
    attemptCount: claim.attemptCount,
    skipOrFailureReason: params.skipReason
  }
}

async function dispatchSharedReminderAcrossChannels(
  payload: SharedReminderPayload,
  channels: StudyReminderChannel[],
  referenceDate: Date,
  deps?: StudyReminderDeliveryDeps
): Promise<StudyReminderChannelOutcome[]> {
  const sharedMetadata: Prisma.InputJsonValue = {
    version: 2,
    reminderType: payload.reminderType,
    targetUrl: payload.course.ctaUrl,
    courseId: payload.course.courseId,
    courseSlug: payload.course.slug,
    courseTitle: payload.course.title,
    courseProgress: payload.course.progress,
    selectionTier: payload.course.selectionTier,
    currentStreak: payload.currentStreak,
    ...(payload.courseInactiveDays !== null ? { courseInactiveDays: payload.courseInactiveDays } : {}),
    ...(payload.isTest ? { isTest: true } : {})
  }

  const outcomes: StudyReminderChannelOutcome[] = []

  for (const channel of channels) {
    const claim = await claimOrRecoverDelivery(
      {
        userId: payload.userId,
        settingId: payload.settingId,
        selectedCourseId: payload.course.courseId,
        reminderType: payload.reminderType,
        channel,
        periodKey: payload.periodKey,
        metadata: sharedMetadata,
        referenceDate,
        allowRetryOnFailed: true
      },
      deps?.tx
    )

    if (!claim.claimed) {
      outcomes.push({ channel, status: 'DUPLICATE' })
      continue
    }

    const result =
      channel === 'IN_APP'
        ? await dispatchInAppAdapter(payload, sharedMetadata, deps)
        : await dispatchEmailAdapter(payload, deps)

    if (result.ok) {
      await finalizeDelivery(
        claim.id,
        {
          status: 'DELIVERED',
          skipOrFailureReason: null,
          sentAt: referenceDate
        },
        deps?.tx
      )
      outcomes.push({
        channel,
        status: 'DELIVERED',
        deliveryId: claim.id,
        attemptCount: claim.attemptCount
      })
    } else {
      await finalizeDelivery(
        claim.id,
        {
          status: 'FAILED',
          skipOrFailureReason: result.reason,
          sentAt: null
        },
        deps?.tx
      )
      outcomes.push({
        channel,
        status: 'FAILED',
        deliveryId: claim.id,
        attemptCount: claim.attemptCount,
        skipOrFailureReason: result.reason
      })
    }
  }

  return outcomes
}

/**
 * Executes ONE scheduled Study Reminder V2 evaluation & delivery for a due setting.
 */
export const executeStudyReminderForDueSetting = async (params: {
  dueSetting: DueStudyReminderSettingPayload
  batchData: UserReminderBatchData
  referenceDate: Date
  deps?: StudyReminderDeliveryDeps
}): Promise<{ lockAcquired: boolean; result?: StudyReminderExecutionResult }> => {
  const { dueSetting, batchData, referenceDate, deps } = params
  const lockId = `rem-v2-${process.pid}-${crypto.randomUUID()}`

  const locked = await acquireSettingProcessingLock(dueSetting.id, lockId, referenceDate, deps?.tx)
  if (!locked) {
    return { lockAcquired: false }
  }

  let anyDelivered = false
  let shouldAdvanceSchedule = true

  try {
    const periodKey = getHoChiMinhDateString(referenceDate)

    const evaluation = evaluateStudyReminderDecision({
      userMeta: dueSetting.user,
      setting: dueSetting,
      batchData,
      referenceDate,
      ignoreStudiedToday: false
    })

    if (
      !evaluation.hasEligibleCourse ||
      !evaluation.selectedCourse ||
      !evaluation.triggerType ||
      evaluation.skipReason
    ) {
      const skipReason: StudyReminderSkipReason = evaluation.skipReason ?? 'NO_ELIGIBLE_ENROLLMENT'
      const reminderType: StudyReminderTriggerType = evaluation.triggerType ?? 'DAILY_STUDY'

      const skipOutcome = await recordSkippedExecution(
        {
          userId: dueSetting.userId,
          settingId: dueSetting.id,
          selectedCourseId: evaluation.selectedCourse?.courseId ?? null,
          courseSlug: evaluation.selectedCourse?.slug ?? null,
          courseTitle: evaluation.selectedCourse?.title ?? null,
          reminderType,
          periodKey,
          skipReason,
          referenceDate,
          isTest: false
        },
        deps?.tx
      )

      return {
        lockAcquired: true,
        result: {
          userId: dueSetting.userId,
          settingId: dueSetting.id,
          periodKey,
          outcome: skipOutcome.status === 'DUPLICATE' ? 'DUPLICATE' : 'SKIPPED',
          reminderType,
          skipReason,
          targetUrl: null,
          courseId: evaluation.selectedCourse?.courseId ?? null,
          courseSlug: evaluation.selectedCourse?.slug ?? null,
          selectedCourse: evaluation.selectedCourse
            ? {
                courseId: evaluation.selectedCourse.courseId,
                slug: evaluation.selectedCourse.slug,
                title: evaluation.selectedCourse.title,
                progress: evaluation.selectedCourse.progress,
                ctaUrl: evaluation.selectedCourse.ctaUrl,
                selectionTier: evaluation.selectedCourse.selectionTier
              }
            : null,
          channels: [skipOutcome]
        }
      }
    }

    const enabledChannels = getEnabledChannels(dueSetting)
    const effectiveStreak = computeEffectiveStreakState({
      storedCurrentStreak: dueSetting.user.currentStreak,
      longestStreak: dueSetting.user.longestStreak,
      lastActivityAt: dueSetting.user.lastActivityAt,
      referenceDate
    }).effectiveCurrentStreak

    const copy = buildSharedReminderCopy({
      triggerType: evaluation.triggerType,
      course: evaluation.selectedCourse,
      currentStreak: effectiveStreak,
      courseInactiveDays: evaluation.courseInactiveDays,
      isTest: false
    })

    const sharedPayload: SharedReminderPayload = {
      settingId: dueSetting.id,
      userId: dueSetting.userId,
      username: dueSetting.user.username,
      email: dueSetting.user.email,
      currentStreak: effectiveStreak,
      periodKey,
      reminderType: evaluation.triggerType,
      course: evaluation.selectedCourse,
      inAppMessage: copy.inAppMessage,
      emailSubject: copy.emailSubject,
      emailHeadline: copy.emailHeadline,
      emailBody: copy.emailBody,
      ctaLabel: copy.ctaLabel,
      courseInactiveDays: evaluation.courseInactiveDays,
      isTest: false
    }

    const channelOutcomes = await dispatchSharedReminderAcrossChannels(
      sharedPayload,
      enabledChannels,
      referenceDate,
      deps
    )
    const overallOutcome = summarizeOutcome(channelOutcomes)
    anyDelivered = channelOutcomes.some((c) => c.status === 'DELIVERED')

    if (anyDelivered) {
      await recordCourseRemindedTimestampService(
        dueSetting.userId,
        evaluation.selectedCourse.courseId,
        referenceDate,
        deps?.tx
      )
    }

    return {
      lockAcquired: true,
      result: {
        userId: dueSetting.userId,
        settingId: dueSetting.id,
        periodKey,
        outcome: overallOutcome,
        reminderType: evaluation.triggerType,
        skipReason: null,
        targetUrl: evaluation.selectedCourse.ctaUrl,
        courseId: evaluation.selectedCourse.courseId,
        courseSlug: evaluation.selectedCourse.slug,
        selectedCourse: {
          courseId: evaluation.selectedCourse.courseId,
          slug: evaluation.selectedCourse.slug,
          title: evaluation.selectedCourse.title,
          progress: evaluation.selectedCourse.progress,
          ctaUrl: evaluation.selectedCourse.ctaUrl,
          selectionTier: evaluation.selectedCourse.selectionTier
        },
        channels: channelOutcomes
      }
    }
  } catch (err) {
    shouldAdvanceSchedule = false
    throw err
  } finally {
    const nextRunAt = shouldAdvanceSchedule
      ? dueSetting.isEnabled
        ? computeNextReminderRunAt(dueSetting.reminderTime, dueSetting.daysOfWeek, referenceDate, true)
        : null
      : undefined

    await releaseSettingLockAndAdvanceSchedule(
      dueSetting.id,
      lockId,
      {
        ...(nextRunAt !== undefined ? { nextRunAt } : {}),
        ...(anyDelivered ? { lastRemindedAt: referenceDate } : {})
      },
      deps?.tx
    ).catch((unlockErr: unknown) => {
      const msg = unlockErr instanceof Error ? unlockErr.message : String(unlockErr)
      console.error(`[StudyReminderService] Failed to release lock for setting ${dueSetting.id}: ${msg}`)
    })
  }
}

// ==========================================
// PUBLIC REST API SERVICES (/api/study-reminders/*)
// ==========================================

export const getStudyReminderSettingsService = async (
  userId: string
): Promise<ServiceResponse<StudyReminderSettingDTO>> => {
  if (!isValidUUID(userId)) {
    return { success: false, statusCode: 400, message: 'Invalid user ID' }
  }

  const existing = await findStudyReminderSettingByUserId(userId)
  if (!existing) {
    return {
      success: true,
      statusCode: 200,
      message: 'Fetched default study reminder settings successfully',
      data: buildDefaultSettingDTO(userId)
    }
  }

  return {
    success: true,
    statusCode: 200,
    message: 'Fetched study reminder settings successfully',
    data: serializeSettingDTO(existing)
  }
}

export const updateStudyReminderSettingsService = async (
  userId: string,
  rawInput: UpdateStudyReminderSettingInput,
  referenceDate: Date = new Date()
): Promise<ServiceResponse<StudyReminderSettingDTO>> => {
  if (!isValidUUID(userId)) {
    return { success: false, statusCode: 400, message: 'Invalid user ID' }
  }

  const parsed = UpdateStudyReminderSettingSchema.safeParse(rawInput)
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || 'Invalid study reminder settings payload'
    return { success: false, statusCode: 400, message: firstIssue }
  }

  const existing = await findStudyReminderSettingByUserId(userId)
  const input = parsed.data

  const isEnabled = input.isEnabled ?? existing?.isEnabled ?? true
  const reminderTime = input.reminderTime ?? existing?.reminderTime ?? DEFAULT_REMINDER_TIME
  const daysOfWeek = normalizeReminderDaysOfWeek(input.daysOfWeek ?? existing?.daysOfWeek ?? DEFAULT_REMINDER_DAYS)
  const timezone = DEFAULT_REMINDER_TIMEZONE
  const channelInApp = input.channelInApp ?? existing?.channelInApp ?? true
  const channelEmail = input.channelEmail ?? existing?.channelEmail ?? false
  const streakAtRiskEnabled = input.streakAtRiskEnabled ?? existing?.streakAtRiskEnabled ?? true
  const inactivityDaysThreshold =
    input.inactivityDaysThreshold ?? existing?.inactivityDaysThreshold ?? DEFAULT_INACTIVITY_THRESHOLD_DAYS

  if (isEnabled && !channelInApp && !channelEmail) {
    return {
      success: false,
      statusCode: 400,
      message: 'Enable at least one delivery channel (In-App or Email) when study reminders are active'
    }
  }

  const nextRunAt = isEnabled ? computeNextReminderRunAt(reminderTime, daysOfWeek, referenceDate, true) : null

  const saved = await upsertStudyReminderSetting(userId, {
    isEnabled,
    reminderTime,
    daysOfWeek,
    timezone,
    channelInApp,
    channelEmail,
    streakAtRiskEnabled,
    inactivityDaysThreshold,
    nextRunAt
  })

  return {
    success: true,
    statusCode: 200,
    message: 'Study reminder settings updated successfully',
    data: serializeSettingDTO(saved)
  }
}

export const getStudyReminderPreviewTargetService = async (
  userId: string,
  referenceDate: Date = new Date()
): Promise<ServiceResponse<StudyReminderTargetPreviewDTO>> => {
  if (!isValidUUID(userId)) {
    return { success: false, statusCode: 400, message: 'Invalid user ID' }
  }

  const [userMeta, existingSetting, batchMap] = await Promise.all([
    findUserWithReminderMetaById(userId),
    findStudyReminderSettingByUserId(userId),
    findReminderBatchDataForUsers([userId])
  ])

  if (!userMeta) {
    return { success: false, statusCode: 404, message: 'User not found' }
  }

  const batchData = batchMap.get(userId) ?? {
    enrollments: [],
    certificateCourseIds: new Set<string>(),
    courseLastActivityMap: new Map<string, Date>(),
    courseLastRemindedMap: new Map<string, Date>()
  }

  const evaluation = evaluateStudyReminderDecision({
    userMeta,
    setting: {
      inactivityDaysThreshold: existingSetting?.inactivityDaysThreshold ?? DEFAULT_INACTIVITY_THRESHOLD_DAYS,
      streakAtRiskEnabled: existingSetting?.streakAtRiskEnabled ?? true,
      channelInApp: existingSetting?.channelInApp ?? true,
      channelEmail: existingSetting?.channelEmail ?? false
    },
    batchData,
    referenceDate,
    ignoreStudiedToday: false
  })

  return {
    success: true,
    statusCode: 200,
    message: 'Computed study reminder target preview successfully',
    data: {
      hasEligibleCourse: evaluation.hasEligibleCourse,
      eligibleCourseCount: evaluation.eligibleCourseCount,
      selectedCourse: evaluation.selectedCourse,
      projectedTriggerType: evaluation.triggerType,
      wouldSkipReason: evaluation.skipReason,
      selectionExplanation: evaluation.selectionExplanation
    }
  }
}

export const getStudyReminderHistoryService = async (
  userId: string,
  limit: number = 20
): Promise<ServiceResponse<StudyReminderDeliveryDTO[]>> => {
  if (!isValidUUID(userId)) {
    return { success: false, statusCode: 400, message: 'Invalid user ID' }
  }

  const safeLimit = Math.min(Math.max(Math.trunc(limit) || 20, 1), 50)
  const rows = await findRecentStudyReminderDeliveriesByUserId(userId, safeLimit)

  const data: StudyReminderDeliveryDTO[] = rows.map((row) => ({
    id: row.id,
    userId: row.userId,
    settingId: row.settingId,
    selectedCourseId: row.selectedCourseId,
    selectedCourse: row.selectedCourse
      ? {
          id: row.selectedCourse.id,
          title: row.selectedCourse.title,
          slug: row.selectedCourse.slug,
          image: row.selectedCourse.image
        }
      : null,
    reminderType: parseTriggerType(row.reminderType),
    channel: parseChannel(row.channel),
    periodKey: row.periodKey,
    status: parseStatus(row.status),
    attemptCount: row.attemptCount,
    skipOrFailureReason: row.skipOrFailureReason,
    metadata: toRecordOrNull(row.metadata),
    claimedAt: row.claimedAt,
    sentAt: row.sentAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  }))

  return {
    success: true,
    statusCode: 200,
    message: 'Fetched study reminder delivery history successfully',
    data
  }
}

/**
 * Triggers an isolated test reminder (`TEST:<uuid>` periodKey) enforcing real Enrollment
 * eligibility without mutating scheduled `nextRunAt` or `UserCourseActivity.lastRemindedAt`.
 */
export const triggerTestStudyReminderService = async (
  userId: string,
  options?: {
    referenceDate?: Date
    deps?: StudyReminderDeliveryDeps
  }
): Promise<ServiceResponse<StudyReminderExecutionResult>> => {
  if (!isValidUUID(userId)) {
    return { success: false, statusCode: 400, message: 'Invalid user ID' }
  }

  const referenceDate = options?.referenceDate ?? new Date()
  const [userMeta, existingSetting, batchMap] = await Promise.all([
    findUserWithReminderMetaById(userId),
    findStudyReminderSettingByUserId(userId),
    findReminderBatchDataForUsers([userId])
  ])

  if (!userMeta) {
    return { success: false, statusCode: 404, message: 'User not found' }
  }

  const setting =
    existingSetting ??
    (await upsertStudyReminderSetting(userId, {
      isEnabled: false,
      reminderTime: DEFAULT_REMINDER_TIME,
      daysOfWeek: [...DEFAULT_REMINDER_DAYS],
      timezone: DEFAULT_REMINDER_TIMEZONE,
      channelInApp: true,
      channelEmail: false,
      streakAtRiskEnabled: true,
      inactivityDaysThreshold: DEFAULT_INACTIVITY_THRESHOLD_DAYS,
      nextRunAt: null
    }))

  const batchData = batchMap.get(userId) ?? {
    enrollments: [],
    certificateCourseIds: new Set<string>(),
    courseLastActivityMap: new Map<string, Date>(),
    courseLastRemindedMap: new Map<string, Date>()
  }

  const periodKey = `TEST:${crypto.randomUUID()}`

  const evaluation = evaluateStudyReminderDecision({
    userMeta,
    setting,
    batchData,
    referenceDate,
    ignoreStudiedToday: true
  })

  if (!evaluation.hasEligibleCourse || !evaluation.selectedCourse || !evaluation.triggerType || evaluation.skipReason) {
    const skipReason: StudyReminderSkipReason = evaluation.skipReason ?? 'NO_ELIGIBLE_ENROLLMENT'
    const reminderType: StudyReminderTriggerType = evaluation.triggerType ?? 'DAILY_STUDY'

    const skipOutcome = await recordSkippedExecution(
      {
        userId,
        settingId: setting.id,
        selectedCourseId: evaluation.selectedCourse?.courseId ?? null,
        courseSlug: evaluation.selectedCourse?.slug ?? null,
        courseTitle: evaluation.selectedCourse?.title ?? null,
        reminderType,
        periodKey,
        skipReason,
        referenceDate,
        isTest: true
      },
      options?.deps?.tx
    )

    return {
      success: true,
      statusCode: 200,
      message:
        skipReason === 'NO_ELIGIBLE_ENROLLMENT'
          ? 'No eligible enrolled course found; test reminder skipped.'
          : 'All delivery channels are disabled; test reminder skipped.',
      data: {
        userId,
        settingId: setting.id,
        periodKey,
        outcome: 'SKIPPED',
        reminderType,
        skipReason,
        targetUrl: null,
        courseId: evaluation.selectedCourse?.courseId ?? null,
        courseSlug: evaluation.selectedCourse?.slug ?? null,
        selectedCourse: evaluation.selectedCourse
          ? {
              courseId: evaluation.selectedCourse.courseId,
              slug: evaluation.selectedCourse.slug,
              title: evaluation.selectedCourse.title,
              progress: evaluation.selectedCourse.progress,
              ctaUrl: evaluation.selectedCourse.ctaUrl,
              selectionTier: evaluation.selectedCourse.selectionTier
            }
          : null,
        channels: [skipOutcome]
      }
    }
  }

  const enabledChannels = getEnabledChannels(setting)
  const effectiveStreak = computeEffectiveStreakState({
    storedCurrentStreak: userMeta.currentStreak,
    longestStreak: userMeta.longestStreak,
    lastActivityAt: userMeta.lastActivityAt,
    referenceDate
  }).effectiveCurrentStreak

  const copy = buildSharedReminderCopy({
    triggerType: evaluation.triggerType,
    course: evaluation.selectedCourse,
    currentStreak: effectiveStreak,
    courseInactiveDays: evaluation.courseInactiveDays,
    isTest: true
  })

  const sharedPayload: SharedReminderPayload = {
    settingId: setting.id,
    userId,
    username: userMeta.username,
    email: userMeta.email,
    currentStreak: effectiveStreak,
    periodKey,
    reminderType: evaluation.triggerType,
    course: evaluation.selectedCourse,
    inAppMessage: copy.inAppMessage,
    emailSubject: copy.emailSubject,
    emailHeadline: copy.emailHeadline,
    emailBody: copy.emailBody,
    ctaLabel: copy.ctaLabel,
    courseInactiveDays: evaluation.courseInactiveDays,
    isTest: true
  }

  const channelOutcomes = await dispatchSharedReminderAcrossChannels(
    sharedPayload,
    enabledChannels,
    referenceDate,
    options?.deps
  )
  const outcome = summarizeOutcome(channelOutcomes)

  return {
    success: true,
    statusCode: 200,
    message:
      outcome === 'DELIVERED'
        ? 'Test study reminder delivered successfully'
        : outcome === 'PARTIAL_FAILURE'
          ? 'Test study reminder partially delivered (one channel failed)'
          : 'Test study reminder failed to deliver',
    data: {
      userId,
      settingId: setting.id,
      periodKey,
      outcome,
      reminderType: evaluation.triggerType,
      skipReason: null,
      targetUrl: evaluation.selectedCourse.ctaUrl,
      courseId: evaluation.selectedCourse.courseId,
      courseSlug: evaluation.selectedCourse.slug,
      selectedCourse: {
        courseId: evaluation.selectedCourse.courseId,
        slug: evaluation.selectedCourse.slug,
        title: evaluation.selectedCourse.title,
        progress: evaluation.selectedCourse.progress,
        ctaUrl: evaluation.selectedCourse.ctaUrl,
        selectionTier: evaluation.selectedCourse.selectionTier
      },
      channels: channelOutcomes
    }
  }
}
