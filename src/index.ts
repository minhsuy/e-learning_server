import { connectPrisma, prisma } from './config/prisma'
import { createApp } from './app'
import dotenv from 'dotenv'
import './cronJobs/deleteUnverifiedUsers'
import './cronJobs/aiJobReconciliation.cron'
import http from 'http'
import { initSocket } from './socket/initSocket'
import { initTelegramBot, stopTelegramBot } from './telegram/bot'
import { startTelegramReportScheduler, stopTelegramReportScheduler } from './jobs/telegramReportScheduler'
import { startStudyReminderWorker, stopStudyReminderWorker } from './jobs/studyReminderWorker'
import { startSepayWebhookWorker, stopSepayWebhookWorker } from './services/sepayWebhookWorker.service'
import { startCommissionReleaseWorker, stopCommissionReleaseWorker } from './services/commissionReleaseWorker.service'

dotenv.config()
const app = createApp()
connectPrisma().catch((err) => {
  console.error('Prisma initialization error on startup:', err.message)
})

const port = process.env.PORT

const server = http.createServer(app)

const io = initSocket(server)
server.listen(port, () => {
  console.log(`Server is running on port : http://localhost:${port}`)
  // Initialize Telegram Teacher Bot (TG-01) in background
  initTelegramBot().catch((err) => {
    console.error('[TelegramBot] Initialization error:', err.message)
  })
  // Start Automated Telegram Report Scheduler (TG-05)
  startTelegramReportScheduler()
  // Start Study Reminder V2 Worker (Enrollment-grounded)
  startStudyReminderWorker()
  startSepayWebhookWorker()
  startCommissionReleaseWorker()
})

// Graceful shutdown handling
let shuttingDown = false
const handleShutdown = async (signal: string) => {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`[Server] Received ${signal}. Shutting down gracefully...`)
  stopTelegramReportScheduler()
  // Socket.IO close also closes its attached HTTP server; await the complete lifecycle.
  await Promise.all([
    stopStudyReminderWorker(),
    stopSepayWebhookWorker(),
    stopCommissionReleaseWorker(),
    stopTelegramBot(),
    io.close()
  ])
  await prisma.$disconnect()
  console.log('[Server] HTTP server, study reminder worker, payment worker, and commission release worker stopped.')
  process.exit(0)
}

process.on('SIGINT', () => handleShutdown('SIGINT'))
process.on('SIGTERM', () => handleShutdown('SIGTERM'))
