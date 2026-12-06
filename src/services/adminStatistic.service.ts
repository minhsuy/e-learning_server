import { prisma, PrismaTransactionClient } from '~/config/prisma'
import {
  AdminCouponStatsResult,
  AdminDashboardSummaryResult,
  AdminFinancialStatsResult,
  AdminSalesBreakdownResult,
  getAdminCouponStatsRepo,
  getAdminDashboardSummaryRepo,
  getAdminFinancialStatsRepo,
  getAdminSalesBreakdownRepo
} from '~/repositories/adminStatistic.repository'
import { findPaymentBuyer } from '~/repositories/payment.repository'
import { ServiceResponse } from '~/types/type'
import { resolveAnalyticsDateRange } from '~/utils/dateAnalytics'
import { isValidUUID } from '~/utils/uuid'

/**
 * TMDEMY — ADMIN STATISTIC SERVICE
 *
 * Implements business logic for:
 * - Admin Platform Financial Stats (BE-F9.11-001)
 * - Admin Coupon Stats (BE-F9.11-005)
 * - Admin Dashboard Summary (BE-F9.11-007)
 * - Admin Sales Breakdown by Course or Teacher (STEP 08.2)
 */

const verifyActiveAdminActor = async (
  actorId?: string,
  actorRole?: string,
  tx?: PrismaTransactionClient
): Promise<{ ok: true } | { ok: false; statusCode: number; message: string }> => {
  if (!actorId) return { ok: true }
  if (!isValidUUID(actorId)) {
    return { ok: false, statusCode: 401, message: 'Invalid admin credentials' }
  }
  const actor = await findPaymentBuyer(actorId, tx ?? prisma)
  if (
    !actor ||
    actor.status !== 'ACTIVE' ||
    actor.role !== 'ADMIN' ||
    (actorRole && actor.role.toLowerCase() !== actorRole.toLowerCase())
  ) {
    return { ok: false, statusCode: 403, message: 'Forbidden: Active admin account required' }
  }
  return { ok: true }
}

export const getAdminFinancialStatsService = async (
  params: {
    actorId?: string
    actorRole?: string
    timeRange?: string
    startDate?: string
    endDate?: string
    timeBasis?: string
    timezone?: string
    paymentMethod?: string
    teacherId?: string
    courseId?: string
    granularity?: string
  },
  tx?: PrismaTransactionClient
): Promise<ServiceResponse<AdminFinancialStatsResult>> => {
  const auth = await verifyActiveAdminActor(params.actorId, params.actorRole, tx)
  if (!auth.ok) {
    return { success: false, statusCode: auth.statusCode, message: auth.message }
  }

  const { timeRange = 'all', startDate, endDate, timeBasis, timezone, paymentMethod, teacherId, courseId, granularity } =
    params

  if (teacherId && !isValidUUID(teacherId)) {
    return { success: false, statusCode: 400, message: 'Invalid teacher ID' }
  }

  if (courseId && !isValidUUID(courseId)) {
    return { success: false, statusCode: 400, message: 'Invalid course ID' }
  }

  const resolvedRange = resolveAnalyticsDateRange({
    timeRange,
    startDate,
    endDate,
    timeBasis,
    timezone,
    granularity
  })
  if (resolvedRange.error) {
    return { success: false, statusCode: 400, message: resolvedRange.error }
  }

  const result = await getAdminFinancialStatsRepo(
    {
      timeRange,
      startDate,
      endDate,
      timeBasis,
      timezone,
      paymentMethod,
      teacherId,
      courseId,
      granularity
    },
    tx
  )

  return {
    success: true,
    message: 'Lấy thống kê tài chính thành công',
    data: result
  }
}

export const getAdminCouponStatsService = async (
  tx?: PrismaTransactionClient,
  actor?: { actorId?: string; actorRole?: string }
): Promise<ServiceResponse<AdminCouponStatsResult>> => {
  const auth = await verifyActiveAdminActor(actor?.actorId, actor?.actorRole, tx)
  if (!auth.ok) {
    return { success: false, statusCode: auth.statusCode, message: auth.message }
  }

  const result = await getAdminCouponStatsRepo(tx)

  return {
    success: true,
    message: 'Lấy thống kê coupon toàn sàn thành công',
    data: result
  }
}

export const getAdminDashboardSummaryService = async (
  tx?: PrismaTransactionClient,
  actor?: { actorId?: string; actorRole?: string }
): Promise<ServiceResponse<AdminDashboardSummaryResult>> => {
  const auth = await verifyActiveAdminActor(actor?.actorId, actor?.actorRole, tx)
  if (!auth.ok) {
    return { success: false, statusCode: auth.statusCode, message: auth.message }
  }

  const result = await getAdminDashboardSummaryRepo(tx)

  return {
    success: true,
    message: 'Lấy dữ liệu tổng quan admin dashboard thành công',
    data: result
  }
}

export const getAdminSalesBreakdownService = async (
  params: {
    actorId?: string
    actorRole?: string
    groupBy?: string
    timeRange?: string
    startDate?: string
    endDate?: string
    timeBasis?: string
    timezone?: string
    paymentMethod?: string
    page?: number
    limit?: number
    sortBy?: string
    order?: string
  },
  tx?: PrismaTransactionClient
): Promise<ServiceResponse<AdminSalesBreakdownResult>> => {
  const auth = await verifyActiveAdminActor(params.actorId, params.actorRole, tx)
  if (!auth.ok) {
    return { success: false, statusCode: auth.statusCode, message: auth.message }
  }

  const resolvedRange = resolveAnalyticsDateRange({
    timeRange: params.timeRange,
    startDate: params.startDate,
    endDate: params.endDate,
    timeBasis: params.timeBasis,
    timezone: params.timezone
  })
  if (resolvedRange.error) {
    return { success: false, statusCode: 400, message: resolvedRange.error }
  }

  const groupBy = params.groupBy === 'teacher' ? 'teacher' : 'course'
  const sortBy =
    params.sortBy === 'completedOrders' ? 'completedOrders' : params.sortBy === 'grossSales' ? 'grossSales' : 'revenue'
  const order = String(params.order).toLowerCase() === 'asc' ? 'asc' : 'desc'
  const page = Math.max(1, Number(params.page) || 1)
  const limit = Math.min(100, Math.max(1, Number(params.limit) || 10))

  const result = await getAdminSalesBreakdownRepo(
    {
      groupBy,
      timeRange: params.timeRange,
      startDate: params.startDate,
      endDate: params.endDate,
      timeBasis: params.timeBasis,
      timezone: params.timezone,
      paymentMethod: params.paymentMethod,
      page,
      limit,
      sortBy,
      order
    },
    tx
  )

  return {
    success: true,
    message: 'Lấy thống kê doanh số thành công',
    data: result
  }
}
