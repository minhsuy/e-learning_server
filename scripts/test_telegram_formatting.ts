import assert from 'node:assert/strict'
import {
  escapeTelegramHtml,
  escapeTelegramMarkdownV2,
  isTelegramEntityParseError,
  safeEditMessageHtml,
  safeReplyHtml,
  safeSendMessageHtml,
  stripTelegramFormattingTags
} from '~/telegram/utils/telegramFormatting'
import {
  formatCourseAmbiguousMessage,
  formatCourseComparisonMessage,
  formatCourseNotFoundMessage,
  formatCoursesMessage,
  formatCourseSpecificMessage,
  formatOrdersMessage,
  formatReportMessage,
  formatRevenueMessage,
  formatStudentsMessage
} from '~/telegram/utils/analyticsFormatter'
import { getPeriodUsageGuide, parseDateRangeArgs } from '~/telegram/utils/commandParser'
import { formatNewPayoutRequestTelegramMessage } from '~/services/telegramPayoutNotification.service'
import { formatReportAiInsight } from '~/services/telegramReportDelivery.service'

/**
 * Strict Telegram HTML validator:
 * - Verifies only Telegram-supported tags (b, strong, i, em, u, s, code, pre, a) are used
 * - Verifies all tags are properly nested and balanced
 * - Verifies zero unescaped '<' or '>' outside valid tags
 * - Verifies zero unescaped '&' (must be &amp;, &lt;, &gt;, or &quot;)
 */
function assertValidTelegramHtml(html: string, label: string): void {
  const tagRegex = /<\/?(b|strong|i|em|u|s|code|pre|a)(?:\s+href="[^"]*")?>/g
  const stack: string[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = tagRegex.exec(html)) !== null) {
    const textChunk = html.slice(lastIndex, match.index)
    assertNoRawHtmlChars(textChunk, `${label} (text chunk before ${match[0]})`)

    const fullTag = match[0]
    const tagName = match[1]
    if (fullTag.startsWith('</')) {
      const top = stack.pop()
      assert.equal(top, tagName, `${label}: mismatched closing tag </${tagName}> (expected </${top ?? 'none'}>)`)
    } else {
      stack.push(tagName)
    }

    lastIndex = match.index + fullTag.length
  }

  assertNoRawHtmlChars(html.slice(lastIndex), `${label} (trailing text)`)
  assert.equal(stack.length, 0, `${label}: unclosed HTML tags remaining: ${stack.join(', ')}`)
}

function assertNoRawHtmlChars(text: string, context: string): void {
  assert.equal(text.includes('<'), false, `${context}: found unescaped '<' in "${text}"`)
  assert.equal(text.includes('>'), false, `${context}: found unescaped '>' in "${text}"`)
  const invalidAmp = text.replace(/&(amp|lt|gt|quot);/g, '')
  assert.equal(invalidAmp.includes('&'), false, `${context}: found unescaped '&' in "${text}"`)
}

function createEntityParseError(offset = 42): Error & { error_code: number; description: string } {
  const err = new Error(
    `Call to 'sendMessage' failed! (400: Bad Request: can't parse entities: Can't find end of the entity starting at byte offset ${offset})`
  ) as Error & { error_code: number; description: string }
  err.error_code = 400
  err.description = `Bad Request: can't parse entities: Can't find end of the entity starting at byte offset ${offset}`
  return err
}

async function runTests(): Promise<void> {
  let passed = 0
  const test = async (name: string, fn: () => void | Promise<void>) => {
    await fn()
    passed += 1
    console.log(`  PASS: ${name}`)
  }

  console.log('Running Telegram Bot HTML Formatting & Fallback Unit Tests...\n')

  // 1. escapeTelegramHtml tests
  await test('escapeTelegramHtml handles emails with underscores, HTML entities, Markdown chars, and nullish values', () => {
    assert.equal(escapeTelegramHtml('user_name@example.com'), 'user_name@example.com')
    assert.equal(escapeTelegramHtml('first_last_2026@sub_domain.io'), 'first_last_2026@sub_domain.io')
    assert.equal(escapeTelegramHtml('A & B < C > D'), 'A &amp; B &lt; C &gt; D')
    assert.equal(escapeTelegramHtml('<script>alert("xss")</script>'), '&lt;script&gt;alert("xss")&lt;/script&gt;')
    assert.equal(
      escapeTelegramHtml('*bold* _italic_ `code` [link](https://a_b.com)'),
      '*bold* _italic_ `code` [link](https://a_b.com)'
    )
    assert.equal(escapeTelegramHtml(null), '')
    assert.equal(escapeTelegramHtml(undefined), '')
    assert.equal(escapeTelegramHtml(12345), '12345')
  })

  // 2. escapeTelegramMarkdownV2 tests
  await test('escapeTelegramMarkdownV2 escapes all Telegram MarkdownV2 reserved characters', () => {
    const sample = 'user_name@example.com *bold* [a](b) ~c~ `d` > # + - = | { } . ! \\'
    const escaped = escapeTelegramMarkdownV2(sample)
    assert.ok(escaped.includes('user\\_name@example\\.com'))
    assert.ok(escaped.includes('\\*bold\\*'))
    assert.ok(escaped.includes('\\[a\\]\\(b\\)'))
    assert.ok(escaped.includes('\\~c\\~'))
    assert.ok(escaped.includes('\\`d\\`'))
    assert.ok(escaped.includes('\\>'))
    assert.ok(escaped.includes('\\!'))
    assert.ok(escaped.includes('\\\\'))
  })

  // 3. stripTelegramFormattingTags tests
  await test('stripTelegramFormattingTags produces readable plain text for fallback delivery', () => {
    const html =
      '📊 <b>BÁO CÁO &amp; THỐNG KÊ</b>\n• Email: <code>user_name@example.com</code>\n• Tên: <i>&lt;GV Pro&gt;</i>'
    const plain = stripTelegramFormattingTags(html)
    assert.equal(plain, '📊 BÁO CÁO & THỐNG KÊ\n• Email: user_name@example.com\n• Tên: <GV Pro>')
  })

  // 4. isTelegramEntityParseError tests
  await test('isTelegramEntityParseError accurately distinguishes 400 entity parse errors from other errors', () => {
    assert.equal(isTelegramEntityParseError(createEntityParseError(188)), true)
    assert.equal(
      isTelegramEntityParseError(new Error('400: Bad Request: can\'t parse entities: Unsupported start tag "script"')),
      true
    )
    assert.equal(
      isTelegramEntityParseError({ error_code: 403, description: 'Forbidden: bot was blocked by the user' }),
      false
    )
    assert.equal(
      isTelegramEntityParseError({ error_code: 400, description: 'Bad Request: message is not modified' }),
      false
    )
    assert.equal(isTelegramEntityParseError(new Error('Network timeout')), false)
    assert.equal(isTelegramEntityParseError(null), false)
  })

  // 5. Payout alert HTML formatting with adversarial characters
  await test('formatNewPayoutRequestTelegramMessage produces valid HTML with underscores, <, >, &, and Markdown chars', () => {
    const message = formatNewPayoutRequestTelegramMessage({
      payoutId: '11111111-1111-4111-8111-111111111111',
      code: 'PAYOUT_2026_<test>&id',
      amount: '2500000',
      currency: 'VND',
      bankName: 'Vietcombank_VN & <Online>',
      bankAccountNumber: '0123456789',
      bankAccountHolder: 'NGUYEN_VAN <A> & B',
      teacherNote: 'Chuyển gấp cho user_name@example.com <urgent> & *thanks*',
      createdAt: new Date('2026-12-01T10:30:00Z'),
      teacher: {
        id: '22222222-2222-4222-8222-222222222222',
        username: 'GV_Nguyen <A & B> *Pro*',
        email: 'user_name_teacher@example.com'
      }
    })

    assertValidTelegramHtml(message, 'formatNewPayoutRequestTelegramMessage')
    assert.ok(message.includes('GV_Nguyen &lt;A &amp; B&gt; *Pro*'))
    assert.ok(message.includes('Vietcombank_VN &amp; &lt;Online&gt;'))
    assert.ok(message.includes('<code>PAYOUT_2026_&lt;test&gt;&amp;id</code>'))
    assert.ok(message.includes('user_name@example.com &lt;urgent&gt; &amp; *thanks*'))
    assert.ok(message.includes('****6789'))
  })

  // 6. Analytics formatters with adversarial usernames and course titles
  await test('All analyticsFormatter templates output strictly valid Telegram HTML for adversarial inputs', () => {
    const nastyUser = 'teacher_minh_<admin>&1'
    const nastyCourse = 'C++ & <Node_js> *Master* [v2] `pro`'
    const nastyEmail = 'user_name@example.com'

    const revMsg = formatRevenueMessage(nastyUser, {
      summary: {
        periodLabel: 'Tháng này',
        netRevenue: 15000000,
        grossRevenue: 18000000,
        totalDiscount: 3000000,
        completedOrders: 12,
        averageOrderValue: 1250000
      },
      topCourses: [{ courseId: 'c1', title: nastyCourse, soldCount: 8, revenue: 10000000 }],
      kpis: {
        todayRevenue: 1000000,
        thisWeekRevenue: 5000000,
        thisMonthRevenue: 15000000,
        allTimeRevenue: 50000000
      }
    } as Parameters<typeof formatRevenueMessage>[1])
    assertValidTelegramHtml(revMsg, 'formatRevenueMessage')
    assert.ok(revMsg.includes('teacher_minh_&lt;admin&gt;&amp;1'))
    assert.ok(revMsg.includes('C++ &amp; &lt;Node_js&gt; *Master* [v2] `pro`'))

    const ordersMsg = formatOrdersMessage(nastyUser, {
      summary: {
        periodLabel: 'Tuần này',
        totalOrders: 15,
        completedOrders: 10,
        pendingOrders: 3,
        rejectedOrders: 2,
        conversionRate: 66.7,
        realizedRevenue: 10000000,
        pendingRevenue: 1500000
      },
      salesByCourse: [
        { courseId: 'c1', title: nastyCourse, completedOrders: 10, totalOrders: 12, realizedRevenue: 10000000 }
      ],
      allTimeTotalOrders: 120
    } as Parameters<typeof formatOrdersMessage>[1])
    assertValidTelegramHtml(ordersMsg, 'formatOrdersMessage')

    const studentsMsg = formatStudentsMessage(nastyUser, {
      summary: {
        periodLabel: 'Tháng này',
        periodUniqueStudents: 28,
        newStudents: 25,
        periodEnrollments: 30,
        activeEnrollments: 20,
        completedEnrollments: 8,
        canceledEnrollments: 2,
        totalUniqueStudentsAllTime: 120
      },
      enrollmentsByCourse: [
        { courseId: 'c1', title: nastyCourse, totalEnrollments: 15, activeCount: 10, completedCount: 5 }
      ]
    } as Parameters<typeof formatStudentsMessage>[1])
    assertValidTelegramHtml(studentsMsg, 'formatStudentsMessage')

    const coursesMsg = formatCoursesMessage(nastyUser, {
      summary: {
        totalCourses: 5,
        approvedCourses: 4,
        pendingCourses: 1,
        rejectedCourses: 0,
        coursesWithSalesCount: 3,
        zeroSalesCoursesCount: 2
      },
      bestSellingByRevenue: { title: nastyCourse, totalRevenue: 9000000, completedOrders: 7 },
      bestSellingByVolume: { title: nastyCourse, totalRevenue: 9000000, completedOrders: 7 },
      zeroSalesCourses: [{ title: `Draft_${nastyEmail} <v1>`, price: 500000 }]
    } as Parameters<typeof formatCoursesMessage>[1])
    assertValidTelegramHtml(coursesMsg, 'formatCoursesMessage')
    assert.ok(coursesMsg.includes('Draft_user_name@example.com &lt;v1&gt;'))

    const reportMsg = formatReportMessage(nastyUser, {
      today: { revenue: 1000000, orders: 1, newStudents: 1 },
      thisWeek: { revenue: 5000000, orders: 4, newStudents: 3 },
      thisMonth: { revenue: 12000000, orders: 10, newStudents: 8 },
      allTime: {
        totalRevenue: 50000000,
        completedOrders: 40,
        totalOrders: 45,
        uniqueStudents: 35,
        totalCourses: 5,
        averageRating: 4.85
      },
      topCourse: { title: nastyCourse, revenue: 30000000, soldCount: 20 }
    } as Parameters<typeof formatReportMessage>[1])
    assertValidTelegramHtml(reportMsg, 'formatReportMessage')

    const specificMsg = formatCourseSpecificMessage(nastyUser, {
      course: { title: nastyCourse, price: 1200000 },
      summary: {
        periodLabel: 'Tháng này',
        realizedRevenue: 6000000,
        completedOrders: 5,
        averageOrderValue: 1200000,
        periodEnrollments: 5,
        pendingOrders: 1,
        pendingRevenue: 1200000
      },
      allTime: {
        revenue: 24000000,
        completedOrders: 20,
        totalEnrollments: 40
      }
    } as Parameters<typeof formatCourseSpecificMessage>[1])
    assertValidTelegramHtml(specificMsg, 'formatCourseSpecificMessage')

    const comparisonMsg = formatCourseComparisonMessage(nastyUser, {
      course: { title: nastyCourse },
      metric: 'revenue',
      primaryPeriod: { label: 'Tháng này', revenue: 6000000, completedOrders: 5, enrollments: 5 },
      comparisonPeriod: { label: 'Tháng trước', revenue: 4000000, completedOrders: 3, enrollments: 3 },
      calculation: {
        absoluteChange: 2000000,
        percentageChange: 50,
        isIncrease: true,
        isDecrease: false
      },
      isPartialMonth: true,
      partialMonthDisclaimer: 'Dữ liệu <chưa đủ> & đang cập nhật_live'
    } as Parameters<typeof formatCourseComparisonMessage>[1])
    assertValidTelegramHtml(comparisonMsg, 'formatCourseComparisonMessage')

    const notFoundMsg = formatCourseNotFoundMessage(nastyCourse)
    assertValidTelegramHtml(notFoundMsg, 'formatCourseNotFoundMessage')

    const ambiguousMsg = formatCourseAmbiguousMessage(nastyCourse, [
      { id: 'c1', title: nastyCourse, slug: 'cpp', price: 1200000 },
      { id: 'c2', title: `Backup & <${nastyEmail}>`, slug: 'backup', price: 800000 }
    ] as Parameters<typeof formatCourseAmbiguousMessage>[1])
    assertValidTelegramHtml(ambiguousMsg, 'formatCourseAmbiguousMessage')
  })

  // 7. Report AI Insight & Command Parser HTML formatting
  await test('formatReportAiInsight and commandParser guides output valid HTML with escaped special chars', () => {
    const aiLines = formatReportAiInsight({
      observation: 'Khóa học C++ & <Node_js> tăng 20% từ học viên user_name@example.com *rất tốt*.',
      recommendation: 'Tạo coupon SALE_50 <24h> & gửi email cho user_name@example.com.'
    })
    assert.ok(aiLines && aiLines.length > 0)
    assertValidTelegramHtml(aiLines.join('\n'), 'formatReportAiInsight')

    const usageGuide = getPeriodUsageGuide('revenue_<test>&1')
    assertValidTelegramHtml(usageGuide, 'getPeriodUsageGuide')
    assert.ok(usageGuide.includes('revenue_&lt;test&gt;&amp;1'))

    const badArgs = parseDateRangeArgs('bad_arg_<script>&1', 'revenue')
    assert.equal(badArgs.isValid, false)
    if (!badArgs.isValid) {
      assertValidTelegramHtml(badArgs.errorMessage, 'parseDateRangeArgs unknown keyword errorMessage')
    }

    const badCustomDate = parseDateRangeArgs('custom bad_date_<script>&1 2026-12-01', 'revenue')
    assert.equal(badCustomDate.isValid, false)
    if (!badCustomDate.isValid) {
      assertValidTelegramHtml(badCustomDate.errorMessage, 'parseDateRangeArgs custom date errorMessage')
    }
  })

  // 8. safeReplyHtml retries once without parse_mode on 400 can't parse entities
  await test('safeReplyHtml retries once as plain text on 400 entity parse error while preserving other options', async () => {
    const calls: Array<{ text: string; other?: Record<string, unknown> }> = []
    const mockCtx = {
      reply: async (text: string, other?: Record<string, unknown>) => {
        calls.push({ text, other })
        if (calls.length === 1) {
          throw createEntityParseError(95)
        }
        return { message_id: 101 }
      }
    }

    const html = '⚠️ <b>Lỗi:</b> Tài khoản <code>user_name@example.com</code> &amp; &lt;test&gt;'
    const result = await safeReplyHtml(mockCtx as unknown as Parameters<typeof safeReplyHtml>[0], html, {
      reply_markup: { inline_keyboard: [] }
    } as Parameters<typeof safeReplyHtml>[2])

    assert.deepEqual(result, { message_id: 101 })
    assert.equal(calls.length, 2)
    assert.equal(calls[0].text, html)
    assert.equal(calls[0].other?.parse_mode, 'HTML')
    assert.deepEqual(calls[0].other?.reply_markup, { inline_keyboard: [] })

    assert.equal(calls[1].text, '⚠️ Lỗi: Tài khoản user_name@example.com & <test>')
    assert.equal(calls[1].other?.parse_mode, undefined)
    assert.deepEqual(calls[1].other?.reply_markup, { inline_keyboard: [] })
  })

  // 9. safeEditMessageHtml retries once without parse_mode on 400 can't parse entities
  await test('safeEditMessageHtml retries once as plain text on 400 entity parse error', async () => {
    const calls: Array<{ text: string; other?: Record<string, unknown> }> = []
    const mockCtx = {
      editMessageText: async (text: string, other?: Record<string, unknown>) => {
        calls.push({ text, other })
        if (calls.length === 1) {
          throw createEntityParseError(31)
        }
        return true
      }
    }

    const html = '✅ <b>Đã cập nhật</b> cho <i>user_name@example.com</i>'
    const result = await safeEditMessageHtml(mockCtx as unknown as Parameters<typeof safeEditMessageHtml>[0], html)

    assert.equal(result, true)
    assert.equal(calls.length, 2)
    assert.equal(calls[0].other?.parse_mode, 'HTML')
    assert.equal(calls[1].text, '✅ Đã cập nhật cho user_name@example.com')
    assert.equal(calls[1].other, undefined)
  })

  // 10. safeSendMessageHtml retries once without parse_mode on 400 can't parse entities & rethrows non-entity errors
  await test('safeSendMessageHtml retries on 400 entity parse error and rethrows non-entity errors without retry', async () => {
    const calls: Array<{ chatId: number; text: string; options?: Record<string, unknown> }> = []
    const mockSender = async (chatId: number, text: string, options?: Record<string, unknown>) => {
      calls.push({ chatId, text, options })
      if (calls.length === 1) {
        throw createEntityParseError(12)
      }
      return { message_id: 777 }
    }

    const res = await safeSendMessageHtml(mockSender, 999888, '🔔 <b>Alert</b>: <code>a_b@c.com</code>')
    assert.deepEqual(res, { message_id: 777 })
    assert.equal(calls.length, 2)
    assert.equal(calls[0].options?.parse_mode, 'HTML')
    assert.equal(calls[1].text, '🔔 Alert: a_b@c.com')
    assert.equal(calls[1].options, undefined)

    // Non-entity error (e.g., 403 Forbidden) must NOT retry
    let forbiddenCalls = 0
    const forbiddenSender = async () => {
      forbiddenCalls += 1
      const err = new Error('403: Forbidden: bot was blocked by the user') as Error & { error_code: number }
      err.error_code = 403
      throw err
    }

    await assert.rejects(() => safeSendMessageHtml(forbiddenSender, 999888, '<b>Hello</b>'), /403: Forbidden/)
    assert.equal(forbiddenCalls, 1)
  })

  console.log(`\nALL ${passed} TELEGRAM FORMATTING & FALLBACK TESTS PASSED!`)
}

runTests().catch((err) => {
  console.error('Telegram formatting unit test failed:', err)
  process.exit(1)
})
