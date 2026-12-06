import { RequestHandler } from 'express'
import { createPaymentCheckoutService, getPaymentStatusService, getPaymentInstructionsService } from '~/services/paymentHttp.service'
import { getPaymentDiagnosticsService, getPaymentReconciliationService } from '~/services/paymentReconciliation.service'

export const paymentCheckoutController: RequestHandler = async (req, res, next) => {
  try {
    const result = await createPaymentCheckoutService(req.user?.userId ?? '', req.body)
    res.status(result.reused ? 200 : 201).json({ success: true, data: result })
  } catch (error: unknown) {
    next(error)
  }
}

export const paymentStatusController: RequestHandler = async (req, res, next) => {
  try {
    const orderId = req.params.orderId
    if (typeof orderId !== 'string') throw Object.assign(new Error('Invalid Order ID'), { statusCode: 400 })
    const result = await getPaymentStatusService(req.user?.userId ?? '', orderId)
    res.status(200).json({ success: true, data: result })
  } catch (error: unknown) {
    next(error)
  }
}

export const paymentInstructionsController: RequestHandler = async (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store')
  try {
    const orderId = req.params.orderId
    if (typeof orderId !== 'string') throw Object.assign(new Error('Invalid Order ID'), { statusCode: 400 })
    res.status(200).json({ success: true, data: await getPaymentInstructionsService(req.user?.userId ?? '', orderId) })
  } catch (error: unknown) {
    next(error)
  }
}

export const paymentReconciliationController: RequestHandler = async (req, res, next) => {
  try {
    res
      .status(200)
      .json({ success: true, data: await getPaymentReconciliationService(req.user?.userId ?? '', req.query) })
  } catch (error: unknown) {
    next(error)
  }
}
export const paymentDiagnosticsController: RequestHandler = async (req, res, next) => {
  try {
    res.status(200).json({ success: true, data: await getPaymentDiagnosticsService(req.user?.userId ?? '') })
  } catch (error: unknown) {
    next(error)
  }
}
