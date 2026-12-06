import express from 'express'
import { sepayWebhookController } from '~/controller/sepayWebhook.controller'
import {
  paymentCheckoutController,
  paymentStatusController,
  paymentInstructionsController,
  paymentReconciliationController,
  paymentDiagnosticsController
} from '~/controller/payment.controller'
import {
  authenticateSepayWebhook,
  paymentHttpErrorHandler,
  requirePaymentJson
} from '~/middlewares/sepayWebhook.middleware'
import { paymentCheckoutValidator, paymentReconciliationValidator } from '~/middlewares/payment.middleware'
import { verifyAccessToken } from '~/middlewares/verifyToken'
import { handleValidationErrors } from '~/middlewares/validate'
import { validateRouteUUIDParam } from '~/utils/uuid'

const paymentRouter = express.Router()
// Payment state, recipient instructions and diagnostics must not be cached,
// including JWT/validation failures handled before the controllers run.
paymentRouter.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next() })
paymentRouter.post(
  '/sepay/webhook',
  authenticateSepayWebhook,
  requirePaymentJson,
  express.raw({ type: 'application/json', limit: '64kb', inflate: false }),
  sepayWebhookController
)
paymentRouter.all('/sepay/webhook', (_req, res) => {
  res.setHeader('Allow', 'POST')
  res.status(405).json({ success: false, error: 'Method not allowed' })
})
paymentRouter.post(
  '/checkout',
  verifyAccessToken,
  requirePaymentJson,
  express.json({ limit: '16kb', inflate: false }),
  paymentCheckoutValidator,
  handleValidationErrors,
  paymentCheckoutController
)
paymentRouter.get(
  '/orders/:orderId/instructions',
  (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next() },
  verifyAccessToken,
  validateRouteUUIDParam('orderId'),
  handleValidationErrors,
  paymentInstructionsController
)
paymentRouter.get(
  '/orders/:orderId/status',
  verifyAccessToken,
  validateRouteUUIDParam('orderId'),
  handleValidationErrors,
  paymentStatusController
)
paymentRouter.get(
  '/admin/reconciliation',
  verifyAccessToken,
  paymentReconciliationValidator,
  handleValidationErrors,
  paymentReconciliationController
)
paymentRouter.get('/admin/diagnostics', verifyAccessToken, paymentDiagnosticsController)
paymentRouter.use(paymentHttpErrorHandler)
export default paymentRouter
