import assert from 'assert'
import {
  computeTranscriptContentHash,
  isIndexStateIdempotent
} from '~/utils/aiTutorHash'
import {
  indexTranscriptRequestSchema,
  indexTranscriptResponseSchema,
  vector384Schema,
  transcriptChunkItemSchema
} from '~/models/aiTutor.model'
import {
  AiTutorClientError,
  AiTutorConnectionError,
  AiTutorResponseError,
  AiTutorTimeoutError,
  AiTutorValidationError
} from '~/services/aiTutorClient.service'

/**
 * TMDEMY — AI TUTOR STEP 04 UNIT TEST SUITE
 *
 * Covers:
 * - Deterministic SHA-256 canonical hashing & normalization
 * - Idempotency decision logic
 * - Zod schema validation & vector constraints
 * - Client error handling & retry classification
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

async function runUnitTests() {
  console.log('====================================================================')
  console.log('🧪 TMDEMY — AI TUTOR STEP 04: UNIT TEST SUITE')
  console.log('====================================================================\n')

  // ------------------------------------------------------------------
  // GROUP 1: Deterministic Content Hashing
  // ------------------------------------------------------------------
  console.log('📦 GROUP 1: Canonical SHA-256 Content Hashing')

  try {
    const text1 = 'Chào các bạn đến với khóa học React.'
    const text2 = 'Chào các bạn đến với khóa học React.'
    const hash1 = computeTranscriptContentHash({
      transcript: text1,
      model: 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2',
      maxTokensPerChunk: 150
    })
    const hash2 = computeTranscriptContentHash({
      transcript: text2,
      model: 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2',
      maxTokensPerChunk: 150
    })

    assert.strictEqual(hash1, hash2, 'Identical inputs must yield identical hash')
    assert.strictEqual(hash1.length, 64, 'Hash must be 64-char hex string')
    assert.strictEqual(/^[0-9a-f]{64}$/.test(hash1), true, 'Hash must be lowercase hex')
    pass('Determinism: Identical inputs produce identical SHA-256 hex string')
  } catch (err) {
    fail('Determinism: Identical inputs', err)
  }

  try {
    const crlfText = 'Dòng 1\r\nDòng 2\r\n'
    const lfText = '  Dòng 1\nDòng 2  '
    const hashCRLF = computeTranscriptContentHash({
      transcript: crlfText,
      model: 'model-a',
      maxTokensPerChunk: 150
    })
    const hashLF = computeTranscriptContentHash({
      transcript: lfText,
      model: 'model-a',
      maxTokensPerChunk: 150
    })

    assert.strictEqual(hashCRLF, hashLF, 'CRLF and whitespace variations must be normalized')
    pass('Normalization: CRLF line endings and surrounding whitespace normalized')
  } catch (err) {
    fail('Normalization: CRLF', err)
  }

  try {
    const baseText = 'Nội dung bài giảng'
    const h1 = computeTranscriptContentHash({ transcript: baseText, model: 'model-a', maxTokensPerChunk: 150 })
    const h2 = computeTranscriptContentHash({ transcript: baseText, model: 'model-b', maxTokensPerChunk: 150 })
    const h3 = computeTranscriptContentHash({ transcript: baseText, model: 'model-a', maxTokensPerChunk: 100 })
    const h4 = computeTranscriptContentHash({ transcript: baseText, model: 'model-a', maxTokensPerChunk: 150, pipelineVersion: 'v2' })

    assert.notStrictEqual(h1, h2, 'Different model must yield different hash')
    assert.notStrictEqual(h1, h3, 'Different chunk size must yield different hash')
    assert.notStrictEqual(h1, h4, 'Different pipeline version must yield different hash')
    pass('Sensitivity: Hash diverges on model, chunk size, or pipeline version changes')
  } catch (err) {
    fail('Sensitivity', err)
  }

  // ------------------------------------------------------------------
  // GROUP 2: Idempotency Logic
  // ------------------------------------------------------------------
  console.log('\n📦 GROUP 2: Idempotency Decision Logic')

  const validHash = 'a'.repeat(64)
  const activeModel = 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2'

  try {
    const state = {
      status: 'COMPLETED',
      contentHash: validHash,
      embeddingModel: activeModel,
      chunkCount: 12
    }
    const canSkip = isIndexStateIdempotent(state, validHash, activeModel, 12)
    assert.strictEqual(canSkip, true)
    pass('Valid completed state with matching hash, model, and chunk count allows skip')
  } catch (err) {
    fail('Valid completed state skip', err)
  }

  try {
    const state = {
      status: 'COMPLETED',
      contentHash: 'old_hash'.padEnd(64, '0'),
      embeddingModel: activeModel,
      chunkCount: 12
    }
    const canSkip = isIndexStateIdempotent(state, validHash, activeModel, 12)
    assert.strictEqual(canSkip, false)
    pass('Mismatched content hash rejects skip (triggers reindexing)')
  } catch (err) {
    fail('Mismatched content hash', err)
  }

  try {
    const state = {
      status: 'COMPLETED',
      contentHash: validHash,
      embeddingModel: 'old-model',
      chunkCount: 12
    }
    const canSkip = isIndexStateIdempotent(state, validHash, activeModel, 12)
    assert.strictEqual(canSkip, false)
    pass('Mismatched embedding model rejects skip')
  } catch (err) {
    fail('Mismatched embedding model', err)
  }

  try {
    const state = {
      status: 'PROCESSING',
      contentHash: validHash,
      embeddingModel: activeModel,
      chunkCount: 12
    }
    const canSkip = isIndexStateIdempotent(state, validHash, activeModel, 12)
    assert.strictEqual(canSkip, false)
    pass('Non-completed state (PROCESSING) rejects skip')
  } catch (err) {
    fail('PROCESSING state rejects skip', err)
  }

  try {
    const state = {
      status: 'FAILED',
      contentHash: validHash,
      embeddingModel: activeModel,
      chunkCount: 0
    }
    const canSkip = isIndexStateIdempotent(state, validHash, activeModel, 0)
    assert.strictEqual(canSkip, false)
    pass('FAILED status rejects skip (allows safe retry)')
  } catch (err) {
    fail('FAILED status rejects skip', err)
  }

  try {
    const state = {
      status: 'COMPLETED',
      contentHash: validHash,
      embeddingModel: activeModel,
      chunkCount: 12
    }
    // DB has 0 chunks despite state claiming 12
    const canSkip = isIndexStateIdempotent(state, validHash, activeModel, 0)
    assert.strictEqual(canSkip, false)
    pass('State-DB chunk count inconsistency rejects skip')
  } catch (err) {
    fail('State-DB chunk count inconsistency', err)
  }

  // ------------------------------------------------------------------
  // GROUP 3: Zod Schemas & Vector Validations
  // ------------------------------------------------------------------
  console.log('\n📦 GROUP 3: Zod Schema & Vector Bounds Validations')

  try {
    const validVector = Array.from({ length: 384 }, (_, i) => i * 0.001)
    const res = vector384Schema.safeParse(validVector)
    assert.strictEqual(res.success, true)
    pass('vector384Schema accepts valid 384-element float array')
  } catch (err) {
    fail('vector384Schema accepts valid array', err)
  }

  try {
    const shortVector = Array.from({ length: 383 }, () => 0.1)
    const longVector = Array.from({ length: 768 }, () => 0.1)
    assert.strictEqual(vector384Schema.safeParse(shortVector).success, false)
    assert.strictEqual(vector384Schema.safeParse(longVector).success, false)
    pass('vector384Schema rejects vectors with lengths != 384 (383, 768)')
  } catch (err) {
    fail('vector384Schema rejects invalid lengths', err)
  }

  try {
    const nanVector = Array.from({ length: 384 }, (_, i) => (i === 10 ? NaN : 0.05))
    const infVector = Array.from({ length: 384 }, (_, i) => (i === 20 ? Infinity : 0.05))
    assert.strictEqual(vector384Schema.safeParse(nanVector).success, false)
    assert.strictEqual(vector384Schema.safeParse(infVector).success, false)
    pass('vector384Schema strictly rejects NaN and Infinity vector values')
  } catch (err) {
    fail('vector384Schema rejects NaN/Infinity', err)
  }

  try {
    const validChunk = {
      chunkIndex: 0,
      content: 'Hello world',
      startTime: 10.0,
      endTime: 25.5,
      embedding: Array.from({ length: 384 }, () => 0.05)
    }
    assert.strictEqual(transcriptChunkItemSchema.safeParse(validChunk).success, true)
    pass('transcriptChunkItemSchema accepts valid chunk')
  } catch (err) {
    fail('transcriptChunkItemSchema valid chunk', err)
  }

  try {
    const invertedTimeChunk = {
      chunkIndex: 0,
      content: 'Hello world',
      startTime: 30.0,
      endTime: 10.0, // endTime < startTime
      embedding: Array.from({ length: 384 }, () => 0.05)
    }
    assert.strictEqual(transcriptChunkItemSchema.safeParse(invertedTimeChunk).success, false)
    pass('transcriptChunkItemSchema rejects endTime < startTime')
  } catch (err) {
    fail('transcriptChunkItemSchema rejects inverted times', err)
  }

  try {
    const validResponse = {
      success: true,
      lessonId: 'lesson-123',
      chunkCount: 1,
      chunks: [
        {
          chunkIndex: 0,
          content: 'Hello world',
          startTime: 0.0,
          endTime: 10.0,
          embedding: Array.from({ length: 384 }, () => 0.05)
        }
      ]
    }
    assert.strictEqual(indexTranscriptResponseSchema.safeParse(validResponse).success, true)
    pass('indexTranscriptResponseSchema accepts complete valid response')
  } catch (err) {
    fail('indexTranscriptResponseSchema valid response', err)
  }

  try {
    const mismatchedResponse = {
      success: true,
      lessonId: 'lesson-123',
      chunkCount: 5, // claims 5 but array has 1
      chunks: [
        {
          chunkIndex: 0,
          content: 'Hello world',
          startTime: 0.0,
          endTime: 10.0,
          embedding: Array.from({ length: 384 }, () => 0.05)
        }
      ]
    }
    assert.strictEqual(indexTranscriptResponseSchema.safeParse(mismatchedResponse).success, false)
    pass('indexTranscriptResponseSchema rejects chunkCount mismatch with array length')
  } catch (err) {
    fail('indexTranscriptResponseSchema chunkCount mismatch', err)
  }

  // ------------------------------------------------------------------
  // GROUP 4: Client Error Classes & Retry Classification
  // ------------------------------------------------------------------
  console.log('\n📦 GROUP 4: Client Error Hierarchy & Retry Classification')

  try {
    const connErr = new AiTutorConnectionError('ECONNREFUSED 127.0.0.1:8001')
    assert.strictEqual(connErr.statusCode, 503)
    assert.strictEqual(connErr.isRetryable, true)
    pass('AiTutorConnectionError is classified as 503 retryable')

    const timeoutErr = new AiTutorTimeoutError(30000)
    assert.strictEqual(timeoutErr.statusCode, 504)
    assert.strictEqual(timeoutErr.isRetryable, true)
    pass('AiTutorTimeoutError is classified as 504 retryable')

    const validationErr = new AiTutorValidationError('Invalid dimensions')
    assert.strictEqual(validationErr.statusCode, 502)
    assert.strictEqual(validationErr.isRetryable, false)
    pass('AiTutorValidationError is classified as 502 non-retryable')

    const serverErr = new AiTutorResponseError(503, 'Service unavailable')
    assert.strictEqual(serverErr.isRetryable, true)
    const clientErr = new AiTutorResponseError(422, 'Unprocessable Entity')
    assert.strictEqual(clientErr.isRetryable, false)
    pass('AiTutorResponseError correctly differentiates 503 retryable vs 422 non-retryable')
  } catch (err) {
    fail('Client error classification', err)
  }

  console.log(`\n====================================================================`)
  console.log(`📊 UNIT TEST RESULTS: ${totalPassed} PASSED, ${totalFailed} FAILED`)
  console.log(`====================================================================`)

  if (totalFailed > 0) {
    process.exit(1)
  }
}

runUnitTests().catch((err) => {
  console.error('Fatal test runner error:', err)
  process.exit(1)
})

