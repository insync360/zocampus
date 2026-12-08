// Telling a field person about leads assigned to them (native app Phase 4, lane A2): one bell item per person per assign
// call ("New families to visit: N", opening the app's Admissions tab), pushed through the one message gateway like
// HR's notices (src/hr/notify.ts queueStaffPush / pushStaffNotices). Only the count: never a family's name, phone or
// place (a push can be read on a locked screen). Office people who own leads work them on the website and get none.
import { sql } from 'drizzle-orm'
import type { ApiLead } from '@shared/admissions-field'
import { staffAccounts } from '../auth/circular-accounts'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { uuidv7 } from '../lib/uuid'
import { fieldStaffIds } from './leads'

/** Where the push opens: the app's Admissions tab. */
export const ADMISSIONS_APP_LINK = '/staff/admissions'

/**
 * Bell items for the leads an assign call gave to field people: one per person, counting the leads that became theirs.
 * `event` makes the call's items unique (a replayed call is answered from the idempotency store and writes nothing).
 * Returns the ids added.
 */
export async function noticeLeadsAssigned(
  scope: SchoolScope,
  clock: Clock,
  changes: readonly { before: ApiLead; after: ApiLead }[],
  event: string,
): Promise<string[]> {
  const counts = new Map<string, number>()
  for (const { before, after } of changes) {
    if (after.ownerId && after.ownerId !== before.ownerId)
      counts.set(after.ownerId, (counts.get(after.ownerId) ?? 0) + 1)
  }
  if (!counts.size) return []
  const field = await fieldStaffIds(scope, [...counts.keys()])
  const accounts = await staffAccounts(
    scope,
    [...counts.keys()].filter((id) => field.has(id)),
  )
  if (!accounts.length) return []
  const now = clock.now()
  const values = accounts.map(
    (a) => sql`(${uuidv7(now.getTime())}::uuid, ${scope.schoolId}::uuid, ${a.userId}::uuid, 'notice.admissionsAssigned',
                ${JSON.stringify({ count: String(counts.get(a.staffId)) })}::jsonb, '{}'::jsonb, ${ADMISSIONS_APP_LINK},
                'adm', 'en', ${`admissions-assign:${event}`}, ${now.toISOString()}::timestamptz)`,
  )
  const { rows } = await scope.tx.execute<{ id: string }>(sql`
    INSERT INTO notifications (id, school_id, user_id, title_key, title_vars, params, link, module, language, dedupe_key,
                               created_at)
    VALUES ${sql.join(values, sql`, `)}
    ON CONFLICT (school_id, user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
    RETURNING id`)
  return rows.map((r) => r.id)
}
