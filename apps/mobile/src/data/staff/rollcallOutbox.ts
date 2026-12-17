// The hostel night roll call's lane of the staff outbox (src/data/staff/outbox.ts): how an item is sent (PUT with the
// item's own Idempotency-Key, and its body's clientId and recordedAt, both fixed when the warden pressed Submit), and
// what the server did with each boarder's mark, kept per roll call for the screen to show ("Saved", "Changed by the
// office", "Not saved: the roll call had closed"). A refused write is never shown as saved. Kept apart from outbox.ts
// and hostel.ts so the three don't import each other.
import { create } from 'zustand'
import type { RollcallMarksInput } from '@shared/hostel-rollcall'
import type { DrainOutcome, OutboxItem } from '@shared/outbox'
import { hostelApi } from '../client'
import { outcomesOfRefusal, outcomesOfWrite, parseRollcallTarget, type BoarderOutcome } from './hostelView'

/** Sends one roll-call item: PUT /v1/hostel/rollcalls/:buildingId/:night, always with the item's own key. */
export function sendRollcallItem(item: OutboxItem): Promise<unknown> {
  const where = parseRollcallTarget(item.target)
  if (!where) return Promise.reject(new Error(`Not a roll call: ${item.target}`))
  return hostelApi.putRollcall(where.buildingId, where.night, item.body as RollcallMarksInput, item.idempotencyKey)
}

interface RollcallOutcomesState {
  /** target ("buildingId:night") → studentId → what the server did with the last mark sent for that boarder. */
  byTarget: Record<string, Record<string, BoarderOutcome>>
  /** Forgets one roll call's outcomes (the warden dismissed them). */
  clear: (target: string) => void
}

export const useRollcallOutcomes = create<RollcallOutcomesState>()((set) => ({
  byTarget: {},
  clear: (target) =>
    set((s) => {
      const byTarget = { ...s.byTarget }
      delete byTarget[target]
      return { byTarget }
    }),
}))

/** Records what each sent or refused roll-call item did, boarder by boarder (called after every flush). */
export function recordRollcallOutcomes(outcomes: readonly DrainOutcome<OutboxItem>[]): void {
  const updates: Record<string, Record<string, BoarderOutcome>> = {}
  for (const o of outcomes) {
    if (o.item.kind !== 'rollcall') continue
    let next: Record<string, BoarderOutcome> | null = null
    if (o.kind === 'sent') next = outcomesOfWrite(o.item.body, o.result as { stale?: string[] } | undefined)
    // The server already had this key's first send: its marks went in, but which were stale isn't known here.
    else if (o.kind === 'resolved' || o.kind === 'taken') next = outcomesOfWrite(o.item.body, null)
    else if (o.kind === 'refused' || o.kind === 'expired')
      next = outcomesOfRefusal(o.item.body, o.kind === 'refused' ? o.error : null)
    if (next) updates[o.item.target] = { ...updates[o.item.target], ...next }
  }
  if (!Object.keys(updates).length) return
  useRollcallOutcomes.setState((s) => {
    const byTarget = { ...s.byTarget }
    for (const [target, marks] of Object.entries(updates)) byTarget[target] = { ...byTarget[target], ...marks }
    return { byTarget }
  })
}

/** Test only. */
export function resetRollcallOutcomesForTests(): void {
  useRollcallOutcomes.setState({ byTarget: {} })
}
