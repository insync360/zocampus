// The night roll call's pure rules on the phone (src/data/staff/hostelView.ts): what a tap does, which mark shows, what
// a Submit sends, the outbox item it makes, and each boarder's outcome from the server's answer.
import { ApiError } from '@shared/api/client'
import type { ApiRollcallBoarder } from '@shared/hostel-rollcall'
import type { OutboxItem } from '@shared/outbox'
import { describeRollcallOutcome } from '../src/components/staff/outboxReports'
import { usePrefs } from '../src/store/prefs'
import {
  markRestPresent,
  marksToSend,
  nextOnTap,
  isFixableRefusal,
  outcomesOfRefusal,
  outcomesOfWrite,
  parseRollcallTarget,
  pendingMarks,
  refusalCode,
  refusedStudentIds,
  rollcallDraft,
  rollcallTarget,
  shownMark,
} from '../src/data/staff/hostelView'

const err = (status: number, code: string) => new ApiError({ status, code: code as ApiError['code'], message: code })

const b = (id: string, over: Partial<ApiRollcallBoarder> = {}): ApiRollcallBoarder => ({
  studentId: id,
  name: id,
  classLabel: '8-A',
  roomNumber: '101',
  bedLabel: 'A',
  mark: null,
  note: null,
  onLeave: false,
  guardian: null,
  ...over,
})

const rollcallItem = () => item('k', [{ studentId: 's1', mark: 'absent' }])

const item = (key: string, marks: unknown[], target = 'b1:2026-12-07'): OutboxItem => ({
  id: key,
  kind: 'rollcall',
  userId: 'u',
  schoolId: 's',
  idempotencyKey: key,
  body: { marks, submit: true, clientId: key, recordedAt: '2026-12-07T16:00:00.000Z' },
  target,
  createdAt: 1,
  attempts: 0,
})

describe('roll call rules', () => {
  it('a tap goes unmarked → present → absent → present; away goes to present', () => {
    expect(nextOnTap(null)).toBe('present')
    expect(nextOnTap('present')).toBe('absent')
    expect(nextOnTap('absent')).toBe('present')
    expect(nextOnTap('away_permitted')).toBe('present')
  })

  it('targets round-trip', () => {
    expect(rollcallTarget('b1', '2026-12-07')).toBe('b1:2026-12-07')
    expect(parseRollcallTarget('b1:2026-12-07')).toEqual({ buildingId: 'b1', night: '2026-12-07' })
    expect(parseRollcallTarget('nonsense')).toBeNull()
  })

  it('a later waiting Submit wins over an earlier one; other roll calls are ignored', () => {
    const pending = pendingMarks(
      [
        item('k1', [{ studentId: 's1', mark: 'absent' }]),
        item('k2', [{ studentId: 's1', mark: 'present' }]),
        item('k3', [{ studentId: 's2', mark: 'absent' }], 'b2:2026-12-07'),
      ],
      'b1:2026-12-07',
    )
    expect(pending).toEqual({ s1: { mark: 'present' } })
  })

  it('shows the edit, else the waiting mark, else the server; leave always shows on leave', () => {
    expect(shownMark(b('s1', { mark: 'absent' }), {}, {})).toMatchObject({ mark: 'absent', source: 'server' })
    expect(shownMark(b('s1'), { s1: { mark: 'present' } }, {})).toMatchObject({ mark: 'present', source: 'pending' })
    expect(shownMark(b('s1'), { s1: { mark: 'present' } }, { s1: { mark: 'absent' } })).toMatchObject({
      source: 'local',
    })
    expect(shownMark(b('s1', { onLeave: true }), {}, { s1: { mark: 'absent' } })).toMatchObject({
      mark: 'on_leave',
      source: 'server',
    })
  })

  it('sends only what changed, never a boarder on leave, and away with its note', () => {
    const list = [b('s1', { mark: 'present' }), b('s2'), b('s3', { onLeave: true }), b('s4')]
    const local = {
      s1: { mark: 'present' as const },
      s2: { mark: 'away_permitted' as const, note: '  wedding ' },
      s3: { mark: 'absent' as const },
    }
    expect(marksToSend(list, {}, local)).toEqual([{ studentId: 's2', mark: 'away_permitted', note: 'wedding' }])
    // Already waiting with the same mark: nothing new to send.
    expect(marksToSend(list, { s4: { mark: 'absent' } }, { s4: { mark: 'absent' } })).toEqual([])
  })

  it('"Mark the rest present" fills only unmarked boarders not on leave', () => {
    const list = [b('s1', { mark: 'absent' }), b('s2'), b('s3', { onLeave: true }), b('s4')]
    expect(markRestPresent(list, { s4: { mark: 'absent' } }, {})).toEqual({ s2: { mark: 'present' } })
  })

  it('the outbox item never expires and carries its key, clientId and recordedAt', () => {
    const draft = rollcallDraft({
      buildingId: 'b1',
      night: '2026-12-07',
      marks: [{ studentId: 's1', mark: 'absent' }],
      recordedAt: Date.parse('2026-12-07T16:00:00.000Z'),
      idempotencyKey: 'key-1',
      clientId: 'client-1',
      label: "Boys' Block",
    })
    expect(draft).toEqual({
      kind: 'rollcall',
      id: 'key-1',
      idempotencyKey: 'key-1',
      target: 'b1:2026-12-07',
      label: "Boys' Block",
      ttlMs: null,
      body: {
        marks: [{ studentId: 's1', mark: 'absent' }],
        submit: true,
        clientId: 'client-1',
        recordedAt: '2026-12-07T16:00:00.000Z',
      },
    })
  })

  it('maps the answer to each boarder: applied or stale; a refusal to its reason', () => {
    const body = { marks: [{ studentId: 's1' }, { studentId: 's2' }] }
    expect(outcomesOfWrite(body, { stale: ['s2'] })).toEqual({ s1: { kind: 'applied' }, s2: { kind: 'stale' } })
    expect(outcomesOfRefusal(body, err(409, 'rollcall_closed'))).toEqual({
      s1: { kind: 'refused', code: 'rollcall_closed' },
      s2: { kind: 'refused', code: 'rollcall_closed' },
    })
    expect(refusalCode(err(409, 'rollcall_corrected'))).toBe('rollcall_corrected')
    expect(refusalCode(err(403, 'forbidden'))).toBe('forbidden')
    expect(refusalCode(err(422, 'note_required'))).toBe('note_required')
    expect(refusalCode(err(400, 'bad_request'))).toBe('invalid')
    expect(refusalCode(err(429, 'rate_limited'))).toBe('refused')
  })

  it('a replayed answer is "sent"; a fixable refusal restores all but the named and the note-less', () => {
    const body = {
      marks: [
        { studentId: 's1', mark: 'present' },
        { studentId: 's2', mark: 'absent' },
        { studentId: 's3', mark: 'away_permitted' },
      ],
    }
    expect(outcomesOfWrite(body, { stale: ['s2'], replayed: true })).toEqual({
      s1: { kind: 'sent' },
      s2: { kind: 'stale' },
      s3: { kind: 'sent' },
    })
    const moved = new ApiError({ status: 400, code: 'bad_request', message: 'x', details: { studentIds: ['s2'] } })
    expect(isFixableRefusal(moved)).toBe(true)
    expect(refusedStudentIds(moved)).toEqual(['s2'])
    expect(outcomesOfRefusal(body, moved)).toEqual({
      s1: { kind: 'restored' },
      s2: { kind: 'refused', code: 'not_on_list' },
      s3: { kind: 'refused', code: 'note_required' },
    })
    expect(isFixableRefusal(err(422, 'note_required'))).toBe(true)
    expect(isFixableRefusal(err(400, 'validation_failed'))).toBe(true)
    for (const e of [err(409, 'rollcall_closed'), err(409, 'rollcall_corrected'), err(403, 'forbidden')]) {
      expect(isFixableRefusal(e)).toBe(false)
    }
  })

  it("a background refusal is reported in the warden's language, never the server's English", () => {
    usePrefs.setState({ language: 'hi' })
    const item = { ...rollcallItem(), label: "Boys' Block" }
    const text = describeRollcallOutcome({ kind: 'refused', item, error: err(400, 'bad_request') })
    expect(text).toBe(
      "हाज़िरी सहेजी नहीं गई: Boys' Block। " +
        'कुछ निशानों पर ध्यान देना है: नीचे चिह्नित छात्रावासियों को जाँचें और फिर से जमा करें।',
    )
    const other = describeRollcallOutcome({ kind: 'refused', item, error: err(429, 'rate_limited') })
    expect(other).toContain('स्कूल इसे नहीं ले सका')
    expect(other).not.toContain('rate_limited')
    usePrefs.setState({ language: 'en' })
  })
})
