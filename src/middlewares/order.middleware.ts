import { body, param, query } from 'express-validator'
import { EOrderStatus } from '~/types/enum'
import { isValidUUID } from '~/utils/uuid'
import { orderListQuerySchema } from '~/models/order.model'

export const createOrderValidator = [
  body('courseId')
    .notEmpty()
    .withMessage('Course ID is required')
    .custom((value) => isValidUUID(value))
    .withMessage('Invalid Course ID'),

  body('couponCode').optional().notEmpty().withMessage('Coupon is required')
]

export const orderIdValidator = [
  param('id')
    .notEmpty()
    .withMessage('Order ID is required')
    .custom((value) => isValidUUID(value))
    .withMessage('Invalid Order ID')
]

export const updateOrderStatusValidator = [
  param('id')
    .notEmpty()
    .withMessage('Order ID is required')
    .custom((value) => isValidUUID(value))
    .withMessage('Invalid Order ID'),

  body('status')
    .notEmpty()
    .custom((val) => {
      const s = String(val).toLowerCase()
      return Object.values(EOrderStatus).includes(s as EOrderStatus)
    })
    .withMessage('Invalid order status'),

  body('rejectedReason')
    .optional({ checkFalsy: true, nullable: true })
    .isString()
    .withMessage('rejectedReason must be a string'),

  body('reason').optional({ checkFalsy: true, nullable: true }).isString().withMessage('reason must be a string')
]

export const getOrdersValidator = [
  query('page').optional().isInt({ min: 1, max: 1000000 }).withMessage('Page must be between 1 and 1000000'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  query('status')
    .optional({ checkFalsy: true })
    .custom((val) => {
      const s = String(val).toLowerCase()
      return Object.values(EOrderStatus).includes(s as EOrderStatus)
    })
    .withMessage('Invalid status'),
  query('search').optional().isString().isLength({ max: 200 }),
  query('sortBy').optional().isIn(['createdAt', 'updatedAt', 'total', 'paidAt']),
  query('sortOrder').optional().isIn(['asc', 'desc']),
  query('paymentMethod').optional().isIn(['sepay_bank_transfer', 'manual_bank_transfer', 'free', 'legacy_unknown']),
  query('courseId')
    .optional()
    .custom((value) => isValidUUID(value)),
  ...['createdFrom', 'createdTo', 'paidFrom', 'paidTo'].map((name) =>
    query(name).optional().isISO8601({ strict: true })
  ),
  query()
    .custom((value) => orderListQuerySchema.safeParse(value).success)
    .withMessage('Invalid order filters or date range')
]
