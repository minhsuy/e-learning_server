import { randomUUID } from 'crypto'
import assert from 'assert'
import { prisma } from '../src/config/prisma'
import {
  createStudentSessionService,
  listStudentSessionsService,
  getStudentSessionDetailsService,
  postStudentMessageService,
  deleteStudentSessionService,
  renameStudentSessionService,
  verifyUserLessonAccessService,
  AiTutorAccessDeniedError,
  AiTutorSessionNotFoundError,
  AiTutorSessionInactiveError,
  AiTutorChatValidationError
} from '../src/services/aiTutorChat.service'
import { computeTranscriptContentHash } from '../src/utils/aiTutorHash'
import { aiTutorClient } from '../src/services/aiTutorClient.service'

function createNormalizedTestVector(targetIndex: number, dimensions = 384): number[] {
  const vec = new Array(dimensions).fill(0.01)
  vec[targetIndex] = 1.0
  const norm = Math.sqrt(vec.reduce((sum, v) => sum + v * v, 0))
  return vec.map((v) => Number((v / norm).toFixed(6)))
}

async function runStep06IntegrationSuite() {
  console.log('====================================================================')
  console.log('🚀 TMDEMY — AI TUTOR STEP 06: INTEGRATION TEST SUITE')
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
  let studentAId: string | null = null
  let studentBId: string | null = null
  let authorId: string | null = null
  let adminId: string | null = null
  let sessionAId: string | null = null

  let categoryId: string | null = null
  let paidCourseId: string | null = null
  let freeCourseId: string | null = null

  let paidChapterId: string | null = null
  let freeChapterId: string | null = null

  let normalLessonId: string | null = null
  let demoLessonId: string | null = null
  let freeLessonId: string | null = null

  let enrollmentAId: string | null = null
  let testChunkId1: string | null = null

  const modelName = 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2'
  const sampleTranscript = `# Bài giảng: React Hooks và Side Effects
**[00:00:10.00 → 00:00:35.00]**
Hook useEffect cho phép bạn thực hiện các side effect trong functional components.

**[00:00:35.00 → 00:01:20.00]**
Khi return một hàm trong useEffect, hàm đó sẽ đóng vai trò là cleanup function giúp dọn dẹp tài nguyên như timer, event listener, hoặc socket connection trước khi component unmount.
`

  try {
    console.log('ℹ️ Setting up integration test fixtures in PostgreSQL...')

    // 1. Create Users
    const studentA = await prisma.user.create({
      data: {
        username: `student_a_${testSuffix}`,
        email: `student_a_${testSuffix}@tmdemy.edu.vn`,
        password: 'hashed_password_a',
        role: 'USER'
      }
    })
    studentAId = studentA.id

    const studentB = await prisma.user.create({
      data: {
        username: `student_b_${testSuffix}`,
        email: `student_b_${testSuffix}@tmdemy.edu.vn`,
        password: 'hashed_password_b',
        role: 'USER'
      }
    })
    studentBId = studentB.id

    const author = await prisma.user.create({
      data: {
        username: `author_${testSuffix}`,
        email: `author_${testSuffix}@tmdemy.edu.vn`,
        password: 'hashed_password_author',
        role: 'TEACHER'
      }
    })
    authorId = author.id

    const admin = await prisma.user.create({
      data: {
        username: `admin_${testSuffix}`,
        email: `admin_${testSuffix}@tmdemy.edu.vn`,
        password: 'hashed_password_admin',
        role: 'ADMIN'
      }
    })
    adminId = admin.id

    // 2. Create Category
    const category = await prisma.category.create({
      data: {
        name: `Chat Category ${testSuffix}`,
        slug: `chat-cat-${testSuffix}`
      }
    })
    categoryId = category.id

    // 3. Create Paid Course
    const paidCourse = await prisma.course.create({
      data: {
        title: `Paid React Course ${testSuffix}`,
        slug: `paid-react-${testSuffix}`,
        price: 399000,
        authorId: author.id,
        categoryId: category.id
      }
    })
    paidCourseId = paidCourse.id

    // 4. Create Free Course
    const freeCourse = await prisma.course.create({
      data: {
        title: `Free Starter Course ${testSuffix}`,
        slug: `free-starter-${testSuffix}`,
        price: 0,
        authorId: author.id,
        categoryId: category.id
      }
    })
    freeCourseId = freeCourse.id

    // 5. Create Chapters
    const paidChapter = await prisma.chapter.create({
      data: {
        title: `Paid Chapter ${testSuffix}`,
        courseId: paidCourse.id,
        order: 1
      }
    })
    paidChapterId = paidChapter.id

    const freeChapter = await prisma.chapter.create({
      data: {
        title: `Free Chapter ${testSuffix}`,
        courseId: freeCourse.id,
        order: 1
      }
    })
    freeChapterId = freeChapter.id

    // 6. Create Lessons
    const normalLesson = await prisma.lesson.create({
      data: {
        title: `Lesson Normal: useEffect Basics ${testSuffix}`,
        slug: `lesson-normal-${testSuffix}`,
        courseId: paidCourse.id,
        chapterId: paidChapter.id,
        authorId: author.id,
        isDemo: false,
        transcriptRefined: sampleTranscript,
        transcript: sampleTranscript,
        order: 1
      }
    })
    normalLessonId = normalLesson.id

    const demoLesson = await prisma.lesson.create({
      data: {
        title: `Lesson Demo: Intro to Hooks ${testSuffix}`,
        slug: `lesson-demo-${testSuffix}`,
        courseId: paidCourse.id,
        chapterId: paidChapter.id,
        authorId: author.id,
        isDemo: true,
        transcriptRefined: sampleTranscript,
        transcript: sampleTranscript,
        order: 2
      }
    })
    demoLessonId = demoLesson.id

    const freeLesson = await prisma.lesson.create({
      data: {
        title: `Lesson Free: Getting Started ${testSuffix}`,
        slug: `lesson-free-${testSuffix}`,
        courseId: freeCourse.id,
        chapterId: freeChapter.id,
        authorId: author.id,
        isDemo: false,
        transcriptRefined: sampleTranscript,
        transcript: sampleTranscript,
        order: 1
      }
    })
    freeLessonId = freeLesson.id

    // 7. Enroll Student A in Paid Course
    const enrollment = await prisma.enrollment.create({
      data: {
        userId: studentA.id,
        courseId: paidCourse.id,
        status: 'ACTIVE'
      }
    })
    enrollmentAId = enrollment.id

    // 8. Index Chunks for Normal Lesson (so RAG can retrieve real chunks)
    const contentHash = computeTranscriptContentHash({
      transcript: sampleTranscript,
      model: modelName,
      maxTokensPerChunk: 150
    })

    testChunkId1 = randomUUID()
    const testVec = createNormalizedTestVector(0)

    await prisma.$executeRaw`
      INSERT INTO lesson_chunks (
        id, lesson_id, chunk_index, content, start_time, end_time,
        embedding, content_hash, embedding_model, created_at, updated_at
      ) VALUES (
        ${testChunkId1}::uuid, ${normalLesson.id}::uuid, 0,
        ${'Khi return một hàm trong useEffect, hàm đó sẽ đóng vai trò là cleanup function.'},
        35.0, 80.0,
        ${JSON.stringify(testVec)}::vector, ${contentHash}, ${modelName}, NOW(), NOW()
      );
    `

    await prisma.aiTutorIndexState.create({
      data: {
        lessonId: normalLesson.id,
        status: 'COMPLETED',
        contentHash,
        chunkCount: 1,
        embeddingModel: modelName
      }
    })

    console.log('✅ Setup completed successfully. Running test cases...\n')

    // ==========================================
    // GROUP 1: Course Access Entitlement Invariants
    // ==========================================
    console.log('🛡️ GROUP 1: Course Access Entitlement & Role Verification')

    await test('verifyUserLessonAccessService: rejects unenrolled student on paid lesson with 403', async () => {
      let threw = false
      try {
        await verifyUserLessonAccessService(studentBId!, normalLessonId!)
      } catch (err: any) {
        threw = true
        assert.strictEqual(err.statusCode, 403)
        assert.ok(err instanceof AiTutorAccessDeniedError)
      }
      assert.strictEqual(threw, true)
    })

    await test('verifyUserLessonAccessService: allows enrolled student on paid lesson', async () => {
      const access = await verifyUserLessonAccessService(studentAId!, normalLessonId!)
      assert.strictEqual(access.canAccess, true)
      assert.strictEqual(access.reason, 'ENROLLED')
    })

    await test('verifyUserLessonAccessService: allows unenrolled student on demo lesson', async () => {
      const access = await verifyUserLessonAccessService(studentBId!, demoLessonId!)
      assert.strictEqual(access.canAccess, true)
      assert.strictEqual(access.reason, 'DEMO_LESSON')
    })

    await test('verifyUserLessonAccessService: allows unenrolled student on free course (price=0)', async () => {
      const access = await verifyUserLessonAccessService(studentBId!, freeLessonId!)
      assert.strictEqual(access.canAccess, true)
      assert.strictEqual(access.reason, 'FREE_COURSE')
    })

    await test('verifyUserLessonAccessService: allows course author without enrollment', async () => {
      const access = await verifyUserLessonAccessService(authorId!, normalLessonId!)
      assert.strictEqual(access.canAccess, true)
      assert.strictEqual(access.reason, 'COURSE_AUTHOR')
    })

    await test('verifyUserLessonAccessService: allows platform admin without enrollment', async () => {
      const access = await verifyUserLessonAccessService(adminId!, normalLessonId!, 'ADMIN')
      assert.strictEqual(access.canAccess, true)
      assert.strictEqual(access.reason, 'ADMIN')
    })

    // ==========================================
    // GROUP 2: Session Ownership & Anti-Enumeration
    // ==========================================
    console.log('\n🔒 GROUP 2: Session Ownership, Creation & Anti-Enumeration')

    await test('createStudentSessionService: student A creates session on enrolled lesson', async () => {
      const session = await createStudentSessionService({
        userId: studentAId!,
        lessonId: normalLessonId!,
        title: 'Cuộc trò chuyện mới'
      })
      assert.ok(session.id)
      assert.strictEqual(session.userId, studentAId)
      assert.strictEqual(session.lessonId, normalLessonId)
      assert.strictEqual(session.title, 'Cuộc trò chuyện mới')
      assert.strictEqual(session.isActive, true)
      sessionAId = session.id
    })

    await test('listStudentSessionsService: returns session in student A listing', async () => {
      const result = await listStudentSessionsService({
        userId: studentAId!,
        lessonId: normalLessonId!
      })
      assert.strictEqual(result.total, 1)
      assert.strictEqual(result.sessions[0].id, sessionAId)
      assert.strictEqual(result.sessions[0]._count.messages, 0)
    })

    await test('getStudentSessionDetailsService: rejects student B accessing student A session with 404', async () => {
      let threw = false
      try {
        await getStudentSessionDetailsService({
          userId: studentBId!,
          sessionId: sessionAId!
        })
      } catch (err: any) {
        threw = true
        assert.strictEqual(err.statusCode, 404)
        assert.ok(err instanceof AiTutorSessionNotFoundError)
      }
      assert.strictEqual(threw, true)
    })

    await test('postStudentMessageService: rejects student B posting to student A session with 404', async () => {
      let threw = false
      try {
        await postStudentMessageService({
          userId: studentBId!,
          sessionId: sessionAId!,
          content: 'Thử xâm nhập phiên người khác'
        })
      } catch (err: any) {
        threw = true
        assert.strictEqual(err.statusCode, 404)
        assert.ok(err instanceof AiTutorSessionNotFoundError)
      }
      assert.strictEqual(threw, true)
    })

    // ==========================================
    // GROUP 3: Message Creation & RAG Round-trip
    // ==========================================
    console.log('\n💬 GROUP 3: Message Creation, RAG Execution & Citations Persistence')

    const originalGenerateEmbeddings = aiTutorClient.generateTextEmbeddings.bind(aiTutorClient)
    aiTutorClient.generateTextEmbeddings = async () => ({
      success: true,
      model: modelName,
      dimensions: 384 as const,
      embeddings: [testVec]
    })

    await test('postStudentMessageService: student A sends question, persists user + assistant messages', async () => {
      const mockAnswer = `Trong React, hàm được return trong useEffect là cleanup function [CHUNK:${testChunkId1}]. Nó dọn dẹp tài nguyên trước khi unmount.`

      const result = await postStudentMessageService({
        userId: studentAId!,
        sessionId: sessionAId!,
        content: 'Tại sao cần cleanup function trong useEffect?',
        mockGeminiResponse: mockAnswer
      })

      // Verify user message
      assert.ok(result.userMessage.id)
      assert.strictEqual(result.userMessage.role, 'user')
      assert.strictEqual(result.userMessage.content, 'Tại sao cần cleanup function trong useEffect?')

      // Verify assistant message
      assert.ok(result.assistantMessage.id)
      assert.strictEqual(result.assistantMessage.role, 'assistant')
      assert.ok(!result.assistantMessage.content.includes('[CHUNK:'))
      assert.strictEqual(result.assistantMessage.citations.length, 1)
      assert.strictEqual(result.assistantMessage.citations[0].chunkId, testChunkId1)
      assert.strictEqual(result.assistantMessage.citations[0].startTime, 35.0)
      assert.strictEqual(result.assistantMessage.citations[0].endTime, 80.0)

      // Verify auto-title update from default
      const sessionDetails = await getStudentSessionDetailsService({
        userId: studentAId!,
        sessionId: sessionAId!
      })
      assert.ok(sessionDetails.session.title.includes('Tại sao cần cleanup function'))
      assert.strictEqual(sessionDetails.messages.length, 2)
      assert.strictEqual(sessionDetails.messages[0].role, 'user')
      assert.strictEqual(sessionDetails.messages[1].role, 'assistant')
    })

    // ==========================================
    // GROUP 4: Multi-Turn Conversation History
    // ==========================================
    console.log('\n🔄 GROUP 4: Multi-Turn Follow-Up & Chronological Ordering')

    await test('postStudentMessageService: handles follow-up question with conversation history', async () => {
      const mockFollowUpAnswer = `Hàm cleanup cũng sẽ chạy trước mỗi lần re-run effect nếu dependencies thay đổi [CHUNK:${testChunkId1}].`

      const result = await postStudentMessageService({
        userId: studentAId!,
        sessionId: sessionAId!,
        content: 'Nó có chạy khi component update không?',
        mockGeminiResponse: mockFollowUpAnswer
      })

      assert.strictEqual(result.userMessage.content, 'Nó có chạy khi component update không?')
      assert.strictEqual(result.assistantMessage.citations.length, 1)

      const sessionDetails = await getStudentSessionDetailsService({
        userId: studentAId!,
        sessionId: sessionAId!
      })

      // Total messages should now be 4: User 1 -> Assistant 1 -> User 2 -> Assistant 2
      assert.strictEqual(sessionDetails.messages.length, 4)
      assert.strictEqual(sessionDetails.messages[0].role, 'user')
      assert.strictEqual(sessionDetails.messages[1].role, 'assistant')
      assert.strictEqual(sessionDetails.messages[2].role, 'user')
      assert.strictEqual(sessionDetails.messages[3].role, 'assistant')

      // Verify chronological order
      const t1 = new Date(sessionDetails.messages[0].createdAt).getTime()
      const t2 = new Date(sessionDetails.messages[1].createdAt).getTime()
      const t3 = new Date(sessionDetails.messages[2].createdAt).getTime()
      const t4 = new Date(sessionDetails.messages[3].createdAt).getTime()
      assert.ok(t1 <= t2 && t2 <= t3 && t3 <= t4)
    })

    // Restore original client embedding method
    aiTutorClient.generateTextEmbeddings = originalGenerateEmbeddings

    // ==========================================
    // GROUP 5: Session Management (Rename, Soft Delete, Permanent Delete)
    // ==========================================
    console.log('\n⚙️ GROUP 5: Session Invalidation, Rename & Deletion Lifecycle')

    await test('renameStudentSessionService: renames session title', async () => {
      const renamed = await renameStudentSessionService({
        userId: studentAId!,
        sessionId: sessionAId!,
        title: 'Kiến thức cốt lõi về React Cleanup'
      })
      assert.strictEqual(renamed.title, 'Kiến thức cốt lõi về React Cleanup')
    })

    await test('deleteStudentSessionService: soft deletes (archives) session', async () => {
      const archived = await deleteStudentSessionService({
        userId: studentAId!,
        sessionId: sessionAId!,
        permanent: false
      })
      assert.strictEqual(archived.isActive, false)

      // Active listing should now exclude it
      const activeList = await listStudentSessionsService({
        userId: studentAId!,
        lessonId: normalLessonId!,
        includeArchived: false
      })
      assert.strictEqual(activeList.total, 0)

      // Archive listing should include it
      const allList = await listStudentSessionsService({
        userId: studentAId!,
        lessonId: normalLessonId!,
        includeArchived: true
      })
      assert.strictEqual(allList.total, 1)
    })

    await test('postStudentMessageService: rejects posting to inactive/archived session with 400', async () => {
      let threw = false
      try {
        await postStudentMessageService({
          userId: studentAId!,
          sessionId: sessionAId!,
          content: 'Câu hỏi sau khi phiên bị lưu trữ'
        })
      } catch (err: any) {
        threw = true
        assert.strictEqual(err.statusCode, 400)
        assert.ok(err instanceof AiTutorSessionInactiveError)
      }
      assert.strictEqual(threw, true)
    })

    await test('deleteStudentSessionService: permanently deletes session and cascade deletes messages', async () => {
      await deleteStudentSessionService({
        userId: studentAId!,
        sessionId: sessionAId!,
        permanent: true
      })

      // Verify session completely deleted
      const sessionInDb = await prisma.aiTutorSession.findUnique({
        where: { id: sessionAId! }
      })
      assert.strictEqual(sessionInDb, null)

      // Verify messages cascade deleted
      const messagesCount = await prisma.aiTutorMessage.count({
        where: { sessionId: sessionAId! }
      })
      assert.strictEqual(messagesCount, 0)
    })

    console.log('\n====================================================================')
    console.log(`📊 INTEGRATION TEST RESULTS: ${passed} PASSED, ${failed} FAILED`)
    console.log('====================================================================\n')

    if (failed > 0) {
      process.exit(1)
    }
  } finally {
    console.log('🧹 Cleaning up integration test fixtures in PostgreSQL...')
    try {
      if (sessionAId) {
        await prisma.aiTutorMessage.deleteMany({ where: { sessionId: sessionAId } }).catch(() => {})
        await prisma.aiTutorSession.deleteMany({ where: { id: sessionAId } }).catch(() => {})
      }
      if (normalLessonId) {
        await prisma.aiTutorMessage.deleteMany({ where: { session: { lessonId: normalLessonId } } }).catch(() => {})
        await prisma.aiTutorSession.deleteMany({ where: { lessonId: normalLessonId } }).catch(() => {})
        await prisma.lessonChunk.deleteMany({ where: { lessonId: normalLessonId } }).catch(() => {})
        await prisma.aiTutorIndexState.deleteMany({ where: { lessonId: normalLessonId } }).catch(() => {})
        await prisma.lesson.delete({ where: { id: normalLessonId } }).catch(() => {})
      }
      if (demoLessonId) {
        await prisma.lesson.delete({ where: { id: demoLessonId } }).catch(() => {})
      }
      if (freeLessonId) {
        await prisma.lesson.delete({ where: { id: freeLessonId } }).catch(() => {})
      }
      if (enrollmentAId) {
        await prisma.enrollment.delete({ where: { id: enrollmentAId } }).catch(() => {})
      }
      if (paidChapterId) {
        await prisma.chapter.delete({ where: { id: paidChapterId } }).catch(() => {})
      }
      if (freeChapterId) {
        await prisma.chapter.delete({ where: { id: freeChapterId } }).catch(() => {})
      }
      if (paidCourseId) {
        await prisma.course.delete({ where: { id: paidCourseId } }).catch(() => {})
      }
      if (freeCourseId) {
        await prisma.course.delete({ where: { id: freeCourseId } }).catch(() => {})
      }
      if (categoryId) {
        await prisma.category.delete({ where: { id: categoryId } }).catch(() => {})
      }
      if (studentAId) await prisma.user.delete({ where: { id: studentAId } }).catch(() => {})
      if (studentBId) await prisma.user.delete({ where: { id: studentBId } }).catch(() => {})
      if (authorId) await prisma.user.delete({ where: { id: authorId } }).catch(() => {})
      if (adminId) await prisma.user.delete({ where: { id: adminId } }).catch(() => {})
    } catch (cleanupErr) {
      console.error('Error during cleanup:', cleanupErr)
    }
    console.log('Cleanup finished.')
  }
}

runStep06IntegrationSuite().catch((err) => {
  console.error('Fatal integration test error:', err)
  process.exit(1)
})
