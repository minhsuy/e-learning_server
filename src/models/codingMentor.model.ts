import { z } from 'zod'

/**
 * TMDEMY — ZOD APPLICATION DOMAIN MODEL: AI SOCRATIC CODE MENTOR (MENTOR-01)
 *
 * Single Source of Truth for AI Code Mentor schemas, Bonus XP constants,
 * and structured JSON response contracts across Service, Prompt Guardrail, and Controller layers.
 */

// ==========================================
// 1. BUSINESS CONSTANTS
// ==========================================

export const CODING_MENTOR_PROMPT_VERSION = 'v1'
export const MAX_STUDENT_CODE_CHARS_FOR_MENTOR = 12000
export const MIN_CLEAN_CODE_SCORE_FOR_BONUS = 8

/**
 * Fixed Clean Code & Optimal Complexity Bonus XP by exercise difficulty.
 * NEVER decided by the LLM — always computed deterministically on the backend.
 */
export const CLEAN_CODE_BONUS_XP = {
  EASY: 5,
  MEDIUM: 10,
  HARD: 15
} as const

export const DEFAULT_AI_CODE_MENTOR_TIMEOUT_MS = 15000
export const DEFAULT_AI_CODE_MENTOR_DAILY_LIMIT = 25

export const CodingMentorModeValues = {
  SOCRATIC_DEBUG: 'SOCRATIC_DEBUG',
  CLEAN_CODE_REVIEW: 'CLEAN_CODE_REVIEW'
} as const

export type CodingMentorModeValue = (typeof CodingMentorModeValues)[keyof typeof CodingMentorModeValues]

// ==========================================
// 2. MODE 1: SOCRATIC DEBUG & OPTIMIZATION
// ==========================================

export const SocraticErrorCategorySchema = z.enum([
  'ALGORITHMIC_COMPLEXITY',
  'LOGIC_EDGE_CASE',
  'RUNTIME_BUG',
  'SYNTAX_ERROR'
])

export type SocraticErrorCategory = z.infer<typeof SocraticErrorCategorySchema>

export const SocraticDebugFeedbackSchema = z.object({
  mode: z.literal('SOCRATIC_DEBUG'),
  diagnosis: z.object({
    summary: z.string().trim().min(10).max(1200),
    errorCategory: SocraticErrorCategorySchema,
    suspectedArea: z.object({
      lineRange: z.string().trim().max(40).nullable(),
      construct: z.string().trim().min(2).max(240)
    })
  }),
  socraticQuestions: z.array(z.string().trim().min(10).max(500)).min(2).max(3),
  nextStepHint: z.string().trim().min(10).max(600),
  complexity: z.object({
    currentTime: z.string().trim().min(1).max(64),
    currentSpace: z.string().trim().min(1).max(64),
    targetTime: z.string().trim().min(1).max(64),
    targetSpace: z.string().trim().min(1).max(64)
  })
})

export type SocraticDebugFeedback = z.infer<typeof SocraticDebugFeedbackSchema>

// ==========================================
// 3. MODE 2: CLEAN CODE & COMPLEXITY REVIEW
// ==========================================

export const RefactoringSuggestionSchema = z.object({
  title: z.string().trim().min(3).max(160),
  detail: z.string().trim().min(8).max(600),
  lineRange: z.string().trim().max(40).nullable()
})

export type RefactoringSuggestion = z.infer<typeof RefactoringSuggestionSchema>

export const CleanCodeReviewFeedbackSchema = z.object({
  mode: z.literal('CLEAN_CODE_REVIEW'),
  scorecard: z.object({
    cleanCodeScore: z.number().int().min(1).max(10),
    maxScore: z.literal(10),
    isOptimalComplexity: z.boolean(),
    estimatedTimeComplexity: z.string().trim().min(1).max(64),
    estimatedSpaceComplexity: z.string().trim().min(1).max(64),
    summary: z.string().trim().min(10).max(1200)
  }),
  strengths: z.array(z.string().trim().min(4).max(400)).min(1).max(4),
  refactoringSuggestions: z.array(RefactoringSuggestionSchema).max(3)
})

export type CleanCodeReviewFeedback = z.infer<typeof CleanCodeReviewFeedbackSchema>

export type CodingMentorFeedbackPayload = SocraticDebugFeedback | CleanCodeReviewFeedback

// ==========================================
// 4. API RESPONSE CONTRACT TYPES
// ==========================================

export interface CodingMentorBonusXpDto {
  eligible: boolean
  awarded: number
  alreadyClaimed: boolean
  reason?: string
}

export interface CodingMentorMetaDto {
  modelId: string
  promptVersion: string
  latencyMs: number | null
  createdAt: Date
  dailyQuotaUsed?: number
  dailyQuotaLimit?: number
}

export type CodingMentorResponseDto = (SocraticDebugFeedback | CleanCodeReviewFeedback) & {
  id: string
  submissionId: string
  exerciseId: string
  cached: boolean
  bonusXp: CodingMentorBonusXpDto
  meta: CodingMentorMetaDto
}
