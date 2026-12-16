// Hostel (Dec 2026): what the screens work out from the layout the API sends (shared/hostel.ts ApiHostelLayout). Pure.
// Counts as the server does: the in-use beds of bedrooms, and the ones with a boarder. Retired beds never reach the
// website (the API leaves them out).
import type { ApiHostelBed, ApiHostelBuilding, ApiHostelFloor, ApiHostelRoom, HostelGender } from '@shared/hostel'

export interface Occupancy {
  beds: number
  filled: number
}

/** Whether the bed counts toward a building's capacity: a bed in use, of a bedroom. */
export function isLiveBed(room: Pick<ApiHostelRoom, 'kind'>, bed: Pick<ApiHostelBed, 'status'>): boolean {
  return room.kind === 'bedroom' && bed.status === 'in_use'
}

export function occupancyOf(of: ApiHostelFloor | ApiHostelBuilding): Occupancy {
  const floors = 'floors' in of ? of.floors : [of]
  const out: Occupancy = { beds: 0, filled: 0 }
  for (const f of floors) {
    for (const r of f.rooms) {
      for (const b of r.beds) {
        if (!isLiveBed(r, b)) continue
        out.beds += 1
        if (b.current) out.filled += 1
      }
    }
  }
  return out
}

/** "38 of 48 beds filled" */
export function occupancyText({ beds, filled }: Occupancy): string {
  return `${filled} of ${beds} ${beds === 1 ? 'bed' : 'beds'} filled`
}

export const GENDER_LABEL: Record<HostelGender, string> = { boys: 'Boys', girls: 'Girls', any: 'Boys and girls' }

export const KIND_LABEL = {
  bedroom: 'Bedroom',
  warden: "Warden's room",
  store: 'Store',
  sick: 'Sick room',
  common: 'Common room',
} as const

/** The message for a layout write that failed: the server's own words, with the boarder named for bed_occupied. */
export function hostelErrorText(error: unknown): string {
  const e = error as { code?: string; message?: string; details?: { studentName?: string; bedLabel?: string } } | null
  if (e?.code === 'bed_occupied') {
    const { studentName, bedLabel } = e.details ?? {}
    return studentName
      ? `${studentName} sleeps in bed ${bedLabel ?? ''}. Move them to another bed first.`.replace('  ', ' ')
      : 'A boarder is in that bed. Move them to another bed first.'
  }
  if (e?.code === 'room_number_taken') return 'Another room on this floor has that number. Pick a different number.'
  if (e?.code === 'module_unavailable') return 'Hostel is switched off for this school. Turn it on in Settings, Modules.'
  return e?.message ?? 'That did not save. Try again.'
}
