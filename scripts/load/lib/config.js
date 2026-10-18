// Shared by every k6 script here (Prompt 37): where the test may run, the manifest of synthetic people, and the
// request helpers (one school address per person, cookies, CSRF, a forwarded address per person).
//
// Environment:
//   MANIFEST           the file `npm run load:seed -- seed --manifest <file>` wrote (required). Session tokens:
//                      never commit it.
//   LOAD_TARGET        local (default) or staging. There is no production target.
//   BASE_URLS          local only: the API instances, comma-separated (default http://127.0.0.1:3037; run-local.sh
//                      passes its containers, http://school-os-load-api-N:3000). People are
//                      spread over them in turn, as the load balancer spreads them over the app servers.
//   BASE_DOMAIN        local only: the SCHOOL_BASE_DOMAIN the API was started with (default load.test); each
//                      request names its school as CloudFront does, X-Forwarded-Host: <school>.<BASE_DOMAIN>.
//   LOAD_TEST_CONFIRM  staging only: must be "staging" (the owner's go-ahead for this run).
//   COOKIE_PREFIX      "__Host-" (default: a production build) or "" (a development server).
//   THINK_SCALE        multiplies every think time (default 1; 0.33 squeezes a 15-minute morning into 5).
import { sleep } from 'k6'
import { SharedArray } from 'k6/data'
import exec from 'k6/execution'
import http from 'k6/http'
import { Counter } from 'k6/metrics'

export const TARGET = __ENV.LOAD_TARGET || 'local'
/** Loads retried once after a 5xx or a dropped connection, as the app retries them. */
export const readRetries = new Counter('read_retries')
const STAGING_DOMAIN = 'staging.zocampus.in'
const LOCAL_HOSTS = ['127.0.0.1', 'localhost']

const hostOf = (url) => {
  const match = /^(https?):\/\/([^/:]+)(:\d+)?\/?$/.exec(url)
  if (!match) throw new Error(`Not a base URL (scheme://host[:port]): ${url}`)
  return { scheme: match[1], host: match[2].toLowerCase() }
}

/**
 * The targets a run may reach, decided before the first request. Local: only this machine. Staging: only school
 * addresses under staging.zocampus.in, over https, with the confirmation. Anything else stops k6 here, so there is
 * no way to point these scripts at production: its address is simply not one they can build.
 */
function resolveTarget() {
  if (TARGET === 'local') {
    const urls = (__ENV.BASE_URLS || 'http://127.0.0.1:3037').split(',').map((u) => u.trim().replace(/\/$/, ''))
    for (const url of urls) {
      const { host } = hostOf(url)
      // run-local.sh runs k6 and the API containers on the local database's Docker network, named like this.
      const localContainer = __ENV.LOAD_DOCKER_NETWORK === '1' && /^school-os-load-api-[1-4]$/.test(host)
      if (!LOCAL_HOSTS.includes(host) && !localContainer) {
        throw new Error(`Refusing: LOAD_TARGET=local only reaches this machine, not ${url}`)
      }
    }
    const baseDomain = __ENV.BASE_DOMAIN || 'load.test'
    return {
      urlFor: (_school, index) => urls[index % urls.length],
      hostFor: (school) => `${school}.${baseDomain}`,
    }
  }
  if (TARGET === 'staging') {
    if (__ENV.LOAD_TEST_CONFIRM !== 'staging') {
      throw new Error('Refusing: LOAD_TARGET=staging needs LOAD_TEST_CONFIRM=staging (the owner’s go-ahead)')
    }
    if (__ENV.BASE_URLS || __ENV.BASE_DOMAIN) {
      throw new Error('Refusing: BASE_URLS and BASE_DOMAIN are for local runs; staging’s address is fixed')
    }
    return { urlFor: (school) => `https://${school}.${STAGING_DOMAIN}`, hostFor: () => null }
  }
  throw new Error(`Refusing: LOAD_TARGET must be local or staging (got ${TARGET}). Production is never a target.`)
}

const target = resolveTarget()
const SCHOOL = /^loadtest-[0-9]{2}$/

if (!__ENV.MANIFEST) throw new Error('MANIFEST is required: the file load:seed wrote')

const manifestData = new SharedArray('manifest', () => {
  const manifest = JSON.parse(open(__ENV.MANIFEST))
  if (manifest.target !== TARGET) {
    throw new Error(`Refusing: the manifest was made for ${manifest.target}, and LOAD_TARGET is ${TARGET}`)
  }
  for (const school of manifest.schools) {
    if (!SCHOOL.test(school.subdomain) || !school.name.startsWith('LOADTEST ')) {
      throw new Error(`Refusing: ${school.subdomain} (${school.name}) is not a synthetic school`)
    }
  }
  for (const user of manifest.users) {
    if (!SCHOOL.test(user.school))
      throw new Error(`Refusing: a manifest user at ${user.school}, not a synthetic school`)
  }
  return [manifest]
})
export const manifest = manifestData[0]
export const TODAY = manifest.today

function usersOf(name, pick) {
  return new SharedArray(name, () => JSON.parse(open(__ENV.MANIFEST)).users.filter(pick))
}
export const classTeachers = usersOf('classTeachers', (u) => u.role === 'teacher' && u.sectionId)
export const otherTeachers = usersOf('otherTeachers', (u) => u.role === 'teacher' && !u.sectionId)
export const parents = usersOf('parents', (u) => u.role === 'parent')
export const office = usersOf('office', (u) => ['principal', 'admin', 'accountant'].includes(u.role))
export const staff = usersOf('staff', (u) => u.role !== 'parent')

const PREFIX = __ENV.COOKIE_PREFIX === undefined ? '__Host-' : __ENV.COOKIE_PREFIX
export const SESSION_COOKIE = `${PREFIX}sos_session`
export const CSRF_COOKIE = `${PREFIX}sos_csrf`
export const THINK_SCALE = Number(__ENV.THINK_SCALE || 1)

/** A stable private address per person, standing in for their phone's or office's public address. */
function addressOf(index) {
  return `10.${(index >> 16) & 255}.${(index >> 8) & 255}.${index & 255 || 1}`
}

/**
 * One person's browser: their school's address, their session and CSRF cookies, their own network address. Every
 * request is tagged with a short name (`name`), so the report groups by endpoint, not by id.
 */
export function client(user, index, { sharedAddress } = {}) {
  const base = target.urlFor(user.school, index)
  const host = target.hostFor(user.school)
  const state = { csrf: null, token: user.token || null }
  const headers = (extra) => {
    const cookies = []
    if (state.token) cookies.push(`${SESSION_COOKIE}=${state.token}`)
    if (state.csrf) cookies.push(`${CSRF_COOKIE}=${state.csrf}`)
    return Object.assign(
      { accept: 'application/json' },
      // Local only: what CloudFront and the load balancer add on AWS (the API runs with TRUST_FORWARDED_HOST=true
      // and TRUSTED_PROXY_HOPS=2, as there): the school's address, and the person's address followed by the edge's.
      host ? { 'x-forwarded-host': host, 'x-forwarded-for': `${sharedAddress || addressOf(index)}, 130.176.0.1` } : {},
      cookies.length ? { cookie: cookies.join('; ') } : {},
      extra || {},
    )
  }
  const remember = (res) => {
    // The API issues the CSRF cookie on the first response that finds none, and a new session cookie on sign-in.
    const csrf = res.cookies[CSRF_COOKIE]
    if (csrf && csrf.length) state.csrf = csrf[0].value
    const session = res.cookies[SESSION_COOKIE]
    if (session && session.length && session[0].value) state.token = session[0].value
    return res
  }
  // A fresh, empty jar per person: nothing one person was sent is ever replayed for the next one on the same VU.
  const jar = new http.CookieJar()
  return {
    get(path, name, extra) {
      const once = () => remember(http.get(`${base}/api/v1${path}`, { headers: headers(extra), jar, tags: { name } }))
      const res = once()
      // As the app does (src/data/queryClient.ts shouldRetry): a failed load is retried once, a refusal (4xx) never.
      // The wait follows Retry-After (the API's 503 says 2 s), else TanStack Query's first back-off of 1 s.
      if (res.status !== 0 && res.status < 500) return res
      readRetries.add(1)
      sleep(Math.min(10, Number(res.headers['Retry-After'] || 1)))
      return once()
    },
    post(path, body, name, extra) {
      const h = headers(
        Object.assign({ 'content-type': 'application/json' }, state.csrf ? { 'x-csrf-token': state.csrf } : {}, extra),
      )
      return remember(http.post(`${base}/api/v1${path}`, JSON.stringify(body), { headers: h, jar, tags: { name } }))
    },
    signedIn: () => Boolean(state.token),
  }
}

/** A think time between `min` and `max` seconds, scaled by THINK_SCALE. */
export function think(min, max) {
  return (min + Math.random() * (max - min)) * THINK_SCALE
}

/** UUID v4 from Math.random: an Idempotency-Key only needs to be unique within the run. */
export function uuid() {
  const hex = (n) => {
    let out = ''
    for (let i = 0; i < n; i++) out += Math.floor(Math.random() * 16).toString(16)
    return out
  }
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${'89ab'[Math.floor(Math.random() * 4)]}${hex(3)}-${hex(12)}`
}

/**
 * setup(): proves, against the live API, that every school in the manifest is a synthetic one before any load is
 * sent. One person per school asks who they are; a school whose name is not LOADTEST stops the whole run.
 */
export function assertSyntheticSchools() {
  const seen = {}
  manifest.users.forEach((user, index) => {
    if (seen[user.school]) return
    seen[user.school] = true
    const res = client(user, index).get('/me', 'setup /me')
    if (res.status !== 200) {
      exec.test.abort(`setup: ${user.school} answered ${res.status} to /me (stale manifest? run load:seed sessions)`)
    }
    const school = res.json('school')
    if (!school || !SCHOOL.test(school.subdomain) || !String(school.name).startsWith('LOADTEST ')) {
      exec.test.abort(`Refusing: ${user.school} is not a synthetic school on this server (${JSON.stringify(school)})`)
    }
  })
  return { schools: Object.keys(seen).length }
}

/** The first day of TODAY's month, for a parent's attendance calendar. */
export const MONTH_START = `${TODAY.slice(0, 8)}01`
