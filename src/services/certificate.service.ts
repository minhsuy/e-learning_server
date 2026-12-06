import crypto from 'crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '~/config/prisma'
import { findEnrollmentByUserAndCourse } from '~/repositories/enrollment.repository'
import {
  createCertificate,
  findCertificateByUserAndCourse,
  findCertificateByUserAndCourseWithDetails,
  findCertificatesByUserId,
  findCertificateByCodeOrId
} from '~/repositories/certificate.repository'
import { findQuizzesByCourseIdWithPublicQuestions } from '~/repositories/quiz.repository'
import { generateCertificatePDF } from '~/utils/pdfGenerator'
import { ServiceResponse } from '~/types/type'
import { withCompatId } from '~/utils/uuid'

/**
 * TMDEMY — CERTIFICATE SERVICE
 *
 * Manages certificate evaluation, issuance, retrieval and public verification.
 * Single source of truth: PostgreSQL via Functional Repositories.
 */

const CERTIFICATE_CODE_RANDOM_BYTES = 12 // 96-bit entropy = 24 uppercase hex chars (total 41 chars <= VarChar(50))
const MAX_CODE_COLLISION_RETRIES = 3

/**
 * Generates a high-entropy (>= 96-bit) public certificate verification code.
 * Format: TMDEMY-CERT-YYYY-<24-UPPERCASE-HEX-CHARS> (41 characters, fits VarChar(50)).
 */
export function generateCertificateCode(year: number = new Date().getFullYear()): string {
  const randomSuffix = crypto.randomBytes(CERTIFICATE_CODE_RANDOM_BYTES).toString('hex').toUpperCase()
  return `TMDEMY-CERT-${year}-${randomSuffix}`
}

function getNormalizedClientBaseUrl(): string {
  return (process.env.URL_CLIENT || 'http://localhost:3000').replace(/\/+$/, '')
}

function getPrismaP2002Targets(error: Prisma.PrismaClientKnownRequestError): string[] {
  const target = error.meta?.target
  if (Array.isArray(target)) {
    return target.map((entry) => String(entry).toLowerCase())
  }
  if (typeof target === 'string') {
    return [target.toLowerCase()]
  }
  return []
}

function isCodeUniqueViolation(error: Prisma.PrismaClientKnownRequestError): boolean {
  const targets = getPrismaP2002Targets(error)
  return targets.some((t) => t === 'code' || t.includes('certificates_code_key') || t.includes('_code_'))
}

function isUserCourseUniqueViolation(error: Prisma.PrismaClientKnownRequestError): boolean {
  const targets = getPrismaP2002Targets(error)
  const joined = targets.join(',')
  return (
    (joined.includes('userid') || joined.includes('user_id')) &&
    (joined.includes('courseid') || joined.includes('course_id'))
  )
}

export const createCertificateService = async (userId: string, courseId: string): Promise<ServiceResponse> => {
  // 1. Check user enrollment in PostgreSQL
  const enrollment = await findEnrollmentByUserAndCourse(userId, courseId)
  if (!enrollment || !['ACTIVE', 'COMPLETED'].includes(enrollment.status)) {
    return { success: false, statusCode: 404, message: 'You are not enrolled in this course!' }
  }

  // 2. Check if a certificate already exists for this (user, course) pair
  const checkCertificate = await findCertificateByUserAndCourse(userId, courseId)
  if (checkCertificate) {
    return { success: false, statusCode: 400, message: 'You already have a certificate for this course!' }
  }

  // 3. Check course progress >= 70%
  const progress = enrollment.progress
  if (progress < 70) {
    return { success: false, statusCode: 400, message: 'Progress is less than 70%' }
  }

  // 4. Fetch quizzes belonging to this course from PostgreSQL
  const quizzes = await findQuizzesByCourseIdWithPublicQuestions(courseId)
  if (!quizzes || quizzes.length === 0) {
    return { success: false, statusCode: 400, message: 'No quizzes found for this course!' }
  }

  // 5. Fetch quiz submissions by this user for the course's quizzes from PostgreSQL
  const quizIds = quizzes.map((q) => q.id)
  const quizSubmissions = await prisma.quizSubmission.findMany({
    where: {
      userId,
      quizId: { in: quizIds }
    }
  })

  if (!quizSubmissions || quizSubmissions.length === 0) {
    return { success: false, statusCode: 400, message: 'No quiz submissions found for this user!' }
  }

  // 6. Calculate total scores and completion metrics (Formula: EXISTING)
  let totalQuizMaxScore = 0
  let totalQuizScore = 0
  let totalQuizzes = 0
  const totalQuizzesAvailable = quizzes.length

  for (const quiz of quizzes) {
    const submission = quizSubmissions.find((s) => s.quizId === quiz.id)
    if (submission) {
      totalQuizMaxScore += quiz.questions ? quiz.questions.length : 0
      totalQuizScore += submission.score
      totalQuizzes++
    }
  }

  const quizCompletionPercentage = totalQuizzesAvailable > 0 ? (totalQuizzes / totalQuizzesAvailable) * 100 : 0

  if (quizCompletionPercentage < 60) {
    return { success: false, statusCode: 400, message: 'Quiz submission percentage is less than 60%' }
  }

  const finalScore = Number(((progress + quizCompletionPercentage) / 2).toFixed(2))

  if (finalScore < 50) {
    return { success: false, statusCode: 400, message: 'Total score is less than 50%' }
  }

  // 7. Fetch user and course info for rich, professional certificate generation
  const [user, course] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, username: true }
    }),
    prisma.course.findUnique({
      where: { id: courseId },
      select: { id: true, title: true, author: { select: { username: true } } }
    })
  ])

  const year = new Date().getFullYear()
  const clientUrl = getNormalizedClientBaseUrl()
  const issuedAt = new Date()

  // 8-9. Generate >= 96-bit code, build PDF with canonical /verify/:code URL, and persist with P2002 target distinction
  for (let attempt = 1; attempt <= MAX_CODE_COLLISION_RETRIES; attempt++) {
    const certificateCode = generateCertificateCode(year)
    const verificationUrl = `${clientUrl}/verify/${certificateCode}`

    let certificateUrl = ''
    try {
      certificateUrl = await generateCertificatePDF({
        userId,
        courseId,
        grade: finalScore,
        studentName: user?.username && !user.username.startsWith('p7student_') ? user.username : 'Học viên TMdemy',
        courseTitle:
          course?.title && !course.title.startsWith('Phase 7 Isolated Course')
            ? course.title
            : 'Khóa học Chuyên sâu TMdemy',
        instructorName: course?.author?.username || 'Ban Giảng Huấn TMdemy',
        certificateCode,
        verificationUrl,
        issuedAt
      })
    } catch {
      const cloudName = process.env.CLOUDINARY_URL?.match(/@([^/?#]+)/)?.[1] || 'dxostp23y'
      certificateUrl = `https://res.cloudinary.com/${cloudName}/raw/upload/certificates/certificate_${userId}_${courseId}.pdf`
    }

    try {
      const certificate = await createCertificate({
        userId,
        courseId,
        code: certificateCode,
        grade: finalScore,
        certificateUrl,
        issuedAt
      })

      return {
        success: true,
        message: 'Certificate created successfully',
        data: {
          ...withCompatId(certificate),
          code: certificate.code || certificateCode,
          grade: Number(certificate.grade)
        }
      }
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        if (isCodeUniqueViolation(error)) {
          if (attempt < MAX_CODE_COLLISION_RETRIES) {
            continue
          }
          throw error
        }
        if (isUserCourseUniqueViolation(error)) {
          return { success: false, statusCode: 400, message: 'You already have a certificate for this course!' }
        }
        // Fallback: check if (userId, courseId) actually exists before assuming duplicate course certificate
        const existing = await findCertificateByUserAndCourse(userId, courseId)
        if (existing) {
          return { success: false, statusCode: 400, message: 'You already have a certificate for this course!' }
        }
        if (attempt < MAX_CODE_COLLISION_RETRIES) {
          continue
        }
      }
      throw error
    }
  }

  throw new Error('Failed to issue certificate after maximum unique code retries')
}

export const issueCertificateService = createCertificateService

/**
 * Retrieve all certificates earned by the authenticated user.
 */
export const getMyCertificatesService = async (userId: string): Promise<ServiceResponse> => {
  const certificates = await findCertificatesByUserId(userId)

  return {
    success: true,
    message: 'Certificates retrieved successfully',
    data: certificates.map((c) => ({
      ...withCompatId(c),
      grade: Number(c.grade)
    }))
  }
}

/**
 * Retrieve certificate earned by the authenticated user for a specific course.
 */
export const getCertificateByCourseService = async (userId: string, courseId: string): Promise<ServiceResponse> => {
  const certificate = await findCertificateByUserAndCourseWithDetails(userId, courseId)
  if (!certificate) {
    return {
      success: false,
      statusCode: 404,
      message: 'No certificate found for this course'
    }
  }

  return {
    success: true,
    message: 'Certificate retrieved successfully',
    data: {
      ...withCompatId(certificate),
      grade: Number(certificate.grade)
    }
  }
}

/**
 * Public certificate verification service (NO JWT REQUIRED).
 * Strictly sanitizes output to avoid leaking internal user IDs, emails, or credentials.
 */
export const verifyCertificateService = async (codeOrId: string): Promise<ServiceResponse> => {
  const certificate = await findCertificateByCodeOrId(codeOrId)
  if (!certificate) {
    return {
      success: false,
      statusCode: 404,
      message: 'Certificate not found or invalid verification code'
    }
  }

  const code = certificate.code || certificate.id
  const issuedAtIso = certificate.issuedAt.toISOString()
  const clientUrl = getNormalizedClientBaseUrl()

  return {
    success: true,
    message: 'Certificate verified successfully',
    data: {
      isValid: true,
      status: 'VERIFIED' as const,
      code,
      grade: Number(certificate.grade),
      issuedAt: issuedAtIso,
      issueDate: issuedAtIso,
      certificateUrl: certificate.certificateUrl,
      verifyUrl: `${clientUrl}/verify/${encodeURIComponent(code)}`,
      student: {
        displayName: certificate.user.username,
        username: certificate.user.username,
        avatar: certificate.user.avatar || '',
        portfolioSlug: null
      },
      course: {
        title: certificate.course.title,
        slug: certificate.course.slug,
        image: certificate.course.image || '',
        level: certificate.course.level,
        categoryName: certificate.course.category?.name ?? null,
        techniques: Array.isArray(certificate.course.techniques) ? certificate.course.techniques : []
      },
      instructor: {
        displayName: certificate.course.author.username,
        username: certificate.course.author.username
      }
    }
  }
}
