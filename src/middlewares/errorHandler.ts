import { Request, Response, NextFunction } from 'express'
import { ZodError } from 'zod'
import { CommissionDomainError } from '~/models/commission.model'
import { mapPrismaError } from '~/utils/prismaError'

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  if (err instanceof CommissionDomainError) {
    res.status(err.statusCode).json({
      success: false,
      message: err.message,
      error: err.message,
      errorCode: err.code
    })
    return
  }

  if (err instanceof ZodError) {
    const firstIssue = err.issues[0]
    const message = firstIssue?.message || 'Validation failed'
    res.status(400).json({
      success: false,
      message,
      error: message,
      errorCode: 'VALIDATION_ERROR'
    })
    return
  }

  // Check if error is a known Prisma database error
  const prismaError = mapPrismaError(err)
  if (prismaError) {
    res.status(prismaError.statusCode).json({
      success: false,
      error: prismaError.message,
      errorCode: prismaError.errorCode
    })
    return
  }

  const generic = err as { status?: number; statusCode?: number; message?: string }
  const status = generic?.status || generic?.statusCode || 500
  const message = status >= 500 ? 'Internal Server Error' : generic?.message || 'Request failed'
  res.status(status).json({
    success: false,
    error: message
  })
}
