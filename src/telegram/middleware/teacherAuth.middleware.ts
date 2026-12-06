import { MiddlewareFn } from 'grammy'
import {
  getLinkedProfileByTelegramIdService,
  getTeacherProfileByTelegramIdService
} from '~/services/telegramTeacher.service'
import { TeacherBotContext } from '../types'
import { safeReplyHtml } from '../utils/telegramFormatting'

/**
 * TMDEMY — TELEGRAM TEACHER AUTHORIZATION MIDDLEWARE (TG-02A)
 *
 * Reusable middleware that resolves the TMdemy Teacher account from the verified
 * Telegram numeric User ID (ctx.from.id).
 *
 * SECURITY INVARIANTS:
 * 1. Never trusts username, first_name, or client-supplied IDs.
 * 2. Queries PostgreSQL in real-time to re-verify teacher role and active status.
 * 3. Halts update propagation for unlinked, disabled, or non-TEACHER (e.g. ADMIN) accounts.
 */
export const requireTeacherAuth: MiddlewareFn<TeacherBotContext> = async (ctx, next) => {
  const telegramUserId = ctx.from?.id

  if (!telegramUserId) {
    await ctx.reply('⚠️ Không thể xác định Telegram User ID của bạn.')
    return
  }

  const profile = await getTeacherProfileByTelegramIdService(telegramUserId)

  if (!profile) {
    const linkedProfile = await getLinkedProfileByTelegramIdService(telegramUserId)
    if (linkedProfile && linkedProfile.role.toLowerCase() === 'admin') {
      await safeReplyHtml(
        ctx,
        [
          'ℹ️ <b>LỆNH DÀNH RIÊNG CHO GIẢNG VIÊN</b>',
          '',
          'Các lệnh thống kê khóa học (<code>/revenue</code>, <code>/orders</code>, <code>/students</code>, <code>/courses</code>, <code>/report</code>, <code>/schedule</code>) chỉ dành cho tài khoản Giảng viên (<code>TEACHER</code>).',
          '',
          '🔔 Tài khoản <b>Quản trị viên (ADMIN)</b> của bạn sẽ tự động nhận thông báo Telegram theo thời gian thực mỗi khi có yêu cầu rút tiền mới từ Giảng viên.',
          '👉 Bạn có thể dùng <code>/account</code>, <code>/status</code>, <code>/unlink</code> hoặc <code>/help</code>.'
        ].join('\n')
      )
      return
    }

    await safeReplyHtml(
      ctx,
      [
        '🔒 <b>YÊU CẦU XÁC THỰC GIẢNG VIÊN</b>',
        '',
        'Tài khoản Telegram của bạn chưa được liên kết với bất kỳ tài khoản Giảng viên nào trên TMdemy, hoặc tài khoản đã bị vô hiệu hóa.',
        '',
        '👉 <b>Hướng dẫn liên kết:</b>',
        '1. Đăng nhập trang quản trị Giảng viên trên TMdemy.',
        '2. Vào mục "Cài đặt tài khoản" &gt; "Liên kết Telegram" để lấy mã liên kết.',
        '3. Nhấp vào liên kết trực tiếp hoặc gửi lệnh <code>/link &lt;mã_liên_kết&gt;</code> tại đây.'
      ].join('\n')
    )
    return
  }

  // Attach verified teacher profile to context
  ctx.teacherProfile = profile

  return next()
}
