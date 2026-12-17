// The warden's Hostel tab (Dec 2026; spec docs/superpowers/specs/2026-12-16-hostel-design.md "Night roll call"): their
// buildings (GET /v1/me hostelBuildingIds; the server answers only for those), tonight's status per building, one
// building's list for a night, and Submit through the offline outbox. Which night it is, and whether the warden may
// still change it, come from shared/hostel-rollcall.ts (nightOf, wardenCanEdit) on the server's clock as the phone
// knows it, so a phone with the wrong time still names the right night.
import { useQueries, useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { newIdempotencyKey } from '@shared/api/client'
import { nightOf, wardenCanEdit, type RollcallMarksInput } from '@shared/hostel-rollcall'
import { hostelApi } from '../client'
import { useMe } from '../me'
import { sendThroughOutbox, staffKey, type OutboxSend } from './attendance'
import { rollcallDraft } from './hostelView'

export const hostelKey = (...parts: unknown[]) => staffKey('hostel', ...parts)

/**
 * The server's clock (GET /v1/me `now`, kept as a skew from the phone's), re-read every 30 s. `nowMs()` is the time to
 * stamp a write with; `night` is the night it is now (before 06:00 IST: the night before).
 */
export function useServerClock(): { nowMs: () => number; night: string; canEdit: (night: string) => boolean } {
  const me = useMe()
  const serverNow = me.data?.now ? Date.parse(me.data.now) : NaN
  const skew = Number.isFinite(serverNow) && me.dataUpdatedAt ? serverNow - me.dataUpdatedAt : 0
  const [tick, setTick] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setTick(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  const at = Math.max(tick, Date.now()) + skew
  return {
    nowMs: () => Date.now() + skew,
    night: nightOf(new Date(at)),
    canEdit: (night: string) => wardenCanEdit(night, new Date(at)),
  }
}

/** The buildings this person is warden of (GET /v1/me), and the night's overview for them. */
export function useMyHostel(night: string) {
  const me = useMe()
  const ids = me.data?.hostelBuildingIds
  const buildingIds = useMemo(() => ids ?? [], [ids])
  const summary = useQuery({
    queryKey: hostelKey('rollcalls', night),
    queryFn: () => hostelApi.rollcalls(night),
    enabled: buildingIds.length > 0,
  })
  // Only the warden's own buildings, as /v1/me lists them (the server answers for no others).
  const buildings = useMemo(
    () => (summary.data?.buildings ?? []).filter((b) => buildingIds.includes(b.buildingId)),
    [summary.data, buildingIds],
  )
  return { me, buildingIds, summary, buildings }
}

/** One building's list for one night (GET /v1/hostel/rollcalls/:buildingId/:night). */
export function useRollcall(buildingId: string | undefined, night: string | undefined) {
  return useQuery({
    queryKey: hostelKey('rollcall', buildingId, night),
    queryFn: () => hostelApi.rollcall(buildingId!, night!),
    enabled: Boolean(buildingId && night),
  })
}

/** Every one of the warden's buildings' lists for the night, for the bed lookup. */
export function useRollcalls(buildingIds: readonly string[], night: string) {
  return useQueries({
    queries: buildingIds.map((id) => ({
      queryKey: hostelKey('rollcall', id, night),
      queryFn: () => hostelApi.rollcall(id, night),
    })),
  })
}

/**
 * Submits the warden's marks through the outbox: saved on the phone first with a new Idempotency-Key and clientId
 * (both kept for every resend) and the time it was recorded, then sent now if the phone is online.
 */
export function submitRollcall(args: {
  buildingId: string
  night: string
  marks: RollcallMarksInput['marks']
  recordedAt: number
  label: string
}): Promise<OutboxSend> {
  return sendThroughOutbox(
    rollcallDraft({ ...args, idempotencyKey: newIdempotencyKey(), clientId: newIdempotencyKey() }),
  )
}
