import { randomUUID } from 'crypto'
import assert from 'assert'
import { prisma } from '../src/config/prisma'
import { indexLessonTranscriptService } from '../src/services/aiTutorIndexing.service'
import { answerLessonQuestionService } from '../src/services/aiTutorRag.service'
import { aiTutorClient } from '../src/services/aiTutorClient.service'

async function runStep05E2ESmoke() {
  console.log('====================================================================')
  console.log('🚀 TMDEMY — AI TUTOR STEP 05: LIVE E2E SMOKE TEST')
  console.log('====================================================================\n')

  // 1. Verify Python Microservice Health
  console.log('1. Checking Python AI Microservice health (port 8001)...')
  const isHealthy = await aiTutorClient.checkHealth()
  if (!isHealthy) {
    console.error('❌ Python AI service is not running on http://127.0.0.1:8001')
    process.exit(1)
  }
  console.log('   -> Python AI microservice is ONLINE and healthy.')

  const testSuffix = randomUUID().substring(0, 8)
  let testUserId: string | null = null
  let testCategoryId: string | null = null
  let testCourseId: string | null = null
  let testChapterId: string | null = null
  let testLessonId: string | null = null

  const liveTranscript = `# Bài giảng: Kiến trúc Vector Database và AI Tutor TMdemy

**[00:00:00.00 → 00:00:45.00]**
Chào mừng các bạn đến với hệ thống AI Tutor của TMdemy. Trong bài giảng hôm nay, chúng ta sẽ tìm hiểu cách tích hợp Sentence Transformers với PostgreSQL pgvector để xây dựng hệ thống hỏi đáp thông minh dựa trên nội dung bài giảng video.

**[00:00:45.00 → 00:01:30.00]**
Mô hình embedding all-MiniLM-L6-v2 ánh xạ văn bản thành vector 384 chiều trong không gian đặc trưng. Mỗi vector sau khi trích xuất sẽ được chuẩn hóa L2, giúp cho tích vô hướng tương đương trực tiếp với độ tương đồng Cosine.

**[00:01:30.00 → 00:02:15.00]**
Khi người học đặt câu hỏi, hệ thống sẽ chuyển câu hỏi thành query embedding và thực hiện truy vấn khoảng cách Cosine trên bảng lesson_chunks sử dụng toán tử <=> trong pgvector, từ đó trích xuất các đoạn video có nội dung liên quan nhất kèm mốc thời gian chính xác.
`

  try {
    // 2. Setup Test Lesson in PostgreSQL
    console.log('\n2. Setting up test lesson and indexing with live Python service...')
    const user = await prisma.user.create({
      data: {
        username: `smoke_step5_${testSuffix}`,
        email: `smoke_step5_${testSuffix}@tmdemy.edu.vn`,
        password: 'hashed_password_smoke',
        role: 'USER'
      }
    })
    testUserId = user.id

    const category = await prisma.category.create({
      data: {
        name: `Smoke Step 5 Category ${testSuffix}`,
        slug: `smoke-step5-cat-${testSuffix}`
      }
    })
    testCategoryId = category.id

    const course = await prisma.course.create({
      data: {
        title: `Smoke Step 5 Course ${testSuffix}`,
        slug: `smoke-step5-course-${testSuffix}`,
        price: 200000,
        authorId: user.id,
        categoryId: category.id
      }
    })
    testCourseId = course.id

    const chapter = await prisma.chapter.create({
      data: {
        title: `Smoke Step 5 Chapter ${testSuffix}`,
        courseId: course.id,
        order: 1
      }
    })
    testChapterId = chapter.id

    const lesson = await prisma.lesson.create({
      data: {
        title: `Bài giảng: Vector Database ${testSuffix}`,
        slug: `smoke-step5-lesson-${testSuffix}`,
        courseId: course.id,
        chapterId: chapter.id,
        authorId: user.id,
        transcriptRefined: liveTranscript,
        transcript: liveTranscript,
        order: 1
      }
    })
    testLessonId = lesson.id
    console.log(`   -> Created test lesson ID: ${testLessonId}`)

    // 3. Index Lesson Transcript via Step 04 pipeline (creates real vectors)
    const indexResult = await indexLessonTranscriptService({
      lessonId: testLessonId
    })
    console.log('   -> Indexing completed:', {
      status: indexResult.status,
      chunkCount: indexResult.chunkCount,
      model: indexResult.embeddingModel
    })
    assert.ok(indexResult.chunkCount >= 2, 'Should index at least 2 chunks')

    // 4. Test Relevant Question with Real SentenceTransformers + pgvector + Gemini
    console.log('\n3. Asking relevant question through complete RAG pipeline...')
    const relevantQuestion = 'Mô hình embedding sinh vector bao nhiêu chiều và tích vô hướng có ý nghĩa gì?'
    console.log(`   -> Question: "${relevantQuestion}"`)

    const startTime = Date.now()
    const relevantResult = await answerLessonQuestionService({
      lessonId: testLessonId,
      question: relevantQuestion,
      topK: 3,
      minSimilarity: 0.35
    })
    const durationMs = Date.now() - startTime

    console.log('\n   -> RAG Result Received in', durationMs, 'ms:')
    console.log('   Status:', relevantResult.status)
    console.log('   Answer preview:', relevantResult.answer.slice(0, 200) + '...')
    console.log('   Citations count:', relevantResult.citations.length)
    if (relevantResult.citations.length > 0) {
      console.log('   First citation:', relevantResult.citations[0])
    }
    console.log('   Retrieval stats:', relevantResult.retrieval)

    assert.strictEqual(relevantResult.status, 'ANSWERED', 'Status must be ANSWERED')
    assert.ok(relevantResult.answer.length > 30, 'Answer must be non-empty and substantive')
    assert.ok(relevantResult.retrieval.retrievedChunkCount >= 1, 'Must retrieve chunks')

    // Verify citations match database
    for (const citation of relevantResult.citations) {
      assert.ok(citation.chunkId, 'Must have chunkId')
      assert.ok(citation.startTime >= 0, 'Valid startTime')
      assert.ok(citation.endTime >= citation.startTime, 'Valid endTime')
      assert.ok(citation.startTimeFormatted.length >= 4, 'Valid formatted time')
      assert.ok(citation.snippet.length > 5, 'Valid snippet')
    }

    // 5. Test Unrelated Question (Out-of-Domain)
    console.log('\n4. Asking unrelated question (out-of-domain short-circuit)...')
    const unrelatedQuestion = 'Công thức làm món bánh chuối nướng cốt dừa truyền thống?'
    console.log(`   -> Question: "${unrelatedQuestion}"`)

    const unrelatedResult = await answerLessonQuestionService({
      lessonId: testLessonId,
      question: unrelatedQuestion,
      topK: 3,
      minSimilarity: 0.50 // High threshold filters out unrelated content
    })

    console.log('   -> Unrelated Result Status:', unrelatedResult.status)
    console.log('   -> Unrelated Answer:', unrelatedResult.answer)
    console.log('   -> Unrelated Citations:', unrelatedResult.citations)

    assert.strictEqual(unrelatedResult.status, 'INSUFFICIENT_CONTEXT')
    assert.strictEqual(unrelatedResult.citations.length, 0, 'No citations for out-of-domain questions')
    assert.ok(unrelatedResult.answer.includes('không đề cập') || unrelatedResult.answer.includes('không có đủ thông tin'))

    console.log('\n====================================================================')
    console.log('✅ ALL STEP 05 LIVE E2E SMOKE TESTS PASSED (REAL PGVECTOR + GEMINI)')
    console.log('====================================================================\n')
  } finally {
    console.log('🧹 Cleaning up smoke test fixtures from database...')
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

runStep05E2ESmoke().catch((err) => {
  console.error('❌ E2E Smoke test failed:', err)
  process.exit(1)
})

