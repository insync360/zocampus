// Hostel, Task 12: one building's register on the website. A corrected night says Corrected and lists each correction
// with its reason; a mark an offline phone synced after 06:00 says Synced late; Correct marks is the admin's alone.
// Rendered to HTML with react-dom/server (no DOM).
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ApiRollcall } from '@shared/hostel-rollcall'
import { RollcallRegister } from '../RollcallRegisterPanel'

vi.hoisted(() => {
  const node = () => ({ appendChild: () => undefined, setAttribute: () => undefined, style: {} })
  const g = globalThis as { document?: unknown }
  g.document ??= { documentElement: {}, head: node(), createElement: node, createTextNode: () => ({}), getElementsByTagName: () => [node()] }
})

const boarder = (studentId: string, name: string, mark: ApiRollcall['floors'][number]['boarders'][number]['mark'], syncedLate = false) => ({
  studentId,
  name,
  classLabel: '7-A',
  roomNumber: '104',
  bedLabel: 'B',
  mark,
  note: null,
  onLeave: false,
  guardian: null,
  syncedLate,
})

const ROLLCALL: ApiRollcall = {
  buildingId: 'b1',
  buildingName: 'Boys Block A',
  night: '2026-12-16',
  status: 'submitted',
  submittedAt: '2026-12-16T16:45:00.000Z',
  submittedByName: 'Ravi Warden',
  wardenCanEdit: false,
  corrected: true,
  floors: [{ floorId: 'f1', name: 'Ground floor', boarders: [boarder('s1', 'Arjun Rao', 'present', true), boarder('s2', 'Kiran N', 'present')] }],
  corrections: [
    {
      studentId: 's2',
      name: 'Kiran N',
      beforeMark: 'absent',
      afterMark: 'present',
      reason: 'Was in the sick room',
      correctedByName: 'Ramesh Pai',
      correctedAt: '2026-12-17T03:30:00.000Z',
    },
  ],
}

const decode = (html: string) => html.replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"')
const render = (canCorrect: boolean) => decode(renderToStaticMarkup(<RollcallRegister rollcall={ROLLCALL} canCorrect={canCorrect} onCorrect={() => {}} />))

describe('the roll-call register', () => {
  it('shows Corrected, the correction history with its reason, and Synced late on the late mark only', () => {
    const html = render(true)
    expect(html).toContain('Corrected')
    expect(html).toContain('Kiran N')
    expect(html).toContain('Absent → Present')
    expect(html).toContain('Was in the sick room · Ramesh Pai, Thu, 17 Dec, 9:00 AM')
    expect(html.match(/Synced late/g)).toHaveLength(1)
    expect(html).toContain('Ravi Warden, Wed, 16 Dec, 10:15 PM')
    expect(html).toContain('Correct marks')
  })

  it('offers Correct marks to the admin only', () => {
    expect(render(false)).not.toContain('Correct marks')
  })
})
