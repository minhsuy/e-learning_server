/**
 * TMDEMY — FINANCIAL ANALYTICS DATE & TIMEZONE UTILITIES
 *
 * Implements deterministic date boundary resolution, timezone conversions,
 * and zero-filled time bucketing for Financial and Commerce Analytics.
 * Default reporting timezone is 'Asia/Ho_Chi_Minh' (+07:00, no DST).
 */

export const DEFAULT_REPORTING_TIMEZONE = 'Asia/Ho_Chi_Minh'
export const VIETNAM_UTC_OFFSET_HOURS = 7

export type TimeBasis = 'createdAt' | 'paidAt' | 'recognizedAt'
export type Granularity = 'day' | 'month'

export interface ResolvedAnalyticsDateRange {
  startDate?: Date
  endDate?: Date
  isMonthly: boolean
  granularity: Granularity
  timeBasis: TimeBasis
  timezone: string
  error?: string
}

/**
 * Validates a YYYY-MM-DD date string for strict calendar validity (e.g. rejects 2026-02-31).
 */
export function isValidCalendarDateString(str: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return false
  const [year, month, day] = str.split('-').map(Number)
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const d = new Date(Date.UTC(year, month - 1, day))
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day
}

/**
 * Converts a YYYY-MM-DD string in a specified timezone to UTC Date instant.
 * For 'Asia/Ho_Chi_Minh', midnight is 17:00:00 UTC of previous day.
 */
export function parseDateStringToUtc(
  dateStr: string,
  timezone: string = DEFAULT_REPORTING_TIMEZONE,
  isEndOfDay: boolean = false
): Date {
  const [year, month, day] = dateStr.split('-').map(Number)
  if (timezone === 'UTC') {
    if (isEndOfDay) {
      // Return next day at 00:00:00 UTC for exclusive boundary
      return new Date(Date.UTC(year, month - 1, day + 1, 0, 0, 0, 0))
    }
    return new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0))
  }

  // Default: Asia/Ho_Chi_Minh (+07:00)
  const offsetHours = VIETNAM_UTC_OFFSET_HOURS
  if (isEndOfDay) {
    // End of day is day + 1 at 00:00:00 VN => day at (24 - offsetHours) UTC
    return new Date(Date.UTC(year, month - 1, day + 1, -offsetHours, 0, 0, 0))
  }
  return new Date(Date.UTC(year, month - 1, day, -offsetHours, 0, 0, 0))
}

/**
 * Formats a Date in the given timezone as YYYY-MM-DD or YYYY-MM.
 */
export function formatDateInTimezone(date: Date, timezone: string = DEFAULT_REPORTING_TIMEZONE, format: 'YYYY-MM-DD' | 'YYYY-MM' = 'YYYY-MM-DD'): string {
  // Use Intl.DateTimeFormat for safe, standard timezone formatting
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone === 'UTC' ? 'UTC' : DEFAULT_REPORTING_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  })
  const parts = formatter.format(date) // en-CA gives YYYY-MM-DD
  if (format === 'YYYY-MM') {
    return parts.substring(0, 7)
  }
  return parts
}

/**
 * Resolves standard analytics parameters (timeRange / period, startDate, endDate, timeBasis, timezone).
 */
export function resolveAnalyticsDateRange(params: {
  timeRange?: string
  period?: string
  startDate?: string
  endDate?: string
  timeBasis?: string
  timezone?: string
  granularity?: string
}): ResolvedAnalyticsDateRange {
  const rawPeriod = (params.timeRange || params.period || 'all').toLowerCase()
  const tz = params.timezone === 'UTC' ? 'UTC' : DEFAULT_REPORTING_TIMEZONE
  const basis: TimeBasis =
    params.timeBasis === 'paidAt'
      ? 'paidAt'
      : params.timeBasis === 'recognizedAt'
        ? 'recognizedAt'
        : 'createdAt'

  const now = new Date()
  const todayStr = formatDateInTimezone(now, tz, 'YYYY-MM-DD')
  const [todayYear, todayMonth, todayDay] = todayStr.split('-').map(Number)

  if (rawPeriod === '7days') {
    // Exactly 7 calendar days inclusive of today
    // Start is 6 days before today in tz
    const startObj = new Date(Date.UTC(todayYear, todayMonth - 1, todayDay - 6))
    const startStr = `${startObj.getUTCFullYear()}-${String(startObj.getUTCMonth() + 1).padStart(2, '0')}-${String(startObj.getUTCDate()).padStart(2, '0')}`
    const startUtc = parseDateStringToUtc(startStr, tz, false)
    const endUtc = parseDateStringToUtc(todayStr, tz, true) // next day 00:00 in tz

    return {
      startDate: startUtc,
      endDate: endUtc,
      isMonthly: false,
      granularity: 'day',
      timeBasis: basis,
      timezone: tz
    }
  }

  if (rawPeriod === '30days') {
    // Exactly 30 calendar days inclusive of today
    const startObj = new Date(Date.UTC(todayYear, todayMonth - 1, todayDay - 29))
    const startStr = `${startObj.getUTCFullYear()}-${String(startObj.getUTCMonth() + 1).padStart(2, '0')}-${String(startObj.getUTCDate()).padStart(2, '0')}`
    const startUtc = parseDateStringToUtc(startStr, tz, false)
    const endUtc = parseDateStringToUtc(todayStr, tz, true)

    return {
      startDate: startUtc,
      endDate: endUtc,
      isMonthly: false,
      granularity: 'day',
      timeBasis: basis,
      timezone: tz
    }
  }

  if (rawPeriod === '12months' || rawPeriod === '1year') {
    // 12 full months up to current month end
    const startObj = new Date(Date.UTC(todayYear, todayMonth - 12, 1))
    const startStr = `${startObj.getUTCFullYear()}-${String(startObj.getUTCMonth() + 1).padStart(2, '0')}-01`
    const startUtc = parseDateStringToUtc(startStr, tz, false)

    // End is start of next month
    const endObj = new Date(Date.UTC(todayYear, todayMonth, 1))
    const endStr = `${endObj.getUTCFullYear()}-${String(endObj.getUTCMonth() + 1).padStart(2, '0')}-01`
    const endUtc = parseDateStringToUtc(endStr, tz, false)

    return {
      startDate: startUtc,
      endDate: endUtc,
      isMonthly: true,
      granularity: 'month',
      timeBasis: basis,
      timezone: tz
    }
  }

  if (rawPeriod === 'custom' || params.startDate || params.endDate) {
    if (!params.startDate || !params.endDate) {
      return {
        isMonthly: false,
        granularity: 'day',
        timeBasis: basis,
        timezone: tz,
        error: 'Both startDate and endDate are required for custom range'
      }
    }

    const isStartDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(params.startDate)
    const isEndDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(params.endDate)
    const sDatePart = params.startDate.split('T')[0]
    const eDatePart = params.endDate.split('T')[0]

    if (!isValidCalendarDateString(sDatePart) || !isValidCalendarDateString(eDatePart)) {
      return {
        isMonthly: false,
        granularity: 'day',
        timeBasis: basis,
        timezone: tz,
        error: 'Định dạng ngày không hợp lệ. Yêu cầu YYYY-MM-DD'
      }
    }

    const startUtc = isStartDateOnly ? parseDateStringToUtc(params.startDate, tz, false) : new Date(params.startDate)
    const endUtc = isEndDateOnly ? parseDateStringToUtc(params.endDate, tz, true) : new Date(params.endDate)

    if (isNaN(startUtc.getTime()) || isNaN(endUtc.getTime())) {
      return {
        isMonthly: false,
        granularity: 'day',
        timeBasis: basis,
        timezone: tz,
        error: 'Định dạng ngày không hợp lệ. Yêu cầu YYYY-MM-DD hoặc ISO-8601'
      }
    }

    if (startUtc >= endUtc) {
      return {
        isMonthly: false,
        granularity: 'day',
        timeBasis: basis,
        timezone: tz,
        error: 'startDate không thể lớn hơn endDate'
      }
    }

    // Limit max custom span to 5 years (1826 days)
    const diffDays = Math.ceil((endUtc.getTime() - startUtc.getTime()) / (1000 * 60 * 60 * 24))
    if (diffDays > 1826) {
      return {
        isMonthly: false,
        granularity: 'day',
        timeBasis: basis,
        timezone: tz,
        error: 'Khoảng thời gian tùy chỉnh tối đa là 5 năm'
      }
    }

    const isMonthly = params.granularity === 'month' || (params.granularity !== 'day' && diffDays > 62)
    const gran: Granularity = isMonthly ? 'month' : 'day'

    return {
      startDate: startUtc,
      endDate: endUtc,
      isMonthly,
      granularity: gran,
      timeBasis: basis,
      timezone: tz
    }
  }

  // Default: 'all'
  return {
    isMonthly: true,
    granularity: params.granularity === 'day' ? 'day' : 'month',
    timeBasis: basis,
    timezone: tz
  }
}

/**
 * Generates continuous zero-filled timeline series for day or month intervals.
 */
export function zeroFillTimeline(
  startDate: Date | undefined,
  endDate: Date | undefined,
  granularity: Granularity,
  timezone: string,
  existingRows: Array<{ date: string; revenue: number; orderCount?: number; ordersCount?: number }>
): Array<{ date: string; revenue: number; orderCount: number; ordersCount: number }> {
  if (!startDate || !endDate) {
    // If no bounding range, return existing rows sorted
    return existingRows.map((r) => {
      const c = Number(r.orderCount ?? r.ordersCount ?? 0)
      return {
        date: r.date,
        revenue: Number(r.revenue || 0),
        orderCount: c,
        ordersCount: c
      }
    })
  }

  const rowMap = new Map<string, { revenue: number; count: number }>()
  for (const r of existingRows) {
    const c = Number(r.orderCount ?? r.ordersCount ?? 0)
    rowMap.set(r.date, {
      revenue: Number(r.revenue || 0),
      count: c
    })
  }

  const result: Array<{ date: string; revenue: number; orderCount: number; ordersCount: number }> = []

  if (granularity === 'month') {
    const startStr = formatDateInTimezone(startDate, timezone, 'YYYY-MM')
    const endStr = formatDateInTimezone(new Date(endDate.getTime() - 1), timezone, 'YYYY-MM')

    const [sYear, sMonth] = startStr.split('-').map(Number)
    const [eYear, eMonth] = endStr.split('-').map(Number)

    let curYear = sYear
    let curMonth = sMonth

    while (curYear < eYear || (curYear === eYear && curMonth <= eMonth)) {
      const key = `${curYear}-${String(curMonth).padStart(2, '0')}`
      const existing = rowMap.get(key)
      const count = existing ? existing.count : 0
      const rev = existing ? existing.revenue : 0
      result.push({
        date: key,
        revenue: rev,
        orderCount: count,
        ordersCount: count
      })

      curMonth++
      if (curMonth > 12) {
        curMonth = 1
        curYear++
      }
    }
  } else {
    // Day granularity
    const startStr = formatDateInTimezone(startDate, timezone, 'YYYY-MM-DD')
    const endStr = formatDateInTimezone(new Date(endDate.getTime() - 1), timezone, 'YYYY-MM-DD')

    const [sYear, sMonth, sDay] = startStr.split('-').map(Number)
    const [eYear, eMonth, eDay] = endStr.split('-').map(Number)

    let cur = new Date(Date.UTC(sYear, sMonth - 1, sDay))
    const endLimit = new Date(Date.UTC(eYear, eMonth - 1, eDay))

    // Max 1826 iterations safety guard
    let safety = 0
    while (cur <= endLimit && safety < 2000) {
      safety++
      const key = `${cur.getUTCFullYear()}-${String(cur.getUTCMonth() + 1).padStart(2, '0')}-${String(cur.getUTCDate()).padStart(2, '0')}`
      const existing = rowMap.get(key)
      const count = existing ? existing.count : 0
      const rev = existing ? existing.revenue : 0
      result.push({
        date: key,
        revenue: rev,
        orderCount: count,
        ordersCount: count
      })
      cur.setUTCDate(cur.getUTCDate() + 1)
    }
  }

  return result
}
