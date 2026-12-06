import express from 'express'
import {
  createOrderController,
  getMyOrdersController,
  getOrderByIdController,
  getOrdersController,
  updateOrderStatusController
} from '~/controller/order.controller'
import {
  createOrderValidator,
  getOrdersValidator,
  orderIdValidator,
  updateOrderStatusValidator
} from '~/middlewares/order.middleware'
import { handleValidationErrors } from '~/middlewares/validate'
import { isAdmin, isTeacherOrAdmin } from '~/middlewares/verifyRole'
import { verifyAccessToken } from '~/middlewares/verifyToken'

const orderRouter = express.Router()

// create order : POST /api/orders  (Teacher or Admin)
orderRouter.post('/', verifyAccessToken, createOrderValidator, handleValidationErrors, createOrderController)

// get my order : GET /api/orders/my
orderRouter.get('/my', verifyAccessToken, getOrdersValidator, handleValidationErrors, getMyOrdersController)

// get order by ID : GET /api/orders/:id (Admin, Teacher, Student with scoping)
orderRouter.get('/:id', verifyAccessToken, orderIdValidator, handleValidationErrors, getOrderByIdController)

// update order : PUT /api/orders/:id (Teacher or Admin)
orderRouter.put(
  '/:id',
  verifyAccessToken,
  isTeacherOrAdmin,
  updateOrderStatusValidator,
  handleValidationErrors,
  updateOrderStatusController
)

// get orders (Admin , Teacher) : GET /api/orders

orderRouter.get(
  '/',
  verifyAccessToken,
  isTeacherOrAdmin,
  getOrdersValidator,
  handleValidationErrors,
  getOrdersController
)

export default orderRouter
