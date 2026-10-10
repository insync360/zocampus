// Last year's marks as an import kind (Prompt 25; PRD CORE-4) end to end: a file with deliberate errors, the dry run and
// its report, the commit (one past_marks row per student, exam and subject), the same file again (left alone), undo,
// committing again, an undo refused once a row has changed, who may import, and school B.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiImportBatch, ApiImportRow, ImportReport } from '@shared/imports'
import { createPeopleHarness, type PeopleHarness, type Person } from './people-harness'
import { csv, ImportClient } from './imports-harness'

let p: PeopleHarness
const HEADER = [
  'Admission no',
  'Student name',
  'Academic year (2025-26)',
  'Class',
  'Exam',
  'Subject',
  'Marks',
  'Max marks',
]
const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await p.h.db.pool.query<T>(text, params)).rows
const client = async (person: Person) => new ImportClient(p, await p.as(person), 'marks')
let names: Record<string, string>

beforeAll(async () => {
  p = await createPeopleHarness()
  const rows = await q<{ admission_no: string; name: string }>(
    `SELECT admission_no, first_name || ' ' || last_name AS name FROM students WHERE school_id = $1`,
    [p.h.a.id],
  )
  names = Object.fromEntries(rows.map((r) => [r.admission_no, r.name]))
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

const file = () =>
  csv([
    HEADER,
    ['AUTH-A-0001', names['AUTH-A-0001']!, '2025-26', '5-A', 'Annual examination', 'Mathematics', '68', '80'], // row 2
    ['AUTH-A-0001', '', '2025-26', '5-A', 'Annual examination', 'ENG', 'AB', '80'], // row 3: absent
    ['AUTH-A-0002', '', '', '', 'Annual examination', 'MAT', '85', '80'], // row 4: above max
    ['NOPE-0001', '', '2025-26', '', 'Annual examination', 'Mathematics', '50', '80'], // row 5: no such student
    ['AUTH-A-0002', '', '2026-27', '', 'Annual examination', 'English', '50', '80'], // row 6: this year
    ['AUTH-A-0003', '', '2025-26', '', 'Annual examination', 'Astronomy', '50', '80'], // row 7: no such subject
    ['AUTH-A-0003', 'Somebody Else', '2025-26', '', 'Half-yearly', 'English', '61.5', '80'], // row 8: wrong name
  ])

describe('last year’s marks: dry run, report, commit, undo, commit again', { timeout: 30_000 }, () => {
  let batch: ApiImportBatch

  it('reads the file, proposes the columns and checks every row', async () => {
    const admin = await client('admin')
    batch = await admin.upload('Marks 2025-26.csv', file())
    expect(batch).toMatchObject({ status: 'mapped', kind: 'marks' })
    expect(batch.mapping).toMatchObject({
      admissionNo: 0,
      studentName: 1,
      academicYear: 2,
      className: 3,
      exam: 4,
      subject: 5,
      marks: 6,
      maxMarks: 7,
    })
    batch = await admin.validate(batch)
    expect(batch).toMatchObject({ status: 'validated', counts: { total: 7, new: 2, existing: 0, errors: 5 } })
    const errors = await admin.get<{ items: ApiImportRow[] }>(`/${batch.id}/rows?filter=errors`)
    expect(errors.body.items.map((r) => [r.rowNo, r.errors.map((e) => e.field)])).toEqual([
      [4, ['marks']],
      [5, ['admissionNo']],
      [6, ['academicYear']],
      [7, ['subject']],
      [8, ['studentName']],
    ])
    const report = await admin.get<ImportReport>(`/${batch.id}/report`)
    expect(report.body.fileName).toBe('Marks-2025-26-problems.csv')
    expect(report.body.csv).toContain('85 is above the maximum of 80.')
    expect(await q(`SELECT count(*)::int AS n FROM past_marks`)).toEqual([{ n: 0 }])
  })

  it('commits one past_marks row per good row; audited', async () => {
    batch = await (await client('admin')).commit(batch)
    expect(batch).toMatchObject({ status: 'committed', created: { marks: 2 }, undo: { allowed: true } })
    const rows = await q(
      `SELECT pm.academic_year, pm.exam_name, s.code, pm.marks::text AS marks, pm.absent, pm.max_marks, pm.class_name
         FROM past_marks pm JOIN subjects s ON s.id = pm.subject_id ORDER BY s.code`,
    )
    expect(rows).toEqual([
      {
        academic_year: '2025-26',
        exam_name: 'Annual examination',
        code: 'ENG',
        marks: null,
        absent: true,
        max_marks: 80,
        class_name: '5-A',
      },
      {
        academic_year: '2025-26',
        exam_name: 'Annual examination',
        code: 'MAT',
        marks: '68.0',
        absent: false,
        max_marks: 80,
        class_name: '5-A',
      },
    ])
    expect(
      await q(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'import.commit' AND entity_id = $1`, [batch.id]),
    ).toEqual([{ n: 1 }])
  })

  it('the same file again: those marks are left alone (existing)', async () => {
    const admin = await client('admin')
    let again = await admin.upload('Marks again.csv', file())
    again = await admin.validate(again)
    expect(again.counts).toMatchObject({ new: 0, existing: 2 })
  })

  it('undo deletes them; the file commits again', async () => {
    const admin = await client('admin')
    const undone = await admin.write(`/${batch.id}/undo`)
    expect(undone.status, JSON.stringify(undone.body)).toBe(200)
    expect(undone.body.status).toBe('undone')
    expect(await q(`SELECT count(*)::int AS n FROM past_marks`)).toEqual([{ n: 0 }])
    batch = await admin.validate(undone.body)
    batch = await admin.commit(batch)
    expect(batch).toMatchObject({ status: 'committed', created: { marks: 2 } })
  })

  it('an undo is refused once one of its rows has changed', async () => {
    await p.h.db.pool.query(`UPDATE past_marks SET class_name = '5-B' WHERE absent`)
    const admin = await client('admin')
    const read = await admin.get(`/${batch.id}`)
    expect(read.body.undo).toMatchObject({ allowed: false })
    expect(read.body.undo!.reasons.join(' ')).toContain('changed since the import')
    expect((await admin.write(`/${batch.id}/undo`)).status).toBe(409)
  })

  it('only the exam cell imports last year’s marks; school B sees none of school A’s', async () => {
    for (const person of ['teacher', 'principal', 'accountant'] as Person[]) {
      const r = await (await p.as(person)).get('/api/v1/imports/marks')
      expect(r.status, person).toBe(403)
    }
    const b = new ImportClient(p, await p.as('adminB'), 'marks')
    expect((await b.get<ApiImportBatch[]>('')).body).toEqual([])
    expect((await b.get(`/${batch.id}`)).status).toBe(404)
    expect((await b.write(`/${batch.id}/undo`)).status).toBe(404)
  })
})
