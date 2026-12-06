import express from 'express'
import { body, query } from 'express-validator'
import {
  getStudyReminderHistoryController,
  getStudyReminderPreviewTargetController,
  getStudyReminderSettingsController,
  triggerTestStudyReminderController,
  updateStudyReminderSettingsController
} from '~/controller/studyReminder.controller'
import { handleValidationErrors } from '~/middlewares/validate'
import { verifyAccessToken } from '~/middlewares/verifyToken'
import { REMINDER_TIME_REGEX } from '~/models/studyReminder.model'

const studyReminderRouter = express.Router()

const validateUpdateStudyReminderSettings = [
  body('isEnabled').optional().isBoolean().withMessage('isEnabled must be a boolean'),
  body('reminderTime')
    .optional()
    .isString()
    .matches(REMINDER_TIME_REGEX)
    .withMessage('reminderTime must be in HH:mm (24h) format'),
  body('daysOfWeek')
    .optional()
    .isArray({ min: 1, max: 7 })
    .withMessage('daysOfWeek must be an array of 1 to 7 weekdays (1..7)')
    .custom((arr: unknown[]) => {
      const seen = new Set<number>()
      for (const item of arr) {
        if (typeof item !== 'number' || !Number.isInteger(item) || item < 1 || item > 7) {
          throw new Error('daysOfWeek items must be integers between 1 and 7')
        }
        if (seen.has(item)) {
          throw new Error('daysOfWeek must not contain duplicate values')
        }
        seen.add(item)
      }
      return true
    }),
  body('timezone').optional().isString().trim().isLength({ min: 1, max: 50 }),
  body('channelInApp').optional().isBoolean().withMessage('channelInApp must be a boolean'),
  body('channelEmail').optional().isBoolean().withMessage('channelEmail must be a boolean'),
  body('streakAtRiskEnabled').optional().isBoolean().withMessage('streakAtRiskEnabled must be a boolean'),
  body('inactivityDaysThreshold')
    .optional()
    .isInt({ min: 2, max: 14 })
    .withMessage('inactivityDaysThreshold must be an integer between 2 and 14'),
  handleValidationErrors
]

const validateHistoryQuery = [
  query('limit').optional().isInt({ min: 1, max: 50 }).withMessage('limit must be an integer between 1 and 50'),
  handleValidationErrors
]

studyReminderRouter.get('/settings', verifyAccessToken, getStudyReminderSettingsController)
studyReminderRouter.put(
  '/settings',
  verifyAccessToken,
  validateUpdateStudyReminderSettings,
  updateStudyReminderSettingsController
)
studyReminderRouter.get('/history', verifyAccessToken, validateHistoryQuery, getStudyReminderHistoryController)
studyReminderRouter.post('/test-trigger', verifyAccessToken, triggerTestStudyReminderController)
studyReminderRouter.get('/preview-target', verifyAccessToken, getStudyReminderPreviewTargetController)

export default studyReminderRouter
