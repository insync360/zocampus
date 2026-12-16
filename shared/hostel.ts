// Hostel (Dec 2026; docs/superpowers/specs/2026-12-16-hostel-design.md): the layout contract shared by the API, the
// website and the app, and the pure layout rules all three apply.
//
// - A building has floors in order, a floor has rooms, a room has beds. Nothing with history is deleted: a floor, room
//   or bed is retired (it stays for past allotments), a building is made inactive.
// - The quick floor setup makes N rooms of M beds, numbered from X ("101".."112"), beds "A".."T" or "1".."20".
// - Pure: no DOM, no Node.
import { z } from 'zod'

// ── Values (as migration 0051's CHECKs) ──────────────────────────────────────────────────────────────────────────────

export const HOSTEL_GENDERS = ['boys', 'girls', 'any'] as const
export type HostelGender = (typeof HOSTEL_GENDERS)[number]
/** A bedroom, or a non-residential room. */
export const ROOM_KINDS = ['bedroom', 'warden', 'store', 'sick', 'common'] as const
export type RoomKind = (typeof ROOM_KINDS)[number]
export const ROOM_STATUSES = ['in_use', 'repair'] as const
export type RoomStatus = (typeof ROOM_STATUSES)[number]
export const BED_STATUSES = ['in_use', 'out_of_order'] as const
export type BedStatus = (typeof BED_STATUSES)[number]
export const BED_LABEL_STYLES = ['letters', 'numbers'] as const
export type BedLabelStyle = (typeof BED_LABEL_STYLES)[number]

/** The quick floor setup's limits, and a room's most beds. */
export const QUICK_ROOMS_MAX = 60
export const BEDS_PER_ROOM_MAX = 20
/** The most wardens one building lists. */
export const WARDENS_MAX = 20

export const BUILDING_NAME_MAX = 80
export const FLOOR_NAME_MAX = 40
export const ROOM_NUMBER_MAX = 20
export const ROOM_NOTES_MAX = 500
export const BED_LABEL_MAX = 10

/** The layout's own error codes (409). bed_occupied: details { studentName, bedLabel }. */
export const HOSTEL_LAYOUT_ERRORS = ['bed_occupied', 'room_number_taken'] as const

// ── Rules ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const LETTERS = 'ABCDEFGHIJKLMNOPQRST'

/** The labels of a style, in order: A..T or 1..20. */
function labelsOf(style: BedLabelStyle): string[] {
  return Array.from({ length: BEDS_PER_ROOM_MAX }, (_, i) => (style === 'letters' ? LETTERS[i]! : String(i + 1)))
}

function wholeIn(value: number, min: number, max: number, name: string): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be a whole number from ${min} to ${max}`)
  }
}

/** The rooms of a quick floor setup: `count` rooms numbered from `startNumber`, each with `bedsPerRoom` beds. */
export function quickFloorRooms(input: {
  count: number
  bedsPerRoom: number
  startNumber: number
  bedLabels: BedLabelStyle
}): { number: string; beds: string[] }[] {
  wholeIn(input.count, 1, QUICK_ROOMS_MAX, 'count')
  wholeIn(input.bedsPerRoom, 1, BEDS_PER_ROOM_MAX, 'bedsPerRoom')
  wholeIn(input.startNumber, 0, Number.MAX_SAFE_INTEGER, 'startNumber')
  const beds = labelsOf(input.bedLabels).slice(0, input.bedsPerRoom)
  return Array.from({ length: input.count }, (_, i) => ({ number: String(input.startNumber + i), beds: [...beds] }))
}

/** `add` new bed labels in the style's order, skipping the ones in use. Throws past the style's 20 labels. */
export function nextBedLabels(existing: readonly string[], add: number, style: BedLabelStyle): string[] {
  wholeIn(add, 0, BEDS_PER_ROOM_MAX, 'add')
  const used = new Set(existing)
  const free = labelsOf(style).filter((label) => !used.has(label))
  if (free.length < add) throw new RangeError(`a room has at most ${BEDS_PER_ROOM_MAX} beds`)
  return free.slice(0, add)
}

/** The style of a room's beds: numbers when every label is a number, otherwise letters. */
export function bedLabelStyleOf(labels: readonly string[]): BedLabelStyle {
  return labels.length > 0 && labels.every((l) => /^\d+$/.test(l)) ? 'numbers' : 'letters'
}

// ── Bodies ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const name = (max: number) => z.string().trim().min(1).max(max)
const somethingToChange = (b: object) => Object.keys(b).length > 0
/** Optional notes: an empty one is no notes (the column holds 1-500 characters or nothing). */
const notes = z
  .string()
  .trim()
  .max(ROOM_NOTES_MAX)
  .nullable()
  .transform((v) => (v ? v : null))
const bedCount = z.number().int().min(0).max(BEDS_PER_ROOM_MAX)
/** Set to retire it (it stays for the history); there is no un-retire. */
const retire = z.literal(true)

/** POST /v1/hostel/buildings */
export const buildingBody = z.strictObject({
  name: name(BUILDING_NAME_MAX),
  gender: z.enum(HOSTEL_GENDERS),
})
export type BuildingInput = z.input<typeof buildingBody>

/** PATCH /v1/hostel/buildings/:id: active false takes it out of use (refused while anyone boards there). */
export const buildingPatchBody = z
  .strictObject({ name: name(BUILDING_NAME_MAX), gender: z.enum(HOSTEL_GENDERS), active: z.boolean() })
  .partial()
  .refine(somethingToChange, 'nothing to change')
export type BuildingPatchInput = z.input<typeof buildingPatchBody>

/** PUT /v1/hostel/buildings/:id/wardens: the building's whole list (active staff of the school). */
export const wardensBody = z.strictObject({
  staffIds: z
    .array(z.uuid())
    .max(WARDENS_MAX)
    .refine((ids) => new Set(ids).size === ids.length, 'each person once'),
})
export type WardensInput = z.input<typeof wardensBody>

/** POST /v1/hostel/buildings/:id/floors (added after the building's last floor). */
export const floorBody = z.strictObject({ name: name(FLOOR_NAME_MAX) })
export type FloorInput = z.input<typeof floorBody>

/** PATCH /v1/hostel/floors/:id: rename, move, or retire it with its rooms and beds. */
export const floorPatchBody = z
  .strictObject({ name: name(FLOOR_NAME_MAX), position: z.number().int().min(0).max(999), retired: retire })
  .partial()
  .refine(somethingToChange, 'nothing to change')
export type FloorPatchInput = z.input<typeof floorPatchBody>

/** POST /v1/hostel/floors/:id/quick-rooms: N bedrooms of M beds, numbered from X. */
export const quickRoomsBody = z.strictObject({
  count: z.number().int().min(1).max(QUICK_ROOMS_MAX),
  bedsPerRoom: z.number().int().min(1).max(BEDS_PER_ROOM_MAX),
  startNumber: z.number().int().min(0).max(999_999),
  bedLabels: z.enum(BED_LABEL_STYLES).default('letters'),
})
export type QuickRoomsInput = z.input<typeof quickRoomsBody>

/** POST /v1/hostel/floors/:id/rooms */
export const roomBody = z.strictObject({
  number: name(ROOM_NUMBER_MAX),
  kind: z.enum(ROOM_KINDS).default('bedroom'),
  bedCount: bedCount.default(0),
  bedLabels: z.enum(BED_LABEL_STYLES).default('letters'),
  feeCategoryId: z.uuid().nullable().optional(),
  ac: z.boolean().optional(),
  attachedBath: z.boolean().optional(),
  notes: notes.optional(),
})
export type RoomInput = z.input<typeof roomBody>

/**
 * PATCH /v1/hostel/rooms/:id. bedCount sets how many live beds the room has: more adds beds after the last label, fewer
 * retires empty beds, last first (refused with bed_occupied when the boarders would not fit).
 */
export const roomPatchBody = z
  .strictObject({
    number: name(ROOM_NUMBER_MAX),
    kind: z.enum(ROOM_KINDS),
    feeCategoryId: z.uuid().nullable(),
    ac: z.boolean(),
    attachedBath: z.boolean(),
    notes,
    status: z.enum(ROOM_STATUSES),
    bedCount,
    retired: retire,
  })
  .partial()
  .refine(somethingToChange, 'nothing to change')
export type RoomPatchInput = z.input<typeof roomPatchBody>

/** PATCH /v1/hostel/beds/:id: rename, out of order (refused with a boarder), or retire. */
export const bedPatchBody = z
  .strictObject({ label: name(BED_LABEL_MAX), status: z.enum(BED_STATUSES), retired: retire })
  .partial()
  .refine(somethingToChange, 'nothing to change')
export type BedPatchInput = z.input<typeof bedPatchBody>

// ── Responses ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The boarder in a bed now (always null until allotments arrive). */
export interface ApiBedBoarder {
  allotmentId: string
  studentId: string
  name: string
  classLabel: string
}

export interface ApiHostelBed {
  id: string
  label: string
  status: BedStatus
  position: number
  current: ApiBedBoarder | null
}

export interface ApiHostelRoom {
  id: string
  number: string
  kind: RoomKind
  feeCategoryId: string | null
  ac: boolean
  attachedBath: boolean
  notes: string | null
  status: RoomStatus
  beds: ApiHostelBed[]
}

export interface ApiHostelFloor {
  id: string
  name: string
  position: number
  rooms: ApiHostelRoom[]
}

export interface ApiHostelWarden {
  staffId: string
  name: string
}

export interface ApiHostelBuilding {
  id: string
  name: string
  gender: HostelGender
  active: boolean
  position: number
  wardens: ApiHostelWarden[]
  floors: ApiHostelFloor[]
}

/**
 * GET /v1/hostel/layout: the live layout (retired floors, rooms and beds left out), and how full it is: in-use beds of
 * bedrooms in active buildings, and how many of them have a boarder.
 */
export interface ApiHostelLayout {
  buildings: ApiHostelBuilding[]
  occupancy: { beds: number; filled: number }
}
