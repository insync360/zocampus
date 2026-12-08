// Phase 5a, review N1: when the school-status request fails and the session doesn't know its school (no subdomain), the
// Admissions page shows an error with a working Retry instead of loading for ever. The status store remembers the
// failure for the person; a new load clears it; Retry loads the status again. The API client is stubbed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const get = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/api')>()
  return { ...real, api: { ...real.api, get } }
})

import { refreshSchoolStatus, useSchoolStatusStore } from '@/lib/schoolStatus'
import { useSession } from '@/store/session'
import { unknownSchoolLoader } from '@/pages/admin/admissions/source'

function signInServer(userId = 'stf-ramesh') {
  useSession.setState({
    source: 'server',
    serverRole: 'admin',
    school: null,
    currentRole: 'admin',
    currentUser: { id: userId, name: 'Ramesh Pai', title: '', kind: 'staff' },
    permissions: null,
  })
}

beforeEach(() => {
  get.mockReset()
  useSchoolStatusStore.setState({ status: null, userId: null, failed: null })
  signInServer()
})

afterEach(() => {
  useSession.setState({ source: null, serverRole: null, school: null, currentRole: null, currentUser: null, permissions: null })
})

describe('the school status failing (review N1)', () => {
  it('a failed load is remembered for the person; the next load clears it, and a success too', async () => {
    const boom = new Error('network down')
    get.mockRejectedValueOnce(boom)
    await refreshSchoolStatus()
    expect(useSchoolStatusStore.getState().failed).toEqual({ userId: 'stf-ramesh', error: boom })

    let resolve!: (v: unknown) => void
    get.mockReturnValueOnce(new Promise((r) => (resolve = r)))
    const again = refreshSchoolStatus()
    // Loading again: no longer an error (the page shows its loader).
    expect(useSchoolStatusStore.getState().failed).toBeNull()
    resolve({ name: 'Pilot School', isDemo: false, modules: {}, menus: {} })
    await again
    expect(useSchoolStatusStore.getState().failed).toBeNull()
    expect(useSchoolStatusStore.getState().status?.name).toBe('Pilot School')
  })

  it("a failure that lands after the person changed isn't theirs", async () => {
    let reject!: (e: unknown) => void
    get.mockReturnValueOnce(new Promise((_, r) => (reject = r)))
    const load = refreshSchoolStatus()
    signInServer('stf-other')
    reject(new Error('late'))
    await load
    expect(useSchoolStatusStore.getState().failed).toBeNull()
  })

  it('the unknown-school loader: pending while loading; the error with a Retry that loads the status again', () => {
    expect(unknownSchoolLoader(null).status).toBe('pending')
    const retry = vi.fn()
    const error = new Error('network down')
    const loader = unknownSchoolLoader(error, retry)
    expect(loader).toMatchObject({ status: 'error', error })
    loader.retry()
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('Retry by default calls the real status load', async () => {
    get.mockRejectedValueOnce(new Error('down'))
    await refreshSchoolStatus()
    const error = useSchoolStatusStore.getState().failed?.error
    get.mockResolvedValueOnce({ name: 'Pilot School', isDemo: false, modules: {}, menus: {} })
    unknownSchoolLoader(error).retry()
    await vi.waitFor(() => expect(useSchoolStatusStore.getState().status?.name).toBe('Pilot School'))
    expect(get).toHaveBeenCalledTimes(2)
  })
})
