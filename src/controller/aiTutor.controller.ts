import { Request, Response } from 'express'
import asyncHandler from 'express-async-handler'
import {
  createAiTutorSessionSchema,
  listMessagesQuerySchema,
  listSessionsQuerySchema,
  postStudentMessageSchema,
  ragQueryInputSchema,
  updateAiTutorSessionSchema
} from '~/models/aiTutor.model'
import {
  createStudentSessionService,
  deleteStudentSessionService,
  getStudentSessionDetailsService,
  listStudentSessionsService,
  postStudentMessageService,
  renameStudentSessionService
} from '~/services/aiTutorChat.service'
import {
  getLessonIndexStatusService,
  indexLessonTranscriptService
} from '~/services/aiTutorIndexing.service'
import { answerLessonQuestionService } from '~/services/aiTutorRag.service'

/**
 * TMDEMY — AI TUTOR CONTROLLER (STEP 04, 05, 06)
 *
 * Exposes administrative and student-facing endpoints for:
 * - Lesson transcript indexing and status inspection (Step 04)
 * - Internal RAG retrieval verification (Step 05)
 * - Student conversation session lifecycle and Q&A chat (Step 06)
 */

/**
 * POST /api/v1/ai-tutor/lessons/:lessonId/index
 * Triggers synchronous or idempotent transcript indexing.
 */
export const triggerLessonIndexingController = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const lessonId = String(req.params.lessonId)
    const { force } = req.body || {}

    const result = await indexLessonTranscriptService({
      lessonId,
      force: Boolean(force)
    })

    res.status(200).json({
      success: true,
      data: result
    })
  }
)

/**
 * GET /api/v1/ai-tutor/lessons/:lessonId/index-status
 * Inspects the current AI Tutor indexing state and chunk statistics for a lesson.
 */
export const getLessonIndexStatusController = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const lessonId = String(req.params.lessonId)

    const status = await getLessonIndexStatusService(lessonId)

    res.status(200).json({
      success: true,
      data: status
    })
  }
)

/**
 * POST /api/v1/ai-tutor/lessons/:lessonId/dev-ask
 * Internal testing endpoint for Admin/Devs to verify semantic retrieval and Gemini RAG pipeline.
 */
export const devAskLessonQuestionController = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    if (process.env.NODE_ENV === 'production' && req.user?.role !== 'ADMIN') {
      res.status(403).json({
        success: false,
        message: 'This testing endpoint is strictly reserved for Admin/Development environments.'
      })
      return
    }

    const lessonId = String(req.params.lessonId)
    const { question, topK, minSimilarity } = req.body || {}

    const parsed = ragQueryInputSchema.safeParse({ question, topK, minSimilarity })
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.issues.map((i) => i.message).join('; ')
      })
      return
    }

    const result = await answerLessonQuestionService({
      lessonId,
      question: parsed.data.question,
      topK: parsed.data.topK,
      minSimilarity: parsed.data.minSimilarity
    })

    res.status(200).json({
      success: true,
      data: result
    })
  }
)

// ==========================================
// STEP 06: STUDENT CONVERSATION CONTROLLERS
// ==========================================

/**
 * POST /api/v1/ai-tutor/lessons/:lessonId/sessions
 * Initializes a new conversation session for an authenticated student in a lesson.
 */
export const createSessionController = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const userId = (req.user as any)?.userId || req.user?.id
    const role = (req.user as any)?.role
    const lessonId = String(req.params.lessonId)
    const { title } = req.body || {}

    const parsed = createAiTutorSessionSchema.safeParse({ title })
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.issues.map((i) => i.message).join('; ')
      })
      return
    }

    const session = await createStudentSessionService({
      userId,
      lessonId,
      title: parsed.data.title,
      role
    })

    res.status(201).json({
      success: true,
      data: session
    })
  }
)

/**
 * GET /api/v1/ai-tutor/lessons/:lessonId/sessions
 * Lists all active conversation sessions belonging to the authenticated student for a lesson.
 */
export const listSessionsController = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const userId = (req.user as any)?.userId || req.user?.id
    const role = (req.user as any)?.role
    const lessonId = String(req.params.lessonId)

    const parsedQuery = listSessionsQuerySchema.safeParse(req.query)
    if (!parsedQuery.success) {
      res.status(400).json({
        success: false,
        message: parsedQuery.error.issues.map((i) => i.message).join('; ')
      })
      return
    }

    const result = await listStudentSessionsService({
      userId,
      lessonId,
      page: parsedQuery.data.page,
      limit: parsedQuery.data.limit,
      status: parsedQuery.data.status,
      includeArchived: parsedQuery.data.includeArchived,
      role
    })

    res.status(200).json({
      success: true,
      data: result.sessions,
      pagination: {
        total: result.total,
        page: result.page,
        limit: result.limit,
        totalPages: result.totalPages
      }
    })
  }
)

/**
 * GET /api/v1/ai-tutor/sessions/:sessionId
 * Retrieves session details along with chronological message history.
 */
export const getSessionDetailsController = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const userId = (req.user as any)?.userId || req.user?.id
    const role = (req.user as any)?.role
    const sessionId = String(req.params.sessionId)

    const parsedQuery = listMessagesQuerySchema.safeParse(req.query)
    const page = parsedQuery.success ? parsedQuery.data.page : 1
    const limit = parsedQuery.success ? parsedQuery.data.limit : 30

    const result = await getStudentSessionDetailsService({
      userId,
      sessionId,
      page,
      limit,
      role
    })

    res.status(200).json({
      success: true,
      data: result.session,
      messages: result.messages,
      pagination: result.pagination
    })
  }
)

/**
 * POST /api/v1/ai-tutor/sessions/:sessionId/messages
 * Submits a student question, calls Step 05 RAG engine, persists messages & citations.
 */
export const postSessionMessageController = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const userId = (req.user as any)?.userId || req.user?.id
    const role = (req.user as any)?.role
    const sessionId = String(req.params.sessionId)
    const { content } = req.body || {}

    const parsed = postStudentMessageSchema.safeParse({ content })
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.issues.map((i) => i.message).join('; ')
      })
      return
    }

    const result = await postStudentMessageService({
      userId,
      sessionId,
      content: parsed.data.content,
      role
    })

    res.status(200).json({
      success: true,
      data: result
    })
  }
)

/**
 * DELETE /api/v1/ai-tutor/sessions/:sessionId
 * Archives (soft-deletes) or permanently deletes a conversation session.
 */
export const deleteSessionController = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const userId = (req.user as any)?.userId || req.user?.id
    const sessionId = String(req.params.sessionId)
    const permanent = req.query.permanent === 'true'

    const result = await deleteStudentSessionService({
      userId,
      sessionId,
      permanent
    })

    res.status(200).json({
      success: true,
      action: result.action,
      message: result.message
    })
  }
)

/**
 * PATCH /api/v1/ai-tutor/sessions/:sessionId
 * Renames a conversation session or updates its active status.
 */
export const renameSessionController = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const userId = (req.user as any)?.userId || req.user?.id
    const sessionId = String(req.params.sessionId)
    const { title, isActive } = req.body || {}

    const parsed = updateAiTutorSessionSchema.safeParse({ title, isActive })
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        message: parsed.error.issues.map((i) => i.message).join('; ')
      })
      return
    }

    const session = await renameStudentSessionService({
      userId,
      sessionId,
      title: parsed.data.title,
      isActive: parsed.data.isActive
    })

    res.status(200).json({
      success: true,
      data: session
    })
  }
)

