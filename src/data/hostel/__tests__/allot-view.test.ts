// Hostel (Task 9): the pure rules behind the allotment, move and charge forms. They mirror the server
// (server/src/hostel/charges.ts requireReason, allotments.ts move's offer) so the website asks for a reason exactly when
// the API would refuse without one.
import { describe, expect, it } from 'vitest'
import { PREVIOUS_YEAR_FEE_REASON, type ApiHostelBuilding, type ApiHostelFeeCategory, type ApiHostelLayout, type ApiHostelRoom } from '@shared/hostel'
import {
  addDaysISO,
  allotErrorText,
  allotOffer,
  allotOfferFor,
  boardersOf,
  chargeDraft,
  checkCharge,
  findBed,
  freeBeds,
  hostelDueOn,
  moveByDifference,
  moveOffer,
  moveTargets,
  parseRupees,
  placeText,
  reasonNeeded,
  roomsByCategory,
  rupeesInput,
  stayChargeOffer,
  stayFeeView,
  waitingForAccount,
} from '../view'

const cat = (id: string, rupees: number): ApiHostelFeeCategory => ({ id, academicYearId: 'y', name: id, amountPaise: rupees * 100 })
const CATS: Record<string, ApiHostelFeeCategory> = { c60: cat('c60', 60_000), c75: cat('c75', 75_000) }

/** A room as the server sends it: `feeCategoryId` as stored, `category` resolved for this year. */
function room(id: string, categoryId: string | null, beds: ApiHostelRoom['beds'], extra: Partial<ApiHostelRoom> = {}): ApiHostelRoom {
  const category = categoryId ? (CATS[categoryId] ?? null) : null
  return { id, number: id, kind: 'bedroom', feeCategoryId: categoryId, category, ac: false, attachedBath: false, notes: null, status: 'in_use', beds, ...extra }
}
const bed = (id: string, label: string, boarder?: string, status: 'in_use' | 'out_of_order' = 'in_use') => ({
  id,
  label,
  status,
  position: 0,
  current: boarder ? { allotmentId: `a-${id}`, studentId: `s-${boarder}`, name: boarder, classLabel: '7-A' } : null,
})

function building(id: string, gender: ApiHostelBuilding['gender'], rooms: ApiHostelRoom[], active = true): ApiHostelBuilding {
  return { id, name: `Block ${id}`, gender, active, position: 0, wardens: [], floors: [{ id: `f-${id}`, name: 'Ground floor', position: 0, rooms }] }
}

const LAYOUT: ApiHostelLayout = {
  buildings: [
    building('B', 'boys', [
      room('101', 'c60', [bed('b1', 'A', 'Arjun'), bed('b2', 'B'), bed('b3', 'C', undefined, 'out_of_order')]),
      room('102', 'c75', [bed('b4', 'A')], { status: 'repair' }),
      room('W', null, [bed('b5', 'A')], { kind: 'warden' }),
    ]),
    building('G', 'girls', [room('201', null, [bed('g1', 'A'), bed('g2', 'B', 'Diya')])]),
    building('X', 'any', [room('301', 'c75', [bed('x1', 'A')])], false),
  ],
  occupancy: { beds: 0, filled: 0 },
}

describe('the hostel fee due date', () => {
  it('is today (IST) plus 15 days, across a month end', () => {
    expect(hostelDueOn('2026-12-17')).toBe('2027-01-01')
    expect(hostelDueOn('2026-02-20')).toBe('2026-03-07')
    expect(addDaysISO('2026-12-31', 1)).toBe('2027-01-01')
  })
})

describe('rupees in, paise out', () => {
  it('reads whole rupees, paise, commas and ₹', () => {
    expect(parseRupees('60000')).toBe(6_000_000)
    expect(parseRupees('₹60,000.5')).toBe(6_000_050)
    expect(parseRupees(' 0 ')).toBe(0)
  })
  it('refuses what is not an amount, or over ₹10 lakh', () => {
    expect(parseRupees('')).toBeNull()
    expect(parseRupees('-5')).toBeNull()
    expect(parseRupees('1.234')).toBeNull()
    expect(parseRupees('abc')).toBeNull()
    expect(parseRupees('1000001')).toBeNull()
  })
  it('writes paise back as an input value', () => {
    expect(rupeesInput(6_000_000)).toBe('60000')
    expect(rupeesInput(6_000_050)).toBe('60000.50')
  })
})

describe('what is offered', () => {
  it("an allotment offers the room's category amount this year, as the server resolved it, or nothing known", () => {
    expect(allotOffer(LAYOUT.buildings[0]!.floors[0]!.rooms[0]!)).toBe(6_000_000)
    expect(allotOffer(LAYOUT.buildings[1]!.floors[0]!.rooms[0]!)).toBeNull()
    // The room still names last year's category; the server resolved this year's of the same name.
    const rolled = { ...room('r', null, []), feeCategoryId: 'last-years-c60', category: CATS.c60! }
    expect(allotOffer(rolled)).toBe(6_000_000)
    // A year with no category of that name.
    expect(allotOffer({ category: null })).toBeNull()
  })
  it('a move offers only a dearer room’s difference; 0 when cheaper, the same, or either is unknown', () => {
    const [r60, r75] = [room('a', 'c60', []), room('b', 'c75', [])]
    expect(moveOffer(r60, r75)).toBe(1_500_000)
    expect(moveOffer(r75, r60)).toBe(0)
    expect(moveOffer(r60, r60)).toBe(0)
    expect(moveOffer(room('c', null, []), r75)).toBe(0)
    // Last year's ids on both rooms: still this year's difference.
    const [old60, old75]: ApiHostelRoom[] = [
      { ...r60, feeCategoryId: 'old-60' },
      { ...r75, feeCategoryId: 'old-75' },
    ]
    expect(moveOffer(old60!, old75!)).toBe(1_500_000)
  })
  it('a stay with no hostel fee this year is offered the new room in full (as the server: R2)', () => {
    const [r60, r75, none] = [room('a', 'c60', []), room('b', 'c75', []), room('c', null, [])]
    const unpaid = { state: 'none', reversed: false } as const
    expect(moveOffer(r60, r75, unpaid)).toBe(7_500_000)
    expect(moveOffer(r75, r60, unpaid)).toBe(6_000_000)
    expect(moveOffer(none, r75, unpaid)).toBe(7_500_000)
    expect(moveOffer(r60, none, unpaid)).toBe(0)
    expect(moveOffer(r60, r75, { state: 'none', reversed: true })).toBe(7_500_000)
    expect(moveOffer(r60, r75, { state: 'waiting', amountPaise: null, dueOn: null })).toBe(7_500_000)
    expect(moveByDifference(unpaid)).toBe(false)
    // Holding this year's fee (charged, terms waiting, waived, day-one): the difference.
    for (const fee of [
      { state: 'charged' },
      { state: 'waiting', amountPaise: 6_000_000, dueOn: '2026-12-01' },
      { state: 'waived', reason: PREVIOUS_YEAR_FEE_REASON },
      { state: 'upload' },
    ] as const) {
      expect(moveOffer(r60, r75, fee)).toBe(1_500_000)
      expect(moveByDifference(fee)).toBe(true)
    }
    expect(moveByDifference(undefined)).toBe(true)
  })
  it('charging a stay waived as charged on last year’s account offers 0 and says why (as the server: R1)', () => {
    const r60 = room('a', 'c60', [])
    expect(stayChargeOffer({ state: 'waived', reason: PREVIOUS_YEAR_FEE_REASON }, r60)).toEqual({
      offeredPaise: 0,
      note: `${PREVIOUS_YEAR_FEE_REASON}.`,
    })
    expect(stayChargeOffer({ state: 'waived', reason: 'Staff ward' }, r60)).toEqual({ offeredPaise: 6_000_000, note: null })
    expect(stayChargeOffer({ state: 'none', reversed: false }, r60)).toEqual({ offeredPaise: 6_000_000, note: null })
    expect(reasonNeeded(stayChargeOffer({ state: 'waived', reason: PREVIOUS_YEAR_FEE_REASON }, r60).offeredPaise, 6_000_000)).toBe(true)
  })
  it("offers 0, and says why, when this year's hostel fee is already on the student's account (left, then back)", () => {
    const r60 = room('a', 'c60', [])
    expect(allotOfferFor(r60, true)).toEqual({ offeredPaise: 0, note: "This year's hostel fee is already on the account." })
    expect(allotOfferFor(r60, false)).toEqual({ offeredPaise: 6_000_000, note: null })
    // Not known yet (the student's stays still loading): the room's offer.
    expect(allotOfferFor(r60, undefined)).toEqual({ offeredPaise: 6_000_000, note: null })
    expect(allotOfferFor(room('c', null, []), true)).toEqual({ offeredPaise: 0, note: "This year's hostel fee is already on the account." })
    // The form pre-fills 0, and anything more needs a reason (as the server: 422 reason_required).
    expect(chargeDraft(allotOfferFor(r60, true).offeredPaise, '2026-12-17').amount).toBe('0')
    expect(reasonNeeded(0, 6_000_000)).toBe(true)
  })
  it('pre-fills the offer (0 when none) due in 15 days', () => {
    expect(chargeDraft(6_000_000, '2026-12-17')).toEqual({ amount: '60000', dueOn: '2027-01-01', reason: '' })
    expect(chargeDraft(null, '2026-12-17')).toEqual({ amount: '0', dueOn: '2027-01-01', reason: '' })
  })
})

describe('when a reason is needed (as the server: 422 reason_required)', () => {
  it('not for the amount offered', () => {
    expect(reasonNeeded(6_000_000, 6_000_000)).toBe(false)
    expect(reasonNeeded(null, 0)).toBe(false)
    expect(reasonNeeded(0, 0)).toBe(false)
  })
  it('for less than offered, nothing included', () => {
    expect(reasonNeeded(6_000_000, 5_000_000)).toBe(true)
    expect(reasonNeeded(6_000_000, 0)).toBe(true)
  })
  it('for any other amount, more included, or an amount when nothing was offered', () => {
    expect(reasonNeeded(6_000_000, 7_000_000)).toBe(true)
    expect(reasonNeeded(null, 100)).toBe(true)
  })
})

describe('beds', () => {
  it('finds a bed with its building, floor and room, and names the place', () => {
    const place = findBed(LAYOUT, 'b2')!
    expect(place.room.number).toBe('101')
    expect(placeText(place)).toBe('Block B · Ground floor · Room 101 · Bed B')
    expect(findBed(LAYOUT, 'nope')).toBeNull()
  })
  it('free beds: in use, empty, in a bedroom in use, in a building in use', () => {
    expect(freeBeds(LAYOUT).map((p) => p.bed.id)).toEqual(['b2', 'g1'])
  })
  it("free beds for a boy or a girl: their own buildings and ones for anyone", () => {
    expect(freeBeds(LAYOUT, 'M').map((p) => p.bed.id)).toEqual(['b2'])
    expect(freeBeds(LAYOUT, 'F').map((p) => p.bed.id)).toEqual(['g1'])
  })
  it("moves to free beds of the boarder's own kind of building", () => {
    expect(moveTargets(LAYOUT, 'b1').map((p) => p.bed.id)).toEqual(['b2'])
    expect(moveTargets(LAYOUT, 'g2').map((p) => p.bed.id)).toEqual(['g1'])
    expect(moveTargets(LAYOUT, 'nope')).toEqual([])
  })
  it('lists the boarders, with where they sleep', () => {
    const rows = boardersOf(LAYOUT)
    expect(rows.map((r) => [r.name, r.buildingId, r.roomNumber, r.bedLabel])).toEqual([
      ['Arjun', 'B', '101', 'A'],
      ['Diya', 'G', '201', 'B'],
    ])
  })
})

describe('after an allotment', () => {
  it('a fee asked for but not charged waits for the fee account', () => {
    expect(waitingForAccount({ charged: false }, 6_000_000)).toBe(true)
    expect(waitingForAccount({ charged: true }, 6_000_000)).toBe(false)
    expect(waitingForAccount({ charged: false }, 0)).toBe(false)
  })
  it("takes the server's word when it sends the stay's fee", () => {
    expect(waitingForAccount({ charged: false, fee: { state: 'waiting', amountPaise: 1, dueOn: null } }, 100)).toBe(true)
    expect(waitingForAccount({ charged: false, fee: { state: 'charged' } }, 100)).toBe(false)
  })
})

describe("a stay's hostel fee line", () => {
  it('offers Charge hostel fee when no hostel fee is on the account, a waived stay included', () => {
    const states = [
      { state: 'charged' },
      { state: 'waiting', amountPaise: 6_000_000, dueOn: '2027-01-01' },
      { state: 'waived', reason: 'Staff ward' },
      { state: 'upload' },
      { state: 'none', reversed: false },
      { state: 'none', reversed: true },
    ] as const
    expect(states.map((f) => [f.state, stayFeeView(f).pill.label, stayFeeView(f).canCharge])).toEqual([
      ['charged', 'Charged', false],
      ['waiting', 'Waiting', false],
      ['waived', 'Waived', true],
      ['upload', 'Not charged', false],
      ['none', 'Not charged', true],
      ['none', 'Not charged', true],
    ])
  })
  it('says what happens, in plain words', () => {
    expect(stayFeeView({ state: 'waiting', amountPaise: 6_000_000, dueOn: null }).text).toBe(
      "₹60,000 will be added when this student's fee account is made.",
    )
    expect(stayFeeView({ state: 'waived', reason: 'Staff ward' }).text).toBe('No hostel fee charged: Staff ward.')
    expect(stayFeeView({ state: 'upload' }).text).toMatch(/upload/)
    expect(stayFeeView({ state: 'none', reversed: true }).text).toMatch(/reversed/)
  })
})

describe('rooms per category', () => {
  it("counts by this year's resolved category, not the id a room stores", () => {
    const counted = roomsByCategory({
      buildings: [building('Z', 'any', [{ ...room('1', 'c60', []), feeCategoryId: 'old' }, room('2', 'c60', []), room('3', null, [])])],
      occupancy: { beds: 0, filled: 0 },
    })
    expect([...counted]).toEqual([['c60', 2]])
  })
})

describe('allotment errors', () => {
  it("uses the server's words for its refusals", () => {
    expect(allotErrorText({ code: 'bed_taken', message: 'Bed A already has a boarder. Choose another bed.' })).toBe(
      'Bed A already has a boarder. Choose another bed.',
    )
  })
  it('has its own words when the server sent none', () => {
    expect(allotErrorText({ code: 'gender_unknown' })).toMatch(/gender/i)
    expect(allotErrorText({ code: 'student_not_enrolled' })).toMatch(/class/i)
    expect(allotErrorText({ code: 'reason_required' })).toMatch(/reason/i)
    expect(allotErrorText(null)).toBe('That did not save. Try again.')
  })
})

describe('checking the charge fields', () => {
  const draft = { amount: '60000', dueOn: '2027-01-01', reason: '' }
  it('sends the offer as it is, with no reason', () => {
    expect(checkCharge(6_000_000, draft)).toEqual({
      body: { amountPaise: 6_000_000, dueOn: '2027-01-01' },
      errors: {},
      needsReason: false,
    })
  })
  it('blocks a lower amount, or nothing, until a reason is given', () => {
    const less = checkCharge(6_000_000, { ...draft, amount: '0' })
    expect(less.body).toBeNull()
    expect(less.needsReason).toBe(true)
    expect(less.errors.reason).toBeTruthy()
    expect(checkCharge(6_000_000, { ...draft, amount: '0', reason: ' Staff ward ' }).body).toEqual({
      amountPaise: 0,
      dueOn: '2027-01-01',
      reason: 'Staff ward',
    })
  })
  it('refuses a bad amount, a missing date, and 0 when charging a stay', () => {
    expect(checkCharge(6_000_000, { ...draft, amount: 'abc' }).errors.amount).toBeTruthy()
    expect(checkCharge(6_000_000, { ...draft, dueOn: '' }).errors.dueOn).toBeTruthy()
    expect(checkCharge(null, { ...draft, amount: '0' }, 1).errors.amount).toBeTruthy()
  })
})
