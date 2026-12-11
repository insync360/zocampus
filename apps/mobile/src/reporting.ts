// Crash and performance reporting (Phase 3, lane 3c): Firebase Crashlytics and Performance Monitoring, reporting to
// the variant's own Firebase project (staging to staging, production to production).
//
// Nothing personal ever leaves the phone:
// - Errors go out as their class, a scrubbed message and the stack. The scrubber drops digit runs of 6 or more
//   (phone numbers, admission numbers), emails, UUIDs and everything after a `?`. An ApiError sends only its code and
//   status: never the server's message or body, which can name a student or a parent.
// - Custom keys are only variant, role, school (the slug), locale and appVersion. There is no setUserId.
// - Network traces carry the route pattern (`/v1/students/:id`), never an id or a query string. Perf's automatic
//   network instrumentation is switched off at build time (plugins/withFirebasePerfNoAutoNetwork.js), so these are
//   the only network traces.
//
// Reporting is off in dev builds, in Jest and when the build has no Firebase app (no google-services.json): then
// nothing here touches Crashlytics or Perf, and the app runs as before. Collection is also off in the native
// manifest until this file turns it on (firebase.json), so nothing is sent before the JS decides.
import { getApps } from '@react-native-firebase/app'
import {
  crash,
  getCrashlytics,
  log,
  recordError,
  setAttributes,
  setCrashlyticsCollectionEnabled,
  type Crashlytics,
} from '@react-native-firebase/crashlytics'
import {
  getPerformance,
  httpMetric,
  trace,
  type FirebasePerformance,
  type HttpMethod,
  type PerformanceTrace,
} from '@react-native-firebase/perf'
import { APP_ROLES, type AppRole } from '@shared/app-auth'
import { ApiError, type FetchLike } from '@shared/api/client'
import type { OutboxFlushResult } from '@shared/outbox'
import type { Variant } from './config'

declare const __DEV__: boolean | undefined

interface State {
  crashlytics: Crashlytics | null
  perf: FirebasePerformance | null
  /** Collection is on: reports and traces are sent. */
  enabled: boolean
  variant: Variant | null
  firstScreen: PerformanceTrace | null
}

const state: State = { crashlytics: null, perf: null, enabled: false, variant: null, firstScreen: null }

// ---- Scrubbing ---------------------------------------------------------------------------------------------------

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
const LONG_DIGITS = /\d{6,}/g
/**
 * A phone number written with separators (+91 98765 43210, 98765-43210, (080) 2345 6789): digit groups joined by
 * spaces, hyphens, dots or brackets, 7 or more digits in all. Dates (2026-12-08) are caught too, which costs nothing.
 */
const SPACED_DIGITS = /\+?\(?\d(?:[\d ().-]*\d)?/g
const PHONE_MIN_DIGITS = 7
/** A bearer token or refresh token pasted into a message: one unbroken run of 24+ token characters. */
const TOKEN = /[A-Za-z0-9_\-.]{24,}/g

/** A message with nothing personal in it: no query string, UUIDs, emails, tokens or digit runs of 6 or more. */
export function scrubMessage(text: string): string {
  const q = text.indexOf('?')
  const cut = q >= 0 ? text.slice(0, q) : text
  return cut
    .replace(UUID, '[id]')
    .replace(EMAIL, '[email]')
    .replace(TOKEN, (m) => (/\d/.test(m) && /[A-Za-z]/.test(m) ? '[token]' : m))
    .replace(SPACED_DIGITS, (m) => ((m.match(/\d/g)?.length ?? 0) >= PHONE_MIN_DIGITS ? '[n]' : m))
    .replace(LONG_DIGITS, '[n]')
    .trim()
}

/** A real frame location: `(file:line:col)`, `(address at file:line:col)` or `(native)`. */
const FRAME_LOCATION = /^\((?:(?:address at )?[^()]*:\d+:\d+|native)\)$/

/**
 * The stack's frames only. The first line, and any further message lines, repeat the unscrubbed message, so only
 * Hermes-style `at …` lines are kept (the app runs on Hermes). Each frame's function part is scrubbed like a message;
 * its location in brackets keeps its line and column, with any query string dropped.
 */
function scrubStack(stack: string | undefined, header: string): string {
  const frames = (stack ?? '')
    .split('\n')
    .filter((line) => /^\s*at\s/.test(line))
    .map((line) => {
      const m = /^(\s*at\s)(.*?)(\s*\([^()]*\))?$/.exec(line)
      if (!m) return ''
      // Only a real location is kept as it is: `(file:line:col)`, `(address at file:line:col)` or `(native)`.
      // Anything else in brackets is a message line that happens to start with "at ", and is scrubbed whole.
      const bracket = m[3] ?? ''
      if (bracket && !FRAME_LOCATION.test(bracket.trim())) return `${m[1]}${scrubMessage((m[2] ?? '') + bracket)}`
      const location = bracket.replace(/\?[^:)\s]*/g, '')
      return `${m[1]}${scrubMessage(m[2] ?? '')}${location}`
    })
    .filter(Boolean)
  return [header, ...frames].join('\n')
}

/** What is sent for any thrown value: a fresh Error holding only the class, a safe message and the stack. */
export function safeError(error: unknown): Error {
  let name: string
  let message: string
  let stack: string | undefined
  if (error instanceof ApiError) {
    name = 'ApiError'
    message = `${error.code} ${error.status}`
    stack = error.stack
  } else if (error instanceof Error) {
    name = error.name || 'Error'
    message = scrubMessage(error.message ?? '')
    stack = error.stack
  } else {
    name = 'NonError'
    message = `Non-error thrown: ${error === null ? 'null' : typeof error}`
  }
  const safe = new Error(message)
  safe.name = name
  safe.stack = scrubStack(stack ?? safe.stack, `${name}: ${message}`)
  return safe
}

// ---- When it is on -----------------------------------------------------------------------------------------------

function hasFirebaseApp(): boolean {
  try {
    return getApps().length > 0
  } catch {
    // The native module is missing (a build without RNFB): no Firebase app.
    return false
  }
}

function isJest(): boolean {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
  return !!env?.JEST_WORKER_ID
}

/** Reporting may be on: a release build, not Jest, with a Firebase app (google-services.json was built in). */
export function reportingAllowed(env: { dev?: boolean; jest?: boolean } = {}): boolean {
  const dev = env.dev ?? (typeof __DEV__ === 'undefined' ? false : __DEV__)
  const jest = env.jest ?? isJest()
  return !dev && !jest && hasFirebaseApp()
}

export function reportingEnabled(): boolean {
  return state.enabled
}

interface ErrorUtilsLike {
  getGlobalHandler(): (error: unknown, fatal?: boolean) => void
  setGlobalHandler(handler: (error: unknown, fatal?: boolean) => void): void
}

/**
 * Crashlytics wraps React Native's global error handler and sends the raw message. Wrapping it once more hands it a
 * scrubbed copy instead, so an unhandled error is reported (and still crashes or shows the red box) without its text.
 */
function wrapGlobalHandler(): void {
  const errorUtils = (globalThis as { ErrorUtils?: ErrorUtilsLike }).ErrorUtils
  if (!errorUtils) return
  const next = errorUtils.getGlobalHandler()
  // Always the safe copy, a thrown string or object included: RNFB logs a non-Error as `Unknown Error: ${error}`, and
  // React Native's fatal path puts it in the native exception's message.
  errorUtils.setGlobalHandler((error, fatal) => next(safeError(error), fatal))
}

/**
 * Starts reporting for this launch. Collection is switched on only when `enabled` (see reportingAllowed) and a
 * Firebase app exists; otherwise it is switched off, and with no Firebase app nothing is touched at all.
 */
export function initReporting(ctx: { variant: Variant; enabled: boolean; appVersion?: string }): void {
  if (!hasFirebaseApp()) {
    state.enabled = false
    return
  }
  try {
    state.crashlytics = getCrashlytics()
    state.perf = getPerformance()
    state.enabled = ctx.enabled
    state.variant = ctx.variant
    void setCrashlyticsCollectionEnabled(state.crashlytics, ctx.enabled)
    // The setter switches native collection (setPerformanceCollectionEnabled); the modular types expose only this.
    state.perf.dataCollectionEnabled = ctx.enabled
    if (!ctx.enabled) return
    wrapGlobalHandler()
    void setAttributes(state.crashlytics, { variant: ctx.variant, appVersion: ctx.appVersion ?? '' })
    state.firstScreen = trace(state.perf, 'first_screen')
    state.firstScreen.start()
  } catch {
    // Reporting must never stop the app starting.
    state.enabled = false
  }
}

// ---- Context keys ------------------------------------------------------------------------------------------------

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const LOCALES = new Set(['en', 'hi', 'kn', 'te'])

/** The signed-in context: exactly role, school (slug) and locale. Anything else passed in is ignored. */
export function setReportingContext(ctx: { role: AppRole | null; school: string | null; locale: string }): void {
  if (!state.enabled || !state.crashlytics) return
  const role = ctx.role && (APP_ROLES as readonly string[]).includes(ctx.role) ? ctx.role : ''
  const school = ctx.school && SLUG.test(ctx.school) ? ctx.school : ''
  const locale = LOCALES.has(ctx.locale) ? ctx.locale : ''
  void setAttributes(state.crashlytics, { role, school, locale }).catch(() => undefined)
}

/** Signed out: no role or school on later reports. */
export function clearReportingContext(): void {
  if (!state.enabled || !state.crashlytics) return
  void setAttributes(state.crashlytics, { role: '', school: '' }).catch(() => undefined)
}

interface PrefsLike {
  getState(): { role: AppRole | null; school: { subdomain: string } | null; language: string }
  subscribe(
    listener: (s: { role: AppRole | null; school: { subdomain: string } | null; language: string }) => void,
  ): () => void
}

/** Keeps the context on the session: set after sign-in (and on a language change), cleared on any sign-out. */
export function watchReportingContext(prefs: PrefsLike): () => void {
  let last = ''
  const apply = (s: ReturnType<PrefsLike['getState']>) => {
    const key = `${s.role ?? ''}|${s.role ? (s.school?.subdomain ?? '') : ''}|${s.language}`
    if (key === last) return
    last = key
    if (s.role) setReportingContext({ role: s.role, school: s.school?.subdomain ?? null, locale: s.language })
    else clearReportingContext()
  }
  apply(prefs.getState())
  return prefs.subscribe(apply)
}

// ---- Errors ------------------------------------------------------------------------------------------------------

/** Records a non-fatal: the error's class, its scrubbed message and the stack. `where` is a fixed code-side label. */
export function reportError(error: unknown, where: string): void {
  if (!state.enabled || !state.crashlytics) return
  try {
    log(state.crashlytics, `where: ${scrubMessage(where)}`)
    recordError(state.crashlytics, safeError(error))
  } catch {
    // Reporting a failure must not cause one.
  }
}

/**
 * Worth reporting: not a refusal the screen already shows (4xx), and not the phone being offline or the call being
 * cancelled. Server failures (5xx) and the app's own bugs are.
 */
export function isUnexpectedError(error: unknown): boolean {
  // Offline, a timeout or a cancelled call (status 0) and a refusal (4xx) are not; anything else is, including an
  // answer that isn't the JSON expected (ApiError http_error with a 2xx status).
  if (error instanceof ApiError) return !(error.status === 0 || (error.status >= 400 && error.status < 500))
  return true
}

/** The outbox dropped writes for good (refused, or too old): reported by code and status, never the item's label. */
export function reportOutboxFailures(result: OutboxFlushResult): void {
  for (const outcome of result.outcomes) {
    if (outcome.kind === 'refused') reportError(outcome.error, `outbox.${outcome.item.kind}`)
    else if (outcome.kind === 'expired') {
      const expired = new Error(`${outcome.item.kind} expired unsent`)
      expired.name = 'OutboxExpired'
      reportError(expired, `outbox.${outcome.item.kind}`)
    }
  }
}

// ---- Performance -------------------------------------------------------------------------------------------------

const DATE = /^\d{4}-\d{2}-\d{2}$/

/** The route only: no query or fragment, and UUIDs, numeric ids and other id-like segments become `:id`. */
export function routePattern(path: string): string {
  const bare = path.split(/[?#]/)[0] ?? ''
  return bare
    .split('/')
    .map((segment) => {
      if (!segment) return segment
      if (/^v\d+$/.test(segment)) return segment // the API version
      if (DATE.test(segment)) return ':date'
      if (new RegExp(`^${UUID.source}$`, 'i').test(segment)) return ':id'
      if (/^\d+$/.test(segment)) return ':id'
      // Anything else carrying digits (a register key, an admission number) or long enough to be a token.
      if (/\d/.test(segment) || segment.length > 40) return ':id'
      return segment
    })
    .join('/')
}

const METHODS = new Set<HttpMethod>(['GET', 'HEAD', 'PUT', 'POST', 'PATCH', 'TRACE', 'DELETE', 'CONNECT', 'OPTIONS'])

function traceUrl(url: string): string {
  const match = /^(https?:\/\/[^/?#]+)(.*)$/i.exec(url)
  if (!match) return routePattern(url)
  return `${match[1]}${routePattern(match[2] ?? '')}`
}

/** The API client's fetch, with an HTTP metric per call while reporting is on (route pattern, method, status). */
export function traceFetch(inner: FetchLike): FetchLike {
  return async (url, init) => {
    if (!state.enabled || !state.perf) return inner(url, init)
    let metric: ReturnType<typeof httpMetric> | null = null
    try {
      const method = String((init as { method?: string } | undefined)?.method ?? 'GET').toUpperCase() as HttpMethod
      metric = httpMetric(state.perf, traceUrl(url), METHODS.has(method) ? method : 'GET')
      metric.start()
    } catch {
      metric = null
    }
    try {
      const response = await inner(url, init)
      try {
        metric?.setHttpResponseCode(response.status)
      } catch {
        // ignore
      }
      return response
    } finally {
      try {
        metric?.stop()
      } catch {
        // ignore
      }
    }
  }
}

/** The first tab has shown its data: ends the `first_screen` trace (once per launch). */
export function markFirstScreen(): void {
  const t = state.firstScreen
  state.firstScreen = null
  try {
    t?.stop()
  } catch {
    // ignore
  }
}

/** This launch went to sign-in or school selection first: its time is not a first-screen time, so it is dropped. */
export function abandonFirstScreen(): void {
  state.firstScreen = null
}

/**
 * Called with each route the app shows. Until the first tab has its data, any route other than the tabs' home (`/`)
 * means this launch opened somewhere else (a notification, a web link, sign-in): its time is dropped.
 */
export function noteRoute(pathname: string): void {
  if (pathname && pathname !== '/') abandonFirstScreen()
}

// ---- Staging test crash ------------------------------------------------------------------------------------------

/** Staging only (the version row's hidden trigger): a native crash, to check reports arrive. False when off. */
export function triggerTestCrash(): boolean {
  // The version row shows the trigger only in staging; this refuses on its own too, so production can never crash here.
  if (state.variant !== 'staging' || !state.enabled || !state.crashlytics) return false
  log(state.crashlytics, 'test crash (staging version row)')
  crash(state.crashlytics)
  return true
}

/** Test only. */
export function resetReportingForTests(): void {
  state.crashlytics = null
  state.perf = null
  state.enabled = false
  state.variant = null
  state.firstScreen = null
}
