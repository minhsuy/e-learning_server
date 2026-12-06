import { InlineKeyboard } from 'grammy'
import {
  consumeLinkTokenAndBindService,
  getLinkedProfileByTelegramIdService,
  unlinkFromTelegramService
} from '~/services/telegramTeacher.service'
import { TeacherBotContext } from '../types'
import { escapeTelegramHtml, safeEditMessageHtml, safeReplyHtml } from '../utils/telegramFormatting'

/**
 * TMDEMY — TELEGRAM BOT COMMAND HANDLERS (TG-02A)
 *
 * Implements:
 * - /start: Deep link linking handler (/start link_<token>) & general welcome
 * - /link <token>: One-time token binding handler
 * - /account: Verified teacher/admin profile viewer
 * - /unlink: Two-step confirmation unlinking handler
 * - /help: Updated command guide
 * - /status: System & linking diagnostics
 *
 * Standardized to `parse_mode: 'HTML'` with `escapeTelegramHtml` on every dynamic field
 * and automatic 1-time plain-text fallback via `safeReplyHtml` / `safeEditMessageHtml`.
 */

/**
 * Helper to execute token consumption and reply with standardized HTML messages.
 */
async function processTokenLinking(ctx: TeacherBotContext, rawToken: string): Promise<void> {
  const telegramUserId = ctx.from?.id
  const telegramChatId = ctx.chat?.id || telegramUserId
  const telegramUsername = ctx.from?.username || null
  const telegramFirstName = ctx.from?.first_name || null

  if (!telegramUserId) {
    await ctx.reply('⚠️ Không thể xác định Telegram User ID của bạn.')
    return
  }

  const result = await consumeLinkTokenAndBindService({
    rawToken,
    telegramUserId,
    telegramChatId: telegramChatId || telegramUserId,
    telegramUsername,
    telegramFirstName
  })

  if (!result.success) {
    await safeReplyHtml(
      ctx,
      [
        '❌ <b>LIÊN KẾT TÀI KHOẢN THẤT BẠI</b>',
        '',
        escapeTelegramHtml(result.message),
        '',
        '💡 <b>Lưu ý:</b> Mã liên kết chỉ có hiệu lực trong vòng 15 phút và chỉ sử dụng được 1 lần duy nhất. Hãy đăng nhập lại trang quản trị TMdemy để tạo mã mới nếu cần.'
      ].join('\n')
    )
    return
  }

  const linkedUser = result.user ?? {
    id: result.teacher!.id,
    username: result.teacher!.username,
    email: result.teacher!.email,
    role: 'TEACHER'
  }
  const isAdmin = linkedUser.role.toLowerCase() === 'admin'
  const safeUsername = escapeTelegramHtml(linkedUser.username)
  const safeTelegramUserId = escapeTelegramHtml(String(telegramUserId))

  if (isAdmin) {
    await safeReplyHtml(
      ctx,
      [
        '🎉 <b>LIÊN KẾT TÀI KHOẢN THÀNH CÔNG!</b>',
        '',
        `Chào mừng Quản trị viên: <b>${safeUsername}</b>!`,
        `• Vai trò hệ thống: Quản trị viên (ADMIN)`,
        `• Telegram User ID: <code>${safeTelegramUserId}</code>`,
        `• Trạng thái liên kết: ✅ Đã kích hoạt`,
        '',
        '🔔 <b>Tính năng đã kích hoạt cho Quản trị viên:</b>',
        '• Tự động nhận thông báo theo thời gian thực khi Giảng viên gửi yêu cầu rút tiền mới.',
        '',
        'Từ bây giờ, bạn có thể sử dụng các lệnh:',
        '• <code>/account</code> - Xem thông tin tài khoản Quản trị viên đã liên kết',
        '• <code>/status</code> - Kiểm tra trạng thái kết nối hệ thống',
        '• <code>/unlink</code> - Hủy liên kết tài khoản khi cần',
        '• <code>/help</code> - Xem hướng dẫn sử dụng dành cho Quản trị viên'
      ].join('\n')
    )
    return
  }

  await safeReplyHtml(
    ctx,
    [
      '🎉 <b>LIÊN KẾT TÀI KHOẢN THÀNH CÔNG!</b>',
      '',
      `Chào mừng Giảng viên: <b>${safeUsername}</b>!`,
      `• Telegram User ID: <code>${safeTelegramUserId}</code>`,
      `• Trạng thái liên kết: ✅ Đã kích hoạt`,
      '',
      'Từ bây giờ, bạn có thể sử dụng các lệnh:',
      '• <code>/account</code> - Xem thông tin tài khoản đã liên kết',
      '• <code>/unlink</code> - Hủy liên kết tài khoản khi cần',
      '• <code>/help</code> - Xem danh sách hướng dẫn sử dụng',
      '',
      '🔒 <b>Bảo mật dữ liệu:</b> Bot được bảo vệ với mức bảo mật phân quyền Giảng viên cao nhất. Mọi truy vấn thống kê trong tương lai chỉ truy cập dữ liệu thuộc về khóa học của chính bạn.'
    ].join('\n')
  )
}

/**
 * Handler for /start command. Supports deep linking: /start link_<token>
 */
export const handleStartCommand = async (ctx: TeacherBotContext): Promise<void> => {
  const match = ctx.match
  const telegramId = ctx.from?.id ? String(ctx.from.id) : 'Không xác định'
  const safeTelegramId = escapeTelegramHtml(telegramId)

  // 1. Check for deep linking token parameter
  if (match && typeof match === 'string' && match.startsWith('link_')) {
    const rawToken = match.replace(/^link_/, '').trim()
    if (rawToken) {
      await processTokenLinking(ctx, rawToken)
      return
    }
  }

  // 2. Regular /start without deep link parameter
  const profile = ctx.from?.id ? await getLinkedProfileByTelegramIdService(ctx.from.id) : null
  const safeFirstName = escapeTelegramHtml(ctx.from?.first_name || 'Quý Thầy/Cô')

  if (profile) {
    const isAdmin = profile.role.toLowerCase() === 'admin'
    const safeUsername = escapeTelegramHtml(profile.username)
    const safeMaskedEmail = escapeTelegramHtml(profile.maskedEmail)

    const message = isAdmin
      ? [
          `👋 <b>Xin chào, Quản trị viên ${safeUsername}!</b>`,
          `Chào mừng bạn quay lại với <b>TMdemy Operations &amp; Alerts Bot</b> 🛡️`,
          '',
          `✅ <b>Trạng thái:</b> Đã liên kết tài khoản Quản trị viên (ADMIN)`,
          `• Email: <code>${safeMaskedEmail}</code>`,
          `• Telegram ID: <code>${safeTelegramId}</code>`,
          `• Thông báo tự động: 🔔 Nhận cảnh báo thời gian thực khi Giảng viên gửi yêu cầu rút tiền`,
          '',
          `📋 <b>Các lệnh khả dụng:</b>`,
          `• <code>/account</code> - Xem thông tin tài khoản đã liên kết`,
          `• <code>/status</code> - Kiểm tra trạng thái hệ thống`,
          `• <code>/unlink</code> - Hủy liên kết tài khoản Telegram`,
          `• <code>/help</code> - Hướng dẫn sử dụng chi tiết`
        ].join('\n')
      : [
          `👋 <b>Xin chào, Giảng viên ${safeUsername}!</b>`,
          `Chào mừng bạn quay lại với <b>TMdemy Teacher Analytics Bot</b> 🎓`,
          '',
          `✅ <b>Trạng thái:</b> Đã liên kết tài khoản Giảng viên TMdemy`,
          `• Email: <code>${safeMaskedEmail}</code>`,
          `• Telegram ID: <code>${safeTelegramId}</code>`,
          '',
          `📋 <b>Các lệnh khả dụng:</b>`,
          `• <code>/account</code> - Xem thông tin tài khoản đã liên kết`,
          `• <code>/status</code> - Kiểm tra trạng thái hệ thống`,
          `• <code>/unlink</code> - Hủy liên kết tài khoản Telegram`,
          `• <code>/help</code> - Hướng dẫn sử dụng chi tiết`
        ].join('\n')

    await safeReplyHtml(ctx, message)
    return
  }

  const message = [
    `👋 <b>Xin chào, ${safeFirstName}!</b>`,
    `Chào mừng bạn đến với <b>TMdemy Teacher Analytics Bot</b> 🎓`,
    '',
    `🤖 <b>Giới thiệu:</b>`,
    `Đây là trợ lý phân tích và thống kê dành riêng cho Giảng viên trên nền tảng giáo dục trực tuyến TMdemy.`,
    '',
    `🔒 <b>Yêu cầu liên kết tài khoản:</b>`,
    `• Telegram User ID của bạn: <code>${safeTelegramId}</code>`,
    `Để bảo mật dữ liệu doanh thu và khóa học, bạn cần liên kết tài khoản Telegram này với tài khoản Giảng viên TMdemy.`,
    '',
    `👉 <b>Cách thức liên kết:</b>`,
    `1. Đăng nhập trang quản trị Giảng viên trên TMdemy.`,
    `2. Vào mục "Cài đặt tài khoản" &gt; "Liên kết Telegram" để lấy mã.`,
    `3. Gửi lệnh <code>/link &lt;mã_liên_kết&gt;</code> hoặc nhấp vào nút "Mở Bot Telegram" từ trang web.`,
    '',
    `📋 <b>Các lệnh cơ bản:</b>`,
    `• <code>/link &lt;mã&gt;</code> - Liên kết tài khoản Giảng viên`,
    `• <code>/account</code> - Kiểm tra trạng thái liên kết`,
    `• <code>/help</code> - Xem hướng dẫn sử dụng`,
    `• <code>/status</code> - Kiểm tra trạng thái Bot`
  ].join('\n')

  await safeReplyHtml(ctx, message)
}

/**
 * Handler for /link <token> command.
 */
export const handleLinkCommand = async (ctx: TeacherBotContext): Promise<void> => {
  const rawToken = (ctx.match as string)?.trim()

  if (!rawToken) {
    await safeReplyHtml(
      ctx,
      [
        '⚠️ <b>THIẾU MÃ LIÊN KẾT</b>',
        '',
        'Cú pháp chuẩn: <code>/link &lt;mã_liên_kết&gt;</code>',
        'Ví dụ: <code>/link a1b2c3d4e5f6...</code>',
        '',
        '👉 Bạn có thể lấy mã liên kết bằng cách đăng nhập vào cổng thông tin Giảng viên trên website TMdemy.'
      ].join('\n')
    )
    return
  }

  await processTokenLinking(ctx, rawToken)
}

/**
 * Handler for /account command.
 */
export const handleAccountCommand = async (ctx: TeacherBotContext): Promise<void> => {
  const telegramUserId = ctx.from?.id

  if (!telegramUserId) {
    await ctx.reply('⚠️ Không thể xác định Telegram User ID của bạn.')
    return
  }

  const profile = await getLinkedProfileByTelegramIdService(telegramUserId)

  if (!profile) {
    await safeReplyHtml(
      ctx,
      [
        'ℹ️ <b>TÀI KHOẢN CHƯA ĐƯỢC LIÊN KẾT</b>',
        '',
        `Telegram User ID: <code>${escapeTelegramHtml(String(telegramUserId))}</code>`,
        'Trạng thái: ⚪ Chưa liên kết với TMdemy',
        '',
        '👉 Để liên kết:',
        '1. Đăng nhập cổng quản trị Giảng viên hoặc Quản trị viên TMdemy trên website.',
        '2. Lấy mã liên kết tại mục "Liên kết Telegram".',
        '3. Gửi lệnh <code>/link &lt;mã_liên_kết&gt;</code> tại đây.'
      ].join('\n')
    )
    return
  }

  const linkedDateStr = new Date(profile.linkedAt).toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh'
  })

  const safeUsername = escapeTelegramHtml(profile.username)
  const safeEmail = escapeTelegramHtml(profile.maskedEmail)
  const safeRole = escapeTelegramHtml(profile.role)
  const safeStatus = escapeTelegramHtml(profile.status)
  const safeTgId = escapeTelegramHtml(profile.telegramUserId)
  const safeDate = escapeTelegramHtml(linkedDateStr)

  if (profile.role.toLowerCase() === 'admin') {
    await safeReplyHtml(
      ctx,
      [
        '🛡️ <b>THÔNG TIN TÀI KHOẢN QUẢN TRỊ VIÊN ĐÃ LIÊN KẾT</b>',
        '',
        `• <b>Quản trị viên:</b> ${safeUsername}`,
        `• <b>Email:</b> <code>${safeEmail}</code>`,
        `• <b>Vai trò hệ thống:</b> ${safeRole} (Quản trị viên)`,
        `• <b>Trạng thái tài khoản:</b> ✅ Đang hoạt động (${safeStatus})`,
        `• <b>Telegram User ID:</b> <code>${safeTgId}</code>`,
        `• <b>Thời điểm liên kết:</b> ${safeDate}`,
        `• <b>Cảnh báo rút tiền tự động:</b> 🔔 Đang bật`,
        '',
        '🔒 <b>Quyền riêng tư:</b> Thông tin tài khoản được bảo vệ nghiêm ngặt. Khi cần ngắt kết nối, sử dụng lệnh <code>/unlink</code>.'
      ].join('\n')
    )
    return
  }

  await safeReplyHtml(
    ctx,
    [
      '👤 <b>THÔNG TIN TÀI KHOẢN GIẢNG VIÊN ĐÃ LIÊN KẾT</b>',
      '',
      `• <b>Giảng viên:</b> ${safeUsername}`,
      `• <b>Email:</b> <code>${safeEmail}</code>`,
      `• <b>Vai trò hệ thống:</b> ${safeRole} (Teacher)`,
      `• <b>Trạng thái tài khoản:</b> ✅ Đang hoạt động (${safeStatus})`,
      `• <b>Telegram User ID:</b> <code>${safeTgId}</code>`,
      `• <b>Thời điểm liên kết:</b> ${safeDate}`,
      '',
      '🔒 <b>Quyền riêng tư:</b> Email và dữ liệu tài khoản được bảo vệ nghiêm ngặt. Khi cần ngắt kết nối, sử dụng lệnh <code>/unlink</code>.'
    ].join('\n')
  )
}

/**
 * Handler for /unlink command.
 */
export const handleUnlinkCommand = async (ctx: TeacherBotContext): Promise<void> => {
  const telegramUserId = ctx.from?.id

  if (!telegramUserId) {
    await ctx.reply('⚠️ Không thể xác định Telegram User ID của bạn.')
    return
  }

  const profile = await getLinkedProfileByTelegramIdService(telegramUserId)

  if (!profile) {
    await ctx.reply('ℹ️ Tài khoản Telegram này hiện chưa được liên kết với bất kỳ tài khoản TMdemy nào.')
    return
  }

  const isAdmin = profile.role.toLowerCase() === 'admin'
  const roleLabel = isAdmin ? 'Quản trị viên' : 'Giảng viên'
  const safeUsername = escapeTelegramHtml(profile.username)
  const safeEmail = escapeTelegramHtml(profile.maskedEmail)

  // Check if confirmation argument was directly passed: /unlink confirm
  const arg = (ctx.match as string)?.trim().toLowerCase()
  if (arg === 'confirm') {
    const result = await unlinkFromTelegramService(telegramUserId)
    if (result.success) {
      await safeReplyHtml(
        ctx,
        [
          '✅ <b>ĐÃ HỦY LIÊN KẾT THÀNH CÔNG</b>',
          '',
          `Tài khoản Telegram đã được gỡ bỏ khỏi tài khoản ${roleLabel} <b>${safeUsername}</b>.`,
          'Bạn sẽ không còn nhận được các thông báo hay truy cập dữ liệu thống kê qua tài khoản Telegram này nữa.'
        ].join('\n')
      )
    } else {
      await ctx.reply(result.message)
    }
    return
  }

  // Interactive inline keyboard confirmation
  const keyboard = new InlineKeyboard()
    .text('⚠️ Xác nhận hủy liên kết', 'unlink_confirm')
    .text('❌ Hủy bỏ', 'unlink_cancel')

  await safeReplyHtml(
    ctx,
    [
      '⚠️ <b>XÁC NHẬN HỦY LIÊN KẾT TÀI KHOẢN</b>',
      '',
      `Bạn có chắc chắn muốn hủy liên kết tài khoản Telegram này khỏi ${roleLabel} <b>${safeUsername}</b> (<code>${safeEmail}</code>) không?`,
      '',
      isAdmin
        ? '• Sau khi hủy, tài khoản Telegram này sẽ ngừng nhận thông báo rút tiền tự động từ Giảng viên.'
        : '• Sau khi hủy, tài khoản Telegram này sẽ mất quyền truy vấn dữ liệu thống kê.',
      '• Bạn có thể liên kết lại bất cứ lúc nào từ trang quản trị TMdemy.',
      '',
      '<i>Gợi ý:</i> Bạn cũng có thể gửi <code>/unlink confirm</code> để xác nhận nhanh.'
    ].join('\n'),
    {
      reply_markup: keyboard
    }
  )
}

/**
 * Callback query handler for inline button: unlink_confirm
 */
export const handleUnlinkConfirmCallback = async (ctx: TeacherBotContext): Promise<void> => {
  await ctx.answerCallbackQuery()
  const telegramUserId = ctx.from?.id

  if (!telegramUserId) {
    await ctx.editMessageText('⚠️ Không thể xác thực Telegram User ID của bạn.')
    return
  }

  const result = await unlinkFromTelegramService(telegramUserId)

  if (result.success) {
    await safeEditMessageHtml(
      ctx,
      [
        '✅ <b>ĐÃ HỦY LIÊN KẾT THÀNH CÔNG</b>',
        '',
        'Tài khoản Telegram của bạn đã được gỡ bỏ an toàn khỏi hệ thống Giảng viên TMdemy.',
        'Để liên kết lại trong tương lai, vui lòng tạo mã liên kết mới từ website TMdemy.'
      ].join('\n')
    )
  } else {
    await ctx.editMessageText(result.message)
  }
}

/**
 * Callback query handler for inline button: unlink_cancel
 */
export const handleUnlinkCancelCallback = async (ctx: TeacherBotContext): Promise<void> => {
  await ctx.answerCallbackQuery()
  await safeEditMessageHtml(
    ctx,
    '❌ <b>ĐÃ HỦY THAO TÁC</b>\n\nTài khoản Giảng viên của bạn vẫn được giữ liên kết an toàn.'
  )
}

/**
 * Handler for /help command.
 */
export const handleHelpCommand = async (ctx: TeacherBotContext): Promise<void> => {
  const profile = ctx.from?.id ? await getLinkedProfileByTelegramIdService(ctx.from.id) : null

  if (profile && profile.role.toLowerCase() === 'admin') {
    const adminHelp = [
      '📖 <b>HƯỚNG DẪN SỬ DỤNG — TMDEMY ADMIN BOT</b>',
      '',
      '🔔 <b>Thông Báo Tự Động Theo Thời Gian Thực:</b>',
      '• Nhận cảnh báo ngay lập tức khi Giảng viên gửi yêu cầu rút tiền mới (kèm mã lệnh, số tiền, ngân hàng đã che STK và ghi chú).',
      '• Truy cập trang Quản trị Hoa hồng &amp; Rút tiền (<code>/admin/commissions</code>) trên TMdemy để kiểm duyệt và xác nhận chuyển khoản.',
      '',
      '⚙️ <b>Các Lệnh Dành Cho Quản Trị Viên:</b>',
      '🔹 <code>/account</code> - Xem thông tin tài khoản Quản trị viên đã liên kết.',
      '🔹 <code>/status</code> - Kiểm tra trạng thái kết nối và định danh Telegram.',
      '🔹 <code>/unlink</code> - Hủy liên kết tài khoản Telegram an toàn.',
      '🔹 <code>/help</code> - Xem hướng dẫn sử dụng này.',
      '',
      'ℹ️ <b>Lưu ý:</b> Các lệnh thống kê khóa học (<code>/revenue</code>, <code>/orders</code>, <code>/students</code>, <code>/courses</code>, <code>/report</code>, <code>/schedule</code>) được dành riêng cho tài khoản Giảng viên (<code>TEACHER</code>).'
    ].join('\n')

    await safeReplyHtml(ctx, adminHelp)
    return
  }

  const message = [
    '📖 <b>HƯỚNG DẪN SỬ DỤNG — TMDEMY TEACHER BOT</b>',
    '',
    '📊 <b>Lệnh Thống Kê &amp; Báo Cáo Kinh Doanh:</b>',
    '🔹 <code>/revenue [kỳ]</code> - Báo cáo doanh thu thực nhận (Net), doanh thu gốc, coupon, đơn hàng, top khóa học.',
    '🔹 <code>/orders [kỳ]</code> - Thống kê chi tiết đơn hàng (thành công, chờ xử lý, bị hủy, tỷ lệ chuyển đổi).',
    '🔹 <code>/students [kỳ]</code> - Thống kê học viên (học viên mới, đang học, hoàn thành, hủy ghi danh).',
    '🔹 <code>/courses</code> - Danh mục khóa học toàn diện, tỷ lệ phát sinh doanh số, khóa học bán chạy nhất.',
    '🔹 <code>/report</code> - Báo cáo tổng hợp nhanh (Executive Summary) kết hợp mọi mốc thời gian.',
    '🔹 <code>/schedule</code> - Quản lý lịch nhận báo cáo kinh doanh tự động (hàng ngày &amp; hàng tuần).',
    '',
    '⚙️ <b>Lệnh Cơ Bản &amp; Tài Khoản:</b>',
    '🔹 <code>/start</code> - Bắt đầu tương tác với Bot hoặc kích hoạt liên kết deep-link.',
    '🔹 <code>/account</code> - Xem thông tin chi tiết tài khoản Giảng viên đã liên kết.',
    '🔹 <code>/link &lt;mã&gt;</code> - Liên kết Telegram với tài khoản Giảng viên TMdemy.',
    '🔹 <code>/unlink</code> - Hủy liên kết tài khoản Telegram an toàn.',
    '🔹 <code>/status</code> - Kiểm tra trạng thái kết nối và định danh Telegram.',
    '🔹 <code>/help</code> - Xem danh sách hướng dẫn này.',
    '',
    '💡 <b>Gợi ý tham số <code>[kỳ]</code> cho các lệnh /revenue, /orders, /students:</b>',
    '• <code>today</code> (hoặc <code>hom_nay</code>): Hôm nay',
    '• <code>yesterday</code> (hoặc <code>hom_qua</code>): Hôm qua',
    '• <code>this_week</code> (hoặc <code>tuan_nay</code>): Tuần này',
    '• <code>last_7_days</code> (hoặc <code>7_ngay</code>): 7 ngày qua',
    '• <code>this_month</code> (hoặc <code>thang_nay</code>): Tháng này (Mặc định khi không điền)',
    '• <code>last_month</code> (hoặc <code>thang_truoc</code>): Tháng trước',
    '• <code>all_time</code> (hoặc <code>toan_thoi_gian</code>): Toàn thời gian',
    '• <code>custom YYYY-MM-DD YYYY-MM-DD</code>: Tùy chỉnh (Ví dụ: <code>custom 2026-01-01 2026-03-31</code>)',
    '',
    '🔒 <b>Bảo mật:</b> Dữ liệu hiển thị được cô lập nghiêm ngặt, chỉ thuộc về các khóa học do chính bạn giảng dạy.'
  ].join('\n')

  await safeReplyHtml(ctx, message)
}

/**
 * Handler for /status command.
 */
export const handleStatusCommand = async (ctx: TeacherBotContext): Promise<void> => {
  const telegramId = ctx.from?.id ? String(ctx.from.id) : 'Không xác định'
  const chatType = ctx.chat?.type || 'private'
  const isPrivate = chatType === 'private' ? '✅ Tin nhắn riêng tư (An toàn)' : '⚠️ Kênh công khai'

  const profile = ctx.from?.id ? await getLinkedProfileByTelegramIdService(ctx.from.id) : null
  const isAdmin = profile?.role.toLowerCase() === 'admin'
  const linkStatus = profile
    ? `✅ Đã liên kết với ${isAdmin ? 'Quản trị viên' : 'Giảng viên'} <b>${escapeTelegramHtml(profile.username)}</b> (<code>${escapeTelegramHtml(profile.maskedEmail)}</code>)`
    : '⚪ Chưa liên kết tài khoản Giảng viên'

  const message = [
    `🟢 <b>TRẠNG THÁI HỆ THỐNG — TMDEMY TEACHER BOT</b>`,
    '',
    `• <b>Trạng thái Bot:</b> Đang hoạt động bình thường (Online)`,
    `• <b>Kênh bảo mật:</b> ${isPrivate}`,
    `• <b>Telegram User ID:</b> <code>${escapeTelegramHtml(telegramId)}</code>`,
    `• <b>Tình trạng liên kết:</b> ${linkStatus}`,
    `• <b>Thời gian phản hồi:</b> ${escapeTelegramHtml(new Date().toISOString())}`,
    '',
    `<i>Hệ thống backend Express &amp; cơ sở dữ liệu TMdemy hoạt động ổn định.</i>`
  ].join('\n')

  await safeReplyHtml(ctx, message)
}
