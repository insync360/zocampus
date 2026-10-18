// The read mix, pushed past the morning's rate to find where the API stops keeping up (Prompt 37): parents opening
// Home and the fees screen, teachers opening Teacher Today, the office's dashboard. No writes, so it can be run
// again and again without resetting anything.
//
// The arrival rate climbs in steps (visits a second, each visit being one person opening the app: five to seven
// requests). The step where p95 leaves its budget, or requests start to fail, is the knee.
//
// Run:  scripts/load/run-local.sh read-mix
//   RATES     the steps, visits a second, comma-separated (default 10,20,40,60)
//   STEP      seconds per step (default 45; the whole run stays under five minutes)
//   THINK_SCALE multiplies the pauses inside a visit (default 1)
import exec from 'k6/execution'
import http from 'k6/http'
import { assertSyntheticSchools, client, office, otherTeachers, parents } from './lib/config.js'
import { officeRefresh, parentVisit, teacherLooksAtToday } from './lib/flows.js'
import { summarize, SUMMARY_STATS, thresholds } from './lib/report.js'

const RATES = (__ENV.RATES || '10,20,40,60').split(',').map(Number)
const STEP = Number(__ENV.STEP || 45)

http.setResponseCallback(http.expectedStatuses({ min: 200, max: 399 }, 404))

export const options = {
  summaryTrendStats: SUMMARY_STATS,
  scenarios: {
    visits: {
      executor: 'ramping-arrival-rate',
      startRate: RATES[0],
      timeUnit: '1s',
      preAllocatedVUs: 300,
      maxVUs: 3000,
      // Each rate is held for STEP seconds, with a short ramp between steps.
      stages: RATES.flatMap((rate) => [
        { target: rate, duration: '5s' },
        { target: rate, duration: `${STEP}s` },
      ]),
    },
  },
  thresholds: thresholds([
    'GET /me',
    'GET /school',
    'GET /notifications/unread-count',
    'GET /timetable/me',
    'GET /attendance/registers',
    'GET /attendance/students/:id/days',
    'GET /fees/accounts/:studentId',
    'GET /timetable/sections/:id',
    'GET /dashboard/school',
    'GET /dashboard/school (X-Academic-Year)',
    'GET /academic-years',
    'GET /attendance/overview',
  ]),
}

export function setup() {
  return assertSyntheticSchools()
}

export default function () {
  const index = exec.scenario.iterationInTest
  // 85 parents, 12 teachers and 3 office people in every hundred visits.
  const kind = index % 100
  if (kind < 85) {
    const person = parents[index % parents.length]
    parentVisit(client(person, 10_000 + (index % parents.length)), person)
  } else if (kind < 97) {
    teacherLooksAtToday(client(otherTeachers[index % otherTeachers.length], 1_000 + (index % otherTeachers.length)))
  } else {
    const person = office[index % office.length]
    officeRefresh(client(person, 100_000 + (index % office.length)), person)
  }
}

export const handleSummary = summarize(`Read mix: ${RATES.join(' → ')} visits/s, ${STEP} s a step`)
