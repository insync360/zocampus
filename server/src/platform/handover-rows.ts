// The handover's rows, read the same way by the platform (platform_app, every school) and by the school itself
// (app_user, its own rows through RLS): the school's state and sign-off, and the checklist.
import { sql } from 'drizzle-orm'
import { HANDOVER_ITEMS, isHandoverItem, type HandoverItem, type HandoverItemState } from '@shared/handover'
import { isLifecycleState, type LifecycleState } from '@shared/lifecycle'
import type { Transaction } from '../db/pool'
import { AppError } from '../lib/errors'

export interface HandoverRows {
  state: LifecycleState
  isTraining: boolean
  signedAt: string | null
  signedBy: string | null
  billingStartsOn: string | null
  items: { item: HandoverItem; ticked: boolean; changedAt: string; changedBy: string; note: string | null }[]
}

export async function readHandoverRows(tx: Transaction, schoolId: string): Promise<HandoverRows> {
  const { rows } = await tx.execute<{
    lifecycle_state: string
    is_training: boolean
    handover_signed_at: Date | null
    handover_signed_by: string | null
    billing_starts_on: string | null
  }>(sql`
    SELECT lifecycle_state, is_training, handover_signed_at, handover_signed_by, billing_starts_on::text
      FROM schools WHERE id = ${schoolId}`)
  const school = rows[0]
  if (!school || !isLifecycleState(school.lifecycle_state)) throw new AppError('not_found', 'There is no such school.')
  const { rows: items } = await tx.execute<{
    item: string
    ticked: boolean
    changed_at: Date
    changed_by: string
    note: string | null
  }>(sql`SELECT item, ticked, changed_at, changed_by, note FROM handover_checklist WHERE school_id = ${schoolId}`)
  return {
    state: school.lifecycle_state,
    isTraining: school.is_training,
    signedAt: school.handover_signed_at ? new Date(school.handover_signed_at).toISOString() : null,
    signedBy: school.handover_signed_by,
    billingStartsOn: school.billing_starts_on,
    items: items
      .filter((r) => isHandoverItem(r.item))
      .map((r) => ({
        item: r.item as HandoverItem,
        ticked: r.ticked,
        changedAt: new Date(r.changed_at).toISOString(),
        changedBy: r.changed_by,
        note: r.note,
      })),
  }
}

/** Every item, in order, ticked or not; `tickedBy` names the platform user only where the caller may know it. */
export function itemStates(
  rows: HandoverRows,
  platformName: ((id: string) => string | null) | null,
): HandoverItemState[] {
  return HANDOVER_ITEMS.map((item) => {
    const row = rows.items.find((r) => r.item === item)
    return {
      item,
      ticked: row?.ticked ?? false,
      tickedAt: row?.ticked ? row.changedAt : null,
      tickedBy: row?.ticked && platformName ? { id: row.changedBy, name: platformName(row.changedBy) } : null,
      note: row?.note ?? null,
    }
  })
}
