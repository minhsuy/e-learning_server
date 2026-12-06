import {
  CourseStatus,
  EOrderStatus,
  EPaymentMethod,
  EPaymentTransactionStatus,
  EPaymentWebhookStatus,
  Prisma,
  UserRole
} from '@prisma/client'
import { prisma, PrismaTransactionClient } from '~/config/prisma'
import {
  DEFAULT_REPORTING_TIMEZONE,
  Granularity,
  resolveAnalyticsDateRange,
  TimeBasis,
  zeroFillTimeline
} from '~/utils/dateAnalytics'

/**
 * TMDEMY — ADMIN STATISTIC FUNCTIONAL REPOSITORY
 *
 * Implements high-performance database aggregations for Admin Portal:
 * - Financial & Platform Revenue (BE-F9.11-001)
 * - Coupon Platform Analytics (BE-F9.11-005)
 * - All-in-One Dashboard Summary (BE-F9.11-007)
 * - Platform Sales Breakdown by Course and Teacher (STEP 08.2)
 */

export interface AdminFinancialStatsResult {
  grossRevenue: number
  netRevenue: number
  totalOrders: number
  completedOrders: number
  pendingOrders: number
  rejectedOrders: number
  averageOrderValue: number
  revenueByMonth: Array<{
    month: string
    revenue: number
    orderCount: number
  }>
  // Additive non-breaking fields for Step 08.2
  paidOrders?: number
  freeOrders?: number
  totalDiscount?: number
  reporting?: {
    timeBasis: string
    timezone: string
    startDate: string | null
    endDate: string | null
    granularity: string
    legacyEstimatedOrders: number
    undatedLegacyOrders: number
  }
  methodBreakdown?: Array<{
    paymentMethod: string
    completedOrders: number
    revenue: number
  }>
  revenueTimeline?: Array<{
    date: string
    revenue: number
    orderCount: number
    ordersCount: number
  }>
}

export interface AdminCouponStatsResult {
  totalCoupons: number
  activeCoupons: number
  expiredCoupons: number
  disabledCoupons: number
  totalUsageCount: number
  totalDiscountAmount: number
}

export interface AdminDashboardSummaryResult {
  counts: {
    totalUsers: number
    totalStudents: number
    totalTeachers: number
    totalAdmins: number
    totalCourses: number
    pendingCourses: number
    approvedCourses: number
    rejectedCourses: number
    totalOrders: number
    pendingOrders: number
    completedOrders: number
    rejectedOrders: number
    totalComments: number
    manualPendingOrders?: number
    sepayPendingOrders?: number
  }
  financials: {
    totalRevenue: number
    conversionRate: number
  }
  pendingTasks: Array<{
    type: string
    count: number
    actionUrl: string
  }>
  paymentTasks?: {
    reviewCount: number
    retryExhaustedCount: number
  }
  recentUsers: Array<{
    id: string
    fullName: string
    email: string
    role: string
    avatar: string
    createdAt: Date
  }>
}

export interface AdminSalesBreakdownRow {
  id: string | null
  label: string
  revenue: number
  grossSales: number
  discount: number
  completedOrders: number
  paidOrders: number
  freeOrders: number
  courseCount?: number
  teacher?: {
    id: string
    name: string
  } | null
}

export interface AdminSalesBreakdownResult {
  reporting: {
    groupBy: 'course' | 'teacher'
    timeBasis: string
    timezone: string
    startDate: string | null
    endDate: string | null
  }
  rows: AdminSalesBreakdownRow[]
  pagination: {
    page: number
    limit: number
    total: number
    totalPages: number
  }
}

/**
 * 1. Admin Platform Financial Statistics Repo
 */
export const getAdminFinancialStatsRepo = async (
  params: {
    timeRange?: string
    startDate?: string | Date
    endDate?: string | Date
    timeBasis?: string
    timezone?: string
    paymentMethod?: string
    teacherId?: string
    courseId?: string
    granularity?: string
  },
  tx?: PrismaTransactionClient
): Promise<AdminFinancialStatsResult> => {
  const client = tx ?? prisma

  const sStr =
    typeof params.startDate === 'string'
      ? params.startDate
      : params.startDate instanceof Date
        ? params.startDate.toISOString()
        : undefined
  const eStr =
    typeof params.endDate === 'string'
      ? params.endDate
      : params.endDate instanceof Date
        ? params.endDate.toISOString()
        : undefined

  const resolved = resolveAnalyticsDateRange({
    timeRange: params.timeRange,
    startDate: sStr,
    endDate: eStr,
    timeBasis: params.timeBasis,
    timezone: params.timezone,
    granularity: params.granularity
  })

  const { startDate, endDate, granularity, timeBasis, timezone: tz } = resolved

  // Method filter builder (aligned with STEP 08.1 exact enum classification)
  let methodWhere: Prisma.OrderWhereInput = {}
  if (params.paymentMethod && params.paymentMethod !== 'all') {
    const pm = params.paymentMethod.toLowerCase()
    if (pm === 'sepay_bank_transfer') {
      methodWhere = { paymentMethod: EPaymentMethod.SEPAY_BANK_TRANSFER }
    } else if (pm === 'manual_bank_transfer') {
      methodWhere = { paymentMethod: EPaymentMethod.MANUAL_BANK_TRANSFER }
    } else if (pm === 'free') {
      methodWhere = { paymentMethod: EPaymentMethod.FREE }
    } else if (pm === 'legacy_unknown') {
      methodWhere = { paymentMethod: null }
    }
  }

  // Scope filter builder (teacher / course)
  let scopeWhere: Prisma.OrderWhereInput = {}
  if (params.courseId) {
    scopeWhere = { courseId: params.courseId }
  } else if (params.teacherId) {
    scopeWhere = { course: { authorId: params.teacherId } }
  }

  const baseWhere: Prisma.OrderWhereInput = {
    ...methodWhere,
    ...scopeWhere
  }

  // Date filters for completed orders vs all orders
  let completedDateWhere: Prisma.OrderWhereInput = {}
  let legacyEstimatedOrders = 0
  let undatedLegacyOrders = 0

  if (timeBasis === 'recognizedAt') {
    if (startDate && endDate) {
      completedDateWhere = {
        OR: [
          { paidAt: { gte: startDate, lt: endDate } },
          { paidAt: null, createdAt: { gte: startDate, lt: endDate } }
        ]
      }
      legacyEstimatedOrders = await client.order.count({
        where: {
          status: EOrderStatus.COMPLETED,
          paidAt: null,
          createdAt: { gte: startDate, lt: endDate },
          ...baseWhere
        }
      })
    } else {
      legacyEstimatedOrders = await client.order.count({
        where: {
          status: EOrderStatus.COMPLETED,
          paidAt: null,
          ...baseWhere
        }
      })
    }
  } else if (timeBasis === 'paidAt') {
    if (startDate && endDate) {
      completedDateWhere = { paidAt: { gte: startDate, lt: endDate } }
    } else {
      completedDateWhere = { paidAt: { not: null } }
    }
    undatedLegacyOrders = await client.order.count({
      where: {
        status: EOrderStatus.COMPLETED,
        paidAt: null,
        ...baseWhere
      }
    })
  } else if (startDate && endDate) {
    completedDateWhere = { createdAt: { gte: startDate, lt: endDate } }
  }

  const generalDateWhere = startDate && endDate ? { createdAt: { gte: startDate, lt: endDate } } : {}

  const completedWhere: Prisma.OrderWhereInput = {
    status: EOrderStatus.COMPLETED,
    ...baseWhere,
    ...completedDateWhere
  }

  const totalOrdersWhere: Prisma.OrderWhereInput = {
    ...baseWhere,
    ...generalDateWhere
  }

  const pendingWhere: Prisma.OrderWhereInput = {
    status: EOrderStatus.PENDING,
    ...baseWhere,
    ...generalDateWhere
  }

  const rejectedWhere: Prisma.OrderWhereInput = {
    status: EOrderStatus.REJECTED,
    ...baseWhere,
    ...generalDateWhere
  }

  const [completedAgg, totalOrders, pendingOrders, rejectedOrders, freeOrdersCount, methodGroups] = await Promise.all([
    client.order.aggregate({
      where: completedWhere,
      _sum: {
        amount: true,
        total: true,
        discount: true
      },
      _count: {
        id: true
      }
    }),
    client.order.count({ where: totalOrdersWhere }),
    client.order.count({ where: pendingWhere }),
    client.order.count({ where: rejectedWhere }),
    client.order.count({ where: { ...completedWhere, total: 0 } }),
    client.order.groupBy({
      by: ['paymentMethod'],
      where: completedWhere,
      _count: { id: true },
      _sum: { total: true }
    })
  ])

  const completedOrders = completedAgg._count.id || 0
  const grossRevenue = Number(completedAgg._sum.amount || completedAgg._sum.total || 0)
  const netRevenue = Number(completedAgg._sum.total || 0)
  const totalDiscount = Number(completedAgg._sum.discount || 0)
  const averageOrderValue = completedOrders > 0 ? Math.round((netRevenue / completedOrders) * 100) / 100 : 0
  const paidOrders = Math.max(0, completedOrders - freeOrdersCount)

  // Payment Method Breakdown
  const methodBreakdown = methodGroups.map((g) => {
    let methodKey = 'legacy_unknown'
    if (g.paymentMethod === EPaymentMethod.SEPAY_BANK_TRANSFER) methodKey = 'sepay_bank_transfer'
    else if (g.paymentMethod === EPaymentMethod.MANUAL_BANK_TRANSFER) methodKey = 'manual_bank_transfer'
    else if (g.paymentMethod === EPaymentMethod.FREE) methodKey = 'free'

    return {
      paymentMethod: methodKey,
      completedOrders: g._count.id,
      revenue: Number(g._sum.total || 0)
    }
  })

  // SQL date expression for timeline bucketing with timezone conversion
  const targetDateCol =
    timeBasis === 'recognizedAt'
      ? Prisma.sql`COALESCE(o.paid_at, o.created_at)`
      : timeBasis === 'paidAt'
        ? Prisma.sql`o.paid_at`
        : Prisma.sql`o.created_at`

  const truncSql =
    granularity === 'month'
      ? Prisma.sql`DATE_TRUNC('month', (${targetDateCol} AT TIME ZONE 'UTC') AT TIME ZONE ${tz})`
      : Prisma.sql`DATE_TRUNC('day', (${targetDateCol} AT TIME ZONE 'UTC') AT TIME ZONE ${tz})`

  const dateFmt = granularity === 'month' ? 'YYYY-MM' : 'YYYY-MM-DD'

  // Dynamic SQL filters for timeline (columns are UTC timestamp without time zone -> interpret via AT TIME ZONE 'UTC')
  const paidNotNullSql = timeBasis === 'paidAt' ? Prisma.sql`AND o.paid_at IS NOT NULL` : Prisma.empty
  const dateSql =
    startDate && endDate
      ? Prisma.sql`${paidNotNullSql} AND (${targetDateCol} AT TIME ZONE 'UTC') >= ${startDate} AND (${targetDateCol} AT TIME ZONE 'UTC') < ${endDate}`
      : paidNotNullSql

  let methodSql = Prisma.empty
  if (params.paymentMethod && params.paymentMethod !== 'all') {
    const pm = params.paymentMethod.toLowerCase()
    if (pm === 'sepay_bank_transfer') {
      methodSql = Prisma.sql`AND o.payment_method = 'sepay_bank_transfer'::"payment_methods"`
    } else if (pm === 'manual_bank_transfer') {
      methodSql = Prisma.sql`AND o.payment_method = 'manual_bank_transfer'::"payment_methods"`
    } else if (pm === 'free') {
      methodSql = Prisma.sql`AND o.payment_method = 'free'::"payment_methods"`
    } else if (pm === 'legacy_unknown') {
      methodSql = Prisma.sql`AND o.payment_method IS NULL`
    }
  }

  const courseSql = params.courseId ? Prisma.sql`AND o.course_id = ${params.courseId}::uuid` : Prisma.empty
  const teacherSql = params.teacherId ? Prisma.sql`AND c.author_id = ${params.teacherId}::uuid` : Prisma.empty
  const joinCourseForTeacher = params.teacherId ? Prisma.sql`JOIN courses c ON o.course_id = c.id` : Prisma.empty

  const timelineRaw = await client.$queryRaw<Array<{ date: string; revenue: number; orderCount: number }>>`
    SELECT 
      TO_CHAR(${truncSql}, ${dateFmt}) AS "date",
      COALESCE(SUM(o.total), 0)::float AS "revenue",
      COUNT(o.id)::int AS "orderCount"
    FROM orders o
    ${joinCourseForTeacher}
    WHERE o.status = 'completed'::"EOrderStatus"
      ${dateSql}
      ${methodSql}
      ${courseSql}
      ${teacherSql}
    GROUP BY 1
    ORDER BY 1 ASC;
  `

  const filledTimeline = zeroFillTimeline(startDate, endDate, granularity, tz, timelineRaw)

  // Backward-compatible revenueByMonth
  let revenueByMonth: Array<{ month: string; revenue: number; orderCount: number }>
  if (granularity === 'month') {
    revenueByMonth = filledTimeline.map((t) => ({
      month: t.date,
      revenue: t.revenue,
      orderCount: t.orderCount
    }))
  } else {
    // If granularity was 'day', query monthly summary specifically for revenueByMonth
    const monthTruncSql = Prisma.sql`DATE_TRUNC('month', (${targetDateCol} AT TIME ZONE 'UTC') AT TIME ZONE ${tz})`
    const monthlyRaw = await client.$queryRaw<Array<{ month: string; revenue: number; orderCount: number }>>`
      SELECT 
        TO_CHAR(${monthTruncSql}, 'YYYY-MM') AS "month",
        COALESCE(SUM(o.total), 0)::float AS "revenue",
        COUNT(o.id)::int AS "orderCount"
      FROM orders o
      ${joinCourseForTeacher}
      WHERE o.status = 'completed'::"EOrderStatus"
        ${dateSql}
        ${methodSql}
        ${courseSql}
        ${teacherSql}
      GROUP BY 1
      ORDER BY 1 ASC;
    `
    revenueByMonth = monthlyRaw.map((r) => ({
      month: r.month,
      revenue: Number(r.revenue || 0),
      orderCount: Number(r.orderCount || 0)
    }))
  }

  return {
    grossRevenue,
    netRevenue,
    totalOrders,
    completedOrders,
    pendingOrders,
    rejectedOrders,
    averageOrderValue,
    revenueByMonth,
    paidOrders,
    freeOrders: freeOrdersCount,
    totalDiscount,
    reporting: {
      timeBasis,
      timezone: tz,
      startDate: startDate ? startDate.toISOString() : null,
      endDate: endDate ? endDate.toISOString() : null,
      granularity,
      legacyEstimatedOrders,
      undatedLegacyOrders
    },
    methodBreakdown,
    revenueTimeline: filledTimeline
  }
}

/**
 * 2. Admin Coupon Stats Repo
 */
export const getAdminCouponStatsRepo = async (
  tx?: PrismaTransactionClient
): Promise<AdminCouponStatsResult> => {
  const client = tx ?? prisma
  const now = new Date()

  const [totalCoupons, activeCoupons, expiredCoupons, disabledCoupons, usageAgg, discountAgg] = await Promise.all([
    client.coupon.count(),
    client.coupon.count({
      where: {
        active: true,
        OR: [{ endDate: null }, { endDate: { gte: now } }]
      }
    }),
    client.coupon.count({
      where: {
        endDate: { lt: now }
      }
    }),
    client.coupon.count({
      where: {
        active: false
      }
    }),
    client.coupon.aggregate({
      _sum: {
        used: true
      }
    }),
    client.order.aggregate({
      where: {
        status: EOrderStatus.COMPLETED
      },
      _sum: {
        discount: true
      }
    })
  ])

  return {
    totalCoupons,
    activeCoupons,
    expiredCoupons,
    disabledCoupons,
    totalUsageCount: Number(usageAgg._sum.used || 0),
    totalDiscountAmount: Number(discountAgg._sum.discount || 0)
  }
}

/**
 * 3. Admin Dashboard Summary Repo
 */
export const getAdminDashboardSummaryRepo = async (
  tx?: PrismaTransactionClient
): Promise<AdminDashboardSummaryResult> => {
  const client = tx ?? prisma

  const [
    totalUsers,
    totalStudents,
    totalTeachers,
    totalAdmins,
    totalCourses,
    pendingCourses,
    approvedCourses,
    rejectedCourses,
    totalOrders,
    pendingOrders,
    completedOrders,
    rejectedOrders,
    totalComments,
    revenueAgg,
    recentUsersRaw,
    manualPendingOrders,
    sepayPendingOrders,
    reviewCount,
    failedWebhookCount
  ] = await Promise.all([
    client.user.count(),
    client.user.count({ where: { role: UserRole.USER } }),
    client.user.count({ where: { role: UserRole.TEACHER } }),
    client.user.count({ where: { role: UserRole.ADMIN } }),
    client.course.count({ where: { isDestroyed: false } }),
    client.course.count({ where: { isDestroyed: false, status: CourseStatus.PENDING } }),
    client.course.count({ where: { isDestroyed: false, status: CourseStatus.APPROVED } }),
    client.course.count({ where: { isDestroyed: false, status: CourseStatus.REJECTED } }),
    client.order.count(),
    client.order.count({ where: { status: EOrderStatus.PENDING } }),
    client.order.count({ where: { status: EOrderStatus.COMPLETED } }),
    client.order.count({ where: { status: EOrderStatus.REJECTED } }),
    client.comment.count(),
    client.order.aggregate({
      where: { status: EOrderStatus.COMPLETED },
      _sum: { total: true }
    }),
    client.user.findMany({
      take: 5,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        username: true,
        email: true,
        role: true,
        avatar: true,
        createdAt: true
      }
    }),
    // Actionable manual pending orders:
    client.order.count({
      where: {
        status: EOrderStatus.PENDING,
        OR: [{ paymentMethod: EPaymentMethod.MANUAL_BANK_TRANSFER }, { paymentMethod: null }]
      }
    }),
    // Automated SePay pending orders:
    client.order.count({
      where: {
        status: EOrderStatus.PENDING,
        paymentMethod: EPaymentMethod.SEPAY_BANK_TRANSFER
      }
    }),
    // Review transactions:
    client.paymentTransaction.count({
      where: {
        status: EPaymentTransactionStatus.PENDING_MANUAL_REVIEW
      }
    }),
    // Failed / retry-exhausted webhook events:
    client.paymentWebhookEvent.count({
      where: {
        status: EPaymentWebhookStatus.FAILED
      }
    })
  ])

  const totalRevenue = Number(revenueAgg._sum.total || 0)
  const conversionRate = totalOrders > 0 ? Math.round((completedOrders / totalOrders) * 1000) / 10 : 0

  const pendingTasks: Array<{ type: string; count: number; actionUrl: string }> = [
    {
      type: 'course_approval',
      count: pendingCourses,
      actionUrl: '/admin/courses?status=pending'
    },
    {
      type: 'order_fulfillment',
      count: manualPendingOrders, // Only manual orders need admin fulfillment!
      actionUrl: '/admin/orders?status=pending'
    }
  ]

  if (reviewCount > 0) {
    pendingTasks.push({
      type: 'payment_review',
      count: reviewCount,
      actionUrl: '/admin/orders?status=manual_review'
    })
  }

  const recentUsers = recentUsersRaw.map((u) => ({
    id: u.id,
    fullName: u.username,
    email: u.email,
    role: (u.role || 'user').toLowerCase(),
    avatar: u.avatar || '',
    createdAt: u.createdAt
  }))

  return {
    counts: {
      totalUsers,
      totalStudents,
      totalTeachers,
      totalAdmins,
      totalCourses,
      pendingCourses,
      approvedCourses,
      rejectedCourses,
      totalOrders,
      pendingOrders,
      completedOrders,
      rejectedOrders,
      totalComments,
      manualPendingOrders,
      sepayPendingOrders
    },
    financials: {
      totalRevenue,
      conversionRate
    },
    pendingTasks,
    paymentTasks: {
      reviewCount,
      retryExhaustedCount: failedWebhookCount
    },
    recentUsers
  }
}

/**
 * 4. Admin Sales Breakdown by Course or Teacher (STEP 08.2)
 */
export const getAdminSalesBreakdownRepo = async (
  params: {
    groupBy: 'course' | 'teacher'
    timeRange?: string
    startDate?: string | Date
    endDate?: string | Date
    timeBasis?: string
    timezone?: string
    paymentMethod?: string
    page?: number
    limit?: number
    sortBy?: 'revenue' | 'completedOrders' | 'grossSales'
    order?: 'asc' | 'desc'
  },
  tx?: PrismaTransactionClient
): Promise<AdminSalesBreakdownResult> => {
  const client = tx ?? prisma
  const { groupBy, page = 1, limit = 10, sortBy = 'revenue', order = 'desc' } = params
  const offset = (page - 1) * limit

  const sStr =
    typeof params.startDate === 'string'
      ? params.startDate
      : params.startDate instanceof Date
        ? params.startDate.toISOString()
        : undefined
  const eStr =
    typeof params.endDate === 'string'
      ? params.endDate
      : params.endDate instanceof Date
        ? params.endDate.toISOString()
        : undefined

  const resolved = resolveAnalyticsDateRange({
    timeRange: params.timeRange,
    startDate: sStr,
    endDate: eStr,
    timeBasis: params.timeBasis,
    timezone: params.timezone
  })

  const { startDate, endDate, timeBasis, timezone: tz } = resolved

  const targetDateCol =
    timeBasis === 'recognizedAt'
      ? Prisma.sql`COALESCE(o.paid_at, o.created_at)`
      : timeBasis === 'paidAt'
        ? Prisma.sql`o.paid_at`
        : Prisma.sql`o.created_at`

  const paidNotNullSql = timeBasis === 'paidAt' ? Prisma.sql`AND o.paid_at IS NOT NULL` : Prisma.empty
  const dateSql =
    startDate && endDate
      ? Prisma.sql`${paidNotNullSql} AND (${targetDateCol} AT TIME ZONE 'UTC') >= ${startDate} AND (${targetDateCol} AT TIME ZONE 'UTC') < ${endDate}`
      : paidNotNullSql

  let methodSql = Prisma.empty
  if (params.paymentMethod && params.paymentMethod !== 'all') {
    const pm = params.paymentMethod.toLowerCase()
    if (pm === 'sepay_bank_transfer') {
      methodSql = Prisma.sql`AND o.payment_method = 'sepay_bank_transfer'::"payment_methods"`
    } else if (pm === 'manual_bank_transfer') {
      methodSql = Prisma.sql`AND o.payment_method = 'manual_bank_transfer'::"payment_methods"`
    } else if (pm === 'free') {
      methodSql = Prisma.sql`AND o.payment_method = 'free'::"payment_methods"`
    } else if (pm === 'legacy_unknown') {
      methodSql = Prisma.sql`AND o.payment_method IS NULL`
    }
  }

  const isAsc = String(order).toLowerCase() === 'asc'
  let orderColSql = Prisma.sql`"revenue" DESC, "id" ASC NULLS LAST`
  if (sortBy === 'completedOrders') {
    orderColSql = isAsc
      ? Prisma.sql`"completedOrders" ASC, "id" ASC NULLS LAST`
      : Prisma.sql`"completedOrders" DESC, "id" ASC NULLS LAST`
  } else if (sortBy === 'grossSales') {
    orderColSql = isAsc
      ? Prisma.sql`"grossSales" ASC, "id" ASC NULLS LAST`
      : Prisma.sql`"grossSales" DESC, "id" ASC NULLS LAST`
  } else {
    orderColSql = isAsc
      ? Prisma.sql`"revenue" ASC, "id" ASC NULLS LAST`
      : Prisma.sql`"revenue" DESC, "id" ASC NULLS LAST`
  }

  if (groupBy === 'teacher') {
    // Grouping by Teacher
    const [rawRows, countRes] = await Promise.all([
      client.$queryRaw<
        Array<{
          id: string | null
          label: string
          courseCount: number
          revenue: number
          grossSales: number
          discount: number
          completedOrders: number
          paidOrders: number
          freeOrders: number
        }>
      >`
        SELECT 
          u.id AS "id",
          COALESCE(u.username, '(Hệ thống)') AS "label",
          COUNT(DISTINCT c.id)::int AS "courseCount",
          COALESCE(SUM(o.total), 0)::float AS "revenue",
          COALESCE(SUM(o.amount), 0)::float AS "grossSales",
          COALESCE(SUM(o.discount), 0)::float AS "discount",
          COUNT(o.id)::int AS "completedOrders",
          COUNT(CASE WHEN o.total > 0 THEN 1 END)::int AS "paidOrders",
          COUNT(CASE WHEN o.total = 0 THEN 1 END)::int AS "freeOrders"
        FROM orders o
        JOIN courses c ON o.course_id = c.id
        LEFT JOIN users u ON c.author_id = u.id
        WHERE o.status = 'completed'::"EOrderStatus"
          ${dateSql}
          ${methodSql}
        GROUP BY u.id, u.username
        ORDER BY ${orderColSql}
        LIMIT ${limit} OFFSET ${offset};
      `,
      client.$queryRaw<Array<{ total: number }>>`
        SELECT COUNT(DISTINCT c.author_id)::int AS "total"
        FROM orders o
        JOIN courses c ON o.course_id = c.id
        WHERE o.status = 'completed'::"EOrderStatus"
          ${dateSql}
          ${methodSql};
      `
    ])

    const total = Number(countRes[0]?.total || 0)
    const totalPages = Math.ceil(total / limit) || 1

    return {
      reporting: {
        groupBy: 'teacher',
        timeBasis,
        timezone: tz,
        startDate: startDate ? startDate.toISOString() : null,
        endDate: endDate ? endDate.toISOString() : null
      },
      rows: rawRows.map((r) => ({
        id: r.id,
        label: r.label,
        courseCount: Number(r.courseCount || 0),
        revenue: Number(r.revenue || 0),
        grossSales: Number(r.grossSales || 0),
        discount: Number(r.discount || 0),
        completedOrders: Number(r.completedOrders || 0),
        paidOrders: Number(r.paidOrders || 0),
        freeOrders: Number(r.freeOrders || 0)
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages
      }
    }
  }

  // Default: groupBy === 'course'
  const [rawRows, countRes] = await Promise.all([
    client.$queryRaw<
      Array<{
        id: string | null
        label: string
        teacherId: string | null
        teacherName: string | null
        revenue: number
        grossSales: number
        discount: number
        completedOrders: number
        paidOrders: number
        freeOrders: number
      }>
    >`
      SELECT 
        c.id AS "id",
        COALESCE(c.title, '(Đơn hàng không gắn khóa học)') AS "label",
        u.id AS "teacherId",
        u.username AS "teacherName",
        COALESCE(SUM(o.total), 0)::float AS "revenue",
        COALESCE(SUM(o.amount), 0)::float AS "grossSales",
        COALESCE(SUM(o.discount), 0)::float AS "discount",
        COUNT(o.id)::int AS "completedOrders",
        COUNT(CASE WHEN o.total > 0 THEN 1 END)::int AS "paidOrders",
        COUNT(CASE WHEN o.total = 0 THEN 1 END)::int AS "freeOrders"
      FROM orders o
      LEFT JOIN courses c ON o.course_id = c.id
      LEFT JOIN users u ON c.author_id = u.id
      WHERE o.status = 'completed'::"EOrderStatus"
        ${dateSql}
        ${methodSql}
      GROUP BY c.id, c.title, u.id, u.username
      ORDER BY ${orderColSql}
      LIMIT ${limit} OFFSET ${offset};
    `,
    client.$queryRaw<Array<{ total: number }>>`
      SELECT COUNT(DISTINCT COALESCE(o.course_id::text, '__ORPHAN__'))::int AS "total"
      FROM orders o
      WHERE o.status = 'completed'::"EOrderStatus"
        ${dateSql}
        ${methodSql};
    `
  ])

  const total = Number(countRes[0]?.total || 0)
  const totalPages = Math.ceil(total / limit) || 1

  return {
    reporting: {
      groupBy: 'course',
      timeBasis,
      timezone: tz,
      startDate: startDate ? startDate.toISOString() : null,
      endDate: endDate ? endDate.toISOString() : null
    },
    rows: rawRows.map((r) => ({
      id: r.id,
      label: r.label,
      revenue: Number(r.revenue || 0),
      grossSales: Number(r.grossSales || 0),
      discount: Number(r.discount || 0),
      completedOrders: Number(r.completedOrders || 0),
      paidOrders: Number(r.paidOrders || 0),
      freeOrders: Number(r.freeOrders || 0),
      teacher: r.teacherId
        ? {
            id: r.teacherId,
            name: r.teacherName || ''
          }
        : null
    })),
    pagination: {
      page,
      limit,
      total,
      totalPages
    }
  }
}
