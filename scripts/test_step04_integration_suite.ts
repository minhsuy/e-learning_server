import assert from 'assert'
import { randomUUID } from 'crypto'
import { prisma } from '~/config/prisma'
import {
  findAiTutorIndexState,
  countLessonChunks,
  acquireIndexingClaim,
  purgeLessonIndex
} from '~/repositories/aiTutor.repository'
import {
  indexLessonTranscriptService,
  getLessonIndexStatusService,
  LessonNotFoundError,
  MissingTranscriptError,
  IndexingConflictError,
  IndexingSourceModifiedError
} from '~/services/aiTutorIndexing.service'
import { aiTutorClient } from '~/services/aiTutorClient.service'
import { computeTranscriptContentHash } from '~/utils/aiTutorHash'
import { getAiTutorConfig } from '~/config/aiTutor.config'

/**
 * TMDEMY — AI TUTOR STEP 04: INTEGRATION TEST SUITE
 *
 * Validates the full indexing pipeline against PostgreSQL (with pgvector):
 * - Vector persistence & cosine distance retrieval
 * - Idempotency & skip semantics
 * - Reindexing upon transcript changes
 * - Concurrency protection & 409 conflict handling
 * - Stale lock recovery
 * - Optimistic concurrency protection
 * - Safe state cleanup
 */

let totalPassed = 0
let totalFailed = 0

function pass(name: string, detail?: string) {
  totalPassed++
  console.log(`  ✅ [PASS] ${name}${detail ? ` (${detail})` : ''}`)
}

function fail(name: string, error: any) {
  totalFailed++
  console.error(`  ❌ [FAIL] ${name}:`, error?.message || error)
}

// Deterministic mock embedding generator for integration tests without requiring live Python service
function generateMockEmbedding(seed: number): number[] {
  return Array.from({ length: 384 }, (_, i) => {
    const val = Math.sin(seed + i * 0.1)
    return Number(val.toFixed(6))
  })
}

async function runIntegrationTests() {
  console.log('====================================================================')
  console.log('🚀 TMDEMY — AI TUTOR STEP 04: INTEGRATION TEST SUITE')
  console.log('====================================================================\n')

  // Find a sample course, chapter, and author to anchor our disposable test lesson
  const sampleCourse = await prisma.course.findFirst({ select: { id: true, authorId: true } })
  const sampleChapter = await prisma.chapter.findFirst({ select: { id: true, courseId: true } })

  if (!sampleCourse || !sampleChapter) {
    console.error('❌ Cannot run integration tests: No existing course/chapter found in database.')
    process.exit(1)
  }

  const testLessonId = randomUUID()
  const initialTranscript = `
# Bài học React Hooks
## Transcript theo mốc thời gian
**[00:00:00.00 → 00:00:30.00]**
Chào các bạn, hôm nay chúng ta sẽ tìm hiểu về useEffect trong React.
**[00:00:30.00 → 00:01:00.00]**
Cleanup function rất quan trọng khi làm việc với timer và event listeners.
## Toàn bộ nội dung lời giảng
Chào các bạn, hôm nay chúng ta sẽ tìm hiểu về useEffect trong React...
`.trim()

  console.log(`ℹ️ Initializing test lesson: ${testLessonId}`)
  await prisma.lesson.create({
    data: {
      id: testLessonId,
      title: 'Bài học kiểm thử AI Tutor Step 04',
      slug: `bai-hoc-kiem-thu-ai-tutor-${Date.now()}`,
      courseId: sampleCourse.id,
      chapterId: sampleChapter.id,
      authorId: sampleCourse.authorId,
      transcriptRefined: initialTranscript,
      order: 999
    }
  })

  // Mock aiTutorClient.indexTranscript during integration tests to test Node.js & PostgreSQL pipeline
  const originalIndexTranscript = aiTutorClient.indexTranscript.bind(aiTutorClient)

  let mockCallCount = 0
  aiTutorClient.indexTranscript = async (params) => {
    mockCallCount++
    const isV2 = params.transcriptMarkdown.includes('V2')
    return {
      success: true,
      lessonId: params.lessonId,
      chunkCount: 2,
      chunks: [
        {
          chunkIndex: 0,
          content: isV2 ? 'V2: Đoạn 1 về React useEffect' : 'Đoạn 1 về React useEffect',
          startTime: 0.0,
          endTime: 30.0,
          embedding: generateMockEmbedding(1)
        },
        {
          chunkIndex: 1,
          content: isV2 ? 'V2: Đoạn 2 về cleanup function' : 'Đoạn 2 về cleanup function',
          startTime: 30.0,
          endTime: 60.0,
          embedding: generateMockEmbedding(2)
        }
      ]
    }
  }

  try {
    // ------------------------------------------------------------------
    // SCENARIO 1: Successful Initial Indexing & Vector Storage
    // ------------------------------------------------------------------
    console.log('📦 SCENARIO 1: Initial Transcript Indexing & pgvector Persistence')
    const result1 = await indexLessonTranscriptService({ lessonId: testLessonId })

    assert.strictEqual(result1.status, 'INDEXED')
    assert.strictEqual(result1.chunkCount, 2)
    assert.strictEqual(result1.lessonId, testLessonId)
    pass('indexLessonTranscriptService returns INDEXED status with 2 chunks')

    // Verify PostgreSQL records
    const state1 = await findAiTutorIndexState(testLessonId)
    assert.ok(state1, 'AiTutorIndexState must exist')
    assert.strictEqual(state1.status, 'COMPLETED')
    assert.strictEqual(state1.chunkCount, 2)
    assert.strictEqual(state1.errorMessage, null)
    pass('AiTutorIndexState record created with COMPLETED status in PostgreSQL')

    const dbChunkCount = await countLessonChunks(testLessonId, result1.contentHash)
    assert.strictEqual(dbChunkCount, 2)
    pass('lesson_chunks table contains exactly 2 chunks for test lesson')

    // Test Cosine Similarity Query on the inserted vector
    const queryVector = generateMockEmbedding(1)
    const vectorLiteral = `[${queryVector.join(',')}]`
    const simResults: any[] = await prisma.$queryRaw`
      SELECT id, chunk_index, content, 
             1 - (embedding <=> ${vectorLiteral}::vector) AS cosine_similarity
      FROM lesson_chunks
      WHERE lesson_id = ${testLessonId}::uuid
      ORDER BY embedding <=> ${vectorLiteral}::vector ASC
      LIMIT 1;
    `
    assert.ok(simResults.length > 0, 'Vector search must return matching chunk')
    assert.strictEqual(simResults[0].chunk_index, 0)
    assert.ok(Math.abs(simResults[0].cosine_similarity - 1.0) < 0.001, 'Cosine similarity must equal ~1.0 for exact vector')
    pass('Cosine similarity query (<=> operator) verified against stored vector(384)')

    // ------------------------------------------------------------------
    // SCENARIO 2: Idempotent Execution (Second Call)
    // ------------------------------------------------------------------
    console.log('\n📦 SCENARIO 2: Idempotent Skip on Unchanged Transcript')
    const initialMockCount = mockCallCount
    const result2 = await indexLessonTranscriptService({ lessonId: testLessonId })

    assert.strictEqual(result2.status, 'SKIPPED_IDEMPOTENT')
    assert.strictEqual(result2.chunkCount, 2)
    assert.strictEqual(mockCallCount, initialMockCount, 'FastAPI client must NOT be called when idempotent skip occurs')
    pass('Unchanged transcript returns SKIPPED_IDEMPOTENT without calling embedding API')

    // ------------------------------------------------------------------
    // SCENARIO 3: Reindexing upon Transcript Mutation
    // ------------------------------------------------------------------
    console.log('\n📦 SCENARIO 3: Reindexing upon Transcript Mutation')
    const updatedTranscript = `${initialTranscript}\n**[01:00:00.00 → 01:30:00.00]**\nV2: Bổ sung kiến thức nâng cao.`

    await prisma.lesson.update({
      where: { id: testLessonId },
      data: { transcriptRefined: updatedTranscript }
    })

    const result3 = await indexLessonTranscriptService({ lessonId: testLessonId })
    assert.strictEqual(result3.status, 'REINDEXED')
    assert.notStrictEqual(result3.contentHash, result1.contentHash, 'Content hash must change after transcript edit')
    pass('Mutated transcript triggers REINDEXED with new SHA-256 content hash')

    // Verify old chunks purged and new chunks persisted
    const oldChunksCount = await countLessonChunks(testLessonId, result1.contentHash)
    const newChunksCount = await countLessonChunks(testLessonId, result3.contentHash)
    assert.strictEqual(oldChunksCount, 0, 'Old generation chunks must be purged')
    assert.strictEqual(newChunksCount, 2, 'New generation chunks must be active')
    pass('Outdated chunks atomically purged and replaced with new revision chunks')

    // ------------------------------------------------------------------
    // SCENARIO 4: Concurrency Protection & 409 Conflict
    // ------------------------------------------------------------------
    console.log('\n📦 SCENARIO 4: Concurrency Protection (Parallel Processing)')

    // Manually simulate an active PROCESSING lock
    await prisma.aiTutorIndexState.update({
      where: { lessonId: testLessonId },
      data: {
        status: 'PROCESSING',
        updatedAt: new Date() // fresh lock
      }
    })

    let conflictThrown = false
    try {
      await indexLessonTranscriptService({ lessonId: testLessonId })
    } catch (err) {
      if (err instanceof IndexingConflictError) {
        conflictThrown = true
      }
    }
    assert.strictEqual(conflictThrown, true, 'Concurrent indexing must throw IndexingConflictError (409)')
    pass('Active PROCESSING lock prevents simultaneous duplicate indexing (409 Conflict)')

    // ------------------------------------------------------------------
    // SCENARIO 5: Stale Lock Recovery
    // ------------------------------------------------------------------
    console.log('\n📦 SCENARIO 5: Stale Lock Recovery (Crashed Worker)')

    // Simulate an abandoned lock from 10 minutes ago
    const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000)
    await prisma.aiTutorIndexState.update({
      where: { lessonId: testLessonId },
      data: {
        status: 'PROCESSING',
        updatedAt: tenMinutesAgo
      }
    })

    const claim = await acquireIndexingClaim(testLessonId, 'test-hash', 'test-model', 300000)
    assert.strictEqual(claim.acquired, true)
    assert.strictEqual(claim.wasStale, true)
    pass('Stale PROCESSING lock (>5 mins old) is safely reclaimed and marked wasStale=true')

    // Reset status back to COMPLETED so next scenario can acquire claim
    await prisma.aiTutorIndexState.update({
      where: { lessonId: testLessonId },
      data: { status: 'COMPLETED' }
    })

    // ------------------------------------------------------------------
    // SCENARIO 6: Optimistic Concurrency Protection (Transcript Mutated during Inference)
    // ------------------------------------------------------------------
    console.log('\n📦 SCENARIO 6: Optimistic Concurrency Protection')

    // Setup client to mutate the lesson while inference is running
    aiTutorClient.indexTranscript = async (params) => {
      // Simulate concurrent teacher edit in another thread
      await prisma.lesson.update({
        where: { id: testLessonId },
        data: { transcriptRefined: 'Nội dung bị sửa đổi giữa chừng bởi giáo viên.' }
      })
      return {
        success: true,
        lessonId: params.lessonId,
        chunkCount: 1,
        chunks: [
          {
            chunkIndex: 0,
            content: 'Stale chunk',
            startTime: 0.0,
            endTime: 10.0,
            embedding: generateMockEmbedding(99)
          }
        ]
      }
    }

    let mutationDetected = false
    try {
      await indexLessonTranscriptService({ lessonId: testLessonId, force: true })
    } catch (err) {
      if (err instanceof IndexingSourceModifiedError) {
        mutationDetected = true
      }
    }
    assert.strictEqual(mutationDetected, true, 'In-flight transcript mutation must abort commit')
    pass('Optimistic concurrency check prevents committing stale embeddings if transcript mutated')

    // ------------------------------------------------------------------
    // SCENARIO 7: Missing Transcript & Missing Lesson Validation
    // ------------------------------------------------------------------
    console.log('\n📦 SCENARIO 7: Validation Boundaries (Missing Transcript / Lesson)')

    // Empty transcript
    await prisma.lesson.update({
      where: { id: testLessonId },
      data: { transcriptRefined: '   ' }
    })

    let missingTranscriptThrown = false
    try {
      await indexLessonTranscriptService({ lessonId: testLessonId })
    } catch (err) {
      if (err instanceof MissingTranscriptError) {
        missingTranscriptThrown = true
      }
    }
    assert.strictEqual(missingTranscriptThrown, true)
    pass('Empty/whitespace transcript throws MissingTranscriptError (400)')

    // Non-existent lesson
    let notFoundThrown = false
    try {
      await indexLessonTranscriptService({ lessonId: randomUUID() })
    } catch (err) {
      if (err instanceof LessonNotFoundError) {
        notFoundThrown = true
      }
    }
    assert.strictEqual(notFoundThrown, true)
    pass('Non-existent lesson throws LessonNotFoundError (404)')

    // ------------------------------------------------------------------
    // SCENARIO 8: Index Status Service
    // ------------------------------------------------------------------
    console.log('\n📦 SCENARIO 8: Index Status Service (Observability)')
    const statusDto = await getLessonIndexStatusService(testLessonId)
    assert.strictEqual(statusDto.lessonId, testLessonId)
    assert.ok('isIndexed' in statusDto)
    assert.ok('chunkCount' in statusDto)
    pass('getLessonIndexStatusService returns comprehensive status DTO')

  } finally {
    // ------------------------------------------------------------------
    // CLEANUP: Clean up disposable test fixtures
    // ------------------------------------------------------------------
    console.log('\n🧹 Cleaning up test fixtures from development database...')
    aiTutorClient.indexTranscript = originalIndexTranscript

    await purgeLessonIndex(testLessonId).catch(() => {})
    await prisma.lesson.delete({ where: { id: testLessonId } }).catch(() => {})
    pass('Test lesson and associated index records cleaned up completely')
  }

  console.log(`\n====================================================================`)
  console.log(`📊 INTEGRATION TEST RESULTS: ${totalPassed} PASSED, ${totalFailed} FAILED`)
  console.log(`====================================================================`)

  if (totalFailed > 0) {
    process.exit(1)
  }
}

runIntegrationTests().catch((err) => {
  console.error('Fatal integration test runner error:', err)
  process.exit(1)
})
