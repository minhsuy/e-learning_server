import { CodingMentorMode, Prisma } from '@prisma/client'
import { prisma, PrismaTransactionClient } from '~/config/prisma'

/**
 * TMDEMY — FUNCTIONAL REPOSITORY: AI SOCRATIC CODE MENTOR (MENTOR-01)
 *
 * Pure functional database operations for `coding_mentor_feedbacks` and
 * read-only submission context loading (explicitly omitting `referenceSolution`).
 * Conforms to AGENTS.md Functional Repository standards:
 * - Pure exported async functions
 * - No class, no `this`, no BaseRepository
 * - Prisma Client singleton from ~/config/prisma
 * - Transaction client support (tx?: PrismaTransactionClient)
 */

// ==========================================
// 1. PRISMA PROJECTION SELECT CONSTANTS
// ==========================================

export const CODING_MENTOR_FEEDBACK_SELECT = {
  id: true,
  submissionId: true,
  userId: true,
  exerciseId: true,
  mode: true,
  cleanCodeScore: true,
  isOptimalComplexity: true,
  timeComplexity: true,
  spaceComplexity: true,
  feedbackPayload: true,
  bonusXpAwarded: true,
  modelId: true,
  promptVersion: true,
  latencyMs: true,
  createdAt: true,
  updatedAt: true
} as const satisfies Prisma.CodingMentorFeedbackSelect

export type CodingMentorFeedbackRecord = Prisma.CodingMentorFeedbackGetPayload<{
  select: typeof CODING_MENTOR_FEEDBACK_SELECT
}>

/**
 * Loads submission context needed for AI Code Mentor evaluation.
 * SECURITY INVARIANT: Intentionally NEVER selects `referenceSolution` from either
 * `CodingExercise` or `CodingExerciseRevision`.
 */
export const SUBMISSION_FOR_MENTOR_SELECT = {
  id: true,
  exerciseId: true,
  revisionId: true,
  userId: true,
  sourceCode: true,
  language: true,
  status: true,
  score: true,
  maxScore: true,
  passedTests: true,
  totalTests: true,
  executionTime: true,
  memoryUsage: true,
  errorMessage: true,
  createdAt: true,
  completedAt: true,
  exercise: {
    select: {
      id: true,
      courseId: true,
      title: true,
      description: true,
      programmingLanguage: true,
      difficulty: true,
      timeLimit: true
    }
  },
  revision: {
    select: {
      id: true,
      version: true,
      title: true,
      description: true,
      executionContract: true,
      timeLimit: true
    }
  },
  results: {
    select: {
      id: true,
      testCaseId: true,
      status: true,
      actualOutput: true,
      executionTime: true,
      errorMessage: true,
      testCase: {
        select: {
          id: true,
          input: true,
          expectedOutput: true,
          isHidden: true,
          order: true
        }
      }
    },
    orderBy: {
      testCase: {
        order: 'asc'
      }
    }
  }
} as const satisfies Prisma.CodingSubmissionSelect

export type SubmissionForMentorPayload = Prisma.CodingSubmissionGetPayload<{
  select: typeof SUBMISSION_FOR_MENTOR_SELECT
}>

// ==========================================
// 2. QUERY & MUTATION FUNCTIONS
// ==========================================

export const findCodingMentorFeedbackBySubmissionId = async (
  submissionId: string,
  tx?: PrismaTransactionClient
): Promise<CodingMentorFeedbackRecord | null> => {
  const client = tx || prisma
  return client.codingMentorFeedback.findUnique({
    where: { submissionId },
    select: CODING_MENTOR_FEEDBACK_SELECT
  })
}

export const createCodingMentorFeedback = async (
  data: {
    submissionId: string
    userId: string
    exerciseId: string
    mode: CodingMentorMode
    cleanCodeScore?: number | null
    isOptimalComplexity?: boolean | null
    timeComplexity?: string | null
    spaceComplexity?: string | null
    feedbackPayload: Prisma.InputJsonValue
    bonusXpAwarded: number
    modelId: string
    promptVersion: string
    latencyMs?: number | null
  },
  tx?: PrismaTransactionClient
): Promise<CodingMentorFeedbackRecord> => {
  const client = tx || prisma
  return client.codingMentorFeedback.create({
    data: {
      submissionId: data.submissionId,
      userId: data.userId,
      exerciseId: data.exerciseId,
      mode: data.mode,
      cleanCodeScore: data.cleanCodeScore ?? null,
      isOptimalComplexity: data.isOptimalComplexity ?? null,
      timeComplexity: data.timeComplexity ?? null,
      spaceComplexity: data.spaceComplexity ?? null,
      feedbackPayload: data.feedbackPayload,
      bonusXpAwarded: data.bonusXpAwarded,
      modelId: data.modelId,
      promptVersion: data.promptVersion,
      latencyMs: data.latencyMs ?? null
    },
    select: CODING_MENTOR_FEEDBACK_SELECT
  })
}

export const countUserDailyCodingMentorFeedbacks = async (
  userId: string,
  startOfDayUtc: Date,
  endOfDayUtc: Date,
  tx?: PrismaTransactionClient
): Promise<number> => {
  const client = tx || prisma
  return client.codingMentorFeedback.count({
    where: {
      userId,
      createdAt: {
        gte: startOfDayUtc,
        lte: endOfDayUtc
      }
    }
  })
}

export const findSubmissionForCodingMentor = async (
  submissionId: string,
  tx?: PrismaTransactionClient
): Promise<SubmissionForMentorPayload | null> => {
  const client = tx || prisma
  return client.codingSubmission.findUnique({
    where: { id: submissionId },
    select: SUBMISSION_FOR_MENTOR_SELECT
  })
}
