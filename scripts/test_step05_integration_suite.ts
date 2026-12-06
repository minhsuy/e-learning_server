import { randomUUID } from 'crypto'
import assert from 'assert'
import { prisma } from '../src/config/prisma'
import { AiTutorIndexStatus } from '@prisma/client'
import {
  findRelevantLessonChunks,
  verifyIndexConsistency,
  replaceLessonChunksAndCompleteIndex,
  acquireIndexingClaim
} from '../src/repositories/aiTutor.repository'
import {
  answerLessonQuestionService,
  RagValidationError,
  RagLessonNotFoundError
} from '../src/services/aiTutorRag.service'
import { computeTranscriptContentHash } from '../src/utils/aiTutorHash'
import { aiTutorClient } from '../src/services/aiTutorClient.service'

/**
 * Creates a normalized 384-dimensional unit vector with energy focused at targetIndex.
 */
function createNormalizedTestVector(targetIndex: number, dimensions = 384): number[] {
  const vec = new Array(dimensions).fill(0.01)
  vec[targetIndex] = 1.0

  // Calculate L2 norm
  const norm = Math.sqrt(vec.reduce((sum, v) => sum + v * v, 0))
  return vec.map((v) => Number((v / norm).toFixed(6)))
}

async function runStep05IntegrationSuite() {
  console.log('====================================================================')
  console.log('🚀 TMDEMY — AI TUTOR STEP 05: INTEGRATION TEST SUITE')
  console.log('====================================================================\n')

  let passed = 0
  let failed = 0

  async function test(description: string, fn: () => Promise<void>) {
    try {
      await fn()
      console.log(`  ✅ [PASS] ${description}`)
      passed++
    } catch (err: any) {
      console.error(`  ❌ [FAIL] ${description}:`, err.message)
      failed++
    }
  }

  const testSuffix = randomUUID().substring(0, 8)
  let testUserId: string | null = null
  let testCategoryId: string | null = null
  let testCourseId: string | null = null
  let testChapterId: string | null = null
  let testLessonId1: string | null = null
  let testLessonId2: string | null = null

  const modelName = 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2'
  const sampleTranscript = `# Bài giảng: Kiến trúc Vector Database và AI Tutor TMdemy

**[00:00:00.00 → 00:00:45.00]**
Chào mừng các bạn đến với hệ thống AI Tutor của TMdemy. Chúng ta sẽ tìm hiểu cách tích hợp Sentence Transformers với PostgreSQL pgvector để xây dựng hệ thống hỏi đáp thông minh dựa trên nội dung bài giảng video.

**[00:00:45.00 → 00:01:30.00]**
Mô hình embedding all-MiniLM-L6-v2 ánh xạ văn bản thành vector 384 chiều trong không gian đặc trưng. Mỗi vector sau khi trích xuất sẽ được chuẩn hóa L2, giúp cho tích vô hướng tương đương trực tiếp với độ tương đồng Cosine.

**[00:01:30.00 → 00:02:15.00]**
Khi người học đặt câu hỏi, hệ thống sẽ chuyển câu hỏi thành query embedding và thực hiện truy vấn khoảng cách Cosine trên bảng lesson_chunks sử dụng toán tử <=> trong pgvector, từ đó trích xuất các đoạn video có nội dung liên quan nhất kèm mốc thời gian chính xác.
`

  try {
    // Setup test fixtures in PostgreSQL
    console.log('ℹ️ Setting up test course, lessons, and vector chunks in PostgreSQL...')
    const user = await prisma.user.create({
      data: {
        username: `rag_tester_${testSuffix}`,
        email: `rag_${testSuffix}@tmdemy.edu.vn`,
        password: 'hashed_password_rag',
        role: 'USER'
      }
    })
    testUserId = user.id

    const category = await prisma.category.create({
      data: {
        name: `RAG Category ${testSuffix}`,
        slug: `rag-cat-${testSuffix}`
      }
    })
    testCategoryId = category.id

    const course = await prisma.course.create({
      data: {
        title: `RAG Course ${testSuffix}`,
        slug: `rag-course-${testSuffix}`,
        price: 150000,
        authorId: user.id,
        categoryId: category.id
      }
    })
    testCourseId = course.id

    const chapter = await prisma.chapter.create({
      data: {
        title: `RAG Chapter ${testSuffix}`,
        courseId: course.id,
        order: 1
      }
    })
    testChapterId = chapter.id

    const lesson1 = await prisma.lesson.create({
      data: {
        title: `Lesson 1: Vector Search ${testSuffix}`,
        slug: `lesson-1-vec-${testSuffix}`,
        courseId: course.id,
        chapterId: chapter.id,
        authorId: user.id,
        transcriptRefined: sampleTranscript,
        transcript: sampleTranscript,
        order: 1
      }
    })
    testLessonId1 = lesson1.id

    const lesson2 = await prisma.lesson.create({
      data: {
        title: `Lesson 2: Unrelated Topic ${testSuffix}`,
        slug: `lesson-2-unrelated-${testSuffix}`,
        courseId: course.id,
        chapterId: chapter.id,
        authorId: user.id,
        transcriptRefined: '# Khóa học Nấu ăn\n\n**[00:00:00.00 → 00:01:00.00]**\nHướng dẫn nướng bánh pizza ngon.',
        order: 2
      }
    })
    testLessonId2 = lesson2.id

    // Create 3 chunks for Lesson 1 with distinct test vectors
    const vec0 = createNormalizedTestVector(0)
    const vec1 = createNormalizedTestVector(10)
    const vec2 = createNormalizedTestVector(20)

    const contentHash1 = computeTranscriptContentHash({
      transcript: sampleTranscript,
      model: modelName,
      maxTokensPerChunk: 150
    })

    const chunk1Id = randomUUID()
    const chunk2Id = randomUUID()
    const chunk3Id = randomUUID()

    await prisma.$executeRaw`
      INSERT INTO lesson_chunks (
        id, lesson_id, chunk_index, content, start_time, end_time,
        embedding, content_hash, embedding_model, created_at, updated_at
      ) VALUES 
      (
        ${chunk1Id}::uuid, ${testLessonId1}::uuid, 0,
        'Chào mừng các bạn đến với hệ thống AI Tutor của TMdemy và pgvector.',
        0.0, 45.0, ${`[${vec0.join(',')}]`}::vector,
        ${contentHash1}, ${modelName}, NOW(), NOW()
      ),
      (
        ${chunk2Id}::uuid, ${testLessonId1}::uuid, 1,
        'Mô hình all-MiniLM-L6-v2 sinh vector 384 chiều chuẩn hóa L2.',
        45.0, 90.0, ${`[${vec1.join(',')}]`}::vector,
        ${contentHash1}, ${modelName}, NOW(), NOW()
      ),
      (
        ${chunk3Id}::uuid, ${testLessonId1}::uuid, 2,
        'Truy vấn cosine distance <=> trên bảng lesson_chunks.',
        90.0, 135.0, ${`[${vec2.join(',')}]`}::vector,
        ${contentHash1}, ${modelName}, NOW(), NOW()
      );
    `

    // Create a chunk in Lesson 2 with vec0 (to test lesson isolation)
    const chunkLesson2Id = randomUUID()
    await prisma.$executeRaw`
      INSERT INTO lesson_chunks (
        id, lesson_id, chunk_index, content, start_time, end_time,
        embedding, content_hash, embedding_model, created_at, updated_at
      ) VALUES (
        ${chunkLesson2Id}::uuid, ${testLessonId2}::uuid, 0,
        'Nướng bánh pizza nhiệt độ 250 độ C.',
        0.0, 60.0, ${`[${vec0.join(',')}]`}::vector,
        'hash-lesson-2', ${modelName}, NOW(), NOW()
      );
    `

    // Create completed index state for Lesson 1
    await prisma.aiTutorIndexState.create({
      data: {
        lessonId: testLessonId1,
        status: AiTutorIndexStatus.COMPLETED,
        contentHash: contentHash1,
        embeddingModel: modelName,
        chunkCount: 3,
        indexedAt: new Date()
      }
    })

    // ==========================================
    // SCENARIO 1: pgvector Cosine Retrieval
    // ==========================================
    console.log('\n📦 SCENARIO 1: PostgreSQL pgvector Cosine Similarity Retrieval')

    await test('Retrieves chunks for Lesson 1 ordered by cosine similarity (<=>)', async () => {
      const results = await findRelevantLessonChunks({
        lessonId: testLessonId1!,
        queryEmbedding: vec0,
        topK: 5,
        minSimilarity: 0.0
      })

      assert.strictEqual(results.length, 3, 'Should retrieve all 3 chunks')
      assert.strictEqual(results[0].chunkIndex, 0, 'Chunk 0 must be top rank (identical vector)')
      assert.ok(results[0].similarity > 0.999, 'Similarity to self must be ~1.0')
      assert.ok(results[0].similarity >= results[1].similarity, 'Descending similarity order')
      assert.ok(results[1].similarity >= results[2].similarity, 'Descending similarity order')
    })

    await test('topK parameter strictly bounds number of returned chunks', async () => {
      const results = await findRelevantLessonChunks({
        lessonId: testLessonId1!,
        queryEmbedding: vec0,
        topK: 2,
        minSimilarity: 0.0
      })

      assert.strictEqual(results.length, 2, 'Must return exactly 2 chunks when topK=2')
      assert.strictEqual(results[0].chunkIndex, 0)
    })

    await test('minSimilarity filters out chunks below similarity threshold', async () => {
      // vec1 has low similarity to vec0
      const results = await findRelevantLessonChunks({
        lessonId: testLessonId1!,
        queryEmbedding: vec0,
        topK: 5,
        minSimilarity: 0.95 // High threshold
      })

      assert.strictEqual(results.length, 1, 'Only Chunk 0 matches >= 0.95 similarity')
      assert.strictEqual(results[0].chunkIndex, 0)
    })

    await test('Strict lesson scoping: Never retrieves chunks from unrelated lessons', async () => {
      // Query Lesson 1 with vec0 (which also exists in Lesson 2)
      const results = await findRelevantLessonChunks({
        lessonId: testLessonId1!,
        queryEmbedding: vec0,
        topK: 10,
        minSimilarity: 0.0
      })

      const hasLesson2Chunk = results.some((c) => c.lessonId === testLessonId2 || c.id === chunkLesson2Id)
      assert.strictEqual(hasLesson2Chunk, false, 'Lesson 2 chunk must NEVER appear in Lesson 1 search')
    })

    // ==========================================
    // SCENARIO 2: Index Consistency Verification
    // ==========================================
    console.log('\n📦 SCENARIO 2: Stored Index Consistency Verification')

    await test('verifyIndexConsistency returns isReady=true when transcript and model match', async () => {
      const check = await verifyIndexConsistency(
        testLessonId1!,
        sampleTranscript,
        modelName,
        150
      )
      assert.strictEqual(check.isReady, true)
      assert.strictEqual(check.isStale, false)
      assert.ok(check.state)
    })

    await test('verifyIndexConsistency returns isStale=true when transcript content is modified', async () => {
      const modifiedTranscript = sampleTranscript + '\n\n**[00:02:15.00 → 00:03:00.00]**\nNội dung mới bổ sung.'
      const check = await verifyIndexConsistency(
        testLessonId1!,
        modifiedTranscript,
        modelName,
        150
      )
      assert.strictEqual(check.isReady, false)
      assert.strictEqual(check.isStale, true)
      assert.ok(check.reason?.includes('modified'))
    })

    await test('verifyIndexConsistency returns isStale=true on embedding model mismatch', async () => {
      const check = await verifyIndexConsistency(
        testLessonId1!,
        sampleTranscript,
        'sentence-transformers/all-mpnet-base-v2', // Different model
        150
      )
      assert.strictEqual(check.isReady, false)
      assert.strictEqual(check.isStale, true)
      assert.ok(check.reason?.includes('model mismatch'))
    })

    await test('verifyIndexConsistency returns isReady=false for unindexed lesson', async () => {
      const check = await verifyIndexConsistency(
        testLessonId2!,
        'some transcript',
        modelName,
        150
      )
      assert.strictEqual(check.isReady, false)
      assert.strictEqual(check.isStale, false)
      assert.ok(check.reason?.includes('No index state found'))
    })

    // ==========================================
    // SCENARIO 3: Section 16.B Stale Lock Fencing Token Protection
    // ==========================================
    console.log('\n📦 SCENARIO 3: Section 16.B Stale Lock Ownership & Fencing Protection')

    await test('replaceLessonChunksAndCompleteIndex rejects commit if claim timestamp was superseded', async () => {
      // 1. Worker A acquires claim at T0
      const claimA = await acquireIndexingClaim(testLessonId1!, 'new-hash', modelName, 300000)
      assert.strictEqual(claimA.acquired, true)
      const claimATimestamp = claimA.state.updatedAt

      // 2. Simulate Worker B stealing/recovering the lock at a later timestamp (T1)
      await new Promise((resolve) => setTimeout(resolve, 50))
      const stolenTimestamp = new Date(Date.now() + 5000)
      await prisma.aiTutorIndexState.update({
        where: { lessonId: testLessonId1! },
        data: {
          updatedAt: stolenTimestamp
        }
      })

      // 3. Worker A tries to complete indexing with its old claim timestamp
      let threw = false
      try {
        await replaceLessonChunksAndCompleteIndex({
          lessonId: testLessonId1!,
          contentHash: 'new-hash',
          embeddingModel: modelName,
          chunks: [],
          expectedClaimUpdatedAt: claimATimestamp
        })
      } catch (err: any) {
        threw = true
        assert.ok(err.message.includes('superseded') || err.message.includes('stale lock ownership'))
      }
      assert.strictEqual(threw, true, 'Worker A commit must be rejected because its claim was stolen')

      // Restore COMPLETED state for subsequent tests
      await prisma.aiTutorIndexState.update({
        where: { lessonId: testLessonId1! },
        data: {
          status: AiTutorIndexStatus.COMPLETED,
          contentHash: contentHash1,
          chunkCount: 3,
          updatedAt: new Date()
        }
      })
    })

    // ==========================================
    // SCENARIO 4: Full RAG Orchestration (Mocked Gemini)
    // ==========================================
    console.log('\n📦 SCENARIO 4: Full RAG Orchestration Service')

    // Mock the query embedding generation for deterministic testing
    const originalGenerateEmbeddings = aiTutorClient.generateTextEmbeddings.bind(aiTutorClient)
    aiTutorClient.generateTextEmbeddings = async (req) => {
      const q = req.texts[0].toLowerCase()
      if (q.includes('pgvector') || q.includes('vector')) {
        return {
          success: true,
          model: modelName,
          dimensions: 384 as const,
          embeddings: [vec0]
        }
      }
      // Unrelated question vector (orthogonal)
      return {
        success: true,
        model: modelName,
        dimensions: 384 as const,
        embeddings: [createNormalizedTestVector(200)]
      }
    }

    try {
      await test('answerLessonQuestionService returns ANSWERED with valid citations for relevant question', async () => {
        const mockGeminiResponse = `Chào bạn, theo bài giảng thì pgvector là tiện ích mở rộng giúp lưu trữ và truy vấn vector tương đồng trên PostgreSQL [CHUNK:${chunk1Id}].`

        const result = await answerLessonQuestionService({
          lessonId: testLessonId1!,
          question: 'pgvector là gì và hoạt động ra sao?',
          topK: 3,
          minSimilarity: 0.35,
          mockGeminiResponse
        })

        assert.strictEqual(result.status, 'ANSWERED')
        assert.strictEqual(result.lessonId, testLessonId1)
        assert.ok(result.answer.includes('tiện ích mở rộng'))
        assert.strictEqual(result.answer.includes('[CHUNK:'), false, 'Clean answer must not contain raw chunk tag')
        assert.strictEqual(result.citations.length, 1)
        assert.strictEqual(result.citations[0].chunkId, chunk1Id)
        assert.strictEqual(result.citations[0].startTimeFormatted, '00:00')
        assert.strictEqual(result.citations[0].endTimeFormatted, '00:45')
        assert.ok(result.retrieval.retrievedChunkCount >= 1)
      })

      await test('answerLessonQuestionService short-circuits with INSUFFICIENT_CONTEXT when no chunks match', async () => {
        let geminiCalled = false
        const result = await answerLessonQuestionService({
          lessonId: testLessonId1!,
          question: 'Làm thế nào để nấu bún bò Huế thơm ngon?',
          topK: 3,
          minSimilarity: 0.85, // Vector 200 has ~0.0 similarity to chunks
          mockGeminiResponse: 'Gemini should never be called!'
        })

        assert.strictEqual(result.status, 'INSUFFICIENT_CONTEXT')
        assert.strictEqual(result.citations.length, 0)
        assert.ok(result.answer.includes('không đề cập') || result.answer.includes('không có đủ thông tin'))
        assert.strictEqual(result.retrieval.retrievedChunkCount, 0)
      })

      await test('answerLessonQuestionService returns INDEX_NOT_READY for unindexed lesson', async () => {
        const result = await answerLessonQuestionService({
          lessonId: testLessonId2!,
          question: 'Cách làm pizza?'
        })

        assert.strictEqual(result.status, 'INDEX_NOT_READY')
        assert.strictEqual(result.citations.length, 0)
      })

      await test('answerLessonQuestionService rejects invalid UUID with 400 RagValidationError', async () => {
        let threw = false
        try {
          await answerLessonQuestionService({
            lessonId: 'invalid-not-uuid',
            question: 'Valid question?'
          })
        } catch (err: any) {
          threw = true
          assert.strictEqual(err.statusCode, 400)
          assert.ok(err instanceof RagValidationError)
        }
        assert.strictEqual(threw, true)
      })

      await test('answerLessonQuestionService throws 404 for non-existent lesson UUID', async () => {
        let threw = false
        const nonExistentUuid = randomUUID()
        try {
          await answerLessonQuestionService({
            lessonId: nonExistentUuid,
            question: 'Valid question?'
          })
        } catch (err: any) {
          threw = true
          assert.strictEqual(err.statusCode, 404)
          assert.ok(err instanceof RagLessonNotFoundError)
        }
        assert.strictEqual(threw, true)
      })
    } finally {
      // Restore client method
      aiTutorClient.generateTextEmbeddings = originalGenerateEmbeddings
    }

    console.log('\n====================================================================')
    console.log(`📊 INTEGRATION TEST RESULTS: ${passed} PASSED, ${failed} FAILED`)
    console.log('====================================================================\n')

    if (failed > 0) {
      process.exit(1)
    }
  } finally {
    console.log('🧹 Cleaning up test fixtures from development database...')
    if (testLessonId1) {
      await prisma.lessonChunk.deleteMany({ where: { lessonId: testLessonId1 } }).catch(() => {})
      await prisma.aiTutorIndexState.deleteMany({ where: { lessonId: testLessonId1 } }).catch(() => {})
      await prisma.lesson.delete({ where: { id: testLessonId1 } }).catch(() => {})
    }
    if (testLessonId2) {
      await prisma.lessonChunk.deleteMany({ where: { lessonId: testLessonId2 } }).catch(() => {})
      await prisma.aiTutorIndexState.deleteMany({ where: { lessonId: testLessonId2 } }).catch(() => {})
      await prisma.lesson.delete({ where: { id: testLessonId2 } }).catch(() => {})
    }
    if (testChapterId) {
      await prisma.chapter.delete({ where: { id: testChapterId } }).catch(() => {})
    }
    if (testCourseId) {
      await prisma.course.delete({ where: { id: testCourseId } }).catch(() => {})
    }
    if (testCategoryId) {
      await prisma.category.delete({ where: { id: testCategoryId } }).catch(() => {})
    }
    if (testUserId) {
      await prisma.user.delete({ where: { id: testUserId } }).catch(() => {})
    }
    console.log('Cleanup finished.')
  }
}

runStep05IntegrationSuite().catch((err) => {
  console.error('Fatal integration test error:', err)
  process.exit(1)
})

