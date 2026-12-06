import { PrismaTransactionClient } from '~/config/prisma'
import {
  HydratedLearningPathPreview,
  HydratedLearningPathStep,
  HydratedRecommendationCourse,
  HydratedSavedLearningPath,
  LearnerLevel,
  LearnerPathContext,
  LearnerProfile,
  LearningPathMilestone,
  LearningPathStepStatus
} from '~/models/recommendation.model'
import {
  CreateLearningPathItemRepoInput,
  deleteLearningPathByIdAndUserId,
  findActiveLearningPathByUserId,
  findApprovedCoursesByIdsForLearningPath,
  findLearnerContextSignals,
  findUserCourseProgressSignals,
  LearningPathCoursePayload,
  LearningPathWithItemsPayload,
  replaceActiveLearningPath,
  UserCourseCertificateSignal,
  UserCourseEnrollmentSignal
} from '~/repositories/learningPath.repository'
import { defaultLearnerProfileBuilder, LearnerProfileBuilder } from '~/services/learnerProfile.service'
import {
  defaultRecommendationClient,
  RecommendationMicroserviceClient,
  RecommendationServiceError
} from '~/services/recommendationClient.service'
import { ServiceResponse } from '~/types/type'
import { isValidUUID, withCompatId } from '~/utils/uuid'

/**
 * TMDEMY — PERSONALIZED LEARNING PATH SERVICE (REC-12)
 *
 * Orchestrates:
 * - Learning path preview generation via Python REC-11 microservice
 * - Batched PostgreSQL course hydration (strictly omitting instructor PII)
 * - Transactional persistence & replacement of active learning paths
 * - Real-time progress synchronization against live enrollments & certificates
 */

export interface LearningPathGenerateInput {
  target_goal?: string | null
  preferred_category_names?: string[]
  preferred_topics?: string[]
  current_level?: LearnerLevel
  weekly_hours?: number
  max_courses?: number
}

export interface SubmittedLearningPathStepInput {
  course_id: string
  step_order?: number
  stage_index: number
  stage_label: string
  estimated_hours: number
  relevance_score: number
  explanation: string
}

export interface LearningPathSaveInput extends LearningPathGenerateInput {
  strategy_used?: string
  steps?: SubmittedLearningPathStepInput[]
}

export interface LearningPathServiceDeps {
  client?: RecommendationMicroserviceClient
  profileBuilder?: LearnerProfileBuilder
  tx?: PrismaTransactionClient
}

interface RawStepCandidate {
  id?: string
  course_id: string
  stage_index: number
  stage_label: string
  estimated_hours: number
  relevance_score: number
  explanation: string
}

const DEFAULT_CURRENT_LEVEL: LearnerLevel = 'BEGINNER'
const DEFAULT_WEEKLY_HOURS = 6.0
const DEFAULT_MAX_COURSES = 6

const LEVEL_RANK: Record<LearnerLevel, number> = {
  BEGINNER: 1,
  INTERMEDIATE: 2,
  ADVANCED: 3
}

const round1 = (val: number): number => Math.round(val * 10) / 10
const round4 = (val: number): number => Math.round(val * 10000) / 10000

function normalizeLearnerLevel(raw?: string | null): LearnerLevel {
  const upper = String(raw || DEFAULT_CURRENT_LEVEL).toUpperCase()
  if (upper === 'INTERMEDIATE' || upper === 'ADVANCED') {
    return upper
  }
  return 'BEGINNER'
}

/**
 * Computes learner history context and auto-detected starting proficiency level
 * from enrollments, certificates, ratings, and favorite courses.
 */
export const getLearnerPathContext = async (
  userId: string,
  tx?: PrismaTransactionClient
): Promise<LearnerPathContext> => {
  const { enrollments, certificates, ratings, favorites } = await findLearnerContextSignals(userId, tx)

  const uniqueInteractionIds = new Set<string>()
  const completedCourseLevels = new Map<string, LearnerLevel>()
  const inProgressCourseIds = new Set<string>()
  const positiveCourseCategories = new Map<string, string>()

  const recordPositiveCategory = (courseId: string, category: { name: string; isDestroyed: boolean } | null): void => {
    if (
      category &&
      !category.isDestroyed &&
      category.name.trim().length > 0 &&
      !positiveCourseCategories.has(courseId)
    ) {
      positiveCourseCategories.set(courseId, category.name.trim())
    }
  }

  for (const cert of certificates) {
    uniqueInteractionIds.add(cert.courseId)
    completedCourseLevels.set(cert.courseId, normalizeLearnerLevel(cert.course.level))
    recordPositiveCategory(cert.courseId, cert.course.category)
  }

  for (const enr of enrollments) {
    uniqueInteractionIds.add(enr.courseId)
    const statusUpper = String(enr.status || 'ACTIVE').toUpperCase()
    if (statusUpper === 'CANCELED') {
      continue
    }

    const clampedProgress = Math.min(100, Math.max(0, enr.progress ?? 0))
    const isCompleted =
      completedCourseLevels.has(enr.courseId) ||
      statusUpper === 'COMPLETED' ||
      clampedProgress >= 100 ||
      enr.completedAt !== null

    if (isCompleted) {
      completedCourseLevels.set(enr.courseId, normalizeLearnerLevel(enr.course.level))
    } else if (clampedProgress > 0 && clampedProgress < 100) {
      inProgressCourseIds.add(enr.courseId)
    }

    recordPositiveCategory(enr.courseId, enr.course.category)
  }

  for (const r of ratings) {
    if (r.rate >= 1 && r.rate <= 5) {
      uniqueInteractionIds.add(r.courseId)
      if (r.rate >= 4) {
        recordPositiveCategory(r.courseId, r.course.category)
      }
    }
  }

  for (const fav of favorites) {
    uniqueInteractionIds.add(fav.courseId)
    recordPositiveCategory(fav.courseId, fav.course.category)
  }

  let highestCompletedLevel: LearnerLevel | null = null
  for (const level of completedCourseLevels.values()) {
    if (!highestCompletedLevel || LEVEL_RANK[level] > LEVEL_RANK[highestCompletedLevel]) {
      highestCompletedLevel = level
    }
  }

  const completedAtHighestCount = highestCompletedLevel
    ? Array.from(completedCourseLevels.values()).filter((lvl) => lvl === highestCompletedLevel).length
    : 0

  let recommendedStartLevel: LearnerLevel
  let detectionReason: string

  if (highestCompletedLevel === null) {
    recommendedStartLevel = 'BEGINNER'
    detectionReason =
      inProgressCourseIds.size > 0
        ? `Bạn chưa hoàn thành khóa học nào (đang học ${inProgressCourseIds.size} khóa) — bắt đầu từ mức Cơ bản (Beginner).`
        : 'Bạn chưa hoàn thành khóa học nào — bắt đầu từ mức Cơ bản (Beginner).'
  } else if (highestCompletedLevel === 'BEGINNER') {
    recommendedStartLevel = 'INTERMEDIATE'
    detectionReason = `AI nhận diện bạn đã hoàn thành ${completedAtHighestCount} khóa Cơ bản — gợi ý tiếp nối ở mức Trung cấp (Intermediate).`
  } else if (highestCompletedLevel === 'INTERMEDIATE') {
    recommendedStartLevel = 'ADVANCED'
    detectionReason = `AI nhận diện bạn đã hoàn thành ${completedAtHighestCount} khóa Trung cấp — gợi ý nâng cao lên mức Chuyên sâu (Advanced).`
  } else {
    recommendedStartLevel = 'ADVANCED'
    detectionReason = `AI nhận diện bạn đã hoàn thành ${completedAtHighestCount} khóa Chuyên sâu — tiếp tục mở rộng chuyên môn ở mức Chuyên sâu (Advanced).`
  }

  const categoryCounts = new Map<string, number>()
  for (const categoryName of positiveCourseCategories.values()) {
    categoryCounts.set(categoryName, (categoryCounts.get(categoryName) ?? 0) + 1)
  }

  const topCategories = Array.from(categoryCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([name]) => name)

  const interactionCount = uniqueInteractionIds.size

  return {
    hasLearningHistory: interactionCount > 0,
    interactionCount,
    completedCoursesCount: completedCourseLevels.size,
    inProgressCoursesCount: inProgressCourseIds.size,
    highestCompletedLevel,
    recommendedStartLevel,
    detectionReason,
    topCategories
  }
}

/**
 * Service wrapper returning the authenticated learner's path context & auto-detected start level.
 */
export const getLearnerPathContextService = async (
  userId: string,
  deps?: Pick<LearningPathServiceDeps, 'tx'>
): Promise<ServiceResponse<LearnerPathContext>> => {
  try {
    const context = await getLearnerPathContext(userId, deps?.tx)
    return {
      success: true,
      statusCode: 200,
      data: context
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error(`[LearningPathService] Unexpected error in getLearnerPathContextService: ${msg}`)
    return {
      success: false,
      statusCode: 500,
      message: 'Internal learning path service error.'
    }
  }
}

function sanitizeStringArray(values?: string[]): string[] {
  if (!Array.isArray(values)) return []
  return Array.from(new Set(values.map((v) => (typeof v === 'string' ? v.trim() : '')).filter((v) => v.length > 0)))
}

function formatLearningPathCourse(course: LearningPathCoursePayload): HydratedRecommendationCourse {
  const priceNum = Math.round(Number(course.price))
  const oldPriceNum = course.oldPrice !== null ? Math.round(Number(course.oldPrice)) : 0

  return {
    id: course.id,
    _id: course.id,
    title: course.title,
    slug: course.slug,
    image: course.image || '',
    intro_url: '',
    introUrl: '',
    description: '',
    type: course.type,
    level: course.level,
    price: priceNum,
    old_price: oldPriceNum,
    oldPrice: oldPriceNum,
    view: course.view ?? 0,
    sold: course.sold ?? 0,
    createdAt: course.createdAt,
    _destroy: false,
    averageRating: 0,
    ratingCount: 0,
    totalDuration: 0,
    rejectionReason: course.rejectionReason || null,
    category: course.category ? withCompatId(course.category) : undefined,
    author: course.author ? withCompatId(course.author) : undefined
  }
}

function hasMinimumGenerationSignal(
  targetGoal: string | null,
  preferredCategoryNames: string[],
  preferredTopics: string[],
  profile: LearnerProfile
): boolean {
  return (
    Boolean(targetGoal && targetGoal.length > 0) ||
    preferredCategoryNames.length > 0 ||
    preferredTopics.length > 0 ||
    profile.interactions.length > 0 ||
    profile.preferred_category_names.length > 0 ||
    profile.preferred_topics.length > 0
  )
}

function buildMilestonesFromSteps(steps: HydratedLearningPathStep[], weeklyHours: number): LearningPathMilestone[] {
  const safeWeeklyHours = weeklyHours > 0 ? weeklyHours : DEFAULT_WEEKLY_HOURS
  const stageMap = new Map<
    number,
    {
      stage_index: number
      stage_label: string
      target_level: string
      course_count: number
      estimated_hours: number
    }
  >()

  for (const step of steps) {
    const existing = stageMap.get(step.stage_index)
    if (existing) {
      existing.course_count += 1
      existing.estimated_hours += step.estimated_hours
    } else {
      stageMap.set(step.stage_index, {
        stage_index: step.stage_index,
        stage_label: step.stage_label,
        target_level: step.course.level,
        course_count: 1,
        estimated_hours: step.estimated_hours
      })
    }
  }

  return Array.from(stageMap.values())
    .sort((a, b) => a.stage_index - b.stage_index)
    .map((stage) => {
      const hours = round1(stage.estimated_hours)
      return {
        stage_index: stage.stage_index,
        stage_label: stage.stage_label,
        target_level: stage.target_level,
        course_count: stage.course_count,
        estimated_hours: hours,
        estimated_weeks: round1(hours / safeWeeklyHours)
      }
    })
}

async function hydrateAndSyncSteps(
  userId: string,
  candidates: RawStepCandidate[],
  tx?: PrismaTransactionClient
): Promise<{
  steps: HydratedLearningPathStep[]
  totalEstimatedHours: number
  totalEstimatedPrice: number
  completedCoursesCount: number
  overallProgressPercent: number
  remainingHours: number
}> {
  if (candidates.length === 0) {
    return {
      steps: [],
      totalEstimatedHours: 0,
      totalEstimatedPrice: 0,
      completedCoursesCount: 0,
      overallProgressPercent: 0,
      remainingHours: 0
    }
  }

  // Deduplicate course IDs preserving order and validate UUIDs
  const seenCourseIds = new Set<string>()
  const dedupedCandidates: RawStepCandidate[] = []
  for (const cand of candidates) {
    if (!isValidUUID(cand.course_id) || seenCourseIds.has(cand.course_id)) {
      continue
    }
    seenCourseIds.add(cand.course_id)
    dedupedCandidates.push(cand)
  }

  const validCourseIds = dedupedCandidates.map((c) => c.course_id)
  if (validCourseIds.length === 0) {
    return {
      steps: [],
      totalEstimatedHours: 0,
      totalEstimatedPrice: 0,
      completedCoursesCount: 0,
      overallProgressPercent: 0,
      remainingHours: 0
    }
  }

  // Batched queries: 1 course query + 2 parallel progress queries (zero N+1)
  const [dbCourses, progressSignals] = await Promise.all([
    findApprovedCoursesByIdsForLearningPath(validCourseIds, tx),
    findUserCourseProgressSignals(userId, validCourseIds, tx)
  ])

  const courseMap = new Map<string, LearningPathCoursePayload>()
  for (const c of dbCourses) {
    courseMap.set(c.id, c)
  }

  const enrollmentMap = new Map<string, UserCourseEnrollmentSignal>()
  for (const enr of progressSignals.enrollments) {
    enrollmentMap.set(enr.courseId, enr)
  }

  const certificateSet = new Set<string>()
  for (const cert of progressSignals.certificates as UserCourseCertificateSignal[]) {
    certificateSet.add(cert.courseId)
  }

  const hydratedSteps: HydratedLearningPathStep[] = []
  let monotonicStepOrder = 1
  let upNextAssigned = false

  for (const cand of dedupedCandidates) {
    const dbCourse = courseMap.get(cand.course_id)
    if (!dbCourse) {
      continue
    }

    const formattedCourse = formatLearningPathCourse(dbCourse)
    const enr = enrollmentMap.get(cand.course_id)
    const hasCert = certificateSet.has(cand.course_id)
    const enrStatusUpper = enr ? String(enr.status || 'ACTIVE').toUpperCase() : ''
    const isActiveOrCompletedEnrollment = Boolean(enr && enrStatusUpper !== 'CANCELED')
    const isEnrolled = isActiveOrCompletedEnrollment || hasCert
    const rawProgress = isActiveOrCompletedEnrollment ? Math.min(100, Math.max(0, enr?.progress ?? 0)) : 0
    const isCompleted =
      hasCert ||
      (isActiveOrCompletedEnrollment &&
        (enrStatusUpper === 'COMPLETED' || rawProgress >= 100 || enr?.completedAt !== null))
    const currentProgress = isCompleted ? 100 : rawProgress
    const baseHours = Math.max(0, round1(cand.estimated_hours))
    const remainingEstimatedHours = isCompleted ? 0 : round1(baseHours * (1 - currentProgress / 100))

    let stepStatus: LearningPathStepStatus
    if (isCompleted) {
      stepStatus = 'COMPLETED'
    } else if (isEnrolled && currentProgress > 0) {
      stepStatus = 'IN_PROGRESS'
    } else if (!upNextAssigned) {
      stepStatus = 'UP_NEXT'
      upNextAssigned = true
    } else {
      stepStatus = 'LOCKED_RECOMMENDED'
    }

    hydratedSteps.push({
      ...(cand.id ? { id: cand.id } : {}),
      step_order: monotonicStepOrder++,
      stage_index: cand.stage_index,
      stage_label: cand.stage_label,
      course_id: cand.course_id,
      course: formattedCourse,
      estimated_hours: baseHours,
      relevance_score: round4(cand.relevance_score),
      explanation: cand.explanation,
      isEnrolled,
      isCompleted,
      currentProgress,
      remainingEstimatedHours,
      stepStatus
    })
  }

  const totalEstimatedHours = round1(hydratedSteps.reduce((sum, s) => sum + s.estimated_hours, 0))
  const totalEstimatedPrice = hydratedSteps.reduce((sum, s) => sum + Math.round(s.course.price), 0)
  const completedCoursesCount = hydratedSteps.filter((s) => s.isCompleted).length
  const overallProgressPercent =
    hydratedSteps.length > 0
      ? round1(hydratedSteps.reduce((sum, s) => sum + s.currentProgress, 0) / hydratedSteps.length)
      : 0
  const remainingHours = round1(hydratedSteps.reduce((sum, s) => sum + s.remainingEstimatedHours, 0))

  return {
    steps: hydratedSteps,
    totalEstimatedHours,
    totalEstimatedPrice,
    completedCoursesCount,
    overallProgressPercent,
    remainingHours
  }
}

async function hydrateSavedPathRecord(
  record: LearningPathWithItemsPayload,
  tx?: PrismaTransactionClient
): Promise<HydratedSavedLearningPath> {
  const candidates: RawStepCandidate[] = record.items.map((item) => ({
    id: item.id,
    course_id: item.courseId,
    stage_index: item.stageIndex,
    stage_label: item.stageLabel,
    estimated_hours: item.estimatedHours,
    relevance_score: item.relevanceScore,
    explanation: item.explanation
  }))

  const safeWeeklyHours = record.weeklyHours > 0 ? record.weeklyHours : DEFAULT_WEEKLY_HOURS
  const synced = await hydrateAndSyncSteps(record.userId, candidates, tx)
  const milestones = buildMilestonesFromSteps(synced.steps, safeWeeklyHours)
  const estimatedWeeks = round1(synced.totalEstimatedHours / safeWeeklyHours)
  const remainingWeeks = round1(synced.remainingHours / safeWeeklyHours)

  return {
    id: record.id,
    _id: record.id,
    user_id: record.userId,
    target_goal: record.targetGoal,
    current_level: normalizeLearnerLevel(record.currentLevel),
    weekly_hours: safeWeeklyHours,
    preferred_category_names: record.preferredCategoryNames,
    preferred_topics: record.preferredTopics,
    strategy_used: record.strategyUsed,
    is_active: record.isActive,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    total_courses: synced.steps.length,
    total_estimated_hours: synced.totalEstimatedHours,
    estimated_weeks: estimatedWeeks,
    total_estimated_price: synced.totalEstimatedPrice,
    milestones,
    steps: synced.steps,
    completedCoursesCount: synced.completedCoursesCount,
    overallProgressPercent: synced.overallProgressPercent,
    remainingHours: synced.remainingHours,
    remainingWeeks
  }
}

/**
 * Generates a hydrated Personalized Learning Path preview without persisting it.
 */
export const generateLearningPathPreviewService = async (
  userId: string,
  input: LearningPathGenerateInput,
  deps?: LearningPathServiceDeps
): Promise<ServiceResponse<HydratedLearningPathPreview>> => {
  const client = deps?.client ?? defaultRecommendationClient
  const profileBuilder = deps?.profileBuilder ?? defaultLearnerProfileBuilder
  const tx = deps?.tx

  try {
    const cleanedGoal = input.target_goal && input.target_goal.trim().length > 0 ? input.target_goal.trim() : null
    const preferredCategoryNames = sanitizeStringArray(input.preferred_category_names)
    const preferredTopics = sanitizeStringArray(input.preferred_topics)
    const currentLevel: LearnerLevel = input.current_level
      ? normalizeLearnerLevel(input.current_level)
      : (await getLearnerPathContext(userId, tx)).recommendedStartLevel
    const weeklyHours = input.weekly_hours ?? DEFAULT_WEEKLY_HOURS
    const maxCourses = input.max_courses ?? DEFAULT_MAX_COURSES

    // 1. Build live LearnerProfile from PostgreSQL
    const profile = await profileBuilder.build(
      userId,
      {
        preferred_level: currentLevel,
        preferred_category_names: preferredCategoryNames,
        preferred_topics: preferredTopics
      },
      tx
    )

    // 2. Enforce minimum signal before calling Python microservice
    if (!hasMinimumGenerationSignal(cleanedGoal, preferredCategoryNames, preferredTopics, profile)) {
      return {
        success: false,
        statusCode: 400,
        message:
          'At least one of target_goal, preferred_category_names, preferred_topics, or prior course activity is required.'
      }
    }

    // 3. Call Python REC-11 microservice
    const pythonResponse = await client.requestLearningPath({
      target_goal: cleanedGoal,
      preferred_category_names: preferredCategoryNames,
      preferred_topics: preferredTopics,
      current_level: currentLevel,
      weekly_hours: weeklyHours,
      max_courses: maxCourses,
      profile
    })

    // 4. Hydrate steps in one batched PostgreSQL query & recalculate totals from live prices
    const candidates: RawStepCandidate[] = pythonResponse.steps.map((step) => ({
      course_id: step.course_id,
      stage_index: step.stage_index,
      stage_label: step.stage_label,
      estimated_hours: step.estimated_hours,
      relevance_score: step.relevance_score,
      explanation: step.explanation
    }))

    const hydrated = await hydrateAndSyncSteps(userId, candidates, tx)
    const milestones = buildMilestonesFromSteps(hydrated.steps, weeklyHours)
    const estimatedWeeks = round1(hydrated.totalEstimatedHours / weeklyHours)

    return {
      success: true,
      statusCode: 200,
      data: {
        strategy_used: pythonResponse.strategy_used,
        current_level: normalizeLearnerLevel(pythonResponse.current_level),
        target_goal: pythonResponse.target_goal ?? cleanedGoal,
        weekly_hours: weeklyHours,
        preferred_category_names: preferredCategoryNames,
        preferred_topics: preferredTopics,
        total_courses: hydrated.steps.length,
        total_estimated_hours: hydrated.totalEstimatedHours,
        estimated_weeks: estimatedWeeks,
        total_estimated_price: hydrated.totalEstimatedPrice,
        milestones,
        steps: hydrated.steps,
        models_used: pythonResponse.models_used,
        inference_latency_ms: pythonResponse.inference_latency_ms
      }
    }
  } catch (err: unknown) {
    if (err instanceof RecommendationServiceError) {
      return {
        success: false,
        statusCode: err.statusCode,
        message: err.message
      }
    }

    const msg = err instanceof Error ? err.message : String(err)
    console.error(`[LearningPathService] Unexpected error in generateLearningPathPreviewService: ${msg}`)
    return {
      success: false,
      statusCode: 500,
      message: 'Internal learning path service error.'
    }
  }
}

/**
 * Generates (or validates submitted steps), replaces any previous active LearningPath
 * atomically in PostgreSQL, and returns the saved hydrated path with live progress sync.
 */
export const saveLearningPathService = async (
  userId: string,
  input: LearningPathSaveInput,
  deps?: LearningPathServiceDeps
): Promise<ServiceResponse<HydratedSavedLearningPath>> => {
  const tx = deps?.tx

  try {
    const cleanedGoal = input.target_goal && input.target_goal.trim().length > 0 ? input.target_goal.trim() : null
    const preferredCategoryNames = sanitizeStringArray(input.preferred_category_names)
    const preferredTopics = sanitizeStringArray(input.preferred_topics)
    const weeklyHours = input.weekly_hours ?? DEFAULT_WEEKLY_HOURS

    let strategyUsed = input.strategy_used?.trim() || 'goal_driven_path'
    let resolvedGoal = cleanedGoal
    let resolvedLevel: LearnerLevel = input.current_level
      ? normalizeLearnerLevel(input.current_level)
      : DEFAULT_CURRENT_LEVEL
    let repoItems: CreateLearningPathItemRepoInput[] = []

    if (Array.isArray(input.steps) && input.steps.length > 0) {
      if (!input.current_level) {
        resolvedLevel = (await getLearnerPathContext(userId, tx)).recommendedStartLevel
      }
      // Validate & hydrate client-submitted steps against live approved PostgreSQL courses
      const hydratedSubmitted = await hydrateAndSyncSteps(
        userId,
        input.steps.map((s) => ({
          course_id: s.course_id,
          stage_index: s.stage_index,
          stage_label: s.stage_label.trim().slice(0, 120),
          estimated_hours: s.estimated_hours,
          relevance_score: s.relevance_score,
          explanation: s.explanation
        })),
        tx
      )

      if (hydratedSubmitted.steps.length === 0) {
        return {
          success: false,
          statusCode: 400,
          message: 'None of the submitted courses are currently approved and available.'
        }
      }

      repoItems = hydratedSubmitted.steps.map((step) => ({
        courseId: step.course_id,
        stepOrder: step.step_order,
        stageIndex: step.stage_index,
        stageLabel: step.stage_label.slice(0, 120),
        estimatedHours: step.estimated_hours,
        relevanceScore: step.relevance_score,
        explanation: step.explanation
      }))
    } else {
      // Generate fresh path via Python REC-11 and hydrate against PostgreSQL
      const previewResult = await generateLearningPathPreviewService(userId, input, deps)
      if (!previewResult.success || !previewResult.data) {
        return {
          success: false,
          statusCode: previewResult.statusCode || 400,
          message: previewResult.message || 'Failed to generate learning path.'
        }
      }

      const preview = previewResult.data
      if (preview.steps.length === 0) {
        return {
          success: false,
          statusCode: 400,
          message: 'No eligible approved courses were returned to save for this learning path.'
        }
      }

      strategyUsed = preview.strategy_used.slice(0, 50)
      resolvedGoal = preview.target_goal
      resolvedLevel = preview.current_level
      repoItems = preview.steps.map((step) => ({
        courseId: step.course_id,
        stepOrder: step.step_order,
        stageIndex: step.stage_index,
        stageLabel: step.stage_label.slice(0, 120),
        estimatedHours: step.estimated_hours,
        relevanceScore: step.relevance_score,
        explanation: step.explanation
      }))
    }

    const savedRecord = await replaceActiveLearningPath(
      {
        userId,
        targetGoal: resolvedGoal ? resolvedGoal.slice(0, 300) : null,
        currentLevel: resolvedLevel,
        weeklyHours,
        preferredCategoryNames,
        preferredTopics,
        strategyUsed: strategyUsed.slice(0, 50),
        items: repoItems
      },
      tx
    )

    const hydratedSaved = await hydrateSavedPathRecord(savedRecord, tx)

    return {
      success: true,
      statusCode: 201,
      data: hydratedSaved
    }
  } catch (err: unknown) {
    if (err instanceof RecommendationServiceError) {
      return {
        success: false,
        statusCode: err.statusCode,
        message: err.message
      }
    }

    const msg = err instanceof Error ? err.message : String(err)
    console.error(`[LearningPathService] Unexpected error in saveLearningPathService: ${msg}`)
    return {
      success: false,
      statusCode: 500,
      message: 'Internal learning path service error.'
    }
  }
}

/**
 * Loads the authenticated learner's active saved LearningPath with real-time progress sync.
 * Returns `{ path: null }` if the user has no active saved learning path.
 */
export const getActiveLearningPathService = async (
  userId: string,
  deps?: Pick<LearningPathServiceDeps, 'tx'>
): Promise<ServiceResponse<{ path: HydratedSavedLearningPath | null }>> => {
  try {
    const activeRecord = await findActiveLearningPathByUserId(userId, deps?.tx)
    if (!activeRecord) {
      return {
        success: true,
        statusCode: 200,
        data: { path: null }
      }
    }

    const hydratedSaved = await hydrateSavedPathRecord(activeRecord, deps?.tx)

    return {
      success: true,
      statusCode: 200,
      data: { path: hydratedSaved }
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error(`[LearningPathService] Unexpected error in getActiveLearningPathService: ${msg}`)
    return {
      success: false,
      statusCode: 500,
      message: 'Internal learning path service error.'
    }
  }
}

/**
 * Deletes a saved LearningPath owned by `userId`.
 * Returns 404 if the path does not exist or belongs to a different user.
 */
export const deleteLearningPathService = async (
  userId: string,
  pathId: string,
  deps?: Pick<LearningPathServiceDeps, 'tx'>
): Promise<ServiceResponse<{ deletedPathId: string }>> => {
  try {
    const deleted = await deleteLearningPathByIdAndUserId(pathId, userId, deps?.tx)
    if (!deleted) {
      return {
        success: false,
        statusCode: 404,
        message: 'Learning path not found.'
      }
    }

    return {
      success: true,
      statusCode: 200,
      message: 'Learning path deleted successfully.',
      data: { deletedPathId: pathId }
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error(`[LearningPathService] Unexpected error in deleteLearningPathService: ${msg}`)
    return {
      success: false,
      statusCode: 500,
      message: 'Internal learning path service error.'
    }
  }
}
