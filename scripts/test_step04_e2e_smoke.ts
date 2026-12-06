import { randomUUID } from 'crypto'
import assert from 'assert'
import { prisma } from '../src/config/prisma'
import {
  indexLessonTranscriptService,
  getLessonIndexStatusService
} from '../src/services/aiTutorIndexing.service'

async function runStep04E2ESmoke() {
  console.log('===============================================================')
  console.log('🚀 STEP 04 E2E SMOKE TEST: LIVE NODE.JS + PYTHON EMBEDDINGS')
  console.log('===============================================================\n')

  const testSuffix = randomUUID().substring(0, 8)
  const testEmail = `tutor_smoke_${testSuffix}@tmdemy.edu.vn`
  let testUserId: string | null = null
  let testCategoryId: string | null = null
  let testCourseId: string | null = null
  let testChapterId: string | null = null
  let testLessonId: string | null = null

  try {
    // 1. Create prerequisite entities
    console.log('1. Setting up test entities in PostgreSQL...')
    const user = await prisma.user.create({
      data: {
        username: `smoke_${testSuffix}`,
        email: testEmail,
        password: 'hashed_password_smoke',
        role: 'USER'
      }
    })
    testUserId = user.id

    const category = await prisma.category.create({
      data: {
        name: `Smoke Category ${testSuffix}`,
        slug: `smoke-cat-${testSuffix}`
      }
    })
    testCategoryId = category.id

    const course = await prisma.course.create({
      data: {
        title: `Smoke Course ${testSuffix}`,
        slug: `smoke-course-${testSuffix}`,
        price: 100000,
        authorId: user.id,
        categoryId: category.id
      }
    })
    testCourseId = course.id

    const chapter = await prisma.chapter.create({
      data: {
        title: `Smoke Chapter ${testSuffix}`,
        courseId: course.id,
        order: 1
      }
    })
    testChapterId = chapter.id

    const sampleTranscript = `# Bài giảng: Kiến trúc Vector Database và AI Tutor TMdemy

**[00:00:00.00 → 00:00:45.00]**
Chào mừng các bạn đến với hệ thống AI Tutor của TMdemy. Trong bài giảng hôm nay, chúng ta sẽ tìm hiểu cách tích hợp Sentence Transformers với PostgreSQL pgvector để xây dựng hệ thống hỏi đáp thông minh dựa trên nội dung bài giảng video.

**[00:00:45.00 → 00:01:30.00]**
Mô hình embedding all-MiniLM-L6-v2 ánh xạ văn bản thành vector 384 chiều trong không gian đặc trưng. Mỗi vector sau khi trích xuất sẽ được chuẩn hóa L2, giúp cho tích vô hướng tương đương trực tiếp với độ tương đồng Cosine.

**[00:01:30.00 → 00:02:15.00]**
Khi người học đặt câu hỏi, hệ thống sẽ chuyển câu hỏi thành query embedding và thực hiện truy vấn khoảng cách Cosine trên bảng lesson_chunks sử dụng toán tử <=> trong pgvector, từ đó trích xuất các đoạn video có nội dung liên quan nhất kèm mốc thời gian chính xác.
`

    const lesson = await prisma.lesson.create({
      data: {
        title: `Smoke Lesson ${testSuffix}`,
        slug: `smoke-lesson-${testSuffix}`,
        courseId: course.id,
        chapterId: chapter.id,
        authorId: user.id,
        order: 1,
        transcriptRefined: sampleTranscript,
        transcript: sampleTranscript
      }
    })
    testLessonId = lesson.id
    console.log(`   -> Created test lesson ID: ${testLessonId}`)

    // 2. Initial Indexing via Live Python Service
    console.log('\n2. Executing Initial Indexing via Live Python AI Service...')
    const indexResult = await indexLessonTranscriptService({
      lessonId: testLessonId
    })

    console.log('   -> Indexing result:', JSON.stringify(indexResult, null, 2))
    assert.strictEqual(indexResult.status, 'INDEXED', 'Status should be INDEXED')
    assert.ok(indexResult.chunkCount >= 2, 'Should create at least 2 chunks for sample text')
    const expectedChunkCount = indexResult.chunkCount

    // 3. Database Verification & pgvector Query
    console.log('\n3. Verifying pgvector storage and cosine similarity...')
    const indexState = await prisma.aiTutorIndexState.findUnique({
      where: { lessonId: testLessonId }
    })
    assert.ok(indexState, 'IndexState must exist')
    assert.strictEqual(indexState.status, 'COMPLETED')
    assert.strictEqual(indexState.chunkCount, expectedChunkCount)
    assert.ok(indexState.contentHash.length === 64)

    // Verify raw vector in PostgreSQL
    const rawChunks: Array<{
      id: string
      chunk_index: number
      start_time: number
      end_time: number
      content: string
      vector_dim: number
      vec_str: string
    }> = await prisma.$queryRaw`
      SELECT 
        id, 
        chunk_index, 
        start_time, 
        end_time, 
        content,
        vector_dims(embedding) as vector_dim,
        embedding::text as vec_str
      FROM lesson_chunks
      WHERE lesson_id = ${testLessonId}::uuid
      ORDER BY chunk_index ASC
    `

    assert.strictEqual(rawChunks.length, expectedChunkCount, `Must have ${expectedChunkCount} chunks in DB`)
    console.log(`   -> Stored chunks count: ${rawChunks.length}`)

    for (const chunk of rawChunks) {
      assert.strictEqual(Number(chunk.vector_dim), 384, 'Dimension must be 384')
      assert.ok(chunk.content.length > 20, 'Content must not be empty')
      assert.ok(chunk.end_time > chunk.start_time, 'Valid timestamp range')
    }

    // Test pgvector cosine distance operator <=> with Chunk 0's own embedding
    const sampleVecStr = rawChunks[0].vec_str
    const similarityResults: Array<{
      id: string
      chunk_index: number
      distance: number
    }> = await prisma.$queryRaw`
      SELECT 
        id, 
        chunk_index, 
        (embedding <=> ${sampleVecStr}::vector) as distance
      FROM lesson_chunks
      WHERE lesson_id = ${testLessonId}::uuid
      ORDER BY embedding <=> ${sampleVecStr}::vector ASC
    `

    console.log('   -> Top similarity query result:', similarityResults[0])
    assert.strictEqual(similarityResults[0].chunk_index, 0)
    assert.ok(Math.abs(similarityResults[0].distance) < 0.0001, 'Distance to self must be ~0.0')

    // 4. Test Idempotency with Live Service
    console.log('\n4. Testing Idempotency (calling indexing again without changes)...')
    const idempotentResult = await indexLessonTranscriptService({
      lessonId: testLessonId
    })
    console.log('   -> Idempotent result:', JSON.stringify(idempotentResult, null, 2))
    assert.strictEqual(idempotentResult.status, 'SKIPPED_IDEMPOTENT')
    assert.strictEqual(idempotentResult.chunkCount, expectedChunkCount)

    // 5. Test Force Reindexing
    console.log('\n5. Testing Force Reindexing...')
    const forceResult = await indexLessonTranscriptService({
      lessonId: testLessonId,
      force: true
    })
    console.log('   -> Force result:', JSON.stringify(forceResult, null, 2))
    assert.strictEqual(forceResult.status, 'REINDEXED')
    assert.strictEqual(forceResult.chunkCount, expectedChunkCount)

    // 6. Test Status DTO Retrieval
    console.log('\n6. Testing Index Status Query Service...')
    const statusDto = await getLessonIndexStatusService(testLessonId)
    console.log('   -> Status DTO:', JSON.stringify(statusDto, null, 2))
    assert.strictEqual(statusDto.lessonId, testLessonId)
    assert.strictEqual(statusDto.status, 'COMPLETED')
    assert.strictEqual(statusDto.isIndexed, true)
    assert.strictEqual(statusDto.chunkCount, expectedChunkCount)
    assert.ok(statusDto.indexedAt !== null)

    console.log('\n===============================================================')
    console.log('✅ ALL STEP 04 E2E SMOKE TESTS PASSED WITH LIVE PYTHON SERVICE')
    console.log('===============================================================\n')
  } finally {
    // Cleanup test data
    console.log('Cleaning up test records from database...')
    if (testLessonId) {
      await prisma.lessonChunk.deleteMany({ where: { lessonId: testLessonId } }).catch(() => {})
      await prisma.aiTutorIndexState.deleteMany({ where: { lessonId: testLessonId } }).catch(() => {})
      await prisma.lesson.delete({ where: { id: testLessonId } }).catch(() => {})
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

runStep04E2ESmoke()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ E2E Smoke test failed:', err)
    process.exit(1)
  })
