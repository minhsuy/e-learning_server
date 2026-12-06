import { randomUUID } from 'crypto'
import assert from 'assert'
import { prisma } from '../src/config/prisma'
import { indexLessonTranscriptService } from '../src/services/aiTutorIndexing.service'
import {
  createStudentSessionService,
  listStudentSessionsService,
  getStudentSessionDetailsService,
  postStudentMessageService,
  deleteStudentSessionService,
  renameStudentSessionService
} from '../src/services/aiTutorChat.service'
import { aiTutorClient } from '../src/services/aiTutorClient.service'

async function runStep06E2ESmoke() {
  console.log('====================================================================')
  console.log('🚀 TMDEMY — AI TUTOR STEP 06: LIVE E2E SMOKE TEST')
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
  let studentUserId: string | null = null
  let teacherUserId: string | null = null
  let testCategoryId: string | null = null
  let testCourseId: string | null = null
  let testChapterId: string | null = null
  let testLessonId: string | null = null
  let enrollmentId: string | null = null
  let sessionId: string | null = null

  const liveTranscript = `# Bài giảng: Kiến trúc Vector Database và AI Tutor TMdemy

**[00:00:00.00 → 00:00:45.00]**
Chào mừng các bạn đến với hệ thống AI Tutor của TMdemy. Trong bài giảng hôm nay, chúng ta sẽ tìm hiểu cách tích hợp Sentence Transformers với PostgreSQL pgvector để xây dựng hệ thống hỏi đáp thông minh dựa trên nội dung bài giảng video.

**[00:00:45.00 → 00:01:30.00]**
Mô hình embedding all-MiniLM-L6-v2 và paraphrase-multilingual-MiniLM-L12-v2 ánh xạ văn bản thành vector 384 chiều trong không gian đặc trưng. Mỗi vector sau khi trích xuất sẽ được chuẩn hóa L2, giúp cho tích vô hướng tương đương trực tiếp với độ tương đồng Cosine.

**[00:01:30.00 → 00:02:15.00]**
Khi người học đặt câu hỏi, hệ thống sẽ chuyển câu hỏi thành query embedding và thực hiện truy vấn khoảng cách Cosine trên bảng lesson_chunks sử dụng toán tử <=> trong pgvector, từ đó trích xuất các đoạn video có nội dung liên quan nhất kèm mốc thời gian chính xác.
`

  try {
    // 2. Setup Test Fixtures in PostgreSQL
    console.log('\n2. Setting up test users, course, lesson and enrolling student...')
    const student = await prisma.user.create({
      data: {
        username: `student_smoke6_${testSuffix}`,
        email: `student_smoke6_${testSuffix}@tmdemy.edu.vn`,
        password: 'hashed_password_smoke',
        role: 'USER'
      }
    })
    studentUserId = student.id

    const teacher = await prisma.user.create({
      data: {
        username: `teacher_smoke6_${testSuffix}`,
        email: `teacher_smoke6_${testSuffix}@tmdemy.edu.vn`,
        password: 'hashed_password_smoke',
        role: 'TEACHER'
      }
    })
    teacherUserId = teacher.id

    const category = await prisma.category.create({
      data: {
        name: `Smoke Step 6 Category ${testSuffix}`,
        slug: `smoke-step6-cat-${testSuffix}`
      }
    })
    testCategoryId = category.id

    const course = await prisma.course.create({
      data: {
        title: `Smoke Step 6 Course ${testSuffix}`,
        slug: `smoke-step6-course-${testSuffix}`,
        price: 250000,
        authorId: teacher.id,
        categoryId: category.id
      }
    })
    testCourseId = course.id

    const chapter = await prisma.chapter.create({
      data: {
        title: `Smoke Step 6 Chapter ${testSuffix}`,
        courseId: course.id,
        order: 1
      }
    })
    testChapterId = chapter.id

    const lesson = await prisma.lesson.create({
      data: {
        title: `Bài giảng: Vector Search và AI Chat ${testSuffix}`,
        slug: `smoke-step6-lesson-${testSuffix}`,
        courseId: course.id,
        chapterId: chapter.id,
        authorId: teacher.id,
        transcriptRefined: liveTranscript,
        transcript: liveTranscript,
        order: 1
      }
    })
    testLessonId = lesson.id

    // Enroll student in course
    const enrollment = await prisma.enrollment.create({
      data: {
        userId: student.id,
        courseId: course.id,
        status: 'ACTIVE'
      }
    })
    enrollmentId = enrollment.id
    console.log(`   -> Created lesson ID: ${testLessonId}`)
    console.log(`   -> Student enrolled successfully: ${student.id}`)

    // 3. Index Lesson Transcript via Step 04 pipeline (creates real vectors)
    console.log('\n3. Indexing lesson transcript with live Python SentenceTransformers service...')
    const indexResult = await indexLessonTranscriptService({
      lessonId: testLessonId
    })
    console.log('   -> Indexing result:', {
      status: indexResult.status,
      chunkCount: indexResult.chunkCount,
      model: indexResult.embeddingModel
    })
    assert.ok(indexResult.chunkCount >= 2, 'Should index at least 2 chunks')

    // 4. Create Student Conversation Session
    console.log('\n4. Creating student AI Tutor conversation session...')
    const session = await createStudentSessionService({
      userId: studentUserId,
      lessonId: testLessonId,
      title: 'Cuộc trò chuyện mới'
    })
    sessionId = session.id
    console.log('   -> Session created:', {
      id: session.id,
      title: session.title,
      isActive: session.isActive
    })
    assert.ok(session.id)
    assert.strictEqual(session.isActive, true)

    // 5. Ask First Real Question with Real Sentence Transformers + pgvector + Gemini
    console.log('\n5. Submitting Question 1 to live RAG Chat Pipeline...')
    const question1 = 'Sentence Transformers và PostgreSQL pgvector kết hợp với nhau như thế nào trong AI Tutor?'
    console.log(`   -> Student asks: "${question1}"`)

    const startTime1 = Date.now()
    const result1 = await postStudentMessageService({
      userId: studentUserId,
      sessionId,
      content: question1
    })
    const duration1 = Date.now() - startTime1

    console.log(`   -> Response received in ${duration1} ms:`)
    console.log('   User message ID:', result1.userMessage.id)
    console.log('   Assistant message ID:', result1.assistantMessage.id)
    console.log('   Assistant answer preview:', result1.assistantMessage.content.slice(0, 200) + '...')
    console.log('   Citations count:', result1.assistantMessage.citations.length)
    if (result1.assistantMessage.citations.length > 0) {
      console.log('   First citation snippet:', result1.assistantMessage.citations[0].snippet)
      console.log('   Timestamp:', `${result1.assistantMessage.citations[0].startTimeFormatted} -> ${result1.assistantMessage.citations[0].endTimeFormatted}`)
    }

    assert.ok(result1.userMessage.id)
    assert.strictEqual(result1.userMessage.role, 'user')
    assert.ok(result1.assistantMessage.id)
    assert.strictEqual(result1.assistantMessage.role, 'assistant')
    assert.ok(result1.assistantMessage.content.length > 30)
    assert.ok(!result1.assistantMessage.content.includes('[CHUNK:'), 'Clean text must not contain chunk tags')
    assert.ok(result1.assistantMessage.citations.length >= 1, 'Live RAG must produce citations')

    // 6. Submit Follow-Up Multi-Turn Question
    console.log('\n6. Submitting Follow-Up Question 2 (Multi-Turn Context Test)...')
    const question2 = 'Mô hình sinh ra bao nhiêu chiều vector?'
    console.log(`   -> Student asks: "${question2}"`)

    const startTime2 = Date.now()
    const result2 = await postStudentMessageService({
      userId: studentUserId,
      sessionId,
      content: question2
    })
    const duration2 = Date.now() - startTime2

    console.log(`   -> Multi-turn response received in ${duration2} ms:`)
    console.log('   Assistant answer preview:', result2.assistantMessage.content.slice(0, 200) + '...')
    console.log('   Citations count:', result2.assistantMessage.citations.length)

    assert.ok(result2.assistantMessage.content.includes('384') || result2.assistantMessage.content.toLowerCase().includes('chiều'))

    // 7. Verify Chronological Message Retrieval
    console.log('\n7. Retrieving session details and chronological message history...')
    const sessionDetails = await getStudentSessionDetailsService({
      userId: studentUserId,
      sessionId
    })

    console.log('   Session title auto-updated to:', sessionDetails.session.title)
    console.log('   Total messages in session:', sessionDetails.messages.length)
    assert.strictEqual(sessionDetails.messages.length, 4)
    assert.strictEqual(sessionDetails.messages[0].role, 'user')
    assert.strictEqual(sessionDetails.messages[1].role, 'assistant')
    assert.strictEqual(sessionDetails.messages[2].role, 'user')
    assert.strictEqual(sessionDetails.messages[3].role, 'assistant')

    // 8. Test Soft Delete (Archive)
    console.log('\n8. Soft-deleting (archiving) session...')
    const archiveResult = await deleteStudentSessionService({
      userId: studentUserId,
      sessionId,
      permanent: false
    })
    assert.strictEqual(archiveResult.action, 'ARCHIVED')

    const activeList = await listStudentSessionsService({
      userId: studentUserId,
      lessonId: testLessonId,
      status: 'active'
    })
    assert.strictEqual(activeList.total, 0, 'Active list should exclude archived session')

    const allList = await listStudentSessionsService({
      userId: studentUserId,
      lessonId: testLessonId,
      status: 'all'
    })
    assert.strictEqual(allList.total, 1, 'All list should include archived session')

    // 9. Permanent Deletion
    console.log('\n9. Permanently deleting session with cascade...')
    const deleteResult = await deleteStudentSessionService({
      userId: studentUserId,
      sessionId,
      permanent: true
    })
    assert.strictEqual(deleteResult.action, 'DELETED')

    const countInDb = await prisma.aiTutorSession.count({ where: { id: sessionId } })
    assert.strictEqual(countInDb, 0)

    console.log('\n====================================================================')
    console.log('✅ ALL STEP 06 LIVE E2E SMOKE TESTS PASSED!')
    console.log('   (Python MiniLM embeddings + PostgreSQL pgvector + Gemini + Sessions/Messages DB)')
    console.log('====================================================================\n')
  } finally {
    console.log('🧹 Cleaning up live smoke test fixtures in PostgreSQL...')
    if (sessionId) {
      await prisma.aiTutorMessage.deleteMany({ where: { sessionId } }).catch(() => {})
      await prisma.aiTutorSession.deleteMany({ where: { id: sessionId } }).catch(() => {})
    }
    if (testLessonId) {
      await prisma.aiTutorMessage.deleteMany({ where: { session: { lessonId: testLessonId } } }).catch(() => {})
      await prisma.aiTutorSession.deleteMany({ where: { lessonId: testLessonId } }).catch(() => {})
      await prisma.lessonChunk.deleteMany({ where: { lessonId: testLessonId } }).catch(() => {})
      await prisma.aiTutorIndexState.deleteMany({ where: { lessonId: testLessonId } }).catch(() => {})
      await prisma.lesson.delete({ where: { id: testLessonId } }).catch(() => {})
    }
    if (enrollmentId) {
      await prisma.enrollment.delete({ where: { id: enrollmentId } }).catch(() => {})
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
    if (studentUserId) {
      await prisma.user.delete({ where: { id: studentUserId } }).catch(() => {})
    }
    if (teacherUserId) {
      await prisma.user.delete({ where: { id: teacherUserId } }).catch(() => {})
    }
    console.log('Cleanup finished.')
  }
}

runStep06E2ESmoke().catch((err) => {
  console.error('❌ E2E Smoke test failed:', err)
  process.exit(1)
})

