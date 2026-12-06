import dotenv from 'dotenv'

dotenv.config()

/**
 * TMDEMY — AI TUTOR CONFIGURATION (STEP 04)
 *
 * Centralized configuration loader for the Lesson Transcript Indexing Pipeline
 * and RAG vector search parameters.
 */

export interface AiTutorConfig {
  serviceUrl: string
  apiKey: string
  indexTimeoutMs: number
  maxTokensPerChunk: number
  embeddingDimensions: number
  embeddingModel: string
  staleLockTimeoutMs: number
  ragTopK: number
  ragMinSimilarity: number
  ragMaxContextChars: number
  geminiTimeoutMs: number
  geminiMaxOutputTokens: number
  queryRewriteEnabled: boolean
  queryRewriteTimeoutMs: number
}

/**
 * Validates and retrieves the AI Tutor configuration.
 */
export function getAiTutorConfig(): AiTutorConfig {
  const rawUrl = process.env.AI_SERVICE_URL?.trim() || 'http://127.0.0.1:8001'

  let serviceUrl: string
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`AI_SERVICE_URL must use HTTP or HTTPS protocol, got: ${parsed.protocol}`)
    }
    serviceUrl = parsed.origin + parsed.pathname.replace(/\/+$/, '')
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(`Invalid AI_SERVICE_URL: ${msg}`)
  }

  const apiKey = process.env.AI_SERVICE_API_KEY?.trim() || ''

  // Configurable request timeout for transcript indexing (default: 120s = 2 minutes)
  const rawTimeout = Number(process.env.AI_TUTOR_INDEX_TIMEOUT_MS)
  const indexTimeoutMs = !isNaN(rawTimeout) && rawTimeout >= 5000 && rawTimeout <= 600000
    ? rawTimeout
    : 120000

  // Target token budget per chunk (default: 150 tokens, matching Python service default)
  const rawMaxTokens = Number(process.env.AI_TUTOR_MAX_TOKENS_PER_CHUNK)
  const maxTokensPerChunk = !isNaN(rawMaxTokens) && rawMaxTokens >= 20 && rawMaxTokens <= 1000
    ? rawMaxTokens
    : 150

  // Embedding dimensions (strict invariant: 384)
  const embeddingDimensions = 384

  // Embedding model identifier
  const embeddingModel =
    process.env.AI_TUTOR_EMBEDDING_MODEL?.trim() ||
    'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2'

  // Stale lock expiration threshold for crashed/interrupted processing (default: 5 minutes)
  const rawStaleLock = Number(process.env.AI_TUTOR_STALE_LOCK_TIMEOUT_MS)
  const staleLockTimeoutMs = !isNaN(rawStaleLock) && rawStaleLock >= 30000 && rawStaleLock <= 1800000
    ? rawStaleLock
    : 300000

  // RAG Top-K retrieved chunks (default: 5, range: 1 - 20)
  const rawTopK = Number(process.env.AI_TUTOR_RAG_TOP_K)
  const ragTopK = !isNaN(rawTopK) && rawTopK >= 1 && rawTopK <= 20
    ? rawTopK
    : 5

  // RAG minimum cosine similarity threshold (default: 0.35, range: 0.0 - 1.0)
  const rawMinSim = Number(process.env.AI_TUTOR_RAG_MIN_SIMILARITY)
  const ragMinSimilarity = !isNaN(rawMinSim) && rawMinSim >= 0.0 && rawMinSim <= 1.0
    ? rawMinSim
    : 0.35

  // RAG maximum context characters passed to Gemini prompt (default: 12000, range: 1000 - 50000)
  const rawMaxContext = Number(process.env.AI_TUTOR_RAG_MAX_CONTEXT_CHARS)
  const ragMaxContextChars = !isNaN(rawMaxContext) && rawMaxContext >= 1000 && rawMaxContext <= 50000
    ? rawMaxContext
    : 12000

  // Gemini API request timeout for Q&A answer generation (default: 60s, range: 5000 - 180000)
  const rawGeminiTimeout = Number(process.env.AI_TUTOR_GEMINI_TIMEOUT_MS)
  const geminiTimeoutMs = !isNaN(rawGeminiTimeout) && rawGeminiTimeout >= 5000 && rawGeminiTimeout <= 180000
    ? rawGeminiTimeout
    : 60000

  // Gemini maximum output generation tokens (default: 1024, range: 128 - 4096)
  const rawMaxTokensOutput = Number(process.env.AI_TUTOR_GEMINI_MAX_OUTPUT_TOKENS)
  const geminiMaxOutputTokens = !isNaN(rawMaxTokensOutput) && rawMaxTokensOutput >= 128 && rawMaxTokensOutput <= 4096
    ? rawMaxTokensOutput
    : 1024

  // Conversational Query Rewriting configuration
  const queryRewriteEnabled =
    process.env.AI_TUTOR_QUERY_REWRITE_ENABLED?.toLowerCase() !== 'false'

  const rawRewriteTimeout = Number(process.env.AI_TUTOR_QUERY_REWRITE_TIMEOUT_MS)
  const queryRewriteTimeoutMs =
    !isNaN(rawRewriteTimeout) && rawRewriteTimeout >= 1000 && rawRewriteTimeout <= 60000
      ? rawRewriteTimeout
      : 10000

  return {
    serviceUrl,
    apiKey,
    indexTimeoutMs,
    maxTokensPerChunk,
    embeddingDimensions,
    embeddingModel,
    staleLockTimeoutMs,
    ragTopK,
    ragMinSimilarity,
    ragMaxContextChars,
    geminiTimeoutMs,
    geminiMaxOutputTokens,
    queryRewriteEnabled,
    queryRewriteTimeoutMs
  }
}

