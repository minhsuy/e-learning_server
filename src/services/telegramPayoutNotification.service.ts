import { findAllActiveLinkedAdminTelegramAccounts } from '~/repositories/telegramAccount.repository'
import { maskEmail } from '~/services/telegramTeacher.service'
import { getTelegramBotInstance } from '~/telegram/bot'
import { escapeTelegramHtml, safeSendMessageHtml } from '~/telegram/utils/telegramFormatting'

/**
 * TMDEMY — REAL-TIME ADMIN TELEGRAM PAYOUT NOTIFICATION DISPATCHER
 *
 * Strictly post-commit, asynchronous, fail-open dispatcher that alerts all linked
 * ACTIVE ADMIN Telegram accounts whenever a teacher creates a new payout request.
 *
 * SECURITY & RESILIENCE INVARIANTS:
 * 1. NEVER executes inside a PostgreSQL transaction.
 * 2. NEVER throws back to callers — Telegram API/network errors are trapped and logged safely.
 * 3. NEVER exposes full bank account numbers or secrets in messages or logs (always masked).
 * 4. Uses Promise.allSettled so one admin chat delivery failure never blocks other linked admins.
 */

export interface NewPayoutTelegramAlertPayload {
  payoutId: string
  code: string
  amount: string
  currency: string
  bankName: string
  bankAccountNumber: string
  bankAccountHolder: string
  teacherNote: string | null
  createdAt: Date | string
  teacher: {
    id: string
    username: string
    email: string
  }
}

export type TelegramPayoutMessageSender = (
  chatId: string,
  text: string,
  options?: { parse_mode?: 'HTML' | 'Markdown' | 'MarkdownV2' }
) => Promise<unknown>

export interface PayoutNotificationDispatchResult {
  attempted: number
  delivered: number
  failed: number
  skippedReason?: 'BOT_UNAVAILABLE' | 'NO_LINKED_ACTIVE_ADMINS' | 'DISPATCH_ERROR'
}

let customSenderOverride: TelegramPayoutMessageSender | null = null

/**
 * Dependency-injection hook for automated unit/integration tests.
 * Pass `null` to restore default active grammY bot dispatch.
 */
export const setTelegramPayoutNotificationSenderForTest = (sender: TelegramPayoutMessageSender | null): void => {
  customSenderOverride = sender
}

/**
 * Escapes Telegram legacy Markdown special characters in dynamic prose strings.
 */
export const escapeTelegramMarkdown = (raw: string): string => raw.replace(/([_*`[])/g, '\\$1')

/**
 * Masks a bank account number to reveal at most the trailing 4 digits (e.g., "0123456789" -> "****6789").
 */
export const maskBankAccountNumber = (accountNumber: string): string => {
  const trimmed = accountNumber.trim()
  if (trimmed.length <= 4) {
    return '****'
  }
  return `****${trimmed.slice(-4)}`
}

/**
 * Formats a canonical whole-VND decimal string (arbitrary precision) using Vietnamese thousands grouping.
 * Example: "200000" -> "200.000 VND"
 */
export const formatWholeVndForTelegram = (wholeVndString: string): string => {
  const trimmed = wholeVndString.trim()
  const negative = trimmed.startsWith('-')
  const digits = negative ? trimmed.slice(1) : trimmed
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  return `${negative ? '-' : ''}${grouped} VND`
}

/**
 * Builds the escaped Vietnamese HTML alert message (`parse_mode: 'HTML'`) for a new teacher payout request.
 */
export const formatNewPayoutRequestTelegramMessage = (payload: NewPayoutTelegramAlertPayload): string => {
  const createdDate = payload.createdAt instanceof Date ? payload.createdAt : new Date(payload.createdAt)
  const formattedTime = createdDate.toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh'
  })
  const formattedAmount = formatWholeVndForTelegram(payload.amount)
  const maskedAccount = maskBankAccountNumber(payload.bankAccountNumber)
  const maskedTeacherEmail = maskEmail(payload.teacher.email)

  const lines: string[] = [
    '💸 <b>YÊU CẦU RÚT TIỀN MỚI TỪ GIẢNG VIÊN</b>',
    '',
    `• <b>Mã lệnh:</b> <code>${escapeTelegramHtml(payload.code)}</code>`,
    `• <b>Giảng viên:</b> ${escapeTelegramHtml(payload.teacher.username)} (<code>${escapeTelegramHtml(maskedTeacherEmail)}</code>)`,
    `• <b>Số tiền yêu cầu:</b> <b>${escapeTelegramHtml(formattedAmount)}</b>`,
    `• <b>Ngân hàng:</b> ${escapeTelegramHtml(payload.bankName)} — STK <code>${escapeTelegramHtml(maskedAccount)}</code> — ${escapeTelegramHtml(payload.bankAccountHolder)}`
  ]

  if (payload.teacherNote && payload.teacherNote.trim().length > 0) {
    lines.push(`• <b>Ghi chú giảng viên:</b> ${escapeTelegramHtml(payload.teacherNote.trim())}`)
  }

  lines.push(
    `• <b>Thời gian tạo:</b> ${escapeTelegramHtml(formattedTime)} (GMT+7)`,
    '',
    '👉 Vui lòng truy cập trang Quản trị Hoa hồng &amp; Rút tiền (<code>/admin/commissions</code>) trên hệ thống TMdemy để kiểm duyệt và chuyển khoản.'
  )

  return lines.join('\n')
}

/**
 * Dispatches real-time Telegram payout request notifications to all linked ACTIVE ADMIN accounts.
 * Strictly fail-open: never throws on DB, bot, or network errors.
 */
export const notifyAdminsNewPayoutRequest = async (
  payload: NewPayoutTelegramAlertPayload,
  options?: { sender?: TelegramPayoutMessageSender }
): Promise<PayoutNotificationDispatchResult> => {
  try {
    const resolvedSender: TelegramPayoutMessageSender | null =
      options?.sender ??
      customSenderOverride ??
      (() => {
        const bot = getTelegramBotInstance()
        if (!bot) return null
        return (chatId: string, text: string, sendOpts?: { parse_mode?: 'HTML' | 'Markdown' | 'MarkdownV2' }) =>
          sendOpts?.parse_mode ? bot.api.sendMessage(chatId, text, sendOpts) : bot.api.sendMessage(chatId, text)
      })()

    if (!resolvedSender) {
      return { attempted: 0, delivered: 0, failed: 0, skippedReason: 'BOT_UNAVAILABLE' }
    }

    const activeAdmins = await findAllActiveLinkedAdminTelegramAccounts()
    if (activeAdmins.length === 0) {
      return { attempted: 0, delivered: 0, failed: 0, skippedReason: 'NO_LINKED_ACTIVE_ADMINS' }
    }

    const messageText = formatNewPayoutRequestTelegramMessage(payload)

    const outcomes = await Promise.allSettled(
      activeAdmins.map((adminAccount) =>
        safeSendMessageHtml(resolvedSender, adminAccount.telegramChatId.toString(), messageText)
      )
    )

    let delivered = 0
    let failed = 0
    outcomes.forEach((outcome, index) => {
      if (outcome.status === 'fulfilled') {
        delivered++
      } else {
        failed++
        const target = activeAdmins[index]
        const errMsg = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason)
        console.error(
          JSON.stringify({
            component: 'telegram_payout_notification',
            event: 'admin_payout_alert_delivery_failed',
            payoutId: payload.payoutId,
            payoutCode: payload.code,
            adminUserId: target?.userId,
            error: errMsg
          })
        )
      }
    })

    console.info(
      JSON.stringify({
        component: 'telegram_payout_notification',
        event: 'admin_payout_alert_dispatched',
        payoutId: payload.payoutId,
        payoutCode: payload.code,
        attempted: activeAdmins.length,
        delivered,
        failed
      })
    )

    return { attempted: activeAdmins.length, delivered, failed }
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err)
    console.error(
      JSON.stringify({
        component: 'telegram_payout_notification',
        event: 'admin_payout_alert_unexpected_error',
        payoutId: payload.payoutId,
        payoutCode: payload.code,
        error: errMsg
      })
    )
    return { attempted: 0, delivered: 0, failed: 0, skippedReason: 'DISPATCH_ERROR' }
  }
}
