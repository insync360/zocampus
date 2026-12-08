// Telling a field person about leads assigned to them (native app Phase 4, lane A2): one bell item per person per assign
// call ("New families to visit: N", opening the app's Admissions tab), pushed through the one message gateway like
// HR's notices (src/hr/notify.ts writeNotices, queueStaffPush / pushStaffNotices). Only the count: never a family's
// name, phone or place (a push can be read on a locked screen). Office people who own leads work them on the website and get none.
import type { ApiLead } from '@shared/admissions-field'
import { staffAccounts } from '../auth/circular-accounts'
import type { SchoolScope } from '../db/school-scope'
import { writeNotices } from '../hr/notify'
import type { Clock } from '../lib/clock'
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
  return writeNotices(
    scope,
    clock,
    accounts.map((a) => ({
      userId: a.userId,
      key: 'notice.admissionsAssigned',
      vars: { count: String(counts.get(a.staffId)) },
      params: {},
      link: ADMISSIONS_APP_LINK,
      dedupe: `admissions-assign:${event}`,
    })),
    'adm',
  )
}
