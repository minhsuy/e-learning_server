import { Request, Response } from 'express'
import asyncHandler from 'express-async-handler'
import {
  AdminCreateCommissionPolicyBody,
  AdminEarningsListQuery,
  AdminEarningsStatsQuery,
  AdminReconciliationQuery,
  AdminSetCommissionActivationBody,
  TeacherEarningsListQuery,
  TeacherEarningsStatsQuery,
  TeacherTransactionsQuery
} from '~/models/commission.model'
import {
  createAdminCommissionPolicyApiService,
  getAdminCommissionActivationApiService,
  getAdminCommissionPoliciesApiService,
  getAdminEarningDetailApiService,
  getAdminEarningsListApiService,
  getAdminEarningsReconciliationApiService,
  getAdminEarningsStatsApiService,
  getAdminTeacherEarningsApiService,
  getTeacherEarningDetailApiService,
  getTeacherEarningsListApiService,
  getTeacherEarningsOverviewApiService,
  getTeacherEarningsStatsApiService,
  getTeacherTransactionsApiService,
  setAdminCommissionActivationApiService
} from '~/services/commissionEarningsApi.service'

/**
 * TMDEMY — TEACHER & ADMIN COMMISSION/EARNINGS CONTROLLERS (STEP 09.4)
 *
 * Pure HTTP adapter layer (zero business logic, zero direct Prisma/Repository calls).
 * Every handler sets `Cache-Control: no-store` and derives identity strictly from `req.user.userId`.
 */

const getActorUserId = (req: Request): string => (req.user as { userId: string }).userId

// ==========================================
// A. TEACHER EARNINGS CONTROLLERS (1–5)
// ==========================================

export const getTeacherEarningsOverviewController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const data = await getTeacherEarningsOverviewApiService(getActorUserId(req))
  res.status(200).json({
    success: true,
    message: 'Fetched teacher earnings overview successfully',
    data
  })
})

export const getTeacherEarningsStatsController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const query = res.locals.validatedQuery as TeacherEarningsStatsQuery
  const data = await getTeacherEarningsStatsApiService(getActorUserId(req), query)
  res.status(200).json({
    success: true,
    message: 'Fetched teacher earnings statistics successfully',
    data
  })
})

export const getTeacherTransactionsController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const query = res.locals.validatedQuery as TeacherTransactionsQuery
  const data = await getTeacherTransactionsApiService(getActorUserId(req), query)
  res.status(200).json({
    success: true,
    message: 'Fetched teacher earnings transactions successfully',
    data
  })
})

export const getTeacherEarningsListController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const query = res.locals.validatedQuery as TeacherEarningsListQuery
  const data = await getTeacherEarningsListApiService(getActorUserId(req), query)
  res.status(200).json({
    success: true,
    message: 'Fetched teacher earnings list successfully',
    data
  })
})

export const getTeacherEarningDetailController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const data = await getTeacherEarningDetailApiService(getActorUserId(req), String(req.params.id))
  res.status(200).json({
    success: true,
    message: 'Fetched teacher earning detail successfully',
    data
  })
})

// ==========================================
// B. ADMIN COMMISSION & EARNINGS CONTROLLERS (6–14)
// ==========================================

export const getAdminCommissionPoliciesController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const data = await getAdminCommissionPoliciesApiService(getActorUserId(req))
  res.status(200).json({
    success: true,
    message: 'Fetched commission policies successfully',
    data
  })
})

export const createAdminCommissionPolicyController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const body = res.locals.validatedBody as AdminCreateCommissionPolicyBody
  const data = await createAdminCommissionPolicyApiService(getActorUserId(req), body)
  res.status(201).json({
    success: true,
    message: 'Created and activated commission policy successfully',
    data
  })
})

export const getAdminCommissionActivationController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const data = await getAdminCommissionActivationApiService(getActorUserId(req))
  res.status(200).json({
    success: true,
    message: 'Fetched commission activation state successfully',
    data
  })
})

export const setAdminCommissionActivationController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const body = res.locals.validatedBody as AdminSetCommissionActivationBody
  const data = await setAdminCommissionActivationApiService(getActorUserId(req), body)
  res.status(200).json({
    success: true,
    message: 'Updated commission activation state successfully',
    data
  })
})

export const getAdminEarningsStatsController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const query = res.locals.validatedQuery as AdminEarningsStatsQuery
  const data = await getAdminEarningsStatsApiService(getActorUserId(req), query)
  res.status(200).json({
    success: true,
    message: 'Fetched platform commission statistics successfully',
    data
  })
})

export const getAdminEarningsReconciliationController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const query = res.locals.validatedQuery as AdminReconciliationQuery
  const data = await getAdminEarningsReconciliationApiService(getActorUserId(req), query)
  res.status(200).json({
    success: true,
    message: 'Commission reconciliation completed',
    data
  })
})

export const getAdminEarningsListController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const query = res.locals.validatedQuery as AdminEarningsListQuery
  const data = await getAdminEarningsListApiService(getActorUserId(req), query)
  res.status(200).json({
    success: true,
    message: 'Fetched admin commission earnings list successfully',
    data
  })
})

export const getAdminEarningDetailController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const data = await getAdminEarningDetailApiService(getActorUserId(req), String(req.params.id))
  res.status(200).json({
    success: true,
    message: 'Fetched admin commission earning detail successfully',
    data
  })
})

export const getAdminTeacherEarningsController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const query = res.locals.validatedQuery as TeacherEarningsListQuery
  const data = await getAdminTeacherEarningsApiService(getActorUserId(req), String(req.params.teacherId), query)
  res.status(200).json({
    success: true,
    message: 'Fetched teacher commission earnings summary successfully',
    data
  })
})
