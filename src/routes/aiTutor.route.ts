import express from 'express'
import {
  createSessionController,
  deleteSessionController,
  devAskLessonQuestionController,
  getLessonIndexStatusController,
  getSessionDetailsController,
  listSessionsController,
  postSessionMessageController,
  renameSessionController,
  triggerLessonIndexingController
} from '~/controller/aiTutor.controller'
import { handleValidationErrors } from '~/middlewares/validate'
import { isAdmin, isTeacherOrAdmin } from '~/middlewares/verifyRole'
import { verifyAccessToken } from '~/middlewares/verifyToken'
import { validateRouteUUIDParam } from '~/utils/uuid'

/**
 * TMDEMY — AI TUTOR ROUTER (STEP 04, 05, 06)
 *
 * Route declarations for:
 * - Admin transcript indexing and status inspection (Step 04)
 * - Admin/Dev RAG verification (Step 05)
 * - Authenticated student conversation management & chat Q&A (Step 06)
 */

const aiTutorRouter = express.Router()

// ==========================================
// 1. ADMINISTRATIVE & INDEXING ROUTES
// ==========================================

// POST /api/v1/ai-tutor/lessons/:lessonId/index
aiTutorRouter.post(
  '/lessons/:lessonId/index',
  verifyAccessToken,
  isTeacherOrAdmin,
  validateRouteUUIDParam('lessonId'),
  handleValidationErrors,
  triggerLessonIndexingController
)

// GET /api/v1/ai-tutor/lessons/:lessonId/index-status
aiTutorRouter.get(
  '/lessons/:lessonId/index-status',
  verifyAccessToken,
  isTeacherOrAdmin,
  validateRouteUUIDParam('lessonId'),
  handleValidationErrors,
  getLessonIndexStatusController
)

// POST /api/v1/ai-tutor/lessons/:lessonId/dev-ask (Internal testing endpoint for Admins/Devs)
aiTutorRouter.post(
  '/lessons/:lessonId/dev-ask',
  verifyAccessToken,
  isAdmin,
  validateRouteUUIDParam('lessonId'),
  handleValidationErrors,
  devAskLessonQuestionController
)

// ==========================================
// 2. STUDENT CONVERSATION & CHAT ROUTES
// ==========================================

// POST /api/v1/ai-tutor/lessons/:lessonId/sessions (Create new session)
aiTutorRouter.post(
  '/lessons/:lessonId/sessions',
  verifyAccessToken,
  validateRouteUUIDParam('lessonId'),
  handleValidationErrors,
  createSessionController
)

// GET /api/v1/ai-tutor/lessons/:lessonId/sessions (List student's sessions for a lesson)
aiTutorRouter.get(
  '/lessons/:lessonId/sessions',
  verifyAccessToken,
  validateRouteUUIDParam('lessonId'),
  handleValidationErrors,
  listSessionsController
)

// GET /api/v1/ai-tutor/sessions/:sessionId (Get session details & chronological messages)
aiTutorRouter.get(
  '/sessions/:sessionId',
  verifyAccessToken,
  validateRouteUUIDParam('sessionId'),
  handleValidationErrors,
  getSessionDetailsController
)

// POST /api/v1/ai-tutor/sessions/:sessionId/messages (Send question & receive RAG response)
aiTutorRouter.post(
  '/sessions/:sessionId/messages',
  verifyAccessToken,
  validateRouteUUIDParam('sessionId'),
  handleValidationErrors,
  postSessionMessageController
)

// PATCH /api/v1/ai-tutor/sessions/:sessionId (Rename or update session)
aiTutorRouter.patch(
  '/sessions/:sessionId',
  verifyAccessToken,
  validateRouteUUIDParam('sessionId'),
  handleValidationErrors,
  renameSessionController
)

// DELETE /api/v1/ai-tutor/sessions/:sessionId (Archive or delete session)
aiTutorRouter.delete(
  '/sessions/:sessionId',
  verifyAccessToken,
  validateRouteUUIDParam('sessionId'),
  handleValidationErrors,
  deleteSessionController
)

export default aiTutorRouter

