import express from 'express'
import { verifyCertificateController } from '~/controller/certificate.controller'
import { verifyCertificateCodeParamValidator } from '~/middlewares/certificate.middleware'
import { publicCertificateVerifyRateLimiter } from '~/middlewares/publicRateLimit.middleware'
import { handleValidationErrors } from '~/middlewares/validate'

/**
 * TMDEMY — PUBLIC API ROUTER (`/api/public`)
 *
 * Hosts unauthenticated public verification & portfolio endpoints
 * with strict PII redaction and IP-based sliding-window rate limiting.
 */
const publicRouter = express.Router()

// GET /api/public/certificates/:code/verify - Canonical public certificate verification (NO JWT)
publicRouter.get(
  '/certificates/:code/verify',
  publicCertificateVerifyRateLimiter,
  verifyCertificateCodeParamValidator,
  handleValidationErrors,
  verifyCertificateController
)

export default publicRouter
