import { getAiTutorConfig } from '~/config/aiTutor.config'
import {
  IndexingResult,
  LessonIndexStatusDto
} from '~/models/aiTutor.model'
import {
  acquireIndexingClaim,
  countLessonChunks,
  findAiTutorIndexState,
  findLessonForIndexing,
  markIndexingFailed,
  replaceLessonChunksAndCompleteIndex
} from '~/repositories/aiTutor.repository'
import { aiTutorClient } from '~/services/aiTutorClient.service'
import { computeTranscriptContentHash, isIndexStateIdempotent } from '~/utils/aiTutorHash'

/**
 * TMDEMY — LESSON TRANSCRIPT INDEXING PIPELINE (STEP 04)
 *
 * Orchestrates the end-to-end ingestion and vectorization workflow:
 * 1. Validates lesson existence and `transcriptRefined` presence.
 * 2. Computes deterministic SHA-256 canonical content hash.
 * 3. Evaluates idempotency to prevent redundant work.
 * 4. Acquires atomic PostgreSQL-backed concurrency claim.
 * 5. Calls the Python embedding microservice (`POST /api/v1/embeddings/index-transcript`).
 * 6. Performs optimistic concurrency re-check before commit.
 * 7. Atomically persists 384-dimensional dense vectors and marks COMPLETED.
 * 8. Handles failure states, lock recovery, and detailed observability.
 */

// ==========================================
// 1. PIPELINE CUSTOM ERRORS
// ==========================================

export class LessonNotFoundError extends Error {
  public readonly statusCode = 404
  constructor(lessonId: string) {
    super(`Lesson with ID "${lessonId}" not found`)
    this.name = 'LessonNotFoundError'
  }
}

export class MissingTranscriptError extends Error {
  public readonly statusCode = 400
  constructor(message = 'Lesson has no refined transcript available for indexing') {
    super(message)
    this.name = 'MissingTranscriptError'
  }
}

export class IndexingConflictError extends Error {
  public readonly statusCode = 409
  constructor(message = 'Transcript indexing is already in progress for this lesson') {
    super(message)
    this.name = 'IndexingConflictError'
  }
}

export class IndexingSourceModifiedError extends Error {
  public readonly statusCode = 409
  constructor(message = 'Lesson transcript was modified during embedding inference. Index commit aborted.') {
    super(message)
    this.name = 'IndexingSourceModifiedError'
  }
}

// ==========================================
// 2. ORCHESTRATION PIPELINE
// ==========================================

export interface IndexTranscriptOptions {
  lessonId: string
  force?: boolean
}

/**
 * Executes the full lesson transcript indexing pipeline.
 */
export async function indexLessonTranscriptService({
  lessonId,
  force = false
}: IndexTranscriptOptions): Promise<IndexingResult> {
  const config = getAiTutorConfig()

  // 1. Read lesson from PostgreSQL
  const lesson = await findLessonForIndexing(lessonId)
  if (!lesson) {
    throw new LessonNotFoundError(lessonId)
  }

  // 2. Validate transcript availability and content
  const rawTranscript = lesson.transcriptRefined?.trim()
  if (!rawTranscript || rawTranscript.length < 10) {
    throw new MissingTranscriptError(
      `Lesson "${lesson.title}" does not have a valid refined transcript (minimum 10 characters required)`
    )
  }

  // 3. Compute deterministic canonical content hash
  const contentHash = computeTranscriptContentHash({
    transcript: rawTranscript,
    model: config.embeddingModel,
    maxTokensPerChunk: config.maxTokensPerChunk
  })

  // 4. Check existing indexing state and evaluate idempotency
  const existingState = await findAiTutorIndexState(lessonId)
  const actualChunksInDb = await countLessonChunks(lessonId, contentHash)

  if (!force && isIndexStateIdempotent(existingState, contentHash, config.embeddingModel, actualChunksInDb)) {
    return {
      status: 'SKIPPED_IDEMPOTENT',
      lessonId,
      contentHash,
      embeddingModel: config.embeddingModel,
      chunkCount: actualChunksInDb,
      indexedAt: existingState?.indexedAt || new Date(),
      message: 'Transcript indexing is already completed and consistent.'
    }
  }

  // 5. Concurrency claim: lock lesson in PostgreSQL
  const claim = await acquireIndexingClaim(
    lessonId,
    contentHash,
    config.embeddingModel,
    config.staleLockTimeoutMs
  )

  if (!claim.acquired) {
    throw new IndexingConflictError(
      `Transcript indexing is currently running for lesson "${lesson.title}". Please try again shortly.`
    )
  }

  // 6. Execute external inference with failure boundary
  try {
    const embeddingResponse = await aiTutorClient.indexTranscript({
      lessonId,
      transcriptMarkdown: rawTranscript,
      maxTokensPerChunk: config.maxTokensPerChunk
    })

    if (!embeddingResponse.chunks || embeddingResponse.chunks.length === 0) {
      throw new Error('AI microservice generated zero chunks from transcript')
    }

    // 7. Optimistic Concurrency Check: verify transcript did not mutate during inference
    const freshLesson = await findLessonForIndexing(lessonId)
    if (!freshLesson) {
      throw new LessonNotFoundError(lessonId)
    }

    const currentTranscript = freshLesson.transcriptRefined?.trim() || ''
    if (currentTranscript !== rawTranscript) {
      throw new IndexingSourceModifiedError(
        'Transcript was modified while embedding generation was in flight. Aborting commit to prevent stale vector storage.'
      )
    }

    // 8. Atomic chunk persistence and COMPLETED state transition
    await replaceLessonChunksAndCompleteIndex({
      lessonId,
      contentHash,
      embeddingModel: config.embeddingModel,
      chunks: embeddingResponse.chunks,
      expectedClaimUpdatedAt: claim.state.updatedAt
    })

    const isReindex = !!existingState && existingState.chunkCount > 0

    return {
      status: isReindex ? 'REINDEXED' : 'INDEXED',
      lessonId,
      contentHash,
      embeddingModel: config.embeddingModel,
      chunkCount: embeddingResponse.chunks.length,
      indexedAt: new Date(),
      message: isReindex
        ? `Successfully re-indexed lesson with ${embeddingResponse.chunks.length} chunks.`
        : `Successfully indexed lesson with ${embeddingResponse.chunks.length} chunks.`
    }
  } catch (err: unknown) {
    // 9. Mark FAILED in index state and rethrow
    const sanitizedError = err instanceof Error ? err.message : String(err)
    await markIndexingFailed(lessonId, sanitizedError).catch(() => {})
    throw err
  }
}

/**
 * Retrieves the current indexing status and chunk count for a lesson.
 */
export async function getLessonIndexStatusService(
  lessonId: string
): Promise<LessonIndexStatusDto> {
  const lesson = await findLessonForIndexing(lessonId)
  if (!lesson) {
    throw new LessonNotFoundError(lessonId)
  }

  const state = await findAiTutorIndexState(lessonId)
  const actualChunks = await countLessonChunks(lessonId)

  if (!state) {
    return {
      lessonId,
      status: 'PENDING',
      contentHash: '',
      embeddingModel: getAiTutorConfig().embeddingModel,
      chunkCount: actualChunks,
      indexedAt: null,
      errorMessage: null,
      updatedAt: lesson.updatedAt,
      isIndexed: false
    }
  }

  return {
    lessonId,
    status: state.status,
    contentHash: state.contentHash,
    embeddingModel: state.embeddingModel,
    chunkCount: state.chunkCount,
    indexedAt: state.indexedAt,
    errorMessage: state.errorMessage,
    updatedAt: state.updatedAt,
    isIndexed: state.status === 'COMPLETED' && state.chunkCount > 0
  }
}

