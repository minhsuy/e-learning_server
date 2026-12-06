import { Request, Response } from 'express'
import asyncHandler from 'express-async-handler'
import {
  AdminApprovePayoutBody,
  AdminMarkPayoutPaidBody,
  AdminPayoutsListQuery,
  AdminRejectPayoutBody,
  CreateTeacherPayoutBody,
  TeacherPayoutsListQuery
} from '~/models/commission.model'
import {
  approveAdminPayoutApiService,
  cancelTeacherPayoutApiService,
  createTeacherPayoutApiService,
  getAdminPayoutDetailApiService,
  getAdminPayoutSummaryApiService,
  getAdminPayoutsListApiService,
  getTeacherPayoutDetailApiService,
  getTeacherPayoutSummaryApiService,
  getTeacherPayoutsListApiService,
  markAdminPayoutPaidApiService,
  rejectAdminPayoutApiService
} from '~/services/teacherPayoutApi.service'

/**
 * TMDEMY — TEACHER & ADMIN PAYOUT HTTP CONTROLLERS (STEP 10.2)
 *
 * Pure HTTP adapter layer (zero business logic, zero direct Prisma/Repository calls).
 * Every handler enforces `Cache-Control: no-store` and derives actor identity solely
 * from verified `req.user.userId`.
 */

const getActorUserId = (req: Request): string => (req.user as { userId: string }).userId

// ==========================================
// A. TEACHER PAYOUT CONTROLLERS (1–5)
// ==========================================

export const getTeacherPayoutSummaryController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const data = await getTeacherPayoutSummaryApiService(getActorUserId(req))
  res.status(200).json({
    success: true,
    message: 'Fetched teacher payout summary successfully',
    data
  })
})

export const getTeacherPayoutsListController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const query = res.locals.validatedQuery as TeacherPayoutsListQuery
  const data = await getTeacherPayoutsListApiService(getActorUserId(req), query)
  res.status(200).json({
    success: true,
    message: 'Fetched teacher payouts list successfully',
    data
  })
})

export const createTeacherPayoutController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const body = res.locals.validatedBody as CreateTeacherPayoutBody
  const data = await createTeacherPayoutApiService(getActorUserId(req), body)
  res.status(201).json({
    success: true,
    message: 'Created teacher payout request successfully',
    data
  })
})

export const getTeacherPayoutDetailController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const data = await getTeacherPayoutDetailApiService(getActorUserId(req), String(req.params.id))
  res.status(200).json({
    success: true,
    message: 'Fetched teacher payout detail successfully',
    data
  })
})

export const cancelTeacherPayoutController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const data = await cancelTeacherPayoutApiService(getActorUserId(req), String(req.params.id))
  res.status(200).json({
    success: true,
    message: 'Canceled teacher payout request successfully',
    data
  })
})

// ==========================================
// B. ADMIN PAYOUT MANAGEMENT CONTROLLERS (6–11)
// ==========================================

export const getAdminPayoutSummaryController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const data = await getAdminPayoutSummaryApiService(getActorUserId(req))
  res.status(200).json({
    success: true,
    message: 'Fetched platform payout summary successfully',
    data
  })
})

export const getAdminPayoutsListController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const query = res.locals.validatedQuery as AdminPayoutsListQuery
  const data = await getAdminPayoutsListApiService(getActorUserId(req), query)
  res.status(200).json({
    success: true,
    message: 'Fetched admin payouts list successfully',
    data
  })
})

export const getAdminPayoutDetailController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const data = await getAdminPayoutDetailApiService(getActorUserId(req), String(req.params.id))
  res.status(200).json({
    success: true,
    message: 'Fetched admin payout detail successfully',
    data
  })
})

export const approveAdminPayoutController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const body = res.locals.validatedBody as AdminApprovePayoutBody
  const data = await approveAdminPayoutApiService(getActorUserId(req), String(req.params.id), body)
  res.status(200).json({
    success: true,
    message: 'Approved teacher payout request successfully',
    data
  })
})

export const rejectAdminPayoutController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const body = res.locals.validatedBody as AdminRejectPayoutBody
  const data = await rejectAdminPayoutApiService(getActorUserId(req), String(req.params.id), body)
  res.status(200).json({
    success: true,
    message: 'Rejected teacher payout request successfully',
    data
  })
})

export const markAdminPayoutPaidController = asyncHandler(async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  const body = res.locals.validatedBody as AdminMarkPayoutPaidBody
  const data = await markAdminPayoutPaidApiService(getActorUserId(req), String(req.params.id), body)
  res.status(200).json({
    success: true,
    message: 'Marked teacher payout as paid successfully',
    data
  })
})
