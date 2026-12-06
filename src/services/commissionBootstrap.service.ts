import {
  CommissionConfigurationError,
  CommissionValidationError,
  DEFAULT_COMMISSION_POLICY_V1
} from '~/models/commission.model'
import {
  CommissionPolicyPayload,
  createCommissionPolicy,
  findActiveCommissionPolicy,
  findCommissionPolicyByVersion,
  getDbAuthoritativeTimestamp,
  lockAndBumpCommissionConfigVersion
} from '~/repositories/commission.repository'
import { runPaymentTransaction } from '~/services/payment.service'
import { normalizeUUID } from '~/utils/uuid'

/**
 * TMDEMY — SAFE IDEMPOTENT INITIAL COMMISSION POLICY BOOTSTRAP (STEP 09.1)
 *
 * Creates CommissionPolicy version 1 (TMdemy Standard Commission, 7000/3000 BPS,
 * 7-day holding period) using a verified persisted ACTIVE ADMIN actor.
 *
 * Safety invariants:
 * - Never hardcodes any development Admin UUID.
 * - Never creates anonymous financial configuration.
 * - Never silently modifies an existing policy.
 * - Detects conflicting version 1 or conflicting ACTIVE policy and fails closed.
 * - NEVER activates commission recognition (does not write CommissionActivationWindow).
 * - NEVER backfills or touches historical Orders or TeacherEarnings.
 */

export interface BootstrapInitialPolicyInput {
  actorUserId?: string
  actorEmail?: string
  effectiveFrom?: Date
  notes?: string
}

export interface BootstrapInitialPolicyResult {
  status: 'CREATED' | 'ALREADY_EXISTS'
  policy: CommissionPolicyPayload
  commissionActivated: false
}

export const bootstrapInitialCommissionPolicyService = async (
  input: BootstrapInitialPolicyInput
): Promise<BootstrapInitialPolicyResult> => {
  const hasId = typeof input.actorUserId === 'string' && input.actorUserId.trim().length > 0
  const hasEmail = typeof input.actorEmail === 'string' && input.actorEmail.trim().length > 0

  if (!hasId && !hasEmail) {
    throw new CommissionValidationError(
      'ADMIN_ACTOR_REQUIRED',
      'Initial policy bootstrap requires a persisted ACTIVE ADMIN actor (actorUserId or actorEmail)'
    )
  }

  const normalizedActorId = hasId ? normalizeUUID(input.actorUserId, 'actorUserId') : undefined
  const normalizedEmail = hasEmail ? input.actorEmail!.trim().toLowerCase() : undefined
  if (input.effectiveFrom && (!(input.effectiveFrom instanceof Date) || Number.isNaN(input.effectiveFrom.getTime()))) {
    throw new CommissionValidationError('INVALID_EFFECTIVE_FROM', 'effectiveFrom must be a valid Date')
  }

  return runPaymentTransaction(async (tx) => {
    await lockAndBumpCommissionConfigVersion(tx)
    const effectiveFrom = input.effectiveFrom ?? (await getDbAuthoritativeTimestamp(tx))

    const admin = normalizedActorId
      ? await tx.user.findUnique({
          where: { id: normalizedActorId },
          select: { id: true, email: true, role: true, status: true }
        })
      : await tx.user.findUnique({
          where: { email: normalizedEmail! },
          select: { id: true, email: true, role: true, status: true }
        })

    if (!admin) {
      throw new CommissionValidationError('ADMIN_ACTOR_NOT_FOUND', 'Specified ADMIN actor does not exist in database')
    }
    if (normalizedActorId && normalizedEmail && admin.email.toLowerCase() !== normalizedEmail) {
      throw new CommissionValidationError('ADMIN_ACTOR_MISMATCH', 'actorUserId and actorEmail refer to different users')
    }
    if (admin.role !== 'ADMIN' || admin.status !== 'ACTIVE') {
      throw new CommissionValidationError(
        'INVALID_ADMIN_ACTOR',
        'Bootstrap actor must be a persisted ACTIVE user with ADMIN role'
      )
    }

    const existingV1 = await findCommissionPolicyByVersion(DEFAULT_COMMISSION_POLICY_V1.version, tx)
    if (existingV1) {
      const matchesBaseline =
        existingV1.name === DEFAULT_COMMISSION_POLICY_V1.name &&
        existingV1.teacherRateBps === DEFAULT_COMMISSION_POLICY_V1.teacherRateBps &&
        existingV1.platformRateBps === DEFAULT_COMMISSION_POLICY_V1.platformRateBps &&
        existingV1.holdingPeriodDays === DEFAULT_COMMISSION_POLICY_V1.holdingPeriodDays

      if (!matchesBaseline) {
        throw new CommissionConfigurationError(
          'CONFLICTING_POLICY_V1',
          `Existing CommissionPolicy v1 conflicts with bootstrap baseline (found name="${existingV1.name}", rates=${existingV1.teacherRateBps}/${existingV1.platformRateBps}, holdingDays=${existingV1.holdingPeriodDays})`
        )
      }

      return {
        status: 'ALREADY_EXISTS',
        policy: existingV1,
        commissionActivated: false
      }
    }

    const existingActive = await findActiveCommissionPolicy(tx)
    if (existingActive) {
      throw new CommissionConfigurationError(
        'CONFLICTING_ACTIVE_POLICY',
        `Cannot bootstrap policy v1 while another ACTIVE CommissionPolicy exists (version=${existingActive.version})`
      )
    }

    const policy = await createCommissionPolicy(
      {
        version: DEFAULT_COMMISSION_POLICY_V1.version,
        name: DEFAULT_COMMISSION_POLICY_V1.name,
        teacherRateBps: DEFAULT_COMMISSION_POLICY_V1.teacherRateBps,
        platformRateBps: DEFAULT_COMMISSION_POLICY_V1.platformRateBps,
        holdingPeriodDays: DEFAULT_COMMISSION_POLICY_V1.holdingPeriodDays,
        status: 'ACTIVE',
        effectiveFrom,
        effectiveUntil: null,
        notes:
          input.notes ?? 'Initial global commission policy baseline (STEP 09.1; feature activation remains disabled)',
        createdById: admin.id
      },
      tx
    )

    return {
      status: 'CREATED',
      policy,
      commissionActivated: false
    }
  })
}
