import AsyncStorage from '@react-native-async-storage/async-storage'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native'
import type { ReactNode } from 'react'
import { saveTokens, clearTokens } from '../src/api/tokens'
import { ChildSwitcher } from '../src/components/ChildSwitcher'
import { PUpdatedAt } from '../src/components/parent/homeUpdatedAt'
import { UpdatedAt } from '../src/components/UpdatedAt'
import { childKey, joinChildren, pickChild, useChildren, useSelectedChild } from '../src/data/children'
import { createPrefsStore, usePrefs } from '../src/store/prefs'
import { appTokens, fakeServer } from './helpers/fakeServer'

const AARAMBH = { subdomain: 'aarambh', name: 'Aarambh Public School' }

type Kid = { id: string; admissionNo: string; name: string; section?: { id: string; label: string } }

function me(children: Kid[]) {
  return {
    user: { id: 'u1', name: 'Suresh Sharma', phone: null, email: null },
    school: AARAMBH,
    roles: [{ role: 'parent', scope: 'own_children' }],
    activeRole: 'parent',
    staff: null,
    children: children.map(({ id, admissionNo, name }) => ({ id, admissionNo, name })),
    permissions: {},
    session: { method: 'otp', expiresAt: '2027-12-05T00:00:00Z', idleExpiresAt: '2027-06-05T00:00:00Z' },
    today: '2026-12-05',
  }
}

function student(kid: Kid) {
  const [first, ...rest] = kid.name.split(' ')
  return {
    id: kid.id,
    admissionNo: kid.admissionNo,
    firstName: first,
    lastName: rest.join(' ') || null,
    dob: '2012-01-01',
    gender: 'male',
    house: null,
    apaarId: null,
    status: 'active',
    enrolment: kid.section
      ? {
          id: `enr-${kid.id}`,
          sectionId: kid.section.id,
          section: { id: kid.section.id, className: '10', sectionName: 'A', label: kid.section.label },
          rollNo: 12,
          startsOn: '2026-04-01',
        }
      : null,
    guardians: [],
    lastNoteOn: null,
    createdAt: '2026-04-01T00:00:00Z',
  }
}

const RAHUL: Kid = { id: 'c1', admissionNo: 'APS-1', name: 'Rahul Sharma', section: { id: 'sec-10a', label: '10-A' } }
const ANANYA: Kid = { id: 'c2', admissionNo: 'APS-2', name: 'Ananya Sharma', section: { id: 'sec-6b', label: '6-B' } }

// The switcher test renders a sheet (Modal): slow when the whole suite runs in parallel.
jest.setTimeout(20_000)

let server: ReturnType<typeof fakeServer>

function serve(children: Kid[]) {
  server.on('GET', '/v1/me', () => ({ status: 200, body: me(children) }))
  server.on('GET', '/v1/students', () => ({
    status: 200,
    body: { items: children.map(student), total: children.length, page: 1, limit: 100 },
  }))
}

function wrapper() {
  // gcTime Infinity: no garbage-collection timer is left running after the test.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
}

beforeEach(async () => {
  await AsyncStorage.clear()
  await clearTokens()
  usePrefs.setState({ language: 'en', school: AARAMBH, role: 'parent', roles: ['parent'], selectedChildId: null })
  await saveTokens(appTokens(1, 'parent'))
  server = fakeServer()
  globalThis.fetch = server.fetch as unknown as typeof fetch
})

describe('children', () => {
  it('joins /v1/me children with their enrolment', () => {
    const joined = joinChildren(me([RAHUL, ANANYA]).children, [student(ANANYA)] as never)
    expect(joined).toEqual([
      { id: 'c1', name: 'Rahul Sharma', admissionNo: 'APS-1', sectionId: null, sectionLabel: null },
      { id: 'c2', name: 'Ananya Sharma', admissionNo: 'APS-2', sectionId: 'sec-6b', sectionLabel: '6-B' },
    ])
  })

  it('useChildren reads the children with their sections', async () => {
    serve([RAHUL, ANANYA])
    const { result } = await renderHook(() => useChildren(), { wrapper: wrapper() })
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(result.current.children.map((c) => [c.id, c.sectionId, c.sectionLabel])).toEqual([
      ['c1', 'sec-10a', '10-A'],
      ['c2', 'sec-6b', '6-B'],
    ])
  })

  it('useChildren reports an error and retries', async () => {
    let fail = true
    server.on('GET', '/v1/me', () => (fail ? { status: 500 } : { status: 200, body: me([RAHUL]) }))
    server.on('GET', '/v1/students', () => ({
      status: 200,
      body: { items: [student(RAHUL)], total: 1, page: 1, limit: 100 },
    }))
    const { result } = await renderHook(() => useChildren(), { wrapper: wrapper() })
    await waitFor(() => expect(result.current.status).toBe('error'))
    fail = false
    await act(async () => result.current.retry())
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(result.current.children).toHaveLength(1)
  })

  it('selected child falls back to first when saved id is not a child', async () => {
    const kids = joinChildren(me([RAHUL, ANANYA]).children, [])
    expect(pickChild(kids, 'someone-else')?.id).toBe('c1')
    expect(pickChild(kids, null)?.id).toBe('c1')
    expect(pickChild(kids, 'c2')?.id).toBe('c2')
    expect(pickChild([], 'c2')).toBeNull()

    serve([RAHUL, ANANYA])
    usePrefs.setState({ selectedChildId: 'not-mine' })
    const { result } = await renderHook(() => useSelectedChild(), { wrapper: wrapper() })
    await waitFor(() => expect(result.current.child?.id).toBe('c1'))
    await act(async () => result.current.select('c2'))
    expect(usePrefs.getState().selectedChildId).toBe('c2')
    await waitFor(() => expect(result.current.child?.id).toBe('c2'))
    // An id that isn't one of theirs is never saved.
    await act(async () => result.current.select('not-mine'))
    expect(usePrefs.getState().selectedChildId).toBe('c2')
  })

  it('waits for the saved selection before choosing a child', async () => {
    serve([RAHUL, ANANYA])
    // A fresh launch: the saved prefs (Ananya selected) are still being read from storage.
    await AsyncStorage.setItem(
      'zocampus.prefs',
      JSON.stringify({ state: { ...usePrefs.getState(), selectedChildId: 'c2' }, version: 1 }),
    )
    const prefs = createPrefsStore()
    const seen: (string | null)[] = []
    const { result } = await renderHook(
      () => {
        const r = useSelectedChild(prefs)
        seen.push(r.child?.id ?? null)
        return r
      },
      { wrapper: wrapper() },
    )
    await waitFor(() => expect(result.current.child?.id).toBe('c2'))
    // Never the first child on the way there.
    expect(seen).not.toContain('c1')
  })

  it('query keys include child id', () => {
    expect(childKey('c1', 'fees')).toEqual(['child', 'c1', 'fees'])
    expect(childKey('c2')).toEqual(['child', 'c2'])
    expect(childKey('c1', 'fees')).not.toEqual(childKey('c2', 'fees'))
  })
})

describe('ChildSwitcher', () => {
  it('switcher hidden with one child, lists all with two', async () => {
    serve([RAHUL])
    const one = await render(<ChildSwitcher />, { wrapper: wrapper() })
    await waitFor(() => expect(server.callsTo('GET', '/v1/students')).toHaveLength(1))
    expect(screen.queryByRole('button', { name: /Switch child/ })).toBeNull()
    await one.unmount()

    serve([RAHUL, ANANYA])
    await render(<ChildSwitcher />, { wrapper: wrapper() })
    const open = await screen.findByRole('button', { name: 'Viewing Rahul Sharma. Switch child' })
    await fireEvent.press(open)
    expect(await screen.findByText('Your children')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Rahul Sharma, 10-A/ })).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: /Ananya Sharma, 6-B/ }))
    expect(usePrefs.getState().selectedChildId).toBe('c2')
    expect(await screen.findByRole('button', { name: 'Viewing Ananya Sharma. Switch child' })).toBeTruthy()
  })
})

describe('UpdatedAt', () => {
  it('UpdatedAt shows formatted time', async () => {
    await render(<UpdatedAt at={new Date(2026, 11, 5, 10, 42).getTime()} />)
    expect(screen.getByText('Updated 10:42 AM')).toBeTruthy()
  })

  it('shows nothing before the first answer', async () => {
    await render(<UpdatedAt at={0} />)
    expect(screen.queryByText(/Updated/)).toBeNull()
  })
})

describe('PUpdatedAt (the parent look)', () => {
  it('shows the same "Updated" time in body-sm, and nothing before the first answer', async () => {
    const view = await render(<PUpdatedAt at={new Date(2026, 11, 5, 10, 42).getTime()} />)
    expect(screen.getByText('Updated 10:42 AM')).toBeTruthy()
    await view.unmount()
    await render(<PUpdatedAt at={0} />)
    expect(screen.queryByText(/Updated/)).toBeNull()
  })
})
