import asyncHandler from 'express-async-handler'
import { Request, Response } from 'express'
import {
  createOrderService,
  getMyOrdersService,
  getOrderByIdService,
  getOrdersService,
  updateOrderStatusService
} from '~/services/order.service'

export const createOrderController = asyncHandler(async (req: Request, res: Response): Promise<any> => {
  const { userId } = req.user as { userId: string }
  const { courseId, couponCode } = req.body
  const result = await createOrderService({
    userId,
    courseId,
    couponCode
  })
  return res.status(result.statusCode || 200).json(result)
})

// get my orders :

export const getMyOrdersController = asyncHandler(async (req: Request, res: Response): Promise<any> => {
  const { userId } = req.user as { userId: string }

  const { page = 1, limit = 10, status } = req.query

  const result = await getMyOrdersService({
    userId,
    page: Number(page),
    limit: Number(limit),
    status: status as string
  })

  return res.status(result.statusCode || 200).json(result)
})

// get order by ID (Admin, Teacher if course author, User if order owner)
export const getOrderByIdController = asyncHandler(async (req: Request, res: Response): Promise<any> => {
  res.setHeader('Cache-Control', 'no-store')
  const id = (Array.isArray(req.params.id) ? req.params.id[0] : req.params.id) || ''
  const user = req.user as { userId?: string; id?: string; role?: string } | undefined
  const userId = user?.userId || user?.id || ''
  const role = user?.role || ''

  const result = await getOrderByIdService({
    orderId: id,
    userId,
    role
  })

  return res.status(result.statusCode || 200).json(result)
})

// update order (teacher or admin)
export const updateOrderStatusController = asyncHandler(async (req: Request, res: Response): Promise<any> => {
  const id = req.params.id as string
  const { status } = req.body
  const user = req.user as { userId?: string; id?: string; role?: string } | undefined
  const userId = user?.userId || user?.id || ''
  const role = user?.role || ''

  const result = await updateOrderStatusService({
    orderId: id,
    status,
    rejectedReason: req.body.rejectedReason || req.body.reason,
    userId,
    role
  })
  return res.status(result.statusCode || 200).json(result)
})

// get orders by admin or teacher
export const getOrdersController = asyncHandler(async (req: Request, res: Response): Promise<any> => {
  const {
    page,
    limit,
    search,
    status,
    sortBy,
    sortOrder,
    paymentMethod,
    courseId,
    createdFrom,
    createdTo,
    paidFrom,
    paidTo
  } = req.query

  const user = req.user as { userId?: string; id?: string; role?: string } | undefined
  const userId = user?.userId || user?.id || ''
  const role = user?.role || ''

  const result = await getOrdersService({
    page: Number(page) || 1,
    limit: Number(limit) || 10,
    search: search ? String(search) : undefined,
    status: status ? String(status) : undefined,
    sortBy: sortBy ? String(sortBy) : 'createdAt',
    sortOrder: typeof sortOrder === 'string' ? sortOrder : undefined,
    paymentMethod: typeof paymentMethod === 'string' ? paymentMethod : undefined,
    courseId: typeof courseId === 'string' ? courseId : undefined,
    createdFrom: typeof createdFrom === 'string' ? createdFrom : undefined,
    createdTo: typeof createdTo === 'string' ? createdTo : undefined,
    paidFrom: typeof paidFrom === 'string' ? paidFrom : undefined,
    paidTo: typeof paidTo === 'string' ? paidTo : undefined,
    userId,
    role
  })

  return res.status(result.statusCode || 200).json(result)
})
