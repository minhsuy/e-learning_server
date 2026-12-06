import crypto from 'crypto'

/**
 * TMDEMY — DETERMINISTIC TRANSCRIPT CONTENT HASHING (STEP 04)
 *
 * Implements deterministic SHA-256 canonical hashing across:
 * - Refined transcript text (normalized for CRLF / whitespace)
 * - Embedding model identifier
 * - Chunking token budget configuration
 * - Pipeline preprocessing schema version
 */

export interface TranscriptHashInput {
  transcript: string
  model: string
  maxTokensPerChunk: number
  pipelineVersion?: string
}

/**
 * Computes a deterministic 64-character lowercase SHA-256 hex digest.
 */
export function computeTranscriptContentHash({
  transcript,
  model,
  maxTokensPerChunk,
  pipelineVersion = 'v1'
}: TranscriptHashInput): string {
  // Normalize line endings to LF and trim surrounding whitespace
  const normalizedTranscript = (transcript || '').replace(/\r\n/g, '\n').trim()

  // Canonical payload with explicit key ordering
  const canonicalPayload = JSON.stringify({
    maxTokens: maxTokensPerChunk,
    model: model.trim(),
    transcript: normalizedTranscript,
    v: pipelineVersion
  })

  return crypto.createHash('sha256').update(canonicalPayload, 'utf8').digest('hex')
}

/**
 * Evaluates whether an existing indexing state allows a safe idempotent skip.
 * All four conditions must be satisfied:
 * 1. Status is COMPLETED
 * 2. Stored contentHash matches the new hash
 * 3. Stored embeddingModel matches the active model
 * 4. Stored chunkCount matches the actual chunk count in PostgreSQL
 */
export function isIndexStateIdempotent(
  existingState: {
    status: string
    contentHash: string
    embeddingModel: string
    chunkCount: number
  } | null,
  currentHash: string,
  targetModel: string,
  actualChunkCountInDb: number
): boolean {
  if (!existingState) return false
  if (existingState.status !== 'COMPLETED') return false
  if (existingState.contentHash !== currentHash) return false
  if (existingState.embeddingModel !== targetModel) return false
  if (existingState.chunkCount !== actualChunkCountInDb) return false
  // If stored chunkCount claims chunks exist but DB has 0 chunks, do not skip
  if (existingState.chunkCount > 0 && actualChunkCountInDb <= 0) return false

  return true
}

