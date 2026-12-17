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

/** The boarder in a bed now: their current allotment, name and class ("7-A"; empty when they have no class this year). */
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
  /**
   * The room's hostel fee category this year (Task 9 fix): the current year's category with the name of the one the
   * room names (`feeCategoryId` may be last year's after the rollover), or null. What an allotment offers. Only for
   * school-wide readers: a warden's layout leaves it out.
   */
  category?: ApiHostelFeeCategory | null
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

// ── Allotments (Task 5) ──────────────────────────────────────────────────────────────────────────────────────────────
//
// An allotment is one student in one bed from a date, until a date. Nothing is overwritten: a move closes the old row
// ("moved") and opens a new one, a vacate closes it. At most one current (open) allotment per bed and per student.

/**
 * Why an allotment ended (as migration 0052's CHECK). left_school is set only by the student lifecycle; year_end only by
 * the year rollover, which opens the same bed again for the new year (each year's stay has its own hostel fee).
 */
export const ALLOTMENT_END_REASONS = ['moved', 'left_hostel', 'left_school', 'year_end', 'other'] as const
export type AllotmentEndReason = (typeof ALLOTMENT_END_REASONS)[number]
/** Who made it: the office, the day-one upload of current boarders, or the year rollover (a continuing boarder). */
export const ALLOTMENT_SOURCES = ['office', 'upload', 'rollover'] as const
export type AllotmentSource = (typeof ALLOTMENT_SOURCES)[number]
/** The reasons the office may give when vacating a bed. */
export const VACATE_REASONS = ['left_hostel', 'other'] as const
export type VacateReason = (typeof VACATE_REASONS)[number]

/**
 * Allotment refusals (409). bed_taken: the bed has a boarder; already_boarder: the student has a bed; gender_mismatch:
 * a boys' or girls' building and a student of the other gender; gender_unknown: the student's gender is not recorded as
 * a boy or a girl (fill it on their profile) and the building is not for anyone; bed_not_usable: the bed is out of
 * order, or its room is not a bedroom in use, or the building is inactive; student_not_enrolled: the student has no
 * place in a class this academic year.
 */
export const ALLOT_ERRORS = [
  'bed_taken',
  'already_boarder',
  'gender_mismatch',
  'gender_unknown',
  'bed_not_usable',
  'student_not_enrolled',
] as const
export type AllotError = (typeof ALLOT_ERRORS)[number]

export const ALLOTMENT_NOTE_MAX = 500
export const CHARGE_REASON_MAX = 200
/** The most one hostel charge may be (₹10 lakh). */
export const HOSTEL_CHARGE_MAX_PAISE = 100_000_000

const isoDate = z.iso.date()

/**
 * The hostel fee to charge with an allotment or a move (Task 7). The website offers the room's category amount (on a
 * move, the difference when the new room's category is dearer, else 0) due 15 days from today; a different amount needs
 * a reason (422 reason_required). 0 charges nothing.
 */
const chargeBody = z.strictObject({
  amountPaise: z.number().int().min(0).max(HOSTEL_CHARGE_MAX_PAISE),
  dueOn: isoDate,
  reason: z.string().trim().min(1).max(CHARGE_REASON_MAX).optional(),
})

/** POST /v1/hostel/allotments: a student into a free bed, from today. */
export const allotBody = z.strictObject({
  studentId: z.uuid(),
  bedId: z.uuid(),
  charge: chargeBody,
})
export type AllotInput = z.input<typeof allotBody>

/**
 * POST /v1/hostel/allotments/:id/charge (hostel.fees.edit): charges the hostel fee of a current stay that was never
 * charged (the rollover found no category of the same name, or Hostel was off). Refused (409) when the student already
 * has a hostel fee on this year's account, or has no account yet. A reason is needed unless the amount is the room's
 * category amount.
 */
export const stayChargeBody = z.strictObject({
  amountPaise: z.number().int().min(1).max(HOSTEL_CHARGE_MAX_PAISE),
  dueOn: isoDate,
  reason: z.string().trim().min(1).max(CHARGE_REASON_MAX).optional(),
})
export type StayChargeInput = z.input<typeof stayChargeBody>

/** POST /v1/hostel/allotments/:id/charge: the stay and its hostel fee's ledger entry. */
export interface ApiStayCharge {
  allotmentId: string
  entryId: string
}

/** POST /v1/hostel/allotments/:id/move: the boarder to another free bed, from today (the old allotment ends today). */
export const moveBody = z.strictObject({
  bedId: z.uuid(),
  charge: chargeBody.optional(),
})
export type MoveInput = z.input<typeof moveBody>

/** POST /v1/hostel/allotments/:id/vacate: the boarder leaves the bed on `on` (not before they came, not after today). */
export const vacateBody = z.strictObject({
  reason: z.enum(VACATE_REASONS),
  on: isoDate,
  note: z
    .string()
    .trim()
    .max(ALLOTMENT_NOTE_MAX)
    .optional()
    .transform((v) => (v ? v : undefined)),
})
export type VacateInput = z.input<typeof vacateBody>

/**
 * Hostel fee refusals. reason_required (422): the amount differs from the one offered (charging less, or nothing,
 * included) and no reason was given. A student with no fee account this year yet is not refused: the charge waits on
 * the allotment and is made when their account is generated.
 */
export const HOSTEL_CHARGE_ERRORS = ['reason_required'] as const
/** What a hostel fee charge is called on the fee account, the receipts and the reports. */
export const HOSTEL_FEE_NAME = 'Hostel fee'
/** The note the accountant sees on the account when a boarder moves to a cheaper room (nothing is refunded). */
export const CHEAPER_MOVE_NOTE = 'Moved to a cheaper room: consider a concession'
/** Days from the allotment to the hostel fee's default due date. */
export const HOSTEL_FEE_DUE_DAYS = 15
/**
 * Why a day-one boarder (loaded by the boarders upload, fee settled before ZoCampus) who is moved has no hostel fee on
 * the new stay: it is kept as a waiver, so generating the account doesn't charge it.
 */
export const DAY_ONE_WAIVER_REASON = 'Day-one boarder, fee settled before ZoCampus'
/** Allotting a student whose account already has this year's hostel fee (left, then back): 0 is offered. */
export const HOSTEL_FEE_ON_ACCOUNT_TEXT = "This year's hostel fee is already on the account."
/**
 * Why a new boarder of the new year (allotted after it began, before the rollover, so charged on last year's account)
 * who is moved has no hostel fee on the new stay: that charge is this year's. Kept as a waiver, so generation skips the
 * stay and charging it again is offered 0 (any amount needs a reason).
 */
export const PREVIOUS_YEAR_FEE_REASON = "Hostel fee charged on the previous year's account"

/**
 * Whether a stay's fee state already holds this year's hostel fee (charged, terms waiting, waived, day-one upload). Not
 * when it reads 'none' (generation couldn't charge it, or its charge was reversed) or waits with no terms kept.
 */
export function stayHoldsYearFee(fee: ApiStayFee): boolean {
  return !(fee.state === 'none' || (fee.state === 'waiting' && fee.amountPaise === null))
}

/**
 * What a move offers (server and website alike), from the rooms' category amounts this year (null: none) and the old
 * stay's fee: a stay that holds this year's fee is offered a dearer room's difference only (0 when cheaper, equal or
 * either unknown); one that holds none is offered the new room's amount in full (0 with no category).
 */
export function moveOfferOf(was: number | null, now: number | null, fee: ApiStayFee | undefined): number {
  if (fee && !stayHoldsYearFee(fee)) return now ?? 0
  return was !== null && now !== null ? Math.max(0, now - was) : 0
}

/** "Charge hostel fee" on a stay: 0 is offered when it is waived as charged on last year's account, else the room's. */
export function stayChargeOfferOf(fee: ApiStayFee | undefined, roomPaise: number | null): number | null {
  return fee?.state === 'waived' && fee.reason === PREVIOUS_YEAR_FEE_REASON ? 0 : roomPaise
}

/** One allotment, where it was, and when. `to` and `endReason` are null while it is current. */
export interface ApiAllotment {
  id: string
  studentId: string
  /** The boarder's name (a warden may see it; nothing else of the student is here). */
  studentName: string
  bedId: string
  buildingId: string
  buildingName: string
  floorName: string
  roomNumber: string
  bedLabel: string
  from: string
  to: string | null
  endReason: AllotmentEndReason | null
  source: AllotmentSource
  /** Whether the hostel fee was charged with it (false for the day-one upload: "loaded, not charged"). */
  charged: boolean
  /** What became of the stay's hostel fee this year (Task 9 fix). Only for school-wide readers, not a warden. */
  fee?: ApiStayFee
}

/**
 * A stay's hostel fee, as the fee account stands this year:
 * - charged: a hostel fee for it (or another live hostel fee for the year) is on the student's account;
 * - waiting: the student has no account this year yet; the terms asked for (if any) are charged when it is made;
 * - waived: the office charged nothing (0, with its reason);
 * - upload: loaded by the day-one boarders upload, without a fee;
 * - none: no hostel fee on the account (the rollover found no category, Hostel was off, or the charge was reversed):
 *   the accountant may charge it (POST /v1/hostel/allotments/:id/charge).
 */
export type ApiStayFee =
  | { state: 'charged' }
  | { state: 'waiting'; amountPaise: number | null; dueOn: string | null }
  | { state: 'waived'; reason: string | null }
  | { state: 'upload' }
  | { state: 'none'; reversed: boolean }
export type StayFeeState = ApiStayFee['state']

/** GET /v1/hostel/students/:id/allotments and /v1/hostel/beds/:id/allotments: newest first. */
export interface ApiAllotmentList {
  allotments: ApiAllotment[]
  /**
   * A student's list, for school-wide readers: the student's fee account this year already has a live hostel fee, so
   * allotting them again offers 0 (HOSTEL_FEE_ON_ACCOUNT_TEXT). Absent for a warden and on a bed's list.
   */
  hostelFeeOnAccount?: boolean
}

// ── Hostel fee categories (Task 7) ───────────────────────────────────────────────────────────────────────────────────
//
// Per academic year, like route fees: a name and a yearly amount ("Non-AC 4-bed", ₹60,000). Each room names one. A
// change applies to charges made afterwards. The year rollover copies the categories into the new year when it has
// none; a room's category in another year is the one of the same name.

export const FEE_CATEGORY_NAME_MAX = 80

/** POST /v1/hostel/fee-categories?year= (default: the current year). */
export const feeCategoryBody = z.strictObject({
  name: name(FEE_CATEGORY_NAME_MAX),
  amountPaise: z.number().int().min(1).max(HOSTEL_CHARGE_MAX_PAISE),
})
export type FeeCategoryInput = z.input<typeof feeCategoryBody>

/** PATCH /v1/hostel/fee-categories/:id */
export const feeCategoryPatchBody = feeCategoryBody.partial().refine(somethingToChange, 'nothing to change')
export type FeeCategoryPatchInput = z.input<typeof feeCategoryPatchBody>

export interface ApiHostelFeeCategory {
  id: string
  academicYearId: string
  name: string
  amountPaise: number
}

/** GET /v1/hostel/fee-categories?year=: the year's categories, by name. */
export interface ApiHostelFeeCategoryList {
  year: { id: string; label: string }
  categories: ApiHostelFeeCategory[]
}
