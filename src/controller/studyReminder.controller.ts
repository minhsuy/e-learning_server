import { Request, Response } from 'express'
import { UpdateStudyReminderSettingInput } from '~/models/studyReminder.model'
import {
  getStudyReminderHistoryService,
  getStudyReminderPreviewTargetService,
  getStudyReminderSettingsService,
  triggerTestStudyReminderService,
  updateStudyReminderSettingsService
} from '~/services/studyReminder.service'
import { mapPrismaError } from '~/utils/prismaError'

/**
 * TMDEMY — STUDY REMINDER V2 CONTROLLER
 *
 * Thin HTTP adapter for `/api/study-reminders/*`.
 * Zero Prisma queries, zero business logic, private no-store caching.
 */

function extractAuthenticatedUserId(req: Request): string | null {
  const user = req.user as { userId?: string; id?: string; _id?: string } | undefined
  const raw = user?.userId ?? user?.id ?? user?._id
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null
}

function setPrivateNoStore(res: Response): void {
  res.setHeader('Cache-Control', 'private, no-store')
}

function handleControllerError(res: Response, err: unknown) {
  const mapped = mapPrismaError(err)
  if (mapped) {
    return res.status(mapped.statusCode).json({
      success: false,
      message: mapped.message
    })
  }
  return res.status(500).json({
    success: false,
    message: 'Internal server error'
  })
}

export const getStudyReminderSettingsController = async (req: Request, res: Response) => {
  setPrivateNoStore(res)
  try {
    const userId = extractAuthenticatedUserId(req)
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Unauthorized' })
    }

    const result = await getStudyReminderSettingsService(userId)
    return res.status(result.statusCode || 200).json({
      success: result.success,
      message: result.message,
      data: result.data ?? null
    })
  } catch (err: unknown) {
    return handleControllerError(res, err)
  }
}

export const updateStudyReminderSettingsController = async (req: Request, res: Response) => {
  setPrivateNoStore(res)
  try {
    const userId = extractAuthenticatedUserId(req)
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Unauthorized' })
    }

    const body = (req.body ?? {}) as UpdateStudyReminderSettingInput
    const result = await updateStudyReminderSettingsService(userId, body)
    return res.status(result.statusCode || (result.success ? 200 : 400)).json({
      success: result.success,
      message: result.message,
      data: result.data ?? null
    })
  } catch (err: unknown) {
    return handleControllerError(res, err)
  }
}

export const getStudyReminderPreviewTargetController = async (req: Request, res: Response) => {
  setPrivateNoStore(res)
  try {
    const userId = extractAuthenticatedUserId(req)
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Unauthorized' })
    }

    const result = await getStudyReminderPreviewTargetService(userId)
    return res.status(result.statusCode || 200).json({
      success: result.success,
      message: result.message,
      data: result.data ?? null
    })
  } catch (err: unknown) {
    return handleControllerError(res, err)
  }
}

export const getStudyReminderHistoryController = async (req: Request, res: Response) => {
  setPrivateNoStore(res)
  try {
    const userId = extractAuthenticatedUserId(req)
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Unauthorized' })
    }

    const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 20
    const limit = Number.isFinite(rawLimit) ? rawLimit : 20
    const result = await getStudyReminderHistoryService(userId, limit)
    return res.status(result.statusCode || 200).json({
      success: result.success,
      message: result.message,
      data: result.data ?? []
    })
  } catch (err: unknown) {
    return handleControllerError(res, err)
  }
}

export const triggerTestStudyReminderController = async (req: Request, res: Response) => {
  setPrivateNoStore(res)
  try {
    const userId = extractAuthenticatedUserId(req)
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Unauthorized' })
    }

    const result = await triggerTestStudyReminderService(userId)
    return res.status(result.statusCode || (result.success ? 200 : 400)).json({
      success: result.success,
      message: result.message,
      data: result.data ?? null
    })
  } catch (err: unknown) {
    return handleControllerError(res, err)
  }
}
