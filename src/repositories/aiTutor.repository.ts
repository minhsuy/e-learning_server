import { Prisma, AiTutorIndexStatus, AiTutorMessageRole } from '@prisma/client'
import { randomUUID } from 'crypto'
import { prisma, PrismaTransactionClient } from '~/config/prisma'
import { RetrievedLessonChunk, TranscriptChunkItem } from '~/models/aiTutor.model'
import { computeTranscriptContentHash } from '~/utils/aiTutorHash'

/**
 * TMDEMY — FUNCTIONAL REPOSITORY: AI TUTOR (STEP 04)
 *
 * Provides database operations for:
 * - Lesson retrieval for transcript indexing
 * - Index state lifecycle (concurrency claims, failure marking, completion)
 * - Atomic persistence of 384-dimensional vector embeddings into `lesson_chunks`
 *
 * Conforms to AGENTS.md Functional Repository standards with explicit `tx?: PrismaTransactionClient`.
 */

// ==========================================
// 1. TYPES & PROJECTIONS
// ==========================================

export interface LessonIndexingTarget {
  id: string
  title: string
  courseId: string
  authorId: string
  transcriptRefined: string | null
  updatedAt: Date
}

export interface ReplaceLessonChunksParams {
  lessonId: string
  contentHash: string
  embeddingModel: string
  chunks: TranscriptChunkItem[]
  expectedClaimUpdatedAt?: Date
}

export interface ClaimResult {
  acquired: boolean
  wasStale?: boolean
  state: {
    id: string
    lessonId: string
    contentHash: string
    embeddingModel: string
    status: AiTutorIndexStatus
    chunkCount: number
    errorMessage: string | null
    indexedAt: Date | null
    updatedAt: Date
  }
}

// ==========================================
// 2. QUERY & READ OPERATIONS
// ==========================================

/**
 * Retrieves the lesson metadata and refined transcript required for indexing.
 */
export async function findLessonForIndexing(
  lessonId: string,
  tx?: PrismaTransactionClient
): Promise<LessonIndexingTarget | null> {
  const client = tx ?? prisma
  return client.lesson.findUnique({
    where: { id: lessonId },
    select: {
      id: true,
      title: true,
      courseId: true,
      authorId: true,
      transcriptRefined: true,
      updatedAt: true
    }
  })
}

/**
 * Retrieves the current indexing state record for a lesson.
 */
export async function findAiTutorIndexState(
  lessonId: string,
  tx?: PrismaTransactionClient
) {
  const client = tx ?? prisma
  return client.aiTutorIndexState.findUnique({
    where: { lessonId }
  })
}

/**
 * Counts persisted chunks for a specific lesson and transcript content hash.
 */
export async function countLessonChunks(
  lessonId: string,
  contentHash?: string,
  tx?: PrismaTransactionClient
): Promise<number> {
  const client = tx ?? prisma
  if (contentHash) {
    const result: any[] = await client.$queryRaw`
      SELECT COUNT(*)::int AS count
      FROM lesson_chunks
      WHERE lesson_id = ${lessonId}::uuid AND content_hash = ${contentHash};
    `
    return result[0]?.count ?? 0
  }

  const result: any[] = await client.$queryRaw`
    SELECT COUNT(*)::int AS count
    FROM lesson_chunks
    WHERE lesson_id = ${lessonId}::uuid;
  `
  return result[0]?.count ?? 0
}

/**
 * Retrieves stored lesson chunks (metadata only, excluding raw vectors) for inspection.
 */
export async function findLessonChunksMetadata(
  lessonId: string,
  tx?: PrismaTransactionClient
) {
  const client = tx ?? prisma
  return client.$queryRaw<
    Array<{
      id: string
      lesson_id: string
      chunk_index: number
      content: string
      start_time: number
      end_time: number
      content_hash: string
      embedding_model: string
      created_at: Date
    }>
  >`
    SELECT id, lesson_id, chunk_index, content, start_time, end_time, content_hash, embedding_model, created_at
    FROM lesson_chunks
    WHERE lesson_id = ${lessonId}::uuid
    ORDER BY chunk_index ASC;
  `
}

// ==========================================
// 3. CONCURRENCY & CLAIM MANAGEMENT
// ==========================================

/**
 * Atomically acquires an indexing claim for a lesson.
 *
 * Implements PostgreSQL concurrency protection:
 * - If no index state exists, creates a new one in PROCESSING state.
 * - If status is PROCESSING and updatedAt is recent (< staleTimeoutMs), claim is rejected.
 * - If status is PROCESSING but updatedAt is stale (>= staleTimeoutMs), recovers the lock.
 * - If status is COMPLETED or FAILED, transitions status to PROCESSING.
 */
export async function acquireIndexingClaim(
  lessonId: string,
  contentHash: string,
  embeddingModel: string,
  staleTimeoutMs = 300000,
  tx?: PrismaTransactionClient
): Promise<ClaimResult> {
  const run = async (client: PrismaTransactionClient): Promise<ClaimResult> => {
    const existing = await client.aiTutorIndexState.findUnique({
      where: { lessonId }
    })

    const now = new Date()

    if (!existing) {
      const created = await client.aiTutorIndexState.create({
        data: {
          lessonId,
          contentHash,
          embeddingModel,
          status: AiTutorIndexStatus.PROCESSING,
          chunkCount: 0,
          errorMessage: null
        }
      })
      return { acquired: true, state: created }
    }

    // Check for active processing lock
    if (existing.status === AiTutorIndexStatus.PROCESSING) {
      const lockAgeMs = now.getTime() - existing.updatedAt.getTime()
      if (lockAgeMs < staleTimeoutMs) {
        // Active lock held by another process
        return { acquired: false, state: existing }
      }

      // Lock is stale: recover and re-claim
      const updated = await client.aiTutorIndexState.update({
        where: { lessonId },
        data: {
          contentHash,
          embeddingModel,
          status: AiTutorIndexStatus.PROCESSING,
          errorMessage: `[Stale lock recovered after ${Math.round(lockAgeMs / 1000)}s]`,
          updatedAt: now
        }
      })
      return { acquired: true, wasStale: true, state: updated }
    }

    // Existing is COMPLETED or FAILED: safe to claim
    const updated = await client.aiTutorIndexState.update({
      where: { lessonId },
      data: {
        contentHash,
        embeddingModel,
        status: AiTutorIndexStatus.PROCESSING,
        errorMessage: null,
        updatedAt: now
      }
    })
    return { acquired: true, state: updated }
  }

  if (tx) {
    return run(tx)
  }
  return prisma.$transaction((client) => run(client))
}

/**
 * Releases an active claim back to FAILED with an error message upon pipeline exception.
 */
export async function markIndexingFailed(
  lessonId: string,
  errorMessage: string,
  tx?: PrismaTransactionClient
) {
  const client = tx ?? prisma
  return client.aiTutorIndexState.update({
    where: { lessonId },
    data: {
      status: AiTutorIndexStatus.FAILED,
      errorMessage: errorMessage.slice(0, 1000), // sanitize & bound length
      updatedAt: new Date()
    }
  })
}

// ==========================================
// 4. ATOMIC CHUNK PERSISTENCE & REINDEXING
// ==========================================

/**
 * Atomically persists new lesson chunks with 384-dimensional vector embeddings,
 * purges previous generation chunks, and updates the index state to COMPLETED.
 *
 * Guaranteed atomic via a single Prisma transaction:
 * 1. Insert new chunks using parameterized raw SQL with pgvector casting ($1::vector).
 * 2. Delete outdated chunks for this lesson where content_hash != contentHash.
 * 3. Update `ai_tutor_index_states` to COMPLETED with chunkCount and indexedAt timestamp.
 */
export async function replaceLessonChunksAndCompleteIndex(
  params: ReplaceLessonChunksParams,
  tx?: PrismaTransactionClient
) {
  const { lessonId, contentHash, embeddingModel, chunks, expectedClaimUpdatedAt } = params

  const run = async (client: PrismaTransactionClient) => {
    // 0. Section 16.B Safety Check: Verify claim has not been superseded/stolen by another worker
    if (expectedClaimUpdatedAt) {
      const current = await client.aiTutorIndexState.findUnique({
        where: { lessonId }
      })
      if (
        current &&
        current.status === AiTutorIndexStatus.PROCESSING &&
        Math.abs(current.updatedAt.getTime() - expectedClaimUpdatedAt.getTime()) > 1000
      ) {
        throw new Error(
          'Indexing claim was superseded by another worker (stale lock ownership check failed)'
        )
      }
    }

    // 1. Cleanly purge all existing chunks for this lesson within the atomic transaction
    await client.$executeRaw`
      DELETE FROM lesson_chunks
      WHERE lesson_id = ${lessonId}::uuid;
    `

    // 2. Insert each new chunk with vector embedding
    for (const chunk of chunks) {
      const chunkId = randomUUID()
      const vectorLiteral = `[${chunk.embedding.join(',')}]`

      await client.$executeRaw`
        INSERT INTO lesson_chunks (
          id, lesson_id, chunk_index, content, start_time, end_time,
          embedding, content_hash, embedding_model, created_at, updated_at
        ) VALUES (
          ${chunkId}::uuid,
          ${lessonId}::uuid,
          ${chunk.chunkIndex},
          ${chunk.content},
          ${chunk.startTime},
          ${chunk.endTime},
          ${vectorLiteral}::vector,
          ${contentHash},
          ${embeddingModel},
          NOW(),
          NOW()
        );
      `
    }

    // 3. Mark index state as COMPLETED
    const updatedState = await client.aiTutorIndexState.update({
      where: { lessonId },
      data: {
        status: AiTutorIndexStatus.COMPLETED,
        contentHash,
        embeddingModel,
        chunkCount: chunks.length,
        errorMessage: null,
        indexedAt: new Date(),
        updatedAt: new Date()
      }
    })

    return updatedState
  }

  if (tx) {
    return run(tx)
  }
  return prisma.$transaction((client) => run(client), {
    timeout: 30000 // 30s transaction timeout for DB write
  })
}

/**
 * Deletes all chunks and resets the index state for a lesson.
 */
export async function purgeLessonIndex(
  lessonId: string,
  tx?: PrismaTransactionClient
) {
  const run = async (client: PrismaTransactionClient) => {
    await client.$executeRaw`
      DELETE FROM lesson_chunks WHERE lesson_id = ${lessonId}::uuid;
    `
    await client.aiTutorIndexState.deleteMany({
      where: { lessonId }
    })
  }

  if (tx) {
    return run(tx)
  }
  return prisma.$transaction((client) => run(client))
}

// ==========================================
// 5. STEP 05 — SEMANTIC RETRIEVAL (PGVECTOR)
// ==========================================

export interface FindRelevantChunksParams {
  lessonId: string
  queryEmbedding: number[]
  topK?: number
  minSimilarity?: number
}

/**
 * Retrieves the Top-K most relevant lesson chunks for a given query vector
 * using PostgreSQL pgvector cosine distance operator (<=>).
 *
 * Scoped strictly to the requested lessonId.
 * Similarity is calculated as: 1.0 - (embedding <=> queryEmbedding).
 * Filters out chunks with similarity < minSimilarity.
 */
export async function findRelevantLessonChunks(
  params: FindRelevantChunksParams,
  tx?: PrismaTransactionClient
): Promise<RetrievedLessonChunk[]> {
  const { lessonId, queryEmbedding } = params
  const topK = Math.max(1, Math.min(20, params.topK ?? 5))
  const minSimilarity = Math.max(0.0, Math.min(1.0, params.minSimilarity ?? 0.35))

  if (!queryEmbedding || queryEmbedding.length !== 384) {
    throw new Error(`queryEmbedding must have exactly 384 dimensions, got ${queryEmbedding?.length}`)
  }

  for (let i = 0; i < queryEmbedding.length; i++) {
    if (!Number.isFinite(queryEmbedding[i])) {
      throw new Error(`queryEmbedding contains non-finite value at index ${i}: ${queryEmbedding[i]}`)
    }
  }

  const vectorLiteral = `[${queryEmbedding.join(',')}]`
  const client = tx ?? prisma

  const rawResults: Array<{
    id: string
    lesson_id: string
    chunk_index: number
    content: string
    start_time: number
    end_time: number
    similarity: number
  }> = await client.$queryRaw`
    SELECT 
      id,
      lesson_id,
      chunk_index,
      content,
      start_time,
      end_time,
      (1.0 - (embedding <=> ${vectorLiteral}::vector)) AS similarity
    FROM lesson_chunks
    WHERE lesson_id = ${lessonId}::uuid
      AND (1.0 - (embedding <=> ${vectorLiteral}::vector)) >= ${minSimilarity}
    ORDER BY embedding <=> ${vectorLiteral}::vector ASC
    LIMIT ${topK};
  `

  return rawResults.map((row) => ({
    id: row.id,
    lessonId: row.lesson_id,
    chunkIndex: Number(row.chunk_index),
    content: row.content,
    startTime: Number(row.start_time),
    endTime: Number(row.end_time),
    similarity: Math.max(-1.0, Math.min(1.0, Number(row.similarity)))
  }))
}

export interface IndexConsistencyResult {
  isReady: boolean
  isStale: boolean
  reason?: string
  state?: {
    id: string
    lessonId: string
    contentHash: string
    embeddingModel: string
    status: AiTutorIndexStatus
    chunkCount: number
    indexedAt: Date | null
  }
}

/**
 * Verifies that the stored completed index in PostgreSQL is strictly consistent
 * with the current lesson transcript content and configured embedding model.
 */
export async function verifyIndexConsistency(
  lessonId: string,
  currentTranscript: string,
  embeddingModel: string,
  maxTokensPerChunk = 150,
  tx?: PrismaTransactionClient
): Promise<IndexConsistencyResult> {
  const client = tx ?? prisma

  const state = await client.aiTutorIndexState.findUnique({
    where: { lessonId }
  })

  if (!state || state.status !== AiTutorIndexStatus.COMPLETED) {
    return {
      isReady: false,
      isStale: false,
      reason: !state
        ? 'No index state found for lesson'
        : `Index status is ${state.status}, not COMPLETED`
    }
  }

  // 1. Verify embedding model
  if (state.embeddingModel !== embeddingModel) {
    return {
      isReady: false,
      isStale: true,
      reason: `Embedding model mismatch: indexed with "${state.embeddingModel}", active is "${embeddingModel}"`,
      state
    }
  }

  // 2. Verify canonical transcript content hash
  const currentHash = computeTranscriptContentHash({
    transcript: currentTranscript,
    model: embeddingModel,
    maxTokensPerChunk
  })

  if (state.contentHash !== currentHash) {
    return {
      isReady: false,
      isStale: true,
      reason: 'Transcript content has been modified since last indexing',
      state
    }
  }

  // 3. Verify chunks in database match recorded count
  const actualChunks = await client.lessonChunk.count({
    where: {
      lessonId,
      contentHash: state.contentHash
    }
  })

  if (actualChunks === 0 || actualChunks !== state.chunkCount) {
    return {
      isReady: false,
      isStale: true,
      reason: `Chunk count inconsistency: recorded ${state.chunkCount}, found ${actualChunks}`,
      state
    }
  }

  return {
    isReady: true,
    isStale: false,
    state
  }
}

// ==========================================
// 6. STEP 06 — STUDENT CONVERSATIONS & CHAT
// ==========================================

export interface LessonWithCourseAccess {
  id: string
  title: string
  courseId: string
  isDemo: boolean
  course: {
    id: string
    authorId: string
    price: number | Prisma.Decimal
    title: string
  }
}

export async function findLessonWithCourseAccess(
  lessonId: string,
  tx?: PrismaTransactionClient
): Promise<LessonWithCourseAccess | null> {
  const client = tx ?? prisma
  return client.lesson.findUnique({
    where: { id: lessonId },
    select: {
      id: true,
      title: true,
      courseId: true,
      isDemo: true,
      course: {
        select: {
          id: true,
          authorId: true,
          price: true,
          title: true
        }
      }
    }
  })
}

export async function createAiTutorSession(
  params: { userId: string; lessonId: string; title?: string },
  tx?: PrismaTransactionClient
) {
  const client = tx ?? prisma
  return client.aiTutorSession.create({
    data: {
      userId: params.userId,
      lessonId: params.lessonId,
      title: params.title?.trim() || 'Cuộc trò chuyện mới',
      isActive: true
    }
  })
}

export async function findAiTutorSessionById(
  sessionId: string,
  userId?: string,
  tx?: PrismaTransactionClient
) {
  const client = tx ?? prisma
  return client.aiTutorSession.findFirst({
    where: {
      id: sessionId,
      ...(userId ? { userId } : {})
    },
    include: {
      _count: {
        select: { messages: true }
      }
    }
  })
}

export async function findAiTutorSessionsByLesson(
  params: {
    userId: string
    lessonId: string
    page?: number
    limit?: number
    status?: 'active' | 'archived' | 'all'
    includeArchived?: boolean
  },
  tx?: PrismaTransactionClient
) {
  const client = tx ?? prisma
  const page = Math.max(1, params.page ?? 1)
  const limit = Math.max(1, Math.min(50, params.limit ?? 20))
  const skip = (page - 1) * limit

  let activeCondition: boolean | undefined = undefined
  if (params.status === 'active') {
    activeCondition = true
  } else if (params.status === 'archived') {
    activeCondition = false
  } else if (params.status === 'all') {
    activeCondition = undefined
  } else if (params.includeArchived) {
    activeCondition = undefined
  } else {
    activeCondition = true
  }

  const where: Prisma.AiTutorSessionWhereInput = {
    userId: params.userId,
    lessonId: params.lessonId,
    ...(activeCondition !== undefined ? { isActive: activeCondition } : {})
  }

  const [total, sessions] = await Promise.all([
    client.aiTutorSession.count({ where }),
    client.aiTutorSession.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      skip,
      take: limit,
      include: {
        _count: {
          select: { messages: true }
        }
      }
    })
  ])

  return {
    sessions,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit)
  }
}

export async function findAiTutorMessagesBySession(
  params: {
    sessionId: string
    page?: number
    limit?: number
  },
  tx?: PrismaTransactionClient
) {
  const client = tx ?? prisma
  const page = Math.max(1, params.page ?? 1)
  const limit = Math.max(1, Math.min(100, params.limit ?? 30))
  const skip = (page - 1) * limit

  const where = { sessionId: params.sessionId }

  const [total, messages] = await Promise.all([
    client.aiTutorMessage.count({ where }),
    client.aiTutorMessage.findMany({
      where,
      orderBy: [
        { createdAt: 'asc' },
        { id: 'asc' }
      ],
      skip,
      take: limit
    })
  ])

  return {
    messages,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit)
  }
}

/**
 * Retrieves the N most recent messages in a session in chronological order (oldest to newest).
 */
export async function findRecentAiTutorMessages(
  sessionId: string,
  limit = 6,
  tx?: PrismaTransactionClient
) {
  const client = tx ?? prisma
  const take = Math.max(1, Math.min(20, limit))

  const messages = await client.aiTutorMessage.findMany({
    where: { sessionId },
    orderBy: [
      { createdAt: 'desc' },
      { id: 'desc' }
    ],
    take
  })

  // Reverse back to chronological order (asc)
  return messages.reverse()
}

export async function createAiTutorMessage(
  params: {
    sessionId: string
    role: AiTutorMessageRole
    content: string
    citations?: any
    promptTokens?: number | null
    completionTokens?: number | null
  },
  tx?: PrismaTransactionClient
) {
  const client = tx ?? prisma
  return client.aiTutorMessage.create({
    data: {
      sessionId: params.sessionId,
      role: params.role,
      content: params.content,
      citations: params.citations ?? [],
      promptTokens: params.promptTokens ?? null,
      completionTokens: params.completionTokens ?? null
    }
  })
}

export async function updateAiTutorSession(
  params: {
    sessionId: string
    userId: string
    data: { title?: string; isActive?: boolean }
  },
  tx?: PrismaTransactionClient
) {
  const client = tx ?? prisma
  return client.aiTutorSession.update({
    where: {
      id: params.sessionId,
      userId: params.userId
    },
    data: {
      ...(params.data.title !== undefined ? { title: params.data.title.trim() } : {}),
      ...(params.data.isActive !== undefined ? { isActive: params.data.isActive } : {}),
      updatedAt: new Date()
    }
  })
}

export async function touchAiTutorSessionTimestamp(
  sessionId: string,
  newTitle?: string,
  tx?: PrismaTransactionClient
) {
  const client = tx ?? prisma
  return client.aiTutorSession.update({
    where: { id: sessionId },
    data: {
      updatedAt: new Date(),
      ...(newTitle ? { title: newTitle } : {})
    }
  })
}

export async function softDeleteAiTutorSession(
  sessionId: string,
  userId: string,
  tx?: PrismaTransactionClient
) {
  const client = tx ?? prisma
  return client.aiTutorSession.update({
    where: {
      id: sessionId,
      userId
    },
    data: {
      isActive: false,
      updatedAt: new Date()
    }
  })
}

export async function deleteAiTutorSession(
  sessionId: string,
  userId: string,
  tx?: PrismaTransactionClient
) {
  const client = tx ?? prisma
  return client.aiTutorSession.delete({
    where: {
      id: sessionId,
      userId
    }
  })
}

