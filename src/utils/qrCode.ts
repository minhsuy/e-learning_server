import zlib from 'zlib'

/**
 * TMDEMY — Standards-Compliant ISO/IEC 18004 QR Code Generator (PORTFOLIO-01 / PRT-03)
 *
 * Pure TypeScript Model 2 QR Code encoder implementing:
 * - Versions 1–10 (21x21 up to 57x57 modules)
 * - Error Correction Level M (15% recovery capacity)
 * - Full GF(256) Reed-Solomon Error Correction (primitive polynomial 0x11D)
 * - Automatic Alphanumeric (0010) / UTF-8 Byte (0100) mode selection
 * - Exact ISO/IEC 18004 block interleaving, remainder bits, format BCH(15,5), and version BCH(18,6)
 * - Optimal mask selection across all 8 mask patterns using ISO/IEC 18004 Penalty Rules N1–N4
 * - Built-in PNG encoder (Node zlib) with ISO/IEC 18004 4-module quiet zone
 */

export type QRErrorCorrectionLevel = 'M'
export type QRMode = 'ALPHANUMERIC' | 'BYTE'

export interface QRCodeEncodedResult {
  version: number
  size: number
  ecLevel: QRErrorCorrectionLevel
  mode: QRMode
  maskPattern: number
  matrix: boolean[][]
  dataCodewords: number[]
  ecCodewords: number[]
  finalCodewords: number[]
}

export interface QRCodePNGOptions {
  scale?: number
  margin?: number
  darkColor?: string
  lightColor?: string
}

// ISO/IEC 18004 Alphanumeric character table (45 characters)
const ALPHANUMERIC_CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:'

// ISO/IEC 18004 Annex E Table E.1 — Alignment pattern center coordinates (Versions 1–10)
const ALIGNMENT_PATTERN_COORDS: Record<number, readonly number[]> = {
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

// ISO/IEC 18004 Table 1 — Required remainder 0-bits per version (Versions 1–10)
const REMAINDER_BITS: Record<number, number> = {
  1: 0,
  2: 7,
  3: 7,
  4: 7,
  5: 7,
  6: 7,
  7: 0,
  8: 0,
  9: 0,
  10: 0
}

interface RSBlockGroup {
  count: number
  totalCodewords: number
  dataCodewords: number
}

interface VersionECLMSpec {
  version: number
  totalCodewords: number
  ecCodewordsPerBlock: number
  groups: readonly RSBlockGroup[]
}

// ISO/IEC 18004 Table 9 — Error Correction Characteristics for Versions 1–10, Level M
const VERSION_SPEC_M: Record<number, VersionECLMSpec> = {
  1: { version: 1, totalCodewords: 26, ecCodewordsPerBlock: 10, groups: [{ count: 1, totalCodewords: 26, dataCodewords: 16 }] },
  2: { version: 2, totalCodewords: 44, ecCodewordsPerBlock: 16, groups: [{ count: 1, totalCodewords: 44, dataCodewords: 28 }] },
  3: { version: 3, totalCodewords: 70, ecCodewordsPerBlock: 26, groups: [{ count: 1, totalCodewords: 70, dataCodewords: 44 }] },
  4: { version: 4, totalCodewords: 100, ecCodewordsPerBlock: 18, groups: [{ count: 2, totalCodewords: 50, dataCodewords: 32 }] },
  5: { version: 5, totalCodewords: 134, ecCodewordsPerBlock: 24, groups: [{ count: 2, totalCodewords: 67, dataCodewords: 43 }] },
  6: { version: 6, totalCodewords: 172, ecCodewordsPerBlock: 16, groups: [{ count: 4, totalCodewords: 43, dataCodewords: 27 }] },
  7: { version: 7, totalCodewords: 196, ecCodewordsPerBlock: 18, groups: [{ count: 4, totalCodewords: 49, dataCodewords: 31 }] },
  8: {
    version: 8,
    totalCodewords: 242,
    ecCodewordsPerBlock: 22,
    groups: [
      { count: 2, totalCodewords: 60, dataCodewords: 38 },
      { count: 2, totalCodewords: 61, dataCodewords: 39 }
    ]
  },
  9: {
    version: 9,
    totalCodewords: 292,
    ecCodewordsPerBlock: 22,
    groups: [
      { count: 3, totalCodewords: 58, dataCodewords: 36 },
      { count: 2, totalCodewords: 59, dataCodewords: 37 }
    ]
  },
  10: {
    version: 10,
    totalCodewords: 346,
    ecCodewordsPerBlock: 26,
    groups: [
      { count: 4, totalCodewords: 69, dataCodewords: 43 },
      { count: 1, totalCodewords: 70, dataCodewords: 44 }
    ]
  }
}

// ==========================================
// 1. GF(256) ARITHMETIC & REED-SOLOMON ECC
// ==========================================

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)

;(function initGaloisFieldTables() {
  let value = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = value
    GF_LOG[value] = i
    value <<= 1
    if (value & 0x100) {
      value ^= 0x11d // x^8 + x^4 + x^3 + x^2 + 1
    }
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]
  }
})()

export function gfMultiply(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function getRSGeneratorPolynomial(degree: number): Uint8Array {
  let poly: Uint8Array = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i]
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMultiply(poly[j], root)
    }
    poly = next
  }
  return poly
}

export function computeReedSolomonECC(data: number[], ecCount: number): number[] {
  const gen = getRSGeneratorPolynomial(ecCount)
  const remainder = new Uint8Array(ecCount)

  for (const byte of data) {
    const factor = byte ^ remainder[0]
    for (let j = 0; j < ecCount - 1; j++) {
      remainder[j] = remainder[j + 1] ^ gfMultiply(gen[j + 1], factor)
    }
    remainder[ecCount - 1] = gfMultiply(gen[ecCount], factor)
  }

  return Array.from(remainder)
}

// ==========================================
// 2. DATA ENCODING & BLOCK INTERLEAVING
// ==========================================

function isAlphanumeric(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (ALPHANUMERIC_CHARSET.indexOf(text[i]) === -1) return false
  }
  return true
}

function getCharCountBitLength(version: number, mode: QRMode): number {
  if (version <= 9) {
    return mode === 'ALPHANUMERIC' ? 9 : 8
  }
  return mode === 'ALPHANUMERIC' ? 11 : 16
}

function getTotalDataCodewords(spec: VersionECLMSpec): number {
  return spec.groups.reduce((sum, g) => sum + g.count * g.dataCodewords, 0)
}

function calculatePayloadBitCount(text: string, utf8Bytes: Uint8Array, version: number, mode: QRMode): number {
  const headerBits = 4 + getCharCountBitLength(version, mode)
  if (mode === 'ALPHANUMERIC') {
    const pairs = Math.floor(text.length / 2)
    const rem = text.length % 2
    return headerBits + pairs * 11 + rem * 6
  }
  return headerBits + utf8Bytes.length * 8
}

function selectVersionAndMode(text: string): { version: number; mode: QRMode; utf8Bytes: Uint8Array } {
  const utf8Bytes = Uint8Array.from(Buffer.from(text, 'utf8'))
  const mode: QRMode = isAlphanumeric(text) ? 'ALPHANUMERIC' : 'BYTE'

  for (let version = 1; version <= 10; version++) {
    const capacityBits = getTotalDataCodewords(VERSION_SPEC_M[version]) * 8
    const requiredBits = calculatePayloadBitCount(text, utf8Bytes, version, mode)
    if (requiredBits <= capacityBits) {
      return { version, mode, utf8Bytes }
    }
  }

  throw new Error(
    `QR payload exceeds maximum capacity for ISO/IEC 18004 Version 10 Level M (${utf8Bytes.length} bytes)`
  )
}

function appendBits(target: number[], value: number, bitLength: number): void {
  for (let i = bitLength - 1; i >= 0; i--) {
    target.push((value >>> i) & 1)
  }
}

function buildDataCodewords(text: string, utf8Bytes: Uint8Array, version: number, mode: QRMode): number[] {
  const spec = VERSION_SPEC_M[version]
  const totalDataCodewords = getTotalDataCodewords(spec)
  const capacityBits = totalDataCodewords * 8
  const bits: number[] = []

  // 1. Mode indicator (4 bits)
  appendBits(bits, mode === 'ALPHANUMERIC' ? 0b0010 : 0b0100, 4)

  // 2. Character count indicator
  const countBits = getCharCountBitLength(version, mode)
  const charCount = mode === 'ALPHANUMERIC' ? text.length : utf8Bytes.length
  appendBits(bits, charCount, countBits)

  // 3. Payload bits
  if (mode === 'ALPHANUMERIC') {
    let i = 0
    while (i + 1 < text.length) {
      const c1 = ALPHANUMERIC_CHARSET.indexOf(text[i])
      const c2 = ALPHANUMERIC_CHARSET.indexOf(text[i + 1])
      appendBits(bits, c1 * 45 + c2, 11)
      i += 2
    }
    if (i < text.length) {
      appendBits(bits, ALPHANUMERIC_CHARSET.indexOf(text[i]), 6)
    }
  } else {
    for (let i = 0; i < utf8Bytes.length; i++) {
      appendBits(bits, utf8Bytes[i], 8)
    }
  }

  // 4. Terminator (up to 4 zero bits)
  const terminatorLen = Math.min(4, capacityBits - bits.length)
  appendBits(bits, 0, terminatorLen)

  // 5. Pad to byte boundary
  while (bits.length % 8 !== 0) {
    bits.push(0)
  }

  // 6. Convert to bytes and add alternating 0xEC / 0x11 pad codewords
  const codewords: number[] = []
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0
    for (let b = 0; b < 8; b++) {
      byte = (byte << 1) | bits[i + b]
    }
    codewords.push(byte)
  }

  const padBytes = [0xec, 0x11]
  let padIndex = 0
  while (codewords.length < totalDataCodewords) {
    codewords.push(padBytes[padIndex % 2])
    padIndex++
  }

  return codewords
}

function interleaveCodewords(
  dataCodewords: number[],
  spec: VersionECLMSpec
): { ecCodewords: number[]; finalCodewords: number[] } {
  const dataBlocks: number[][] = []
  const ecBlocks: number[][] = []

  let offset = 0
  for (const group of spec.groups) {
    for (let b = 0; b < group.count; b++) {
      const blockData = dataCodewords.slice(offset, offset + group.dataCodewords)
      offset += group.dataCodewords
      const blockEc = computeReedSolomonECC(blockData, spec.ecCodewordsPerBlock)
      dataBlocks.push(blockData)
      ecBlocks.push(blockEc)
    }
  }

  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length))
  const finalCodewords: number[] = []

  // Interleave data codewords across all blocks
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) {
        finalCodewords.push(block[i])
      }
    }
  }

  // Interleave error correction codewords across all blocks
  const ecCodewords: number[] = []
  for (let i = 0; i < spec.ecCodewordsPerBlock; i++) {
    for (const block of ecBlocks) {
      finalCodewords.push(block[i])
      ecCodewords.push(block[i])
    }
  }

  return { ecCodewords, finalCodewords }
}

// ==========================================
// 3. MATRIX CONSTRUCTION, FORMAT/VERSION & MASKING
// ==========================================

function computeFormatBits(ecIndicator: number, maskPattern: number): number {
  const data = (ecIndicator << 3) | maskPattern
  let rem = data << 10
  for (let i = 4; i >= 0; i--) {
    if ((rem >>> (i + 10)) & 1) {
      rem ^= 0x537 << i
    }
  }
  return ((data << 10) | rem) ^ 0x5412
}

function computeVersionBits(version: number): number {
  let rem = version << 12
  for (let i = 5; i >= 0; i--) {
    if ((rem >>> (i + 12)) & 1) {
      rem ^= 0x1f25 << i
    }
  }
  return (version << 12) | rem
}

function applyMaskPredicate(maskPattern: number, r: number, c: number): boolean {
  switch (maskPattern) {
    case 0:
      return (r + c) % 2 === 0
    case 1:
      return r % 2 === 0
    case 2:
      return c % 3 === 0
    case 3:
      return (r + c) % 3 === 0
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
    default:
      return false
  }
}

function createFunctionPatternGrid(version: number): {
  modules: boolean[][]
  isFunction: boolean[][]
} {
  const size = version * 4 + 17
  const modules: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))
  const isFunction: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))

  const setFunctionModule = (r: number, c: number, dark: boolean) => {
    modules[r][c] = dark
    isFunction[r][c] = true
  }

  // 1. Timing patterns
  for (let i = 0; i < size; i++) {
    setFunctionModule(6, i, i % 2 === 0)
    setFunctionModule(i, 6, i % 2 === 0)
  }

  // 2. Three 7x7 finder patterns + 1-module separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr
        const c = left + dc
        if (r < 0 || r >= size || c < 0 || c >= size) continue
        const inOuterRing = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 && (dr === 0 || dr === 6 || dc === 0 || dc === 6)
        const inCenterBox = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
        setFunctionModule(r, c, inOuterRing || inCenterBox)
      }
    }
  }

  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // 3. Alignment patterns (Version >= 2)
  const coords = ALIGNMENT_PATTERN_COORDS[version]
  for (let i = 0; i < coords.length; i++) {
    for (let j = 0; j < coords.length; j++) {
      const isTopLeft = i === 0 && j === 0
      const isTopRight = i === 0 && j === coords.length - 1
      const isBottomLeft = i === coords.length - 1 && j === 0
      if (isTopLeft || isTopRight || isBottomLeft) continue

      const cr = coords[i]
      const cc = coords[j]
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc))
          setFunctionModule(cr + dr, cc + dc, dist !== 1)
        }
      }
    }
  }

  // 4. Reserve Format Information modules + Dark Module (size - 8, 8)
  for (let i = 0; i <= 5; i++) setFunctionModule(8, i, false)
  setFunctionModule(8, 7, false)
  setFunctionModule(8, 8, false)
  setFunctionModule(7, 8, false)
  for (let i = 0; i <= 5; i++) setFunctionModule(i, 8, false)

  for (let i = 0; i < 8; i++) setFunctionModule(8, size - 1 - i, false)
  for (let i = 0; i < 7; i++) setFunctionModule(size - 1 - i, 8, false)
  setFunctionModule(size - 8, 8, true) // ISO/IEC 18004 Dark Module

  // 5. Version Information blocks (Version >= 7)
  if (version >= 7) {
    const versionBits = computeVersionBits(version)
    for (let i = 0; i < 18; i++) {
      const dark = ((versionBits >>> i) & 1) === 1
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      setFunctionModule(b, a, dark) // Top-right 6x3
      setFunctionModule(a, b, dark) // Bottom-left 3x6
    }
  }

  return { modules, isFunction }
}

function drawFormatBits(modules: boolean[][], ecIndicator: number, maskPattern: number): void {
  const size = modules.length
  const bits = computeFormatBits(ecIndicator, maskPattern)
  const bitAt = (idx: number): boolean => ((bits >>> idx) & 1) === 1

  // Copy 1: Around top-left finder
  // Bit 0 (LSB) -> (0,8) .. Bit 5 -> (5,8), Bit 6 -> (7,8), Bit 7 -> (8,8), Bit 8 -> (8,7), Bits 9..14 -> (8,5)..(8,0)
  for (let i = 0; i <= 5; i++) modules[i][8] = bitAt(i)
  modules[7][8] = bitAt(6)
  modules[8][8] = bitAt(7)
  modules[8][7] = bitAt(8)
  for (let i = 9; i < 15; i++) modules[8][14 - i] = bitAt(i)

  // Copy 2: Top-right horizontal (bits 0..7) & bottom-left vertical (bits 8..14)
  for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = bitAt(i)
  for (let i = 8; i < 15; i++) modules[size - 15 + i][8] = bitAt(i)
  modules[size - 8][8] = true
}

function placeCodewords(
  modules: boolean[][],
  isFunction: boolean[][],
  finalCodewords: number[],
  remainderBitCount: number
): void {
  const size = modules.length
  const totalBits = finalCodewords.length * 8 + remainderBitCount
  let bitIdx = 0
  let upward = true

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5 // Skip vertical timing column

    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step
      for (let j = 0; j < 2; j++) {
        const c = right - j
        if (!isFunction[r][c]) {
          let dark = false
          if (bitIdx < finalCodewords.length * 8) {
            const byte = finalCodewords[bitIdx >>> 3]
            dark = ((byte >>> (7 - (bitIdx & 7))) & 1) === 1
          }
          modules[r][c] = dark
          bitIdx++
        }
      }
    }

    upward = !upward
  }

  if (bitIdx !== totalBits) {
    throw new Error(`QR placement bit count mismatch: placed ${bitIdx}, expected ${totalBits}`)
  }
}

function computePenaltyScore(matrix: boolean[][]): number {
  const size = matrix.length
  let penalty = 0

  // N1: Adjacent modules in row/column of same color (5+ => 3 + (len - 5))
  for (let r = 0; r < size; r++) {
    let runColor = matrix[r][0]
    let runLen = 1
    for (let c = 1; c < size; c++) {
      if (matrix[r][c] === runColor) {
        runLen++
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5)
        runColor = matrix[r][c]
        runLen = 1
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5)
  }

  for (let c = 0; c < size; c++) {
    let runColor = matrix[0][c]
    let runLen = 1
    for (let r = 1; r < size; r++) {
      if (matrix[r][c] === runColor) {
        runLen++
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5)
        runColor = matrix[r][c]
        runLen = 1
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5)
  }

  // N2: 2x2 blocks of same color (+3 each)
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const color = matrix[r][c]
      if (color === matrix[r][c + 1] && color === matrix[r + 1][c] && color === matrix[r + 1][c + 1]) {
        penalty += 3
      }
    }
  }

  // N3: Finder-like 1:1:3:1:1 patterns with 4 light modules on either side (+40 each)
  const p1 = [true, false, true, true, true, false, true, false, false, false, false]
  const p2 = [false, false, false, false, true, false, true, true, true, false, true]

  const matchLine = (getter: (idx: number) => boolean): number => {
    let count = 0
    for (let i = 0; i <= size - 11; i++) {
      let m1 = true
      let m2 = true
      for (let k = 0; k < 11; k++) {
        const v = getter(i + k)
        if (v !== p1[k]) m1 = false
        if (v !== p2[k]) m2 = false
        if (!m1 && !m2) break
      }
      if (m1) count++
      if (m2) count++
    }
    return count
  }

  for (let r = 0; r < size; r++) {
    penalty += 40 * matchLine((c) => matrix[r][c])
  }
  for (let c = 0; c < size; c++) {
    penalty += 40 * matchLine((r) => matrix[r][c])
  }

  // N4: Dark module balance around 50% (+10 per 5% deviation)
  let darkCount = 0
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (matrix[r][c]) darkCount++
    }
  }
  const total = size * size
  const percent = (darkCount * 100) / total
  const k = Math.floor(Math.abs(percent - 50) / 5)
  penalty += k * 10

  return penalty
}

// ==========================================
// 4. PUBLIC ENCODER APIS
// ==========================================

export function generateQRCodeData(text: string): QRCodeEncodedResult {
  const { version, mode, utf8Bytes } = selectVersionAndMode(text)
  const spec = VERSION_SPEC_M[version]
  const dataCodewords = buildDataCodewords(text, utf8Bytes, version, mode)
  const { ecCodewords, finalCodewords } = interleaveCodewords(dataCodewords, spec)

  const { modules: baseModules, isFunction } = createFunctionPatternGrid(version)
  placeCodewords(baseModules, isFunction, finalCodewords, REMAINDER_BITS[version])

  // Error Correction Level M format indicator = 0b00
  const ecIndicatorM = 0b00
  const size = baseModules.length

  let bestMask = 0
  let bestPenalty = Number.POSITIVE_INFINITY
  let bestMatrix: boolean[][] = baseModules

  for (let mask = 0; mask < 8; mask++) {
    const candidate = baseModules.map((row, r) =>
      row.map((val, c) => (!isFunction[r][c] && applyMaskPredicate(mask, r, c) ? !val : val))
    )
    drawFormatBits(candidate, ecIndicatorM, mask)
    const penalty = computePenaltyScore(candidate)
    if (penalty < bestPenalty) {
      bestPenalty = penalty
      bestMask = mask
      bestMatrix = candidate
    }
  }

  return {
    version,
    size,
    ecLevel: 'M',
    mode,
    maskPattern: bestMask,
    matrix: bestMatrix,
    dataCodewords,
    ecCodewords,
    finalCodewords
  }
}

export function generateQRMatrix(text: string): boolean[][] {
  return generateQRCodeData(text).matrix
}

// ==========================================
// 5. PURE-NODE PNG ENCODER WITH QUIET ZONE
// ==========================================

const CRC32_TABLE = new Uint32Array(256)
;(function initCrc32Table() {
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    CRC32_TABLE[n] = c >>> 0
  }
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const lengthBuf = Buffer.alloc(4)
  lengthBuf.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([lengthBuf, typeBuf, data, crcBuf])
}

function parseHexColor(hex: string, fallback: [number, number, number]): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '')
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16)
    ]
  }
  return fallback
}

/**
 * Renders a standards-compliant ISO/IEC 18004 QR Code (Level M) as an RGB PNG Buffer
 * with a standard 4-module quiet zone by default.
 */
export function generateQRCodePNGBuffer(text: string, options: QRCodePNGOptions = {}): Buffer {
  const matrix = generateQRMatrix(text)
  const moduleCount = matrix.length
  const scale = Math.max(1, Math.floor(options.scale ?? 4))
  const margin = Math.max(0, Math.floor(options.margin ?? 4))
  const darkRgb = parseHexColor(options.darkColor ?? '#000000', [0, 0, 0])
  const lightRgb = parseHexColor(options.lightColor ?? '#ffffff', [255, 255, 255])

  const totalModules = moduleCount + margin * 2
  const imgSize = totalModules * scale

  // Raw scanlines: 1 filter byte (0 = None) + imgSize * 3 RGB bytes per row
  const rowStride = 1 + imgSize * 3
  const raw = Buffer.alloc(rowStride * imgSize)

  for (let y = 0; y < imgSize; y++) {
    const rowOffset = y * rowStride
    raw[rowOffset] = 0 // Filter type: None
    const mr = Math.floor(y / scale) - margin

    for (let x = 0; x < imgSize; x++) {
      const mc = Math.floor(x / scale) - margin
      const isDark = mr >= 0 && mr < moduleCount && mc >= 0 && mc < moduleCount && matrix[mr][mc]
      const [r, g, b] = isDark ? darkRgb : lightRgb
      const pxOffset = rowOffset + 1 + x * 3
      raw[pxOffset] = r
      raw[pxOffset + 1] = g
      raw[pxOffset + 2] = b
    }
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(imgSize, 0)
  ihdr.writeUInt32BE(imgSize, 4)
  ihdr[8] = 8 // Bit depth: 8
  ihdr[9] = 2 // Color type: Truecolor RGB
  ihdr[10] = 0 // Compression: deflate
  ihdr[11] = 0 // Filter: standard
  ihdr[12] = 0 // Interlace: none

  const compressed = zlib.deflateSync(raw, { level: 9 })

  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0))
  ])
}

/**
 * Generates an ISO/IEC 18004 QR Code (Level M, with 4-module quiet zone) as a PNG Data URL.
 * Compatible with PDFKit `doc.image(...)` and `<img src="..." />`.
 */
export function generateQRCodePNGDataURL(text: string, options: QRCodePNGOptions = {}): string {
  const pngBuffer = generateQRCodePNGBuffer(text, options)
  return `data:image/png;base64,${pngBuffer.toString('base64')}`
}
