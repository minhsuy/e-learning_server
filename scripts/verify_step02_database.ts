import { prisma } from '~/config/prisma'
import { randomUUID } from 'crypto'

async function runVerification() {
  console.log('==========================================================')
  console.log('🚀 TMDEMY — AI TUTOR STEP 02 DATABASE VERIFICATION SUITE')
  console.log('==========================================================\n')

  let passedTests = 0
  let failedTests = 0

  function pass(name: string, detail?: string) {
    passedTests++
    console.log(`  ✅ [PASS] ${name}${detail ? ` (${detail})` : ''}`)
  }

  function fail(name: string, error: any) {
    failedTests++
    console.error(`  ❌ [FAIL] ${name}:`, error?.message || error)
  }

  // 1. Verify Extension Enabled
  console.log('📦 GROUP 1: pgvector Extension Verification')
  try {
    const ext: any[] = await prisma.$queryRawUnsafe(`SELECT extname, extversion FROM pg_extension WHERE extname = 'vector';`)
    if (ext.length > 0) {
      pass('pgvector extension is enabled', `Version: ${ext[0].extversion}`)
    } else {
      throw new Error('pgvector extension is not enabled in database.')
    }
  } catch (err) {
    fail('pgvector extension is enabled', err)
  }

  // 2. Verify Tables Exist
  console.log('\n📦 GROUP 2: AI Tutor Tables Verification')
  const expectedTables = ['lesson_chunks', 'ai_tutor_index_states', 'ai_tutor_sessions', 'ai_tutor_messages']
  try {
    const tables: any[] = await prisma.$queryRawUnsafe(`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = 'public' 
        AND table_name IN ('lesson_chunks', 'ai_tutor_index_states', 'ai_tutor_sessions', 'ai_tutor_messages');
    `)
    const foundTableNames = tables.map((t) => t.table_name)
    for (const t of expectedTables) {
      if (foundTableNames.includes(t)) {
        pass(`Table '${t}' exists`)
      } else {
        fail(`Table '${t}' exists`, new Error(`Missing table: ${t}`))
      }
    }
  } catch (err) {
    fail('Verify tables', err)
  }

  // Find a test user and lesson from existing DB to bind test records safely
  const sampleUser = await prisma.user.findFirst({ select: { id: true } })
  const sampleLesson = await prisma.lesson.findFirst({ select: { id: true, courseId: true } })

  if (!sampleUser || !sampleLesson) {
    console.warn('\n⚠️ No existing user or lesson found in development DB to bind test entities.')
    console.log(`\n==========================================================`)
    console.log(`📊 RESULTS: ${passedTests} PASSED, ${failedTests} FAILED`)
    console.log(`==========================================================`)
    return
  }

  const testLessonId = sampleLesson.id
  const testUserId = sampleUser.id
  const testContentHash = 'test_hash_' + Date.now()

  // 3. Test Vector(384) Insertion and Cosine Distance Query
  console.log('\n📦 GROUP 3: Vector(384) Insertion & Cosine Similarity')
  const testChunkId = randomUUID()
  const dummyEmbedding = Array.from({ length: 384 }, (_, i) => Math.sin(i)).map((v) => Number(v.toFixed(6)))
  const queryEmbedding = Array.from({ length: 384 }, (_, i) => Math.sin(i)).map((v) => Number(v.toFixed(6)))

  try {
    // Insert chunk with 384-dim vector
    await prisma.$queryRawUnsafe(`
      INSERT INTO lesson_chunks (
        id, lesson_id, chunk_index, content, start_time, end_time, 
        embedding, content_hash, embedding_model, created_at, updated_at
      ) VALUES (
        $1::uuid, $2::uuid, 0, 'Nội dung bài học test AI Tutor', 10.5, 25.0,
        $3::vector, $4, 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2', NOW(), NOW()
      );
    `, testChunkId, testLessonId, `[${dummyEmbedding.join(',')}]`, testContentHash)
    pass('Vector(384) insertion succeeded')

    // Cosine distance query
    const results: any[] = await prisma.$queryRawUnsafe(`
      SELECT id, content, start_time, end_time,
             1 - (embedding <=> $1::vector) AS cosine_similarity
      FROM lesson_chunks
      WHERE lesson_id = $2::uuid
      ORDER BY embedding <=> $1::vector ASC
      LIMIT 1;
    `, `[${queryEmbedding.join(',')}]`, testLessonId)

    if (results.length > 0 && Math.abs(results[0].cosine_similarity - 1.0) < 0.001) {
      pass('Cosine similarity query (<=> operator)', `Similarity: ${results[0].cosine_similarity.toFixed(4)}`)
    } else {
      fail('Cosine similarity query', new Error(`Unexpected similarity: ${results[0]?.cosine_similarity}`))
    }

    // Vector dimension mismatch rejection
    try {
      const invalidEmbedding = Array.from({ length: 768 }, () => 0.1)
      await prisma.$queryRawUnsafe(`
        INSERT INTO lesson_chunks (
          id, lesson_id, chunk_index, content, start_time, end_time, 
          embedding, content_hash, embedding_model, created_at, updated_at
        ) VALUES (
          $1::uuid, $2::uuid, 1, 'Invalid dimension chunk', 25.0, 40.0,
          $3::vector, $4, 'test-model', NOW(), NOW()
        );
      `, randomUUID(), testLessonId, `[${invalidEmbedding.join(',')}]`, testContentHash)
      fail('Dimension mismatch rejection', new Error('Database accepted 768-dim vector into vector(384)'))
    } catch {
      pass('Dimension mismatch rejection', 'Correctly rejected 768-dimensional vector into vector(384)')
    }
  } catch (err) {
    fail('Vector operations test', err)
  }

  // 4. Test Constraints & Index States
  console.log('\n📦 GROUP 4: Database Constraints & Integrity')
  try {
    // Unique constraint: (lesson_id, content_hash, chunk_index)
    try {
      await prisma.$queryRawUnsafe(`
        INSERT INTO lesson_chunks (
          id, lesson_id, chunk_index, content, start_time, end_time, 
          embedding, content_hash, embedding_model, created_at, updated_at
        ) VALUES (
          $1::uuid, $2::uuid, 0, 'Duplicate chunk index', 10.5, 25.0,
          $3::vector, $4, 'test-model', NOW(), NOW()
        );
      `, randomUUID(), testLessonId, `[${dummyEmbedding.join(',')}]`, testContentHash)
      fail('Unique constraint (lesson_id, content_hash, chunk_index)', new Error('Duplicate key accepted'))
    } catch {
      pass('Unique constraint (lesson_id, content_hash, chunk_index)', 'Duplicate rejected')
    }

    // Check constraint: end_time >= start_time
    try {
      await prisma.$queryRawUnsafe(`
        INSERT INTO lesson_chunks (
          id, lesson_id, chunk_index, content, start_time, end_time, 
          embedding, content_hash, embedding_model, created_at, updated_at
        ) VALUES (
          $1::uuid, $2::uuid, 2, 'Invalid timestamps', 50.0, 20.0,
          $3::vector, $4, 'test-model', NOW(), NOW()
        );
      `, randomUUID(), testLessonId, `[${dummyEmbedding.join(',')}]`, testContentHash)
      fail('Check constraint (end_time >= start_time)', new Error('Accepted end_time < start_time'))
    } catch {
      pass('Check constraint (end_time >= start_time)', 'Rejected invalid range')
    }

    // AiTutorIndexState creation
    const stateId = randomUUID()
    await prisma.$queryRawUnsafe(`
      INSERT INTO ai_tutor_index_states (
        id, lesson_id, content_hash, embedding_model, status, chunk_count, created_at, updated_at
      ) VALUES (
        $1::uuid, $2::uuid, $3, 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2', 'completed', 1, NOW(), NOW()
      );
    `, stateId, testLessonId, testContentHash)
    pass('AiTutorIndexState insertion succeeded')

    // Clean up test index state
    await prisma.$queryRawUnsafe(`DELETE FROM ai_tutor_index_states WHERE id = $1::uuid;`, stateId)
  } catch (err) {
    fail('Constraints and index states', err)
  }

  // 5. Test Sessions, Messages, JSONB Citations & Cascade Deletion
  console.log('\n📦 GROUP 5: Sessions, Messages & Cascade Deletion')
  try {
    const testSessionId = randomUUID()
    const testMessageId = randomUUID()
    const citationsJson = JSON.stringify([
      {
        chunkId: testChunkId,
        startTime: 10.5,
        endTime: 25.0,
        startTimeFormatted: '00:10',
        endTimeFormatted: '00:25',
        snippet: 'Nội dung bài học test AI Tutor'
      }
    ])

    // Create session
    await prisma.$queryRawUnsafe(`
      INSERT INTO ai_tutor_sessions (
        id, user_id, lesson_id, title, is_active, created_at, updated_at
      ) VALUES (
        $1::uuid, $2::uuid, $3::uuid, 'Test Session', true, NOW(), NOW()
      );
    `, testSessionId, testUserId, testLessonId)
    pass('AiTutorSession creation succeeded')

    // Create message with JSONB citations
    await prisma.$queryRawUnsafe(`
      INSERT INTO ai_tutor_messages (
        id, session_id, role, content, citations, prompt_tokens, completion_tokens, created_at
      ) VALUES (
        $1::uuid, $2::uuid, 'assistant', 'Câu trả lời từ AI Tutor', $3::jsonb, 120, 45, NOW()
      );
    `, testMessageId, testSessionId, citationsJson)
    pass('AiTutorMessage creation with JSONB citations succeeded')

    // Verify citation retrieval
    const msg: any[] = await prisma.$queryRawUnsafe(`
      SELECT citations->0->>'snippet' as snippet 
      FROM ai_tutor_messages 
      WHERE id = $1::uuid;
    `, testMessageId)
    if (msg.length > 0 && msg[0].snippet === 'Nội dung bài học test AI Tutor') {
      pass('JSONB citation querying', `Extracted snippet: "${msg[0].snippet}"`)
    } else {
      fail('JSONB citation querying', new Error('Failed to query JSONB citations'))
    }

    // Cascade deletion: Deleting session should delete message
    await prisma.$queryRawUnsafe(`DELETE FROM ai_tutor_sessions WHERE id = $1::uuid;`, testSessionId)
    const orphanMessages: any[] = await prisma.$queryRawUnsafe(`
      SELECT id FROM ai_tutor_messages WHERE id = $1::uuid;
    `, testMessageId)

    if (orphanMessages.length === 0) {
      pass('Cascade deletion (AiTutorSession -> AiTutorMessages)', 'Messages deleted automatically')
    } else {
      fail('Cascade deletion', new Error('Message remained after session deletion'))
    }
  } catch (err) {
    fail('Sessions and messages test', err)
  } finally {
    // Clean up test chunk
    await prisma.$queryRawUnsafe(`DELETE FROM lesson_chunks WHERE id = $1::uuid;`, testChunkId).catch(() => {})
  }

  console.log(`\n==========================================================`)
  console.log(`📊 RESULTS: ${passedTests} PASSED, ${failedTests} FAILED`)
  console.log(`==========================================================`)
}

runVerification()
  .catch((err) => {
    console.error('Verification runner error:', err)
    process.exit(1)
  })
  .finally(() => {
    prisma.$disconnect()
  })

