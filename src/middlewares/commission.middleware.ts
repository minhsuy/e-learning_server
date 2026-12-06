import { NextFunction, Request, Response } from 'express'
import { ZodTypeAny } from 'zod'
import {
  adminApprovePayoutBodySchema,
  adminCreateCommissionPolicyBodySchema,
  adminEarningsListQuerySchema,
  adminEarningsStatsQuerySchema,
  adminMarkPayoutPaidBodySchema,
  adminPayoutsListQuerySchema,
  adminReconciliationQuerySchema,
  adminRejectPayoutBodySchema,
  adminSetCommissionActivationBodySchema,
  createTeacherPayoutBodySchema,
  emptyStrictBodySchema,
  emptyStrictQuerySchema,
  teacherEarningsListQuerySchema,
  teacherEarningsStatsQuerySchema,
  teacherIdParamSchema,
  teacherPayoutsListQuerySchema,
  teacherTransactionsQuerySchema,
  uuidParamSchema
} from '~/models/commission.model'

/**
 * TMDEMY — COMMISSION & EARNINGS HTTP VALIDATION MIDDLEWARES (STEP 09.4)
 *
 * Pure HTTP transport validation layer (ZERO Prisma queries, ZERO business logic).
 * Enforces `Cache-Control: no-store` and strict Zod `.strict()` schemas so unknown
 * parameters (including caller-supplied `teacherId` on `/api/teacher/earnings*`)
 * fail fast with 400 Bad Request.
 */

export const setCommissionNoStoreHeader = (_req: Request, res: Response, next: NextFunction): void => {
  res.setHeader('Cache-Control', 'no-store')
  next()
}

const makeStrictValidator =
  (schemas: { query?: ZodTypeAny; body?: ZodTypeAny; params?: ZodTypeAny }) =>
  (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('Cache-Control', 'no-store')
    try {
      if (schemas.params) {
        schemas.params.parse(req.params)
      }
      if (schemas.query) {
        const parsedQuery = schemas.query.parse(req.query)
        res.locals.validatedQuery = parsedQuery
      }
      if (schemas.body) {
        const parsedBody = schemas.body.parse(req.body ?? {})
        res.locals.validatedBody = parsedBody
      }
      next()
    } catch (error) {
      next(error)
    }
  }

// Teacher Earnings Validators
export const validateTeacherEarningsOverviewRequest = makeStrictValidator({
  query: emptyStrictQuerySchema
})

export const validateTeacherEarningsStatsRequest = makeStrictValidator({
  query: teacherEarningsStatsQuerySchema
})

export const validateTeacherTransactionsRequest = makeStrictValidator({
  query: teacherTransactionsQuerySchema
})

export const validateTeacherEarningsListRequest = makeStrictValidator({
  query: teacherEarningsListQuerySchema
})

export const validateTeacherEarningDetailRequest = makeStrictValidator({
  params: uuidParamSchema,
  query: emptyStrictQuerySchema
})

// Admin Commission & Earnings Validators
export const validateAdminListPoliciesRequest = makeStrictValidator({
  query: emptyStrictQuerySchema
})

export const validateAdminCreatePolicyRequest = makeStrictValidator({
  query: emptyStrictQuerySchema,
  body: adminCreateCommissionPolicyBodySchema
})

export const validateAdminGetActivationRequest = makeStrictValidator({
  query: emptyStrictQuerySchema
})

export const validateAdminSetActivationRequest = makeStrictValidator({
  query: emptyStrictQuerySchema,
  body: adminSetCommissionActivationBodySchema
})

export const validateAdminEarningsStatsRequest = makeStrictValidator({
  query: adminEarningsStatsQuerySchema
})

export const validateAdminReconciliationRequest = makeStrictValidator({
  query: adminReconciliationQuerySchema
})

export const validateAdminEarningsListRequest = makeStrictValidator({
  query: adminEarningsListQuerySchema
})

export const validateAdminEarningDetailRequest = makeStrictValidator({
  params: uuidParamSchema,
  query: emptyStrictQuerySchema
})

export const validateAdminTeacherEarningsRequest = makeStrictValidator({
  params: teacherIdParamSchema,
  query: teacherEarningsListQuerySchema
})

// ==========================================
// TEACHER & ADMIN PAYOUT VALIDATORS (STEP 10.2)
// ==========================================

export const validateTeacherPayoutSummaryRequest = makeStrictValidator({
  query: emptyStrictQuerySchema
})

export const validateTeacherPayoutsListRequest = makeStrictValidator({
  query: teacherPayoutsListQuerySchema
})

export const validateCreateTeacherPayoutRequest = makeStrictValidator({
  query: emptyStrictQuerySchema,
  body: createTeacherPayoutBodySchema
})

export const validateTeacherPayoutDetailRequest = makeStrictValidator({
  params: uuidParamSchema,
  query: emptyStrictQuerySchema
})

export const validateCancelTeacherPayoutRequest = makeStrictValidator({
  params: uuidParamSchema,
  query: emptyStrictQuerySchema,
  body: emptyStrictBodySchema
})

export const validateAdminPayoutSummaryRequest = makeStrictValidator({
  query: emptyStrictQuerySchema
})

export const validateAdminPayoutsListRequest = makeStrictValidator({
  query: adminPayoutsListQuerySchema
})

export const validateAdminPayoutDetailRequest = makeStrictValidator({
  params: uuidParamSchema,
  query: emptyStrictQuerySchema
})

export const validateAdminApprovePayoutRequest = makeStrictValidator({
  params: uuidParamSchema,
  query: emptyStrictQuerySchema,
  body: adminApprovePayoutBodySchema
})

export const validateAdminRejectPayoutRequest = makeStrictValidator({
  params: uuidParamSchema,
  query: emptyStrictQuerySchema,
  body: adminRejectPayoutBodySchema
})

export const validateAdminMarkPayoutPaidRequest = makeStrictValidator({
  params: uuidParamSchema,
  query: emptyStrictQuerySchema,
  body: adminMarkPayoutPaidBodySchema
})
