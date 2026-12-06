import { CourseStatus, Prisma } from '@prisma/client'
import { prisma, PrismaTransactionClient } from '~/config/prisma'

/**
 * TMDEMY — PERSONALIZED LEARNING PATH REPOSITORY (REC-12)
 *
 * Functional Prisma repository for LearningPath & LearningPathItem persistence,
 * batched course hydration (strictly omitting author.email), and live learner
 * enrollment/certificate lookups.
 */

export const LEARNING_PATH_COURSE_SELECT = {
  id: true,
  title: true,
  slug: true,
  image: true,
  price: true,
  oldPrice: true,
  level: true,
  type: true,
  sold: true,
  view: true,
  rejectionReason: true,
  createdAt: true,
  author: {
    select: {
      id: true,
      username: true,
      avatar: true,
      role: true
    }
  },
  category: {
    select: {
      id: true,
      name: true,
      slug: true
    }
  }
} as const satisfies Prisma.CourseSelect

export type LearningPathCoursePayload = Prisma.CourseGetPayload<{
  select: typeof LEARNING_PATH_COURSE_SELECT
}>

export const LEARNING_PATH_WITH_ITEMS_INCLUDE = {
  items: {
    orderBy: {
      stepOrder: 'asc' as const
    }
  }
} as const satisfies Prisma.LearningPathInclude

export type LearningPathWithItemsPayload = Prisma.LearningPathGetPayload<{
  include: typeof LEARNING_PATH_WITH_ITEMS_INCLUDE
}>

export interface CreateLearningPathItemRepoInput {
  courseId: string
  stepOrder: number
  stageIndex: number
  stageLabel: string
  estimatedHours: number
  relevanceScore: number
  explanation: string
}

export interface CreateLearningPathRepoInput {
  userId: string
  targetGoal: string | null
  currentLevel: string
  weeklyHours: number
  preferredCategoryNames: string[]
  preferredTopics: string[]
  strategyUsed: string
  items: CreateLearningPathItemRepoInput[]
}

export interface UserCourseEnrollmentSignal {
  courseId: string
  progress: number
  status: string
  completedAt: Date | null
}

export interface UserCourseCertificateSignal {
  courseId: string
  issuedAt: Date
}

const CONTEXT_COURSE_SELECT = {
  id: true,
  level: true,
  category: {
    select: {
      name: true,
      isDestroyed: true
    }
  }
} as const satisfies Prisma.CourseSelect

export interface LearnerContextCourseMeta {
  id: string
  level: string
  category: {
    name: string
    isDestroyed: boolean
  } | null
}

export interface LearnerContextSignals {
  enrollments: Array<{
    courseId: string
    progress: number
    status: string
    completedAt: Date | null
    course: LearnerContextCourseMeta
  }>
  certificates: Array<{
    courseId: string
    issuedAt: Date
    course: LearnerContextCourseMeta
  }>
  ratings: Array<{
    courseId: string
    rate: number
    course: LearnerContextCourseMeta
  }>
  favorites: Array<{
    courseId: string
    course: LearnerContextCourseMeta
  }>
}

/**
 * Queries enrollments, certificates, ratings, and favorites joined with approved
 * non-destroyed course level and category metadata to derive learner path context.
 */
export const findLearnerContextSignals = async (
  userId: string,
  tx?: PrismaTransactionClient
): Promise<LearnerContextSignals> => {
  const client = tx ?? prisma
  const activeCourseFilter = {
    status: CourseStatus.APPROVED,
    isDestroyed: false
  }

  const [enrollments, certificates, ratings, favorites] = await Promise.all([
    client.enrollment.findMany({
      where: { userId, course: activeCourseFilter },
      select: {
        courseId: true,
        progress: true,
        status: true,
        completedAt: true,
        course: { select: CONTEXT_COURSE_SELECT }
      }
    }),
    client.certificate.findMany({
      where: { userId, course: activeCourseFilter },
      select: {
        courseId: true,
        issuedAt: true,
        course: { select: CONTEXT_COURSE_SELECT }
      }
    }),
    client.rating.findMany({
      where: { userId, status: 'ACTIVE', course: activeCourseFilter },
      select: {
        courseId: true,
        rate: true,
        course: { select: CONTEXT_COURSE_SELECT }
      }
    }),
    client.favoriteCourse.findMany({
      where: { userId, course: activeCourseFilter },
      select: {
        courseId: true,
        course: { select: CONTEXT_COURSE_SELECT }
      }
    })
  ])

  return { enrollments, certificates, ratings, favorites }
}

/**
 * Single batched lookup for approved, non-destroyed courses with active categories.
 * Strictly omits instructor PII (author.email).
 */
export const findApprovedCoursesByIdsForLearningPath = async (
  courseIds: string[],
  tx?: PrismaTransactionClient
): Promise<LearningPathCoursePayload[]> => {
  if (courseIds.length === 0) {
    return []
  }
  const client = tx ?? prisma
  return client.course.findMany({
    where: {
      id: { in: courseIds },
      status: CourseStatus.APPROVED,
      isDestroyed: false,
      categoryId: { not: null },
      category: {
        isDestroyed: false
      }
    },
    select: LEARNING_PATH_COURSE_SELECT
  })
}

/**
 * Batched lookup of enrollments and certificates for a user across a specific set of courses.
 */
export const findUserCourseProgressSignals = async (
  userId: string,
  courseIds: string[],
  tx?: PrismaTransactionClient
): Promise<{
  enrollments: UserCourseEnrollmentSignal[]
  certificates: UserCourseCertificateSignal[]
}> => {
  if (courseIds.length === 0) {
    return { enrollments: [], certificates: [] }
  }
  const client = tx ?? prisma
  const [enrollments, certificates] = await Promise.all([
    client.enrollment.findMany({
      where: {
        userId,
        courseId: { in: courseIds }
      },
      select: {
        courseId: true,
        progress: true,
        status: true,
        completedAt: true
      }
    }),
    client.certificate.findMany({
      where: {
        userId,
        courseId: { in: courseIds }
      },
      select: {
        courseId: true,
        issuedAt: true
      }
    })
  ])

  return { enrollments, certificates }
}

/**
 * Atomically deactivates any existing active LearningPath for `userId`
 * and creates a new active LearningPath with its ordered LearningPathItem rows.
 */
export const replaceActiveLearningPath = async (
  input: CreateLearningPathRepoInput,
  tx?: PrismaTransactionClient
): Promise<LearningPathWithItemsPayload> => {
  const execute = async (client: PrismaTransactionClient): Promise<LearningPathWithItemsPayload> => {
    await client.learningPath.updateMany({
      where: {
        userId: input.userId,
        isActive: true
      },
      data: {
        isActive: false
      }
    })

    return client.learningPath.create({
      data: {
        userId: input.userId,
        targetGoal: input.targetGoal,
        currentLevel: input.currentLevel,
        weeklyHours: input.weeklyHours,
        preferredCategoryNames: input.preferredCategoryNames,
        preferredTopics: input.preferredTopics,
        strategyUsed: input.strategyUsed,
        isActive: true,
        items: {
          create: input.items.map((item) => ({
            courseId: item.courseId,
            stepOrder: item.stepOrder,
            stageIndex: item.stageIndex,
            stageLabel: item.stageLabel,
            estimatedHours: item.estimatedHours,
            relevanceScore: item.relevanceScore,
            explanation: item.explanation
          }))
        }
      },
      include: LEARNING_PATH_WITH_ITEMS_INCLUDE
    })
  }

  if (tx) {
    return execute(tx)
  }

  return prisma.$transaction((transactionClient) => execute(transactionClient))
}

/**
 * Finds the currently active LearningPath for a user, with items ordered by stepOrder ASC.
 */
export const findActiveLearningPathByUserId = async (
  userId: string,
  tx?: PrismaTransactionClient
): Promise<LearningPathWithItemsPayload | null> => {
  const client = tx ?? prisma
  return client.learningPath.findFirst({
    where: {
      userId,
      isActive: true
    },
    orderBy: {
      createdAt: 'desc'
    },
    include: LEARNING_PATH_WITH_ITEMS_INCLUDE
  })
}

/**
 * Deletes a LearningPath only if it belongs to the specified userId (strict ownership isolation).
 * Cascade-deletes child LearningPathItem rows via foreign key constraint.
 */
export const deleteLearningPathByIdAndUserId = async (
  pathId: string,
  userId: string,
  tx?: PrismaTransactionClient
): Promise<boolean> => {
  const client = tx ?? prisma
  const result = await client.learningPath.deleteMany({
    where: {
      id: pathId,
      userId
    }
  })
  return result.count > 0
}
