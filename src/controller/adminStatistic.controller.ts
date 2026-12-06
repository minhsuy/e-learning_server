import { Request, Response } from 'express'
import asyncHandler from 'express-async-handler'
import {
  getAdminCouponStatsService,
  getAdminDashboardSummaryService,
  getAdminFinancialStatsService,
  getAdminSalesBreakdownService
} from '~/services/adminStatistic.service'

/**
 * TMDEMY — ADMIN STATISTIC CONTROLLER
 *
 * Handles HTTP requests for:
 * - GET /api/admin/statistics/financial (BE-F9.11-001)
 * - GET /api/admin/statistics/sales (STEP 08.2)
 * - GET /api/coupons/admin/statistics (BE-F9.11-005)
 * - GET /api/admin/dashboard/summary (BE-F9.11-007)
 */

export const getAdminFinancialStatsController = asyncHandler(
  async (req: Request, res: Response): Promise<any> => {
    res.setHeader('Cache-Control', 'no-store')
    const user = req.user as { userId?: string; id?: string; role?: string } | undefined
    const actorId = user?.userId || user?.id || ''
    const actorRole = user?.role || ''

    const { timeRange, startDate, endDate, timeBasis, timezone, paymentMethod, teacherId, courseId, granularity } =
      req.query as {
        timeRange?: string
        startDate?: string
        endDate?: string
        timeBasis?: string
        timezone?: string
        paymentMethod?: string
        teacherId?: string
        courseId?: string
        granularity?: string
      }

    const result = await getAdminFinancialStatsService({
      actorId,
      actorRole,
      timeRange,
      startDate,
      endDate,
      timeBasis,
      timezone,
      paymentMethod,
      teacherId,
      courseId,
      granularity
    })

    return res.status(result.success ? 200 : result.statusCode || 400).json(result)
  }
)

export const getAdminCouponStatsController = asyncHandler(
  async (req: Request, res: Response): Promise<any> => {
    res.setHeader('Cache-Control', 'no-store')
    const user = req.user as { userId?: string; id?: string; role?: string } | undefined
    const result = await getAdminCouponStatsService(undefined, {
      actorId: user?.userId || user?.id || '',
      actorRole: user?.role || ''
    })
    return res.status(result.success ? 200 : result.statusCode || 400).json(result)
  }
)

export const getAdminDashboardSummaryController = asyncHandler(
  async (req: Request, res: Response): Promise<any> => {
    res.setHeader('Cache-Control', 'no-store')
    const user = req.user as { userId?: string; id?: string; role?: string } | undefined
    const result = await getAdminDashboardSummaryService(undefined, {
      actorId: user?.userId || user?.id || '',
      actorRole: user?.role || ''
    })
    return res.status(result.success ? 200 : result.statusCode || 400).json(result)
  }
)

export const getAdminSalesBreakdownController = asyncHandler(
  async (req: Request, res: Response): Promise<any> => {
    res.setHeader('Cache-Control', 'no-store')
    const user = req.user as { userId?: string; id?: string; role?: string } | undefined
    const actorId = user?.userId || user?.id || ''
    const actorRole = user?.role || ''

    const {
      groupBy,
      timeRange,
      startDate,
      endDate,
      timeBasis,
      timezone,
      paymentMethod,
      page,
      limit,
      sortBy,
      order
    } = req.query as {
      groupBy?: string
      timeRange?: string
      startDate?: string
      endDate?: string
      timeBasis?: string
      timezone?: string
      paymentMethod?: string
      page?: string
      limit?: string
      sortBy?: string
      order?: string
    }

    const result = await getAdminSalesBreakdownService({
      actorId,
      actorRole,
      groupBy,
      timeRange,
      startDate,
      endDate,
      timeBasis,
      timezone,
      paymentMethod,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
      sortBy,
      order
    })

    return res.status(result.success ? 200 : result.statusCode || 400).json(result)
  }
)
