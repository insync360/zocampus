// Staff signing in at the start of the day (Prompt 37). Staff sessions last 12 hours unless "remember this device"
// was ticked, so most of a school's staff sign in again every morning, in the same quarter of an hour. Each sign-in
// costs a password hash (scrypt, about 100 ms of one CPU core) and is rate limited per network address.
//
// Each iteration is one staff member: the sign-in page (which hands out the CSRF cookie), the password, then /me.
//
// Run:  scripts/load/run-local.sh signin-burst
//   RATE       sign-ins a second at the peak (default 4: all 630 staff of ten schools inside three minutes)
//   DURATION   seconds at the peak (default 150)
//   SHARED_IP  1 = everyone at a school shares one address (an office or staff-room Wi-Fi behind one router), which
//              is how a real school looks to us; 0 (default) = one address a person.
// The manifest must come from `load:seed -- seed` (it carries the synthetic staff's password; `sessions` does not).
import { check } from 'k6'
import exec from 'k6/execution'
import http from 'k6/http'
import { Counter } from 'k6/metrics'
import { assertSyntheticSchools, client, manifest, staff } from './lib/config.js'
import { summarize, SUMMARY_STATS, thresholds } from './lib/report.js'

const RATE = Number(__ENV.RATE || 4)
const DURATION = Number(__ENV.DURATION || 150)
const SHARED_IP = __ENV.SHARED_IP === '1'

const signIns = new Counter('sign_ins')
const refused = new Counter('sign_in_refused_429')
const busy = new Counter('sign_in_busy_503')

if (!manifest.staffPassword) {
  throw new Error('This manifest has no staff password: make one with `npm run load:seed -- seed --manifest ...`')
}

// 429 and 503 are counted on their own (below), so the failure rate shows only what nobody planned for.
http.setResponseCallback(http.expectedStatuses({ min: 200, max: 399 }, 429, 503))

export const options = {
  summaryTrendStats: SUMMARY_STATS,
  scenarios: {
    sign_ins: {
      executor: 'ramping-arrival-rate',
      startRate: 1,
      timeUnit: '1s',
      preAllocatedVUs: 100,
      maxVUs: 1000,
      stages: [
        { target: RATE, duration: '15s' },
        { target: RATE, duration: `${DURATION}s` },
      ],
    },
  },
  thresholds: thresholds(['GET /auth/school', 'POST /auth/password/sign-in', 'GET /me'], {
    // Nobody who typed the right password is turned away.
    sign_in_refused_429: ['count==0'],
    sign_in_busy_503: ['count==0'],
    // A sign-in page or /me that needed its retry (a 5xx) counts too: nobody should have to try twice.
    read_retries: ['count==0'],
  }),
}

export function setup() {
  return assertSyntheticSchools()
}

export default function () {
  const index = exec.scenario.iterationInTest
  const person = staff[index % staff.length]
  const schoolNumber = Number(person.school.slice(-2))
  // Without a session: this is someone arriving at the sign-in page.
  const api = client(
    { school: person.school },
    200_000 + (index % staff.length),
    SHARED_IP ? { sharedAddress: `203.0.113.${schoolNumber}` } : {},
  )
  check(api.get('/auth/school', 'GET /auth/school'), { 'sign-in page is 200': (r) => r.status === 200 })
  const res = api.post(
    '/auth/password/sign-in',
    { identifier: person.email, password: manifest.staffPassword, device: 'desktop' },
    'POST /auth/password/sign-in',
  )
  if (res.status === 429) return refused.add(1)
  if (res.status === 503) return busy.add(1)
  if (!check(res, { 'signed in': (r) => r.status === 200 && api.signedIn() })) return
  signIns.add(1)
  check(api.get('/me', 'GET /me'), { 'me after sign-in is 200': (r) => r.status === 200 })
}

export const handleSummary = summarize(
  `Sign-in burst: ${RATE} staff sign-ins/s for ${DURATION} s, ${SHARED_IP ? 'one address a school' : 'one address a person'}`,
)
