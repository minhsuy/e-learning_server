import express from 'express'
import {
  createCourseByTeacherController,
  deleteCourseByTeacherController,
  getCoursesByTeacherController,
  updateCourseByTeacherController
} from '~/controller/teacher.controller'
import {
  getCoursePerformanceController,
  getTeacherCoursesStatsController,
  getTeacherEnrollmentStatsController,
  getTeacherLearningStatsController,
  getTeacherOverviewController,
  getTeacherRevenueController
} from '~/controller/teacherStatistic.controller'
import {
  configureDailyScheduleController,
  configureWeeklyScheduleController,
  generateTeacherLinkTokenController,
  getTeacherSchedulesController,
  getTeacherTelegramStatusController,
  pauseTeacherSchedulesController,
  unlinkTeacherTelegramController
} from '~/controller/telegramTeacher.controller'
import { linkTokenRateLimiter } from '~/middlewares/telegramTeacher.middleware'
import {
  courseIdValidator,
  createCourseValidator,
  listPublicCoursesValidator,
  updateCourseValidator
} from '~/middlewares/course.middleware'
import {
  validateCoursePerformanceParam,
  validateCoursesStatsQuery,
  validateEnrollmentStatsQuery,
  validateLearningStatsQuery,
  validateRevenueStatsQuery
} from '~/middlewares/teacherStatistic.middleware'
import {
  getTeacherEarningDetailController,
  getTeacherEarningsListController,
  getTeacherEarningsOverviewController,
  getTeacherEarningsStatsController,
  getTeacherTransactionsController
} from '~/controller/commissionEarnings.controller'
import {
  cancelTeacherPayoutController,
  createTeacherPayoutController,
  getTeacherPayoutDetailController,
  getTeacherPayoutSummaryController,
  getTeacherPayoutsListController
} from '~/controller/teacherPayout.controller'
import {
  setCommissionNoStoreHeader,
  validateCancelTeacherPayoutRequest,
  validateCreateTeacherPayoutRequest,
  validateTeacherEarningDetailRequest,
  validateTeacherEarningsListRequest,
  validateTeacherEarningsOverviewRequest,
  validateTeacherEarningsStatsRequest,
  validateTeacherPayoutDetailRequest,
  validateTeacherPayoutSummaryRequest,
  validateTeacherPayoutsListRequest,
  validateTeacherTransactionsRequest
} from '~/middlewares/commission.middleware'
import { handleValidationErrors } from '~/middlewares/validate'
import { isTeacher } from '~/middlewares/verifyRole'
import { verifyAccessToken } from '~/middlewares/verifyToken'

const teacherRouter = express.Router()

// ==========================================
// TEACHER TELEGRAM BOT LINKING ENDPOINTS (TG-02A)
// ==========================================

// 1. POST /api/teacher/telegram/link-token (Generate 15-min linking token & deep link)
teacherRouter.post(
  '/telegram/link-token',
  verifyAccessToken,
  isTeacher,
  linkTokenRateLimiter,
  generateTeacherLinkTokenController
)

// 2. GET /api/teacher/telegram/status (Check linking status)
teacherRouter.get('/telegram/status', verifyAccessToken, isTeacher, getTeacherTelegramStatusController)

// 3. DELETE /api/teacher/telegram/unlink (Unlink Telegram account)
teacherRouter.delete('/telegram/unlink', verifyAccessToken, isTeacher, unlinkTeacherTelegramController)

// ==========================================
// TEACHER TELEGRAM REPORT SCHEDULING (TG-05)
// ==========================================

// 4. GET /api/teacher/telegram/schedules (Get all schedules & link summary)
teacherRouter.get('/telegram/schedules', verifyAccessToken, isTeacher, getTeacherSchedulesController)

// 5. PUT /api/teacher/telegram/schedules/daily (Configure / toggle Daily Report)
teacherRouter.put('/telegram/schedules/daily', verifyAccessToken, isTeacher, configureDailyScheduleController)

// 6. PUT /api/teacher/telegram/schedules/weekly (Configure / toggle Weekly Report)
teacherRouter.put('/telegram/schedules/weekly', verifyAccessToken, isTeacher, configureWeeklyScheduleController)

// 7. POST /api/teacher/telegram/schedules/pause (Pause all schedules)
teacherRouter.post('/telegram/schedules/pause', verifyAccessToken, isTeacher, pauseTeacherSchedulesController)

// ==========================================
// TEACHER STATISTICS ENDPOINTS
// ==========================================

// 1. GET /api/teacher/statistics/overview
teacherRouter.get('/statistics/overview', verifyAccessToken, isTeacher, getTeacherOverviewController)

// 2. GET /api/teacher/statistics/revenue
teacherRouter.get(
  '/statistics/revenue',
  verifyAccessToken,
  isTeacher,
  validateRevenueStatsQuery,
  handleValidationErrors,
  getTeacherRevenueController
)

// 3. GET /api/teacher/statistics/courses
teacherRouter.get(
  '/statistics/courses',
  verifyAccessToken,
  isTeacher,
  validateCoursesStatsQuery,
  handleValidationErrors,
  getTeacherCoursesStatsController
)

// 4. GET /api/teacher/statistics/enrollments
teacherRouter.get(
  '/statistics/enrollments',
  verifyAccessToken,
  isTeacher,
  validateEnrollmentStatsQuery,
  handleValidationErrors,
  getTeacherEnrollmentStatsController
)

// 5. GET /api/teacher/statistics/learning
teacherRouter.get(
  '/statistics/learning',
  verifyAccessToken,
  isTeacher,
  validateLearningStatsQuery,
  handleValidationErrors,
  getTeacherLearningStatsController
)

// 6. GET /api/teacher/statistics/course-performance/:courseId
teacherRouter.get(
  '/statistics/course-performance/:courseId',
  verifyAccessToken,
  isTeacher,
  validateCoursePerformanceParam,
  handleValidationErrors,
  getCoursePerformanceController
)

// ==========================================
// TEACHER COURSE MANAGEMENT ENDPOINTS
// ==========================================

// Create new course (Teacher) POST /api/teacher/courses/
teacherRouter.post(
  '/courses/',
  verifyAccessToken,
  isTeacher,
  createCourseValidator,
  handleValidationErrors,
  createCourseByTeacherController
)

// Update course (Teacher) PUT /api/teacher/courses/:id
teacherRouter.put(
  '/courses/:id',
  verifyAccessToken,
  isTeacher,
  updateCourseValidator,
  handleValidationErrors,
  updateCourseByTeacherController
)

// Delete course (Teacher) DELETE /api/teacher/courses/:id
teacherRouter.delete(
  '/courses/:id',
  verifyAccessToken,
  isTeacher,
  courseIdValidator,
  handleValidationErrors,
  deleteCourseByTeacherController
)

// Get list course by teacher GET /api/teacher/courses/
teacherRouter.get(
  '/courses/',
  verifyAccessToken,
  isTeacher,
  listPublicCoursesValidator,
  handleValidationErrors,
  getCoursesByTeacherController
)

// ==========================================
// TEACHER EARNINGS ENDPOINTS (STEP 09.4)
// CRITICAL: Static paths MUST be mounted BEFORE parameterized `/earnings/:id`
// ==========================================

// 1. GET /api/teacher/earnings/overview
teacherRouter.get(
  '/earnings/overview',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isTeacher,
  validateTeacherEarningsOverviewRequest,
  getTeacherEarningsOverviewController
)

// 2. GET /api/teacher/earnings/statistics
teacherRouter.get(
  '/earnings/statistics',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isTeacher,
  validateTeacherEarningsStatsRequest,
  getTeacherEarningsStatsController
)

// 3. GET /api/teacher/earnings/transactions
teacherRouter.get(
  '/earnings/transactions',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isTeacher,
  validateTeacherTransactionsRequest,
  getTeacherTransactionsController
)

// 4. GET /api/teacher/earnings
teacherRouter.get(
  '/earnings',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isTeacher,
  validateTeacherEarningsListRequest,
  getTeacherEarningsListController
)

// 5. GET /api/teacher/earnings/:id
teacherRouter.get(
  '/earnings/:id',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isTeacher,
  validateTeacherEarningDetailRequest,
  getTeacherEarningDetailController
)

// ==========================================
// TEACHER PAYOUT ENDPOINTS (STEP 10.2)
// CRITICAL: `/payouts/summary` MUST be mounted BEFORE `/payouts` and `/payouts/:id`
// ==========================================

// 1. GET /api/teacher/payouts/summary
teacherRouter.get(
  '/payouts/summary',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isTeacher,
  validateTeacherPayoutSummaryRequest,
  getTeacherPayoutSummaryController
)

// 2. GET /api/teacher/payouts
teacherRouter.get(
  '/payouts',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isTeacher,
  validateTeacherPayoutsListRequest,
  getTeacherPayoutsListController
)

// 3. POST /api/teacher/payouts
teacherRouter.post(
  '/payouts',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isTeacher,
  validateCreateTeacherPayoutRequest,
  createTeacherPayoutController
)

// 4. GET /api/teacher/payouts/:id
teacherRouter.get(
  '/payouts/:id',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isTeacher,
  validateTeacherPayoutDetailRequest,
  getTeacherPayoutDetailController
)

// 5. POST /api/teacher/payouts/:id/cancel
teacherRouter.post(
  '/payouts/:id/cancel',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isTeacher,
  validateCancelTeacherPayoutRequest,
  cancelTeacherPayoutController
)

export default teacherRouter
