import assert from 'assert'
import {
  createAiTutorSessionSchema,
  updateAiTutorSessionSchema,
  postStudentMessageSchema,
  listSessionsQuerySchema,
  listMessagesQuerySchema
} from '../src/models/aiTutor.model'
import {
  AiTutorAccessDeniedError,
  AiTutorLessonNotFoundError,
  AiTutorSessionNotFoundError,
  AiTutorSessionInactiveError,
  AiTutorChatValidationError
} from '../src/services/aiTutorChat.service'
import {
  buildAiTutorUserPrompt,
  extractAndValidateCitations
} from '../src/services/aiTutorPrompt'
import { RetrievedLessonChunk } from '../src/models/aiTutor.model'

async function runStep06UnitSuite() {
  console.log('====================================================================')
  console.log('🧪 TMDEMY — AI TUTOR STEP 06: CHAT API UNIT TEST SUITE')
  console.log('====================================================================\n')

  let passed = 0
  let failed = 0

  function test(description: string, fn: () => void) {
    try {
      fn()
      console.log(`  ✅ [PASS] ${description}`)
      passed++
    } catch (err: any) {
      console.error(`  ❌ [FAIL] ${description}:`, err.message)
      failed++
    }
  }

  // ==========================================
  // GROUP 1: Session Schemas Validation
  // ==========================================
  console.log('📦 GROUP 1: Session Schemas & Constraints')

  test('createAiTutorSessionSchema: empty body defaults title to "Cuộc trò chuyện mới"', () => {
    const result = createAiTutorSessionSchema.safeParse({})
    assert.strictEqual(result.success, true)
    if (result.success) {
      assert.strictEqual(result.data.title, 'Cuộc trò chuyện mới')
    }
  })

  test('createAiTutorSessionSchema: trims custom title within 150 characters', () => {
    const result = createAiTutorSessionSchema.safeParse({
      title: '  Hỏi về useEffect Cleanup  '
    })
    assert.strictEqual(result.success, true)
    if (result.success) {
      assert.strictEqual(result.data.title, 'Hỏi về useEffect Cleanup')
    }
  })

  test('createAiTutorSessionSchema: rejects empty string title', () => {
    const result = createAiTutorSessionSchema.safeParse({
      title: '   '
    })
    assert.strictEqual(result.success, false)
  })

  test('createAiTutorSessionSchema: rejects title exceeding 150 characters', () => {
    const result = createAiTutorSessionSchema.safeParse({
      title: 'a'.repeat(151)
    })
    assert.strictEqual(result.success, false)
  })

  test('updateAiTutorSessionSchema: accepts valid title modification', () => {
    const result = updateAiTutorSessionSchema.safeParse({
      title: 'Cập nhật tiêu đề mới'
    })
    assert.strictEqual(result.success, true)
    if (result.success) {
      assert.strictEqual(result.data.title, 'Cập nhật tiêu đề mới')
    }
  })

  test('updateAiTutorSessionSchema: accepts isActive toggle', () => {
    const result = updateAiTutorSessionSchema.safeParse({
      isActive: false
    })
    assert.strictEqual(result.success, true)
    if (result.success) {
      assert.strictEqual(result.data.isActive, false)
    }
  })

  test('updateAiTutorSessionSchema: rejects completely empty body', () => {
    const result = updateAiTutorSessionSchema.safeParse({})
    assert.strictEqual(result.success, false)
  })

  test('updateAiTutorSessionSchema: rejects empty title string', () => {
    const result = updateAiTutorSessionSchema.safeParse({
      title: '   '
    })
    assert.strictEqual(result.success, false)
  })

  // ==========================================
  // GROUP 2: Message & Query Schemas
  // ==========================================
  console.log('\n📦 GROUP 2: Message Submission & Pagination Schemas')

  test('postStudentMessageSchema: accepts valid content payload', () => {
    const result = postStudentMessageSchema.safeParse({
      content: 'Làm thế nào để tránh re-render không cần thiết trong React?'
    })
    assert.strictEqual(result.success, true)
    if (result.success) {
      assert.strictEqual(result.data.content, 'Làm thế nào để tránh re-render không cần thiết trong React?')
    }
  })

  test('postStudentMessageSchema: accepts question alias and optional retrieval params', () => {
    const result = postStudentMessageSchema.safeParse({
      question: 'Phân biệt useMemo và useCallback?',
      topK: 5,
      similarityThreshold: 0.65
    })
    assert.strictEqual(result.success, true)
    if (result.success) {
      assert.strictEqual(result.data.content, 'Phân biệt useMemo và useCallback?')
      assert.strictEqual(result.data.topK, 5)
      assert.strictEqual(result.data.similarityThreshold, 0.65)
    }
  })

  test('postStudentMessageSchema: rejects empty or whitespace-only message', () => {
    const res1 = postStudentMessageSchema.safeParse({ content: '' })
    const res2 = postStudentMessageSchema.safeParse({ content: '    ' })
    const res3 = postStudentMessageSchema.safeParse({ question: '    ' })
    assert.strictEqual(res1.success, false)
    assert.strictEqual(res2.success, false)
    assert.strictEqual(res3.success, false)
  })

  test('postStudentMessageSchema: rejects content exceeding 2000 characters', () => {
    const result = postStudentMessageSchema.safeParse({
      content: 'x'.repeat(2001)
    })
    assert.strictEqual(result.success, false)
  })

  test('listSessionsQuerySchema: defaults to page 1, limit 20, status all', () => {
    const result = listSessionsQuerySchema.safeParse({})
    assert.strictEqual(result.success, true)
    if (result.success) {
      assert.strictEqual(result.data.page, 1)
      assert.strictEqual(result.data.limit, 20)
      assert.strictEqual(result.data.status, 'all')
    }
  })

  test('listSessionsQuerySchema: coerces string query parameters into numbers and enum', () => {
    const result = listSessionsQuerySchema.safeParse({
      page: '3',
      limit: '15',
      status: 'active'
    })
    assert.strictEqual(result.success, true)
    if (result.success) {
      assert.strictEqual(result.data.page, 3)
      assert.strictEqual(result.data.limit, 15)
      assert.strictEqual(result.data.status, 'active')
    }
  })

  test('listSessionsQuerySchema: clamps/rejects invalid limit', () => {
    const res1 = listSessionsQuerySchema.safeParse({ limit: '0' })
    const res2 = listSessionsQuerySchema.safeParse({ limit: '51' })
    assert.strictEqual(res1.success, false)
    assert.strictEqual(res2.success, false)
  })

  test('listMessagesQuerySchema: defaults to page 1, limit 50', () => {
    const result = listMessagesQuerySchema.safeParse({})
    assert.strictEqual(result.success, true)
    if (result.success) {
      assert.strictEqual(result.data.page, 1)
      assert.strictEqual(result.data.limit, 50)
    }
  })

  // ==========================================
  // GROUP 3: Domain Error Status Codes & Codes
  // ==========================================
  console.log('\n📦 GROUP 3: Custom Domain Error Hierarchy')

  test('AiTutorAccessDeniedError produces 403 Forbidden', () => {
    const err = new AiTutorAccessDeniedError('Bạn chưa đăng ký khóa học này.')
    assert.strictEqual(err.statusCode, 403)
    assert.strictEqual(err.code, 'AI_TUTOR_ACCESS_DENIED')
    assert.strictEqual(err.message, 'Bạn chưa đăng ký khóa học này.')
  })

  test('AiTutorLessonNotFoundError produces 404 Not Found', () => {
    const err = new AiTutorLessonNotFoundError('Bài học không tồn tại.')
    assert.strictEqual(err.statusCode, 404)
    assert.strictEqual(err.code, 'AI_TUTOR_LESSON_NOT_FOUND')
  })

  test('AiTutorSessionNotFoundError produces 404 Not Found (privacy anti-enumeration)', () => {
    const err = new AiTutorSessionNotFoundError('Phiên hội thoại không tồn tại.')
    assert.strictEqual(err.statusCode, 404)
    assert.strictEqual(err.code, 'AI_TUTOR_SESSION_NOT_FOUND')
  })

  test('AiTutorSessionInactiveError produces 400 Bad Request', () => {
    const err = new AiTutorSessionInactiveError('Phiên hội thoại đã kết thúc.')
    assert.strictEqual(err.statusCode, 400)
    assert.strictEqual(err.code, 'AI_TUTOR_SESSION_INACTIVE')
  })

  test('AiTutorChatValidationError produces 400 Bad Request', () => {
    const err = new AiTutorChatValidationError('Dữ liệu không hợp lệ.')
    assert.strictEqual(err.statusCode, 400)
    assert.strictEqual(err.code, 'AI_TUTOR_CHAT_VALIDATION_ERROR')
  })

  // ==========================================
  // GROUP 4: Multi-Turn Conversation Prompt Construction
  // ==========================================
  console.log('\n📦 GROUP 4: Multi-Turn Prompt Generation & Context Formatting')

  const sampleChunks: RetrievedLessonChunk[] = [
    {
      id: 'chunk-uuid-1',
      lessonId: 'lesson-uuid-1',
      chunkIndex: 0,
      startTime: 10,
      endTime: 35,
      content: 'Hook useEffect cho phép đồng bộ component với các hệ thống bên ngoài.',
      similarity: 0.88
    }
  ]

  test('buildAiTutorUserPrompt includes <recent_conversation_history> when recentMessages is provided', () => {
    const prompt = buildAiTutorUserPrompt({
      lessonTitle: 'React Hooks Nâng Cao',
      courseTitle: 'Khóa Học React Master',
      chunks: sampleChunks,
      question: 'Nó hoạt động như thế nào?',
      recentMessages: [
        { role: 'user', content: 'Hook useEffect dùng để làm gì?' },
        { role: 'assistant', content: 'useEffect dùng để thực thi side-effects sau render.' }
      ]
    })

    assert.ok(prompt.includes('<recent_conversation_history>'))
    assert.ok(prompt.includes('Học viên: Hook useEffect dùng để làm gì?'))
    assert.ok(prompt.includes('Trợ lý AI: useEffect dùng để thực thi side-effects sau render.'))
    assert.ok(prompt.includes('<student_question>'))
    assert.ok(prompt.includes('Nó hoạt động như thế nào?'))
    assert.ok(prompt.includes('<retrieved_lesson_context>'))
    assert.ok(prompt.includes('chunk-uuid-1'))
  })

  test('buildAiTutorUserPrompt omits <recent_conversation_history> when recentMessages is empty or undefined', () => {
    const prompt1 = buildAiTutorUserPrompt({
      lessonTitle: 'React Hooks Nâng Cao',
      chunks: sampleChunks,
      question: 'useEffect là gì?'
    })
    assert.strictEqual(prompt1.includes('<recent_conversation_history>'), false)

    const prompt2 = buildAiTutorUserPrompt({
      lessonTitle: 'React Hooks Nâng Cao',
      chunks: sampleChunks,
      question: 'useEffect là gì?',
      recentMessages: []
    })
    assert.strictEqual(prompt2.includes('<recent_conversation_history>'), false)
  })

  test('extractAndValidateCitations extracts valid tags from multi-turn assistant answer', () => {
    const assistantAnswer = 'Như đã nói ở trên, useEffect thực thi side-effects [CHUNK:chunk-uuid-1].'
    const { cleanAnswer, citations } = extractAndValidateCitations(assistantAnswer, sampleChunks)

    assert.strictEqual(cleanAnswer, 'Như đã nói ở trên, useEffect thực thi side-effects.')
    assert.strictEqual(citations.length, 1)
    assert.strictEqual(citations[0].chunkId, 'chunk-uuid-1')
    assert.strictEqual(citations[0].startTime, 10)
    assert.strictEqual(citations[0].endTime, 35)
  })

  console.log('\n====================================================================')
  console.log(`📊 UNIT TEST RESULTS: ${passed} PASSED, ${failed} FAILED`)
  console.log('====================================================================\n')

  if (failed > 0) {
    process.exit(1)
  }
}

runStep06UnitSuite().catch((err) => {
  console.error('Fatal unit test error:', err)
  process.exit(1)
})
