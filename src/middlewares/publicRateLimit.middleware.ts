import { Request, Response, NextFunction } from 'express'

/**
 * TMDEMY — PUBLIC ENDPOINT IP SLIDING-WINDOW RATE LIMITER (PORTFOLIO-01 / PRT-10)
 *
 * Protects public unauthenticated verification endpoints against enumeration
 * and burst abuse using an in-memory per-IP sliding window.
 *
 * Default public certificate verify policy: 60 requests per 60 seconds per IP.
 */

interface IpRateLimitRecord {
  timestamps: number[]
}

export class SlidingWindowIpRateLimiter {
  private readonly hits = new Map<string, IpRateLimitRecord>()
  private readonly windowMs: number
  private readonly maxRequests: number
  private readonly cleanupInterval: NodeJS.Timeout

  constructor(windowMs: number, maxRequests: number) {
    this.windowMs = windowMs
    this.maxRequests = maxRequests

    this.cleanupInterval = setInterval(() => {
      const now = Date.now()
      for (const [key, record] of this.hits.entries()) {
        const valid = record.timestamps.filter((ts) => now - ts < this.windowMs)
        if (valid.length === 0) {
          this.hits.delete(key)
        } else {
          record.timestamps = valid
        }
      }
    }, 120000)

    if (this.cleanupInterval.unref) {
      this.cleanupInterval.unref()
    }
  }

  public check(key: string): { allowed: boolean; remaining: number; retryAfterSec: number; limit: number } {
    const now = Date.now()
    const record = this.hits.get(key) || { timestamps: [] }

    const validTimestamps = record.timestamps.filter((ts) => now - ts < this.windowMs)

    if (validTimestamps.length >= this.maxRequests) {
      const oldestHit = validTimestamps[0]
      const retryAfterMs = oldestHit + this.windowMs - now
      const retryAfterSec = Math.max(1, Math.ceil(retryAfterMs / 1000))

      record.timestamps = validTimestamps
      this.hits.set(key, record)

      return {
        allowed: false,
        remaining: 0,
        retryAfterSec,
        limit: this.maxRequests
      }
    }

    validTimestamps.push(now)
    this.hits.set(key, { timestamps: validTimestamps })

    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - validTimestamps.length),
      retryAfterSec: 0,
      limit: this.maxRequests
    }
  }

  public reset(key?: string): void {
    if (key) {
      this.hits.delete(key)
    } else {
      this.hits.clear()
    }
  }
}

export function resolveClientIp(req: Request): string {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown'
  return ip.replace(/^::ffff:/, '')
}

export const createIpRateLimitMiddleware = (
  limiter: SlidingWindowIpRateLimiter,
  scopeName: string
) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = resolveClientIp(req)
    const { allowed, remaining, retryAfterSec, limit } = limiter.check(ip)

    res.setHeader('X-RateLimit-Limit', limit)
    res.setHeader('X-RateLimit-Remaining', remaining)

    if (!allowed) {
      res.setHeader('Retry-After', retryAfterSec)
      res.status(429).json({
        success: false,
        statusCode: 429,
        message: `Too many ${scopeName} requests from this IP. Please wait ${retryAfterSec} seconds before retrying.`
      })
      return
    }

    next()
  }
}

// 60 requests per 60 seconds per IP for public certificate verification endpoints
export const publicCertificateVerifyRateLimiterStore = new SlidingWindowIpRateLimiter(60_000, 60)

export const publicCertificateVerifyRateLimiter = createIpRateLimitMiddleware(
  publicCertificateVerifyRateLimiterStore,
  'certificate verification'
)
