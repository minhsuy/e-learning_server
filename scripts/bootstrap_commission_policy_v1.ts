import { prisma } from '~/config/prisma'
import { bootstrapInitialCommissionPolicyService } from '~/services/commissionBootstrap.service'

/**
 * Explicit, fail-closed CLI wrapper for bootstrapping CommissionPolicy v1.
 *
 * Required arguments:
 *   --admin-email <email>  OR  --admin-id <uuid>
 *   --confirm-db <exact_postgres_database_name>
 *
 * Example (isolated test database only):
 *   npx tsx scripts/bootstrap_commission_policy_v1.ts --admin-email admin@example.com --confirm-db tmdemy_step091_test_xxx
 *
 * Safety:
 * - Verifies actual PostgreSQL current_database() matches --confirm-db before any write.
 * - Never activates commission recognition (CommissionActivationWindow remains untouched).
 * - Never backfills historical orders.
 */

const readArg = (flag: string): string | undefined => {
  const idx = process.argv.indexOf(flag)
  if (idx === -1 || idx + 1 >= process.argv.length) return undefined
  return process.argv[idx + 1]
}

async function main() {
  const adminEmail = readArg('--admin-email')
  const adminId = readArg('--admin-id')
  const confirmDb = readArg('--confirm-db')
  const notes = readArg('--notes')

  if (!confirmDb) {
    throw new Error('Missing required safety flag: --confirm-db <exact_database_name>')
  }
  if (!adminEmail && !adminId) {
    throw new Error('Missing required actor flag: --admin-email <email> or --admin-id <uuid>')
  }

  const rows = await prisma.$queryRaw<Array<{ current_database: string }>>`SELECT current_database()`
  const actualDb = rows[0]?.current_database
  if (!actualDb || actualDb !== confirmDb) {
    throw new Error(`Database safety check failed: expected "${confirmDb}", connected to "${actualDb ?? 'unknown'}"`)
  }

  const result = await bootstrapInitialCommissionPolicyService({
    actorUserId: adminId,
    actorEmail: adminEmail,
    notes
  })

  console.log(
    JSON.stringify(
      {
        database: actualDb,
        status: result.status,
        commissionActivated: result.commissionActivated,
        policy: {
          id: result.policy.id,
          version: result.policy.version,
          name: result.policy.name,
          teacherRateBps: result.policy.teacherRateBps,
          platformRateBps: result.policy.platformRateBps,
          holdingPeriodDays: result.policy.holdingPeriodDays,
          status: result.policy.status,
          createdById: result.policy.createdById
        }
      },
      null,
      2
    )
  )
}

main()
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[bootstrap_commission_policy_v1] FAILED: ${message}`)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
