// The root-address wiring in a (fake) browser (Prompt 38): runLaunch and openedFromApp. The Play app shares Chrome's
// storage, so what the app remembers must never change how an ordinary Chrome tab behaves.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IN_APP_KEY, LAST_SCHOOL_KEY, openedFromApp, runLaunch, VIA_APP_KEY } from '../appHome'

class Storage {
  readonly data = new Map<string, string>()
  getItem(k: string) {
    return this.data.get(k) ?? null
  }
  setItem(k: string, v: string) {
    this.data.set(k, v)
  }
  removeItem(k: string) {
    this.data.delete(k)
  }
}

/** One browser profile (shared localStorage), one tab (its own sessionStorage). */
function tab(href: string, { standalone, local = new Storage(), referrer = '' }: { standalone: boolean; local?: Storage; referrer?: string }) {
  const url = new URL(href)
  const replace = vi.fn()
  const replaceState = vi.fn()
  const session = new Storage()
  const win = {
    location: { hostname: url.hostname, pathname: url.pathname, search: url.search, replace },
    history: { replaceState },
    localStorage: local,
    sessionStorage: session,
    matchMedia: (q: string) => ({ matches: standalone && q === '(display-mode: standalone)' }),
  }
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', { referrer })
  return { replace, replaceState, local, session }
}

afterEach(() => vi.unstubAllGlobals())

describe('launching at the root address', () => {
  it('in the Play app: goes on to the remembered school and notes the app on the device', () => {
    const local = new Storage()
    local.setItem(LAST_SCHOOL_KEY, 'aarambh')
    const t = tab('https://app.zocampus.in/?source=twa', { standalone: true, local })
    expect(runLaunch()).toBe(true)
    expect(t.replace).toHaveBeenCalledWith('https://aarambh.zocampus.in/?source=twa')
    expect(t.session.getItem(VIA_APP_KEY)).toBe('1')
    expect(local.getItem(IN_APP_KEY)).toBe('1')
  })

  it('in a Chrome tab on the same phone (shared storage): never moves on, even with the app’s flag set', () => {
    const local = new Storage()
    local.setItem(LAST_SCHOOL_KEY, 'aarambh')
    local.setItem(IN_APP_KEY, '1')
    const t = tab('https://app.zocampus.in/', { standalone: false, local })
    expect(runLaunch()).toBe(false)
    expect(t.replace).not.toHaveBeenCalled()
    expect(openedFromApp()).toBe(false)
  })

  it('a crafted ?source=twa link in a browser tab affects that tab only, never the device', () => {
    const local = new Storage()
    tab('https://app.zocampus.in/?source=twa', { standalone: false, local })
    runLaunch()
    expect(local.getItem(IN_APP_KEY)).toBeNull()
    tab('https://app.zocampus.in/', { standalone: false, local })
    expect(openedFromApp()).toBe(false)
  })

  it('a window the app opens without ?source=twa (a notification tap) still counts as the app', () => {
    const local = new Storage()
    local.setItem(IN_APP_KEY, '1')
    tab('https://aarambh.zocampus.in/parent/attendance?child=x', { standalone: true, local })
    runLaunch()
    expect(openedFromApp()).toBe(true)
  })

  it('?forget=1 forgets the school, strips itself from the address and stays', () => {
    const local = new Storage()
    local.setItem(LAST_SCHOOL_KEY, 'aarambh')
    const t = tab('https://app.zocampus.in/?forget=1&source=twa', { standalone: true, local })
    expect(runLaunch()).toBe(false)
    expect(local.getItem(LAST_SCHOOL_KEY)).toBeNull()
    expect(t.replaceState).toHaveBeenCalledWith(null, '', '/?source=twa')
    expect(t.replace).not.toHaveBeenCalled()
  })

  it('the Android referrer marks the tab as opened from the app', () => {
    const t = tab('https://app.zocampus.in/', { standalone: true, referrer: 'android-app://in.zocampus.app/' })
    runLaunch()
    expect(t.session.getItem(VIA_APP_KEY)).toBe('1')
  })
})
