/**
 * TMdemy — Admin Telegram Linking & Real-Time Payout Request Notifications Automated Suite
 *
 * Self-isolating test runner:
 * - If invoked against a non-test DB (e.g., local `/tmdemy`), automatically provisions an
 *   ephemeral PostgreSQL 16.11 database (`tmdemy_admin_tg_test_<hex>`), deploys all 21
 *   migrations, re-executes itself in `--worker` mode against that isolated DB, and drops
 *   the ephemeral DB on exit — guaranteeing local `tmdemy` remains 100% untouched.
 *
 * Covers:
 *   1. Admin REST endpoints: POST /api/admin/telegram/link-token (201, 409 already linked),
 *      GET /api/admin/telegram/status (200), DELETE /api/admin/telegram/unlink (200, 404 unlinked)
 *   2. Role & status isolation: 401 unauth, 403 USER, 403 TEACHER, 403 INACTIVE ADMIN
 *   3. Telegram Bot Admin linking via /start link_<token>, /account, /help, /status, /unlink
 *   4. Telegram Bot role isolation: linked ADMIN blocked from /revenue and free-text teacher AI analytics
 *   5. End-to-end real-time payout alert via POST /api/teacher/payouts:
 *      - Linked ACTIVE admins (multiple) receive formatted Vietnamese Markdown alert with code,
 *        formatted VND amount, masked bank account (****6789), teacher username/masked email, & note
 *      - Unlinked & INACTIVE admins receive NOTHING
 *   6. Fail-open resilience & multi-admin fault isolation:
 *      - One admin failing delivery never blocks another linked admin
 *      - Total Telegram failure never fails or rolls back POST /api/teacher/payouts (201) or
 *        requestTeacherPayoutService, and wallet/reconciliation stays 100% CONSISTENT
 */
import 'dotenv/config'
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import jwt from 'jsonwebtoken'
import { Prisma } from '@prisma/client'
import { createApp } from '~/app'
import { prisma } from '~/config/prisma'
import { createTelegramBot } from '~/telegram/bot'
import { releaseTeacherEarningService } from '~/services/commissionRelease.service'
import { runCommissionReconciliationService } from '~/services/commissionReconciliation.service'
import { processSepayPayment } from '~/services/payment.service'
import { authenticateSepayApiKeyPayment } from '~/services/sepay.service'
import { createSepayOrderService } from '~/services/sepayOrder.service'
import { requestTeacherPayoutService } from '~/services/teacherPayout.service'
import {
  formatWholeVndForTelegram,
  maskBankAccountNumber,
  setTelegramPayoutNotificationSenderForTest
} from '~/services/telegramPayoutNotification.service'
import { getTeacherWalletBalanceService } from '~/services/teacherWallet.service'

const waitForCondition = async (predicate: () => boolean, timeoutMs = 3000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  assert(predicate(), `Timed out after ${timeoutMs}ms waiting for condition`)
}

/**
 * Strict validator simulating Telegram Bot API Legacy Markdown (`parse_mode: 'Markdown'`) entity parsing.
 * Fails immediately with exact UTF-8 byte offset on any unescaped/unclosed `*`, `_`, `` ` ``, `[`,
 * or illegal nested entity (matching Telegram 400 "Can't find end of the entity starting at byte offset N").
 */
const assertValidTelegramLegacyMarkdown = (text: string, label: string): void => {
  let activeEntity: '*' | '_' | '`' | null = null
  let entityStartOffset = -1
  let byteOffset = 0

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    const chBytes = Buffer.byteLength(ch, 'utf8')

    if (ch === '\\' && activeEntity !== '`') {
      if (i + 1 < text.length && /[*_`[\]()]/.test(text[i + 1])) {
        byteOffset += chBytes + Buffer.byteLength(text[i + 1], 'utf8')
        i++
        continue
      }
    }

    if (activeEntity === '`') {
      if (ch === '`') {
        activeEntity = null
        entityStartOffset = -1
      }
      byteOffset += chBytes
      continue
    }

    if (ch === '`' || ch === '*' || ch === '_') {
      if (activeEntity === null) {
        activeEntity = ch
        entityStartOffset = byteOffset
      } else if (activeEntity === ch) {
        activeEntity = null
        entityStartOffset = -1
      } else {
        assert.fail(
          `[${label}] Illegal unescaped '${ch}' at byte offset ${byteOffset} inside open '${activeEntity}' (started at byte offset ${entityStartOffset}):\n${text}`
        )
      }
      byteOffset += chBytes
      continue
    }

    if (ch === '[') {
      const rest = text.slice(i)
      const linkMatch = /^\[[^\]]+\]\([^)]+\)/.exec(rest)
      if (!linkMatch) {
        assert.fail(`[${label}] Unescaped '[' without matching link at byte offset ${byteOffset}:\n${text}`)
      }
      byteOffset += Buffer.byteLength(linkMatch[0], 'utf8')
      i += linkMatch[0].length - 1
      continue
    }

    byteOffset += chBytes
  }

  assert.equal(
    activeEntity,
    null,
    `[${label}] Unclosed Markdown entity '${activeEntity}' starting at byte offset ${entityStartOffset}:\n${text}`
  )
}

const signToken = (userId: string, role: 'ADMIN' | 'TEACHER' | 'USER'): string => {
  const secret = process.env.JWT_SECRECT_ACCESS_TOKEN || 'admin-tg-test-jwt-secret'
  return jwt.sign({ userId, role }, secret, { expiresIn: '1h' })
}

const apiCall = async (baseUrl: string, method: string, path: string, options?: { token?: string; body?: unknown }) => {
  const headers: Record<string, string> = {}
  if (options?.token) headers.Authorization = `Bearer ${options.token}`
  if (options?.body !== undefined) headers['Content-Type'] = 'application/json'

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: options?.body !== undefined ? JSON.stringify(options.body) : undefined
  })
  const text = await res.text()
  let json: Record<string, unknown> = {}
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {}
  } catch {
    json = { rawText: text }
  }
  return { status: res.status, headers: res.headers, json }
}

interface MockBotMessage {
  method: string
  chat_id: number | string
  text: string
  parse_mode?: string
}

const createMockBotHarness = async () => {
  const sent: MockBotMessage[] = []
  const bot = createTelegramBot('123456789:ABCdefGHIjklMNOpqrSTUvwxYZ_admin_test', {
    botInfo: {
      id: 123456789,
      is_bot: true,
      first_name: 'TMdemyBot',
      username: 'tmdemy_bot',
      can_join_groups: true,
      can_read_all_group_messages: false,
      supports_inline_queries: false,
      can_connect_to_business: false,
      has_main_web_app: false
    }
  })

  bot.api.config.use(async (_prev, method, payload: Record<string, unknown>) => {
    sent.push({
      method,
      chat_id: (payload?.chat_id as number | string) ?? '',
      text: String(payload?.text ?? ''),
      parse_mode: payload?.parse_mode as string | undefined
    })
    return {
      ok: true,
      result: {
        message_id: sent.length,
        date: Math.floor(Date.now() / 1000),
        chat: { id: payload?.chat_id || 1, type: 'private' },
        text: String(payload?.text ?? '')
      }
    } as never
  })

  await bot.init()
  return { bot, sent }
}

const sendBotCommand = async (
  bot: ReturnType<typeof createTelegramBot>,
  telegramId: number,
  text: string,
  username = 'admin_tg',
  firstName = 'Admin TG'
) => {
  const isCommand = text.startsWith('/')
  const cmdLen = isCommand ? text.split(' ')[0].length : 0
  await bot.handleUpdate({
    update_id: Math.floor(Math.random() * 1_000_000) + 1,
    message: {
      message_id: Math.floor(Math.random() * 1_000_000) + 1,
      date: Math.floor(Date.now() / 1000),
      chat: { id: telegramId, type: 'private' },
      from: { id: telegramId, is_bot: false, first_name: firstName, username },
      text,
      ...(isCommand ? { entities: [{ type: 'bot_command', offset: 0, length: cmdLen }] } : {})
    } as never
  })
}

async function runWorkerSuite(): Promise<void> {
  const dbUrl = new URL(process.env.DATABASE_URL ?? '')
  assert(/^\/tmdemy_admin_tg_test_[a-f0-9]{12}$/.test(dbUrl.pathname), `Unsafe worker DB: ${dbUrl.pathname}`)
  const dbRow = await prisma.$queryRaw<Array<{ current_database: string }>>`SELECT current_database()`
  assert.equal(`/${dbRow[0]?.current_database}`, dbUrl.pathname)
  console.log(`=== ADMIN TELEGRAM LINKING & PAYOUT ALERTS SUITE (DB: ${dbRow[0]?.current_database}) ===`)

  const app = createApp()
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  const port = (server.address() as AddressInfo).port
  const baseUrl = `http://127.0.0.1:${port}`

  let passed = 0
  let failed = 0
  const check = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn()
      passed++
      console.log(`PASS [ADMIN-TG] ${name}`)
    } catch (err) {
      failed++
      console.error(`FAIL [ADMIN-TG] ${name}:`, err)
      throw err
    }
  }

  try {
    // Seed users, category, course
    const admin1Id = randomUUID()
    const admin2Id = randomUUID()
    const unlinkedAdminId = randomUUID()
    const inactiveAdminId = randomUUID()
    const teacherId = randomUUID()
    const studentId = randomUUID()
    const catId = randomUUID()
    const courseId = randomUUID()

    await prisma.user.createMany({
      data: [
        { id: admin1Id, username: 'admin_super_01', email: 'admin1@tmdemy.invalid', password: 'x', role: 'ADMIN', status: 'ACTIVE', isVerified: true },
        { id: admin2Id, username: 'admin_ops*02', email: 'admin2@tmdemy.invalid', password: 'x', role: 'ADMIN', status: 'ACTIVE', isVerified: true },
        { id: unlinkedAdminId, username: 'AdminUnlinked', email: 'admin3@tmdemy.invalid', password: 'x', role: 'ADMIN', status: 'ACTIVE', isVerified: true },
        { id: inactiveAdminId, username: 'AdminInactive', email: 'admin-inact@tmdemy.invalid', password: 'x', role: 'ADMIN', status: 'INACTIVE', isVerified: true },
        { id: teacherId, username: 'teacher_test_user*1', email: 'teacher.alpha@tmdemy.invalid', password: 'x', role: 'TEACHER', status: 'ACTIVE', isVerified: true },
        { id: studentId, username: 'StudentOne', email: 'student1@tmdemy.invalid', password: 'x', role: 'USER', status: 'ACTIVE', isVerified: true }
      ]
    })

    await prisma.category.create({ data: { id: catId, name: 'TG Payout Cat', slug: 'tg-payout-cat', createdById: admin1Id } })
    await prisma.course.create({
      data: {
        id: courseId,
        title: 'Telegram Payout Alert Course',
        slug: 'telegram-payout-alert-course',
        price: new Prisma.Decimal('1000000'),
        status: 'APPROVED',
        type: 'PAID',
        categoryId: catId,
        authorId: teacherId
      }
    })

    const tokAdmin1 = signToken(admin1Id, 'ADMIN')
    const tokAdmin2 = signToken(admin2Id, 'ADMIN')
    const tokInactiveAdmin = signToken(inactiveAdminId, 'ADMIN')
    const tokTeacher = signToken(teacherId, 'TEACHER')
    const tokStudent = signToken(studentId, 'USER')

    const { bot, sent } = await createMockBotHarness()
    const admin1TgId = 7100001
    const admin2TgId = 7100002
    const inactiveAdminTgId = 7100003

    // -----------------------------------------------------------------
    // 1. ROLE ISOLATION ON /api/admin/telegram/*
    // -----------------------------------------------------------------
    await check('1. Admin REST RBAC: 401 unauth, 403 USER, 403 TEACHER, 403 INACTIVE ADMIN, Cache-Control: no-store', async () => {
      const noAuth = await apiCall(baseUrl, 'GET', '/api/admin/telegram/status')
      assert.equal(noAuth.status, 401)
      assert.equal(noAuth.headers.get('cache-control'), 'no-store')

      const stu = await apiCall(baseUrl, 'POST', '/api/admin/telegram/link-token', { token: tokStudent })
      assert.equal(stu.status, 403)

      const tch = await apiCall(baseUrl, 'POST', '/api/admin/telegram/link-token', { token: tokTeacher })
      assert.equal(tch.status, 403)

      const inact1 = await apiCall(baseUrl, 'POST', '/api/admin/telegram/link-token', { token: tokInactiveAdmin })
      assert.equal(inact1.status, 403)

      const inact2 = await apiCall(baseUrl, 'GET', '/api/admin/telegram/status', { token: tokInactiveAdmin })
      assert.equal(inact2.status, 403)

      const inact3 = await apiCall(baseUrl, 'DELETE', '/api/admin/telegram/unlink', { token: tokInactiveAdmin })
      assert.equal(inact3.status, 403)

      // Unlinked ACTIVE admin DELETE /unlink -> 404
      const unlinkedDel = await apiCall(baseUrl, 'DELETE', '/api/admin/telegram/unlink', { token: tokAdmin1 })
      assert.equal(unlinkedDel.status, 404)
    })

    // -----------------------------------------------------------------
    // 2. ADMIN LINKING FLOW (REST + /start link_<token> + /account + /help + 409)
    // -----------------------------------------------------------------
    await check('2. Admin link-token (201), /start link_<token> binding, /account, /help, /status, & 409 on re-token', async () => {
      const st0 = await apiCall(baseUrl, 'GET', '/api/admin/telegram/status', { token: tokAdmin1 })
      assert.equal(st0.status, 200)
      assert.equal(st0.headers.get('cache-control'), 'no-store')
      assert.equal((st0.json.data as { isLinked: boolean }).isLinked, false)

      const tokRes = await apiCall(baseUrl, 'POST', '/api/admin/telegram/link-token', { token: tokAdmin1 })
      assert.equal(tokRes.status, 201)
      const tokData = tokRes.json.data as { token: string; deepLink: string; expiresAt: string; expiresInMinutes: number }
      assert.equal(tokData.expiresInMinutes, 15)
      assert(tokData.deepLink.includes(`start=link_${tokData.token}`))

      // Consume token via /start link_<token> (with underscore/asterisk in username AND first_name!)
      await sendBotCommand(bot, admin1TgId, `/start link_${tokData.token}`, 'admin1_tg', 'Admin_First*Name')
      const bindReply = sent[sent.length - 1]?.text ?? ''
      assertValidTelegramLegacyMarkdown(bindReply, 'admin /start link_<token>')
      assert(bindReply.includes('Quản trị viên (ADMIN)'), `Expected ADMIN role label in bind reply: ${bindReply}`)
      assert(bindReply.includes('admin\\_super\\_01'), `Expected escaped username in bind reply: ${bindReply}`)
      assert(bindReply.includes('rút tiền'), `Expected payout alert note in bind reply: ${bindReply}`)

      // Plain /start for linked admin
      await sendBotCommand(bot, admin1TgId, '/start', 'admin1_tg', 'Admin_First*Name')
      assertValidTelegramLegacyMarkdown(sent[sent.length - 1]?.text ?? '', 'admin /start')

      // Status now reflects isLinked === true
      const st1 = await apiCall(baseUrl, 'GET', '/api/admin/telegram/status', { token: tokAdmin1 })
      assert.equal(st1.status, 200)
      const st1Data = st1.json.data as { isLinked: boolean; account: { telegramUserId: string } }
      assert.equal(st1Data.isLinked, true)
      assert.equal(st1Data.account.telegramUserId, String(admin1TgId))

      // Re-requesting link token while already linked -> 409 Conflict
      const reTok = await apiCall(baseUrl, 'POST', '/api/admin/telegram/link-token', { token: tokAdmin1 })
      assert.equal(reTok.status, 409)

      // /account shows Admin profile with escaped underscores
      await sendBotCommand(bot, admin1TgId, '/account')
      const accReply = sent[sent.length - 1]?.text ?? ''
      assertValidTelegramLegacyMarkdown(accReply, 'admin /account')
      assert(accReply.includes('QUẢN TRỊ VIÊN ĐÃ LIÊN KẾT'), `Expected admin /account header: ${accReply}`)
      assert(accReply.includes('admin\\_super\\_01'))

      // /help shows Admin guide with balanced Markdown
      await sendBotCommand(bot, admin1TgId, '/help')
      const helpReply = sent[sent.length - 1]?.text ?? ''
      assertValidTelegramLegacyMarkdown(helpReply, 'admin /help')
      assert(helpReply.includes('TMDEMY ADMIN BOT'), `Expected admin /help header: ${helpReply}`)
      assert(helpReply.includes('/admin/commissions'))

      // /status shows Admin linked status with balanced Markdown
      await sendBotCommand(bot, admin1TgId, '/status')
      const statusReply = sent[sent.length - 1]?.text ?? ''
      assertValidTelegramLegacyMarkdown(statusReply, 'admin /status')
      assert(statusReply.includes('Quản trị viên'))
      assert(statusReply.includes('admin\\_super\\_01'))

      // /unlink prompt (without confirm) has balanced Markdown
      await sendBotCommand(bot, admin1TgId, '/unlink')
      assertValidTelegramLegacyMarkdown(sent[sent.length - 1]?.text ?? '', 'admin /unlink prompt')
    })

    // -----------------------------------------------------------------
    // 3. BOT ROLE ISOLATION: LINKED ADMIN BLOCKED FROM /revenue & TEACHER FREE-TEXT AI
    // -----------------------------------------------------------------
    await check('3. Bot role isolation: linked ADMIN blocked from /revenue and teacher natural-language analytics with polite guidance', async () => {
      await sendBotCommand(bot, admin1TgId, '/revenue')
      const revReply = sent[sent.length - 1]?.text ?? ''
      assert(revReply.includes('DÀNH RIÊNG CHO GIẢNG VIÊN'), `Expected teacher-only guard on /revenue: ${revReply}`)
      assert(revReply.includes('rút tiền'))

      await sendBotCommand(bot, admin1TgId, 'Doanh thu tháng này của tôi là bao nhiêu?')
      const aiReply = sent[sent.length - 1]?.text ?? ''
      assert(aiReply.includes('DÀNH CHO GIẢNG VIÊN'), `Expected teacher-only guard on free-text AI: ${aiReply}`)
      assert(aiReply.includes('rút tiền'))
    })

    // -----------------------------------------------------------------
    // 4. LINK SECOND ACTIVE ADMIN + INACTIVE ADMIN & SEED TEACHER AVAILABLE BALANCE
    // -----------------------------------------------------------------
    // Link Admin 2 via REST + /link <token>
    const tokRes2 = await apiCall(baseUrl, 'POST', '/api/admin/telegram/link-token', { token: tokAdmin2 })
    assert.equal(tokRes2.status, 201)
    const token2 = (tokRes2.json.data as { token: string }).token
    await sendBotCommand(bot, admin2TgId, `/link ${token2}`, 'admin2_tg', 'Admin Two')

    // Directly bind inactiveAdminId to verify INACTIVE linked admins NEVER receive payout alerts
    await prisma.telegramAccount.create({
      data: {
        userId: inactiveAdminId,
        telegramUserId: BigInt(inactiveAdminTgId),
        telegramChatId: BigInt(inactiveAdminTgId),
        telegramUsername: 'inactive_admin_tg',
        telegramFirstName: 'Inactive Admin'
      }
    })

    // Create Policy + Enable Commission + Settle 1,000,000 VND SePay Order -> 700,000 VND Teacher Earning -> Release to AVAILABLE
    assert.equal(
      (
        await apiCall(baseUrl, 'POST', '/api/admin/commissions/policies', {
          token: tokAdmin1,
          body: { name: 'Alert Policy 70/30', teacherRateBps: 7000, platformRateBps: 3000, holdingPeriodDays: 7 }
        })
      ).status,
      201
    )
    assert.equal(
      (
        await apiCall(baseUrl, 'POST', '/api/admin/commissions/activation', {
          token: tokAdmin1,
          body: { enabled: true, reason: 'Enable for admin Telegram payout alert test' }
        })
      ).status,
      200
    )

    const co = await createSepayOrderService(studentId, { courseId })
    const rawSepay = {
      id: 9201001,
      gateway: 'MBBank',
      transactionDate: '2026-11-22 13:00:00',
      accountNumber: process.env.SEPAY_BANK_ACCOUNT || '0123456789',
      subAccount: '',
      code: co.order.paymentCode!,
      content: `Thanh toan ${co.order.paymentCode}`,
      transferType: 'in' as const,
      description: 'Admin Telegram alert test',
      transferAmount: 1000000,
      accumulated: 1000000,
      referenceCode: 'FT9201001'
    }
    await processSepayPayment(
      authenticateSepayApiKeyPayment(
        Buffer.from(JSON.stringify(rawSepay), 'utf8'),
        `Apikey ${process.env.SEPAY_API_KEY || 'test-sepay-api-key-admin-tg'}`
      )
    )
    const earning = await prisma.teacherEarning.findUniqueOrThrow({ where: { orderId: co.order.id } })
    await prisma.$executeRawUnsafe(`ALTER TABLE "teacher_earnings" DISABLE TRIGGER trg_teacher_earnings_protect_snapshot`)
    try {
      await prisma.$executeRaw`
        UPDATE "teacher_earnings"
           SET available_at = recognized_at + INTERVAL '1 millisecond'
         WHERE id = ${earning.id}::uuid
      `
    } finally {
      await prisma.$executeRawUnsafe(`ALTER TABLE "teacher_earnings" ENABLE TRIGGER trg_teacher_earnings_protect_snapshot`)
    }
    const relRes = await releaseTeacherEarningService(earning.id)
    assert.equal(relRes.status, 'RELEASED')

    // -----------------------------------------------------------------
    // 5. E2E REAL-TIME PAYOUT ALERT VIA POST /api/teacher/payouts
    // -----------------------------------------------------------------
    await check('4. E2E real-time payout alert: linked ACTIVE admins receive formatted alert with masked bank account; unlinked & INACTIVE admins receive nothing', async () => {
      assert.equal(maskBankAccountNumber('0123456789'), '****6789')
      assert.equal(formatWholeVndForTelegram('250000'), '250.000 VND')

      const deliveredAlerts: Array<{ chatId: string; text: string; parseMode: string }> = []
      setTelegramPayoutNotificationSenderForTest(async (chatId, text, opts) => {
        deliveredAlerts.push({ chatId, text, parseMode: opts.parse_mode })
      })

      try {
        const res = await apiCall(baseUrl, 'POST', '/api/teacher/payouts', {
          token: tokTeacher,
          body: {
            amount: '250000',
            bankName: 'Vietcombank',
            bankAccountNumber: '0123456789',
            bankAccountHolder: 'NGUYEN VAN ALPHA',
            teacherNote: 'Rut tien dot 1_test'
          }
        })
        assert.equal(res.status, 201)
        const payout = (res.json.data as { payout: { code: string } }).payout

        await waitForCondition(() => deliveredAlerts.length === 2)

        const chatIds = new Set(deliveredAlerts.map((a) => a.chatId))
        assert.equal(chatIds.size, 2)
        assert(chatIds.has(String(admin1TgId)), 'Active Admin 1 must receive alert')
        assert(chatIds.has(String(admin2TgId)), 'Active Admin 2 must receive alert')
        assert(!chatIds.has(String(inactiveAdminTgId)), 'INACTIVE Admin must NOT receive alert')

        const msg = deliveredAlerts[0].text
        assert.equal(deliveredAlerts[0].parseMode, 'Markdown')
        assertValidTelegramLegacyMarkdown(msg, 'payout alert markdown')
        assert(msg.includes('YÊU CẦU RÚT TIỀN MỚI TỪ GIẢNG VIÊN'))
        assert(msg.includes(payout.code), `Alert must contain payout code ${payout.code}`)
        assert(msg.includes('250.000 VND'), `Alert must contain formatted VND amount: ${msg}`)
        assert(msg.includes('****6789'), `Alert must contain masked bank account: ${msg}`)
        assert(!msg.includes('0123456789'), 'Alert must NEVER expose full unmasked bank account number!')
        assert(msg.includes('NGUYEN VAN ALPHA'))
        assert(msg.includes('/admin/commissions'))
        // Markdown special chars in username/note escaped cleanly
        assert(msg.includes('teacher\\_test\\_user\\*1'), `Username markdown must be escaped: ${msg}`)
        assert(msg.includes('Rut tien dot 1\\_test'), `Note markdown must be escaped: ${msg}`)
      } finally {
        setTelegramPayoutNotificationSenderForTest(null)
      }
    })

    // -----------------------------------------------------------------
    // 6. FAIL-OPEN RESILIENCE & PER-ADMIN ISOLATION
    // -----------------------------------------------------------------
    await check('5. Fail-open resilience: Telegram sendMessage failure never fails payout (201) or blocks other admins; wallet & reconciliation remain CONSISTENT', async () => {
      const succeededChats: string[] = []
      let attempts = 0

      // Case A: Admin 1 fails with Telegram 403 blocked-by-user, Admin 2 still receives!
      setTelegramPayoutNotificationSenderForTest(async (chatId) => {
        attempts++
        if (chatId === String(admin1TgId)) {
          throw new Error('403: Forbidden: bot was blocked by the user')
        }
        succeededChats.push(chatId)
      })

      try {
        const res = await apiCall(baseUrl, 'POST', '/api/teacher/payouts', {
          token: tokTeacher,
          body: {
            amount: '150000',
            bankName: 'MBBank',
            bankAccountNumber: '9988776655',
            bankAccountHolder: 'NGUYEN VAN ALPHA'
          }
        })
        assert.equal(res.status, 201)
        await waitForCondition(() => attempts === 2)
        assert.deepEqual(succeededChats, [String(admin2TgId)])

        // Case B: Total Telegram outage (ALL sends reject) -> requestTeacherPayoutService STILL commits cleanly!
        let totalFailCalls = 0
        setTelegramPayoutNotificationSenderForTest(async () => {
          totalFailCalls++
          throw new Error('ECONNREFUSED telegram api unreachable')
        })

        const payout3 = await requestTeacherPayoutService({
          teacherId,
          amount: 100000n,
          bankName: 'ACB',
          bankAccountNumber: '5544332211',
          bankAccountHolder: 'NGUYEN VAN ALPHA'
        })
        assert.equal(payout3.status, 'REQUESTED')
        assert.equal(payout3.amount, '100000')
        await waitForCondition(() => totalFailCalls === 2)

        // Wallet & Reconciliation remain 100% consistent (700k avail -> 500k reserved, 200k avail)
        const wallet = await getTeacherWalletBalanceService(teacherId)
        assert.equal(wallet.availableBalance, '200000')
        assert.equal(wallet.reservedBalance, '500000')
        assert.equal(wallet.paidOutBalance, '0')
        const recon = await runCommissionReconciliationService()
        assert.equal(recon.status, 'CONSISTENT')
        assert.equal(recon.completeness.anomaliesTotal, 0)
      } finally {
        setTelegramPayoutNotificationSenderForTest(null)
      }
    })

    // -----------------------------------------------------------------
    // 7. ADMIN UNLINK (DELETE /api/admin/telegram/unlink -> 200, then 404)
    // -----------------------------------------------------------------
    await check('6. Admin unlink via DELETE /api/admin/telegram/unlink (200) stops future alerts and returns 404 on repeat', async () => {
      const del1 = await apiCall(baseUrl, 'DELETE', '/api/admin/telegram/unlink', { token: tokAdmin1 })
      assert.equal(del1.status, 200)
      assert.equal(del1.headers.get('cache-control'), 'no-store')

      const stAfter = await apiCall(baseUrl, 'GET', '/api/admin/telegram/status', { token: tokAdmin1 })
      assert.equal((stAfter.json.data as { isLinked: boolean }).isLinked, false)

      const del2 = await apiCall(baseUrl, 'DELETE', '/api/admin/telegram/unlink', { token: tokAdmin1 })
      assert.equal(del2.status, 404)
    })

    console.log('\n====================================================================')
    console.log('ADMIN TELEGRAM LINKING & PAYOUT ALERTS TEST SUMMARY')
    console.log(`  TOTAL PASSED: ${passed}`)
    console.log(`  TOTAL FAILED: ${failed}`)
    console.log('====================================================================')
    assert.equal(failed, 0)
  } finally {
    setTelegramPayoutNotificationSenderForTest(null)
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await prisma.$disconnect()
  }
}

async function runIsolatedOrchestrator(includeTgRegressions: boolean): Promise<void> {
  assert(process.env.DATABASE_URL, 'DATABASE_URL is required')
  const baseUrl = new URL(process.env.DATABASE_URL)
  const dbName = `tmdemy_admin_tg_test_${randomBytes(6).toString('hex')}`
  const tempUrl = new URL(baseUrl.toString())
  tempUrl.pathname = `/${dbName}`

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: tempUrl.toString(),
    NODE_ENV: 'test',
    JWT_SECRECT_ACCESS_TOKEN: process.env.JWT_SECRECT_ACCESS_TOKEN || 'admin-tg-test-jwt-secret',
    SEPAY_API_KEY: process.env.SEPAY_API_KEY || 'test-sepay-api-key-admin-tg',
    SEPAY_BANK_BIN: process.env.SEPAY_BANK_BIN || '970422',
    SEPAY_BANK_ACCOUNT: process.env.SEPAY_BANK_ACCOUNT || '0123456789',
    SEPAY_BANK_ACCOUNT_NAME: process.env.SEPAY_BANK_ACCOUNT_NAME || 'TMDEMY ADMIN TG TEST',
    SEPAY_PAYMENT_CODE_PREFIX: process.env.SEPAY_PAYMENT_CODE_PREFIX || 'DH',
    SEPAY_PAYMENT_EXPIRY_MINUTES: process.env.SEPAY_PAYMENT_EXPIRY_MINUTES || '30'
  }

  await prisma.$executeRawUnsafe(`CREATE DATABASE "${dbName}"`)
  try {
    execSync('npx.cmd --no-install prisma migrate deploy', {
      cwd: process.cwd(),
      env,
      stdio: 'inherit'
    })
    execSync('npx.cmd --no-install tsx scripts/test_admin_telegram_payout_alerts.ts --worker', {
      cwd: process.cwd(),
      env,
      stdio: 'inherit'
    })
    if (includeTgRegressions) {
      console.log('\n=== Running TG-01 Telegram Foundation Suite (Isolated DB) ===')
      execSync('npx.cmd --no-install tsx scripts/test_tg01_telegram_suite.ts', {
        cwd: process.cwd(),
        env,
        stdio: 'inherit'
      })
      console.log('\n=== Running TG-02A Teacher Linking Suite (Isolated DB) ===')
      execSync('npx.cmd --no-install tsx scripts/test_tg02a_linking_suite.ts', {
        cwd: process.cwd(),
        env,
        stdio: 'inherit'
      })
    }
  } finally {
    await prisma
      .$executeRawUnsafe(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${dbName}' AND pid <> pg_backend_pid()`
      )
      .catch(() => {})
    await prisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${dbName}"`).catch(() => {})
    await prisma.$disconnect()
  }
}

async function main(): Promise<void> {
  if (process.argv.includes('--worker')) {
    await runWorkerSuite()
  } else {
    await runIsolatedOrchestrator(process.argv.includes('--with-tg-regressions'))
  }
}

main().catch((err) => {
  console.error('Admin Telegram payout alerts suite FAILED:', err)
  process.exitCode = 1
})
