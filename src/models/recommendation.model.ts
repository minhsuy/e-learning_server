import { z } from 'zod'

/**
 * TMDEMY — RECOMMENDATION DATA MODELS & SCHEMAS (REC-09)
 *
 * Defines runtime validation schemas (Zod) and inferred TypeScript types
 * matching the REC-08 FastAPI microservice contracts and TMdemy application layer.
 */

// ==========================================
// 1. LEARNER PROFILE SCHEMAS (REC-06 / REC-08)
// ==========================================

export const LearnerLevelEnum = z.enum(['BEGINNER', 'INTERMEDIATE', 'ADVANCED'])
export type LearnerLevel = z.infer<typeof LearnerLevelEnum>

export const LearnerInteractionSchema = z.object({
  course_id: z.string(),
  progress: z.number().int().min(0).max(100).default(0),
  status: z.string().default('ACTIVE'),
  rating: z.number().int().min(1).max(5).nullable().optional(),
  is_favorite: z.boolean().default(false),
  enrolled_at: z.string().nullable().optional(),
  completed_at: z.string().nullable().optional()
})
export type LearnerInteraction = z.infer<typeof LearnerInteractionSchema>

export const LearnerProfileSchema = z.object({
  user_id: z.string().nullable().optional(),
  preferred_category_ids: z.array(z.string()).default([]),
  preferred_category_names: z.array(z.string()).default([]),
  preferred_topics: z.array(z.string()).default([]),
  preferred_level: LearnerLevelEnum.nullable().optional(),
  interactions: z.array(LearnerInteractionSchema).default([]),
  completed_course_ids: z.array(z.string()).default([])
})
export type LearnerProfile = z.infer<typeof LearnerProfileSchema>

// ==========================================
// 2. MICROSERVICE REQUEST SCHEMAS (REC-08)
// ==========================================

export const HybridSimilarRequestSchema = z.object({
  course_id: z.string(),
  top_k: z.number().int().min(1).max(50).optional(),
  retrieval_depth: z.number().int().min(10).max(200).optional(),
  enable_diversity: z.boolean().optional(),
  max_courses_per_category: z.number().int().min(1).max(10).optional()
})
export type HybridSimilarRequest = z.infer<typeof HybridSimilarRequestSchema>

export const HybridPersonalizedRequestSchema = z.object({
  profile: LearnerProfileSchema,
  top_k: z.number().int().min(1).max(50).optional(),
  retrieval_depth: z.number().int().min(10).max(200).optional(),
  filter_completed: z.boolean().optional(),
  filter_enrolled: z.boolean().optional(),
  enable_diversity: z.boolean().optional(),
  max_courses_per_category: z.number().int().min(1).max(10).optional()
})
export type HybridPersonalizedRequest = z.infer<typeof HybridPersonalizedRequestSchema>

// ==========================================
// 3. MICROSERVICE RESPONSE SCHEMAS (REC-08)
// ==========================================

export const HybridScoreBreakdownSchema = z.object({
  bm25_rank: z.number().nullable().optional(),
  e5_rank: z.number().nullable().optional(),
  bm25_score: z.number().nullable().optional(),
  e5_score: z.number().nullable().optional(),
  rrf_score: z.number(),
  normalized_hybrid_score: z.number(),
  personalization_score: z.number().nullable().optional(),
  final_score: z.number()
})
export type HybridScoreBreakdown = z.infer<typeof HybridScoreBreakdownSchema>

export const HybridRecommendationItemSchema = z.object({
  course_id: z.string(),
  title: z.string(),
  category_name: z.string(),
  category_id: z.string(),
  level: z.string(),
  price: z.number(),
  rank: z.number().int(),
  score: z.number(),
  score_breakdown: HybridScoreBreakdownSchema,
  explanation: z.string()
})
export type HybridRecommendationItem = z.infer<typeof HybridRecommendationItemSchema>

export const HybridRecommendationResponseSchema = z.object({
  mode: z.enum(['item_to_item', 'personalized']),
  strategy_used: z.string(),
  target_course_id: z.string().nullable().optional(),
  user_id: z.string().nullable().optional(),
  total_candidates_retrieved: z.number().int(),
  filtered_courses_count: z.number().int(),
  recommendations: z.array(HybridRecommendationItemSchema),
  models_used: z.array(z.string()),
  fusion_method: z.string().default('rrf'),
  fallback_used: z.boolean().default(false),
  fallback_reason: z.string().nullable().optional(),
  inference_latency_ms: z.number()
})
export type HybridRecommendationResponse = z.infer<typeof HybridRecommendationResponseSchema>

// ==========================================
// 4. FRONTEND HYDRATED DTO CONTRACTS
// ==========================================

export interface HydratedRecommendationAuthor {
  id: string
  _id: string
  username: string
  avatar: string | null
  role: string
}

export interface HydratedRecommendationCategory {
  id: string
  _id: string
  name: string
  slug: string
}

export interface HydratedRecommendationCourse {
  id: string
  _id: string
  title: string
  slug: string
  image: string
  intro_url: string
  introUrl: string
  description: string
  type: string
  status?: string
  level: string
  price: number
  old_price: number
  oldPrice: number
  view: number
  sold: number
  createdAt: Date
  updatedAt?: Date
  _destroy: boolean
  averageRating: number
  ratingCount: number
  totalDuration: number
  rejectionReason: string | null
  category?: HydratedRecommendationCategory
  author?: HydratedRecommendationAuthor
}

export interface HydratedRecommendationItem {
  course: HydratedRecommendationCourse
  rank: number
  score: number
  explanation: string
  score_breakdown?: HybridScoreBreakdown
}

export interface HydratedRecommendationResponse {
  mode: string
  strategy_used: string
  models_used: string[]
  fusion_method: string
  fallback_used: boolean
  fallback_reason?: string | null
  total_candidates_retrieved: number
  filtered_courses_count: number
  recommendations: HydratedRecommendationItem[]
}

export interface RecommendationHealthData {
  status: string
  service: string
  ready: boolean
  catalog_course_count?: number
}

// ==========================================
// 5. LEARNING PATH SCHEMAS & DTOs (REC-11 / REC-12)
// ==========================================

export const LearningPathRequestSchema = z.object({
  target_goal: z.string().max(300).nullable().optional(),
  preferred_category_names: z.array(z.string()).default([]),
  preferred_topics: z.array(z.string()).default([]),
  current_level: LearnerLevelEnum.default('BEGINNER'),
  weekly_hours: z.number().min(1.0).max(60.0).default(6.0),
  max_courses: z.number().int().min(2).max(15).default(6),
  profile: LearnerProfileSchema.nullable().optional()
})
export type LearningPathRequest = z.infer<typeof LearningPathRequestSchema>

export const LearningPathMilestoneSchema = z.object({
  stage_index: z.number().int().min(1),
  stage_label: z.string(),
  target_level: z.string(),
  course_count: z.number().int().min(0),
  estimated_hours: z.number().min(0),
  estimated_weeks: z.number().min(0)
})
export type LearningPathMilestone = z.infer<typeof LearningPathMilestoneSchema>

export const LearningPathStepSchema = z.object({
  step_order: z.number().int().min(1),
  stage_index: z.number().int().min(1),
  stage_label: z.string(),
  course_id: z.string(),
  title: z.string(),
  category_name: z.string(),
  category_id: z.string(),
  level: z.string(),
  price: z.number(),
  is_in_progress: z.boolean().default(false),
  current_progress: z.number().min(0).max(100).default(0),
  estimated_hours: z.number().min(0),
  relevance_score: z.number(),
  explanation: z.string()
})
export type LearningPathStep = z.infer<typeof LearningPathStepSchema>

export const LearningPathResponseSchema = z.object({
  strategy_used: z.string(),
  current_level: z.string(),
  target_goal: z.string().nullable().optional(),
  total_courses: z.number().int().min(0),
  total_estimated_hours: z.number().min(0),
  estimated_weeks: z.number().min(0),
  total_estimated_price: z.number().min(0),
  milestones: z.array(LearningPathMilestoneSchema),
  steps: z.array(LearningPathStepSchema),
  models_used: z.array(z.string()),
  inference_latency_ms: z.number()
})
export type LearningPathResponse = z.infer<typeof LearningPathResponseSchema>

export type LearningPathStepStatus = 'COMPLETED' | 'IN_PROGRESS' | 'UP_NEXT' | 'LOCKED_RECOMMENDED'

export interface HydratedLearningPathStep {
  id?: string
  step_order: number
  stage_index: number
  stage_label: string
  course_id: string
  course: HydratedRecommendationCourse
  estimated_hours: number
  relevance_score: number
  explanation: string
  isEnrolled: boolean
  isCompleted: boolean
  currentProgress: number
  remainingEstimatedHours: number
  stepStatus: LearningPathStepStatus
}

export interface HydratedLearningPathPreview {
  strategy_used: string
  current_level: LearnerLevel
  target_goal: string | null
  weekly_hours: number
  preferred_category_names: string[]
  preferred_topics: string[]
  total_courses: number
  total_estimated_hours: number
  estimated_weeks: number
  total_estimated_price: number
  milestones: LearningPathMilestone[]
  steps: HydratedLearningPathStep[]
  models_used: string[]
  inference_latency_ms: number
}

export interface HydratedSavedLearningPath {
  id: string
  _id: string
  user_id: string
  target_goal: string | null
  current_level: LearnerLevel
  weekly_hours: number
  preferred_category_names: string[]
  preferred_topics: string[]
  strategy_used: string
  is_active: boolean
  created_at: Date
  updated_at: Date
  total_courses: number
  total_estimated_hours: number
  estimated_weeks: number
  total_estimated_price: number
  milestones: LearningPathMilestone[]
  steps: HydratedLearningPathStep[]
  completedCoursesCount: number
  overallProgressPercent: number
  remainingHours: number
  remainingWeeks: number
}

export interface LearnerPathContext {
  hasLearningHistory: boolean
  interactionCount: number
  completedCoursesCount: number
  inProgressCoursesCount: number
  highestCompletedLevel: LearnerLevel | null
  recommendedStartLevel: LearnerLevel
  detectionReason: string
  topCategories: string[]
}
