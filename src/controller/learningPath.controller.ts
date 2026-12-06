import { Request, Response } from 'express'
import asyncHandler from 'express-async-handler'
import { LearnerLevel } from '~/models/recommendation.model'
import {
  deleteLearningPathService,
  generateLearningPathPreviewService,
  getActiveLearningPathService,
  getLearnerPathContextService,
  LearningPathGenerateInput,
  LearningPathSaveInput,
  saveLearningPathService,
  SubmittedLearningPathStepInput
} from '~/services/learningPath.service'

/**
 * TMDEMY — PERSONALIZED LEARNING PATH CONTROLLERS (REC-12)
 *
 * Transport Layer for `/api/learning-paths/*`:
 * - Strictly enforces `Cache-Control: private, no-store` on all responses
 * - Extracts `userId` exclusively from verified JWT (`req.user`)
 * - Delegates all orchestration to `learningPath.service.ts`
 */

function extractAuthenticatedUserId(req: Request): string | null {
  const user = req.user as { userId?: string; id?: string } | undefined
  const userId = user?.userId || user?.id
  return typeof userId === 'string' && userId.trim().length > 0 ? userId : null
}

function getRouteParam(param: string | string[] | undefined): string {
  if (Array.isArray(param)) return param[0] || ''
  return param || ''
}

function parseOptionalStringArray(val: unknown): string[] | undefined {
  if (val === undefined || val === null || val === '') return undefined
  if (Array.isArray(val)) {
    return val.map((item) => String(item).trim()).filter(Boolean)
  }
  if (typeof val === 'string') {
    return val
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
  }
  return undefined
}

function parseOptionalNumber(val: unknown): number | undefined {
  if (val === undefined || val === null || val === '') return undefined
  const parsed = Number(val)
  return Number.isFinite(parsed) ? parsed : undefined
}

function parseOptionalInt(val: unknown): number | undefined {
  const parsed = parseOptionalNumber(val)
  return parsed !== undefined && Number.isInteger(parsed) ? parsed : undefined
}

function parseOptionalLevel(val: unknown): LearnerLevel | undefined {
  if (typeof val !== 'string' || !val.trim()) return undefined
  const upper = val.trim().toUpperCase()
  if (upper === 'BEGINNER' || upper === 'INTERMEDIATE' || upper === 'ADVANCED') {
    return upper
  }
  return undefined
}

function parseGenerateBody(body: Record<string, unknown>): LearningPathGenerateInput {
  return {
    target_goal: typeof body.target_goal === 'string' ? body.target_goal.trim() : null,
    preferred_category_names: parseOptionalStringArray(body.preferred_category_names),
    preferred_topics: parseOptionalStringArray(body.preferred_topics),
    current_level: parseOptionalLevel(body.current_level),
    weekly_hours: parseOptionalNumber(body.weekly_hours),
    max_courses: parseOptionalInt(body.max_courses)
  }
}

function parseSubmittedSteps(raw: unknown): SubmittedLearningPathStepInput[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const parsed: SubmittedLearningPathStepInput[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    if (typeof obj.course_id !== 'string') continue
    parsed.push({
      course_id: obj.course_id.trim(),
      step_order: parseOptionalInt(obj.step_order),
      stage_index: parseOptionalInt(obj.stage_index) ?? 1,
      stage_label: typeof obj.stage_label === 'string' ? obj.stage_label.trim() : 'Giai đoạn 1',
      estimated_hours: parseOptionalNumber(obj.estimated_hours) ?? 0,
      relevance_score: parseOptionalNumber(obj.relevance_score) ?? 0,
      explanation: typeof obj.explanation === 'string' ? obj.explanation.trim() : ''
    })
  }
  return parsed.length > 0 ? parsed : undefined
}

/**
 * Preview Personalized Learning Path (non-persistent).
 * POST /api/learning-paths/generate
 */
export const generateLearningPathController = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  res.set('Cache-Control', 'private, no-store')

  const userId = extractAuthenticatedUserId(req)
  if (!userId) {
    res.status(401).json({
      success: false,
      statusCode: 401,
      message: 'Authentication required. Missing user identity in session token.'
    })
    return
  }

  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
  const input = parseGenerateBody(body)
  const result = await generateLearningPathPreviewService(userId, input)
  res.status(result.statusCode || (result.success ? 200 : 400)).json(result)
})

/**
 * Generate (or accept validated steps) & Save Active Personalized Learning Path.
 * POST /api/learning-paths
 */
export const saveLearningPathController = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  res.set('Cache-Control', 'private, no-store')

  const userId = extractAuthenticatedUserId(req)
  if (!userId) {
    res.status(401).json({
      success: false,
      statusCode: 401,
      message: 'Authentication required. Missing user identity in session token.'
    })
    return
  }

  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
  const input: LearningPathSaveInput = {
    ...parseGenerateBody(body),
    strategy_used: typeof body.strategy_used === 'string' ? body.strategy_used.trim() : undefined,
    steps: parseSubmittedSteps(body.steps)
  }

  const result = await saveLearningPathService(userId, input)
  res.status(result.statusCode || (result.success ? 201 : 400)).json(result)
})

/**
 * Retrieve Authenticated Learner's Active Learning Path with Real-Time Progress Sync.
 * GET /api/learning-paths/me
 */
export const getActiveLearningPathController = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  res.set('Cache-Control', 'private, no-store')

  const userId = extractAuthenticatedUserId(req)
  if (!userId) {
    res.status(401).json({
      success: false,
      statusCode: 401,
      message: 'Authentication required. Missing user identity in session token.'
    })
    return
  }

  const result = await getActiveLearningPathService(userId)
  res.status(result.statusCode || (result.success ? 200 : 400)).json(result)
})

/**
 * Retrieve Authenticated Learner's Learning Profile Context & Auto-Detected Start Level.
 * GET /api/learning-paths/context
 */
export const getLearnerPathContextController = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  res.set('Cache-Control', 'private, no-store')

  const userId = extractAuthenticatedUserId(req)
  if (!userId) {
    res.status(401).json({
      success: false,
      statusCode: 401,
      message: 'Authentication required. Missing user identity in session token.'
    })
    return
  }

  const result = await getLearnerPathContextService(userId)
  res.status(result.statusCode || (result.success ? 200 : 400)).json(result)
})

/**
 * Delete a Saved Learning Path Owned by Authenticated Learner.
 * DELETE /api/learning-paths/:pathId
 */
export const deleteLearningPathController = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  res.set('Cache-Control', 'private, no-store')

  const userId = extractAuthenticatedUserId(req)
  if (!userId) {
    res.status(401).json({
      success: false,
      statusCode: 401,
      message: 'Authentication required. Missing user identity in session token.'
    })
    return
  }

  const pathId = getRouteParam(req.params.pathId)
  const result = await deleteLearningPathService(userId, pathId)
  res.status(result.statusCode || (result.success ? 200 : 400)).json(result)
})
