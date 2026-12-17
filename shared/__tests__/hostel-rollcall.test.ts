import { describe, expect, it } from 'vitest'
import {
  CLOCK_SKEW_MS,
  countMarks,
  LATE_SYNC_MS,
  nightCutoffOf,
  nightOf,
  nightStartOf,
  rollcallCorrectBody,
  rollcallMarksBody,
  wardenCanEdit,
  wardenWriteTime,
} from '../hostel-rollcall'

const ist = (local: string) => new Date(`${local}+05:30`)
const CLIENT = '0195f000-0000-7000-8000-000000000001'
const STUDENT = '0195f000-0000-7000-8000-0000000000aa'

describe('nightOf', () => {
  it('names a night by its evening: 23:30 on 16 Dec and 02:00 on 17 Dec are both the night of 16 Dec', () => {
    expect(nightOf(ist('2026-12-16T23:30:00'))).toBe('2026-12-16')
    expect(nightOf(ist('2026-12-17T02:00:00'))).toBe('2026-12-16')
  })

  it('turns over at 06:00 IST', () => {
    expect(nightOf(ist('2026-12-17T05:59:59'))).toBe('2026-12-16')
    expect(nightOf(ist('2026-12-17T06:00:00'))).toBe('2026-12-17')
    // Across a month and a year.
    expect(nightOf(ist('2027-01-01T03:00:00'))).toBe('2026-12-31')
  })
})

describe('wardenCanEdit', () => {
  it('is true until 06:00 IST the next morning', () => {
    expect(wardenCanEdit('2026-12-16', ist('2026-12-17T05:59:00'))).toBe(true)
    expect(wardenCanEdit('2026-12-16', ist('2026-12-17T06:00:00'))).toBe(false)
    expect(wardenCanEdit('2026-12-16', ist('2026-12-16T21:00:00'))).toBe(true)
  })

  it('knows when a night starts and closes', () => {
    expect(nightStartOf('2026-12-16').toISOString()).toBe(ist('2026-12-16T06:00:00').toISOString())
    expect(nightCutoffOf('2026-12-16').toISOString()).toBe(ist('2026-12-17T06:00:00').toISOString())
    expect(() => nightStartOf('2026-02-30')).toThrow(RangeError)
  })
})

describe('wardenWriteTime (offline phones)', () => {
  const night = '2026-12-16'

  it('takes an online write inside the window at the server time', () => {
    const now = ist('2026-12-16T22:00:00')
    expect(wardenWriteTime(night, now)).toEqual({ ok: true, at: now, late: false })
  })

  it('closes an online write after 06:00, and one before the night started', () => {
    expect(wardenWriteTime(night, ist('2026-12-17T06:00:00'))).toMatchObject({ ok: false, code: 'rollcall_closed' })
    expect(wardenWriteTime(night, ist('2026-12-16T05:00:00'))).toMatchObject({ ok: false, code: 'rollcall_not_open' })
  })

  it('takes marks recorded before the cutoff that arrive after it (a late sync), at the recorded time', () => {
    const recorded = ist('2026-12-16T22:15:00')
    const r = wardenWriteTime(night, ist('2026-12-17T08:00:00'), recorded.toISOString())
    expect(r).toEqual({ ok: true, at: recorded, late: true })
  })

  it('refuses marks recorded after the cutoff, or arriving more than a day after it', () => {
    expect(wardenWriteTime(night, ist('2026-12-17T08:00:00'), ist('2026-12-17T06:30:00').toISOString())).toMatchObject({
      ok: false,
      code: 'rollcall_closed',
    })
    const tooLate = new Date(nightCutoffOf(night).getTime() + LATE_SYNC_MS + 1000)
    expect(wardenWriteTime(night, tooLate, ist('2026-12-16T22:00:00').toISOString())).toMatchObject({
      ok: false,
      code: 'rollcall_closed',
    })
  })

  it('trusts the phone only within bounds: never after now, never before the night', () => {
    const now = ist('2026-12-16T22:00:00')
    // A phone a minute fast: counted at the server's time.
    const fast = new Date(now.getTime() + 60_000).toISOString()
    expect(wardenWriteTime(night, now, fast)).toEqual({ ok: true, at: now, late: false })
    const wayAhead = new Date(now.getTime() + CLOCK_SKEW_MS + 1000).toISOString()
    expect(wardenWriteTime(night, now, wayAhead)).toMatchObject({ ok: false, code: 'bad_request' })
    expect(wardenWriteTime(night, now, ist('2026-12-16T05:00:00').toISOString())).toMatchObject({
      ok: false,
      code: 'bad_request',
    })
    expect(wardenWriteTime(night, now, 'yesterday')).toMatchObject({ ok: false, code: 'bad_request' })
  })
})

describe('bodies', () => {
  it('needs a note for away with permission, and never takes on_leave from a person', () => {
    const base = { submit: false, clientId: CLIENT }
    expect(
      rollcallMarksBody.safeParse({ ...base, marks: [{ studentId: STUDENT, mark: 'away_permitted' }] }).success,
    ).toBe(false)
    const noted = rollcallMarksBody.safeParse({
      ...base,
      marks: [{ studentId: STUDENT, mark: 'away_permitted', note: 'Weekend at home' }],
    })
    expect(noted.success).toBe(true)
    expect(rollcallMarksBody.safeParse({ ...base, marks: [{ studentId: STUDENT, mark: 'on_leave' }] }).success).toBe(
      false,
    )
    expect(
      rollcallMarksBody.safeParse({
        ...base,
        marks: [
          { studentId: STUDENT, mark: 'present' },
          { studentId: STUDENT, mark: 'absent' },
        ],
      }).success,
    ).toBe(false)
  })

  it('needs a reason for a correction', () => {
    const marks = [{ studentId: STUDENT, mark: 'present' }]
    expect(rollcallCorrectBody.safeParse({ marks, reason: ' ' }).success).toBe(false)
    expect(rollcallCorrectBody.safeParse({ marks, reason: 'Came back at 10' }).success).toBe(true)
  })

  it('counts a night', () => {
    expect(
      countMarks([
        { mark: 'present', onLeave: false },
        { mark: 'absent', onLeave: false },
        { mark: null, onLeave: true },
        { mark: 'on_leave', onLeave: true },
        { mark: 'away_permitted', onLeave: false },
        { mark: null, onLeave: false },
      ]),
    ).toEqual({ boarders: 6, present: 1, absent: 1, onLeave: 2, away: 1, unmarked: 1 })
  })
})
