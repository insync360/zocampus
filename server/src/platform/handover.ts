// The go-live checklist on the platform side (Prompt 11; PRD PLAT-6): the platform team ticks each item through
// set_handover_item (migration 0010: an enabled owner, UAT or Handover only, never after the sign-off; each change
// audited in platform_audit). The school admin's sign-off is the school's own route (src/settings/handover.ts).
import { sql } from 'drizzle-orm'
import { checklistComplete, type HandoverItem, type HandoverView } from '@shared/handover'
import { accountNames } from '../auth/platform-directory'
import type { PlatformTx } from '../db/school-scope'
import { AppError, pgCodeOf } from '../lib/errors'
import { itemStates, readHandoverRows } from './handover-rows'
import { requireOwner } from './onboarding'

export async function platformHandoverView(tx: PlatformTx, schoolId: string): Promise<HandoverView> {
  const rows = await readHandoverRows(tx, schoolId)
  const ids = [...new Set(rows.items.map((i) => i.changedBy))]
  const { rows: people } = ids.length
    ? await tx.execute<{ id: string; name: string }>(
        sql`SELECT id, name FROM platform_users WHERE id = ANY(${sql.param(ids)}::uuid[])`,
      )
    : { rows: [] as { id: string; name: string }[] }
  const names = new Map(people.map((p) => [p.id, p.name]))
  const signer = rows.signedBy ? (await accountNames(tx, [rows.signedBy])).get(rows.signedBy) : undefined
  const items = itemStates(rows, (id) => names.get(id) ?? null)
  return {
    state: rows.state,
    items,
    complete: checklistComplete(items),
    signedAt: rows.signedAt,
    signedBy: rows.signedBy ? { id: rows.signedBy, name: signer ?? null } : null,
    billingStartsOn: rows.billingStartsOn,
    problems: [],
  }
}

export async function setHandoverItem(
  tx: PlatformTx,
  input: {
    schoolId: string
    item: HandoverItem
    ticked: boolean
    note: string | null
    platformUserId: string
    requestId: string
    now: Date
  },
): Promise<HandoverView> {
  await requireOwner(tx, input.platformUserId, 'tick the go-live checklist')
  try {
    await tx.execute(sql`
      SELECT set_handover_item(${input.schoolId}::uuid, ${input.item}, ${input.ticked}, ${input.note},
                               ${input.platformUserId}::uuid, ${input.requestId}, ${input.now.toISOString()}::timestamptz)`)
  } catch (error) {
    const code = pgCodeOf(error)
    if (code === '23503') throw new AppError('not_found', 'There is no such school.')
    if (code === 'HO002') throw new AppError('conflict', 'The handover is already signed; the checklist is closed.')
    if (code === 'HO004') {
      throw new AppError(
        'conflict',
        'The checklist is ticked while the school is in UAT or Handover (never a sandbox).',
      )
    }
    if (code === '42501') throw new AppError('forbidden', 'Only a platform owner can tick the go-live checklist.')
    throw error
  }
  return platformHandoverView(tx, input.schoolId)
}
