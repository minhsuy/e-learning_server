import { body, query } from 'express-validator'
import { createOrderValidator } from './order.middleware'

// Syntax only. Backend pricing, availability and ownership stay in services.
export const paymentCheckoutValidator = [
  ...createOrderValidator,
  body()
    .custom(
      (value: unknown) =>
        typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value) &&
        Object.keys(value).every((key) => key === 'courseId' || key === 'couponCode')
    )
    .withMessage('Only courseId and couponCode are accepted'),
  body('couponCode').optional().isString().isLength({ min: 1, max: 100 }).withMessage('Invalid coupon code')
]

export const paymentReconciliationValidator = [
  query('from').optional().isISO8601({ strict: true }).withMessage('Invalid start timestamp'),
  query('to').optional().isISO8601({ strict: true }).withMessage('Invalid end timestamp'),
  query('limit').optional().isInt({ min: 1, max: 200 }).withMessage('Limit must be between 1 and 200'),
  query('external').optional().isIn(['true', 'false']).withMessage('Invalid external flag')
]
