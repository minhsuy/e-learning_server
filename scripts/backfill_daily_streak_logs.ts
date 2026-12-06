import 'dotenv/config'
import { PrismaClient, StreakDayStatus, XPTransactionType } from '@prisma/client'

const DAILY_STREAK_EVENT_KEY_REGEX = /^daily-streak:([0-9a-fA-F-]{36}):(\d{4}-\d{2}-\d{2})$/
const DEFAULT_BATCH_SIZE = 500

export interface BackfillDailyStreakLogsResult {
  scannedTransactions: number
  validCandidates: number
  skippedMalformed: number
  insertedCount: number
  skippedExistingCount: number
}

/**
 * Validates that a YYYY-MM-DD string represents a real calendar date (handles leap years & month lengths).
 */
export function isValidCalendarYmd(ymd: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return false

  const dt = new Date(Date.UTC(year, month - 1, day))
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day
}

/**
 * Parses `daily-streak:{userId}:{YYYY-MM-DD}` event keys safely.
 * Returns null if format, UUID match, or calendar date is invalid.
 */
export function parseDailyStreakEventKey(
  eventKey: string,
  expectedUserId?: string
): { userId: string; activityDate: string } | null {
  const match = DAILY_STREAK_EVENT_KEY_REGEX.exec(eventKey)
  if (!match) return null

  const parsedUserId = match[1].toLowerCase()
  const activityDate = match[2]

  if (expectedUserId && parsedUserId !== expectedUserId.toLowerCase()) {
    return null
  }
  if (!isValidCalendarYmd(activityDate)) {
    return null
  }

  return {
    userId: expectedUserId ?? parsedUserId,
    activityDate
  }
}

/**
 * Idempotently backfills `user_daily_streak_logs` strictly from real `xp_transactions`
 * with `type = 'DAILY_STREAK'`. Never overwrites existing/live daily streak logs.
 */
export async function backfillDailyStreakLogs(
  prismaClient: PrismaClient,
  batchSize: number = DEFAULT_BATCH_SIZE
): Promise<BackfillDailyStreakLogsResult> {
  const transactions = await prismaClient.xPTransaction.findMany({
    where: {
      type: XPTransactionType.DAILY_STREAK
    },
    select: {
      id: true,
      userId: true,
      amount: true,
      eventKey: true,
      createdAt: true
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
  })

  const dedupedByUserDate = new Map<
    string,
    {
      userId: string
      activityDate: string
      status: StreakDayStatus
      streakDayNumber: number
      activityCount: number
      xpAwarded: number
      firstActivityAt: Date
      lastActivityAt: Date
    }
  >()

  let skippedMalformed = 0

  for (const tx of transactions) {
    const parsed = parseDailyStreakEventKey(tx.eventKey, tx.userId)
    if (!parsed) {
      skippedMalformed += 1
      continue
    }

    const dedupeKey = `${parsed.userId}:${parsed.activityDate}`
    if (!dedupedByUserDate.has(dedupeKey)) {
      dedupedByUserDate.set(dedupeKey, {
        userId: parsed.userId,
        activityDate: parsed.activityDate,
        status: StreakDayStatus.COMPLETED,
        streakDayNumber: 1,
        activityCount: 1,
        xpAwarded: tx.amount,
        firstActivityAt: tx.createdAt,
        lastActivityAt: tx.createdAt
      })
    }
  }

  const candidateRows = Array.from(dedupedByUserDate.values())
  let insertedCount = 0

  for (let i = 0; i < candidateRows.length; i += batchSize) {
    const chunk = candidateRows.slice(i, i + batchSize)
    const res = await prismaClient.userDailyStreakLog.createMany({
      data: chunk,
      skipDuplicates: true
    })
    insertedCount += res.count
  }

  return {
    scannedTransactions: transactions.length,
    validCandidates: candidateRows.length,
    skippedMalformed,
    insertedCount,
    skippedExistingCount: candidateRows.length - insertedCount
  }
}

async function runCli(): Promise<void> {
  const prismaClient = new PrismaClient()
  try {
    console.log('[BackfillDailyStreakLogs] Scanning xp_transactions (type = DAILY_STREAK)...')
    const result = await backfillDailyStreakLogs(prismaClient, DEFAULT_BATCH_SIZE)
    console.log('[BackfillDailyStreakLogs] Completed:', JSON.stringify(result, null, 2))
  } finally {
    await prismaClient.$disconnect()
  }
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/backfill_daily_streak_logs.ts')

if (isDirectExecution) {
  runCli().catch((error) => {
    console.error('[BackfillDailyStreakLogs] Fatal error:', error)
    process.exit(1)
  })
}
