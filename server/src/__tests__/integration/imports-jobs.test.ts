// Large imports run in the background (Prompt 10): a 1,500-row file is inspected, checked and committed by the
// "import-batch" job (pg-boss, as app_user), with the dialog's polling, inside 60 seconds from upload to committed.
// Then the undo (in the request) removes all of it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createPeopleHarness, type PeopleHarness } from './people-harness'
import { csv, ImportClient, STUDENT_HEADER, studentRow } from './imports-harness'

let p: PeopleHarness

beforeAll(async () => {
  p = await createPeopleHarness()
  await p.h.runtime.jobs.start()
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

const ROWS = 1_500

describe('a 1,500-row file', () => {
  it('is checked and committed by the background job within 60 seconds, then undone', async () => {
    const rows = [STUDENT_HEADER, ...Array.from({ length: ROWS }, (_, i) => studentRow(i + 1, 'BIG'))]
    // Three deliberate errors: a bad date, an unknown class, a repeated admission number (rows 101, 501 and 1001).
    rows[100] = studentRow(100, 'BIG', { 'Date of birth (DD/MM/YYYY)': '30/02/2016' })
    rows[500] = studentRow(500, 'BIG', { Class: '12' })
    rows[1000] = studentRow(1000, 'BIG', { 'Admission no': 'BIG-00003' })
    const file = csv(rows)
    expect(file.length).toBeGreaterThan(64 * 1024) // past the in-request limit: the job does the work

    const admin = new ImportClient(p, await p.as('admin'), 'students')
    const started = performance.now()
    const uploaded = await admin.upload('big.csv', file)
    expect(uploaded).toMatchObject({ status: 'mapped', counts: { total: ROWS } })
    const checked = await admin.validate(uploaded)
    expect(checked).toMatchObject({
      status: 'validated',
      counts: { total: ROWS, new: ROWS - 4, existing: 0, errors: 4 },
    })
    const committed = await admin.commit(checked)
    const seconds = (performance.now() - started) / 1000
    console.info(`imports: ${ROWS} rows uploaded, checked and committed in ${seconds.toFixed(1)} s`)
    expect(committed).toMatchObject({ status: 'committed', created: { students: ROWS - 4, enrolments: ROWS - 4 } })
    expect(seconds).toBeLessThan(60)

    // The three steps ran as jobs.
    const { rows: jobs } = await p.h.db.pool.query(
      `SELECT state, count(*)::int AS n FROM ${p.h.db.jobsSchema}.job WHERE name = 'import-batch' GROUP BY state`,
    )
    expect(jobs).toEqual([{ state: 'completed', n: 3 }])
    const { rows: placed } = await p.h.db.pool.query(
      `SELECT count(*)::int AS n, count(DISTINCT (section_id, roll_no))::int AS rolls FROM enrolments e
         JOIN students s ON s.id = e.student_id WHERE s.admission_no LIKE 'BIG-%' AND e.status = 'active'`,
    )
    expect(placed[0]).toEqual({ n: ROWS - 4, rolls: ROWS - 4 })

    const undoStarted = performance.now()
    const undone = await admin.write(`/${committed.id}/undo`)
    expect(undone.status, JSON.stringify(undone.body)).toBe(200)
    console.info(`imports: undo of ${ROWS - 4} students in ${((performance.now() - undoStarted) / 1000).toFixed(1)} s`)
    const { rows: left } = await p.h.db.pool.query(
      `SELECT count(*)::int AS n FROM students WHERE admission_no LIKE 'BIG-%'`,
    )
    expect(left[0].n).toBe(0)
  }, 120_000)
})
