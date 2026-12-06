import { AiTutorMessageRole } from '@prisma/client'
import { isValidUUID } from '~/utils/uuid'
import {
  AiTutorSessionDto,
  AiTutorMessageDto,
  PostMessageResultDto,
  CitationDto
} from '~/models/aiTutor.model'
import {
  findLessonWithCourseAccess,
  createAiTutorSession,
  findAiTutorSessionById,
  findAiTutorSessionsByLesson,
  findAiTutorMessagesBySession,
  findRecentAiTutorMessages,
  createAiTutorMessage,
  updateAiTutorSession,
  touchAiTutorSessionTimestamp,
  softDeleteAiTutorSession,
  deleteAiTutorSession
} from '~/repositories/aiTutor.repository'
import { findEnrollmentByUserAndCourse } from '~/repositories/enrollment.repository'
import { answerLessonQuestionService } from './aiTutorRag.service'

/**
 * TMDEMY — AI TUTOR STUDENT CONVERSATION SERVICE (STEP 06)
 *
 * Implements the complete student chat lifecycle:
 * - Lesson & Course access entitlement verification (Enrollment, Free Course, Demo Lesson, Author, Admin)
 * - Strict session ownership validation (Cross-user isolation)
 * - Safe transaction boundaries (Never holds DB transactions open across Gemini/RAG calls)
 * - Multi-turn conversation context injection
 * - Deterministic chronological message ordering
 * - JSONB citation persistence and active session lifecycle
 */

// ==========================================
// 1. DOMAIN ERROR HIERARCHY
// ==========================================

export class AiTutorAccessDeniedError extends Error {
  public readonly statusCode = 403
  public readonly code = 'AI_TUTOR_ACCESS_DENIED'
  constructor(message = 'Bạn cần ghi danh vào khóa học để sử dụng trợ lý học tập AI Tutor.') {
    super(message)
    this.name = 'AiTutorAccessDeniedError'
  }
}

export class AiTutorLessonNotFoundError extends Error {
  public readonly statusCode = 404
  public readonly code = 'AI_TUTOR_LESSON_NOT_FOUND'
  constructor(lessonId: string) {
    super(`Không tìm thấy bài học tương ứng (${lessonId}).`)
    this.name = 'AiTutorLessonNotFoundError'
  }
}

export class AiTutorSessionNotFoundError extends Error {
  public readonly statusCode = 404
  public readonly code = 'AI_TUTOR_SESSION_NOT_FOUND'
  constructor(sessionId: string) {
    super(`Không tìm thấy phiên trò chuyện tương ứng (${sessionId}).`)
    this.name = 'AiTutorSessionNotFoundError'
  }
}

export class AiTutorSessionInactiveError extends Error {
  public readonly statusCode = 400
  public readonly code = 'AI_TUTOR_SESSION_INACTIVE'
  constructor(sessionId: string) {
    super(`Phiên trò chuyện này đã bị lưu trữ hoặc kết thúc (${sessionId}). Vui lòng tạo cuộc trò chuyện mới.`)
    this.name = 'AiTutorSessionInactiveError'
  }
}

export class AiTutorChatValidationError extends Error {
  public readonly statusCode = 400
  public readonly code = 'AI_TUTOR_CHAT_VALIDATION_ERROR'
  constructor(message: string) {
    super(message)
    this.name = 'AiTutorChatValidationError'
  }
}

// ==========================================
// 2. COURSE ENTITLEMENT VERIFICATION
// ==========================================

/**
 * Checks whether the authenticated user has legitimate access to the course/lesson:
 * 1. Admin role -> Allowed
 * 2. Course Author -> Allowed
 * 3. Demo Lesson (`lesson.isDemo === true`) -> Allowed
 * 4. Free Course (`Number(course.price) === 0`) -> Allowed
 * 5. Active Enrollment (`enrollment.status === 'ACTIVE'`) -> Allowed
 * Otherwise -> Denied (HTTP 403)
 */
export async function verifyUserLessonAccessService(
  userId: string,
  lessonId: string,
  role?: string
) {
  if (!isValidUUID(lessonId)) {
    throw new AiTutorChatValidationError(`ID bài học không hợp lệ: "${lessonId}".`)
  }

  const lesson = await findLessonWithCourseAccess(lessonId)
  if (!lesson) {
    throw new AiTutorLessonNotFoundError(lessonId)
  }

  const normalizedRole = (role || '').toUpperCase()
  const isAdmin = normalizedRole === 'ADMIN'
  const isAuthor = lesson.course.authorId === userId
  const isDemo = Boolean(lesson.isDemo)
  const isFree = Number(lesson.course.price) === 0

  if (isAdmin || isAuthor || isDemo || isFree) {
    let reason = 'ENROLLED'
    if (isAdmin) reason = 'ADMIN'
    else if (isAuthor) reason = 'COURSE_AUTHOR'
    else if (isDemo) reason = 'DEMO_LESSON'
    else if (isFree) reason = 'FREE_COURSE'

    return { canAccess: true, reason, lesson, course: lesson.course }
  }

  // Check student course enrollment
  const enrollment = await findEnrollmentByUserAndCourse(userId, lesson.courseId)
  if (enrollment && enrollment.status === 'ACTIVE') {
    return { canAccess: true, reason: 'ENROLLED', lesson, course: lesson.course }
  }

  throw new AiTutorAccessDeniedError(
    `Bạn cần ghi danh vào khóa học "${lesson.course.title}" để sử dụng trợ lý học tập AI Tutor cho bài học này.`
  )
}

// ==========================================
// 3. SESSION LIFECYCLE SERVICES
// ==========================================

/**
 * Creates a new conversation session for an authenticated student in a lesson.
 */
export async function createStudentSessionService(params: {
  userId: string
  lessonId: string
  title?: string
  role?: string
}): Promise<AiTutorSessionDto> {
  const { userId, lessonId, title, role } = params

  if (!isValidUUID(userId)) {
    throw new AiTutorChatValidationError('ID người dùng không hợp lệ.')
  }

  // 1. Enforce course access entitlement
  await verifyUserLessonAccessService(userId, lessonId, role)

  // 2. Create session in PostgreSQL
  const session = await createAiTutorSession({
    userId,
    lessonId,
    title: title?.trim()
  })

  return {
    id: session.id,
    userId: session.userId,
    lessonId: session.lessonId,
    title: session.title,
    isActive: session.isActive,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt
  }
}

/**
 * Lists all conversation sessions belonging to the authenticated student for a lesson.
 */
export async function listStudentSessionsService(params: {
  userId: string
  lessonId: string
  page?: number
  limit?: number
  status?: 'active' | 'archived' | 'all'
  includeArchived?: boolean
  role?: string
}) {
  const { userId, lessonId, page = 1, limit = 20, status, includeArchived = false, role } = params

  if (!isValidUUID(userId)) {
    throw new AiTutorChatValidationError('ID người dùng không hợp lệ.')
  }

  // 1. Enforce course access entitlement
  await verifyUserLessonAccessService(userId, lessonId, role)

  // 2. Fetch sessions strictly scoped by userId and lessonId
  return findAiTutorSessionsByLesson({
    userId,
    lessonId,
    page,
    limit,
    status,
    includeArchived
  })
}

/**
 * Retrieves session details and chronological message history.
 * Strictly verifies ownership (`session.userId === userId`).
 */
export async function getStudentSessionDetailsService(params: {
  userId: string
  sessionId: string
  page?: number
  limit?: number
  role?: string
}) {
  const { userId, sessionId, page = 1, limit = 30, role } = params

  if (!isValidUUID(sessionId)) {
    throw new AiTutorChatValidationError(`ID phiên không hợp lệ: "${sessionId}".`)
  }

  // 1. Fetch session scoped to authenticated user to prevent enumeration
  const session = await findAiTutorSessionById(sessionId, userId)
  if (!session) {
    throw new AiTutorSessionNotFoundError(sessionId)
  }

  // 2. Re-verify active course access
  await verifyUserLessonAccessService(userId, session.lessonId, role)

  // 3. Fetch chronological messages
  const messageData = await findAiTutorMessagesBySession({
    sessionId,
    page,
    limit
  })

  const messages: AiTutorMessageDto[] = messageData.messages.map((m) => ({
    id: m.id,
    sessionId: m.sessionId,
    role: m.role.toLowerCase() as 'user' | 'assistant',
    content: m.content,
    citations: (Array.isArray(m.citations) ? m.citations : []) as unknown as CitationDto[],
    promptTokens: m.promptTokens,
    completionTokens: m.completionTokens,
    createdAt: m.createdAt
  }))

  return {
    session: {
      id: session.id,
      userId: session.userId,
      lessonId: session.lessonId,
      title: session.title,
      isActive: session.isActive,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      _count: session._count
    },
    messages,
    pagination: {
      total: messageData.total,
      page: messageData.page,
      limit: messageData.limit,
      totalPages: messageData.totalPages
    }
  }
}

/**
 * Sends a student question, calls the Step 05 RAG engine, persists user and assistant messages,
 * and updates session metadata.
 */
export async function postStudentMessageService(params: {
  userId: string
  sessionId: string
  content: string
  role?: string
  mockGeminiResponse?: string
  mockGeminiError?: Error
}): Promise<PostMessageResultDto> {
  const { userId, sessionId, content, role, mockGeminiResponse, mockGeminiError } = params

  if (!isValidUUID(sessionId)) {
    throw new AiTutorChatValidationError(`ID phiên không hợp lệ: "${sessionId}".`)
  }

  const trimmedContent = (content || '').trim()
  if (!trimmedContent || trimmedContent.length < 2) {
    throw new AiTutorChatValidationError('Câu hỏi phải chứa ít nhất 2 ký tự.')
  }
  if (trimmedContent.length > 2000) {
    throw new AiTutorChatValidationError('Câu hỏi không được vượt quá 2000 ký tự.')
  }

  // 1. Fetch session scoped to authenticated user
  const session = await findAiTutorSessionById(sessionId, userId)
  if (!session) {
    throw new AiTutorSessionNotFoundError(sessionId)
  }

  if (!session.isActive) {
    throw new AiTutorSessionInactiveError(sessionId)
  }

  // 2. Re-verify active course access
  await verifyUserLessonAccessService(userId, session.lessonId, role)

  // 3. Fetch recent messages for multi-turn conversational context
  const recentHistory = await findRecentAiTutorMessages(sessionId, 6)

  const recentMessages = recentHistory.map((m) => ({
    role: m.role.toLowerCase() as 'user' | 'assistant',
    content: m.content
  }))

  // 4. Persist student message in PostgreSQL first
  // CRITICAL ARCHITECTURE RULE: Never hold a database transaction open across Gemini/RAG network calls!
  const rawUserMessage = await createAiTutorMessage({
    sessionId,
    role: AiTutorMessageRole.USER,
    content: trimmedContent
  })

  // 5. Execute Step 05 RAG Engine
  const ragResult = await answerLessonQuestionService({
    lessonId: session.lessonId,
    question: trimmedContent,
    recentMessages,
    mockGeminiResponse,
    mockGeminiError
  })

  // 6. Persist assistant response with verified citations
  const rawAssistantMessage = await createAiTutorMessage({
    sessionId,
    role: AiTutorMessageRole.ASSISTANT,
    content: ragResult.answer,
    citations: ragResult.citations
  })

  // 7. Auto-update session title if still default and update activity timestamp
  let updatedTitle: string | undefined
  if (session.title === 'Cuộc trò chuyện mới' || session.title === 'New Chat') {
    updatedTitle = trimmedContent.slice(0, 50).trim()
    if (trimmedContent.length > 50) updatedTitle += '...'
  }

  await touchAiTutorSessionTimestamp(sessionId, updatedTitle)

  const userMessage: AiTutorMessageDto = {
    id: rawUserMessage.id,
    sessionId: rawUserMessage.sessionId,
    role: 'user',
    content: rawUserMessage.content,
    citations: [],
    promptTokens: rawUserMessage.promptTokens,
    completionTokens: rawUserMessage.completionTokens,
    createdAt: rawUserMessage.createdAt
  }

  const assistantMessage: AiTutorMessageDto = {
    id: rawAssistantMessage.id,
    sessionId: rawAssistantMessage.sessionId,
    role: 'assistant',
    content: rawAssistantMessage.content,
    citations: ragResult.citations,
    promptTokens: rawAssistantMessage.promptTokens,
    completionTokens: rawAssistantMessage.completionTokens,
    createdAt: rawAssistantMessage.createdAt
  }

  return {
    userMessage,
    assistantMessage,
    ragStatus: ragResult.status,
    searchQuery: ragResult.searchQuery,
    wasRewritten: ragResult.wasRewritten,
    retrieval: {
      retrievedChunkCount: ragResult.retrieval.retrievedChunkCount,
      usedChunkCount: ragResult.retrieval.usedChunkCount
    }
  }
}

/**
 * Deletes or archives a session.
 * Soft deletes (`isActive = false`) by default, or permanently deletes if permanent=true.
 */
export async function deleteStudentSessionService(params: {
  userId: string
  sessionId: string
  permanent?: boolean
}) {
  const { userId, sessionId, permanent = false } = params

  if (!isValidUUID(sessionId)) {
    throw new AiTutorChatValidationError(`ID phiên không hợp lệ: "${sessionId}".`)
  }

  // 1. Verify session exists and belongs to authenticated user
  const session = await findAiTutorSessionById(sessionId, userId)
  if (!session) {
    throw new AiTutorSessionNotFoundError(sessionId)
  }

  // 2. Delete or Archive
  if (permanent) {
    await deleteAiTutorSession(sessionId, userId)
    return {
      success: true,
      action: 'DELETED',
      isActive: false,
      message: 'Phiên trò chuyện đã được xóa vĩnh viễn.'
    }
  }

  const updated = await softDeleteAiTutorSession(sessionId, userId)
  return {
    success: true,
    action: 'ARCHIVED',
    isActive: false,
    session: updated,
    message: 'Phiên trò chuyện đã được lưu trữ thành công.'
  }
}

/**
 * Renames a session or updates its active status.
 */
export async function renameStudentSessionService(params: {
  userId: string
  sessionId: string
  title?: string
  isActive?: boolean
}): Promise<AiTutorSessionDto> {
  const { userId, sessionId, title, isActive } = params

  if (!isValidUUID(sessionId)) {
    throw new AiTutorChatValidationError(`ID phiên không hợp lệ: "${sessionId}".`)
  }

  // 1. Verify session exists and belongs to authenticated user
  const session = await findAiTutorSessionById(sessionId, userId)
  if (!session) {
    throw new AiTutorSessionNotFoundError(sessionId)
  }

  const trimmedTitle = title !== undefined ? title.trim() : undefined
  if (trimmedTitle !== undefined && trimmedTitle.length === 0) {
    throw new AiTutorChatValidationError('Tiêu đề phiên trò chuyện không được để trống.')
  }

  const updated = await updateAiTutorSession({
    sessionId,
    userId,
    data: {
      title: trimmedTitle,
      isActive
    }
  })

  return {
    id: updated.id,
    userId: updated.userId,
    lessonId: updated.lessonId,
    title: updated.title,
    isActive: updated.isActive,
    createdAt: updated.createdAt,
    updatedAt: updated.updatedAt
  }
}
