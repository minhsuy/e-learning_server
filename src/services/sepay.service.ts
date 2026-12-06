import { createHmac, randomInt, timingSafeEqual } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { sepayConfigSchema, sepayWebhookIncomingPayloadSchema, SepayConfig } from '~/models/payment.model'
import { findOrderByPaymentCode } from '~/repositories/payment.repository'
import { PrismaTransactionClient } from '~/config/prisma'

export const getSepayConfig = (): SepayConfig =>
  sepayConfigSchema.parse({
    bankBin: process.env.SEPAY_BANK_BIN,
    bankAccount: process.env.SEPAY_BANK_ACCOUNT,
    accountName: process.env.SEPAY_BANK_ACCOUNT_NAME,
    paymentCodePrefix: process.env.SEPAY_PAYMENT_CODE_PREFIX,
    expiryMinutes: process.env.SEPAY_PAYMENT_EXPIRY_MINUTES,
    qrTemplate: process.env.SEPAY_QR_TEMPLATE
  })

export const generatePaymentCode = (prefix = 'DH'): string => {
  if (!/^[A-Z]{1,10}$/.test(prefix)) throw new Error('Invalid payment code prefix')
  return `${prefix}${randomInt(0, 100000000).toString().padStart(8, '0')}`
}
export const generateUniquePaymentCode = async (prefix: string, tx?: PrismaTransactionClient): Promise<string> => {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generatePaymentCode(prefix)
    if (!(await findOrderByPaymentCode(code, tx))) return code
  }
  throw new Error('Payment code generation exhausted')
}

export const buildVietQRPaymentInfo = (
  config: SepayConfig,
  order: {
    paymentCode: string
    total: Prisma.Decimal
    expiresAt: Date
  }
) => {
  config = sepayConfigSchema.parse(config)
  if (!/^[A-Z0-9]{1,50}$/.test(order.paymentCode) || !order.total.isInteger() || order.total.lte(0)) {
    throw new Error('Invalid VietQR order amount or code')
  }
  const amount = order.total.toFixed(0)
  const url = new URL(`https://img.vietqr.io/image/${config.bankBin}-${config.bankAccount}-${config.qrTemplate}.svg`)
  url.search = new URLSearchParams({ amount, addInfo: order.paymentCode, accountName: config.accountName }).toString()
  return {
    paymentCode: order.paymentCode,
    amount,
    bankAccount: { bankName: config.bankBin, accountNumber: config.bankAccount, accountName: config.accountName },
    transferContent: order.paymentCode,
    qrUrl: url.toString(),
    expiresAt: order.expiresAt.toISOString()
  }
}

export const verifySepaySignature = (
  rawBody: Buffer,
  signature: string | undefined,
  timestamp: string | undefined,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = 300
): boolean => {
  if (
    !Buffer.isBuffer(rawBody) ||
    !secret ||
    !signature ||
    !timestamp ||
    !/^\d{1,12}$/.test(timestamp) ||
    !/^sha256=[a-fA-F0-9]{64}$/.test(signature) ||
    !Number.isFinite(nowSeconds) ||
    !Number.isFinite(toleranceSeconds) ||
    toleranceSeconds < 0
  )
    return false
  const ts = Number(timestamp)
  if (!Number.isSafeInteger(ts) || Math.abs(nowSeconds - ts) > toleranceSeconds) return false
  const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest()
  const actual = Buffer.from(signature.slice(7), 'hex')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

// Opaque runtime capability: a forged TypeScript object cannot authorize a payment.
// Raw bytes are copied and retained privately, preventing post-authentication mutation.
const authenticatedBodies = new WeakMap<object, Buffer>()
export type AuthenticatedSepayPayment = Readonly<{ provider: 'sepay' }>
const createAuthenticatedPayment = (rawBody: Buffer): AuthenticatedSepayPayment => {
  if (!Buffer.isBuffer(rawBody)) throw Object.assign(new Error('Invalid webhook body'), { statusCode: 400 })
  const bytes = Buffer.from(rawBody)
  sepayWebhookIncomingPayloadSchema.parse(JSON.parse(bytes.toString('utf8')))
  const token: AuthenticatedSepayPayment = Object.freeze({ provider: 'sepay' })
  authenticatedBodies.set(token, bytes)
  return token
}

// Reads trusted configuration itself. There is no caller-supplied expected key and
// no exported factory capable of marking an arbitrary object authenticated.
export const verifySepayApiKeyAuthorization = (authorization: unknown): void => {
  const expected = process.env.SEPAY_API_KEY
  if (!expected || !/^[\x21-\x7E]+$/.test(expected) || expected.includes(',')) {
    throw Object.assign(new Error('SePay webhook authentication unavailable'), { statusCode: 503 })
  }
  if (
    typeof authorization !== 'string' ||
    !/^Apikey [\x21-\x7E]+$/.test(authorization) ||
    authorization.includes(',')
  ) {
    throw Object.assign(new Error('Unauthorized webhook'), { statusCode: 401 })
  }
  const providedBytes = Buffer.from(authorization.slice(7), 'utf8')
  const expectedBytes = Buffer.from(expected, 'utf8')
  if (providedBytes.length !== expectedBytes.length || !timingSafeEqual(providedBytes, expectedBytes)) {
    throw Object.assign(new Error('Unauthorized webhook'), { statusCode: 401 })
  }
}

export const authenticateSepayApiKeyPayment = (rawBody: Buffer, authorization: unknown): AuthenticatedSepayPayment => {
  verifySepayApiKeyAuthorization(authorization)
  return createAuthenticatedPayment(rawBody)
}
export const authenticateSepayPayment = (
  rawBody: Buffer,
  signature: string | undefined,
  timestamp: string | undefined,
  secret: string,
  nowSeconds?: number
): AuthenticatedSepayPayment => {
  if (!verifySepaySignature(rawBody, signature, timestamp, secret, nowSeconds))
    throw new Error('Invalid SePay authentication')
  return createAuthenticatedPayment(rawBody)
}
export const readAuthenticatedSepayPayment = (token: AuthenticatedSepayPayment) => {
  const bytes = authenticatedBodies.get(token)
  if (!bytes) throw new Error('Authenticated SePay payment required')
  const rawPayload: Prisma.InputJsonObject = JSON.parse(bytes.toString('utf8'))
  return { payload: sepayWebhookIncomingPayloadSchema.parse(rawPayload), rawPayload }
}
