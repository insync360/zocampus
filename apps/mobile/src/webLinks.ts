// School web links: https://<school>.zocampus.in/... (production) or https://<school>.staging.zocampus.in/... (staging)
// open this app through Android App Links (app.config.ts intentFilters; /.well-known/assetlinks.json on every school
// host). app/+native-intent.ts hands each incoming address to acceptWebLink before the router sees it, and the link
// waits in usePendingLink with its school, like a notification tap, until the parent or staff shell takes it:
// - the same school (compared case-insensitively) opens its screen through routeForLink, as a tap does;
// - another school's link opens app/link-other-school, which never shows that school's data;
// - a path the app has no screen for opens in an in-app browser tab (expo-web-browser). Never Linking.openURL: the
//   app is the verified handler for these addresses, so Android would hand the link straight back to the app.
import * as WebBrowser from 'expo-web-browser'
import { router, type Href } from 'expo-router'
import { useEffect } from 'react'
import { config, type Variant } from './config'
import { hasScreenFor, type LinkSession } from './links'
import { useCanTakeLinks } from './lock/lockStore'
import { usePendingLink } from './pendingLink'
import { usePrefs } from './store/prefs'

/** The domain each variant's schools live under. */
const SCHOOL_DOMAIN: Record<Variant, string> = { production: 'zocampus.in', staging: 'staging.zocampus.in' }

/** A school's address label, as shared/onboarding.ts allows it. */
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/

/** Labels that are never a school: the landing page, the API, the TWA's root address, staging's own name. */
const NOT_A_SCHOOL = new Set(['www', 'api', 'app', 'staging'])

/**
 * Scheme, authority, path, query and fragment, by hand: React Native's URL polyfill doesn't implement the parts.
 * The authority stops at the first "/", "?" or "#".
 */
const URL_PARTS = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/i

/**
 * The school and the app path of a school web link, or null when it isn't one for this variant: another variant's
 * host, www, api, app or the bare domain, a port or user info, or anything that isn't https. The host is lowercased;
 * the path and query are kept exactly as sent (still percent-encoded), and the fragment is dropped.
 */
export function parseSchoolUrl(url: string, variant: Variant): { school: string; appPath: string } | null {
  const parts = URL_PARTS.exec(url)
  if (!parts) return null
  const [, scheme, authority, path, query] = parts
  if (scheme!.toLowerCase() !== 'https') return null
  const host = authority!.toLowerCase()
  const suffix = `.${SCHOOL_DOMAIN[variant]}`
  if (!host.endsWith(suffix)) return null
  const school = host.slice(0, -suffix.length)
  if (!LABEL.test(school) || NOT_A_SCHOOL.has(school)) return null
  return { school, appPath: `${path || '/'}${query ?? ''}` }
}

/** Whether the address is an https link at all (the only kind the app's intent filters deliver). */
function isHttps(url: string): boolean {
  return /^https:\/\//i.test(url)
}

/**
 * Whether an https address that isn't a school link may open in the in-app browser: only our own hosts, the variant's
 * domain or any name under it. Production's domain (zocampus.in) contains staging's names too: its wildcard intent
 * filter claims them (app.config.ts), so they open in the browser rather than vanish. Anything else that reaches the
 * activity (it is exported, so another app can send any VIEW intent) is ignored.
 */
function isOurHost(url: string, variant: Variant): boolean {
  const parts = URL_PARTS.exec(url)
  if (!parts) return false
  const host = parts[2]!.toLowerCase()
  const domain = SCHOOL_DOMAIN[variant]
  return host === domain || (host.endsWith(`.${domain}`) && /^[a-z0-9.-]+$/.test(host))
}

/**
 * An address the system opened the app with. A school link waits in usePendingLink with its school; another https
 * address on our own hosts waits to be opened in the browser by useWebLinks, and any other https address is dropped.
 * Returns true for every https address (none of them is a router path); false for anything else (the app's own
 * scheme), which the router handles as before.
 */
export function acceptWebLink(url: string, variant: Variant = config.variant): boolean {
  if (!isHttps(url)) return false
  const parsed = parseSchoolUrl(url, variant)
  if (parsed) usePendingLink.getState().set(parsed.appPath, { school: parsed.school, url })
  else if (isOurHost(url, variant)) usePendingLink.setState({ browse: url })
  return true
}

/** The signed-in school's slug, lowercased (null when no school is chosen). */
function sessionSchool(): string | null {
  return usePrefs.getState().school?.subdomain.toLowerCase() ?? null
}

/**
 * The shells' check before opening a web link (src/notificationTaps.ts). Returns true when it handled the link
 * itself: another school's link goes to the mismatch screen, and a path this session has no screen for opens in an
 * in-app browser tab. False: open it like a notification tap.
 */
export function divertWebLink(web: { link: string; school: string; url: string }, session: LinkSession): boolean {
  if (web.school.toLowerCase() !== sessionSchool()) {
    router.push({ pathname: '/link-other-school', params: { url: web.url } } as Href)
    return true
  }
  if (!hasScreenFor(web.link, session)) {
    void WebBrowser.openBrowserAsync(web.url).catch(() => undefined)
    return true
  }
  return false
}

/** Root layout: opens an https address that isn't a school link in an in-app browser tab, from any screen. */
export function useWebLinks(): void {
  const browse = usePendingLink((s) => s.browse)
  const unlocked = useCanTakeLinks() // held while the app is locked, or may be about to lock (src/lock)
  useEffect(() => {
    if (!browse || !unlocked) return
    usePendingLink.setState({ browse: null })
    void WebBrowser.openBrowserAsync(browse).catch(() => undefined)
  }, [browse, unlocked])
}
