import { CourseStatus, EEnrollmentStatus } from '@prisma/client'
import { StudyReminderTargetCourseDTO } from '~/models/studyReminder.model'
import { RawEnrollmentCandidateRow, UserReminderBatchData } from '~/repositories/studyReminder.repository'

/**
 * TMDEMY — STUDY REMINDER V2 DETERMINISTIC SINGLE-COURSE SELECTOR
 *
 * Pure, unit-testable course selection engine grounded EXCLUSIVELY in real
 * `Enrollment` records.
 *
 * Eligibility Criteria (ALL must hold):
 * 1. Real Enrollment record exists
 * 2. enrollment.status === ACTIVE (not CANCELED, not COMPLETED)
 * 3. 0 <= enrollment.progress < 100
 * 4. enrollment.completedAt === null
 * 5. course.status === APPROVED && course.isDestroyed === false && non-empty slug
 * 6. No Certificate exists for (userId, courseId)
 *
 * Deterministic Selection Priority (at most ONE course per execution):
 * - Priority 1 — IN_PROGRESS (`0 < progress < 100`):
 *     1. Oldest course-specific `lastCourseActivityAt` ASC (`null` first)
 *     2. Least recently reminded `lastRemindedAt` ASC (`null` first)
 *     3. Oldest `Enrollment.createdAt` ASC
 *     4. `courseId` ASC tie-breaker
 * - Priority 2 — NOT_STARTED (`progress === 0`):
 *     1. Least recently reminded `lastRemindedAt` ASC (`null` first)
 *     2. Oldest `Enrollment.createdAt` ASC
 *     3. `courseId` ASC tie-breaker
 */

export interface EligibleCourseCandidate {
  courseId: string
  slug: string
  title: string
  image: string
  progress: number
  enrolledAt: Date
  enrollmentCreatedAt: Date
  lastCourseActivityAt: Date | null
  lastRemindedAt: Date | null
}

export type CourseSelectionResult =
  | {
      found: true
      candidateCount: number
      selected: StudyReminderTargetCourseDTO
    }
  | {
      found: false
      candidateCount: 0
      reason: 'NO_ELIGIBLE_ENROLLMENT'
    }

function compareNullableDatesAsc(a: Date | null | undefined, b: Date | null | undefined): number {
  const aMs = a ? a.getTime() : null
  const bMs = b ? b.getTime() : null
  if (aMs === null && bMs === null) return 0
  if (aMs === null) return -1
  if (bMs === null) return 1
  return aMs - bMs
}

export function isEnrollmentEligibleForReminder(
  row: RawEnrollmentCandidateRow,
  certificateCourseIds: ReadonlySet<string>
): boolean {
  if (row.status !== EEnrollmentStatus.ACTIVE) return false
  if (row.completedAt !== null) return false
  if (row.progress < 0 || row.progress >= 100) return false
  if (certificateCourseIds.has(row.courseId)) return false
  if (row.course.status !== CourseStatus.APPROVED) return false
  if (row.course.isDestroyed) return false
  if (!row.course.slug || row.course.slug.trim().length === 0) return false
  return true
}

export function extractEligibleCourseCandidates(batchData: UserReminderBatchData): EligibleCourseCandidate[] {
  const candidates: EligibleCourseCandidate[] = []
  for (const row of batchData.enrollments) {
    if (!isEnrollmentEligibleForReminder(row, batchData.certificateCourseIds)) {
      continue
    }
    candidates.push({
      courseId: row.courseId,
      slug: row.course.slug,
      title: row.course.title,
      image: row.course.image || '',
      progress: row.progress,
      enrolledAt: row.enrolledAt,
      enrollmentCreatedAt: row.createdAt,
      lastCourseActivityAt: batchData.courseLastActivityMap.get(row.courseId) ?? null,
      lastRemindedAt: batchData.courseLastRemindedMap.get(row.courseId) ?? null
    })
  }
  return candidates
}

/**
 * Pure deterministic single-course selection algorithm.
 */
export function selectReminderCourse(candidates: EligibleCourseCandidate[]): CourseSelectionResult {
  if (candidates.length === 0) {
    return {
      found: false,
      candidateCount: 0,
      reason: 'NO_ELIGIBLE_ENROLLMENT'
    }
  }

  const inProgress = candidates.filter((c) => c.progress > 0 && c.progress < 100)
  if (inProgress.length > 0) {
    const sorted = [...inProgress].sort((a, b) => {
      const actDiff = compareNullableDatesAsc(a.lastCourseActivityAt, b.lastCourseActivityAt)
      if (actDiff !== 0) return actDiff

      const remDiff = compareNullableDatesAsc(a.lastRemindedAt, b.lastRemindedAt)
      if (remDiff !== 0) return remDiff

      const createdDiff = a.enrollmentCreatedAt.getTime() - b.enrollmentCreatedAt.getTime()
      if (createdDiff !== 0) return createdDiff

      return a.courseId.localeCompare(b.courseId)
    })

    const winner = sorted[0]
    const reason =
      inProgress.length === 1
        ? `Prioritized sole in-progress enrolled course (${winner.progress}% completed).`
        : `Prioritized in-progress enrolled course (${winner.progress}%) with oldest course activity / least recent reminder.`

    return {
      found: true,
      candidateCount: candidates.length,
      selected: {
        courseId: winner.courseId,
        slug: winner.slug,
        title: winner.title,
        image: winner.image,
        progress: winner.progress,
        ctaUrl: `/courses/${winner.slug}`,
        selectionTier: 'IN_PROGRESS',
        selectionReason: reason,
        enrolledAt: winner.enrolledAt,
        lastCourseActivityAt: winner.lastCourseActivityAt,
        lastRemindedAt: winner.lastRemindedAt
      }
    }
  }

  const notStarted = candidates.filter((c) => c.progress === 0)
  if (notStarted.length > 0) {
    const sorted = [...notStarted].sort((a, b) => {
      const remDiff = compareNullableDatesAsc(a.lastRemindedAt, b.lastRemindedAt)
      if (remDiff !== 0) return remDiff

      const createdDiff = a.enrollmentCreatedAt.getTime() - b.enrollmentCreatedAt.getTime()
      if (createdDiff !== 0) return createdDiff

      return a.courseId.localeCompare(b.courseId)
    })

    const winner = sorted[0]
    const reason =
      notStarted.length === 1
        ? 'Prioritized enrolled course ready to start (0% progress).'
        : 'Prioritized not-started enrolled course with least recent reminder / oldest enrollment.'

    return {
      found: true,
      candidateCount: candidates.length,
      selected: {
        courseId: winner.courseId,
        slug: winner.slug,
        title: winner.title,
        image: winner.image,
        progress: winner.progress,
        ctaUrl: `/courses/${winner.slug}`,
        selectionTier: 'NOT_STARTED',
        selectionReason: reason,
        enrolledAt: winner.enrolledAt,
        lastCourseActivityAt: winner.lastCourseActivityAt,
        lastRemindedAt: winner.lastRemindedAt
      }
    }
  }

  return {
    found: false,
    candidateCount: 0,
    reason: 'NO_ELIGIBLE_ENROLLMENT'
  }
}

export function selectReminderCourseFromBatchData(batchData: UserReminderBatchData): CourseSelectionResult {
  const candidates = extractEligibleCourseCandidates(batchData)
  return selectReminderCourse(candidates)
}
