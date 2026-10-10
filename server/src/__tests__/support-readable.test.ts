// The allowlist of a support view (Prompt 33, BILL-5; src/support/readable.ts), pinned. A support view reads these
// routes and nothing else, so adding one is a reviewed change: this test fails until the list below is edited too.
// It also checks, against the real app's route table, that every entry is a GET route that exists, that its own
// permission is a view action a support view holds (or plain sign-in), and that nothing on it is a file, an export,
// a private record, a secret or a "my own" page.
import { afterAll, describe, expect, it } from 'vitest'
import { isAction, SUPPORT_VIEW_ACTIONS } from '@shared/permissions'
import { declaredAccess } from '../http/permission'
import { routeRegistrations } from '../http/route-gates'
import { SUPPORT_READABLE, supportReadable } from '../support/readable'
import { buildTestApp } from './helpers'

const built = buildTestApp()
afterAll(() => built.close())

const PINNED = [
  '/attendance/corrections',
  '/attendance/overview',
  '/attendance/registers',
  '/attendance/registers/:id',
  '/attendance/registers/open',
  '/attendance/sections/:id/month',
  '/attendance/staff-days',
  '/attendance/students/:id/days',
  '/audit',
  '/calendar',
  '/circulars',
  '/circulars/:id',
  '/compliance',
  '/dashboard/school',
  '/dashboard/staff',
  '/dashboard/students',
  '/exam-papers/:id/marks',
  '/exams',
  '/exams/:id/analysis',
  '/exams/:id/report-cards',
  '/fees/accounts/:studentId',
  '/fees/concessions',
  '/fees/day-closings',
  '/fees/day-end',
  '/fees/defaulters',
  '/fees/late-fee-rule',
  '/fees/online/reconciliation',
  '/fees/receipts/:id',
  '/fees/refunds',
  '/fees/reports/cancelled-receipts',
  '/fees/reports/cheques',
  '/fees/reports/collections',
  '/fees/reports/concessions',
  '/fees/reports/outstanding',
  '/fees/reports/refunds',
  '/fees/setup',
  '/fees/summary',
  '/handover',
  '/homework',
  '/hr/claims',
  '/hr/holidays',
  '/hr/leave/away',
  '/hr/leave/balances',
  '/me',
  '/notices',
  '/reports/below-threshold',
  '/reports/data-gaps',
  '/school',
  '/sections',
  '/sections/:id/students',
  '/settings/permissions',
  '/settings/profile',
  '/setup',
  '/staff',
  '/staff/:id',
  '/students',
  '/students/:id',
  '/students/:id/results',
  '/syllabus/plans',
  '/syllabus/plans/:id',
  '/templates',
  '/timetable',
  '/timetable/free-teachers',
  '/timetable/sections/:id',
  '/timetable/substitutions',
  '/timetable/teachers/:id',
].map((path) => `GET /api/v1${path}`)

describe('what a support view may read', () => {
  it('is exactly the reviewed list', () => {
    expect([...SUPPORT_READABLE].sort()).toEqual([...PINNED].sort())
  })

  it('every entry is a real GET route whose own permission is sign-in or a view action a support view holds', () => {
    const access = new Map(
      routeRegistrations(built.app.routes).map((r) => [`${r.method} ${r.path}`, declaredAccess(r.handlers[0])]),
    )
    const problems: string[] = []
    for (const route of SUPPORT_READABLE) {
      const declared = access.get(route)
      if (!declared) problems.push(`${route}: no such route`)
      else if (declared === 'signed_in') continue
      else if (!isAction(declared) || !SUPPORT_VIEW_ACTIONS.has(declared)) {
        problems.push(`${route}: gated by ${declared}, which a support view does not hold`)
      }
    }
    expect(problems).toEqual([])
  })

  it('names no write, file, export, private record, secret or "my own" page', () => {
    for (const route of SUPPORT_READABLE) {
      expect(route, route).toMatch(/^GET \/api\/v1\//)
      if (route === 'GET /api/v1/me') continue
      expect(route, route).not.toMatch(
        /payroll|payslip|salar|bank|loans|download|attachment|export|documents|notes|health|\/me$|payment-gateway|online\/(config|orders)|threads|queries|notifications|push|invites|imports|users|leave\/(requests|unpaid)|\/leave$|recipients|receipt$|support\//,
      )
    }
  })

  it('answers by method and the registered pattern, never by a look-alike', () => {
    expect(supportReadable('GET', '/api/v1/students')).toBe(true)
    expect(supportReadable('GET', '/api/v1/students/:id')).toBe(true)
    expect(supportReadable('POST', '/api/v1/students')).toBe(false)
    expect(supportReadable('PUT', '/api/v1/students/:id')).toBe(false)
    expect(supportReadable('GET', '/api/v1/students/:id/documents')).toBe(false)
    expect(supportReadable('GET', '/api/v1/students/')).toBe(false)
    expect(supportReadable('GET', '/api/platform/schools')).toBe(false)
    expect(supportReadable('GET', '/api/v1/support/access')).toBe(false)
    expect(supportReadable('GET', '/api/v1/support/tickets')).toBe(false)
  })
})
