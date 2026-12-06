import 'dotenv/config'
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import crypto from 'node:crypto'
import http from 'node:http'
import zlib from 'node:zlib'
import { PrismaClient } from '@prisma/client'
import {
  generateQRCodeData,
  generateQRCodePNGDataURL,
  gfMultiply
} from '~/utils/qrCode'

/**
 * TMDEMY — PORTFOLIO-01 ISOLATED SECURITY & CERTIFICATE FOUNDATION TEST SUITE
 *
 * Self-orchestrating isolated test runner:
 * - Creates ephemeral PostgreSQL DB `tmdemy_portfolio_p1_test_<hex>`, applies existing migrations
 *   (`prisma migrate deploy`), runs all HTTP + DB + QR ECC assertions in `--worker` mode,
 *   and drops the ephemeral DB in `finally`.
 * - NEVER mutates local `tmdemy` database.
 */

const isWorker = process.argv.includes('--worker')

// ==========================================
// INDEPENDENT ISO/IEC 18004 QR PNG DECODER & RS SYNDROME VERIFIER
// ==========================================

const ALPHANUMERIC_TABLE = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:'

const DECODER_ALIGNMENT: Record<number, readonly number[]> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50]
}

interface DecoderBlockSpec {
  ecPerBlock: number
  groups: ReadonlyArray<{ count: number; data: number }>
}

const DECODER_BLOCKS_M: Record<number, DecoderBlockSpec> = {
  1: { ecPerBlock: 10, groups: [{ count: 1, data: 16 }] },
  2: { ecPerBlock: 16, groups: [{ count: 1, data: 28 }] },
  3: { ecPerBlock: 26, groups: [{ count: 1, data: 44 }] },
  4: { ecPerBlock: 18, groups: [{ count: 2, data: 32 }] },
  5: { ecPerBlock: 24, groups: [{ count: 2, data: 43 }] },
  6: { ecPerBlock: 16, groups: [{ count: 4, data: 27 }] },
  7: { ecPerBlock: 18, groups: [{ count: 4, data: 31 }] },
  8: { ecPerBlock: 22, groups: [{ count: 2, data: 38 }, { count: 2, data: 39 }] },
  9: { ecPerBlock: 22, groups: [{ count: 3, data: 36 }, { count: 2, data: 37 }] },
  10: { ecPerBlock: 26, groups: [{ count: 4, data: 43 }, { count: 1, data: 44 }] }
}

const GF_EXP_DEC = new Uint8Array(512)
;(function initExp() {
  let v = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP_DEC[i] = v
    v <<= 1
    if (v & 0x100) v ^= 0x11d
  }
  for (let i = 255; i < 512; i++) GF_EXP_DEC[i] = GF_EXP_DEC[i - 255]
})()

function decodePngToQrMatrix(dataUrl: string, scale: number, margin: number): boolean[][] {
  assert(dataUrl.startsWith('data:image/png;base64,'), 'QR output must be a PNG data URL')
  const buf = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64')
  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  assert(buf.subarray(0, 8).equals(pngSig), 'Invalid PNG file signature')

  let offset = 8
  let width = 0
  let height = 0
  const idatChunks: Buffer[] = []

  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset)
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii')
    const data = buf.subarray(offset + 8, offset + 8 + len)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      assert.equal(data[8], 8, 'PNG bit depth must be 8')
      assert.equal(data[9], 2, 'PNG color type must be RGB (2)')
    } else if (type === 'IDAT') {
      idatChunks.push(data)
    } else if (type === 'IEND') {
      break
    }
    offset += 12 + len
  }

  assert.equal(width, height, 'QR PNG must be square')
  const raw = zlib.inflateSync(Buffer.concat(idatChunks))
  const rowStride = 1 + width * 3
  assert.equal(raw.length, rowStride * height, 'Decompressed PNG scanline length mismatch')

  const isPixelDark = (x: number, y: number): boolean => {
    const idx = y * rowStride + 1 + x * 3
    const lum = (raw[idx] + raw[idx + 1] + raw[idx + 2]) / 3
    return lum < 128
  }

  const totalModules = width / scale
  assert(Number.isInteger(totalModules), 'PNG width must be exact multiple of module scale')
  const qrSize = totalModules - margin * 2
  assert(qrSize >= 21 && (qrSize - 17) % 4 === 0, `Invalid QR module size ${qrSize}`)

  // Verify 4-module quiet zone around all 4 edges is completely light
  for (let mr = 0; mr < totalModules; mr++) {
    for (let mc = 0; mc < totalModules; mc++) {
      const inQuietZone = mr < margin || mr >= margin + qrSize || mc < margin || mc >= margin + qrSize
      if (inQuietZone) {
        const px = mc * scale + Math.floor(scale / 2)
        const py = mr * scale + Math.floor(scale / 2)
        assert.equal(isPixelDark(px, py), false, `Quiet zone pixel at (${mr},${mc}) must be light`)
      }
    }
  }

  const matrix: boolean[][] = []
  for (let r = 0; r < qrSize; r++) {
    const row: boolean[] = []
    for (let c = 0; c < qrSize; c++) {
      const px = (c + margin) * scale + Math.floor(scale / 2)
      const py = (r + margin) * scale + Math.floor(scale / 2)
      row.push(isPixelDark(px, py))
    }
    matrix.push(row)
  }

  return matrix
}

function buildFunctionMask(version: number): boolean[][] {
  const size = version * 4 + 17
  const fn: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))
  for (let i = 0; i < size; i++) {
    fn[6][i] = true
    fn[i][6] = true
  }
  const markBox = (r0: number, c0: number, h: number, w: number) => {
    for (let r = Math.max(0, r0); r < Math.min(size, r0 + h); r++) {
      for (let c = Math.max(0, c0); c < Math.min(size, c0 + w); c++) {
        fn[r][c] = true
      }
    }
  }
  markBox(0, 0, 9, 9) // Top-left finder + separator + format
  markBox(0, size - 8, 9, 8) // Top-right finder + separator + format
  markBox(size - 8, 0, 8, 9) // Bottom-left finder + separator + format + dark module

  const coords = DECODER_ALIGNMENT[version]
  for (let i = 0; i < coords.length; i++) {
    for (let j = 0; j < coords.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === coords.length - 1) || (i === coords.length - 1 && j === 0)) {
        continue
      }
      markBox(coords[i] - 2, coords[j] - 2, 5, 5)
    }
  }

  if (version >= 7) {
    markBox(0, size - 11, 6, 3)
    markBox(size - 11, 0, 3, 6)
  }
  return fn
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0
    case 1: return r % 2 === 0
    case 2: return c % 3 === 0
    case 3: return (r + c) % 3 === 0
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
    default: return false
  }
}

function verifyAndDecodeQrMatrix(matrix: boolean[][]): {
  version: number
  ecIndicator: number
  maskPattern: number
  decodedText: string
} {
  const size = matrix.length
  const version = (size - 17) / 4
  assert(Number.isInteger(version) && version >= 1 && version <= 10, `Unsupported version ${version}`)

  // 1. Verify finder patterns & dark module & timing patterns
  const assertFinder = (top: number, left: number) => {
    for (let dr = 0; dr < 7; dr++) {
      for (let dc = 0; dc < 7; dc++) {
        const expected =
          dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
        assert.equal(matrix[top + dr][left + dc], expected, `Finder mismatch at (${top + dr},${left + dc})`)
      }
    }
  }
  assertFinder(0, 0)
  assertFinder(0, size - 7)
  assertFinder(size - 7, 0)
  assert.equal(matrix[size - 8][8], true, 'ISO/IEC 18004 dark module must be true')
  for (let i = 8; i < size - 8; i++) {
    assert.equal(matrix[6][i], i % 2 === 0, `Horizontal timing mismatch at col ${i}`)
    assert.equal(matrix[i][6], i % 2 === 0, `Vertical timing mismatch at row ${i}`)
  }

  // 2. Read both Format Information copies & verify BCH(15,5)
  let fmt1 = 0
  for (let i = 0; i <= 5; i++) if (matrix[i][8]) fmt1 |= 1 << i
  if (matrix[7][8]) fmt1 |= 1 << 6
  if (matrix[8][8]) fmt1 |= 1 << 7
  if (matrix[8][7]) fmt1 |= 1 << 8
  for (let i = 9; i < 15; i++) if (matrix[8][14 - i]) fmt1 |= 1 << i

  let fmt2 = 0
  for (let i = 0; i < 8; i++) if (matrix[8][size - 1 - i]) fmt2 |= 1 << i
  for (let i = 8; i < 15; i++) if (matrix[size - 15 + i][8]) fmt2 |= 1 << i

  assert.equal(fmt1, fmt2, 'Format information copies 1 and 2 must be identical')
  const unmaskedFmt = fmt1 ^ 0x5412
  // Check BCH(15,5) syndrome == 0
  let rem = unmaskedFmt
  for (let i = 4; i >= 0; i--) {
    if ((rem >>> (i + 10)) & 1) rem ^= 0x537 << i
  }
  assert.equal(rem, 0, 'Format information BCH(15,5) remainder must be 0')

  const ecIndicator = (unmaskedFmt >>> 13) & 0b11
  const maskPattern = (unmaskedFmt >>> 10) & 0b111
  assert.equal(ecIndicator, 0b00, 'Expected Error Correction Level M (indicator 00)')

  // 3. For V7..V10, verify both 18-bit Version Information copies & BCH(18,6)
  if (version >= 7) {
    let ver1 = 0
    let ver2 = 0
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      if (matrix[b][a]) ver1 |= 1 << i
      if (matrix[a][b]) ver2 |= 1 << i
    }
    assert.equal(ver1, ver2, 'Version information copies must match')
    assert.equal(ver1 >>> 12, version, 'Decoded version info header must match matrix version')
    let vRem = ver1
    for (let i = 5; i >= 0; i--) {
      if ((vRem >>> (i + 12)) & 1) vRem ^= 0x1f25 << i
    }
    assert.equal(vRem, 0, 'Version information BCH(18,6) remainder must be 0')
  }

  // 4. Unmask and extract raw interleaved codeword stream
  const fnMask = buildFunctionMask(version)
  const rawBits: number[] = []
  let upward = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step
      for (let j = 0; j < 2; j++) {
        const c = right - j
        if (!fnMask[r][c]) {
          const val = matrix[r][c] !== maskBit(maskPattern, r, c)
          rawBits.push(val ? 1 : 0)
        }
      }
    }
    upward = !upward
  }

  const spec = DECODER_BLOCKS_M[version]
  const blockDataLens: number[] = []
  for (const g of spec.groups) {
    for (let i = 0; i < g.count; i++) blockDataLens.push(g.data)
  }
  const totalCodewords = blockDataLens.reduce((s, d) => s + d + spec.ecPerBlock, 0)
  const codewords: number[] = []
  for (let i = 0; i < totalCodewords; i++) {
    let byte = 0
    for (let b = 0; b < 8; b++) {
      byte = (byte << 1) | rawBits[i * 8 + b]
    }
    codewords.push(byte)
  }

  // 5. Deinterleave into RS blocks & evaluate GF(256) Reed-Solomon syndromes S_0..S_{ec-1} == 0
  const dataBlocks: number[][] = blockDataLens.map(() => [])
  const ecBlocks: number[][] = blockDataLens.map(() => [])
  const maxDataLen = Math.max(...blockDataLens)
  let ptr = 0
  for (let i = 0; i < maxDataLen; i++) {
    for (let b = 0; b < blockDataLens.length; b++) {
      if (i < blockDataLens[b]) dataBlocks[b].push(codewords[ptr++])
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < blockDataLens.length; b++) {
      ecBlocks[b].push(codewords[ptr++])
    }
  }

  for (let b = 0; b < dataBlocks.length; b++) {
    const fullBlock = [...dataBlocks[b], ...ecBlocks[b]]
    for (let s = 0; s < spec.ecPerBlock; s++) {
      const alpha = GF_EXP_DEC[s]
      let evalVal = 0
      for (const coeff of fullBlock) {
        evalVal = gfMultiply(evalVal, alpha) ^ coeff
      }
      assert.equal(evalVal, 0, `RS syndrome S_${s} failed on block ${b} (version ${version})`)
    }
  }

  // 6. Decode bit stream back into text
  const dataStreamBits: number[] = []
  for (const block of dataBlocks) {
    for (const byte of block) {
      for (let bit = 7; bit >= 0; bit--) dataStreamBits.push((byte >>> bit) & 1)
    }
  }

  let cursor = 0
  const readBits = (n: number): number => {
    let v = 0
    for (let i = 0; i < n; i++) v = (v << 1) | dataStreamBits[cursor++]
    return v
  }

  const mode = readBits(4)
  let decodedText = ''

  if (mode === 0b0010) {
    const count = readBits(version <= 9 ? 9 : 11)
    let remaining = count
    while (remaining >= 2) {
      const pair = readBits(11)
      decodedText += ALPHANUMERIC_TABLE[Math.floor(pair / 45)] + ALPHANUMERIC_TABLE[pair % 45]
      remaining -= 2
    }
    if (remaining === 1) {
      decodedText += ALPHANUMERIC_TABLE[readBits(6)]
    }
  } else if (mode === 0b0100) {
    const count = readBits(version <= 9 ? 8 : 16)
    const bytes = Buffer.alloc(count)
    for (let i = 0; i < count; i++) bytes[i] = readBits(8)
    decodedText = bytes.toString('utf8')
  } else {
    throw new Error(`Unexpected QR mode indicator: ${mode}`)
  }

  return { version, ecIndicator, maskPattern, decodedText }
}

// ==========================================
// HTTP HELPER
// ==========================================

function requestJson(
  baseUrl: string,
  method: string,
  reqPath: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: any }> {
  return new Promise((resolve, reject) => {
    const url = new URL(reqPath, baseUrl)
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        headers
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let parsed: any = text
          try {
            parsed = JSON.parse(text)
          } catch {
            // Keep raw text
          }
          resolve({ status: res.statusCode || 0, headers: res.headers, body: parsed })
        })
      }
    )
    req.on('error', reject)
    req.end()
  })
}

// ==========================================
// WORKER SUITE (RUNS STRICTLY ON ISOLATED EPHEMERAL DB)
// ==========================================

async function runWorkerSuite(): Promise<void> {
  assert(process.env.DATABASE_URL, 'DATABASE_URL must be set')
  const dbName = new URL(process.env.DATABASE_URL).pathname.replace(/^\//, '')
  assert(
    dbName.startsWith('tmdemy_portfolio_p1_test_'),
    `SAFETY ABORT: Refusing to mutate non-ephemeral DB "${dbName}"`
  )

  const [{ prisma }, { createApp }, { generateAccessToken }, certService, { generateCertificatePDF }, { publicCertificateVerifyRateLimiterStore }] =
    await Promise.all([
      import('~/config/prisma'),
      import('~/app'),
      import('~/middlewares/generateToken'),
      import('~/services/certificate.service'),
      import('~/utils/pdfGenerator'),
      import('~/middlewares/publicRateLimit.middleware')
    ])

  const app = createApp()
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  const address = server.address() as { port: number }
  const baseUrl = `http://127.0.0.1:${address.port}`

  let passed = 0
  let failed = 0
  const check = async (name: string, fn: () => Promise<void> | void) => {
    try {
      await fn()
      passed++
      console.log(`PASS [${name}]`)
    } catch (err) {
      failed++
      console.error(`FAIL [${name}]:`, err)
      throw err
    }
  }

  try {
    console.log(`=== PORTFOLIO-01 ISOLATED SECURITY SUITE (DB: ${dbName}) ===`)

    // Seed isolated users, category, courses, lessons, quizzes, enrollments
    const adminUser = await prisma.user.create({
      data: {
        username: 'PortfolioAdmin',
        email: 'admin.secret@tmdemy.test',
        password: 'hashed_admin_password',
        role: 'ADMIN',
        status: 'ACTIVE',
        isVerified: true,
        phone: '0900111222'
      }
    })

    const teacherUser = await prisma.user.create({
      data: {
        username: 'TeacherSecure',
        email: 'teacher.private@tmdemy.test',
        password: 'hashed_teacher_password',
        role: 'TEACHER',
        status: 'ACTIVE',
        isVerified: true,
        phone: '0988777666',
        bio: 'Senior Systems Instructor',
        socialGithub: 'https://github.com/teacher-secure'
      }
    })

    const studentUser = await prisma.user.create({
      data: {
        username: 'Thai Minh',
        email: 'thaiminh.private@tmdemy.test',
        password: 'hashed_student_password',
        role: 'USER',
        status: 'ACTIVE',
        isVerified: true,
        phone: '0912345678',
        bio: 'Full-stack TypeScript engineer',
        socialGithub: 'https://github.com/thaiminh',
        xpTotal: 1450,
        currentStreak: 12,
        longestStreak: 25
      }
    })

    const category = await prisma.category.create({
      data: {
        name: 'Backend Security',
        slug: 'backend-security'
      }
    })

    const course1 = await prisma.course.create({
      data: {
        title: 'Production Security & TypeScript Architecture',
        slug: 'production-security-ts-architecture',
        image: 'https://res.cloudinary.com/demo/image/upload/course-sec.png',
        level: 'ADVANCED',
        techniques: ['TypeScript', 'PostgreSQL', 'ISO/IEC 18004'],
        categoryId: category.id,
        authorId: teacherUser.id,
        status: 'APPROVED',
        price: 0
      }
    })

    const course2 = await prisma.course.create({
      data: {
        title: 'Legacy Course Compatibility Check',
        slug: 'legacy-course-compat',
        image: 'https://res.cloudinary.com/demo/image/upload/course-legacy.png',
        level: 'INTERMEDIATE',
        techniques: ['Node.js'],
        categoryId: category.id,
        authorId: teacherUser.id,
        status: 'APPROVED',
        price: 0
      }
    })

    const chapter1 = await prisma.chapter.create({
      data: { title: 'Module 1', courseId: course1.id, order: 1 }
    })
    const lesson1 = await prisma.lesson.create({
      data: {
        title: 'Lesson 1',
        slug: 'lesson-1',
        chapterId: chapter1.id,
        courseId: course1.id,
        authorId: teacherUser.id,
        order: 1
      }
    })
    const quiz1 = await prisma.quiz.create({
      data: {
        title: 'Security Quiz 1',
        lessonId: lesson1.id,
        courseId: course1.id,
        createdById: teacherUser.id,
        duration: 15,
        passingGrade: 70
      }
    })
    await prisma.enrollment.create({
      data: { userId: studentUser.id, courseId: course1.id, progress: 100, status: 'COMPLETED' }
    })
    await prisma.quizSubmission.create({
      data: { quizId: quiz1.id, userId: studentUser.id, score: 10, totalPoints: 10, percentage: 100 }
    })

    // --------------------------------------------------
    // 1. PRT-01: Public Profile & Teacher List PII Redaction
    // --------------------------------------------------
    await check('PRT-01 Public Profile & Teacher Directory leak ZERO email/phone/status PII', async () => {
      const profileRes = await requestJson(baseUrl, 'GET', `/api/users/profile/${studentUser.id}`)
      assert.equal(profileRes.status, 200)
      assert.equal(profileRes.body.success, true)
      const p = profileRes.body.data
      assert.equal(p.username, 'Thai Minh')
      assert.equal(p.xpTotal, 1450)
      assert.equal(p.currentStreak, 12)
      assert.equal(p.longestStreak, 25)
      assert.equal(p.bio, 'Full-stack TypeScript engineer')
      assert.equal(p.role, 'user')
      // Strictly forbidden PII / internal fields
      assert.equal(p.email, undefined, 'Public profile MUST NOT expose email')
      assert.equal(p.phone, undefined, 'Public profile MUST NOT expose phone')
      assert.equal(p.status, undefined, 'Public profile MUST NOT expose status')
      assert.equal(p.isVerified, undefined, 'Public profile MUST NOT expose isVerified')
      assert.equal(p.password, undefined, 'Public profile MUST NOT expose password')
      assert.equal(p.refreshToken, undefined, 'Public profile MUST NOT expose refreshToken')

      const teachersRes = await requestJson(baseUrl, 'GET', '/api/users/teachers?page=1&limit=10')
      assert.equal(teachersRes.status, 200)
      assert.equal(teachersRes.body.success, true)
      assert.equal(teachersRes.body.data.teachers.length, 1)
      const t = teachersRes.body.data.teachers[0]
      assert.equal(t.username, 'TeacherSecure')
      assert.equal(t.phone, undefined, 'Public teacher list MUST NOT expose phone')
      assert.equal(t.email, undefined, 'Public teacher list MUST NOT expose email')

      // Public teacher search must NOT match private email address
      const emailProbeRes = await requestJson(
        baseUrl,
        'GET',
        `/api/users/teachers?search=${encodeURIComponent('teacher.private@tmdemy.test')}`
      )
      assert.equal(emailProbeRes.status, 200)
      assert.equal(emailProbeRes.body.data.teachers.length, 0, 'Teacher search must not allow email enumeration')

      // Regression guard: Admin endpoint still receives full detail with valid Admin JWT
      const adminToken = generateAccessToken({ userId: adminUser.id, role: 'admin' })
      const adminDetailRes = await requestJson(baseUrl, 'GET', `/api/admin/users/${studentUser.id}`, {
        Authorization: `Bearer ${adminToken}`
      })
      assert.equal(adminDetailRes.status, 200)
      assert.equal(adminDetailRes.body.data.email, 'thaiminh.private@tmdemy.test')
      assert.equal(adminDetailRes.body.data.phone, '0912345678')
    })

    // --------------------------------------------------
    // 2. PRT-03: ISO/IEC 18004 QR Generator + RS ECC + PNG Round-Trip Decode
    // --------------------------------------------------
    await check('PRT-03 ISO/IEC 18004 QR ECC Level M generates valid PNG & decodes cleanly across V1–V10', async () => {
      const payloads = [
        // Alphanumeric mode (compact)
        'TMDEMY-CERT-2026-F865686A',
        // Canonical verification URL with 96-bit code (Byte mode)
        'https://tmdemy.edu.vn/verify/TMDEMY-CERT-2026-A1B2C3D4E5F60718293A4B5C',
        // Version 7+ URL (verifies 18-bit BCH(18,6) version info blocks)
        'https://tmdemy.edu.vn/verify/TMDEMY-CERT-2026-A1B2C3D4E5F60718293A4B5C?utm_source=pdf&ref=academy_credential_2026_verified',
        // Version 10 payload (verifies 16-bit byte count indicator for V10)
        'https://tmdemy.edu.vn/verify/TMDEMY-CERT-2026-A1B2C3D4E5F60718293A4B5C?audit=' + 'x'.repeat(115)
      ]

      for (const payload of payloads) {
        const encoded = generateQRCodeData(payload)
        assert.equal(encoded.ecLevel, 'M')
        assert(encoded.ecCodewords.length > 0, 'Must emit non-empty Reed-Solomon ECC codewords')
        const pngDataUrl = generateQRCodePNGDataURL(payload, { scale: 4, margin: 4 })
        const matrixFromPng = decodePngToQrMatrix(pngDataUrl, 4, 4)
        assert.equal(matrixFromPng.length, encoded.size)

        const decoded = verifyAndDecodeQrMatrix(matrixFromPng)
        assert.equal(decoded.version, encoded.version)
        assert.equal(decoded.maskPattern, encoded.maskPattern)
        assert.equal(decoded.decodedText, payload, `Decoded QR text mismatch for version ${encoded.version}`)
      }

      // Verify PDFKit integration with generateQRCodePNGDataURL does not throw
      const pdfUrl = await generateCertificatePDF({
        userId: studentUser.id,
        courseId: course1.id,
        grade: 100,
        studentName: 'Thai Minh',
        courseTitle: course1.title,
        instructorName: teacherUser.username,
        certificateCode: 'TMDEMY-CERT-2026-A1B2C3D4E5F60718293A4B5C',
        verificationUrl: 'http://localhost:3000/verify/TMDEMY-CERT-2026-A1B2C3D4E5F60718293A4B5C'
      })
      assert(pdfUrl.includes('certificates/certificate_'), 'PDF generation with QR PNG must succeed')
    })

    // --------------------------------------------------
    // 3. PRT-09: >= 96-bit Certificate Code Entropy, P2002 Retry & Legacy Preservation
    // --------------------------------------------------
    let issuedCode = ''
    await check('PRT-09 New certificates use >= 96-bit (24-hex) codes, retry code P2002, and preserve legacy codes', async () => {
      const seen = new Set<string>()
      for (let i = 0; i < 100; i++) {
        const c = certService.generateCertificateCode(2026)
        assert.match(c, /^TMDEMY-CERT-2026-[0-9A-F]{24}$/, `Code must have 24 hex chars (96-bit): ${c}`)
        assert(c.length === 41 && c.length <= 50, `Code length must be 41 <= VarChar(50), got ${c.length}`)
        seen.add(c)
      }
      assert.equal(seen.size, 100, 'All 100 generated 96-bit codes must be unique')

      // Issue real certificate for studentUser + course1
      const issueRes = await certService.issueCertificateService(studentUser.id, course1.id)
      assert.equal(issueRes.success, true)
      issuedCode = issueRes.data.code
      assert.match(issuedCode, /^TMDEMY-CERT-\d{4}-[0-9A-F]{24}$/)

      // Duplicate (userId, courseId) MUST still reject with 400
      const dupRes = await certService.issueCertificateService(studentUser.id, course1.id)
      assert.equal(dupRes.success, false)
      assert.equal(dupRes.statusCode, 400)
      assert(dupRes.message.includes('already have a certificate'))

      // Seed legacy 8-hex-char certificate for course2 directly (untouched historical record)
      const legacyCode = 'TMDEMY-CERT-2026-F865686A'
      await prisma.certificate.create({
        data: {
          userId: studentUser.id,
          courseId: course2.id,
          code: legacyCode,
          grade: 94.5,
          certificateUrl: 'https://res.cloudinary.com/demo/raw/upload/certificates/certificate_legacy.pdf',
          issuedAt: new Date('2026-03-01T11:00:00.000Z')
        }
      })

      // Test P2002 code collision retry: create a third course + mock randomBytes to collide on attempt 1
      const course3 = await prisma.course.create({
        data: {
          title: 'Collision Retry Test Course',
          slug: 'collision-retry-test-course',
          level: 'BEGINNER',
          authorId: teacherUser.id,
          categoryId: category.id,
          status: 'APPROVED',
          price: 0
        }
      })
      const ch3 = await prisma.chapter.create({ data: { title: 'Ch1', courseId: course3.id, order: 1 } })
      const l3 = await prisma.lesson.create({
        data: { title: 'L1', slug: 'l1', chapterId: ch3.id, courseId: course3.id, authorId: teacherUser.id, order: 1 }
      })
      const q3 = await prisma.quiz.create({
        data: { title: 'Q1', lessonId: l3.id, courseId: course3.id, createdById: teacherUser.id, duration: 10, passingGrade: 50 }
      })
      await prisma.enrollment.create({
        data: { userId: studentUser.id, courseId: course3.id, progress: 100, status: 'COMPLETED' }
      })
      await prisma.quizSubmission.create({
        data: { quizId: q3.id, userId: studentUser.id, score: 10, totalPoints: 10, percentage: 100 }
      })

      const collidedHex = issuedCode.split('-').pop()!
      const origRandomBytes = crypto.randomBytes
      let callCount = 0
      ;(crypto as any).randomBytes = (size: number) => {
        if (size === 12) {
          callCount++
          if (callCount === 1) {
            return Buffer.from(collidedHex, 'hex') // Forces exact P2002 collision on `code`
          }
        }
        return origRandomBytes(size)
      }
      try {
        const retryRes = await certService.issueCertificateService(studentUser.id, course3.id)
        assert.equal(retryRes.success, true, 'Code P2002 collision must retry and succeed instead of returning duplicate-course error')
        assert.notEqual(retryRes.data.code, issuedCode, 'Retried certificate must have a newly generated code')
        assert(callCount >= 2, 'Expected at least 2 code generation attempts after collision')
      } finally {
        ;(crypto as any).randomBytes = origRandomBytes
      }
    })

    // --------------------------------------------------
    // 4. PRT-04, PRT-10, PRT-11: Canonical + Legacy Verify Endpoints & 429 Rate Limiting
    // --------------------------------------------------
    await check('PRT-04/11 Both /api/public/certificates/:code/verify & /api/certificates/verify/:code return normalized PII-free payload for new & legacy codes', async () => {
      publicCertificateVerifyRateLimiterStore.reset()

      for (const targetCode of [issuedCode, 'TMDEMY-CERT-2026-F865686A']) {
        const canonical = await requestJson(baseUrl, 'GET', `/api/public/certificates/${targetCode}/verify`)
        const legacy = await requestJson(baseUrl, 'GET', `/api/certificates/verify/${targetCode}`)

        for (const res of [canonical, legacy]) {
          assert.equal(res.status, 200)
          assert.equal(res.body.success, true)
          const d = res.body.data
          assert.equal(d.isValid, true)
          assert.equal(d.status, 'VERIFIED')
          assert.equal(d.code, targetCode)
          assert.equal(typeof d.grade, 'number')
          assert.equal(typeof d.issuedAt, 'string')
          assert.equal(d.issueDate, d.issuedAt)
          assert(!Number.isNaN(Date.parse(d.issuedAt)), 'issuedAt must be valid ISO timestamp')
          assert(d.verifyUrl.endsWith(`/verify/${targetCode}`), `verifyUrl must end with /verify/${targetCode}`)
          assert.equal(d.student.displayName, 'Thai Minh')
          assert.equal(d.student.username, 'Thai Minh')
          assert.equal(d.student.portfolioSlug, null)
          assert.equal(d.instructor.displayName, 'TeacherSecure')
          assert.equal(d.instructor.username, 'TeacherSecure')
          assert(Array.isArray(d.course.techniques))
          assert.equal(d.course.categoryName, 'Backend Security')

          // Strict Zero-Leak check
          assert.equal(d.id, undefined)
          assert.equal(d.userId, undefined)
          assert.equal(d.student.email, undefined)
          assert.equal(d.student.phone, undefined)
          assert.equal(d.course.authorId, undefined)
          assert.equal(d.instructor.email, undefined)
          assert.equal(d.instructor.phone, undefined)
        }

        assert.deepEqual(canonical.body.data, legacy.body.data, 'Canonical and legacy alias payloads must match identically')
      }

      const notFound = await requestJson(baseUrl, 'GET', '/api/public/certificates/TMDEMY-CERT-2026-DOESNOTEXIST/verify')
      assert.equal(notFound.status, 404)
      assert.equal(notFound.body.success, false)
    })

    await check('PRT-10 IP sliding-window rate limiter enforces 60 req/60s and triggers 429 on burst', async () => {
      publicCertificateVerifyRateLimiterStore.reset()

      for (let i = 1; i <= 60; i++) {
        const endpoint =
          i % 2 === 0
            ? `/api/public/certificates/${issuedCode}/verify`
            : `/api/certificates/verify/${issuedCode}`
        const res = await requestJson(baseUrl, 'GET', endpoint)
        assert.equal(res.status, 200, `Request #${i} within 60/60s budget should succeed (got ${res.status})`)
        assert.equal(res.headers['x-ratelimit-limit'], '60')
        assert.equal(res.headers['x-ratelimit-remaining'], String(60 - i))
      }

      // 61st request MUST be rejected with 429 Too Many Requests + Retry-After
      const blocked = await requestJson(baseUrl, 'GET', `/api/public/certificates/${issuedCode}/verify`)
      assert.equal(blocked.status, 429, `Expected 429 on 61st burst request, got ${blocked.status}`)
      assert.equal(blocked.body.success, false)
      assert.equal(blocked.headers['x-ratelimit-remaining'], '0')
      assert(Number(blocked.headers['retry-after']) >= 1, '429 response must include positive Retry-After header')
    })

    console.log('\n====================================================================')
    console.log('PORTFOLIO-01 ISOLATED SECURITY & CERTIFICATE SUITE SUMMARY')
    console.log(`  TOTAL PASSED: ${passed}`)
    console.log(`  TOTAL FAILED: ${failed}`)
    console.log('====================================================================')
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await prisma.$disconnect()
  }
}

// ==========================================
// ORCHESTRATOR (CREATES & DROPS EPHEMERAL DB)
// ==========================================

async function runOrchestrator(): Promise<void> {
  assert(process.env.DATABASE_URL, 'DATABASE_URL is required in environment')
  const baseUrl = new URL(process.env.DATABASE_URL)
  const suffix = crypto.randomBytes(6).toString('hex')
  const tempDbName = `tmdemy_portfolio_p1_test_${suffix}`

  const adminPrisma = new PrismaClient()
  try {
    console.log(`[PORTFOLIO-01] Creating isolated ephemeral DB: ${tempDbName}`)
    await adminPrisma.$executeRawUnsafe(`CREATE DATABASE "${tempDbName}"`)

    const tempUrl = new URL(baseUrl.toString())
    tempUrl.pathname = `/${tempDbName}`
    const isolatedEnv: NodeJS.ProcessEnv = {
      ...process.env,
      DATABASE_URL: tempUrl.toString(),
      NODE_ENV: 'test',
      JWT_SECRECT_ACCESS_TOKEN: process.env.JWT_SECRECT_ACCESS_TOKEN || 'portfolio-p1-test-jwt-secret',
      URL_CLIENT: 'http://localhost:3000'
    }

    const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx'
    console.log('[PORTFOLIO-01] Deploying migrations to isolated DB...')
    execSync(`${npxBin} --no-install prisma migrate deploy`, {
      cwd: process.cwd(),
      env: isolatedEnv,
      stdio: 'inherit'
    })

    console.log('[PORTFOLIO-01] Running security & certificate verification worker...')
    execSync(`${npxBin} --no-install tsx scripts/test_portfolio_p1_security.ts --worker`, {
      cwd: process.cwd(),
      env: isolatedEnv,
      stdio: 'inherit'
    })
  } finally {
    console.log(`[PORTFOLIO-01] Dropping isolated ephemeral DB: ${tempDbName}`)
    await adminPrisma
      .$executeRawUnsafe(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${tempDbName}' AND pid <> pg_backend_pid()`
      )
      .catch(() => {})
    await adminPrisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${tempDbName}"`).catch(() => {})
    await adminPrisma.$disconnect()
  }
}

;(isWorker ? runWorkerSuite() : runOrchestrator()).catch((err) => {
  console.error('[PORTFOLIO-01] TEST SUITE FAILED:', err)
  process.exit(1)
})
