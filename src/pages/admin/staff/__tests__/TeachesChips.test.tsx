// Launch fix: the staff list's "Subjects & sections" (TeachesChips) and the profile's Teaches card name a real school's
// sections and subjects, which carry the API's UUIDs. The staff record names the sections they are class teacher of;
// the names come from the people cache (the school's sections) and the subjects from the timetable cache. Before those
// loads answer, an id is never printed as a name. The demo (mock) session keeps its own names. Rendered to HTML with
// react-dom/server (no DOM).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ApiSection, ApiStaff, Page } from '@shared/people'
import type { ApiClient } from '@/lib/api'
import { getStaff } from '@/mock'
import { useDataStore } from '@/store/data'
import { usePeopleCache } from '@/store/peopleCache'
import { useSession } from '@/store/session'
import { useTimetableCache } from '@/store/timetableCache'
import { queryClient } from '@/data/queryClient'
import { createPeopleApi } from '@/data/people/api'
import { loadSections, loadStaff } from '@/data/people/loaders'
import { TeachesChips, teachesChips } from '../staffUi'

// The app's i18n sets <html lang> when it loads; Node has no document.
vi.hoisted(() => {
  const g = globalThis as { document?: unknown }
  g.document ??= { documentElement: {} }
})

// Real-shaped ids: a real school's records carry the API's UUIDs (v7).
const SECTION = '0199b2c4-5e6f-7a01-8b2c-3d4e5f6a7b8c'
const SUBJECT = '0199b2c4-5e6f-7a01-8b2c-3d4e5f6a7b9d'
const TEACHER = '0199b2c4-5e6f-7a01-8b2c-3d4e5f6a7bae'
const YEAR = '0199b2c4-5e6f-7a01-8b2c-3d4e5f6a7bbf'

const SEC_7B: ApiSection = { id: SECTION, className: '7', sectionName: 'B', label: '7-B', academicYearId: YEAR, room: 'Room 7', classTeacherId: TEACHER, classSortOrder: 7 }
const STAFF: ApiStaff = {
  id: TEACHER,
  employeeId: 'T-0042',
  name: 'Lakshmi Iyer',
  staffType: 'teaching',
  department: 'Science',
  designation: 'TGT Science',
  phone: null,
  email: null,
  qualification: null,
  joiningDate: '2024-06-01',
  employmentType: 'permanent',
  status: 'active',
  lastWorkingDay: null,
  reportingToId: null,
  basicPayPaise: null,
  classTeacherOf: [SEC_7B],
  createdAt: '2026-12-01T00:00:00Z',
}

const page = <T,>(items: T[]): Page<T> => ({ items, total: items.length, page: 1, limit: 500 })
function stubClient(routes: Record<string, () => unknown>): ApiClient {
  const get = async (path: string) => {
    const route = routes[`GET ${path}`]
    if (!route) throw new Error(`no stub for GET ${path}`)
    return route()
  }
  return { get } as unknown as ApiClient
}

function signIn(subdomain: string) {
  useSession.setState({
    source: 'server',
    serverRole: 'admin',
    school: { name: 'A Real School', subdomain },
    currentRole: 'admin',
    currentUser: { id: 'u-1', name: 'Office', title: '', kind: 'staff' },
    permissions: null,
  })
}

beforeEach(() => {
  usePeopleCache.getState().reset()
  useTimetableCache.getState().reset()
  useDataStore.getState().reset()
  queryClient.clear()
})
afterEach(() => {
  useSession.setState({ source: null, serverRole: null, school: null, currentRole: null, currentUser: null, permissions: null })
})

describe('TeachesChips in a real school', () => {
  it('never prints a UUID: the section and subject names arrive with the sections and the timetable', async () => {
    signIn('greenfield')
    const api = createPeopleApi(stubClient({ 'GET /v1/staff': () => page([STAFF]), 'GET /v1/sections': () => [SEC_7B] }))
    await loadStaff(api)
    const member = getStaff(TEACHER)!
    // The staff record names the section by its API id.
    expect(member.sectionIds).toEqual([SECTION])

    // Before the sections and the timetable have answered: no names yet, and no ids in their place.
    let html = renderToStaticMarkup(<TeachesChips staff={member} />)
    expect(html).not.toContain(SECTION)
    expect(html).toContain('—')

    // The school's sections (the same load the students list makes) name the section.
    await loadSections(api)
    html = renderToStaticMarkup(<TeachesChips staff={member} />)
    expect(html).toContain('7-B')
    expect(html).not.toContain(SECTION)

    // The timetable names the subjects the teacher takes (the staff record from the API has none).
    useTimetableCache.setState({
      subjects: { [SUBJECT]: { id: SUBJECT, name: 'Science', code: 'SCI', shortName: 'Sci' } },
      teachers: { [TEACHER]: { id: TEACHER, employeeId: 'T-0042', name: 'Lakshmi Iyer', designation: 'TGT Science', subjectIds: [SUBJECT] } },
    })
    expect(teachesChips(member)).toEqual([
      { key: SUBJECT, label: 'Sci', kind: 'subject' },
      { key: SECTION, label: '7-B', kind: 'section' },
    ])
    html = renderToStaticMarkup(<TeachesChips staff={member} />)
    expect(html).toContain('Sci')
    expect(html).not.toContain(SUBJECT)
  })
})

describe('TeachesChips in the demo (mock) session', () => {
  it("keeps the demo school's names", () => {
    const priya = getStaff('stf-priya')!
    const html = renderToStaticMarkup(<TeachesChips staff={priya} />)
    expect(html).toContain('Maths')
    expect(html).toContain('10-A')
    expect(html).not.toContain('sec-10a')
  })
})
