import { GrammyError } from 'grammy'
import { TeacherBotContext } from '../types'

/**
 * TMDEMY — SHARED TELEGRAM FORMATTING, ESCAPING & SAFE-SEND HELPERS
 *
 * Centralizes HTML / MarkdownV2 escaping and safe Telegram API wrappers so dynamic
 * strings (emails with `_`, usernames, payout IDs, course titles, `<`, `>`, `&`)
 * never trigger `GrammyError (400): Bad Request: can't parse entities`.
 *
 * Guarantees:
 * 1. Standardized `parse_mode: 'HTML'` escaping (`&`, `<`, `>`).
 * 2. Strict `escapeTelegramMarkdownV2` available for any caller requiring `MarkdownV2`.
 * 3. Automatic 1-time plain-text fallback (stripping HTML/Markdown tags & omitting
 *    `parse_mode`) if Telegram ever returns HTTP 400 `can't parse entities`.
 */

/**
 * Escapes dynamic text for Telegram `parse_mode: 'HTML'`.
 * Escapes `&`, `<`, and `>` (and safely converts `null`/`undefined` to `""`).
 */
export function escapeTelegramHtml(value: unknown): string {
  if (value === null || value === undefined) return ''
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Escapes dynamic text for Telegram `parse_mode: 'MarkdownV2'`.
 * Escapes all 18 reserved Telegram MarkdownV2 characters plus backslash.
 */
export function escapeTelegramMarkdownV2(value: unknown): string {
  if (value === null || value === undefined) return ''
  return String(value).replace(/([\\_*[\]()~`>#+\-=|{}.!])/g, '\\$1')
}

/**
 * Strips Telegram HTML formatting tags and decodes basic HTML entities to produce
 * clean, readable plain text for emergency fallback delivery without `parse_mode`.
 */
export function stripTelegramFormattingTags(text: string): string {
  return text
    .replace(/<\/?(?:b|strong|i|em|u|ins|s|strike|del|code|pre|tg-spoiler|blockquote|a(?:\s+[^>]*)?)>/gi, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

/**
 * Detects Telegram HTTP 400 entity parsing failures (`can't parse entities`).
 */
export function isTelegramEntityParseError(err: unknown): boolean {
  if (err instanceof GrammyError) {
    return err.error_code === 400 && /can't parse entities/i.test(err.description || err.message)
  }
  if (err && typeof err === 'object') {
    const maybeErr = err as { error_code?: unknown; description?: unknown; message?: unknown }
    const text = `${String(maybeErr.description ?? '')} ${String(maybeErr.message ?? '')}`
    if (/can't parse entities/i.test(text)) {
      return maybeErr.error_code === undefined || maybeErr.error_code === 400
    }
  }
  return false
}

type ReplyOther = Parameters<TeacherBotContext['reply']>[1]
type EditMessageOther = Parameters<TeacherBotContext['editMessageText']>[1]

function omitParseMode<T extends Record<string, unknown> | undefined>(
  options: T
): Omit<NonNullable<T>, 'parse_mode'> | undefined {
  if (!options) return undefined
  const rest = { ...options }
  delete rest.parse_mode
  return Object.keys(rest).length > 0 ? (rest as Omit<NonNullable<T>, 'parse_mode'>) : undefined
}

/**
 * Replies using `parse_mode: 'HTML'`. If Telegram rejects entity parsing (400 `can't parse entities`),
 * retries once as plain text without `parse_mode` (HTML tags stripped).
 */
export async function safeReplyHtml(
  ctx: Pick<TeacherBotContext, 'reply'>,
  htmlText: string,
  other?: Omit<NonNullable<ReplyOther>, 'parse_mode'>
): Promise<unknown> {
  try {
    return await ctx.reply(htmlText, { ...other, parse_mode: 'HTML' })
  } catch (err: unknown) {
    if (!isTelegramEntityParseError(err)) {
      throw err
    }
    console.warn('[TelegramFormatting] Reply entity parse failed (400); retrying once as plain text.')
    const fallbackText = stripTelegramFormattingTags(htmlText)
    const fallbackOther = omitParseMode(other as Record<string, unknown> | undefined) as ReplyOther
    return fallbackOther ? ctx.reply(fallbackText, fallbackOther) : ctx.reply(fallbackText)
  }
}

/**
 * Edits a message using `parse_mode: 'HTML'`. If Telegram rejects entity parsing (400 `can't parse entities`),
 * retries once as plain text without `parse_mode` (HTML tags stripped).
 */
export async function safeEditMessageHtml(
  ctx: Pick<TeacherBotContext, 'editMessageText'>,
  htmlText: string,
  other?: Omit<NonNullable<EditMessageOther>, 'parse_mode'>
): Promise<unknown> {
  try {
    return await ctx.editMessageText(htmlText, { ...other, parse_mode: 'HTML' })
  } catch (err: unknown) {
    if (!isTelegramEntityParseError(err)) {
      throw err
    }
    console.warn('[TelegramFormatting] EditMessage entity parse failed (400); retrying once as plain text.')
    const fallbackText = stripTelegramFormattingTags(htmlText)
    const fallbackOther = omitParseMode(other as Record<string, unknown> | undefined) as EditMessageOther
    return fallbackOther ? ctx.editMessageText(fallbackText, fallbackOther) : ctx.editMessageText(fallbackText)
  }
}

export type GenericTelegramSendFn<TChatId, TResult = unknown> = (
  chatId: TChatId,
  text: string,
  options?: { parse_mode?: 'HTML' | 'Markdown' | 'MarkdownV2'; [key: string]: unknown }
) => Promise<TResult>

/**
 * Sends a proactive message via `bot.api.sendMessage` (or injected sender) using `parse_mode: 'HTML'`.
 * Retries once without `parse_mode` (stripped plain text) if Telegram throws 400 `can't parse entities`.
 */
export async function safeSendMessageHtml<TChatId, TResult = unknown>(
  sendFn: GenericTelegramSendFn<TChatId, TResult>,
  chatId: TChatId,
  htmlText: string,
  extraOptions?: Record<string, unknown>
): Promise<TResult> {
  try {
    return await sendFn(chatId, htmlText, { ...extraOptions, parse_mode: 'HTML' })
  } catch (err: unknown) {
    if (!isTelegramEntityParseError(err)) {
      throw err
    }
    console.warn('[TelegramFormatting] sendMessage entity parse failed (400); retrying once as plain text.')
    const fallbackText = stripTelegramFormattingTags(htmlText)
    const fallbackOpts = omitParseMode(extraOptions)
    return fallbackOpts ? sendFn(chatId, fallbackText, fallbackOpts) : sendFn(chatId, fallbackText)
  }
}
