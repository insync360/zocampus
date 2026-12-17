// Staging check, 17 Dec 2026: on the demo school the "Admissions visits" switch said "switched on" but was never saved,
// so it was off again after a refresh. A signed-in demo session now shows it off and greyed out with a note; a
// dev-switcher session (the whole app on the mock) keeps its page-only switch.
//
// Rendered to HTML with react-dom/server (no DOM). The school kind (useIsRealSchool), the data source and the role's
// permissions are stubbed.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Staff } from '@/mock'
import { AppAccessCard } from '../AppAccessCard'

const stub = vi.hoisted(() => {
  // Enough of a document for the modules the card imports (sonner adds its stylesheet on import).
  const node = () => ({ appendChild: () => undefined, setAttribute: () => undefined, style: {} })
  const g = globalThis as { document?: unknown }
  g.document ??= { documentElement: {}, head: node(), createElement: node, createTextNode: () => ({}), getElementsByTagName: () => [node()] }
  return { source: 'api' as 'api' | 'mock', real: false, granted: new Set<string>() }
})
vi.mock('@/lib/permissions', async (original) => ({ ...(await original<object>()), useCan: (action: string) => stub.granted.has(action) }))
vi.mock('@/data/source', async (original) => ({ ...(await original<object>()), useDataSource: () => stub.source, isApiSource: () => stub.source === 'api' }))
vi.mock('@/lib/schoolStatus', async (original) => ({ ...(await original<object>()), useIsRealSchool: () => stub.real }))

const member = {
  id: '0199b2c4-5e6f-7a01-8b2c-3d4e5f6a7bae',
  employeeId: 'S-0042',
  name: 'Lakshmi Narayan',
  type: 'non-teaching',
  department: 'Library',
  designation: 'Librarian',
  subjectIds: [],
  sectionIds: [],
  joiningDate: '2024-06-01',
  attendancePct: 0,
  leaveBalance: { CL: 0, SL: 0, EL: 0 },
  salary: { basic: 0, allowances: [], deductions: [] },
} as unknown as Staff

const NOTE = "Demo school: this switch isn't saved."

function render(): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <AppAccessCard member={member} />
    </QueryClientProvider>,
  ).replace(/&#x27;/g, "'")
}

const switchTag = (html: string) => html.match(/<button[^>]*role="switch"[^>]*>/)?.[0] ?? ''

describe('AppAccessCard: the Admissions visits switch', () => {
  beforeEach(() => {
    stub.granted = new Set(['admissions.field.manage', 'users.invite'])
  })

  it('on the demo school (signed in), is off and greyed out with a note that it is not saved', () => {
    stub.source = 'api'
    stub.real = false
    const html = render()
    expect(html).toContain(NOTE)
    expect(switchTag(html)).toContain('disabled=""')
    expect(switchTag(html)).toContain('aria-checked="false"')
    // The invite still works there: it copies a real link.
    expect(html).toContain('Invite to sign in')
  })

  it('in a dev-switcher session (all mock), keeps the page-only switch and shows no note', () => {
    stub.source = 'mock'
    stub.real = false
    const html = render()
    expect(html).not.toContain(NOTE)
    expect(switchTag(html)).not.toContain('disabled=""')
  })

  it('on a real school, shows no note', () => {
    stub.source = 'api'
    stub.real = true
    expect(render()).not.toContain(NOTE)
  })
})
