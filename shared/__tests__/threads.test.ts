import { describe, expect, it } from 'vitest'
import {
  canMessageAt,
  DEMO_NOW,
  FIRST_QUERY_NUMBER,
  istParts,
  MESSAGING_HOURS,
  nextQueryNumber,
  ptmSlotTimes,
  ptmSlotStatuses,
  isPtmSlot,
  queryAgeHours,
  queryRef,
  parseQueryRef,
  responsePill,
  threadLink,
} from '../threads'
import { isAppPath } from '../notifications'

/** An instant from an IST wall-clock time. */
const ist = (local: string) => new Date(`${local}:00+05:30`)

describe('messaging hours (COM-6)', () => {
  it('splits an instant into the IST date, time and weekday', () => {
    expect(istParts(ist('2026-09-10T13:10'))).toEqual({ date: '2026-09-10', time: '13:10', weekday: 4 })
    // 23:00 UTC on the 9th is already the 10th in India.
    expect(istParts(new Date('2026-09-09T23:00:00Z'))).toEqual({ date: '2026-09-10', time: '04:30', weekday: 4 })
  })

  it('is open 9 AM to 5 PM on school days (Monday to Saturday)', () => {
    expect(MESSAGING_HOURS).toEqual({ start: '09:00', end: '17:00' })
    expect(canMessageAt(ist('2026-09-10T09:00'), false)).toBe(true)
    expect(canMessageAt(ist('2026-09-10T16:59'), false)).toBe(true)
    expect(canMessageAt(ist('2026-09-12T11:00'), false)).toBe(true) // Saturday
  })

  it('is closed before 9, from 5, on Sundays and on holidays', () => {
    expect(canMessageAt(ist('2026-09-10T08:59'), false)).toBe(false)
    expect(canMessageAt(ist('2026-09-10T17:00'), false)).toBe(false)
    expect(canMessageAt(ist('2026-09-13T11:00'), false)).toBe(false) // Sunday
    expect(canMessageAt(ist('2026-09-14T11:00'), true)).toBe(false) // a holiday
  })

  it('the demo school’s fixed clock is Thursday 10 September 2026, 1:10 PM IST: open', () => {
    expect(istParts(new Date(DEMO_NOW))).toEqual({ date: '2026-09-10', time: '13:10', weekday: 4 })
    expect(canMessageAt(new Date(DEMO_NOW), false)).toBe(true)
  })

  it('links a message notification inside the app for each side', () => {
    expect(threadLink('parent')).toBe('/parent/inbox?tab=messages')
    expect(threadLink('staff')).toBe('/staff?messages=open')
    expect(isAppPath(threadLink('parent'))).toBe(true)
    expect(isAppPath(threadLink('staff'))).toBe(true)
  })
})

describe('parent queries: numbering', () => {
  it('writes and reads Q-numbers', () => {
    expect(queryRef(1025)).toBe('Q-1025')
    expect(parseQueryRef('Q-1025')).toBe(1025)
    expect(parseQueryRef('q-1025')).toBeNull()
    expect(parseQueryRef('Q-0')).toBeNull()
    expect(parseQueryRef('1025')).toBeNull()
  })

  it('continues a school’s series, starting at Q-1001', () => {
    expect(FIRST_QUERY_NUMBER).toBe(1001)
    expect(nextQueryNumber(null)).toBe(1001)
    expect(nextQueryNumber(1024)).toBe(1025) // the demo: Q-1021 and Q-1024 exist
    expect(nextQueryNumber(17)).toBe(1001) // never below the first number
  })
})

describe('parent queries: the 24 h / 48 h response pills', () => {
  const now = ist('2026-09-10T13:10')

  it('an open query ages until now', () => {
    expect(queryAgeHours(ist('2026-09-10T08:10').toISOString(), null, now)).toBe(5)
    // Q-1024: raised 8 Sep 7:20 PM, still in progress at the demo's 1:10 PM on the 10th: 41 h 50 m.
    expect(queryAgeHours(ist('2026-09-08T19:20').toISOString(), null, now)).toBeCloseTo(41.833, 2)
  })

  it('a resolved query stops at its resolution', () => {
    // Q-1021: raised 18 Aug 8:10 AM, resolved 19 Aug 11:30 AM: 27 h 20 m.
    expect(
      queryAgeHours(ist('2026-08-18T08:10').toISOString(), ist('2026-08-19T11:30').toISOString(), now),
    ).toBeCloseTo(27.333, 2)
  })

  it('never goes below zero', () => {
    expect(queryAgeHours(ist('2026-09-11T08:00').toISOString(), null, now)).toBe(0)
  })

  it('good within 24 hours, attention after 24, action after 48', () => {
    expect(responsePill(0)).toBe('good')
    expect(responsePill(24)).toBe('good')
    expect(responsePill(24.01)).toBe('warn')
    expect(responsePill(48)).toBe('warn')
    expect(responsePill(48.01)).toBe('bad')
  })
})

describe('PTM slots (COM-7)', () => {
  it('cuts the PTM into whole slots', () => {
    const slots = ptmSlotTimes('09:00', '12:30', 15)
    expect(slots).toHaveLength(14)
    expect(slots[0]).toBe('09:00')
    expect(slots.at(-1)).toBe('12:15')
    expect(slots).toContain('10:30')
    // A slot that would run past the end is left out.
    expect(ptmSlotTimes('09:00', '09:50', 20)).toEqual(['09:00', '09:20'])
    expect(ptmSlotTimes('10:00', '10:00', 15)).toEqual([])
  })

  it('knows a real slot from any other time', () => {
    expect(isPtmSlot('10:30', '09:00', '12:30', 15)).toBe(true)
    expect(isPtmSlot('10:35', '09:00', '12:30', 15)).toBe(false)
    expect(isPtmSlot('12:30', '09:00', '12:30', 15)).toBe(false)
    expect(isPtmSlot('08:45', '09:00', '12:30', 15)).toBe(false)
    expect(isPtmSlot('9:00', '09:00', '12:30', 15)).toBe(false)
  })
})

describe('PTM slot statuses (shared by the web and the app)', () => {
  const ptm = {
    start: '09:00',
    end: '10:00',
    slotMinutes: 15,
    taken: { t1: ['09:15'], t2: ['09:00'] },
    bookings: [
      { staffId: 't1', studentId: 'kid-a', time: '09:30' },
      { staffId: 't1', studentId: 'kid-b', time: '09:45' },
    ],
  }

  it("marks each slot free, taken by another family or a sibling, or this child's own", () => {
    expect(ptmSlotStatuses(ptm, 't1', 'kid-a')).toEqual([
      { time: '09:00', status: 'free' },
      { time: '09:15', status: 'taken' },
      { time: '09:30', status: 'mine' },
      { time: '09:45', status: 'taken' },
    ])
  })

  it("reads only the asked teacher's slots", () => {
    expect(ptmSlotStatuses(ptm, 't2', 'kid-a').map((s) => s.status)).toEqual(['taken', 'free', 'free', 'free'])
    expect(ptmSlotStatuses({ ...ptm, taken: {} }, 't3', 'kid-a').every((s) => s.status === 'free')).toBe(true)
  })
})
