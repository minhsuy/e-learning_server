import { PrismaTransactionClient } from '~/config/prisma'
import {
  COMMISSION_BPS_TOTAL,
  COMMISSION_HOLDING_MAX_DAYS,
  COMMISSION_HOLDING_MIN_DAYS,
  CommissionConfigurationError,
  CommissionConflictError,
  CommissionValidationError,
  commissionPolicyInputSchema
} from '~/models/commission.model'
import {
  CommissionActivationWindowPayload,
  CommissionPolicyPayload,
  closeActivationWindow,
  countActivationWindows,
  countIncompatiblePendingSepayOrders,
  createActivationWindow,
  createCommissionPolicy,
  findActivationWindowsCovering,
  findActiveCommissionPolicy,
  findCurrentActivationWindow,
  findEffectiveCommissionPoliciesAt,
  findInitialCommissionActivationAt,
  findLatestCommissionPolicyVersion,
  getDbAuthoritativeTimestamp,
  lockAndBumpCommissionConfigVersion,
  supersedeCommissionPolicy
} from '~/repositories/commission.repository'
import { runPaymentTransaction } from '~/services/payment.service'
import { normalizeUUID } from '~/utils/uuid'

/**
 * TMDEMY — COMMISSION ACTIVATION & EFFECTIVE POLICY RESOLVER + INTERNAL CONFIG PRIMITIVES (STEP 09.2)
 *
 * Uses half-open effective intervals `[effectiveFrom, effectiveUntil)` exclusively.
 * Never falls back to hardcoded 70/30 when commission is enabled without a valid policy.
 * Never auto-creates default policies during payment settlement.
 * No public HTTP routes are mounted in STEP 09.2 (deferred to STEP 09.4).
 */

export type CommissionActivationResolution =
  | { status: 'ENABLED'; window: CommissionActivationWindowPayload; initialActivationAt: Date }
  | {
      status: 'DISABLED'
      reason: 'NO_ACTIVATION_HISTORY' | 'BEFORE_ACTIVATION' | 'FEATURE_DISABLED'
      window: CommissionActivationWindowPayload | null
    }

/**
 * Transaction-aware activation resolver for an authoritative settlement timestamp.
 * Distinguishes intentional disabled states from post-activation configuration gaps/conflicts.
 */
export const resolveCommissionActivationAtTx = async (
  settledAt: Date,
  tx: PrismaTransactionClient
): Promise<CommissionActivationResolution> => {
  if (!(settledAt instanceof Date) || Number.isNaN(settledAt.getTime())) {
    throw new CommissionValidationError('INVALID_SETTLED_AT', 'settledAt must be a valid Date')
  }

  const totalWindows = await countActivationWindows(tx)
  if (totalWindows === 0) {
    return { status: 'DISABLED', reason: 'NO_ACTIVATION_HISTORY', window: null }
  }

  const initialActivationAt = await findInitialCommissionActivationAt(tx)
  if (!initialActivationAt || settledAt.getTime() < initialActivationAt.getTime()) {
    const coveringBefore = await findActivationWindowsCovering(settledAt, tx)
    if (coveringBefore.length > 1) {
      throw new CommissionConfigurationError(
        'AMBIGUOUS_ACTIVATION_WINDOW',
        'Multiple overlapping CommissionActivationWindow rows match settlement timestamp'
      )
    }
    return {
      status: 'DISABLED',
      reason: 'BEFORE_ACTIVATION',
      window: coveringBefore[0] ?? null
    }
  }

  const covering = await findActivationWindowsCovering(settledAt, tx)
  if (covering.length > 1) {
    throw new CommissionConfigurationError(
      'AMBIGUOUS_ACTIVATION_WINDOW',
      'Multiple overlapping CommissionActivationWindow rows match settlement timestamp'
    )
  }

  if (covering.length === 0) {
    // Once initial activation history exists, a post-activation timestamp with NO covering window
    // indicates a configuration gap/corruption and must fail closed rather than silently skip.
    throw new CommissionConfigurationError(
      'ACTIVATION_WINDOW_GAP',
      'Commission activation history has an unexpected gap at authoritative settlement timestamp'
    )
  }

  const window = covering[0]
  if (!window.enabled) {
    return { status: 'DISABLED', reason: 'FEATURE_DISABLED', window }
  }

  return { status: 'ENABLED', window, initialActivationAt }
}

/**
 * Transaction-aware effective policy resolver for an authoritative settlement timestamp.
 * Strictly evaluates `[effectiveFrom, effectiveUntil)` and validates all financial invariants.
 * Never falls back to 70/30 or newest version when missing or invalid.
 */
export const resolveEffectiveCommissionPolicyAtTx = async (
  settledAt: Date,
  tx: PrismaTransactionClient
): Promise<CommissionPolicyPayload> => {
  if (!(settledAt instanceof Date) || Number.isNaN(settledAt.getTime())) {
    throw new CommissionValidationError('INVALID_SETTLED_AT', 'settledAt must be a valid Date')
  }

  const matching = await findEffectiveCommissionPoliciesAt(settledAt, tx)
  if (matching.length === 0) {
    throw new CommissionConfigurationError(
      'COMMISSION_POLICY_MISSING',
      'No effective CommissionPolicy covers the authoritative settlement timestamp'
    )
  }
  if (matching.length > 1) {
    throw new CommissionConfigurationError(
      'COMMISSION_POLICY_AMBIGUOUS',
      'Multiple CommissionPolicy intervals cover the authoritative settlement timestamp'
    )
  }

  const policy = matching[0]
  const validRates =
    Number.isInteger(policy.teacherRateBps) &&
    Number.isInteger(policy.platformRateBps) &&
    policy.teacherRateBps >= 0 &&
    policy.platformRateBps >= 0 &&
    policy.teacherRateBps + policy.platformRateBps === COMMISSION_BPS_TOTAL
  const validHolding =
    Number.isInteger(policy.holdingPeriodDays) &&
    policy.holdingPeriodDays >= COMMISSION_HOLDING_MIN_DAYS &&
    policy.holdingPeriodDays <= COMMISSION_HOLDING_MAX_DAYS
  const validVersion = Number.isInteger(policy.version) && policy.version >= 1
  const validBounds =
    policy.effectiveFrom.getTime() <= settledAt.getTime() &&
    (policy.effectiveUntil === null || settledAt.getTime() < policy.effectiveUntil.getTime())

  if (!validRates || !validHolding || !validVersion || !validBounds) {
    throw new CommissionConfigurationError(
      'COMMISSION_POLICY_INVALID',
      `Effective CommissionPolicy v${policy.version} violates financial or interval invariants`
    )
  }

  return policy
}

const verifyPersistedActiveAdminTx = async (actorUserId: string, tx: PrismaTransactionClient): Promise<string> => {
  const normalizedId = normalizeUUID(actorUserId, 'actorUserId')
  const actor = await tx.user.findUnique({
    where: { id: normalizedId },
    select: { id: true, role: true, status: true }
  })
  if (!actor || actor.role !== 'ADMIN' || actor.status !== 'ACTIVE') {
    throw new CommissionValidationError(
      'INVALID_ADMIN_ACTOR',
      'Commission configuration changes require a persisted ACTIVE ADMIN actor'
    )
  }
  return actor.id
}

/**
 * Internal atomic activation toggle primitive (NO public HTTP endpoint in STEP 09.2).
 * Uses the authoritative exclusive coordination protocol (`lockAndBumpCommissionConfigVersion`).
 */
export const setCommissionActivationStateService = async (input: {
  actorUserId: string
  enabled: boolean
  reason: string
  effectiveFrom?: Date
}): Promise<{ window: CommissionActivationWindowPayload; configVersion: bigint }> => {
  const trimmedReason = typeof input.reason === 'string' ? input.reason.trim() : ''
  if (!trimmedReason) {
    throw new CommissionValidationError('ACTIVATION_REASON_REQUIRED', 'Activation change requires a non-empty reason')
  }
  if (input.effectiveFrom && (!(input.effectiveFrom instanceof Date) || Number.isNaN(input.effectiveFrom.getTime()))) {
    throw new CommissionValidationError('INVALID_EFFECTIVE_FROM', 'effectiveFrom must be a valid Date')
  }

  return runPaymentTransaction(async (tx) => {
    const adminId = await verifyPersistedActiveAdminTx(input.actorUserId, tx)
    const configVersion = await lockAndBumpCommissionConfigVersion(tx)
    const effectiveAt = input.effectiveFrom ?? (await getDbAuthoritativeTimestamp(tx))

    if (input.enabled) {
      // Preflight: valid effective policy MUST cover effectiveAt before enabling commission
      await resolveEffectiveCommissionPolicyAtTx(effectiveAt, tx)
      // Preflight: refuse to enable while incompatible pending SePay orders exist
      const incompatibleCount = await countIncompatiblePendingSepayOrders(tx)
      if (incompatibleCount > 0) {
        throw new CommissionConfigurationError(
          'INCOMPATIBLE_PENDING_ORDERS_EXIST',
          `Cannot enable commission while ${incompatibleCount} incompatible pending SePay order(s) exist`
        )
      }
    }

    const current = await findCurrentActivationWindow(tx)
    if (current) {
      if (effectiveAt.getTime() <= current.effectiveFrom.getTime()) {
        throw new CommissionValidationError(
          'INVALID_ACTIVATION_TIMESTAMP',
          'New activation window effectiveFrom must be strictly after current open window effectiveFrom'
        )
      }
      await closeActivationWindow(current.id, effectiveAt, tx)
    }

    const created = await createActivationWindow(
      {
        enabled: input.enabled,
        effectiveFrom: effectiveAt,
        effectiveUntil: null,
        changedById: adminId,
        reason: trimmedReason
      },
      tx
    )
    return { window: created, configVersion }
  })
}

/**
 * Internal atomic policy replacement primitive (NO public HTTP endpoint in STEP 09.2).
 * Supersedes the active policy at `swapAt` and activates `version + 1` at `[swapAt, NULL)`
 * under the authoritative exclusive coordination protocol (`lockAndBumpCommissionConfigVersion`).
 */
export const replaceCommissionPolicyService = async (input: {
  actorUserId: string
  name: string
  teacherRateBps: number
  platformRateBps: number
  holdingPeriodDays: number
  expectedCurrentVersion?: number
  notes?: string | null
  effectiveFrom?: Date
}): Promise<{ policy: CommissionPolicyPayload; supersededPolicyId: string | null; configVersion: bigint }> => {
  const parsed = commissionPolicyInputSchema.safeParse({
    name: input.name,
    teacherRateBps: input.teacherRateBps,
    platformRateBps: input.platformRateBps,
    holdingPeriodDays: input.holdingPeriodDays,
    notes: input.notes ?? null
  })
  if (!parsed.success) {
    throw new CommissionValidationError(
      'INVALID_POLICY_INPUT',
      parsed.error.issues[0]?.message ?? 'Invalid commission policy input'
    )
  }
  if (
    input.expectedCurrentVersion !== undefined &&
    (!Number.isInteger(input.expectedCurrentVersion) || input.expectedCurrentVersion < 0)
  ) {
    throw new CommissionValidationError('INVALID_EXPECTED_VERSION', 'expectedCurrentVersion must be an integer >= 0')
  }
  if (input.effectiveFrom && (!(input.effectiveFrom instanceof Date) || Number.isNaN(input.effectiveFrom.getTime()))) {
    throw new CommissionValidationError('INVALID_EFFECTIVE_FROM', 'effectiveFrom must be a valid Date')
  }

  return runPaymentTransaction(async (tx) => {
    const adminId = await verifyPersistedActiveAdminTx(input.actorUserId, tx)
    const configVersion = await lockAndBumpCommissionConfigVersion(tx)
    const swapAt = input.effectiveFrom ?? (await getDbAuthoritativeTimestamp(tx))

    const currentActive = await findActiveCommissionPolicy(tx)
    const latestVersion = await findLatestCommissionPolicyVersion(tx)

    if (input.expectedCurrentVersion !== undefined) {
      const actualCurrentVersion = currentActive?.version ?? latestVersion
      if (actualCurrentVersion !== input.expectedCurrentVersion) {
        throw new CommissionConflictError(
          'POLICY_VERSION_CONFLICT',
          `Expected current policy version ${input.expectedCurrentVersion}, but found ${actualCurrentVersion}`
        )
      }
    }

    if (currentActive) {
      if (swapAt.getTime() < currentActive.effectiveFrom.getTime()) {
        throw new CommissionValidationError(
          'INVALID_POLICY_EFFECTIVE_FROM',
          'Replacement policy effectiveFrom cannot precede the current active policy effectiveFrom'
        )
      }
      await supersedeCommissionPolicy(currentActive.id, swapAt, tx)
    }

    const created = await createCommissionPolicy(
      {
        version: latestVersion + 1,
        name: parsed.data.name,
        teacherRateBps: parsed.data.teacherRateBps,
        platformRateBps: parsed.data.platformRateBps,
        holdingPeriodDays: parsed.data.holdingPeriodDays,
        status: 'ACTIVE',
        effectiveFrom: swapAt,
        effectiveUntil: null,
        notes: parsed.data.notes ?? null,
        createdById: adminId
      },
      tx
    )

    return {
      policy: created,
      supersededPolicyId: currentActive?.id ?? null,
      configVersion
    }
  })
}
