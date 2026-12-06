import { ErrorRequestHandler, RequestHandler } from 'express'
import { verifySepayApiKeyAuthorization } from '~/services/sepay.service'

export const authenticateSepayWebhook: RequestHandler = (req, _res, next) => {
  try {
    const count = req.rawHeaders.filter(
      (_, index) => index % 2 === 0 && req.rawHeaders[index].toLowerCase() === 'authorization'
    ).length
    if (count !== 1) throw Object.assign(new Error('Unauthorized webhook'), { statusCode: 401 })
    verifySepayApiKeyAuthorization(req.headers.authorization)
    next()
  } catch (error: unknown) {
    next(error)
  }
}

export const requirePaymentJson: RequestHandler = (req, _res, next) => {
  if (!req.is('application/json')) {
    next(Object.assign(new Error('Content-Type must be application/json'), { statusCode: 415 }))
    return
  }
  next()
}

// Route-local normalization prevents parser/validation errors from reflecting raw
// JSON or credentials through the legacy global error handler.
export const paymentHttpErrorHandler: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
  let code = 500
  if (typeof error === 'object' && error !== null) {
    if ('statusCode' in error && typeof error.statusCode === 'number') code = error.statusCode
    else if ('status' in error && typeof error.status === 'number') code = error.status
  }
  const messages: Readonly<Record<number, string>> = {
    400: 'Invalid payment request',
    401: 'Unauthorized',
    403: 'Forbidden',
    404: 'Order not found',
    409: 'Payment request conflicts with existing state',
    413: 'Payment request body too large',
    415: 'Content-Type must be application/json without compression',
    503: 'Payment service temporarily unavailable'
  }
  if (!messages[code]) code = 500
  res.status(code).json({ success: false, error: messages[code] ?? 'Payment request failed' })
}
