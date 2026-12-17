import { describe, expect, it } from 'vitest'
import type { ApiRollcallBoarder } from '@shared/hostel-rollcall'
import { istDateTime, markLabel, rollcallStatus, timeLabel } from '../rollcall-view'

const ist = (local: string) => new Date(`${local}+05:30`)
const NIGHT = '2026-12-16'

describe('rollcallStatus', () => {
  it('marks a building "Not taken" after 22:00 with no submitted roll call', () => {
    expect(rollcallStatus('not_taken', NIGHT, '22:00', ist('2026-12-16T22:05:00'))).toEqual({
      label: 'Not taken',
      variant: 'bad',
      late: true,
    })
    // Started on the phone but never sent counts as not taken too.
    expect(rollcallStatus('open', NIGHT, '22:00', ist('2026-12-16T23:30:00'))).toMatchObject({ label: 'Not taken', variant: 'bad' })
    // After midnight, still that night.
    expect(rollcallStatus('not_taken', NIGHT, '22:00', ist('2026-12-17T02:00:00')).label).toBe('Not taken')
  })

  it('before the set time it is due or in progress, not late', () => {
    expect(rollcallStatus('not_taken', NIGHT, '22:00', ist('2026-12-16T21:00:00'))).toEqual({
      label: 'Due by 10:00 PM',
      variant: 'neutral',
      late: false,
    })
    expect(rollcallStatus('open', NIGHT, '22:00', ist('2026-12-16T21:00:00'))).toEqual({
      label: 'In progress',
      variant: 'warn',
      late: false,
    })
  })

  it('a submitted roll call is taken, whenever it was sent', () => {
    expect(rollcallStatus('submitted', NIGHT, '22:00', ist('2026-12-17T03:00:00'))).toEqual({
      label: 'Taken',
      variant: 'good',
      late: false,
    })
  })

  it("follows the school's own time, and past nights are judged the same way", () => {
    expect(rollcallStatus('not_taken', NIGHT, '21:30', ist('2026-12-16T21:45:00')).label).toBe('Not taken')
    expect(rollcallStatus('not_taken', NIGHT, '23:00', ist('2026-12-16T22:45:00')).label).toBe('Due by 11:00 PM')
    expect(rollcallStatus('not_taken', '2026-12-10', '22:00', ist('2026-12-16T12:00:00')).label).toBe('Not taken')
  })
})

describe('labels', () => {
  it('names each mark, with leave for a boarder not yet marked', () => {
    const b = (mark: ApiRollcallBoarder['mark'], onLeave = false) => ({ mark, onLeave })
    expect(markLabel(b('present'))).toBe('Present')
    expect(markLabel(b('absent'))).toBe('Absent')
    expect(markLabel(b('away_permitted'))).toBe('Away with permission')
    expect(markLabel(b('on_leave'))).toBe('On leave')
    expect(markLabel(b(null, true))).toBe('On leave')
    expect(markLabel(b(null))).toBe('Not marked')
  })

  it('reads an HH:MM time the Indian way', () => {
    expect(timeLabel('22:00')).toBe('10:00 PM')
    expect(timeLabel('00:30')).toBe('12:30 AM')
  })

  it("shows the API's instants in India's time", () => {
    expect(istDateTime('2026-10-02T16:30:00.000Z')).toBe('Fri, 2 Oct, 10:00 PM')
  })
})
