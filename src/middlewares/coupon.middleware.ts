import { body, param, query } from 'express-validator'
import { ECouponType } from '~/types/enum'
import { validateCouponValue } from '~/utils/checkoutMoney'
import { isValidUUID } from '~/utils/uuid'

export const createCouponValidator = [
  body('title').notEmpty().withMessage('Title is required'),

  body('code').notEmpty().withMessage('Coupon code is required'),

  body('value').custom((value, { req }) => {
    validateCouponValue(req.body?.type ?? ECouponType.PERCENTAGE, value, { allowZero: false, fieldName: 'value' })
    return true
  }),

  body('type').optional({ checkFalsy: true }).isIn(Object.values(ECouponType)).withMessage('Invalid coupon type'),

  body('limit').optional().isInt({ min: 1 }).withMessage('Limit must be at least 1'),

  body('startDate').optional().isISO8601().toDate(),
  body('endDate').optional().isISO8601().toDate(),

  body('courses').optional().isArray().withMessage('Courses must be an array of course IDs')
]

export const updateCouponValidator = [
  param('id')
    .notEmpty()
    .withMessage('Coupon ID is required')
    .custom((value) => isValidUUID(value))
    .withMessage('Invalid Coupon ID'),

  body('title').optional().isLength({ min: 2 }).withMessage('Title must be at least 2 characters'),

  body('code').optional().isLength({ min: 3 }).withMessage('Code must be at least 3 characters'),

  body('value')
    .optional()
    .custom((value, { req }) => {
      if (req.body?.type !== undefined) {
        validateCouponValue(req.body.type, value, { allowZero: true, fieldName: 'value' })
        return true
      }
      const num = typeof value === 'string' ? Number(value) : value
      if (typeof num !== 'number' || !Number.isFinite(num) || num < 0) {
        throw new Error('Value must be >= 0')
      }
      return true
    }),

  body('limit').optional().isInt({ min: 0 }).withMessage('Limit must be >= 0'),

  body('startDate').optional().isISO8601().toDate().withMessage('Invalid startDate'),

  body('endDate').optional().isISO8601().toDate().withMessage('Invalid endDate'),

  body('courses').optional().isArray().withMessage('Courses must be array of course IDs'),

  body('active').optional().isBoolean().withMessage('Active must be true/false')
]

export const couponIdValidator = [
  param('id')
    .notEmpty()
    .withMessage('Coupon ID is required')
    .custom((value) => isValidUUID(value))
    .withMessage('Invalid Coupon ID')
]

export const listCouponsValidator = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be >= 1'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  query('search').optional().isString(),
  query('active').optional().isBoolean().withMessage('Active must be true/false'),
  query('sortBy').optional().isIn(['createdAt', 'updatedAt', 'title']).withMessage('Invalid sortBy')
]

export const checkCouponValidator = [
  body('code').notEmpty().withMessage('Coupon code is required'),
  body('courseId')
    .notEmpty()
    .withMessage('Course ID is required')
    .custom((value) => isValidUUID(value))
    .withMessage('Invalid Course ID')
]
