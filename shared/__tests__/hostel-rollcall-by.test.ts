import { describe, expect, it } from 'vitest'
import {
  isRollcallBy,
  ROLLCALL_BY_DEFAULT,
  rollcallByOf,
  rollcallDeadlineOf,
  rollcallSettingsBody,
} from '../hostel-rollcall'

const ist = (local: string) => new Date(`${local}+05:30`)

describe('"roll call expected by"', () => {
  it('defaults to 22:00 when the school has not set it, or set something that is not a time', () => {
    expect(ROLLCALL_BY_DEFAULT).toBe('22:00')
    expect(rollcallByOf({})).toBe('22:00')
    expect(rollcallByOf(null)).toBe('22:00')
    expect(rollcallByOf({ hostel: { rollcallBy: '25:00' } })).toBe('22:00')
    expect(rollcallByOf({ hostel: { rollcallBy: '21:30' } })).toBe('21:30')
  })

  it('is an evening or night time: 17:00 to 05:59', () => {
    expect(['17:00', '21:30', '23:59', '00:00', '05:59'].every(isRollcallBy)).toBe(true)
    expect(['06:00', '12:00', '16:59', '9:00', '2200', 22, null].some(isRollcallBy)).toBe(false)
    expect(rollcallSettingsBody.safeParse({ rollcallBy: '21:00' }).success).toBe(true)
    expect(rollcallSettingsBody.safeParse({ rollcallBy: '10:00' }).success).toBe(false)
  })

  it('falls on the night date, or the next date for a time after midnight', () => {
    expect(rollcallDeadlineOf('2026-12-16', '22:00')).toEqual(ist('2026-12-16T22:00:00'))
    expect(rollcallDeadlineOf('2026-12-16', '00:30')).toEqual(ist('2026-12-17T00:30:00'))
    expect(rollcallDeadlineOf('2026-12-31', '23:15')).toEqual(ist('2026-12-31T23:15:00'))
  })
})
