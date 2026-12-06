import { GoogleGenAI } from '@google/genai'
import { getAiTutorConfig } from '~/config/aiTutor.config'
import { getGeminiConfig, maskGeminiApiKey } from '~/config/gemini.config'
import { isValidUUID } from '~/utils/uuid'
import {
  RagAnswerResult,
  RetrievedLessonChunk
} from '~/models/aiTutor.model'
import {
  findLessonForIndexing,
  findRelevantLessonChunks,
  verifyIndexConsistency
} from '~/repositories/aiTutor.repository'
import { aiTutorClient } from './aiTutorClient.service'
import {
  buildAiTutorSystemInstruction,
  buildAiTutorUserPrompt,
  extractAndValidateCitations
} from './aiTutorPrompt'
import { executeWithTransientRetry, sanitizeGeminiError } from './geminiClient.service'

/**
 * TMDEMY — AI TUTOR RAG ORCHESTRATION SERVICE (STEP 05)
 *
 * Coordinates:
 * 1. Question syntax and UUID validation
 * 2. Stored index completeness and canonical SHA-256 staleness checks
 * 3. Question embedding generation via local MiniLM endpoint
 * 4. Lesson-scoped PostgreSQL pgvector cosine similarity retrieval (<=>)
 * 5. Minimum similarity thresholding and empty-retrieval short-circuit
 * 6. Context-bounded grounded prompt assembly with anti-prompt-injection delimiters
 * 7. Gemini response generation with transient retry & timeout protection
 * 8. PostgreSQL-verified citation extraction and deduplication
 */

export class RagValidationError extends Error {
  public readonly statusCode = 400
  constructor(message: string) {
    super(message)
    this.name = 'RagValidationError'
  }
}

export class RagLessonNotFoundError extends Error {
  public readonly statusCode = 404
  constructor(lessonId: string) {
    super(`Lesson not found: "${lessonId}"`)
    this.name = 'RagLessonNotFoundError'
  }
}

export interface AnswerLessonQuestionOptions {
  lessonId: string
  question: string
  searchQuery?: string
  topK?: number
  minSimilarity?: number
  recentMessages?: Array<{ role: 'user' | 'assistant'; content: string }>
  mockGeminiResponse?: string
  mockGeminiError?: Error
  mockRewrittenQuery?: string
}

/**
 * Main RAG function to retrieve context from lesson chunks and generate a grounded answer.
 */
export async function answerLessonQuestionService(
  options: AnswerLessonQuestionOptions
): Promise<RagAnswerResult> {
  const { lessonId, question } = options
  const config = getAiTutorConfig()

  // 1. Input Validation
  if (!lessonId || !isValidUUID(lessonId)) {
    throw new RagValidationError(`Invalid lesson ID: "${lessonId}". Must be an RFC 4122 UUID.`)
  }

  const trimmedQuestion = (question || '').trim()
  if (!trimmedQuestion || trimmedQuestion.length < 2) {
    throw new RagValidationError('Question must contain at least 2 characters.')
  }
  if (trimmedQuestion.length > 2000) {
    throw new RagValidationError('Question cannot exceed 2000 characters.')
  }

  // 2. Verify Lesson Exists
  const lesson = await findLessonForIndexing(lessonId)
  if (!lesson) {
    throw new RagLessonNotFoundError(lessonId)
  }

  if (!lesson.transcriptRefined || lesson.transcriptRefined.trim().length < 10) {
    return {
      status: 'INDEX_NOT_READY',
      lessonId,
      question: trimmedQuestion,
      answer: 'Bài học hiện chưa có nội dung lời giảng đã chuẩn hóa (transcript).',
      citations: [],
      retrieval: {
        retrievedChunkCount: 0,
        usedChunkCount: 0,
        minSimilarityApplied: options.minSimilarity ?? config.ragMinSimilarity,
        topKApplied: options.topK ?? config.ragTopK
      },
      message: 'Lesson has no refined transcript.'
    }
  }

  // 3. Verify Stored Index Readiness and Canonical Content Consistency
  const consistency = await verifyIndexConsistency(
    lessonId,
    lesson.transcriptRefined,
    config.embeddingModel,
    config.maxTokensPerChunk
  )

  if (!consistency.isReady) {
    if (consistency.isStale) {
      return {
        status: 'INDEX_STALE',
        lessonId,
        question: trimmedQuestion,
        answer: 'Nội dung bài học vừa được chỉnh sửa và chỉ mục vector cần được cập nhật lại.',
        citations: [],
        retrieval: {
          retrievedChunkCount: 0,
          usedChunkCount: 0,
          minSimilarityApplied: options.minSimilarity ?? config.ragMinSimilarity,
          topKApplied: options.topK ?? config.ragTopK
        },
        message: consistency.reason
      }
    }

    return {
      status: 'INDEX_NOT_READY',
      lessonId,
      question: trimmedQuestion,
      answer: 'Bài học chưa được lập chỉ mục AI Tutor hoàn chỉnh. Vui lòng lập chỉ mục trước.',
      citations: [],
      retrieval: {
        retrievedChunkCount: 0,
        usedChunkCount: 0,
        minSimilarityApplied: options.minSimilarity ?? config.ragMinSimilarity,
        topKApplied: options.topK ?? config.ragTopK
      },
      message: consistency.reason
    }
  }

  // 4. Resolve Standalone Search Query (Conversational Query Rewriting)
  let effectiveSearchQuery = (options.searchQuery || trimmedQuestion).trim()
  let wasRewritten = false

  if (
    !options.searchQuery &&
    options.recentMessages &&
    options.recentMessages.length > 0 &&
    config.queryRewriteEnabled
  ) {
    if (options.mockRewrittenQuery !== undefined) {
      effectiveSearchQuery = options.mockRewrittenQuery.trim()
      wasRewritten = effectiveSearchQuery.toLowerCase() !== trimmedQuestion.toLowerCase()
    } else {
      try {
        const rewriteResult = await aiTutorClient.rewriteQuery({
          question: trimmedQuestion,
          history: options.recentMessages
        })
        if (rewriteResult.wasRewritten && rewriteResult.rewrittenQuestion.trim()) {
          effectiveSearchQuery = rewriteResult.rewrittenQuestion.trim()
          wasRewritten = true
        }
      } catch {
        // Fallback to original question on any failure
        effectiveSearchQuery = trimmedQuestion
        wasRewritten = false
      }
    }
  }

  // 5. Generate Query Vector Embedding via Local Microservice using effectiveSearchQuery
  const embeddingResponse = await aiTutorClient.generateTextEmbeddings({
    texts: [effectiveSearchQuery],
    model: config.embeddingModel
  })

  const queryEmbedding = embeddingResponse.embeddings[0]
  if (!queryEmbedding || queryEmbedding.length !== 384) {
    throw new Error('Failed to generate 384-dimensional query embedding.')
  }

  // 6. Semantic Retrieval via PostgreSQL pgvector
  const effectiveTopK = Math.max(1, Math.min(20, options.topK ?? config.ragTopK))
  const effectiveMinSim = Math.max(0.0, Math.min(1.0, options.minSimilarity ?? config.ragMinSimilarity))

  const retrievedChunks = await findRelevantLessonChunks({
    lessonId,
    queryEmbedding,
    topK: effectiveTopK,
    minSimilarity: effectiveMinSim
  })

  // 7. Handle Low-Relevance / Insufficient Context (Short-circuit before calling Gemini)
  if (retrievedChunks.length === 0) {
    return {
      status: 'INSUFFICIENT_CONTEXT',
      lessonId,
      question: trimmedQuestion,
      searchQuery: effectiveSearchQuery,
      wasRewritten,
      answer:
        'Nội dung bài giảng hiện tại không đề cập hoặc không có đủ thông tin để trả lời câu hỏi này. Bạn hãy thử đặt câu hỏi khác liên quan trực tiếp đến bài học nhé.',
      citations: [],
      retrieval: {
        retrievedChunkCount: 0,
        usedChunkCount: 0,
        minSimilarityApplied: effectiveMinSim,
        topKApplied: effectiveTopK
      },
      message: 'No chunks satisfied minimum similarity threshold.'
    }
  }

  // 7. Assemble Bounded Grounded Context
  const boundedChunks: RetrievedLessonChunk[] = []
  let totalChars = 0

  for (const chunk of retrievedChunks) {
    const chunkLength = chunk.content.length
    if (totalChars + chunkLength > config.ragMaxContextChars && boundedChunks.length > 0) {
      break
    }
    boundedChunks.push(chunk)
    totalChars += chunkLength
  }

  const systemInstruction = buildAiTutorSystemInstruction()
  const userPrompt = buildAiTutorUserPrompt({
    lessonTitle: lesson.title,
    question: trimmedQuestion,
    chunks: boundedChunks,
    recentMessages: options.recentMessages
  })

  // 8. Call Gemini (or mock for deterministic tests)
  let rawAnswer = ''

  if (options.mockGeminiError) {
    throw options.mockGeminiError
  }

  if (options.mockGeminiResponse !== undefined) {
    rawAnswer = options.mockGeminiResponse
  } else {
    const geminiConfig = getGeminiConfig()
    if (!geminiConfig.isConfigured || !geminiConfig.isValid) {
      throw new Error(
        `GEMINI_API_KEY is not configured or invalid (${maskGeminiApiKey(geminiConfig.apiKey)}).`
      )
    }

    const ai = new GoogleGenAI({ apiKey: geminiConfig.apiKey })
    const timeoutMs = config.geminiTimeoutMs

    let timer: NodeJS.Timeout | undefined
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Gemini answer generation timed out after ${timeoutMs}ms.`))
      }, timeoutMs)
      if (typeof timer.unref === 'function') timer.unref()
    })

    try {
      const apiCallPromise = executeWithTransientRetry(async () => {
        return ai.models.generateContent({
          model: geminiConfig.model,
          contents: userPrompt,
          config: {
            systemInstruction,
            temperature: 0.2,
            maxOutputTokens: config.geminiMaxOutputTokens
          }
        })
      })

      const response = await Promise.race([apiCallPromise, timeoutPromise])
      clearTimeout(timer)

      const text = response.text?.trim()
      if (!text) {
        throw new Error('Gemini returned an empty answer.')
      }
      rawAnswer = text
    } catch (err: unknown) {
      clearTimeout(timer)
      const sanitized = sanitizeGeminiError(err, geminiConfig.model)
      const wrapped = new Error(sanitized)
      ;(wrapped as any).cause = err
      throw wrapped
    }
  }

  // 9. Extract and Validate Citations against PostgreSQL Chunks
  const { cleanAnswer, citations } = extractAndValidateCitations(rawAnswer, boundedChunks)

  return {
    status: 'ANSWERED',
    lessonId,
    question: trimmedQuestion,
    searchQuery: effectiveSearchQuery,
    wasRewritten,
    answer: cleanAnswer,
    citations,
    retrieval: {
      retrievedChunkCount: retrievedChunks.length,
      usedChunkCount: citations.length,
      minSimilarityApplied: effectiveMinSim,
      topKApplied: effectiveTopK
    }
  }
}
