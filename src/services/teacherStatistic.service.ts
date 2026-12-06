import { prisma, PrismaTransactionClient } from '~/config/prisma'
import { findCourseById } from '~/repositories/course.repository'
import { findPaymentBuyer } from '~/repositories/payment.repository'
import {
  getCoursePerformanceStats,
  getTeacherCoursesStats,
  getTeacherEnrollmentStats,
  getTeacherLearningStats,
  getTeacherOverviewMetrics,
  getTeacherRevenueStats
} from '~/repositories/teacherStatistic.repository'
import { toPrismaCourseStatus } from './course.service'
import { ServiceResponse } from '~/types/type'
import { isValidUUID } from '~/utils/uuid'
import { resolveAnalyticsDateRange } from '~/utils/dateAnalytics'

/**
 * TMDEMY — TEACHER STATISTIC SERVICE
 *
 * Implements business rules and authorization for Teacher Statistics APIs.
 * Strictly enforces data isolation: Teacher can ONLY view statistics of their own courses.
 * Verifies persisted ACTIVE TEACHER account state in PostgreSQL.
 */

const verifyActiveTeacherActor = async (
  teacherId: string,
  tx?: PrismaTransactionClient
): Promise<{ ok: true } | { ok: false; statusCode: number; message: string }> => {
  if (!isValidUUID(teacherId)) {
    return { ok: false, statusCode: 400, message: 'Invalid teacher ID' }
  }
  const actor = await findPaymentBuyer(teacherId, tx ?? prisma)
  if (!actor || actor.status !== 'ACTIVE' || actor.role !== 'TEACHER') {
    return { ok: false, statusCode: 403, message: 'Forbidden: Active teacher account required' }
  }
  return { ok: true }
}

/**
 * Parses and computes date boundaries for period queries with timezone awareness.
 * Preserves legacy default of '30days' when period and custom dates are omitted.
 */
function resolveDateRange(params: {
  period?: string
  startDate?: string
  endDate?: string
  timezone?: string
}): { startDate: Date; endDate: Date; isMonthly: boolean; error?: string } {
  try {
    const effectivePeriod = params.period || (params.startDate || params.endDate ? 'custom' : '30days')
    const resolved = resolveAnalyticsDateRange({
      period: effectivePeriod,
      startDate: params.startDate,
      endDate: params.endDate,
      timezone: params.timezone || 'Asia/Ho_Chi_Minh'
    })
    if (resolved.error) {
      return {
        startDate: new Date(),
        endDate: new Date(),
        isMonthly: false,
        error: resolved.error
      }
    }
    const start = resolved.startDate ?? new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
    const end = resolved.endDate ?? new Date()
    return {
      startDate: start,
      endDate: end,
      isMonthly: resolved.granularity === 'month'
    }
  } catch (err: unknown) {
    return {
      startDate: new Date(),
      endDate: new Date(),
      isMonthly: false,
      error: err instanceof Error ? err.message : 'Invalid date parameters'
    }
  }
}

/**
 * 1. Overview Statistics Service
 */
export const getTeacherOverviewService = async (
  teacherId: string,
  tx?: PrismaTransactionClient
): Promise<ServiceResponse> => {
  const auth = await verifyActiveTeacherActor(teacherId, tx)
  if (!auth.ok) {
    return { success: false, statusCode: auth.statusCode, message: auth.message }
  }

  const metrics = await getTeacherOverviewMetrics(teacherId, tx)

  return {
    success: true,
    message: 'Fetched teacher overview statistics successfully',
    data: metrics
  }
}

/**
 * 2. Revenue Statistics Service
 */
export const getTeacherRevenueService = async (
  params: {
    teacherId: string
    period?: string
    startDate?: string
    endDate?: string
    courseId?: string
    timeBasis?: 'createdAt' | 'paidAt' | 'recognizedAt'
    timezone?: string
  },
  tx?: PrismaTransactionClient
): Promise<ServiceResponse> => {
  const { teacherId, period, startDate, endDate, courseId, timeBasis, timezone } = params

  const auth = await verifyActiveTeacherActor(teacherId, tx)
  if (!auth.ok) {
    return { success: false, statusCode: auth.statusCode, message: auth.message }
  }

  // Strict ownership check if courseId is passed (retains historical revenue access for own soft-deleted courses)
  if (courseId) {
    if (!isValidUUID(courseId)) {
      return { success: false, statusCode: 400, message: 'Invalid course ID' }
    }
    const course = await findCourseById(courseId, tx)
    if (!course || course.authorId !== teacherId) {
      return {
        success: false,
        statusCode: 403,
        message: 'You can only view statistics of your own courses'
      }
    }
  }

  const dateRange = resolveDateRange({ period, startDate, endDate, timezone })
  if (dateRange.error) {
    return { success: false, statusCode: 400, message: dateRange.error }
  }

  const result = await getTeacherRevenueStats(
    {
      teacherId,
      startDate: dateRange.startDate,
      endDate: dateRange.endDate,
      courseId,
      isMonthly: dateRange.isMonthly,
      timeBasis,
      timezone
    },
    tx
  )

  return {
    success: true,
    message: 'Fetched teacher revenue statistics successfully',
    data: result
  }
}

/**
 * 3. Course Breakdown Statistics Service
 */
export const getTeacherCoursesStatsService = async (
  params: {
    teacherId: string
    page?: number
    limit?: number
    sortBy?: string
    order?: string
    status?: string
  },
  tx?: PrismaTransactionClient
): Promise<ServiceResponse> => {
  const { teacherId, page = 1, limit = 10, sortBy = 'revenue', order = 'desc', status } = params

  const auth = await verifyActiveTeacherActor(teacherId, tx)
  if (!auth.ok) {
    return { success: false, statusCode: auth.statusCode, message: auth.message }
  }

  const validSortBy = ['revenue', 'students', 'rating', 'createdAt'].includes(sortBy)
    ? sortBy
    : 'revenue'
  const validOrder = String(order).toLowerCase() === 'asc' ? 'asc' : 'desc'
  const validStatus = status ? toPrismaCourseStatus(status) : undefined

  const result = await getTeacherCoursesStats(
    {
      teacherId,
      page: Math.max(1, Number(page)),
      limit: Math.min(100, Math.max(1, Number(limit))),
      sortBy: validSortBy,
      order: validOrder,
      status: validStatus
    },
    tx
  )

  return {
    success: true,
    message: 'Fetched course statistics successfully',
    data: result
  }
}

/**
 * 4. Enrollment Statistics Service
 */
export const getTeacherEnrollmentStatsService = async (
  params: {
    teacherId: string
    period?: string
    startDate?: string
    endDate?: string
    courseId?: string
  },
  tx?: PrismaTransactionClient
): Promise<ServiceResponse> => {
  const { teacherId, period, startDate, endDate, courseId } = params

  const auth = await verifyActiveTeacherActor(teacherId, tx)
  if (!auth.ok) {
    return { success: false, statusCode: auth.statusCode, message: auth.message }
  }

  // Strict ownership check if courseId is passed
  if (courseId) {
    if (!isValidUUID(courseId)) {
      return { success: false, statusCode: 400, message: 'Invalid course ID' }
    }
    const course = await findCourseById(courseId, tx)
    if (!course || course.isDestroyed || course.authorId !== teacherId) {
      return {
        success: false,
        statusCode: 403,
        message: 'You can only view statistics of your own courses'
      }
    }
  }

  const dateRange = resolveDateRange({ period, startDate, endDate })
  if (dateRange.error) {
    return { success: false, statusCode: 400, message: dateRange.error }
  }

  const result = await getTeacherEnrollmentStats(
    {
      teacherId,
      startDate: dateRange.startDate,
      endDate: dateRange.endDate,
      courseId,
      isMonthly: dateRange.isMonthly
    },
    tx
  )

  return {
    success: true,
    message: 'Fetched enrollment statistics successfully',
    data: result
  }
}

/**
 * 5. Learning & Quiz Assessment Statistics Service
 */
export const getTeacherLearningStatsService = async (
  params: {
    teacherId: string
    courseId?: string
  },
  tx?: PrismaTransactionClient
): Promise<ServiceResponse> => {
  const { teacherId, courseId } = params

  const auth = await verifyActiveTeacherActor(teacherId, tx)
  if (!auth.ok) {
    return { success: false, statusCode: auth.statusCode, message: auth.message }
  }

  // Strict ownership check if courseId is passed
  if (courseId) {
    if (!isValidUUID(courseId)) {
      return { success: false, statusCode: 400, message: 'Invalid course ID' }
    }
    const course = await findCourseById(courseId, tx)
    if (!course || course.isDestroyed || course.authorId !== teacherId) {
      return {
        success: false,
        statusCode: 403,
        message: 'You can only view statistics of your own courses'
      }
    }
  }

  const result = await getTeacherLearningStats({ teacherId, courseId }, tx)

  return {
    success: true,
    message: 'Fetched learning statistics successfully',
    data: result
  }
}

/**
 * 6. Course Performance Snapshot Service
 */
export const getCoursePerformanceService = async (
  params: {
    teacherId: string
    courseId: string
  },
  tx?: PrismaTransactionClient
): Promise<ServiceResponse> => {
  const { teacherId, courseId } = params

  const auth = await verifyActiveTeacherActor(teacherId, tx)
  if (!auth.ok) {
    return { success: false, statusCode: auth.statusCode, message: auth.message }
  }

  if (!isValidUUID(courseId)) {
    return { success: false, statusCode: 400, message: 'Invalid Course ID' }
  }

  // Early authorization & existence check before running heavy 9-way aggregations
  const course = await findCourseById(courseId, tx)
  if (!course || course.isDestroyed) {
    return {
      success: false,
      statusCode: 404,
      message: 'Course not found'
    }
  }

  if (course.authorId !== teacherId) {
    return {
      success: false,
      statusCode: 403,
      message: 'You can only view performance of your own courses'
    }
  }

  const result = await getCoursePerformanceStats(courseId, tx)

  if (!result) {
    return {
      success: false,
      statusCode: 404,
      message: 'Course not found'
    }
  }

  return {
    success: true,
    message: 'Fetched course performance statistics successfully',
    data: result
  }
}
