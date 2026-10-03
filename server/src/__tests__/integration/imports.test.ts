// Data imports end to end against Postgres (Prompt 10; PRD CORE-4): upload through the local file store, inspect,
// dry run with deliberate errors (per-row problems with row numbers and the file's own column names), the report,
// commit as one transaction, undo, and commit again; what "depends on the batch" means (each case blocks the undo);
// a commit refused when the school's records changed since the dry run; staff imports and pay; who may import; and
// the cross-school checks on every endpoint.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { IMPORT_CONTENT_TYPES, type ApiImportBatch, type ApiImportRow, type ImportReport } from '@shared/imports'
import type { ApiStaff, ApiStudent, Page } from '@shared/people'
import { xlsx } from '../../../../scripts/imports/xlsx-writer'
import { Browser, lastCode } from './auth-harness'
import { createPeopleHarness, type PeopleHarness, type Person } from './people-harness'
// The describes below give their tests 30 s: each runs several imports (upload, check, commit, undo), a budget for a
// loaded machine, not a retry.
import { csv, ImportClient, STAFF_HEADER, STUDENT_HEADER, staffRow, studentRow } from './imports-harness'

let p: PeopleHarness

beforeAll(async () => {
  p = await createPeopleHarness()
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

const client = async (person: Person, kind: 'students' | 'staff' = 'students') =>
  new ImportClient(p, await p.as(person), kind)
const count = async (sql: string, params: unknown[] = []) => (await p.h.db.pool.query(sql, params)).rows[0].n as number

describe('students: dry run, report, commit, undo, commit again', { timeout: 30_000 }, () => {
  let batch: ApiImportBatch
  const rows = [
    STUDENT_HEADER,
    studentRow(1, 'FLOW'),
    studentRow(2, 'FLOW', { 'Date of birth (DD/MM/YYYY)': '31/02/2016' }), // row 3: not a real date
    studentRow(3, 'FLOW'),
    studentRow(4, 'FLOW', { Class: '7' }), // row 5: no such class
    studentRow(5, 'FLOW', { 'Parent mobile': '12345' }), // row 6: not a mobile
    studentRow(6, 'FLOW', { 'Admission no': 'FLOW-00001' }), // row 7: duplicates row 2's number
    // Row 8: a student already on file (same admission number, name and birth date): left as it is.
    studentRow(7, 'FLOW', {
      'Admission no': 'AUTH-A-0001',
      'First name': 'Asha',
      'Last name': 'Kumar',
      'Date of birth (DD/MM/YYYY)': '10/01/2019',
    }),
    studentRow(8, 'FLOW', { 'Roll no': '4' }),
  ]

  it('reads the file, proposes a column for each field, and checks every row', async () => {
    const admin = await client('admin')
    batch = await admin.upload('Pilot students.csv', csv(rows))
    expect(batch).toMatchObject({ status: 'mapped', fileName: 'Pilot students.csv', counts: { total: 8 } })
    expect(batch.columns!.map((c) => c.header)).toEqual(STUDENT_HEADER)
    expect(batch.columns![0]).toEqual({ index: 0, header: 'Admission no', sample: 'FLOW-00001' })
    expect(batch.mapping).toMatchObject({
      admissionNo: 0,
      firstName: 1,
      dob: 3,
      className: 5,
      guardianPhone: 9,
      fatherName: null,
    })

    batch = await admin.validate(batch)
    expect(batch).toMatchObject({
      status: 'validated',
      counts: { total: 8, new: 2, existing: 1, errors: 5 },
      problem: null,
    })
    const errors = await admin.get<{ items: ApiImportRow[]; total: number }>(`/${batch.id}/rows?filter=errors`)
    expect(errors.body.total).toBe(5)
    expect(errors.body.items.map((r) => [r.rowNo, r.errors.map((e) => e.field)])).toEqual([
      [2, ['admissionNo']],
      [3, ['dob']],
      [5, ['className']],
      [6, ['guardianPhone']],
      [7, ['admissionNo']],
    ])
    const all = await admin.get<{ items: ApiImportRow[] }>(`/${batch.id}/rows`)
    expect(all.body.items.find((r) => r.rowNo === 8)).toMatchObject({ status: 'existing', errors: [] })
  })

  it('downloads a report naming each row and the file’s own column', async () => {
    const admin = await client('admin')
    const report = await admin.get<ImportReport>(`/${batch.id}/report`)
    expect(report.body.fileName).toBe('Pilot-students-problems.csv')
    const lines = report.body.csv.trim().split('\r\n')
    expect(lines[0]).toBe('Row,Column,Value,Problem')
    expect(lines).toContain('3,Date of birth (DD/MM/YYYY),31/02/2016,31/02/2016 is not a real date.')
    expect(lines.some((l) => l.startsWith('5,Class,'))).toBe(true)
    expect(lines.some((l) => l.startsWith('6,Parent mobile,12345,'))).toBe(true)
    expect(lines.some((l) => l.startsWith('7,Admission no,FLOW-00001,'))).toBe(true)
  })

  it('commits the new rows in one transaction, audited, and says it can be undone', async () => {
    const admin = await client('admin')
    const before = await count('SELECT count(*)::int AS n FROM students WHERE school_id = $1', [p.h.a.id])
    batch = await admin.commit(batch)
    expect(batch).toMatchObject({
      status: 'committed',
      created: { students: 2, guardians: 2, enrolments: 2 },
      undo: { allowed: true, reasons: [] },
    })
    expect(await count('SELECT count(*)::int AS n FROM students WHERE school_id = $1', [p.h.a.id])).toBe(before + 2)
    // The new students are on the API, placed in their sections with roll numbers after the ones in use.
    const list = await (await p.as('admin')).get<Page<ApiStudent>>('/api/v1/students?q=FLOW-&limit=50')
    const flow1 = list.body.items.find((s) => s.admissionNo === 'FLOW-00001')
    expect(flow1).toBeUndefined() // row 2 shared its number with row 7: both were errors
    const flow3 = list.body.items.find((s) => s.admissionNo === 'FLOW-00003')!
    expect(flow3).toMatchObject({ dob: '2016-04-04', enrolment: { section: { label: '2-A' }, rollNo: 3 } })
    expect(flow3.guardians[0]).toMatchObject({ relation: 'father', isPrimary: true, phone: '+919704000003' })
    const flow8 = list.body.items.find((s) => s.admissionNo === 'FLOW-00008')!
    expect(flow8.enrolment!.rollNo).toBe(4)
    const { rows: audits } = await p.h.db.pool.query(
      `SELECT action, after FROM audit_log WHERE entity_id = $1 ORDER BY occurred_at`,
      [batch.id],
    )
    expect(audits.map((a) => a.action)).toEqual(['import.create', 'import.commit'])
    expect(audits[1].after).toMatchObject({ kind: 'students', rows: 2, students: 2 })
    // A committed batch can't be committed or checked again.
    expect((await admin.write(`/${batch.id}/commit`)).status).toBe(409)
  })

  it('undoes the batch: its students, guardians, links and enrolments are gone, and it is audited', async () => {
    const admin = await client('admin')
    const before = await count('SELECT count(*)::int AS n FROM students WHERE school_id = $1', [p.h.a.id])
    const undone = await admin.write(`/${batch.id}/undo`)
    expect(undone.status, JSON.stringify(undone.body)).toBe(200)
    expect(undone.body).toMatchObject({ status: 'undone', undo: null })
    expect(await count('SELECT count(*)::int AS n FROM students WHERE school_id = $1', [p.h.a.id])).toBe(before - 2)
    expect(await count(`SELECT count(*)::int AS n FROM students WHERE admission_no LIKE 'FLOW-%'`)).toBe(0)
    expect(await count(`SELECT count(*)::int AS n FROM guardians WHERE phone LIKE '+91970400000%'`)).toBe(0)
    expect(await count('SELECT count(*)::int AS n FROM import_records WHERE batch_id = $1', [batch.id])).toBe(0)
    const { rows } = await p.h.db.pool.query(
      `SELECT after FROM audit_log WHERE entity_id = $1 AND action = 'import.undo'`,
      [batch.id],
    )
    expect(rows[0].after).toMatchObject({ students: 2, guardians: 2, enrolments: 2, student_guardians: 2 })
    expect((await admin.write(`/${batch.id}/undo`)).status).toBe(409)
  })

  it('checks and commits the same file again after an undo', async () => {
    const admin = await client('admin')
    batch = await admin.validate(batch)
    expect(batch).toMatchObject({ status: 'validated', counts: { new: 2, errors: 5 } })
    batch = await admin.commit(batch)
    expect(batch).toMatchObject({ status: 'committed', created: { students: 2 } })
    expect(await count(`SELECT count(*)::int AS n FROM students WHERE admission_no LIKE 'FLOW-%'`)).toBe(2)
  })
})

describe('undo is refused while anything depends on the batch', { timeout: 30_000 }, () => {
  it('an office note, an edit, a move of section, or a guardian linked by a later import each block it', async () => {
    const admin = await client('admin')
    const first = await admin.commit(
      await admin.validate(
        await admin.upload('deps.csv', csv([STUDENT_HEADER, studentRow(1, 'DEP'), studentRow(2, 'DEP')])),
      ),
    )
    expect(first.undo).toEqual({ allowed: true, reasons: [] })
    const [s1, s2] = (await (await p.as('admin')).get<Page<ApiStudent>>('/api/v1/students?q=DEP-&sort=admissionNo'))
      .body.items
    const browser = await p.as('admin')
    const write = (method: string, path: string, body: unknown) =>
      browser.request(method, path, body, { headers: { 'idempotency-key': p.key() } })

    // A later import whose parent is the same person (name and number) links to the guardian this batch created.
    const sibling = studentRow(9, 'SIB', {
      'Parent name': studentRow(1, 'DEP')[8]!,
      'Parent mobile': studentRow(1, 'DEP')[9]!,
    })
    const second = await admin.commit(
      await admin.validate(await admin.upload('sibling.csv', csv([STUDENT_HEADER, sibling]))),
    )
    expect(second).toMatchObject({ status: 'committed', created: { students: 1, guardians: 0 } })
    let check = (await admin.get(`/${first.id}`)).body
    expect(check.undo).toEqual({
      allowed: false,
      reasons: ['1 parent from this import is also linked to other students.'],
    })

    expect(
      (
        await write('POST', `/api/v1/students/${s1!.id}/notes`, {
          kind: 'remark',
          category: 'Academic',
          text: 'Settled in.',
        })
      ).status,
    ).toBe(201)
    expect((await write('PATCH', `/api/v1/students/${s2!.id}`, { house: 'Green' })).status).toBe(200)
    check = (await admin.get(`/${first.id}`)).body
    expect(check.undo!.reasons).toEqual([
      '1 student has been changed since the import.',
      '1 parent from this import is also linked to other students.',
      '1 office note has been added for these students.',
    ])
    const refused = await admin.write(`/${first.id}/undo`)
    expect(refused.status).toBe(409)
    expect(refused.body).toMatchObject({ error: { code: 'conflict', details: { reasons: check.undo!.reasons } } })
    expect(await count(`SELECT count(*)::int AS n FROM students WHERE admission_no LIKE 'DEP-%'`)).toBe(2)

    // The later batch has nothing depending on it: it undoes, and the shared guardian stays (the first batch's).
    expect((await admin.write(`/${second.id}/undo`)).status).toBe(200)
    expect(await count(`SELECT count(*)::int AS n FROM students WHERE admission_no LIKE 'SIB-%'`)).toBe(0)
    check = (await admin.get(`/${first.id}`)).body
    expect(check.undo!.reasons).not.toContain('1 parent from this import is also linked to other students.')

    // Moving a student to another section is a new enrolment referring to them.
    const third = await admin.commit(
      await admin.validate(await admin.upload('move.csv', csv([STUDENT_HEADER, studentRow(1, 'MOV')]))),
    )
    const moved = (await (await p.as('admin')).get<Page<ApiStudent>>('/api/v1/students?q=MOV-')).body.items[0]!
    const other = moved.enrolment!.sectionId === p.sections.own ? p.sections.other : p.sections.own
    expect((await write('PUT', `/api/v1/students/${moved.id}/enrolment`, { sectionId: other })).status).toBe(200)
    const blocked = (await admin.get(`/${third.id}`)).body
    expect(blocked.undo!.reasons).toContain('1 student has moved section since the import.')
  })
})

describe('the commit checks again', { timeout: 30_000 }, () => {
  it('refuses rows that no longer pass because records changed after the dry run, and writes nothing', async () => {
    const admin = await client('admin')
    const batch = await admin.validate(
      await admin.upload('stale.csv', csv([STUDENT_HEADER, studentRow(1, 'STL'), studentRow(2, 'STL')])),
    )
    expect(batch.counts).toMatchObject({ new: 2, errors: 0 })
    // Someone adds a student with row 3's admission number in the meantime.
    const browser = await p.as('admin')
    const created = await browser.request(
      'POST',
      '/api/v1/students',
      {
        admissionNo: 'STL-00002',
        firstName: 'Late',
        lastName: 'Comer',
        dob: '2016-05-05',
        gender: 'F',
        sectionId: p.sections.own,
        guardians: [{ name: 'Some Parent', relation: 'mother', phone: '9811122233' }],
      },
      { headers: { 'idempotency-key': p.key() } },
    )
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const after = await admin.commit(batch)
    expect(after).toMatchObject({
      status: 'mapped',
      problem: 'Records changed since the check, so row 3 no longer passes. Check the file again.',
    })
    expect(await count(`SELECT count(*)::int AS n FROM students WHERE admission_no LIKE 'STL-%'`)).toBe(1)
    // Checking again shows the clash; the commit then takes the row that is still good.
    const again = await admin.validate(after)
    expect(again.counts).toMatchObject({ new: 1, errors: 1 })
    expect((await admin.commit(again)).status).toBe('committed')
  })
})

describe('files', { timeout: 30_000 }, () => {
  it('reads an XLSX workbook (numbers, dates as Excel serials)', async () => {
    const admin = await client('admin')
    const row = studentRow(1, 'XLS')
    const file = xlsx([STUDENT_HEADER, [...row.slice(0, 3), 42370, ...row.slice(4, 9), 9705000001, 'Mother']])
    const batch = await admin.validate(await admin.upload('students.xlsx', file, IMPORT_CONTENT_TYPES.xlsx))
    expect(batch.counts, JSON.stringify(batch)).toMatchObject({ new: 1, errors: 0 })
    await admin.commit(batch)
    const student = (await (await p.as('admin')).get<Page<ApiStudent>>('/api/v1/students?q=XLS-')).body.items[0]!
    expect(student).toMatchObject({ dob: '2016-01-01' })
    expect(student.guardians[0]).toMatchObject({ relation: 'mother', phone: '+919705000001' })
  })

  it('marks a file it can’t read as failed, with the reason', async () => {
    const admin = await client('admin')
    const failed = await admin.upload(
      'broken.xlsx',
      new TextEncoder().encode('not a workbook'),
      IMPORT_CONTENT_TYPES.xlsx,
    )
    expect(failed).toMatchObject({ status: 'failed', problem: 'This file is damaged or is not an Excel workbook.' })
    expect((await admin.write(`/${failed.id}/validate`, { mapping: {} })).status).toBe(409)
  })

  it('refuses a mapping without the required fields, and an upload that never arrived or was swapped', async () => {
    const admin = await client('admin')
    const batch = await admin.upload('ok.csv', csv([STUDENT_HEADER, studentRow(1, 'MAP')]))
    const bad = await admin.write(`/${batch.id}/validate`, { mapping: { ...batch.mapping, dob: null, gender: 1 } })
    expect(bad.status).toBe(400)
    expect(bad.body).toMatchObject({
      error: { details: ['Match a column to Date of birth.', 'Each column can be matched to one field only.'] },
    })
    const ticket = await admin.write<{ batch: ApiImportBatch }>('', {
      fileName: 'never.csv',
      contentType: IMPORT_CONTENT_TYPES.csv,
      sizeBytes: 10,
    })
    expect((await admin.write(`/${ticket.body.batch.id}/uploaded`)).status).toBe(409)
    const mismatch = await admin.write('', {
      fileName: 'wrong.xlsx',
      contentType: IMPORT_CONTENT_TYPES.csv,
      sizeBytes: 10,
    })
    expect(mismatch.status).toBe(400)
  })
})

describe('staff', { timeout: 30_000 }, () => {
  it('imports staff with ids from the school’s series and pay in paise, and undo is blocked once one is a class teacher', async () => {
    const accountant = await client('accountant', 'staff')
    const rows = [
      STAFF_HEADER,
      staffRow(1),
      staffRow(2),
      staffRow(3, { Email: 'staff1@import.example' }),
      staffRow(4, { 'Employee id': 'T-001' }),
    ]
    let batch = await accountant.validate(await accountant.upload('staff.csv', csv(rows)))
    expect(batch.counts).toMatchObject({ total: 4, new: 1, errors: 3 })
    batch = await accountant.commit(batch)
    expect(batch).toMatchObject({ status: 'committed', created: { staff: 1 } })
    const imported = (await (await p.as('admin')).get<Page<ApiStaff>>('/api/v1/staff?q=Kavya')).body.items
    expect(imported).toEqual([
      expect.objectContaining({ employeeId: 'T-003', staffType: 'teaching', basicPayPaise: 4_500_000 }),
    ])
    await p.h.db.pool.query('UPDATE sections SET class_teacher_id = $1 WHERE id = $2', [
      imported[0]!.id,
      p.sections.own,
    ])
    const blocked = (await accountant.get(`/${batch.id}`)).body
    expect(blocked.undo!.reasons).toContain('1 section has a class teacher from this import.')
    await p.h.db.pool.query('UPDATE sections SET class_teacher_id = $1 WHERE id = $2', [
      p.staffIds.teacher,
      p.sections.own,
    ])
    expect((await accountant.write(`/${batch.id}/undo`)).status).toBe(200)
    expect(await count(`SELECT count(*)::int AS n FROM staff WHERE name LIKE 'Kavya %'`)).toBe(0)
  })

  it('a role without the salaries flag can’t import pay, and never sees it', async () => {
    await p.h.db.pool.query(
      `UPDATE field_permissions SET allowed = false WHERE school_id = $1 AND field = 'salaries' AND role = 'accountant'`,
      [p.h.a.id],
    )
    try {
      const accountant = await client('accountant', 'staff')
      const batch = await accountant.upload('pay.csv', csv([STAFF_HEADER, staffRow(7)]))
      expect(batch.columns!.find((c) => c.header === 'Basic pay')!.sample).toBe('')
      expect((await accountant.write(`/${batch.id}/validate`, { mapping: batch.mapping })).status).toBe(403)
      const checked = await accountant.validate(batch, { ...batch.mapping!, basicPay: null })
      expect(checked.counts).toMatchObject({ new: 1 })
      const rows = await accountant.get<{ items: ApiImportRow[] }>(`/${batch.id}/rows`)
      expect(rows.body.items[0]!.cells).not.toHaveProperty('basicPay')
      // A batch checked by someone who may see pay, with a bad amount: the accountant sees neither the amount nor a
      // message repeating it, in the rows or the report.
      const admin = await client('admin', 'staff')
      const other = await admin.validate(
        await admin.upload('pay2.csv', csv([STAFF_HEADER, staffRow(8, { 'Basic pay': '₹99,99,999' })])),
      )
      expect(other.counts).toMatchObject({ errors: 1 })
      const seen = await accountant.get<{ items: ApiImportRow[] }>(`/${other.id}/rows`)
      expect(JSON.stringify(seen.body)).not.toContain('99')
      expect(seen.body.items[0]!.errors[0]).toMatchObject({ field: 'basicPay', value: '' })
      const report = await accountant.get<ImportReport>(`/${other.id}/report`)
      expect(report.body.csv).not.toContain('99,99')
      expect(other.columns!.find((c) => c.header === 'Basic pay')!.sample).toBe('₹99,99,999')
      expect(
        (await accountant.get(`/${other.id}`)).body.columns!.every((c) => c.header !== 'Basic pay' || c.sample === ''),
      ).toBe(true)
    } finally {
      await p.h.db.pool.query(
        `UPDATE field_permissions SET allowed = true WHERE school_id = $1 AND field = 'salaries' AND role = 'accountant'`,
        [p.h.a.id],
      )
    }
  })
})

describe('who may import', { timeout: 30_000 }, () => {
  it('only roles with edit on the module, for the whole school: students.edit for students, hr.edit for staff', async () => {
    const body = { fileName: 'x.csv', contentType: IMPORT_CONTENT_TYPES.csv, sizeBytes: 10 }
    const tryCreate = async (person: Person, kind: 'students' | 'staff') =>
      (
        await (
          await p.as(person)
        ).request('POST', `/api/v1/imports/${kind}`, body, { headers: { 'idempotency-key': p.key() } })
      ).status
    expect(await tryCreate('admin', 'students')).toBe(201)
    expect(await tryCreate('admin', 'staff')).toBe(201)
    expect(await tryCreate('accountant', 'staff')).toBe(201)
    for (const person of ['principal', 'teacher', 'accountant', 'counsellor', 'frontOffice'] as const) {
      expect(await tryCreate(person, 'students'), person).toBe(403)
    }
    for (const person of ['principal', 'teacher', 'counsellor', 'frontOffice'] as const) {
      expect(await tryCreate(person, 'staff'), person).toBe(403)
    }
    const parent = await p.asParent()
    expect(
      (await parent.request('POST', '/api/v1/imports/students', body, { headers: { 'idempotency-key': p.key() } }))
        .status,
    ).toBe(403)
    expect((await (await p.as('teacher')).get('/api/v1/imports/students')).status).toBe(403)
  })

  it('a student import needs the guardian_phones flag (its rows and report show guardians’ numbers)', async () => {
    await p.h.db.pool.query(
      `UPDATE field_permissions SET allowed = false WHERE school_id = $1 AND field = 'guardian_phones' AND role = 'admin'`,
      [p.h.a.id],
    )
    try {
      expect((await (await p.as('admin')).get('/api/v1/imports/students')).status).toBe(403)
    } finally {
      await p.h.db.pool.query(
        `UPDATE field_permissions SET allowed = true WHERE school_id = $1 AND field = 'guardian_phones' AND role = 'admin'`,
        [p.h.a.id],
      )
    }
  })
})

describe('school isolation (the leak checks for the import endpoints)', { timeout: 30_000 }, () => {
  it('school B’s admin can’t see, check, commit, undo or download school A’s batches', async () => {
    const admin = await client('admin')
    const batch = await admin.validate(await admin.upload('leak.csv', csv([STUDENT_HEADER, studentRow(1, 'LEAK')])))
    const b = await client('adminB')
    expect((await b.get(`/${batch.id}`)).status).toBe(404)
    expect((await b.get(`/${batch.id}/rows`)).status).toBe(404)
    expect((await b.get(`/${batch.id}/report`)).status).toBe(404)
    expect((await b.write(`/${batch.id}/uploaded`)).status).toBe(404)
    expect((await b.write(`/${batch.id}/validate`, { mapping: batch.mapping })).status).toBe(404)
    expect((await b.write(`/${batch.id}/commit`)).status).toBe(404)
    expect((await b.write(`/${batch.id}/undo`)).status).toBe(404)
    expect((await b.get<ApiImportBatch[]>('')).body.map((x) => x.id)).not.toContain(batch.id)
    // Nor does the kind in the path reach another kind's batch.
    expect((await (await client('admin', 'staff')).get(`/${batch.id}`)).status).toBe(404)
    // And A's commit can't land in B: B's students are untouched.
    const committed = await admin.commit(batch)
    expect(committed.status).toBe('committed')
    expect(
      await count(`SELECT count(*)::int AS n FROM students WHERE admission_no LIKE 'LEAK-%' AND school_id = $1`, [
        p.h.b.id,
      ]),
    ).toBe(0)
  })
})

describe('a step whose job died', { timeout: 30_000 }, () => {
  it('stays busy (409) while it may still be running, and can be started again once stuck', async () => {
    const admin = await client('admin')
    const batch = await admin.upload('stuck.csv', csv([STUDENT_HEADER, studentRow(1, 'STK')]))
    // As if the dry run's job had been claimed and then lost for good.
    await p.h.db.pool.query(`UPDATE import_batches SET status = 'validating' WHERE id = $1`, [batch.id])
    expect((await admin.write(`/${batch.id}/validate`, { mapping: batch.mapping })).status).toBe(409)
    await p.h.db.pool.query(
      `ALTER TABLE import_batches DISABLE TRIGGER import_batches_updated_at;
       UPDATE import_batches SET updated_at = now() - interval '16 minutes' WHERE id = '${batch.id}';
       ALTER TABLE import_batches ENABLE TRIGGER import_batches_updated_at;`,
    )
    const restarted = await admin.validate({ ...batch, status: 'validating' })
    expect(restarted).toMatchObject({ status: 'validated', counts: { new: 1 } })
  })
})

describe('more things an undo must not throw away', { timeout: 30_000 }, () => {
  it('a parent’s relation edited after the import, or a parent who signed in with an imported number, blocks it', async () => {
    const admin = await client('admin')
    const batch = await admin.commit(
      await admin.validate(
        await admin.upload('links.csv', csv([STUDENT_HEADER, studentRow(801, 'LNK'), studentRow(802, 'LNK')])),
      ),
    )
    expect(batch.undo).toEqual({ allowed: true, reasons: [] })
    const [s1, s2] = (await (await p.as('admin')).get<Page<ApiStudent>>('/api/v1/students?q=LNK-&sort=admissionNo'))
      .body.items
    const browser = await p.as('admin')
    const edited = await browser.request(
      'PATCH',
      `/api/v1/guardians/${s1!.guardians[0]!.id}`,
      { relation: 'mother' },
      { headers: { 'idempotency-key': p.key() } },
    )
    expect(edited.status, JSON.stringify(edited.body)).toBe(200)
    let check = (await admin.get(`/${batch.id}`)).body
    expect(check.undo!.reasons).toContain('1 parent’s relation has been changed since the import.')

    // The second student's parent signs in with the imported number.
    const parent = new Browser(p.h.app, p.h.a.subdomain)
    await parent.open()
    const phone = s2!.guardians[0]!.phone!
    expect((await parent.post('/api/v1/auth/otp/request', { phone })).status).toBe(202)
    expect((await parent.post('/api/v1/auth/otp/verify', { phone, code: lastCode(p.h, phone) })).status).toBe(200)
    check = (await admin.get(`/${batch.id}`)).body
    expect(check.undo!.reasons).toContain('1 parent has signed in to School OS with a number from this import.')
    expect((await admin.write(`/${batch.id}/undo`)).status).toBe(409)
  })

  it('a sheet without admission numbers, imported twice, adds its students once', async () => {
    const admin = await client('admin')
    const rows = [
      STUDENT_HEADER,
      studentRow(901, 'TWC', { 'Admission no': '' }),
      studentRow(902, 'TWC', { 'Admission no': '' }),
    ]
    const checked1 = await admin.validate(await admin.upload('twice.csv', csv(rows)))
    const first = await admin.commit(checked1)
    expect(first.created).toMatchObject({ students: 2 })
    const second = await admin.validate(await admin.upload('twice.csv', csv(rows)))
    expect(second.counts).toMatchObject({ new: 0, existing: 0, errors: 2 })
  })
})
