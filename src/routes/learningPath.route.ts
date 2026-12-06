import { Router } from 'express'
import { body } from 'express-validator'
import {
  deleteLearningPathController,
  generateLearningPathController,
  getActiveLearningPathController,
  getLearnerPathContextController,
  saveLearningPathController
} from '~/controller/learningPath.controller'
import { handleValidationErrors } from '~/middlewares/validate'
import { verifyAccessToken } from '~/middlewares/verifyToken'
import { isValidUUID, validateRouteUUIDParam } from '~/utils/uuid'

const learningPathRouter = Router()

const MAX_PREFERENCE_LIST_ITEMS = 10
const MAX_PREFERENCE_ITEM_LENGTH = 100

/**
 * Validates optional string[] or comma-delimited string preference fields
 * (preferred_category_names, preferred_topics) with max 10 items, each max 100 chars.
 */
const validatePreferenceListBody = (fieldName: string) =>
  body(fieldName)
    .optional({ values: 'null' })
    .custom((value: unknown) => {
      const rawItems: unknown[] = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [value]

      if (!rawItems.every((item) => typeof item === 'string')) {
        throw new Error(`${fieldName} must contain only string values`)
      }

      const trimmedItems = (rawItems as string[]).map((item) => item.trim()).filter(Boolean)
      if (trimmedItems.length > MAX_PREFERENCE_LIST_ITEMS) {
        throw new Error(`${fieldName} must contain at most ${MAX_PREFERENCE_LIST_ITEMS} items`)
      }

      for (const item of trimmedItems) {
        if (item.length > MAX_PREFERENCE_ITEM_LENGTH) {
          throw new Error(`Each item in ${fieldName} must be at most ${MAX_PREFERENCE_ITEM_LENGTH} characters`)
        }
      }

      return true
    })

const commonLearningPathBodyValidators = [
  body('target_goal')
    .optional({ values: 'null' })
    .isString()
    .withMessage('target_goal must be a string')
    .trim()
    .isLength({ max: 300 })
    .withMessage('target_goal must be at most 300 characters'),
  body('current_level')
    .optional({ values: 'null' })
    .customSanitizer((v) => (typeof v === 'string' ? v.trim().toUpperCase() : v))
    .isIn(['BEGINNER', 'INTERMEDIATE', 'ADVANCED'])
    .withMessage('current_level must be one of: BEGINNER, INTERMEDIATE, ADVANCED'),
  body('weekly_hours')
    .optional({ values: 'null' })
    .isFloat({ min: 1, max: 60 })
    .withMessage('weekly_hours must be a number between 1 and 60'),
  body('max_courses')
    .optional({ values: 'null' })
    .isInt({ min: 2, max: 15 })
    .withMessage('max_courses must be an integer between 2 and 15'),
  validatePreferenceListBody('preferred_category_names'),
  validatePreferenceListBody('preferred_topics')
]

const submittedStepsValidator = body('steps')
  .optional({ values: 'null' })
  .isArray({ min: 1, max: 15 })
  .withMessage('steps must be an array containing between 1 and 15 items')
  .custom((steps: unknown[]) => {
    for (const step of steps) {
      if (!step || typeof step !== 'object') {
        throw new Error('Each item in steps must be an object')
      }
      const obj = step as Record<string, unknown>
      if (typeof obj.course_id !== 'string' || !isValidUUID(obj.course_id)) {
        throw new Error('Each step must contain a valid UUID course_id')
      }
      if (typeof obj.stage_index !== 'number' || !Number.isInteger(obj.stage_index) || obj.stage_index < 1) {
        throw new Error('Each step must contain an integer stage_index >= 1')
      }
      if (typeof obj.stage_label !== 'string' || obj.stage_label.trim().length === 0 || obj.stage_label.length > 120) {
        throw new Error('Each step must contain a non-empty stage_label (max 120 characters)')
      }
      if (typeof obj.estimated_hours !== 'number' || !Number.isFinite(obj.estimated_hours) || obj.estimated_hours < 0) {
        throw new Error('Each step must contain a non-negative estimated_hours')
      }
      if (typeof obj.relevance_score !== 'number' || !Number.isFinite(obj.relevance_score)) {
        throw new Error('Each step must contain a numeric relevance_score')
      }
      if (typeof obj.explanation !== 'string') {
        throw new Error('Each step must contain a string explanation')
      }
    }
    return true
  })

/**
 * @route   POST /api/learning-paths/generate
 * @desc    Generate a hydrated Personalized Learning Path preview (non-persistent)
 * @access  Private (Authenticated Learners)
 */
learningPathRouter.post(
  '/generate',
  [verifyAccessToken, ...commonLearningPathBodyValidators, handleValidationErrors],
  generateLearningPathController
)

/**
 * @route   POST /api/learning-paths
 * @desc    Generate (or save validated steps) and persist as active Learning Path
 * @access  Private (Authenticated Learners)
 */
learningPathRouter.post(
  '/',
  [verifyAccessToken, ...commonLearningPathBodyValidators, submittedStepsValidator, handleValidationErrors],
  saveLearningPathController
)

/**
 * @route   GET /api/learning-paths/context
 * @desc    Retrieve learner history summary & auto-detected starting proficiency level
 * @access  Private (Authenticated Learners)
 */
learningPathRouter.get('/context', [verifyAccessToken], getLearnerPathContextController)

/**
 * @route   GET /api/learning-paths/me
 * @desc    Retrieve active saved Learning Path with live progress synchronization
 * @access  Private (Authenticated Learners)
 */
learningPathRouter.get('/me', [verifyAccessToken], getActiveLearningPathController)

/**
 * @route   DELETE /api/learning-paths/:pathId
 * @desc    Delete a saved Learning Path owned by the authenticated learner
 * @access  Private (Authenticated Learners)
 */
learningPathRouter.delete(
  '/:pathId',
  [verifyAccessToken, validateRouteUUIDParam('pathId'), handleValidationErrors],
  deleteLearningPathController
)

export default learningPathRouter
