// One Play app, many schools (Prompt 38). Every school has its own address (<school>.<domain>) and its own sign-in
// cookies there, but an Android app opens one fixed address: app.<domain>, the root address. So the root address
// remembers, on this device, which school the person uses, and sends them straight on at the next launch:
//
//   launch → https://app.<domain>/?source=twa → (remembered) → https://<school>.<domain>/?source=twa → signed in
//
// The school is remembered when a parent signs in at the root address (their number finds the school) or when a
// staff member types their school's address there. It is only a label kept in this browser, never a credential:
// the session stays in the school's own cookies. If the label is wrong (a typo, a closed school) the school's
// sign-in page says so and offers "Choose another school", which returns here with ?forget=1.
//
// Pure rules (tested in src/lib/__tests__/app-home.test.ts) and their small browser wiring.
import { APP_IDENTITY } from '@shared/appIdentity'

export const LAST_SCHOOL_KEY = 'zocampus-last-school'
/** Set for the tab once a page was opened from the Play app's launch (so the sign-in page can offer the way back). */
export const VIA_APP_KEY = 'zocampus-via-app'
/**
 * Kept on the origin once a page there was opened by the Play app while running as an app (display standalone), so
 * a later window the app opens without ?source=twa (a notification tap) still knows. A crafted link in a browser
 * can't set it: a browser tab is not standalone.
 */
export const IN_APP_KEY = 'zocampus-in-app'
export const APP_SOURCE = 'twa'

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/

/** A school's address label ("aarambh"). The app's own label is not a school. */
export function isSchoolLabel(value: unknown, appLabel: string = APP_IDENTITY.appLabel): value is string {
  return typeof value === 'string' && LABEL.test(value) && value !== appLabel && value !== 'www'
}

/**
 * The domain schools live under, when this host is the app's root address: "app.zocampus.in" → "zocampus.in",
 * "app.staging.zocampus.in" → "staging.zocampus.in". Null anywhere else (a school's address, localhost, an IP).
 */
export function rootDomainOf(hostname: string, appLabel: string = APP_IDENTITY.appLabel): string | null {
  const host = hostname.toLowerCase()
  const prefix = `${appLabel}.`
  if (!host.startsWith(prefix)) return null
  const rest = host.slice(prefix.length)
  // A real domain under the label: at least two more labels, each well formed.
  const labels = rest.split('.')
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return null
  return rest
}

/**
 * At a school's address: that school's label and the domain ("aarambh.zocampus.in" → aarambh, zocampus.in). Null at
 * the root address, on localhost, and on any host with fewer than three labels.
 */
export function schoolHostOf(
  hostname: string,
  appLabel: string = APP_IDENTITY.appLabel,
): { school: string; domain: string } | null {
  const host = hostname.toLowerCase()
  const labels = host.split('.')
  if (labels.length < 3 || !labels.every((l) => LABEL.test(l)) || /^[\d.]+$/.test(host)) return null
  const [school, ...rest] = labels
  if (!isSchoolLabel(school, appLabel)) return null
  return { school, domain: rest.join('.') }
}

/**
 * https://<school>.<domain><path>. Built only from a checked label: never an open redirect. `fromApp` passes on that
 * this tab was opened by the Play app, so the school's pages know too.
 */
export function schoolHome(school: string, domain: string, path = '/', fromApp = false): string {
  if (!isSchoolLabel(school)) throw new Error('not a school label')
  return `https://${school}.${domain}${path}${fromApp ? `?source=${APP_SOURCE}` : ''}`
}

export type LaunchAction =
  | { kind: 'stay' }
  /** ?forget=1: drop the remembered school and show the root sign-in. */
  | { kind: 'forget' }
  /** Go on to the remembered school. */
  | { kind: 'open'; to: string }

/** What a page load at this address does before anything renders. */
export function launchAction(input: {
  hostname: string
  pathname: string
  search: string
  remembered: string | null
  /** This tab was opened by the Play app. */
  fromApp: boolean
  appLabel?: string
}): LaunchAction {
  const domain = rootDomainOf(input.hostname, input.appLabel)
  if (!domain) return { kind: 'stay' }
  const params = new URLSearchParams(input.search)
  if (params.get('forget') === '1') return { kind: 'forget' }
  // Only the app's front door moves on: /platform, an invite link and the rest of the root address stay put.
  if (input.pathname !== '/' && input.pathname !== '/sign-in') return { kind: 'stay' }
  // Only the Play app's launch moves on by itself. In a browser the root address stays the root address, so a
  // remembered label (perhaps a typo) can never keep someone from the school picker.
  if (!input.fromApp) return { kind: 'stay' }
  if (!isSchoolLabel(input.remembered, input.appLabel)) return { kind: 'stay' }
  return { kind: 'open', to: schoolHome(input.remembered, domain, '/', true) }
}

// ── Browser wiring ───────────────────────────────────────────────────────────────────────────────────────────────────

function read(storage: 'localStorage' | 'sessionStorage', key: string): string | null {
  try {
    return window[storage].getItem(key)
  } catch {
    return null
  }
}

function write(storage: 'localStorage' | 'sessionStorage', key: string, value: string | null): void {
  try {
    if (value === null) window[storage].removeItem(key)
    else window[storage].setItem(key, value)
  } catch {
    // Private mode: nothing is remembered, and the person signs in at the root address each time.
  }
}

/** Remembers the school on this device, at the root address only. */
export function rememberSchool(school: string): void {
  if (rootDomainOf(window.location.hostname) && isSchoolLabel(school)) write('localStorage', LAST_SCHOOL_KEY, school)
}

/** Whether this tab was opened from the Play app's launch (the root address passed it on, or the app opened it). */
export function openedFromApp(): boolean {
  if (read('sessionStorage', VIA_APP_KEY) === '1') return true
  // The Play app shares Chrome's storage: the kept flag counts only in a standalone window (the app's own), never in
  // an ordinary Chrome tab on the same phone, nor after the app is uninstalled.
  return read('localStorage', IN_APP_KEY) === '1' && standalone()
}

function standalone(): boolean {
  try {
    return window.matchMedia?.('(display-mode: standalone)').matches === true
  } catch {
    return false
  }
}

/**
 * Run once from main.tsx before the app renders. Returns true when the page is leaving for the school's address
 * (render nothing). Also notes for this tab that it came from the Play app.
 */
export function runLaunch(): boolean {
  const { hostname, pathname, search } = window.location
  const params = new URLSearchParams(search)
  if (params.get('source') === APP_SOURCE || document.referrer.startsWith(`android-app://${APP_IDENTITY.packageId}`)) {
    write('sessionStorage', VIA_APP_KEY, '1')
    if (standalone()) write('localStorage', IN_APP_KEY, '1')
  }
  const action = launchAction({
    hostname,
    pathname,
    search,
    remembered: read('localStorage', LAST_SCHOOL_KEY),
    fromApp: openedFromApp(),
  })
  if (action.kind === 'forget') {
    write('localStorage', LAST_SCHOOL_KEY, null)
    params.delete('forget')
    const rest = params.toString()
    window.history.replaceState(null, '', pathname + (rest ? `?${rest}` : ''))
    return false
  }
  if (action.kind === 'open') {
    window.location.replace(action.to)
    return true
  }
  return false
}

/** From a school's sign-in page, in the Play app: back to the root address to pick another school. Null elsewhere. */
export function chooseAnotherSchoolUrl(hostname: string = window.location.hostname): string | null {
  const at = schoolHostOf(hostname)
  if (!at || !openedFromApp()) return null
  return `https://${APP_IDENTITY.appLabel}.${at.domain}/?forget=1&source=${APP_SOURCE}`
}
