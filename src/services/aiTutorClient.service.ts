import { getAiTutorConfig } from '~/config/aiTutor.config'
import {
  IndexTranscriptRequest,
  IndexTranscriptResponse,
  QueryRewriteRequest,
  QueryRewriteResponse,
  TextEmbeddingRequest,
  TextEmbeddingResponse,
  indexTranscriptRequestSchema,
  indexTranscriptResponseSchema,
  queryRewriteRequestSchema,
  queryRewriteResponseSchema,
  textEmbeddingRequestSchema,
  textEmbeddingResponseSchema
} from '~/models/aiTutor.model'

/**
 * TMDEMY — DEDICATED AI TUTOR EMBEDDING HTTP CLIENT (STEP 04)
 *
 * Communicates with the local FastAPI microservice (http://127.0.0.1:8001)
 * to request timestamp-aware semantic transcript chunking and 384-dimensional
 * dense vector embedding generation.
 *
 * Enforces:
 * - Internal X-API-Key service-to-service authentication
 * - Strict AbortController request timeouts
 * - Comprehensive Zod schema validation
 * - Semantic invariants (sequential chunkIndex, valid video timestamps, vector bounds)
 * - Zero raw transcript or API credential logging
 */

// ==========================================
// 1. CLIENT ERROR CLASSES
// ==========================================

export class AiTutorClientError extends Error {
  public readonly statusCode: number
  public readonly isRetryable: boolean

  constructor(message: string, statusCode = 500, isRetryable = false) {
    super(message)
    this.name = 'AiTutorClientError'
    this.statusCode = statusCode
    this.isRetryable = isRetryable
  }
}

export class AiTutorConnectionError extends AiTutorClientError {
  constructor(message: string) {
    super(`AI Microservice Connection Failure: ${message}`, 503, true)
    this.name = 'AiTutorConnectionError'
  }
}

export class AiTutorTimeoutError extends AiTutorClientError {
  constructor(timeoutMs: number) {
    super(`AI Microservice request timed out after ${timeoutMs}ms`, 504, true)
    this.name = 'AiTutorTimeoutError'
  }
}

export class AiTutorResponseError extends AiTutorClientError {
  public readonly detail?: unknown

  constructor(status: number, message: string, detail?: unknown) {
    super(`AI Microservice responded with HTTP ${status}: ${message}`, status, [502, 503, 504].includes(status))
    this.name = 'AiTutorResponseError'
    this.detail = detail
  }
}

export class AiTutorValidationError extends AiTutorClientError {
  constructor(reason: string) {
    super(`AI Microservice response validation failed: ${reason}`, 502, false)
    this.name = 'AiTutorValidationError'
  }
}

// ==========================================
// 2. CLIENT SERVICE IMPLEMENTATION
// ==========================================

export class AiTutorClientService {
  private customBaseUrl?: string
  private customTimeoutMs?: number

  constructor(customBaseUrl?: string, customTimeoutMs?: number) {
    this.customBaseUrl = customBaseUrl
    this.customTimeoutMs = customTimeoutMs
  }

  public getBaseUrl(): string {
    if (this.customBaseUrl) return this.customBaseUrl
    return getAiTutorConfig().serviceUrl
  }

  public setBaseUrl(url?: string): void {
    this.customBaseUrl = url
  }

  /**
   * Sends a refined lesson transcript to the Python microservice for semantic chunking
   * and dense vector embedding generation.
   */
  public async indexTranscript(
    params: IndexTranscriptRequest
  ): Promise<IndexTranscriptResponse> {
    // 1. Validate outgoing request payload
    const validatedRequest = indexTranscriptRequestSchema.parse(params)

    const config = getAiTutorConfig()
    const activeBaseUrl = this.getBaseUrl()
    const timeoutMs = this.customTimeoutMs || config.indexTimeoutMs
    const url = `${activeBaseUrl}/api/v1/embeddings/index-transcript`

    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    }
    if (config.apiKey) {
      headers['X-API-Key'] = config.apiKey
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)

    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          lessonId: validatedRequest.lessonId,
          transcriptMarkdown: validatedRequest.transcriptMarkdown,
          maxTokensPerChunk: validatedRequest.maxTokensPerChunk
        }),
        signal: controller.signal
      })
    } catch (err: unknown) {
      clearTimeout(timer)
      const error = err as Error
      if (error?.name === 'AbortError') {
        throw new AiTutorTimeoutError(timeoutMs)
      }
      throw new AiTutorConnectionError(error?.message || 'Failed to reach AI service')
    } finally {
      clearTimeout(timer)
    }

    // 2. Handle HTTP Errors
    if (!response.ok) {
      let errorBody: { detail?: unknown; message?: string } = {}
      try {
        errorBody = (await response.json()) as { detail?: unknown; message?: string }
      } catch {
        // Fallback if response is plain text or HTML
      }

      const detailMsg =
        typeof errorBody.detail === 'string'
          ? errorBody.detail
          : Array.isArray(errorBody.detail)
          ? JSON.stringify(errorBody.detail)
          : errorBody.message || response.statusText

      throw new AiTutorResponseError(response.status, detailMsg, errorBody.detail)
    }

    // 3. Parse JSON Response
    let rawJson: unknown
    try {
      rawJson = await response.json()
    } catch (jsonErr: any) {
      throw new AiTutorValidationError(`Invalid JSON response: ${jsonErr.message}`)
    }

    // 4. Schema Validation via Zod
    const parsed = indexTranscriptResponseSchema.safeParse(rawJson)
    if (!parsed.success) {
      const issueDetails = parsed.error.issues
        .map((iss) => `${iss.path.join('.')}: ${iss.message}`)
        .join('; ')
      throw new AiTutorValidationError(issueDetails)
    }

    const data = parsed.data

    // 5. Semantic Validation & Invariant Checks
    if (data.lessonId !== validatedRequest.lessonId) {
      throw new AiTutorValidationError(
        `Returned lessonId mismatch: expected "${validatedRequest.lessonId}", got "${data.lessonId}"`
      )
    }

    if (data.chunkCount !== data.chunks.length) {
      throw new AiTutorValidationError(
        `chunkCount mismatch: header claims ${data.chunkCount}, but chunks array has ${data.chunks.length}`
      )
    }

    // Verify sequential chunkIndex order and timestamp sanity
    for (let i = 0; i < data.chunks.length; i++) {
      const chunk = data.chunks[i]
      if (chunk.chunkIndex !== i) {
        throw new AiTutorValidationError(
          `Chunk order mismatch at index ${i}: expected chunkIndex ${i}, got ${chunk.chunkIndex}`
        )
      }

      if (chunk.startTime < 0) {
        throw new AiTutorValidationError(
          `Chunk ${i} has negative startTime: ${chunk.startTime}`
        )
      }

      if (chunk.endTime < chunk.startTime) {
        throw new AiTutorValidationError(
          `Chunk ${i} has invalid time range: start=${chunk.startTime}, end=${chunk.endTime}`
        )
      }

      if (chunk.embedding.length !== config.embeddingDimensions) {
        throw new AiTutorValidationError(
          `Chunk ${i} has incorrect vector dimension: expected ${config.embeddingDimensions}, got ${chunk.embedding.length}`
        )
      }
    }

    return data
  }

  /**
   * Vectorizes one or more search queries or text snippets using the local
   * Python embedding endpoint (POST /api/v1/embeddings/text).
   *
   * Enforces:
   * - 384 dimensions per vector
   * - Finite float numbers (no NaN, no Infinity)
   * - Model identifier consistency
   * - Input length validation
   * - Strict timeout and error categorization
   */
  public async generateTextEmbeddings(
    request: TextEmbeddingRequest,
    options?: { timeoutMs?: number; signal?: AbortSignal }
  ): Promise<TextEmbeddingResponse> {
    const config = getAiTutorConfig()
    const activeBaseUrl = this.getBaseUrl()

    // 1. Validate request payload
    const parsedRequest = textEmbeddingRequestSchema.safeParse(request)
    if (!parsedRequest.success) {
      const issueDetails = parsedRequest.error.issues
        .map((iss) => `${iss.path.join('.')}: ${iss.message}`)
        .join('; ')
      throw new AiTutorValidationError(`Invalid text embedding request: ${issueDetails}`)
    }

    const validatedRequest = parsedRequest.data
    const targetModel = validatedRequest.model || config.embeddingModel
    const payload = {
      texts: validatedRequest.texts,
      model: targetModel
    }

    const url = `${activeBaseUrl}/api/v1/embeddings/text`
    const effectiveTimeoutMs = options?.timeoutMs ?? Math.min(config.indexTimeoutMs, 30000)

    const controller = new AbortController()
    const timeoutHandle = setTimeout(() => {
      controller.abort()
    }, effectiveTimeoutMs)

    if (typeof timeoutHandle.unref === 'function') {
      timeoutHandle.unref()
    }

    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': config.apiKey
        },
        body: JSON.stringify(payload),
        signal: options?.signal || controller.signal
      })
    } catch (fetchErr: any) {
      clearTimeout(timeoutHandle)
      if (fetchErr.name === 'AbortError' || controller.signal.aborted) {
        throw new AiTutorTimeoutError(effectiveTimeoutMs)
      }
      throw new AiTutorConnectionError(fetchErr.message || 'Network request failed')
    } finally {
      clearTimeout(timeoutHandle)
    }

    // 2. Handle HTTP Errors
    if (!response.ok) {
      let errorBody: { detail?: unknown; message?: string } = {}
      try {
        errorBody = (await response.json()) as { detail?: unknown; message?: string }
      } catch {
        // Fallback
      }

      const detailMsg =
        typeof errorBody.detail === 'string'
          ? errorBody.detail
          : Array.isArray(errorBody.detail)
          ? JSON.stringify(errorBody.detail)
          : errorBody.message || response.statusText

      throw new AiTutorResponseError(response.status, detailMsg, errorBody.detail)
    }

    // 3. Parse JSON Response
    let rawJson: unknown
    try {
      rawJson = await response.json()
    } catch (jsonErr: any) {
      throw new AiTutorValidationError(`Invalid JSON response: ${jsonErr.message}`)
    }

    // 4. Schema Validation via Zod
    const parsedResponse = textEmbeddingResponseSchema.safeParse(rawJson)
    if (!parsedResponse.success) {
      const issueDetails = parsedResponse.error.issues
        .map((iss) => `${iss.path.join('.')}: ${iss.message}`)
        .join('; ')
      throw new AiTutorValidationError(`Text embedding schema validation failed: ${issueDetails}`)
    }

    const data = parsedResponse.data

    // 5. Invariant Checks
    if (data.embeddings.length !== validatedRequest.texts.length) {
      throw new AiTutorValidationError(
        `Embedding count mismatch: sent ${validatedRequest.texts.length} texts, received ${data.embeddings.length} embeddings`
      )
    }

    if (data.model !== targetModel) {
      throw new AiTutorValidationError(
        `Returned model mismatch: expected "${targetModel}", got "${data.model}"`
      )
    }

    for (let i = 0; i < data.embeddings.length; i++) {
      if (data.embeddings[i].length !== config.embeddingDimensions) {
        throw new AiTutorValidationError(
          `Embedding at index ${i} has invalid dimensions: expected ${config.embeddingDimensions}, got ${data.embeddings[i].length}`
        )
      }
    }

    return data
  }

  /**
   * Rewrites a conversational student question into a self-contained search query
   * by calling the Python microservice (POST /api/v1/queries/rewrite).
   *
   * Enforces:
   * - Fast-path return when history is empty
   * - Non-breaking fallback to original question on timeout, connection error, or schema mismatch
   * - Internal service-to-service X-API-Key authentication
   * - Zero raw student conversation logging
   */
  public async rewriteQuery(
    params: QueryRewriteRequest,
    options?: { timeoutMs?: number; signal?: AbortSignal }
  ): Promise<QueryRewriteResponse> {
    const config = getAiTutorConfig()
    const activeBaseUrl = this.getBaseUrl()

    // 1. Validate request payload
    const parsedRequest = queryRewriteRequestSchema.safeParse(params)
    if (!parsedRequest.success) {
      console.warn('[AI Tutor Client] Invalid query rewrite payload. Falling back to original question.')
      return {
        originalQuestion: params.question || '',
        rewrittenQuestion: params.question || '',
        wasRewritten: false
      }
    }

    const { question, history } = parsedRequest.data

    // 2. Fast-path: if history is empty, no reference resolution is possible
    if (!history || history.length === 0) {
      return {
        originalQuestion: question,
        rewrittenQuestion: question,
        wasRewritten: false
      }
    }

    // Fast-path: if feature is disabled via config
    if (!config.queryRewriteEnabled) {
      return {
        originalQuestion: question,
        rewrittenQuestion: question,
        wasRewritten: false
      }
    }

    const url = `${activeBaseUrl}/api/v1/queries/rewrite`
    const timeoutMs = options?.timeoutMs ?? config.queryRewriteTimeoutMs

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json'
      }
      if (config.apiKey) {
        headers['X-API-Key'] = config.apiKey
      }

      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ question, history }),
        signal: options?.signal || controller.signal
      })

      if (!response.ok) {
        console.warn(`[AI Tutor Client] Query rewrite returned HTTP ${response.status}. Falling back to original question.`)
        return {
          originalQuestion: question,
          rewrittenQuestion: question,
          wasRewritten: false
        }
      }

      const rawJson = await response.json()
      const parsed = queryRewriteResponseSchema.safeParse(rawJson)
      if (!parsed.success) {
        console.warn('[AI Tutor Client] Query rewrite response schema mismatch. Falling back to original question.')
        return {
          originalQuestion: question,
          rewrittenQuestion: question,
          wasRewritten: false
        }
      }

      return parsed.data
    } catch (err: any) {
      console.warn(`[AI Tutor Client] Query rewrite request failed (${err?.name || 'Error'}: ${err?.message}). Falling back to original question.`)
      return {
        originalQuestion: question,
        rewrittenQuestion: question,
        wasRewritten: false
      }
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Health check probe for the AI microservice.
   */
  public async checkHealth(): Promise<boolean> {
    const activeBaseUrl = this.getBaseUrl()
    const url = `${activeBaseUrl}/health`
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 3000)
      const res = await fetch(url, { signal: controller.signal })
      clearTimeout(timer)
      return res.ok
    } catch {
      return false
    }
  }
}

/**
 * Singleton instance of the AiTutorClientService.
 */
export const aiTutorClient = new AiTutorClientService()

