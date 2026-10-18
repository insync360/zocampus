// The 8 am peak (Prompt 37; docs/PRD.md: "300 registers submitted within 15 minutes with 3,000 users online").
//
// For the ten launch schools the manifest holds 3,000 signed-in people, and in WINDOW seconds:
//   - every class teacher (300) opens Teacher Today, takes the roll and submits her morning register, once;
//   - every other teacher (300) opens Teacher Today;
//   - every parent in the manifest (2,370) opens the app VISITS times: Home with the child's attendance, then for
//     some the fees screen or the timetable;
//   - the principal, the office admin and the accountant of each school (30) keep the dashboard and the attendance
//     overview open and refresh them.
// Each person has their own session, school address and network address. Writes carry an Idempotency-Key and are
// retried with the same key when the server says "try again" (503 with Retry-After), as the app's offline queue does.
//
// Run:  scripts/load/run-local.sh morning-peak          (see docs/runbooks/load-test.md)
//   WINDOW      seconds the morning is squeezed into (default 900, the real 15 minutes; run-local.sh uses 300)
//   VISITS      how many times each parent opens the app in the window (default 2)
//   THINK_SCALE multiplies the pauses (default 1; use WINDOW/900 when squeezing the window)
import { sleep } from 'k6'
import exec from 'k6/execution'
import http from 'k6/http'
import {
  assertSyntheticSchools,
  classTeachers,
  client,
  office,
  otherTeachers,
  parents,
  think,
  THINK_SCALE,
} from './lib/config.js'
import { markMorningRegister, officeRefresh, parentVisit, teacherLooksAtToday } from './lib/flows.js'
import { summarize, SUMMARY_STATS, thresholds } from './lib/report.js'

const WINDOW = Number(__ENV.WINDOW || 900)
const VISITS = Number(__ENV.VISITS || 2)
// A register takes up to about 105 scaled seconds from opening the app to submitting; teachers arrive early enough
// for the last one to finish inside the window.
const ARRIVAL = Math.max(10, Math.floor(WINDOW - 110 * THINK_SCALE - 5))
const parentVisits = parents.length * VISITS

// 404: a parent's fee account at a school loaded without fees. Everything else outside 2xx/3xx counts as failed.
http.setResponseCallback(http.expectedStatuses({ min: 200, max: 399 }, 404))

export const options = {
  summaryTrendStats: SUMMARY_STATS,
  scenarios: {
    class_teachers: {
      executor: 'per-vu-iterations',
      exec: 'classTeacher',
      vus: classTeachers.length,
      iterations: 1,
      maxDuration: `${WINDOW + 120}s`,
    },
    other_teachers: {
      executor: 'constant-arrival-rate',
      exec: 'otherTeacher',
      rate: otherTeachers.length,
      timeUnit: `${ARRIVAL}s`,
      duration: `${ARRIVAL}s`,
      preAllocatedVUs: 20,
      maxVUs: 300,
    },
    parents: {
      executor: 'constant-arrival-rate',
      exec: 'parent',
      rate: parentVisits,
      timeUnit: `${WINDOW}s`,
      duration: `${WINDOW}s`,
      preAllocatedVUs: 200,
      maxVUs: 1500,
    },
    office: {
      executor: 'constant-vus',
      exec: 'officePerson',
      vus: office.length,
      duration: `${WINDOW}s`,
    },
  },
  thresholds: thresholds(
    [
      'GET /me',
      'GET /school',
      'GET /notifications/unread-count',
      'GET /timetable/me',
      'GET /attendance/registers',
      'GET /attendance/registers/open',
      'POST /attendance/registers',
      'POST /attendance/registers (resend)',
      'GET /attendance/registers/:id',
      'GET /attendance/students/:id/days',
      'GET /fees/accounts/:studentId',
      'GET /timetable/sections/:id',
      'GET /dashboard/school',
      'GET /dashboard/school (X-Academic-Year)',
      'GET /academic-years',
      'GET /attendance/overview',
    ],
    {
      // Every class teacher's register is in, once, and nobody gave up.
      registers_submitted: [`count>=${classTeachers.length}`],
      submit_gave_up: ['count==0'],
      register_submit_duration: ['p(95)<1000', 'p(99)<2000'],
    },
  ),
}

export function setup() {
  return assertSyntheticSchools()
}

export function classTeacher() {
  const index = exec.scenario.iterationInTest
  const teacher = classTeachers[index % classTeachers.length]
  // Teachers arrive through the window, not all at the bell.
  sleep(Math.random() * ARRIVAL)
  markMorningRegister(client(teacher, index), teacher)
}

export function otherTeacher() {
  const index = exec.scenario.iterationInTest
  teacherLooksAtToday(client(otherTeachers[index % otherTeachers.length], 1_000 + index))
}

export function parent() {
  const index = exec.scenario.iterationInTest
  const person = parents[index % parents.length]
  parentVisit(client(person, 10_000 + (index % parents.length)), person)
}

export function officePerson() {
  const index = (exec.vu.idInTest - 1) % office.length
  const person = office[index]
  officeRefresh(client(person, 100_000 + index), person)
  sleep(think(20, 40))
}

export const handleSummary = summarize(
  `Morning peak: ${classTeachers.length} registers and ${parentVisits} parent visits in ${WINDOW} s ` +
    `(${classTeachers.length + otherTeachers.length + parents.length + office.length} people signed in)`,
)
