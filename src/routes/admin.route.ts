import express, { Request, Response } from 'express'
import {
  createCourseByAdminController,
  createTeacherController,
  deleteCourseByAdminController,
  deleteUserByAdminController,
  getAllUsersController,
  getCoursesByAdminController,
  updateCourseByAdminController,
  updateCourseStatusForTeacherController,
  updateUserByAdminController
} from '~/controller/admin.controller'
import {
  createCategoryController,
  deleteCategoryController,
  updateCategoryController
} from '~/controller/category.controller'
import { getUserDetailController } from '~/controller/user.controller'
import {
  createTeacherValidator,
  getAdminFinancialStatsValidator,
  getAdminSalesBreakdownValidator,
  getAllUsersValidator,
  getUserDetailValidator,
  updateUserByAdminValidator
} from '~/middlewares/admin.middleware'
import {
  getAdminCouponStatsController,
  getAdminDashboardSummaryController,
  getAdminFinancialStatsController,
  getAdminSalesBreakdownController
} from '~/controller/adminStatistic.controller'
import {
  categoryIdValidator,
  createCategoryValidator,
  updateCategoryValidator
} from '~/middlewares/category.middleware'
import {
  courseIdValidator,
  createCourseValidator,
  listPublicCoursesValidator,
  updateCourseByAdminValidator,
  updateCourseStatusValidator
} from '~/middlewares/course.middleware'
import {
  createAdminCommissionPolicyController,
  getAdminCommissionActivationController,
  getAdminCommissionPoliciesController,
  getAdminEarningDetailController,
  getAdminEarningsListController,
  getAdminEarningsReconciliationController,
  getAdminEarningsStatsController,
  getAdminTeacherEarningsController,
  setAdminCommissionActivationController
} from '~/controller/commissionEarnings.controller'
import {
  approveAdminPayoutController,
  getAdminPayoutDetailController,
  getAdminPayoutSummaryController,
  getAdminPayoutsListController,
  markAdminPayoutPaidController,
  rejectAdminPayoutController
} from '~/controller/teacherPayout.controller'
import {
  generateAdminLinkTokenController,
  getAdminTelegramStatusController,
  unlinkAdminTelegramController
} from '~/controller/telegramTeacher.controller'
import { linkTokenRateLimiter } from '~/middlewares/telegramTeacher.middleware'
import {
  setCommissionNoStoreHeader,
  validateAdminApprovePayoutRequest,
  validateAdminCreatePolicyRequest,
  validateAdminEarningDetailRequest,
  validateAdminEarningsListRequest,
  validateAdminEarningsStatsRequest,
  validateAdminGetActivationRequest,
  validateAdminListPoliciesRequest,
  validateAdminMarkPayoutPaidRequest,
  validateAdminPayoutDetailRequest,
  validateAdminPayoutSummaryRequest,
  validateAdminPayoutsListRequest,
  validateAdminReconciliationRequest,
  validateAdminRejectPayoutRequest,
  validateAdminSetActivationRequest,
  validateAdminTeacherEarningsRequest
} from '~/middlewares/commission.middleware'
import { handleValidationErrors } from '~/middlewares/validate'
import { isAdmin } from '~/middlewares/verifyRole'
import { verifyAccessToken } from '~/middlewares/verifyToken'

const adminRouter = express.Router()
// -------- USER ---------------------------------------------------------------------------------------
// Get all users  GET /api/admin/users
adminRouter.get(
  '/users',
  verifyAccessToken,
  isAdmin,
  getAllUsersValidator,
  handleValidationErrors,
  getAllUsersController
)

// Get detail user GET /api/admin/users/:id

adminRouter.get(
  '/users/:id',
  verifyAccessToken,
  isAdmin,
  getUserDetailValidator,
  handleValidationErrors,
  getUserDetailController
)

// PUT/PATCH /api/admin/users/:id
adminRouter.put(
  '/users/:id',
  verifyAccessToken,
  isAdmin,
  updateUserByAdminValidator,
  handleValidationErrors,
  updateUserByAdminController
)

adminRouter.patch(
  '/users/:id',
  verifyAccessToken,
  isAdmin,
  updateUserByAdminValidator,
  handleValidationErrors,
  updateUserByAdminController
)

// DELETE /api/admin/users/:id
adminRouter.delete(
  '/users/:id',
  verifyAccessToken,
  isAdmin,
  getUserDetailValidator,
  handleValidationErrors,
  deleteUserByAdminController
)

// POST /api/admin/users  (chỉ tạo teacher)
adminRouter.post(
  '/users',
  verifyAccessToken,
  isAdmin,
  createTeacherValidator,
  handleValidationErrors,
  createTeacherController
)

// --------- COURSE --------------------------------------------------------------------------------------

// add course by admin   POST /api/admin/courses
adminRouter.post(
  '/courses',
  verifyAccessToken,
  isAdmin,
  createCourseValidator,
  handleValidationErrors,
  createCourseByAdminController
)

// update course by admin PUT /api/admin/courses/:id
adminRouter.put(
  '/courses/:id',
  verifyAccessToken,
  isAdmin,
  updateCourseByAdminValidator,
  handleValidationErrors,
  updateCourseByAdminController
)

// delete course by admin DELETE /api/admin/courses/:id
adminRouter.delete(
  '/courses/:id',
  verifyAccessToken,
  isAdmin,
  courseIdValidator,
  handleValidationErrors,
  deleteCourseByAdminController
)

// get all course by admin GET /api/admin/courses

adminRouter.get(
  '/courses',
  verifyAccessToken,
  isAdmin,
  listPublicCoursesValidator,
  handleValidationErrors,
  getCoursesByAdminController
)

// Update status course for teacher
adminRouter.patch(
  '/courses/teacher/:id',
  verifyAccessToken,
  isAdmin,
  updateCourseStatusValidator,
  handleValidationErrors,
  updateCourseStatusForTeacherController
)

// -------- CATEGORY  ---------------------------------------------------------------------------------------

// CREATE CATEGORY  POST /api/admin/categories
adminRouter.post(
  '/categories/',
  verifyAccessToken,
  isAdmin,
  createCategoryValidator,
  handleValidationErrors,
  createCategoryController
)

// DELETE CATEGORY DELETE /api/admin/categories/:id

adminRouter.delete(
  '/categories/:id',
  verifyAccessToken,
  isAdmin,
  categoryIdValidator,
  handleValidationErrors,
  deleteCategoryController
)

// UPDATE CATEGORY PUT /api/admin/categories/:id
adminRouter.put(
  '/categories/:id',
  verifyAccessToken,
  isAdmin,
  updateCategoryValidator,
  handleValidationErrors,
  updateCategoryController
)

// --------- STATISTICS & DASHBOARD (BE-F9.11-001, BE-F9.11-005, BE-F9.11-007) ---------

// GET /api/admin/statistics/financial
adminRouter.get(
  '/statistics/financial',
  verifyAccessToken,
  isAdmin,
  getAdminFinancialStatsValidator,
  handleValidationErrors,
  getAdminFinancialStatsController
)

// GET /api/admin/statistics/sales (STEP 08.2: Course/Teacher Sales Breakdown)
adminRouter.get(
  '/statistics/sales',
  verifyAccessToken,
  isAdmin,
  getAdminSalesBreakdownValidator,
  handleValidationErrors,
  getAdminSalesBreakdownController
)

// GET /api/admin/dashboard/summary
adminRouter.get('/dashboard/summary', verifyAccessToken, isAdmin, getAdminDashboardSummaryController)

// GET /api/admin/coupons/statistics
adminRouter.get('/coupons/statistics', verifyAccessToken, isAdmin, getAdminCouponStatsController)

// --------- COMMISSION & EARNINGS MANAGEMENT (STEP 09.4) ---------
// CRITICAL: Static paths MUST be mounted BEFORE parameterized `/earnings/:id`

// GET /api/admin/commissions/policies
adminRouter.get(
  '/commissions/policies',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isAdmin,
  validateAdminListPoliciesRequest,
  getAdminCommissionPoliciesController
)

// POST /api/admin/commissions/policies (Create-and-Activate only)
adminRouter.post(
  '/commissions/policies',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isAdmin,
  validateAdminCreatePolicyRequest,
  createAdminCommissionPolicyController
)

// GET /api/admin/commissions/activation
adminRouter.get(
  '/commissions/activation',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isAdmin,
  validateAdminGetActivationRequest,
  getAdminCommissionActivationController
)

// POST /api/admin/commissions/activation
adminRouter.post(
  '/commissions/activation',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isAdmin,
  validateAdminSetActivationRequest,
  setAdminCommissionActivationController
)

// GET /api/admin/earnings/statistics
adminRouter.get(
  '/earnings/statistics',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isAdmin,
  validateAdminEarningsStatsRequest,
  getAdminEarningsStatsController
)

// GET /api/admin/earnings/reconciliation (Strictly read-only)
adminRouter.get(
  '/earnings/reconciliation',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isAdmin,
  validateAdminReconciliationRequest,
  getAdminEarningsReconciliationController
)

// GET /api/admin/earnings
adminRouter.get(
  '/earnings',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isAdmin,
  validateAdminEarningsListRequest,
  getAdminEarningsListController
)

// GET /api/admin/earnings/:id
adminRouter.get(
  '/earnings/:id',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isAdmin,
  validateAdminEarningDetailRequest,
  getAdminEarningDetailController
)

// GET /api/admin/teachers/:teacherId/earnings
adminRouter.get(
  '/teachers/:teacherId/earnings',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isAdmin,
  validateAdminTeacherEarningsRequest,
  getAdminTeacherEarningsController
)

// --------- ADMIN PAYOUT MANAGEMENT (STEP 10.2) ---------
// CRITICAL: `/payouts/summary` MUST be mounted BEFORE `/payouts` and `/payouts/:id`

// 6. GET /api/admin/payouts/summary
adminRouter.get(
  '/payouts/summary',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isAdmin,
  validateAdminPayoutSummaryRequest,
  getAdminPayoutSummaryController
)

// 7. GET /api/admin/payouts
adminRouter.get(
  '/payouts',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isAdmin,
  validateAdminPayoutsListRequest,
  getAdminPayoutsListController
)

// 8. GET /api/admin/payouts/:id
adminRouter.get(
  '/payouts/:id',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isAdmin,
  validateAdminPayoutDetailRequest,
  getAdminPayoutDetailController
)

// 9. POST /api/admin/payouts/:id/approve
adminRouter.post(
  '/payouts/:id/approve',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isAdmin,
  validateAdminApprovePayoutRequest,
  approveAdminPayoutController
)

// 10. POST /api/admin/payouts/:id/reject
adminRouter.post(
  '/payouts/:id/reject',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isAdmin,
  validateAdminRejectPayoutRequest,
  rejectAdminPayoutController
)

// 11. POST /api/admin/payouts/:id/mark-paid
adminRouter.post(
  '/payouts/:id/mark-paid',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isAdmin,
  validateAdminMarkPayoutPaidRequest,
  markAdminPayoutPaidController
)

// --------- ADMIN TELEGRAM LINKING (PAYOUT NOTIFICATIONS) ---------

// POST /api/admin/telegram/link-token (Generate 15-min linking token & deep link)
adminRouter.post(
  '/telegram/link-token',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isAdmin,
  linkTokenRateLimiter,
  generateAdminLinkTokenController
)

// GET /api/admin/telegram/status (Check linking status)
adminRouter.get(
  '/telegram/status',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isAdmin,
  getAdminTelegramStatusController
)

// DELETE /api/admin/telegram/unlink (Unlink Telegram account)
adminRouter.delete(
  '/telegram/unlink',
  setCommissionNoStoreHeader,
  verifyAccessToken,
  isAdmin,
  unlinkAdminTelegramController
)

export default adminRouter
