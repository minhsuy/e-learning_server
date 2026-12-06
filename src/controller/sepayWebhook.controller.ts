import { RequestHandler } from 'express'
import { ingestSepayWebhookService } from '~/services/paymentHttp.service'

export const sepayWebhookController: RequestHandler = async (req, res, next) => {
  try {
    const body: unknown = req.body
    if (!Buffer.isBuffer(body)) throw Object.assign(new Error('Invalid webhook body'), { statusCode: 400 })
    await ingestSepayWebhookService(body, req.headers.authorization)
    // Durable commit completed; fulfillment is independently driven by the inbox worker.
    res.status(200).json({ success: true })
  } catch (error: unknown) {
    next(error)
  }
}
