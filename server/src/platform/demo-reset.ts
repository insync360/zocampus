// "Reset demo school" (Prompt 11; PRD PLAT-8): the platform owner reloads Aarambh, the demo school, from the mock
// data, with exactly the loader `npm run db:seed -- --reset` uses (src/db/seed/load.ts loadSchool): its rows are
// deleted and loaded again in one transaction as the school itself (through RLS), so a failed reload leaves it as it
// was; the schools row, its audit log and the message log stay. The demo people who already have accounts are linked
// to their roles again (no account or password is ever made here; db:seed does that with DEMO_STAFF_PASSWORD).
//
// It refuses every school but the demo school (is_demo, exactly one), and a suspended demo school (resume it first: a
// reload writes as the school, which is read-only while suspended). Audited in platform_audit (school.demo_reset).
import type { AuthSecrets } from '../auth/crypto'
import { sql } from 'drizzle-orm'
import type { Database } from '../db/pool'
import { withPlatform, type PlatformDatabase } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { requireOwner } from './onboarding'

export interface DemoResetResult {
  schoolId: string
  /** Rows deleted per table, and the rows there after the reload. */
  deleted: Record<string, number>
  counts: Record<string, number>
  relinkedPeople: number
}

export async function resetDemoSchool(
  app: Database,
  platform: PlatformDatabase,
  input: {
    schoolId: string
    platformUserId: string
    requestId: string
    now: Date
    /** Where the simulated payment gateway is allowed (never real production): connect it again after the reload. */
    simulatedGateway?: { secrets: AuthSecrets }
    /** Seals the demo's salary bank accounts (Prompt 29) under the key the API opens them with. */
    secrets?: AuthSecrets
  },
): Promise<DemoResetResult> {
  await withPlatform(platform, async (tx) => {
    await requireOwner(tx, input.platformUserId, 'reset the demo school')
    const { rows } = await tx.execute<{ is_demo: boolean; lifecycle_state: string }>(
      sql`SELECT is_demo, lifecycle_state FROM schools WHERE id = ${input.schoolId}`,
    )
    const school = rows[0]
    if (!school) throw new AppError('not_found', 'There is no such school.')
    if (!school.is_demo) throw new AppError('conflict', 'Only the demo school can be reset from the mock data.')
    if (school.lifecycle_state === 'suspended' || school.lifecycle_state === 'offboarded') {
      throw new AppError('conflict', 'Resume the demo school first: a suspended school is read-only.')
    }
    // Not while an import is running: its job would write records for rows the reload deletes.
    const { rows: running } = await tx.execute(sql`
      SELECT 1 FROM import_batches WHERE school_id = ${input.schoolId}
         AND status IN ('uploading', 'inspecting', 'validating', 'committing') LIMIT 1`)
    if (running.length)
      throw new AppError('conflict', 'An import is running in the demo school. Reset once it finishes.')
  })
  // Loaded lazily: the demo school's seed data (src/mock, ~450 KB) is needed only here and by db:seed.
  const [{ readAarambh }, { loadSchool, schoolIdFor }, { demoUsers }, { relinkExistingUsers }] = await Promise.all([
    import('../db/seed/demo'),
    import('../db/seed/load'),
    import('../db/seed/demo-users'),
    import('../db/seed/users'),
  ])
  const data = readAarambh()
  // The seed file's school is the demo school this database has (the ids derive from its key).
  if (schoolIdFor(data.school.key) !== input.schoolId) {
    throw new AppError(
      'conflict',
      'This demo school was not created from the mock data, so it can’t be reloaded from it.',
    )
  }
  const loaded = await loadSchool(app, platform, data, { now: input.now, reset: true, secrets: input.secrets })
  const relinkedPeople = await relinkExistingUsers(app, input.schoolId, demoUsers(data), { now: input.now })
  // Online payment (Prompt 19): the reset deleted the demo's gateway account with its fee records.
  if (input.simulatedGateway) {
    const { connectDemoGateway } = await import('../payments/demo-gateway')
    await connectDemoGateway(app, input.schoolId, input.simulatedGateway.secrets)
  }
  const result: DemoResetResult = {
    schoolId: input.schoolId,
    deleted: loaded.deleted ?? {},
    counts: loaded.counts,
    relinkedPeople,
  }
  await withPlatform(platform, (tx) =>
    tx.execute(sql`
      INSERT INTO platform_audit (id, realm, actor_type, actor_id, action, entity_type, entity_id, school_id, before,
                                  after, request_id)
      VALUES (gen_random_uuid(), 'platform', 'platform', ${input.platformUserId}, 'school.demo_reset', 'school',
              ${input.schoolId}, ${input.schoolId}, ${JSON.stringify(result.deleted)}::jsonb,
              ${JSON.stringify({ ...result.counts, relinkedPeople })}::jsonb, ${input.requestId.slice(0, 128)})`),
  )
  return result
}
