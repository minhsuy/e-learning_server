import { GoogleGenAI } from '@google/genai'
import { CodingMentorMode, Prisma, SubmissionStatus } from '@prisma/client'
import { getGeminiConfig, maskGeminiApiKey } from '~/config/gemini.config'
import { prisma } from '~/config/prisma'
import {
  CleanCodeReviewFeedback,
  CODING_MENTOR_PROMPT_VERSION,
  CodingMentorBonusXpDto,
  CodingMentorFeedbackPayload,
  CodingMentorModeValue,
  CodingMentorResponseDto,
  DEFAULT_AI_CODE_MENTOR_DAILY_LIMIT,
  DEFAULT_AI_CODE_MENTOR_TIMEOUT_MS,
  MIN_CLEAN_CODE_SCORE_FOR_BONUS,
  SocraticDebugFeedback
} from '~/models/codingMentor.model'
import { ExecutionContract } from '~/models/codeExecution.model'
import {
  CodingMentorFeedbackRecord,
  countUserDailyCodingMentorFeedbacks,
  createCodingMentorFeedback,
  findCodingMentorFeedbackBySubmissionId,
  findSubmissionForCodingMentor,
  SubmissionForMentorPayload
} from '~/repositories/codingMentor.repository'
import { findCourseById } from '~/repositories/course.repository'
import { findXPTransactionByEventKey } from '~/repositories/xp.repository'
import {
  buildCleanCodeReviewPrompt,
  buildCodingMentorSystemInstruction,
  buildSocraticDebugPrompt,
  HiddenFailedTestContext,
  HiddenTestSecretSource,
  PublicFailedTestContext,
  validateAndSanitizeMentorOutput
} from '~/services/codingMentorPrompt'
import { executeWithTransientRetry, sanitizeGeminiError } from '~/services/geminiClient.service'
import { getHoChiMinhDateString } from '~/services/streak.service'
import { awardCodingCleanCodeBonusXP, buildCodingCleanCodeBonusEventKey } from '~/services/xp.service'
import { ServiceResponse } from '~/types/type'
import { isValidUUID } from '~/utils/uuid'

/**
 * TMDEMY — AI SOCRATIC CODE MENTOR SERVICE (MENTOR-01)
 *
 * Orchestrates:
 * - Access control (submission owner, or Admin / Course Author in read-only mode)
 * - 1-1 PostgreSQL caching per `submissionId` (zero LLM cost & zero quota deduction on cache hits)
 * - In-flight singleflight deduplication (`Map<submissionId, Promise>`) against double-clicks/races
 * - PostgreSQL-backed daily quota enforcement (`Asia/Ho_Chi_Minh`, no Redis required)
 * - Zero-Trust prompting + post-generation output guardrail (zero hidden test leaks / zero spoilers)
 * - Idempotent Clean Code & Optimal Complexity Bonus XP keyed by `(userId, exerciseId)`
 */

const inFlightGenerations = new Map<string, Promise<ServiceResponse>>()

const INELIGIBLE_SUBMISSION_STATUSES = new Set<SubmissionStatus>([
  SubmissionStatus.PENDING,
  SubmissionStatus.RUNNING,
  SubmissionStatus.INTERNAL_ERROR
])

export interface CodingMentorGenerationOptions {
  model?: string
  timeoutMs?: number
  dailyLimit?: number
  mockResponse?: string
  mockError?: Error
  onPromptBuilt?: (info: { systemInstruction: string; userPrompt: string; mode: CodingMentorModeValue }) => void
}

function resolveMentorTimeoutMs(override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override >= 1000 && override <= 120000) {
    return Math.trunc(override)
  }
  const envVal = Number(process.env.AI_CODE_MENTOR_TIMEOUT_MS)
  if (!Number.isNaN(envVal) && envVal >= 1000 && envVal <= 120000) {
    return Math.trunc(envVal)
  }
  return DEFAULT_AI_CODE_MENTOR_TIMEOUT_MS
}

function resolveMentorDailyLimit(override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override >= 1 && override <= 500) {
    return Math.trunc(override)
  }
  const envVal = Number(process.env.AI_CODE_MENTOR_DAILY_LIMIT)
  if (!Number.isNaN(envVal) && envVal >= 1 && envVal <= 500) {
    return Math.trunc(envVal)
  }
  return DEFAULT_AI_CODE_MENTOR_DAILY_LIMIT
}

function getHoChiMinhDayBounds(referenceDate: Date = new Date()): { startOfDayUtc: Date; endOfDayUtc: Date } {
  const ymd = getHoChiMinhDateString(referenceDate)
  const [y, m, d] = ymd.split('-').map(Number)
  // 00:00:00.000+07:00 === previous day 17:00:00.000Z === Date.UTC(y, m - 1, d, -7, 0, 0, 0)
  const startOfDayUtc = new Date(Date.UTC(y, m - 1, d, -7, 0, 0, 0))
  // 23:59:59.999+07:00 === same day 16:59:59.999Z
  const endOfDayUtc = new Date(Date.UTC(y, m - 1, d, 16, 59, 59, 999))
  return { startOfDayUtc, endOfDayUtc }
}

function extractFunctionName(executionContract: unknown): string {
  if (executionContract && typeof executionContract === 'object') {
    const fn = (executionContract as Partial<ExecutionContract>).functionName
    if (typeof fn === 'string' && fn.trim()) {
      return fn.trim()
    }
  }
  return 'solution'
}

async function buildBonusXpDtoForRecord(record: CodingMentorFeedbackRecord): Promise<CodingMentorBonusXpDto> {
  if (record.mode !== CodingMentorMode.CLEAN_CODE_REVIEW) {
    return {
      eligible: false,
      awarded: 0,
      alreadyClaimed: false
    }
  }

  const eligible =
    typeof record.cleanCodeScore === 'number' &&
    record.cleanCodeScore >= MIN_CLEAN_CODE_SCORE_FOR_BONUS &&
    record.isOptimalComplexity === true

  if (record.bonusXpAwarded > 0) {
    return {
      eligible: true,
      awarded: record.bonusXpAwarded,
      alreadyClaimed: false,
      reason: `Đã nhận +${record.bonusXpAwarded} Bonus XP cho Clean Code & độ phức tạp tối ưu!`
    }
  }

  const eventKey = buildCodingCleanCodeBonusEventKey(record.userId, record.exerciseId)
  const existingBonusTx = await findXPTransactionByEventKey(eventKey)
  const alreadyClaimed = Boolean(existingBonusTx)

  if (eligible && alreadyClaimed) {
    return {
      eligible: true,
      awarded: 0,
      alreadyClaimed: true,
      reason: 'Bạn đã nhận thưởng Clean Code Bonus XP cho bài tập này trước đó.'
    }
  }

  return {
    eligible: false,
    awarded: 0,
    alreadyClaimed,
    reason: `Cần Clean Code Score >= ${MIN_CLEAN_CODE_SCORE_FOR_BONUS}/10 và độ phức tạp tối ưu để nhận Bonus XP.`
  }
}

function formatMentorResponseDto(
  record: CodingMentorFeedbackRecord,
  cached: boolean,
  bonusXp: CodingMentorBonusXpDto,
  quota?: { used: number; limit: number }
): CodingMentorResponseDto {
  const payload = record.feedbackPayload as unknown as CodingMentorFeedbackPayload
  return {
    ...payload,
    id: record.id,
    submissionId: record.submissionId,
    exerciseId: record.exerciseId,
    cached,
    bonusXp,
    meta: {
      modelId: record.modelId,
      promptVersion: record.promptVersion,
      latencyMs: record.latencyMs,
      createdAt: record.createdAt,
      ...(quota ? { dailyQuotaUsed: quota.used, dailyQuotaLimit: quota.limit } : {})
    }
  }
}

async function verifySubmissionMentorAccess(params: {
  userId: string
  role: string
  exerciseId: string
  submissionId: string
}): Promise<
  | {
      allowed: false
      statusCode: number
      message: string
    }
  | {
      allowed: true
      submission: SubmissionForMentorPayload
      isOwner: boolean
    }
> {
  if (!isValidUUID(params.exerciseId)) {
    return { allowed: false, statusCode: 400, message: 'Invalid Exercise ID' }
  }
  if (!isValidUUID(params.submissionId)) {
    return { allowed: false, statusCode: 400, message: 'Invalid Submission ID' }
  }

  const submission = await findSubmissionForCodingMentor(params.submissionId)
  if (!submission || submission.exerciseId !== params.exerciseId) {
    return { allowed: false, statusCode: 404, message: 'Submission not found' }
  }

  const isOwner = submission.userId === params.userId
  const normalizedRole = String(params.role || '').toLowerCase()
  const isAdmin = normalizedRole === 'admin'
  const isTeacher = normalizedRole === 'teacher'

  if (isOwner || isAdmin) {
    return { allowed: true, submission, isOwner }
  }

  if (isTeacher) {
    const course = await findCourseById(submission.exercise.courseId)
    if (course && course.authorId === params.userId) {
      return { allowed: true, submission, isOwner: false }
    }
  }

  return {
    allowed: false,
    statusCode: 403,
    message: 'You do not have permission to access AI Mentor feedback for this submission'
  }
}

async function callGeminiForCodingMentor(params: {
  systemInstruction: string
  userPrompt: string
  options: CodingMentorGenerationOptions
}): Promise<{ rawText: string; modelUsed: string; latencyMs: number }> {
  const startedAt = Date.now()
  const geminiConfig = getGeminiConfig()
  const targetModel = params.options.model || geminiConfig.model
  const timeoutMs = resolveMentorTimeoutMs(params.options.timeoutMs)

  // Deterministic test hooks
  if (params.options.mockError) {
    const sanitized = sanitizeGeminiError(params.options.mockError, targetModel)
    const err = new Error(sanitized)
    ;(err as Error & { cause?: unknown }).cause = params.options.mockError
    throw err
  }

  if (params.options.mockResponse !== undefined) {
    return {
      rawText: params.options.mockResponse,
      modelUsed: targetModel,
      latencyMs: Math.max(1, Date.now() - startedAt)
    }
  }

  if (!geminiConfig.isConfigured || !geminiConfig.isValid) {
    throw new Error(`GEMINI_API_KEY chưa được cấu hình hoặc không hợp lệ (${maskGeminiApiKey(geminiConfig.apiKey)}).`)
  }

  const ai = new GoogleGenAI({ apiKey: geminiConfig.apiKey })
  let timer: NodeJS.Timeout | undefined

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Yêu cầu AI Code Mentor quá thời gian phản hồi (${timeoutMs}ms).`))
    }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
  })

  try {
    const apiCallPromise = executeWithTransientRetry(() =>
      ai.models.generateContent({
        model: targetModel,
        contents: params.userPrompt,
        config: {
          systemInstruction: params.systemInstruction,
          responseMimeType: 'application/json',
          temperature: 0.2,
          maxOutputTokens: 1200
        }
      })
    )

    const response = await Promise.race([apiCallPromise, timeoutPromise])
    const text = response.text?.trim()
    if (!text) {
      throw new Error('Dịch vụ Gemini AI trả về phản hồi rỗng.')
    }

    return {
      rawText: text,
      modelUsed: targetModel,
      latencyMs: Math.max(1, Date.now() - startedAt)
    }
  } catch (err: unknown) {
    const sanitized = sanitizeGeminiError(err, targetModel)
    const wrapped = new Error(sanitized)
    ;(wrapped as Error & { cause?: unknown }).cause = err
    throw wrapped
  } finally {
    if (timer) clearTimeout(timer)
  }
}

// ==========================================
// 1. GET CACHED FEEDBACK (READ-ONLY)
// ==========================================

export const getCodingMentorFeedbackService = async ({
  userId,
  role,
  exerciseId,
  submissionId
}: {
  userId: string
  role: string
  exerciseId: string
  submissionId: string
}): Promise<ServiceResponse> => {
  const access = await verifySubmissionMentorAccess({ userId, role, exerciseId, submissionId })
  if (!access.allowed) {
    return {
      success: false,
      statusCode: access.statusCode,
      message: access.message
    }
  }

  const existing = await findCodingMentorFeedbackBySubmissionId(submissionId)
  if (!existing) {
    return {
      success: true,
      statusCode: 200,
      message: 'No AI Mentor feedback cached for this submission yet',
      data: null
    }
  }

  const bonusXp = await buildBonusXpDtoForRecord(existing)
  return {
    success: true,
    statusCode: 200,
    message: 'Fetched cached AI Mentor feedback successfully',
    data: formatMentorResponseDto(existing, true, bonusXp)
  }
}

// ==========================================
// 2. POST GENERATE OR RETURN CACHED FEEDBACK
// ==========================================

export const generateOrGetCodingMentorFeedbackService = async (
  {
    userId,
    role,
    exerciseId,
    submissionId
  }: {
    userId: string
    role: string
    exerciseId: string
    submissionId: string
  },
  options: CodingMentorGenerationOptions = {}
): Promise<ServiceResponse> => {
  const access = await verifySubmissionMentorAccess({ userId, role, exerciseId, submissionId })
  if (!access.allowed) {
    return {
      success: false,
      statusCode: access.statusCode,
      message: access.message
    }
  }

  const { submission, isOwner } = access

  // 1. Fast-path 1-1 PostgreSQL Cache Hit ($0 Gemini cost, zero quota deduction)
  const existing = await findCodingMentorFeedbackBySubmissionId(submissionId)
  if (existing) {
    const bonusXp = await buildBonusXpDtoForRecord(existing)
    return {
      success: true,
      statusCode: 200,
      message: 'Fetched cached AI Mentor feedback successfully',
      data: formatMentorResponseDto(existing, true, bonusXp)
    }
  }

  // Only the submission owner may trigger a fresh LLM generation (Admin / Course Author are read-only)
  if (!isOwner) {
    return {
      success: false,
      statusCode: 403,
      message: 'Only the submission owner can generate new AI Mentor feedback for this submission'
    }
  }

  // 2. Eligibility check on submission status
  if (INELIGIBLE_SUBMISSION_STATUSES.has(submission.status)) {
    return {
      success: false,
      statusCode: 400,
      message: `AI Mentor cannot analyze submissions with status ${submission.status}. Please wait for grading or re-submit.`
    }
  }

  // 3. In-flight singleflight deduplication for concurrent POST calls on the same submissionId
  const existingInFlight = inFlightGenerations.get(submissionId)
  if (existingInFlight) {
    return existingInFlight
  }

  const runGeneration = async (): Promise<ServiceResponse> => {
    // Re-check cache after acquiring singleflight slot
    const cachedAfterWait = await findCodingMentorFeedbackBySubmissionId(submissionId)
    if (cachedAfterWait) {
      const bonusXp = await buildBonusXpDtoForRecord(cachedAfterWait)
      return {
        success: true,
        statusCode: 200,
        message: 'Fetched cached AI Mentor feedback successfully',
        data: formatMentorResponseDto(cachedAfterWait, true, bonusXp)
      }
    }

    // 4. PostgreSQL Daily Quota Check (Asia/Ho_Chi_Minh)
    const dailyLimit = resolveMentorDailyLimit(options.dailyLimit)
    const { startOfDayUtc, endOfDayUtc } = getHoChiMinhDayBounds()
    const usedToday = await countUserDailyCodingMentorFeedbacks(userId, startOfDayUtc, endOfDayUtc)

    if (usedToday >= dailyLimit) {
      return {
        success: false,
        statusCode: 429,
        message: `Bạn đã đạt giới hạn ${dailyLimit} lượt phân tích AI Code Mentor trong ngày hôm nay. Các kết quả đã lưu trước đó vẫn có thể xem lại bình thường.`
      }
    }

    // 5. Determine Mentor Mode & Build Zero-Trust Prompt
    const mode: CodingMentorModeValue =
      submission.status === SubmissionStatus.ACCEPTED ? 'CLEAN_CODE_REVIEW' : 'SOCRATIC_DEBUG'
    const functionName = extractFunctionName(submission.revision.executionContract)
    const effectiveTitle = submission.revision.title || submission.exercise.title
    const effectiveDescription = submission.revision.description || submission.exercise.description
    const effectiveTimeLimit = submission.revision.timeLimit || submission.exercise.timeLimit

    const hiddenTestSecrets: HiddenTestSecretSource[] = []
    const publicFailures: PublicFailedTestContext[] = []
    const hiddenFailures: HiddenFailedTestContext[] = []

    submission.results.forEach((r, idx) => {
      const isHidden = r.testCase?.isHidden ?? false
      if (isHidden) {
        hiddenTestSecrets.push({
          input: r.testCase?.input,
          expectedOutput: r.testCase?.expectedOutput
        })
        if (r.status !== 'PASSED') {
          hiddenFailures.push({
            testNumber: (r.testCase?.order ?? idx) + 1,
            status: r.status,
            executionTimeMs: r.executionTime,
            timeLimitMs: effectiveTimeLimit
          })
        }
      } else if (r.status !== 'PASSED') {
        publicFailures.push({
          testNumber: (r.testCase?.order ?? idx) + 1,
          status: r.status,
          input: r.testCase?.input,
          expectedOutput: r.testCase?.expectedOutput,
          actualOutput: r.actualOutput,
          errorMessage: r.errorMessage,
          executionTimeMs: r.executionTime
        })
      }
    })

    const systemInstruction = buildCodingMentorSystemInstruction(mode)
    const userPrompt =
      mode === 'CLEAN_CODE_REVIEW'
        ? buildCleanCodeReviewPrompt({
            exerciseTitle: effectiveTitle,
            exerciseDescription: effectiveDescription,
            programmingLanguage: submission.language || submission.exercise.programmingLanguage || 'javascript',
            functionName,
            difficulty: submission.exercise.difficulty,
            timeLimitMs: effectiveTimeLimit,
            totalExecutionTimeMs: submission.executionTime,
            studentSourceCode: submission.sourceCode
          })
        : buildSocraticDebugPrompt({
            exerciseTitle: effectiveTitle,
            exerciseDescription: effectiveDescription,
            programmingLanguage: submission.language || submission.exercise.programmingLanguage || 'javascript',
            functionName,
            difficulty: submission.exercise.difficulty,
            timeLimitMs: effectiveTimeLimit,
            studentSourceCode: submission.sourceCode,
            submissionStatus: submission.status,
            passedTests: submission.passedTests,
            totalTests: submission.totalTests,
            publicFailures,
            hiddenFailures,
            publicCompilationError:
              submission.status === SubmissionStatus.COMPILATION_ERROR ? submission.errorMessage : null
          })

    if (options.onPromptBuilt) {
      options.onPromptBuilt({ systemInstruction, userPrompt, mode })
    }

    // 6. Invoke Gemini API outside any database transaction
    let rawGemini: { rawText: string; modelUsed: string; latencyMs: number }
    try {
      rawGemini = await callGeminiForCodingMentor({
        systemInstruction,
        userPrompt,
        options
      })
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Lỗi kết nối dịch vụ AI Mentor'
      const isUpstreamUnavailable =
        msg.includes('503') ||
        msg.includes('429') ||
        msg.includes('Rate Limit') ||
        msg.includes('quá tải') ||
        msg.includes('Timeout') ||
        msg.includes('quá thời gian')
      return {
        success: false,
        statusCode: isUpstreamUnavailable ? 503 : 502,
        message: msg
      }
    }

    // 7. Strict Zod Validation + Post-Generation Guardrail (Anti-Leak & Anti-Spoiler)
    let sanitizedPayload: CodingMentorFeedbackPayload
    try {
      const guardRes = validateAndSanitizeMentorOutput({
        rawJsonText: rawGemini.rawText,
        expectedMode: mode,
        functionName,
        hiddenTestSecrets,
        submissionStatus: submission.status
      })
      sanitizedPayload = guardRes.payload
      if (guardRes.guardrailTriggered) {
        console.warn(
          `[CodingMentorService] Output guardrail triggered for submission ${submissionId}: ${guardRes.guardrailReasons.join(', ')}`
        )
      }
    } catch (validationErr: unknown) {
      const msg = validationErr instanceof Error ? validationErr.message : String(validationErr)
      console.error(`[CodingMentorService] AI output validation failed for submission ${submissionId}: ${msg}`)
      return {
        success: false,
        statusCode: 502,
        message: 'Phản hồi từ AI Mentor không đúng định dạng yêu cầu. Vui lòng thử lại sau giây lát.'
      }
    }

    // 8. Persist Feedback & Atomically Award Idempotent Clean Code Bonus XP (if eligible)
    const isCleanCodeMode = sanitizedPayload.mode === 'CLEAN_CODE_REVIEW'
    const cleanReview = isCleanCodeMode ? (sanitizedPayload as CleanCodeReviewFeedback) : null
    const socraticReview = !isCleanCodeMode ? (sanitizedPayload as SocraticDebugFeedback) : null

    const isEligibleForBonus = Boolean(
      submission.status === SubmissionStatus.ACCEPTED &&
      cleanReview &&
      cleanReview.scorecard.cleanCodeScore >= MIN_CLEAN_CODE_SCORE_FOR_BONUS &&
      cleanReview.scorecard.isOptimalComplexity === true
    )

    try {
      const txResult = await prisma.$transaction(async (tx) => {
        let bonusXpDto: CodingMentorBonusXpDto = {
          eligible: false,
          awarded: 0,
          alreadyClaimed: false
        }
        let bonusAwardedAmount = 0

        if (isCleanCodeMode) {
          if (isEligibleForBonus) {
            const xpRes = await awardCodingCleanCodeBonusXP(
              {
                userId,
                exerciseId: submission.exerciseId,
                difficulty: submission.exercise.difficulty
              },
              tx
            )
            bonusAwardedAmount = xpRes.awarded ? xpRes.amount : 0
            bonusXpDto = {
              eligible: true,
              awarded: bonusAwardedAmount,
              alreadyClaimed: xpRes.alreadyClaimed,
              reason: xpRes.awarded
                ? `Đạt Clean Code Score >= ${MIN_CLEAN_CODE_SCORE_FOR_BONUS}/10 và độ phức tạp tối ưu (+${bonusAwardedAmount} XP)!`
                : 'Bạn đã nhận thưởng Clean Code Bonus XP cho bài tập này trước đó.'
            }
          } else {
            const existingBonus = await findXPTransactionByEventKey(
              buildCodingCleanCodeBonusEventKey(userId, submission.exerciseId),
              tx
            )
            bonusXpDto = {
              eligible: false,
              awarded: 0,
              alreadyClaimed: Boolean(existingBonus),
              reason: `Cần Clean Code Score >= ${MIN_CLEAN_CODE_SCORE_FOR_BONUS}/10 và độ phức tạp tối ưu để nhận Bonus XP.`
            }
          }
        }

        const saved = await createCodingMentorFeedback(
          {
            submissionId,
            userId,
            exerciseId: submission.exerciseId,
            mode: isCleanCodeMode ? CodingMentorMode.CLEAN_CODE_REVIEW : CodingMentorMode.SOCRATIC_DEBUG,
            cleanCodeScore: cleanReview ? cleanReview.scorecard.cleanCodeScore : null,
            isOptimalComplexity: cleanReview ? cleanReview.scorecard.isOptimalComplexity : null,
            timeComplexity: cleanReview
              ? cleanReview.scorecard.estimatedTimeComplexity
              : (socraticReview?.complexity.currentTime ?? null),
            spaceComplexity: cleanReview
              ? cleanReview.scorecard.estimatedSpaceComplexity
              : (socraticReview?.complexity.currentSpace ?? null),
            feedbackPayload: sanitizedPayload as unknown as Prisma.InputJsonValue,
            bonusXpAwarded: bonusAwardedAmount,
            modelId: rawGemini.modelUsed,
            promptVersion: CODING_MENTOR_PROMPT_VERSION,
            latencyMs: rawGemini.latencyMs
          },
          tx
        )

        return { saved, bonusXpDto }
      })

      return {
        success: true,
        statusCode: 200,
        message: 'Generated AI Mentor feedback successfully',
        data: formatMentorResponseDto(txResult.saved, false, txResult.bonusXpDto, {
          used: usedToday + 1,
          limit: dailyLimit
        })
      }
    } catch (err: unknown) {
      // Handle rare cross-process race on unique(submissionId) gracefully
      const prismaCode = (err as { code?: string })?.code
      if (prismaCode === 'P2002') {
        const racedExisting = await findCodingMentorFeedbackBySubmissionId(submissionId)
        if (racedExisting) {
          const bonusXp = await buildBonusXpDtoForRecord(racedExisting)
          return {
            success: true,
            statusCode: 200,
            message: 'Fetched cached AI Mentor feedback successfully',
            data: formatMentorResponseDto(racedExisting, true, bonusXp)
          }
        }
      }
      throw err
    }
  }

  const generationPromise = runGeneration().finally(() => {
    inFlightGenerations.delete(submissionId)
  })
  inFlightGenerations.set(submissionId, generationPromise)
  return generationPromise
}
