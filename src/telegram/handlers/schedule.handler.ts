import { parseDayOfWeek } from '~/models/telegramSchedule.model'
import {
  configureDailyScheduleService,
  configureWeeklyScheduleService,
  getTeacherSchedulesService,
  pauseAllTeacherSchedulesService
} from '~/services/telegramReportSchedule.service'
import { TeacherBotContext } from '~/telegram/types'
import { escapeTelegramHtml, safeReplyHtml } from '~/telegram/utils/telegramFormatting'
import { getVietnamCalendarDate } from '~/utils/analyticsDateRange'

/**
 * TMDEMY — TELEGRAM /SCHEDULE COMMAND HANDLER (TG-05)
 *
 * Implements teacher-facing command control for automated reports:
 * - /schedule, /schedule status
 * - /schedule daily <on|off|HH:mm>
 * - /schedule weekly <on|off|day HH:mm>
 * - /schedule pause
 *
 * INVARIANTS:
 * 1. Zero Timezone Footers in all messages.
 * 2. Protected by requireTeacherAuth upstream.
 * 3. Safe HTML escaping + automatic plain-text fallback via `safeReplyHtml`.
 */

function formatDateTimeVN(date: Date | null | undefined): string {
  if (!date) return 'Chưa xác định'
  const vn = getVietnamCalendarDate(date)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(vn.hours)}:${pad(vn.minutes)} ngày ${pad(vn.day)}/${pad(vn.month + 1)}/${vn.year}`
}

/**
 * Formats schedules summary into a friendly Telegram HTML message.
 */
function formatSchedulesStatusMessage(
  teacherName: string,
  summary: Awaited<ReturnType<typeof getTeacherSchedulesService>>
): string {
  const { daily, weekly, isTelegramLinked, telegramUsername } = summary

  const dailyStatus = daily.isEnabled ? '🟢 <b>Đang BẬT</b>' : '⚪ <b>Đang TẮT</b>'
  const weeklyStatus = weekly.isEnabled ? '🟢 <b>Đang BẬT</b>' : '⚪ <b>Đang TẮT</b>'

  const dailyNext =
    daily.isEnabled && daily.nextRunAt
      ? `\n  └ Lần gửi tới: <b>${escapeTelegramHtml(formatDateTimeVN(daily.nextRunAt))}</b>`
      : ''
  const weeklyNext =
    weekly.isEnabled && weekly.nextRunAt
      ? `\n  └ Lần gửi tới: <b>${escapeTelegramHtml(formatDateTimeVN(weekly.nextRunAt))}</b>`
      : ''

  const linkStatusLine = isTelegramLinked
    ? `🔗 Tài khoản: <b>${escapeTelegramHtml(teacherName)}</b> (@${escapeTelegramHtml(telegramUsername || 'linked')})`
    : `⚠️ <b>Chưa liên kết Telegram</b>`

  const lines = [
    '⚙️ <b>CẤU HÌNH LỊCH BÁO CÁO TỰ ĐỘNG</b>',
    linkStatusLine,
    '',
    '📅 <b>1. Báo cáo hàng ngày (Daily Report):</b>',
    `• Trạng thái: ${dailyStatus}`,
    `• Giờ gửi: <b>${escapeTelegramHtml(daily.deliveryTime)}</b>`,
    `• Nội dung: Doanh thu, đơn hàng, học viên mới và tiến độ trong ngày${dailyNext}`,
    '',
    '📆 <b>2. Báo cáo hàng tuần (Weekly Report):</b>',
    `• Trạng thái: ${weeklyStatus}`,
    `• Lịch gửi: <b>${escapeTelegramHtml(weekly.dayOfWeekLabel || 'Thứ Hai')}</b> lúc <b>${escapeTelegramHtml(weekly.deliveryTime)}</b>`,
    `• Nội dung: Tổng kết tuần qua so với tuần trước đó, xếp hạng khóa học${weeklyNext}`,
    '',
    '💡 <b>Lệnh điều khiển nhanh:</b>',
    '• <code>/schedule daily on</code> / <code>/schedule daily off</code>',
    '• <code>/schedule daily 20:30</code> <i>(đặt giờ gửi hàng ngày)</i>',
    '• <code>/schedule weekly on</code> / <code>/schedule weekly off</code>',
    '• <code>/schedule weekly t2 08:00</code> <i>(gửi Thứ 2 lúc 08:00)</i>',
    '• <code>/schedule pause</code> <i>(tạm dừng toàn bộ)</i>'
  ]

  return lines.join('\n')
}

export async function handleScheduleCommand(ctx: TeacherBotContext): Promise<void> {
  const teacherId = ctx.teacherProfile?.userId
  const teacherName = ctx.teacherProfile?.username || 'Giảng viên'

  if (!teacherId) {
    await safeReplyHtml(ctx, '⚠️ Không tìm thấy thông tin Giảng viên được liên kết.')
    return
  }

  const rawText = (ctx.message?.text || '').trim()
  const tokens = rawText.split(/\s+/).slice(1) // drop "/schedule"
  const subcommand = (tokens[0] || 'status').toLowerCase()

  try {
    // 1. /schedule pause
    if (subcommand === 'pause') {
      await pauseAllTeacherSchedulesService(teacherId)
      await safeReplyHtml(
        ctx,
        '⏸️ <b>Đã tạm dừng toàn bộ lịch báo cáo tự động.</b>\n\nBạn có thể bật lại bất kỳ lúc nào bằng lệnh <code>/schedule daily on</code> hoặc <code>/schedule weekly on</code>.'
      )
      return
    }

    // 2. /schedule daily ...
    if (subcommand === 'daily') {
      const arg1 = (tokens[1] || '').toLowerCase()
      const arg2 = (tokens[2] || '').toLowerCase()

      let isEnabled: boolean | undefined
      let deliveryTime: string | undefined

      if (arg1 === 'on') {
        isEnabled = true
        if (arg2 && /^([01]\d|2[0-3]):[0-5]\d$/.test(arg2)) {
          deliveryTime = arg2
        }
      } else if (arg1 === 'off') {
        isEnabled = false
      } else if (/^([01]\d|2[0-3]):[0-5]\d$/.test(arg1)) {
        deliveryTime = arg1
        isEnabled = true
      } else if (!arg1) {
        isEnabled = true
      } else {
        await safeReplyHtml(
          ctx,
          '⚠️ <b>Cú pháp không hợp lệ.</b>\nVí dụ:\n• <code>/schedule daily on</code>\n• <code>/schedule daily off</code>\n• <code>/schedule daily 20:30</code>'
        )
        return
      }

      const updated = await configureDailyScheduleService(teacherId, {
        isEnabled,
        deliveryTime
      })

      const statusText = updated.isEnabled ? '🟢 ĐÃ BẬT' : '⚪ ĐÃ TẮT'
      const nextRunLine =
        updated.isEnabled && updated.nextRunAt
          ? `\n⏰ Lần gửi tiếp theo: <b>${escapeTelegramHtml(formatDateTimeVN(updated.nextRunAt))}</b>`
          : ''

      await safeReplyHtml(
        ctx,
        `✅ <b>Cập nhật lịch báo cáo hàng ngày thành công!</b>\n\n• Trạng thái: <b>${statusText}</b>\n• Giờ gửi: <b>${escapeTelegramHtml(updated.deliveryTime)}</b>${nextRunLine}`
      )
      return
    }

    // 3. /schedule weekly ...
    if (subcommand === 'weekly') {
      const remainingArgs = tokens.slice(1)
      let isEnabled: boolean | undefined
      let dayOfWeek: number | undefined
      let deliveryTime: string | undefined

      if (remainingArgs.length === 0) {
        isEnabled = true
      } else {
        let idx = 0
        const first = remainingArgs[0].toLowerCase()

        if (first === 'on') {
          isEnabled = true
          idx = 1
        } else if (first === 'off') {
          isEnabled = false
          idx = 1
        }

        while (idx < remainingArgs.length) {
          const item = remainingArgs[idx].toLowerCase()
          if (/^([01]\d|2[0-3]):[0-5]\d$/.test(item)) {
            deliveryTime = item
            if (isEnabled === undefined) isEnabled = true
          } else {
            const parsedDay = parseDayOfWeek(item)
            if (parsedDay !== null) {
              dayOfWeek = parsedDay
              if (isEnabled === undefined) isEnabled = true
            }
          }
          idx++
        }
      }

      const updated = await configureWeeklyScheduleService(teacherId, {
        isEnabled,
        dayOfWeek,
        deliveryTime
      })

      const statusText = updated.isEnabled ? '🟢 ĐÃ BẬT' : '⚪ ĐÃ TẮT'
      const nextRunLine =
        updated.isEnabled && updated.nextRunAt
          ? `\n⏰ Lần gửi tiếp theo: <b>${escapeTelegramHtml(formatDateTimeVN(updated.nextRunAt))}</b>`
          : ''

      await safeReplyHtml(
        ctx,
        `✅ <b>Cập nhật lịch báo cáo hàng tuần thành công!</b>\n\n• Trạng thái: <b>${statusText}</b>\n• Ngày gửi: <b>${escapeTelegramHtml(updated.dayOfWeekLabel || 'Thứ Hai')}</b>\n• Giờ gửi: <b>${escapeTelegramHtml(updated.deliveryTime)}</b>${nextRunLine}`
      )
      return
    }

    // 4. Default: /schedule or /schedule status
    const summary = await getTeacherSchedulesService(teacherId)
    const message = formatSchedulesStatusMessage(teacherName, summary)
    await safeReplyHtml(ctx, message)
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err)
    await safeReplyHtml(ctx, `❌ <b>Lỗi cấu hình lịch báo cáo:</b> ${escapeTelegramHtml(errorMsg)}`)
  }
}
