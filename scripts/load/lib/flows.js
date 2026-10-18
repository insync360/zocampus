// What people do on a school morning, as the app does it (Prompt 37). Each function is one person's visit: the
// requests the screen makes, with a human's pauses between screens.
import { check, sleep } from 'k6'
import { Counter, Trend } from 'k6/metrics'
import { MONTH_START, think, TODAY, uuid } from './config.js'

export const registersSubmitted = new Counter('registers_submitted')
export const registerReplays = new Counter('register_replays')
export const submitRetries = new Counter('submit_retries')
export const submitGaveUp = new Counter('submit_gave_up')
export const submitDuration = new Trend('register_submit_duration', true)
export const busyAnswers = new Counter('busy_503_answers')

const ok = (res, name) => check(res, { [`${name} is 200`]: (r) => r.status === 200 })

/** The shell every signed-in screen loads first: who am I (this also hands out the CSRF cookie), and the school. */
function shell(api) {
  ok(api.get('/me', 'GET /me'), 'me')
  ok(api.get('/school', 'GET /school'), 'school')
  ok(api.get('/notifications/unread-count', 'GET /notifications/unread-count'), 'unread count')
}

/**
 * A class teacher at the start of the day: Teacher Today, then the morning register of her section. She opens it,
 * takes the roll (the long pause), and submits with an Idempotency-Key. A 503, a 429 or a dropped connection is
 * retried with the SAME key after the wait the server asks for, as the app's offline queue does; one teacher in ten
 * sends her submission twice (a phone that came back online), which must not make a second register.
 */
export function markMorningRegister(api, teacher) {
  shell(api)
  ok(api.get(`/timetable/me?from=${TODAY}&to=${TODAY}`, 'GET /timetable/me'), 'my timetable')
  ok(api.get(`/attendance/registers?from=${TODAY}`, 'GET /attendance/registers'), 'today’s registers')
  sleep(think(3, 8))

  const opened = api.get(
    `/attendance/registers/open?sectionId=${teacher.sectionId}&date=${TODAY}`,
    'GET /attendance/registers/open',
  )
  if (!ok(opened, 'open register')) return
  const roster = opened.json('roster') || []
  if (!check(roster, { 'the register has its roster': (r) => r.length > 0 })) return
  // Taking the roll: about a minute for forty children.
  sleep(think(30, 90))

  const marks = roster.map((student) => {
    const roll = Math.random()
    const status = roll < 0.04 ? 'absent' : roll < 0.05 ? 'late' : 'present'
    return { studentId: student.id, status }
  })
  const body = { sectionId: teacher.sectionId, date: TODAY, period: null, marks }
  const key = uuid()
  const first = submit(api, body, key)
  if (!first) return
  if (Math.random() < 0.1) {
    sleep(think(1, 3))
    const again = api.post('/attendance/registers', body, 'POST /attendance/registers (resend)', {
      'idempotency-key': key,
    })
    const same = check(again, {
      'a resend returns the same register': (r) => (r.status === 200 || r.status === 201) && r.json('id') === first,
    })
    if (same) registerReplays.add(1)
  }
  sleep(think(1, 3))
  ok(api.get(`/attendance/registers/${first}`, 'GET /attendance/registers/:id'), 'read register back')
}

/** Submits with retries on "try again" answers. Returns the register id, or null when it never went through. */
function submit(api, body, key) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = api.post('/attendance/registers', body, 'POST /attendance/registers', { 'idempotency-key': key })
    submitDuration.add(res.timings.duration)
    if (res.status === 201 || res.status === 200) {
      // 201: this request made the register. 200: an earlier attempt of ours had (its answer was lost on the way).
      registersSubmitted.add(1)
      return res.json('id')
    }
    // 409 only when it is our own earlier attempt still running; "someone else already submitted it" is final.
    const stillRunning = res.status === 409 && res.json('error.code') === 'idempotency_in_progress'
    const retryable = res.status === 503 || res.status === 429 || res.status === 0 || stillRunning
    if (res.status === 503) busyAnswers.add(1)
    if (!retryable) break
    submitRetries.add(1)
    const wait = Number(res.headers['Retry-After'] || 2)
    sleep(Math.min(30, wait) + Math.random())
  }
  submitGaveUp.add(1)
  check(null, { 'the register was submitted': () => false })
  return null
}

/** A teacher who is not a class teacher: Teacher Today and her timetable, then she waits for her first period. */
export function teacherLooksAtToday(api) {
  shell(api)
  ok(api.get(`/timetable/me?from=${TODAY}&to=${TODAY}`, 'GET /timetable/me'), 'my timetable')
  ok(api.get(`/attendance/registers?from=${TODAY}`, 'GET /attendance/registers'), 'today’s registers')
}

/**
 * A parent opening the app in the morning: Home (their child's attendance this month), then, for some, the fees
 * screen or the timetable.
 */
export function parentVisit(api, parent) {
  shell(api)
  ok(
    api.get(
      `/attendance/students/${parent.studentId}/days?from=${MONTH_START}&to=${TODAY}`,
      'GET /attendance/students/:id/days',
    ),
    'child’s attendance',
  )
  sleep(think(4, 12))
  const roll = Math.random()
  if (roll < 0.4) {
    const fees = api.get(`/fees/accounts/${parent.studentId}`, 'GET /fees/accounts/:studentId')
    // 404 where the synthetic schools were loaded without fees (staging): the request still does its work.
    check(fees, { 'fee account is 200 (or 404 without fees)': (r) => r.status === 200 || r.status === 404 })
  } else if (roll < 0.7) {
    ok(api.get(`/timetable/sections/${parent.sectionId}`, 'GET /timetable/sections/:id'), 'class timetable')
  }
}

/**
 * The office and the principal: the dashboard and the attendance overview, refreshed through the morning. The shell's
 * year select reads GET /academic-years, and the office reads with the year named in X-Academic-Year (Prompt 34's
 * header: the current year here, as the synthetic schools have only one), which goes through the year middleware.
 */
export function officeRefresh(api, person) {
  ok(api.get('/me', 'GET /me'), 'me')
  const years = api.get('/academic-years', 'GET /academic-years')
  ok(years, 'academic years')
  const year = years.status === 200 ? years.json('current') : null
  if (person.role !== 'accountant') {
    ok(api.get('/dashboard/school', 'GET /dashboard/school'), 'school dashboard')
    ok(api.get(`/attendance/overview?date=${TODAY}`, 'GET /attendance/overview'), 'attendance overview')
    if (year && Math.random() < 0.3) {
      ok(
        api.get('/dashboard/school', 'GET /dashboard/school (X-Academic-Year)', { 'x-academic-year': year }),
        'school dashboard for a named year',
      )
    }
  } else {
    ok(api.get('/school', 'GET /school'), 'school')
  }
}
