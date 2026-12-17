// Hostel (Dec 2026): what the screens work out from the layout the API sends (shared/hostel.ts ApiHostelLayout). Pure.
// Counts as the server does: the in-use beds of bedrooms, and the ones with a boarder. Retired beds never reach the
// website (the API leaves them out).
import { formatRupeesFromPaise } from '@shared/format'
import {
  CHARGE_REASON_MAX,
  HOSTEL_CHARGE_MAX_PAISE,
  HOSTEL_FEE_DUE_DAYS,
  HOSTEL_FEE_ON_ACCOUNT_TEXT,
  moveOfferOf,
  PREVIOUS_YEAR_FEE_REASON,
  stayChargeOfferOf,
  stayHoldsYearFee,
  type ApiAllotment,
  type ApiStayFee,
  type ApiHostelBed,
  type ApiHostelBuilding,
  type ApiHostelFloor,
  type ApiHostelLayout,
  type ApiHostelRoom,
  type HostelGender,
  type VacateReason,
} from '@shared/hostel'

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

// ── Allotments and the hostel fee (Task 9) ───────────────────────────────────────────────────────────────────────────
//
// The forms' rules mirror the server's (server/src/hostel/charges.ts requireReason, allotments.ts move): the website
// offers the room's category amount (on a move, only a dearer room's difference) due HOSTEL_FEE_DUE_DAYS from today, and
// asks for a reason exactly when the API would refuse without one (422 reason_required).

/** "2026-12-17" plus `days`, as a date (no clock, no time zone). */
export function addDaysISO(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10)
}

/** The hostel fee's default due date: today (IST) plus 15 days. */
export const hostelDueOn = (todayIST: string): string => addDaysISO(todayIST, HOSTEL_FEE_DUE_DAYS)

/** "60,000", "₹60000.50" → paise; null when it isn't rupees (at most two decimals) up to the most one charge may be. */
export function parseRupees(raw: string): number | null {
  const cleaned = raw.trim().replace(/^₹\s*/, '').replace(/[,\s]/g, '')
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(cleaned)) return null
  const [rupees, fraction = ''] = cleaned.split('.')
  const paise = Number(rupees) * 100 + Number(fraction.padEnd(2, '0'))
  return paise <= HOSTEL_CHARGE_MAX_PAISE ? paise : null
}

/** Paise as an amount input's value: 6000000 → "60000", 6000050 → "60000.50". */
export function rupeesInput(paise: number): string {
  const whole = Math.floor(paise / 100)
  const rest = paise % 100
  return rest ? `${whole}.${String(rest).padStart(2, '0')}` : String(whole)
}

/**
 * What an allotment offers: the yearly amount of the room's category this year, as the server resolves it (by name:
 * after the rollover a room still names last year's category), or null with none.
 */
export function allotOffer(room: Pick<ApiHostelRoom, 'category'>): number | null {
  return room.category?.amountPaise ?? null
}

/**
 * What allotting this student offers (as the server's allot): 0 when this year's hostel fee is already on their account
 * (left, then back the same year; GET /students/:id/allotments hostelFeeOnAccount), with the note saying so; else the
 * room's category amount. `hostelFeeOnAccount` undefined (not loaded yet): the room's.
 */
export function allotOfferFor(
  room: Pick<ApiHostelRoom, 'category'>,
  hostelFeeOnAccount: boolean | undefined,
): { offeredPaise: number | null; note: string | null } {
  return hostelFeeOnAccount ? { offeredPaise: 0, note: HOSTEL_FEE_ON_ACCOUNT_TEXT } : { offeredPaise: allotOffer(room), note: null }
}

/**
 * What a move offers, as the server's move (moveOfferOf, shared): a dearer room's difference when the stay holds this
 * year's fee (0 when cheaper, the same, or either room's amount is unknown); the new room in full when it holds none
 * (its fee reads 'none'). `fee` undefined (not loaded): the difference.
 */
export function moveOffer(from: Pick<ApiHostelRoom, 'category'>, to: Pick<ApiHostelRoom, 'category'>, fee?: ApiStayFee): number {
  return moveOfferOf(allotOffer(from), allotOffer(to), fee)
}

/** Whether a move prices the difference (the stay holds this year's fee), as the server's move. */
export const moveByDifference = (fee: ApiStayFee | undefined): boolean => !fee || stayHoldsYearFee(fee)

/**
 * What "Charge hostel fee" offers on a stay, as the server's charge route: 0, with the note saying why, when it is
 * waived as charged on last year's account; else the room's category amount.
 */
export function stayChargeOffer(fee: ApiStayFee | undefined, room: Pick<ApiHostelRoom, 'category'>): { offeredPaise: number | null; note: string | null } {
  const offeredPaise = stayChargeOfferOf(fee, allotOffer(room))
  return { offeredPaise, note: offeredPaise === 0 && fee?.state === 'waived' ? `${PREVIOUS_YEAR_FEE_REASON}.` : null }
}

/** How many rooms have each of this year's categories (by the server's resolution). */
export function roomsByCategory(layout: ApiHostelLayout): Map<string, number> {
  const out = new Map<string, number>()
  for (const b of layout.buildings)
    for (const f of b.floors)
      for (const r of f.rooms) if (r.category) out.set(r.category.id, (out.get(r.category.id) ?? 0) + 1)
  return out
}

/** Whether the amount needs a reason: anything but the offer (less, nothing, or more); with no offer, anything but 0. */
export function reasonNeeded(offeredPaise: number | null, amountPaise: number): boolean {
  return amountPaise === 0 ? (offeredPaise ?? 0) > 0 : amountPaise !== offeredPaise
}

export interface ChargeDraft {
  /** Rupees, as typed. */
  amount: string
  dueOn: string
  reason: string
}

/** The charge fields as they open: the offer (0 when nothing is offered), due in 15 days, no reason. */
export function chargeDraft(offeredPaise: number | null, todayIST: string): ChargeDraft {
  return { amount: rupeesInput(offeredPaise ?? 0), dueOn: hostelDueOn(todayIST), reason: '' }
}

/** A bed and where it is. */
export interface BedPlace {
  building: ApiHostelBuilding
  floor: ApiHostelFloor
  room: ApiHostelRoom
  bed: ApiHostelBed
}

function* places(layout: ApiHostelLayout): Generator<BedPlace> {
  for (const building of layout.buildings)
    for (const floor of building.floors) for (const room of floor.rooms) for (const bed of room.beds) yield { building, floor, room, bed }
}

export function findBed(layout: ApiHostelLayout, bedId: string): BedPlace | null {
  for (const p of places(layout)) if (p.bed.id === bedId) return p
  return null
}

/** "Boys Block A · Ground floor · Room 101 · Bed A" */
export function placeText({ building, floor, room, bed }: BedPlace): string {
  return `${building.name} · ${floor.name} · Room ${room.number} · Bed ${bed.label}`
}

const GENDER_FITS: Record<HostelGender, readonly ('M' | 'F')[]> = { boys: ['M'], girls: ['F'], any: ['M', 'F'] }

/**
 * The beds a student may be put in: empty, in use, in a bedroom in use, in a building in use; for a boy or a girl, only
 * their own buildings and the ones for anyone (the server refuses the rest with gender_mismatch).
 */
export function freeBeds(layout: ApiHostelLayout, gender?: 'M' | 'F' | null): BedPlace[] {
  const out: BedPlace[] = []
  for (const p of places(layout)) {
    if (!p.building.active || p.room.kind !== 'bedroom' || p.room.status !== 'in_use') continue
    if (p.bed.status !== 'in_use' || p.bed.current) continue
    if (gender && !GENDER_FITS[p.building.gender].includes(gender)) continue
    out.push(p)
  }
  return out
}

/** A boarder now, and where they sleep. */
export interface BoarderRow {
  allotmentId: string
  studentId: string
  name: string
  classLabel: string
  buildingId: string
  buildingName: string
  floorName: string
  roomNumber: string
  bedId: string
  bedLabel: string
}

/** Everyone in a bed now, in the layout's order. */
export function boardersOf(layout: ApiHostelLayout): BoarderRow[] {
  const out: BoarderRow[] = []
  for (const { building, floor, room, bed } of places(layout)) {
    if (!bed.current) continue
    out.push({
      allotmentId: bed.current.allotmentId,
      studentId: bed.current.studentId,
      name: bed.current.name,
      classLabel: bed.current.classLabel,
      buildingId: building.id,
      buildingName: building.name,
      floorName: floor.name,
      roomNumber: room.number,
      bedId: bed.id,
      bedLabel: bed.label,
    })
  }
  return out
}

/**
 * After an allotment or a move: a fee was asked for and nothing was charged, so the student has no fee account this
 * year yet and the terms wait on the allotment (charged when the account is made).
 */
export function waitingForAccount(allotment: Pick<ApiAllotment, 'charged' | 'fee'>, amountPaise: number): boolean {
  if (allotment.fee) return allotment.fee.state === 'waiting' && amountPaise > 0
  return amountPaise > 0 && !allotment.charged
}

export interface StayFeeView {
  pill: { variant: 'good' | 'warn' | 'neutral'; label: string }
  text: string
  /** Only a stay with no hostel fee on the account (a waived one included) may be charged (the server refuses the rest). */
  canCharge: boolean
}

/** The line a boarder shows for their stay's hostel fee (ApiStayFee, from the server). */
export function stayFeeView(fee: ApiStayFee): StayFeeView {
  switch (fee.state) {
    case 'charged':
      return { pill: { variant: 'good', label: 'Charged' }, text: "This year's hostel fee is on the fee account.", canCharge: false }
    case 'waiting':
      return {
        pill: { variant: 'neutral', label: 'Waiting' },
        text:
          fee.amountPaise !== null
            ? `${formatRupeesFromPaise(fee.amountPaise)} will be added when this student's fee account is made.`
            : "The hostel fee will be added when this student's fee account is made.",
        canCharge: false,
      }
    case 'waived':
      return {
        pill: { variant: 'neutral', label: 'Waived' },
        text: fee.reason ? `No hostel fee charged: ${fee.reason}.` : 'No hostel fee charged for this stay.',
        // The accountant may still charge it (a waiver given by mistake is never a dead end).
        canCharge: true,
      }
    case 'upload':
      return { pill: { variant: 'neutral', label: 'Not charged' }, text: 'Loaded from the boarders upload, without a hostel fee.', canCharge: false }
    case 'none':
      return {
        pill: { variant: 'warn', label: 'Not charged' },
        text: fee.reversed ? 'The hostel fee charged for this stay was reversed.' : 'No hostel fee is on the fee account for this stay.',
        canCharge: true,
      }
  }
}

export const WAITING_TEXT = "The hostel fee will be added when this student's fee account is made."

const ALLOT_FALLBACK: Record<string, string> = {
  bed_taken: 'That bed already has a boarder. Choose another bed.',
  already_boarder: 'This student already has a bed. Move them instead.',
  gender_mismatch: 'This building is for the other gender. Choose a bed in another building.',
  gender_unknown: "The student's gender is not recorded. Fill it on their profile, or choose a building for anyone.",
  bed_not_usable: 'That bed cannot be used now. Choose another bed.',
  student_not_enrolled: 'This student has no class this academic year. Place them in a class first.',
  reason_required: 'Give a reason for charging an amount other than the one offered.',
}

/** The message for an allotment, move, vacate or charge that failed: the server's own words when it sent them. */
export function allotErrorText(error: unknown): string {
  const e = error as { code?: string; message?: string } | null
  if (e?.code && e.code in ALLOT_FALLBACK) return e.message || ALLOT_FALLBACK[e.code]!
  return hostelErrorText(error)
}

export const VACATE_REASON_LABEL: Record<VacateReason, string> = { left_hostel: 'Left the hostel', other: 'Other' }

export interface ChargeCheck {
  /** The charge to send, when the fields are good. */
  body: { amountPaise: number; dueOn: string; reason?: string } | null
  errors: { amount?: string; dueOn?: string; reason?: string }
  /** Whether the reason field shows: the amount differs from the offer. */
  needsReason: boolean
}

/**
 * The charge fields checked as the server will: an amount in rupees (at least `minPaise`: 1 when charging a stay), a due
 * date, and a reason whenever the amount isn't the one offered.
 */
export function checkCharge(offeredPaise: number | null, draft: ChargeDraft, minPaise = 0): ChargeCheck {
  const errors: ChargeCheck['errors'] = {}
  const amountPaise = parseRupees(draft.amount)
  if (amountPaise === null) errors.amount = 'Enter an amount in rupees, up to ₹10,00,000.'
  else if (amountPaise < minPaise) errors.amount = 'Enter an amount above ₹0.'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.dueOn)) errors.dueOn = 'Choose the date the fee is due.'
  const needsReason = amountPaise !== null && reasonNeeded(offeredPaise, amountPaise)
  const reason = draft.reason.trim()
  if (needsReason && !reason) errors.reason = 'Give a reason for this amount.'
  if (reason.length > CHARGE_REASON_MAX) errors.reason = `Keep the reason under ${CHARGE_REASON_MAX} characters.`
  const ok = Object.keys(errors).length === 0 && amountPaise !== null
  return {
    body: ok ? { amountPaise, dueOn: draft.dueOn, ...(needsReason ? { reason } : {}) } : null,
    errors,
    needsReason,
  }
}

/**
 * Where a boarder may move: the free beds of buildings for the same people as theirs (a boys' building's boarder to
 * boys' buildings and ones for anyone; from a building for anyone, every building), never their own bed.
 */
export function moveTargets(layout: ApiHostelLayout, fromBedId: string): BedPlace[] {
  const from = findBed(layout, fromBedId)
  if (!from) return []
  const gender = from.building.gender
  return freeBeds(layout).filter((p) => p.bed.id !== fromBedId && (gender === 'any' || p.building.gender === gender || p.building.gender === 'any'))
}
