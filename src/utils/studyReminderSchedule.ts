import { DEFAULT_REMINDER_TIME, REMINDER_TIME_REGEX } from '~/models/studyReminder.model'
import { createVietnamDateTime, getVietnamCalendarDate } from '~/utils/analyticsDateRange'

/**
 * TMDEMY — STUDY REMINDER V2 SCHEDULE CALCULATOR
 *
 * Computes deterministic next-execution UTC timestamps for user-configured
 * reminderTime (`HH:mm`) and ISO weekdays (`1=Mon..7=Sun`) in `Asia/Ho_Chi_Minh` (`UTC+7`).
 */

export function normalizeReminderDaysOfWeek(daysOfWeek: number[]): number[] {
  const unique = new Set<number>()
  for (const day of daysOfWeek) {
    if (Number.isInteger(day) && day >= 1 && day <= 7) {
      unique.add(day)
    }
  }
  return Array.from(unique).sort((a, b) => a - b)
}

export function computeNextReminderRunAt(
  reminderTime: string,
  daysOfWeek: number[],
  referenceDate: Date = new Date(),
  strictFuture: boolean = true
): Date | null {
  const validDays = normalizeReminderDaysOfWeek(daysOfWeek)
  if (validDays.length === 0) {
    return null
  }

  const daySet = new Set<number>(validDays)
  const safeTime = REMINDER_TIME_REGEX.test(reminderTime) ? reminderTime : DEFAULT_REMINDER_TIME
  const [hStr, mStr] = safeTime.split(':')
  const targetHours = parseInt(hStr, 10)
  const targetMinutes = parseInt(mStr, 10)

  const refVn = getVietnamCalendarDate(referenceDate)
  const refMs = referenceDate.getTime()

  for (let offset = 0; offset <= 7; offset++) {
    const candidateUtc = createVietnamDateTime(refVn.year, refVn.month, refVn.day + offset, targetHours, targetMinutes)
    const candidateVn = getVietnamCalendarDate(candidateUtc)
    const isoDay = candidateVn.dayOfWeek === 0 ? 7 : candidateVn.dayOfWeek

    if (!daySet.has(isoDay)) {
      continue
    }

    const candidateMs = candidateUtc.getTime()
    if (strictFuture ? candidateMs > refMs : candidateMs >= refMs) {
      return candidateUtc
    }
  }

  return null
}
