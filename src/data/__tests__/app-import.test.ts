// Every screen module loads in a signed-in session at a real school with no students (Prompt 8 Chrome check: the
// styleguide's stories read the demo's Rahul at import time, App imported them eagerly, and the whole app went white
// for Pilot School One on any full page load). A module must never read API-backed data at import time.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { usePeopleCache } from '@/store/peopleCache'
import { useSession } from '@/store/session'

/** Any property is itself, any call returns itself, iteration is empty, length is 0, and it is not a thenable. */
function inert(): unknown {
  const proxy: unknown = new Proxy(function () {}, {
    get: (_t, key) =>
      key === 'then' ? undefined : key === Symbol.iterator ? function* () {} : key === 'length' ? 0 : key === Symbol.toPrimitive ? () => '' : proxy,
    set: () => true,
    apply: () => proxy,
    construct: () => proxy as object,
  })
  return proxy
}

beforeAll(() => {
  // Plain Node (no DOM in this project). Some modules and libraries touch the DOM at import (src/i18n sets <html lang>,
  // style injection): an inert stand-in that accepts any property and call. This test is about our data reads.
  if (!('document' in globalThis)) Object.assign(globalThis, { document: inert() })
  usePeopleCache.getState().reset()
  useSession.setState({
    source: 'server',
    serverRole: 'admin',
    school: { name: 'Pilot School One', subdomain: 'pilot-one' },
    currentRole: 'admin',
    currentUser: { id: '0199a000-0000-7000-8000-000000000001', name: 'Anil Kumar', title: '', kind: 'staff' },
    permissions: null,
  })
})

afterAll(() => {
  useSession.setState({ source: null, serverRole: null, school: null, currentRole: null, currentUser: null, permissions: null })
})

describe('loading the app for a real school with zero students', () => {
  it('the demo selectors find none of the demo people here', async () => {
    const { getStudent, getStaff } = await import('@/mock')
    expect(getStudent('stu-rahul')).toBeUndefined()
    expect(getStaff('stf-meera')).toBeUndefined()
  })

  it('App and every page module import without throwing', async () => {
    const modules = import.meta.glob(['/src/App.tsx', '/src/pages/**/*.tsx', '/src/components/**/*.tsx', '!/src/**/__tests__/**'])
    expect(Object.keys(modules).length).toBeGreaterThan(50)
    const failures: string[] = []
    for (const [path, load] of Object.entries(modules)) {
      await load().catch((error: unknown) => failures.push(`${path}: ${String(error)}`))
    }
    expect(failures).toEqual([])
  }, 120_000)

  it('the styleguide samples fall back to the static demo fixtures', async () => {
    const { styleguideSamplePeople } = await import('@/pages/styleguide/samples')
    expect(styleguideSamplePeople().rahul.name).toBe('Rahul Sharma')
  })
})
