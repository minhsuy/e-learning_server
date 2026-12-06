import { Request, Response } from 'express'
import asyncHandler from 'express-async-handler'
import {
  generateOrGetCodingMentorFeedbackService,
  getCodingMentorFeedbackService
} from '~/services/codingMentor.service'

/**
 * TMDEMY — CONTROLLER: AI SOCRATIC CODE MENTOR (MENTOR-01)
 *
 * Thin HTTP transport handlers for:
 * - POST /api/coding-exercises/:id/submissions/:submissionId/ai-mentor
 * - GET  /api/coding-exercises/:id/submissions/:submissionId/ai-mentor
 *
 * Always sets `Cache-Control: private, no-store`.
 */

function extractUserContext(req: Request): { userId: string; role: string } {
  const user = req.user as { userId?: string; id?: string; role?: string } | undefined
  return {
    userId: user?.userId || user?.id || '',
    role: user?.role || ''
  }
}

export const generateCodingMentorFeedbackController = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'private, no-store')
    const { userId, role } = extractUserContext(req)
    const exerciseId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id
    const submissionId = Array.isArray(req.params.submissionId) ? req.params.submissionId[0] : req.params.submissionId

    const result = await generateOrGetCodingMentorFeedbackService({
      userId,
      role,
      exerciseId,
      submissionId
    })

    res.status(result.statusCode || (result.success ? 200 : 400)).json(result)
  }
)

export const getCodingMentorFeedbackController = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  res.setHeader('Cache-Control', 'private, no-store')
  const { userId, role } = extractUserContext(req)
  const exerciseId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id
  const submissionId = Array.isArray(req.params.submissionId) ? req.params.submissionId[0] : req.params.submissionId

  const result = await getCodingMentorFeedbackService({
    userId,
    role,
    exerciseId,
    submissionId
  })

  res.status(result.statusCode || (result.success ? 200 : 400)).json(result)
})
