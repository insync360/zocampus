// Support access, tickets and notices (Prompt 33): the pure rules. The status of a grant on the clock, what a
// support view's principal may do (look, and nothing else), ticket timers and status moves, and what shows as a banner.
import { describe, expect, it } from 'vitest'
import {
  ACTIONS,
  can,
  canSeeField,
  FIELD_KEYS,
  FIXED_ACTIONS,
  SUPPORT_VIEW_ACTIONS,
  supportPrincipal,
  type Action,
  type FixedAction,
} from '../permissions'
import {
  helpPath,
  noticeShowsBanner,
  overallStatus,
  SUPPORT_ACCESS_MAX_MINUTES,
  SUPPORT_ACCESS_MINUTES,
  supportAccessLink,
  supportGrantIsLive,
  supportGrantStatus,
  ticketDueTimes,
  ticketLink,
  ticketNumber,
  ticketStatusAllowed,
  ticketTimers,
  TICKET_STATUSES,
  type SupportGrantFacts,
} from '../support'

const NOW = new Date('2026-10-02T04:30:00.000Z')
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString()

describe('a grant’s status is read from its facts and the clock, never stored', () => {
  const pending: SupportGrantFacts = {
    decision: null,
    requestExpiresAt: at(60),
    expiresAt: null,
    revokedAt: null,
    endedAt: null,
  }
  const granted: SupportGrantFacts = { ...pending, decision: 'granted', expiresAt: at(30) }

  it('a request waits until it is answered, withdrawn, or 24 hours pass', () => {
    expect(supportGrantStatus(pending, NOW)).toBe('pending')
    expect(supportGrantStatus(pending, new Date(at(60)))).toBe('lapsed')
    expect(supportGrantStatus({ ...pending, endedAt: at(-1) }, NOW)).toBe('withdrawn')
    expect(supportGrantStatus({ ...pending, decision: 'declined' }, NOW)).toBe('declined')
  })

  it('a grant is active up to, and not at, its end', () => {
    expect(supportGrantStatus(granted, NOW)).toBe('active')
    expect(supportGrantStatus(granted, new Date(Date.parse(at(30)) - 1))).toBe('active')
    expect(supportGrantStatus(granted, new Date(at(30)))).toBe('expired')
    expect(supportGrantStatus(granted, new Date(at(600)))).toBe('expired')
  })

  it('revoked beats everything; ended early is ended, ended late is just expired', () => {
    expect(supportGrantStatus({ ...granted, revokedAt: at(5) }, NOW)).toBe('revoked')
    expect(supportGrantStatus({ ...granted, revokedAt: at(5), endedAt: at(1) }, NOW)).toBe('revoked')
    expect(supportGrantStatus({ ...granted, endedAt: at(10) }, NOW)).toBe('ended')
    expect(supportGrantStatus({ ...granted, endedAt: at(31) }, new Date(at(40)))).toBe('expired')
  })

  it('only an active grant is live: every other status reads nothing', () => {
    const cases: [SupportGrantFacts, Date][] = [
      [pending, NOW],
      [{ ...pending, decision: 'declined' }, NOW],
      [{ ...pending, endedAt: at(-1) }, NOW],
      [granted, new Date(at(30))],
      [{ ...granted, revokedAt: at(1) }, NOW],
      [{ ...granted, endedAt: at(1) }, NOW],
      // Granted, but with no end recorded: never live.
      [{ ...pending, decision: 'granted' }, NOW],
    ]
    for (const [facts, now] of cases) expect(supportGrantIsLive(facts, now), JSON.stringify(facts)).toBe(false)
    expect(supportGrantIsLive(granted, NOW)).toBe(true)
  })

  it('the sizes a grant can have never exceed 60 minutes', () => {
    expect(Math.max(...SUPPORT_ACCESS_MINUTES)).toBe(SUPPORT_ACCESS_MAX_MINUTES)
    expect(SUPPORT_ACCESS_MAX_MINUTES).toBe(60)
  })
})

describe('the principal of a support view', () => {
  const view = supportPrincipal({
    grantId: '00000000-0000-4000-8000-000000000001',
    platformUserId: '00000000-0000-4000-8000-000000000002',
    name: 'Asha',
  })

  it('may do exactly the view actions on its list, with or without a record, in any state', () => {
    for (const action of ACTIONS) {
      const expected = SUPPORT_VIEW_ACTIONS.has(action)
      expect(can(view, action), action).toBe(expected)
      for (const state of ['open', 'locked', 'moderated', 'closed'] as const) {
        expect(can(view, action, { studentId: 'x', sectionId: 'y', staffId: 'z', state }), `${action} ${state}`).toBe(
          expected,
        )
      }
    }
  })

  it('holds no edit, no approval, and none of the actions that write, send, pay, export or decide', () => {
    for (const action of SUPPORT_VIEW_ACTIONS) expect(action, action).toMatch(/\.view$/)
    const never: Action[] = [
      'students.edit',
      'attendance.edit',
      'academics.edit',
      'finance.edit',
      'finance.approve',
      'hr.edit',
      'communication.edit',
      'settings.permissions.edit',
      'settings.modules.edit',
      'settings.school.edit',
      'settings.gateway.view',
      'settings.gateway.edit',
      'users.invite',
      'handover.sign',
      'students.documents.view',
      'students.documents.edit',
      'students.notes.view',
      'students.notes.edit',
      'communication.circulars.manage',
      'academics.marks.enter',
      'academics.marks.moderate',
      'academics.results.publish',
      'finance.remind',
      'finance.export',
      'finance.pay_online',
      'reports.export',
      'hr.leave.decide',
      'hr.claims.pay',
      // Pay (Prompt 29): never, in any form.
      'payroll.view',
      'payroll.manage',
      'payroll.lock',
      'payroll.export',
      'payroll.payslips.own',
      'support.tickets.raise',
      'support.tickets.view_all',
      'support.access.view',
      'support.access.decide',
    ]
    for (const action of never) expect(can(view, action), action).toBe(false)
    // Every fixed action it does hold is a read-only view.
    const fixed = (Object.keys(FIXED_ACTIONS) as FixedAction[]).filter((a) => can(view, a))
    expect(fixed.sort()).toEqual(
      ['audit.view', 'dashboard.view', 'handover.view', 'settings.permissions.view', 'settings.school.view'].sort(),
    )
  })

  it('is drawn as the office (role admin, whole school) but that role gives it nothing', () => {
    expect(view.role).toBe('admin')
    expect(view.scope).toBe('school')
    // An admin holds these by role; the support view, drawn as an admin, does not.
    expect((FIXED_ACTIONS['users.invite'] as readonly string[]).includes(view.role)).toBe(true)
    expect(can(view, 'users.invite')).toBe(false)
    expect(Object.values(view.modules).every((levels) => levels?.join() === 'view')).toBe(true)
    // The v1.1 modules are not part of a support view.
    expect(view.modules.adm).toBeUndefined()
    expect(view.modules.ai).toBeUndefined()
  })

  it('sees fee dues, and never pay, guardian phones or health notes', () => {
    expect(Object.fromEntries(FIELD_KEYS.map((f) => [f, canSeeField(view, f)]))).toEqual({
      salaries: false,
      fee_dues: true,
      guardian_phones: false,
      health_notes: false,
    })
  })

  it('an ordinary principal is untouched by the support rule', () => {
    const admin = { ...view, support: undefined, modules: { stu: ['view', 'edit'] as ('view' | 'edit')[] } }
    expect(can(admin, 'students.edit')).toBe(true)
    expect(can(admin, 'users.invite')).toBe(true)
    expect(can(admin, 'support.access.decide')).toBe(true)
  })
})

describe('tickets', () => {
  it('targets: urgent 2 h and 8 h, otherwise 8 h and 72 h', () => {
    expect(ticketDueTimes(NOW, 'urgent')).toEqual({
      firstResponseDueAt: new Date(at(120)),
      resolveDueAt: new Date(at(480)),
    })
    expect(ticketDueTimes(NOW, 'normal')).toEqual({
      firstResponseDueAt: new Date(at(480)),
      resolveDueAt: new Date(at(72 * 60)),
    })
  })

  it('timers: running until the target, overdue after it, met or missed once done, none when closed unanswered', () => {
    const ticket = {
      status: 'open' as const,
      firstResponseDueAt: at(120),
      resolveDueAt: at(480),
      firstRespondedAt: null,
      resolvedAt: null,
    }
    expect(ticketTimers(ticket, NOW)).toEqual({ firstResponse: 'running', resolve: 'running' })
    expect(ticketTimers(ticket, new Date(at(121)))).toEqual({ firstResponse: 'overdue', resolve: 'running' })
    expect(ticketTimers({ ...ticket, firstRespondedAt: at(60) }, new Date(at(500)))).toEqual({
      firstResponse: 'met',
      resolve: 'overdue',
    })
    expect(
      ticketTimers(
        { ...ticket, status: 'resolved', firstRespondedAt: at(130), resolvedAt: at(400) },
        new Date(at(500)),
      ),
    ).toEqual({
      firstResponse: 'overdue',
      resolve: 'met',
    })
    // Reopened by the school's reply: the earlier resolution no longer counts.
    expect(
      ticketTimers(
        { ...ticket, status: 'in_progress', firstRespondedAt: at(60), resolvedAt: at(100) },
        new Date(at(200)),
      ),
    ).toEqual({ firstResponse: 'met', resolve: 'running' })
    expect(ticketTimers({ ...ticket, status: 'closed' }, new Date(at(9999)))).toEqual({
      firstResponse: 'none',
      resolve: 'none',
    })
  })

  it('the school may only close a ticket; the platform may do anything but put one back to "open"', () => {
    for (const from of TICKET_STATUSES) {
      for (const to of TICKET_STATUSES) {
        expect(ticketStatusAllowed(from, to, 'school'), `school ${from}→${to}`).toBe(
          to === 'closed' && from !== 'closed',
        )
        expect(ticketStatusAllowed(from, to, 'platform'), `platform ${from}→${to}`).toBe(from !== to && to !== 'open')
      }
    }
  })

  it('numbers and links', () => {
    expect(ticketNumber(1042)).toBe('T-1042')
    expect(helpPath('admin')).toBe('/admin/help')
    expect(helpPath('accountant')).toBe('/admin/help')
    expect(helpPath('teacher')).toBe('/staff/help')
    expect(helpPath('principal')).toBe('/staff/help')
    expect(ticketLink('teacher', 'abc')).toBe('/staff/help?ticket=abc')
    expect(supportAccessLink('admin')).toBe('/admin/settings?section=support')
    expect(supportAccessLink('principal')).toBe('/staff')
  })
})

describe('status and banners', () => {
  it('the overall line: the worst open thing', () => {
    expect(overallStatus([])).toBe('operational')
    expect(overallStatus([{ kind: 'maintenance', status: 'scheduled', impact: null }])).toBe('operational')
    expect(overallStatus([{ kind: 'maintenance', status: 'in_progress', impact: null }])).toBe('maintenance')
    expect(overallStatus([{ kind: 'incident', status: 'monitoring', impact: 'degraded' }])).toBe('degraded')
    expect(
      overallStatus([
        { kind: 'incident', status: 'investigating', impact: 'outage' },
        { kind: 'incident', status: 'identified', impact: 'degraded' },
        { kind: 'maintenance', status: 'in_progress', impact: null },
      ]),
    ).toBe('outage')
    expect(overallStatus([{ kind: 'incident', status: 'resolved', impact: 'outage' }])).toBe('operational')
  })

  it('a banner shows for an open incident, maintenance in progress, and maintenance within 48 hours', () => {
    const window = { kind: 'maintenance' as const, startsAt: at(72 * 60), endsAt: at(74 * 60) }
    expect(noticeShowsBanner({ ...window, status: 'scheduled' }, NOW)).toBe(false)
    expect(noticeShowsBanner({ ...window, status: 'scheduled' }, new Date(at(24 * 60)))).toBe(true)
    expect(noticeShowsBanner({ ...window, status: 'in_progress' }, NOW)).toBe(true)
    expect(noticeShowsBanner({ ...window, status: 'completed' }, new Date(at(73 * 60)))).toBe(false)
    expect(noticeShowsBanner({ ...window, status: 'cancelled' }, new Date(at(71 * 60)))).toBe(false)
    // Still "scheduled" after its planned end (nobody updated it): no banner for a window that is over.
    expect(noticeShowsBanner({ ...window, status: 'scheduled' }, new Date(at(75 * 60)))).toBe(false)
    // Left "in progress" six hours past its planned end: taken as over.
    expect(noticeShowsBanner({ ...window, status: 'in_progress' }, new Date(at(74 * 60 + 359)))).toBe(true)
    expect(noticeShowsBanner({ ...window, status: 'in_progress' }, new Date(at(74 * 60 + 361)))).toBe(false)
    const incident = { kind: 'incident' as const, startsAt: at(-10), endsAt: null }
    expect(noticeShowsBanner({ ...incident, status: 'investigating' }, NOW)).toBe(true)
    expect(noticeShowsBanner({ ...incident, status: 'resolved' }, NOW)).toBe(false)
  })
})
