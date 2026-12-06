import {
  TeacherCourseAnalytics,
  TeacherDashboardSummary,
  TeacherOrderAnalytics,
  TeacherRevenueAnalytics,
  TeacherStudentAnalytics
} from '~/models/teacherAnalytics.model'
import { CourseSpecificAnalytics, CourseComparisonAnalytics } from '~/services/courseSpecificAnalytics.service'
import { ResolvedCourseEntity } from '~/services/courseEntityResolver.service'
import { CourseMetric } from '~/models/analyticsIntent.model'
import { escapeTelegramHtml } from './telegramFormatting'

/**
 * TMDEMY — TELEGRAM ANALYTICS MESSAGE FORMATTER (TG-03B / TG-04D)
 *
 * Provides safe, clean, localized Vietnamese HTML formatting (`parse_mode: 'HTML'`)
 * for Telegram bot analytics responses.
 *
 * RESILIENCE INVARIANTS:
 * 1. Safe HTML escaping (`escapeTelegramHtml`) prevents Telegram API entity parse errors
 *    when titles, emails, or names include `_`, `*`, `<`, `>`, `&`, `[`, `]`, etc.
 * 2. Guaranteed zero `undefined`, `null`, or `NaN` outputs.
 * 3. Graceful handling of zero-sales, empty arrays, or newly onboarded teachers.
 * 4. Consistent Vietnam currency formatting (`VND`).
 * 5. MANDATORY: Zero client-facing timezone footers (no Asia/Ho_Chi_Minh or UTC+7 in messages).
 * 6. Explicit label for course list prices (`Giá bán: ...`) to prevent confusion with earned revenue.
 */

export { escapeTelegramHtml }

/**
 * Legacy helper retained for backward compatibility with existing callers/tests.
 */
export function escapeMarkdown(text: string | null | undefined): string {
  if (!text) return ''
  return String(text).replace(/([*_`[\]()])/g, '\\$1')
}

/**
 * Formats a numeric amount to Vietnamese Dong string (e.g. 1.500.000 VND).
 */
export function formatVND(amount: number | null | undefined): string {
  const safeNumber = typeof amount === 'number' && !isNaN(amount) ? amount : 0
  return `${Math.round(safeNumber).toLocaleString('vi-VN')} VND`
}

/**
 * Formats an integer count safely.
 */
export function formatCount(count: number | null | undefined): string {
  const safeNumber = typeof count === 'number' && !isNaN(count) ? count : 0
  return safeNumber.toLocaleString('vi-VN')
}

/**
 * Formats /revenue response message (Telegram HTML).
 */
export function formatRevenueMessage(teacherName: string, data: TeacherRevenueAnalytics): string {
  const summary = data.summary
  const kpis = data.kpis
  const topCourses = data.topCourses || []

  const topCoursesSection =
    topCourses.length > 0
      ? [
          '🏆 <b>Top khóa học doanh thu cao nhất:</b>',
          ...topCourses.slice(0, 5).map((c, idx) => {
            const title = escapeTelegramHtml(c.title)
            return `${idx + 1}. <b>${title}</b>: ${formatVND(c.revenue)} (${formatCount(c.soldCount)} lượt bán)`
          })
        ]
      : ['🏆 <b>Top khóa học:</b> <i>Chưa có dữ liệu bán khóa học trong kỳ này</i>']

  const lines = [
    `💰 <b>BÁO CÁO DOANH THU — ${escapeTelegramHtml(summary.periodLabel.toUpperCase())}</b>`,
    `👨‍🏫 Giảng viên: <b>${escapeTelegramHtml(teacherName)}</b>`,
    '',
    `• Doanh thu thực nhận (Net): <b>${formatVND(summary.netRevenue)}</b>`,
    `• Doanh thu gốc (Gross): ${formatVND(summary.grossRevenue)}`,
    `• Giảm giá qua Coupon: ${formatVND(summary.totalDiscount)}`,
    `• Đơn hàng thành công: <b>${formatCount(summary.completedOrders)}</b> đơn`,
    `• Giá trị trung bình/đơn: ${formatVND(summary.averageOrderValue)}`,
    '',
    ...topCoursesSection,
    '',
    '📊 <b>Chỉ số đối chiếu các mốc thời gian:</b>',
    `• Hôm nay: ${formatVND(kpis.todayRevenue)}`,
    `• Tuần này: ${formatVND(kpis.thisWeekRevenue)}`,
    `• Tháng này: ${formatVND(kpis.thisMonthRevenue)}`,
    `• Toàn thời gian: <b>${formatVND(kpis.allTimeRevenue)}</b>`
  ]

  return lines.join('\n')
}

/**
 * Formats /orders response message (Telegram HTML).
 */
export function formatOrdersMessage(teacherName: string, data: TeacherOrderAnalytics): string {
  const summary = data.summary
  const salesByCourse = data.salesByCourse || []

  const topCourseSales =
    salesByCourse.length > 0
      ? [
          '📚 <b>Chi tiết theo khóa học (Top phát sinh đơn):</b>',
          ...salesByCourse.slice(0, 5).map((c, idx) => {
            const title = escapeTelegramHtml(c.title)
            return `${idx + 1}. <b>${title}</b>: ${formatCount(c.completedOrders)}/${formatCount(c.totalOrders)} đơn thành công (${formatVND(c.realizedRevenue)})`
          })
        ]
      : ['📚 <b>Chi tiết theo khóa học:</b> <i>Chưa có đơn hàng nào phát sinh trong kỳ này</i>']

  const lines = [
    `📦 <b>THỐNG KÊ ĐƠN HÀNG — ${escapeTelegramHtml(summary.periodLabel.toUpperCase())}</b>`,
    `👨‍🏫 Giảng viên: <b>${escapeTelegramHtml(teacherName)}</b>`,
    '',
    `• Tổng đơn hàng phát sinh: <b>${formatCount(summary.totalOrders)}</b> đơn`,
    `• Hoàn thành: ✅ <b>${formatCount(summary.completedOrders)}</b> đơn`,
    `• Chờ xử lý: ⏳ <b>${formatCount(summary.pendingOrders)}</b> đơn`,
    `• Đã hủy / Từ chối: ❌ <b>${formatCount(summary.rejectedOrders)}</b> đơn`,
    '',
    `• Doanh thu thực nhận: <b>${formatVND(summary.realizedRevenue)}</b>`,
    `• Doanh thu đang chờ: ${formatVND(summary.pendingRevenue)}`,
    `• Tỷ lệ chuyển đổi thành công: <b>${summary.conversionRate.toFixed(1)}%</b>`,
    '',
    ...topCourseSales,
    '',
    `🌐 <b>Tổng số đơn hàng toàn thời gian:</b> <b>${formatCount(data.allTimeTotalOrders)}</b> đơn`
  ]

  return lines.join('\n')
}

/**
 * Formats /students response message (Telegram HTML).
 */
export function formatStudentsMessage(teacherName: string, data: TeacherStudentAnalytics): string {
  const summary = data.summary
  const enrollmentsByCourse = data.enrollmentsByCourse || []

  const courseEnrollmentSection =
    enrollmentsByCourse.length > 0
      ? [
          '📚 <b>Khóa học thu hút nhiều học viên nhất:</b>',
          ...enrollmentsByCourse.slice(0, 5).map((c, idx) => {
            const title = escapeTelegramHtml(c.title)
            return `${idx + 1}. <b>${title}</b>: ${formatCount(c.totalEnrollments)} lượt (${formatCount(c.activeCount)} đang học, ${formatCount(c.completedCount)} hoàn thành)`
          })
        ]
      : ['📚 <b>Khóa học thu hút học viên:</b> <i>Chưa có lượt đăng ký mới trong kỳ này</i>']

  const lines = [
    `👥 <b>THỐNG KÊ HỌC VIÊN — ${escapeTelegramHtml(summary.periodLabel.toUpperCase())}</b>`,
    `👨‍🏫 Giảng viên: <b>${escapeTelegramHtml(teacherName)}</b>`,
    '',
    `• Học viên có hoạt động trong kỳ: <b>${formatCount(summary.periodUniqueStudents)}</b> người`,
    `• Học viên mới lần đầu đăng ký: 🆕 <b>${formatCount(summary.newStudents)}</b> người`,
    `• Lượt ghi danh trong kỳ: <b>${formatCount(summary.periodEnrollments)}</b> lượt`,
    `  ├ Đang học chủ động: 📖 ${formatCount(summary.activeEnrollments)}`,
    `  ├ Đã hoàn thành khóa: 🎓 ${formatCount(summary.completedEnrollments)}`,
    `  └ Đã hủy ghi danh: ⚠️ ${formatCount(summary.canceledEnrollments)}`,
    '',
    ...courseEnrollmentSection,
    '',
    `🌐 <b>Tổng số học viên duy nhất toàn thời gian:</b> <b>${formatCount(summary.totalUniqueStudentsAllTime)}</b> học viên`
  ]

  return lines.join('\n')
}

/**
 * Formats /courses response message (Telegram HTML).
 */
export function formatCoursesMessage(teacherName: string, data: TeacherCourseAnalytics): string {
  const summary = data.summary
  const bestRev = data.bestSellingByRevenue
  const bestVol = data.bestSellingByVolume
  const zeroSales = data.zeroSalesCourses || []

  if (summary.totalCourses === 0) {
    return [
      '📚 <b>DANH MỤC KHÓA HỌC &amp; HIỆU QUẢ KINH DOANH</b>',
      `👨‍🏫 Giảng viên: <b>${escapeTelegramHtml(teacherName)}</b>`,
      '',
      'ℹ️ Bạn hiện chưa tạo khóa học nào trên nền tảng TMdemy.',
      'Hãy truy cập cổng giảng viên trên website để bắt đầu tạo khóa học mới nhé!'
    ].join('\n')
  }

  const zeroSalesSection =
    zeroSales.length > 0
      ? [
          '💡 <b>Khóa học cần đẩy mạnh (Chưa có lượt bán):</b>',
          ...zeroSales.slice(0, 5).map((c) => `• ${escapeTelegramHtml(c.title)} (Giá bán: ${formatVND(c.price)})`),
          ...(zeroSales.length > 5
            ? [`<i>...và còn ${zeroSales.length - 5} khóa học khác chưa phát sinh doanh thu</i>`]
            : [])
        ]
      : ['💡 <b>Hiệu quả bán:</b> Tất cả các khóa học đã được duyệt đều đã có học viên đăng ký! 🎉']

  const lines = [
    '📚 <b>DANH MỤC KHÓA HỌC &amp; HIỆU QUẢ KINH DOANH</b>',
    `👨‍🏫 Giảng viên: <b>${escapeTelegramHtml(teacherName)}</b>`,
    '',
    `• Tổng số khóa học: <b>${formatCount(summary.totalCourses)}</b> khóa`,
    `  ├ Đang hoạt động (Approved): ✅ ${formatCount(summary.approvedCourses)}`,
    `  ├ Chờ kiểm duyệt (Pending): ⏳ ${formatCount(summary.pendingCourses)}`,
    `  └ Bị từ chối (Rejected): ❌ ${formatCount(summary.rejectedCourses)}`,
    '',
    `• Khóa học đã phát sinh doanh số: 🎯 <b>${formatCount(summary.coursesWithSalesCount)}</b> khóa`,
    `• Khóa học chưa có doanh thu: ⚪ <b>${formatCount(summary.zeroSalesCoursesCount)}</b> khóa`,
    '',
    '🌟 <b>Khóa học tiêu biểu:</b>',
    `• Doanh thu cao nhất: ${
      bestRev
        ? `<b>${escapeTelegramHtml(bestRev.title)}</b> (${formatVND(bestRev.totalRevenue)} - ${formatCount(bestRev.completedOrders)} đơn)`
        : '<i>Chưa có dữ liệu</i>'
    }`,
    `• Số lượng bán nhiều nhất: ${
      bestVol
        ? `<b>${escapeTelegramHtml(bestVol.title)}</b> (${formatCount(bestVol.completedOrders)} đơn - ${formatVND(bestVol.totalRevenue)})`
        : '<i>Chưa có dữ liệu</i>'
    }`,
    '',
    ...zeroSalesSection
  ]

  return lines.join('\n')
}

/**
 * Formats /report response message (Executive Dashboard Summary, Telegram HTML).
 */
export function formatReportMessage(teacherName: string, data: TeacherDashboardSummary): string {
  const allTime = data.allTime
  const today = data.today
  const week = data.thisWeek
  const month = data.thisMonth
  const topCourse = data.topCourse

  const topCourseHighlight = topCourse
    ? [
        '🏆 <b>Khóa học dẫn đầu doanh thu:</b>',
        `<b>${escapeTelegramHtml(topCourse.title)}</b>`,
        `• Doanh thu mang lại: <b>${formatVND(topCourse.revenue)}</b>`,
        `• Lượt bán thành công: <b>${formatCount(topCourse.soldCount)}</b> lượt`
      ]
    : ['🏆 <b>Khóa học dẫn đầu:</b> <i>Chưa có dữ liệu bán khóa học</i>']

  const lines = [
    '📊 <b>BÁO CÁO KINH DOANH TỔNG HỢP (EXECUTIVE REPORT)</b>',
    `👨‍🏫 Giảng viên: <b>${escapeTelegramHtml(teacherName)}</b>`,
    '',
    '🌐 <b>Toàn thời gian (All-Time):</b>',
    `• Doanh thu tích lũy: <b>${formatVND(allTime.totalRevenue)}</b>`,
    `• Đơn hàng thành công: <b>${formatCount(allTime.completedOrders)}</b> / ${formatCount(allTime.totalOrders)} đơn`,
    `• Học viên độc nhất: <b>${formatCount(allTime.uniqueStudents)}</b> học viên`,
    `• Khóa học đã tạo: <b>${formatCount(allTime.totalCourses)}</b> khóa`,
    `• Đánh giá trung bình: ⭐ <b>${allTime.averageRating.toFixed(2)}/5.0</b>`,
    '',
    '📅 <b>Diễn biến theo các kỳ gần nhất:</b>',
    `• Hôm nay: <b>${formatVND(today.revenue)}</b> | ${formatCount(today.orders)} đơn | +${formatCount(today.newStudents)} học viên mới`,
    `• Tuần này: <b>${formatVND(week.revenue)}</b> | ${formatCount(week.orders)} đơn | +${formatCount(week.newStudents)} học viên mới`,
    `• Tháng này: <b>${formatVND(month.revenue)}</b> | ${formatCount(month.orders)} đơn | +${formatCount(month.newStudents)} học viên mới`,
    '',
    ...topCourseHighlight
  ]

  return lines.join('\n')
}

/**
 * Formats focused course-specific analytics message (TG-04D, Telegram HTML).
 */
export function formatCourseSpecificMessage(
  teacherName: string,
  data: CourseSpecificAnalytics,
  _metric?: CourseMetric | null
): string {
  const { course, summary, allTime } = data

  const lines = [
    '💰 <b>THỐNG KÊ KHÓA HỌC</b>',
    `👨‍🏫 Giảng viên: <b>${escapeTelegramHtml(teacherName)}</b>`,
    '',
    `📚 Khóa học: <b>${escapeTelegramHtml(course.title)}</b>`,
    `📅 Thời gian: <b>${escapeTelegramHtml(summary.periodLabel)}</b>`,
    '',
    '💵 <b>Chỉ số kinh doanh trong kỳ:</b>',
    `• Doanh thu thực nhận: <b>${formatVND(summary.realizedRevenue)}</b>`,
    `• Đơn hàng thành công: <b>${formatCount(summary.completedOrders)}</b> đơn`,
    `• Giá trị trung bình/đơn: <b>${formatVND(summary.averageOrderValue)}</b>`,
    `• Học viên mới ghi danh: <b>${formatCount(summary.periodEnrollments)}</b> học viên`,
    '',
    '📌 <b>Thông tin niêm yết &amp; Toàn thời gian:</b>',
    `• Giá bán niêm yết: <b>${formatVND(course.price)}</b>`,
    `• Tổng doanh thu tích lũy: <b>${formatVND(allTime.revenue)}</b>`,
    `• Tổng đơn hàng tích lũy: <b>${formatCount(allTime.completedOrders)}</b> đơn`,
    `• Tổng học viên toàn thời gian: <b>${formatCount(allTime.totalEnrollments)}</b> học viên`
  ]

  if (summary.pendingOrders > 0) {
    lines.push(
      `• Đơn đang chờ thanh toán: ⏳ ${formatCount(summary.pendingOrders)} đơn (${formatVND(summary.pendingRevenue)})`
    )
  }

  return lines.join('\n')
}

/**
 * Formats course comparison across two periods (TG-04D, Telegram HTML).
 */
export function formatCourseComparisonMessage(teacherName: string, data: CourseComparisonAnalytics): string {
  const { course, metric, primaryPeriod, comparisonPeriod, calculation, isPartialMonth, partialMonthDisclaimer } = data

  let metricName = 'Doanh thu thực nhận'
  let primaryFormatted = formatVND(primaryPeriod.revenue)
  let prevFormatted = formatVND(comparisonPeriod.revenue)
  let diffFormatted = formatVND(Math.abs(calculation.absoluteChange))

  if (metric === 'sales') {
    metricName = 'Số đơn thành công'
    primaryFormatted = `${formatCount(primaryPeriod.completedOrders)} đơn`
    prevFormatted = `${formatCount(comparisonPeriod.completedOrders)} đơn`
    diffFormatted = `${formatCount(Math.abs(calculation.absoluteChange))} đơn`
  } else if (metric === 'students') {
    metricName = 'Học viên ghi danh mới'
    primaryFormatted = `${formatCount(primaryPeriod.enrollments)} học viên`
    prevFormatted = `${formatCount(comparisonPeriod.enrollments)} học viên`
    diffFormatted = `${formatCount(Math.abs(calculation.absoluteChange))} học viên`
  }

  let trendIcon = '⚪'
  let trendText = 'Không đổi (0%)'
  if (calculation.isIncrease) {
    trendIcon = '📈'
    trendText =
      calculation.percentageChange !== null
        ? `Tăng +${calculation.percentageChange}% (+${diffFormatted})`
        : `Tăng +${diffFormatted} (kỳ trước ghi nhận 0)`
  } else if (calculation.isDecrease) {
    trendIcon = '📉'
    trendText =
      calculation.percentageChange !== null
        ? `Giảm ${calculation.percentageChange}% (-${diffFormatted})`
        : `Giảm -${diffFormatted}`
  }

  const lines = [
    '📊 <b>SO SÁNH HIỆU QUẢ KHÓA HỌC</b>',
    `👨‍🏫 Giảng viên: <b>${escapeTelegramHtml(teacherName)}</b>`,
    '',
    `📚 Khóa học: <b>${escapeTelegramHtml(course.title)}</b>`,
    `🎯 Chỉ số: <b>${escapeTelegramHtml(metricName)}</b>`,
    '',
    `• ${escapeTelegramHtml(primaryPeriod.label)}: <b>${escapeTelegramHtml(primaryFormatted)}</b>`,
    `• ${escapeTelegramHtml(comparisonPeriod.label)}: <b>${escapeTelegramHtml(prevFormatted)}</b>`,
    `• Biến động: ${trendIcon} <b>${escapeTelegramHtml(trendText)}</b>`
  ]

  if (isPartialMonth && partialMonthDisclaimer) {
    lines.push('', escapeTelegramHtml(partialMonthDisclaimer))
  }

  return lines.join('\n')
}

/**
 * Formats course not found advisory response (Telegram HTML).
 */
export function formatCourseNotFoundMessage(searchTerm: string): string {
  return [
    '📚 <b>KHÔNG TÌM THẤY KHÓA HỌC</b>',
    '',
    `Không tìm thấy khóa học nào phù hợp với từ khóa "${escapeTelegramHtml(searchTerm)}" trong danh mục giảng dạy của bạn.`,
    '',
    '💡 <b>Gợi ý:</b>',
    '• Kiểm tra lại tên khóa học hoặc từ khóa tìm kiếm.',
    '• Gõ <code>/courses</code> để xem toàn bộ danh mục khóa học của bạn.'
  ].join('\n')
}

/**
 * Formats ambiguous course candidates advisory response (Telegram HTML).
 */
export function formatCourseAmbiguousMessage(searchTerm: string, candidates: ResolvedCourseEntity[]): string {
  const candidateList = candidates
    .map((c, i) => `${i + 1}. <b>${escapeTelegramHtml(c.title)}</b> (Giá bán: ${formatVND(c.price)})`)
    .join('\n')

  return [
    '📚 <b>TÌM THẤY NHIỀU KHÓA HỌC PHÙ HỢP</b>',
    '',
    `Hệ thống tìm thấy ${candidates.length} khóa học có tên tương tự "${escapeTelegramHtml(searchTerm)}":`,
    '',
    candidateList,
    '',
    '👉 <b>Vui lòng ghi rõ hơn tên khóa học bạn cần xem thống kê.</b>'
  ].join('\n')
}
