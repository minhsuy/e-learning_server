import { z } from 'zod'
import { AiTutorIndexStatus, AiTutorMessageRole } from '@prisma/client'

/**
 * TMDEMY — ZOD APPLICATION DOMAIN MODEL: AI TUTOR (STEP 04)
 *
 * Single Source of Truth for AI Tutor domain entities, DTOs,
 * and Python embedding microservice validation schemas.
 */

// ==========================================
// 1. DOMAIN ENUMS
// ==========================================

export const aiTutorIndexStatusEnum = z.nativeEnum(AiTutorIndexStatus)
export const aiTutorMessageRoleEnum = z.nativeEnum(AiTutorMessageRole)

// ==========================================
// 2. DOMAIN SCHEMAS
// ==========================================

export const lessonChunkSchema = z.object({
  id: z.string().uuid(),
  lessonId: z.string().uuid(),
  chunkIndex: z.number().int().min(0),
  content: z.string().min(1),
  startTime: z.number().min(0),
  endTime: z.number().min(0),
  contentHash: z.string().length(64),
  embeddingModel: z.string().min(1).max(100),
  createdAt: z.date(),
  updatedAt: z.date()
}).refine((data) => data.endTime >= data.startTime, {
  message: 'endTime must be greater than or equal to startTime',
  path: ['endTime']
})

export type LessonChunkDomain = z.infer<typeof lessonChunkSchema>

export const aiTutorIndexStateSchema = z.object({
  id: z.string().uuid(),
  lessonId: z.string().uuid(),
  contentHash: z.string().length(64),
  embeddingModel: z.string().min(1).max(100),
  status: aiTutorIndexStatusEnum,
  chunkCount: z.number().int().min(0),
  errorMessage: z.string().nullable().optional(),
  indexedAt: z.date().nullable().optional(),
  createdAt: z.date(),
  updatedAt: z.date()
})

export type AiTutorIndexStateDomain = z.infer<typeof aiTutorIndexStateSchema>

// ==========================================
// 3. FASTAPI EMBEDDING MICROSERVICE SCHEMAS
// ==========================================

/**
 * Validates a single dense vector embedding returned from Python.
 * Ensures exactly 384 dimensions and strictly finite numbers (no NaN, no Infinity).
 */
export const vector384Schema = z.array(z.number())
  .length(384, 'Embedding must have exactly 384 dimensions')
  .refine((arr) => arr.every((val) => Number.isFinite(val)), {
    message: 'All vector elements must be finite numbers (no NaN, Infinity, or -Infinity)'
  })

/**
 * Validates an individual transcript chunk item returned by FastAPI.
 */
export const transcriptChunkItemSchema = z.object({
  chunkIndex: z.number().int().min(0, 'chunkIndex must be a non-negative integer'),
  content: z.string().min(1, 'content cannot be empty'),
  startTime: z.number().min(0, 'startTime must be >= 0.0'),
  endTime: z.number().min(0, 'endTime must be >= 0.0'),
  embedding: vector384Schema
}).refine((chunk) => chunk.endTime >= chunk.startTime, {
  message: 'Chunk endTime must be greater than or equal to startTime',
  path: ['endTime']
})

export type TranscriptChunkItem = z.infer<typeof transcriptChunkItemSchema>

/**
 * Request payload for POST /api/v1/embeddings/index-transcript.
 */
export const indexTranscriptRequestSchema = z.object({
  lessonId: z.string().min(1, 'lessonId is required'),
  transcriptMarkdown: z.string().min(10, 'transcriptMarkdown must contain at least 10 characters'),
  maxTokensPerChunk: z.number().int().min(20).max(1000).optional().default(150)
})

export type IndexTranscriptRequest = z.infer<typeof indexTranscriptRequestSchema>

/**
 * Response payload from POST /api/v1/embeddings/index-transcript.
 */
export const indexTranscriptResponseSchema = z.object({
  success: z.boolean(),
  lessonId: z.string(),
  chunkCount: z.number().int().min(0),
  chunks: z.array(transcriptChunkItemSchema)
}).refine((res) => res.chunkCount === res.chunks.length, {
  message: 'chunkCount must strictly match chunks array length',
  path: ['chunkCount']
})

export type IndexTranscriptResponse = z.infer<typeof indexTranscriptResponseSchema>

/**
 * Request payload for POST /api/v1/embeddings/text.
 */
export const textEmbeddingRequestSchema = z.object({
  texts: z.array(z.string().min(1).max(8192)).min(1).max(128),
  model: z.string().optional()
})

export type TextEmbeddingRequest = z.infer<typeof textEmbeddingRequestSchema>

/**
 * Response payload from POST /api/v1/embeddings/text.
 */
export const textEmbeddingResponseSchema = z.object({
  success: z.boolean(),
  model: z.string(),
  dimensions: z.literal(384),
  embeddings: z.array(vector384Schema)
})

export type TextEmbeddingResponse = z.infer<typeof textEmbeddingResponseSchema>

/**
 * Single conversation message for query rewriting history.
 */
export const conversationMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1, 'Message content cannot be empty')
})

export type ConversationMessageDto = z.infer<typeof conversationMessageSchema>

/**
 * Request payload for POST /api/v1/queries/rewrite.
 */
export const queryRewriteRequestSchema = z.object({
  question: z.string().min(1, 'Question cannot be empty').max(2000, 'Question too long'),
  history: z.array(conversationMessageSchema).default([])
})

export type QueryRewriteRequest = z.infer<typeof queryRewriteRequestSchema>

/**
 * Response payload from POST /api/v1/queries/rewrite.
 */
export const queryRewriteResponseSchema = z.object({
  originalQuestion: z.string(),
  rewrittenQuestion: z.string(),
  wasRewritten: z.boolean()
})

export type QueryRewriteResponse = z.infer<typeof queryRewriteResponseSchema>

// ==========================================
// 4. PIPELINE EXECUTION DTOs
// ==========================================

export type IndexingExecutionStatus = 'INDEXED' | 'REINDEXED' | 'SKIPPED_IDEMPOTENT'

export interface IndexingResult {
  status: IndexingExecutionStatus
  lessonId: string
  contentHash: string
  embeddingModel: string
  chunkCount: number
  indexedAt: Date
  message?: string
}

export interface LessonIndexStatusDto {
  lessonId: string
  status: AiTutorIndexStatus
  contentHash: string
  embeddingModel: string
  chunkCount: number
  indexedAt: Date | null
  errorMessage: string | null
  updatedAt: Date
  isIndexed: boolean
}

// ==========================================
// 5. STEP 05 — RAG RETRIEVAL & ANSWER DTOs
// ==========================================

export interface RetrievedLessonChunk {
  id: string
  lessonId: string
  chunkIndex: number
  content: string
  startTime: number
  endTime: number
  similarity: number
}

export const citationDtoSchema = z.object({
  chunkId: z.string(),
  startTime: z.number().min(0),
  endTime: z.number().min(0),
  startTimeFormatted: z.string().min(1),
  endTimeFormatted: z.string().min(1),
  snippet: z.string().min(1)
})

export type CitationDto = z.infer<typeof citationDtoSchema>

export type RagAnswerStatus =
  | 'ANSWERED'
  | 'INSUFFICIENT_CONTEXT'
  | 'INDEX_NOT_READY'
  | 'INDEX_STALE'

export interface RagAnswerResult {
  status: RagAnswerStatus
  lessonId: string
  question: string
  searchQuery?: string
  wasRewritten?: boolean
  answer: string
  citations: CitationDto[]
  retrieval: {
    retrievedChunkCount: number
    usedChunkCount: number
    minSimilarityApplied: number
    topKApplied: number
  }
  message?: string
}

export const ragQueryInputSchema = z.object({
  question: z
    .string()
    .trim()
    .min(2, 'Question must contain at least 2 characters')
    .max(2000, 'Question cannot exceed 2000 characters'),
  topK: z.number().int().min(1).max(20).optional(),
  minSimilarity: z.number().min(0.0).max(1.0).optional()
})

export type RagQueryInput = z.infer<typeof ragQueryInputSchema>

// ==========================================
// 6. STEP 06 — STUDENT CHAT & CONVERSATION DTOs
// ==========================================

export const createAiTutorSessionSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, 'Title cannot be empty')
    .max(150, 'Title cannot exceed 150 characters')
    .optional()
    .default('Cuộc trò chuyện mới')
})

export type CreateAiTutorSessionInput = z.infer<typeof createAiTutorSessionSchema>

export const updateAiTutorSessionSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, 'Title cannot be empty')
      .max(150, 'Title cannot exceed 150 characters')
      .optional(),
    isActive: z.boolean().optional()
  })
  .refine((data) => data.title !== undefined || data.isActive !== undefined, {
    message: 'At least one field (title or isActive) must be provided for update'
  })

export type UpdateAiTutorSessionInput = z.infer<typeof updateAiTutorSessionSchema>

export const postStudentMessageSchema = z
  .object({
    content: z
      .string()
      .trim()
      .min(2, 'Message must contain at least 2 characters')
      .max(2000, 'Message cannot exceed 2000 characters')
      .optional(),
    question: z
      .string()
      .trim()
      .min(2, 'Question must contain at least 2 characters')
      .max(2000, 'Question cannot exceed 2000 characters')
      .optional(),
    topK: z.number().int().min(1).max(20).optional(),
    similarityThreshold: z.number().min(0.0).max(1.0).optional()
  })
  .refine((data) => Boolean(data.content || data.question), {
    message: 'Either content or question must be provided',
    path: ['content']
  })
  .transform((data) => ({
    content: (data.content ?? data.question) as string,
    topK: data.topK,
    similarityThreshold: data.similarityThreshold
  }))

export type PostStudentMessageInput = z.infer<typeof postStudentMessageSchema>

export const listSessionsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(50).optional().default(20),
  status: z.enum(['active', 'archived', 'all']).optional().default('all'),
  includeArchived: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((val) => val === true || val === 'true')
})

export type ListSessionsQueryInput = z.infer<typeof listSessionsQuerySchema>

export const listMessagesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50)
})

export type ListMessagesQueryInput = z.infer<typeof listMessagesQuerySchema>

export interface AiTutorSessionDto {
  id: string
  userId: string
  lessonId: string
  title: string
  isActive: boolean
  createdAt: Date
  updatedAt: Date
  _count?: {
    messages: number
  }
}

export interface AiTutorMessageDto {
  id: string
  sessionId: string
  role: 'user' | 'assistant'
  content: string
  citations: CitationDto[]
  promptTokens?: number | null
  completionTokens?: number | null
  createdAt: Date
}

export interface PostMessageResultDto {
  userMessage: AiTutorMessageDto
  assistantMessage: AiTutorMessageDto
  ragStatus: RagAnswerStatus
  searchQuery?: string
  wasRewritten?: boolean
  retrieval?: {
    retrievedChunkCount: number
    usedChunkCount: number
  }
}

