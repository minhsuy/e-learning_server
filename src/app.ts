import express from 'express'
import cors from 'cors'
import { indexRoutes } from './routes/index.route'
import paymentRouter from './routes/payment.route'
import { errorHandler } from './middlewares/errorHandler'

// The same application factory is used by production startup and local HTTP tests.
// Importing it starts no HTTP server, cron job, payment worker or Telegram polling.
export const createApp = () => {
  const app = express()
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) return callback(null, true)
        try {
          const url = new URL(origin)
          const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
          const lanParts = url.hostname.split('.')
          const localLan = lanParts.length === 4 && lanParts[0] === '192' && lanParts[1] === '168' &&
            lanParts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
          if (['http:', 'https:'].includes(url.protocol) && url.origin === origin && (localHost || localLan)) {
            return callback(null, true)
          }
        } catch { /* Reject malformed origins without reflecting their value. */ }
        callback(new Error('Not allowed by CORS'))
      },
      credentials: true
    })
  )
  // Authentication and the 64 KiB raw-body limit run before the legacy JSON parser.
  app.use('/api/payments', paymentRouter)
  app.use(express.json())
  indexRoutes(app)
  app.use(errorHandler)
  return app
}
