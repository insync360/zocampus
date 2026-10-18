// Thresholds and the end-of-run report shared by the k6 scripts (Prompt 37).
//
// Where the numbers come from (docs/PRD.md, "Non-functional requirements"):
//   - "300 registers submitted within 15 minutes with 3,000 users online": the register count and nobody giving up.
//   - "95% of page loads finish under 2 s on a 4G phone": a screen makes three to five API calls, some in parallel,
//     over a link that already costs 100 to 300 ms a round trip. Our budget for the API's own share is p95 under
//     500 ms for reads and under 1 s for a register submission, p99 under 1.5 s and 2 s. (An assumption, stated in
//     docs/runbooks/load-test.md; the API latency alarm fires at p95 1.5 s.)
//   - "99.9% available 7:30 am to 4:30 pm": fewer than 0.1% of requests may fail outright.

/** name → p95 budget in ms. Every tagged request must be listed here, or its numbers are missing from the report. */
export const ENDPOINTS = {
  'GET /me': 500,
  'GET /school': 500,
  'GET /notifications/unread-count': 500,
  'GET /timetable/me': 500,
  'GET /attendance/registers': 500,
  'GET /attendance/registers/open': 500,
  'POST /attendance/registers': 1000,
  'POST /attendance/registers (resend)': 1000,
  'GET /attendance/registers/:id': 500,
  'GET /attendance/students/:id/days': 500,
  'GET /fees/accounts/:studentId': 500,
  'GET /timetable/sections/:id': 500,
  'GET /dashboard/school': 1000,
  'GET /dashboard/school (X-Academic-Year)': 1000,
  'GET /academic-years': 500,
  'GET /attendance/overview': 1000,
  'GET /auth/school': 500,
  'POST /auth/password/sign-in': 1500,
}

export function thresholds(names, extra) {
  const out = {
    http_req_failed: ['rate<0.001'],
    checks: ['rate>0.999'],
    http_req_duration: ['p(95)<500', 'p(99)<1500'],
    dropped_iterations: ['count==0'],
  }
  for (const name of names) {
    if (ENDPOINTS[name] === undefined) throw new Error(`No budget for ${name} in lib/report.js`)
    out[`http_req_duration{name:${name}}`] = [`p(95)<${ENDPOINTS[name]}`]
  }
  return Object.assign(out, extra || {})
}

export const SUMMARY_STATS = ['count', 'med', 'p(95)', 'p(99)', 'max']

const ms = (value) => (value === undefined ? '-' : `${Math.round(value)}`)
const padEnd = (text, width) => (text.length >= width ? text : text + ' '.repeat(width - text.length))
const padStart = (text, width) => (text.length >= width ? text : ' '.repeat(width - text.length) + text)

/** A plain-text table of every endpoint and every threshold, plus the raw summary as JSON when SUMMARY_FILE is set. */
export function summarize(title) {
  return (data) => {
    const lines = [``, `== ${title} ==`]
    const metric = (name) => data.metrics[name]
    const value = (name, key) => (metric(name) ? metric(name).values[key] : undefined)
    lines.push(
      `requests ${value('http_reqs', 'count')} (${(value('http_reqs', 'rate') || 0).toFixed(1)}/s) · ` +
        `failed ${((value('http_req_failed', 'rate') || 0) * 100).toFixed(3)}% · ` +
        `checks passed ${((value('checks', 'rate') || 0) * 100).toFixed(3)}% · ` +
        `dropped iterations ${value('dropped_iterations', 'count') || 0}`,
    )
    lines.push('')
    lines.push(
      `${padEnd('endpoint', 40)}${['count', 'p50', 'p95', 'p99', 'max', 'budget'].map((h) => padStart(h, 8)).join('')}`,
    )
    const row = (label, m, budget) =>
      `${padEnd(label, 40)}${[
        String(m.values.count === undefined ? '-' : m.values.count),
        ms(m.values.med),
        ms(m.values['p(95)']),
        ms(m.values['p(99)']),
        ms(m.values.max),
        budget,
      ]
        .map((cell) => padStart(cell, 8))
        .join('')}`
    if (metric('http_req_duration')) lines.push(row('(all requests)', metric('http_req_duration'), '500'))
    for (const name of Object.keys(ENDPOINTS)) {
      const m = metric(`http_req_duration{name:${name}}`)
      if (m && m.values.count) lines.push(row(name, m, String(ENDPOINTS[name])))
    }
    lines.push('')
    for (const name of [
      'registers_submitted',
      'register_replays',
      'submit_retries',
      'submit_gave_up',
      'busy_503_answers',
      'read_retries',
      'sign_ins',
      'sign_in_refused_429',
      'sign_in_busy_503',
    ]) {
      if (metric(name)) lines.push(`${padEnd(name, 40)}${padStart(String(metric(name).values.count), 8)}`)
    }
    lines.push('')
    let failed = 0
    for (const [name, m] of Object.entries(data.metrics)) {
      for (const [expression, result] of Object.entries(m.thresholds || {})) {
        if (!result.ok) {
          failed++
          lines.push(`THRESHOLD FAILED  ${name}: ${expression}`)
        }
      }
    }
    lines.push(failed ? `${failed} threshold(s) failed.` : 'All thresholds passed.')
    lines.push('')
    const out = { stdout: lines.join('\n') }
    if (__ENV.SUMMARY_FILE) {
      out[__ENV.SUMMARY_FILE] = JSON.stringify(data, null, 2)
      out[__ENV.SUMMARY_FILE.replace(/\.json$/, '') + '.txt'] = lines.join('\n')
    }
    return out
  }
}
