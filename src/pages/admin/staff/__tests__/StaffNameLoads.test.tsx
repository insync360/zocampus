// Fix round 1 (review M3, M4): the staff list's and profile's name loads ask the API only when the role may read them
// (GET /sections needs students.view, GET /timetable academics.view), so a role without them sends no refused request.
// The profile's Timetable tab treats only a refusal (403) as "no timetable"; any other failure shows the error with
// Retry.
//
// Rendered to HTML with react-dom/server (no DOM). Server rendering reads a zustand store's initial state, so the
// session can't be set from here: the role's permissions (useCan) and the API session (useDataSource) are stubbed
// instead. A load that is asked for shows as loading/pending; one that isn't is idle and ready at once.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { Staff } from '@/mock'
import { READY, type Loader } from '@/data/loader'
import { useStaffNameLoads } from '../staffUi'
import { TimetableTab, timetableTabView } from '../StaffTabsB'

const granted = vi.hoisted(() => {
  // Enough of a document for the modules the tab imports (sonner adds its stylesheet on import).
  const node = () => ({ appendChild: () => undefined, setAttribute: () => undefined, style: {} })
  const g = globalThis as { document?: unknown }
  g.document ??= { documentElement: {}, head: node(), createElement: node, createTextNode: () => ({}), getElementsByTagName: () => [node()] }
  return new Set<string>()
})
vi.mock('@/lib/permissions', async (original) => ({ ...(await original<object>()), useCan: (action: string) => granted.has(action) }))
vi.mock('@/data/source', async (original) => ({ ...(await original<object>()), useDataSource: () => 'api', isApiSource: () => true }))

const member: Staff = {
  id: '0199b2c4-5e6f-7a01-8b2c-3d4e5f6a7bae',
  employeeId: 'T-0042',
  name: 'Lakshmi Iyer',
  type: 'teaching',
  department: 'Science',
  designation: 'TGT Science',
  subjectIds: [],
  sectionIds: [],
  joiningDate: '2024-06-01',
  attendancePct: 0,
  leaveBalance: { CL: 0, SL: 0, EL: 0 },
  salary: { basic: 0, allowances: [], deductions: [] },
}

function render(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  )
}

function Probe() {
  const { sections, timetable } = useStaffNameLoads()
  return <pre>{`sections:${sections.loading ? 'asked' : 'idle'} timetable:${timetable.status}`}</pre>
}

beforeEach(() => granted.clear())

describe('useStaffNameLoads (M3)', () => {
  it('asks for the sections and the timetable when the role may read them', () => {
    granted.add('students.view').add('academics.view')
    expect(render(<Probe />)).toBe('<pre>sections:asked timetable:pending</pre>')
  })

  it('asks for neither without students.view and academics.view: no refused request, ready at once', () => {
    expect(render(<Probe />)).toBe('<pre>sections:idle timetable:success</pre>')
  })

  it('asks only for what the role may read', () => {
    granted.add('students.view')
    expect(render(<Probe />)).toBe('<pre>sections:asked timetable:success</pre>')
    granted.clear()
    granted.add('academics.view')
    expect(render(<Probe />)).toBe('<pre>sections:idle timetable:pending</pre>')
  })
})

describe('the Timetable tab (M4)', () => {
  const failed = (error: unknown): Loader => ({ status: 'error', error, retry: () => undefined })

  it('a 403 is "no timetable"; a 5xx or a network failure is an error with Retry; pending waits', () => {
    expect(timetableTabView(failed(Object.assign(new Error('refused'), { status: 403 })))).toBe('grid')
    expect(timetableTabView(failed(Object.assign(new Error('server'), { status: 500 })))).toBe('error')
    expect(timetableTabView(failed(Object.assign(new Error('unavailable'), { status: 503 })))).toBe('error')
    expect(timetableTabView(failed(new TypeError('Failed to fetch')))).toBe('error')
    expect(timetableTabView({ status: 'pending', error: null, retry: () => undefined })).toBe('loading')
    expect(timetableTabView(READY)).toBe('grid')
  })

  it('a role without academics.view gets the empty state without asking', () => {
    expect(render(<TimetableTab member={member} />)).toContain('No periods assigned yet')
  })

  it('a role with academics.view waits for the timetable', () => {
    granted.add('academics.view')
    expect(render(<TimetableTab member={member} />)).not.toContain('No periods assigned yet')
  })
})
