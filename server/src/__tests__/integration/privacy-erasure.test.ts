// Erasing a student's data (Prompt 35): a reviewed, two-step action by two of the school's leaders, that deletes
// everything about the student except what the PRD makes permanent (fee records, exam results, the audit log), says
// what it kept and why, and can never reach another school. The nightly retention job runs the same code.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ErasurePlan, PrivacyRequest, RetentionRunResult, RetentionSchedule } from '@shared/privacy'
import { withSchool } from '../../db/school-scope'
import { uuidv7 } from '../../lib/uuid'
import { ERASED_GUARDIAN } from '../../privacy/erasure'
import { runRetentionJob } from '../../privacy/retention'
import { schoolPrefix } from '../../storage/files'
import type { LocalFileStore } from '../../storage/local'
import type { Browser } from './auth-harness'
import { pgCode } from './leak/leak-checks'
import { createPrivacyHarness, loadEverything, rowsPerTable, type Family, type PrivacyHarness } from './privacy-harness'

let p: PrivacyHarness
let target: { studentId: string; guardianIds: string[]; userId: string }
let admissionNo: string
let payer: { id: string; phone: string }
let other: { id: string; phone: string; name: string }
let request: PrivacyRequest
let beforeA: Record<string, number>
let beforeB: Record<string, number>
/** A family of the same school that nobody asked to erase. */
let bystander: Family
const A = () => p.h.a.id

const filesOf = async (schoolId: string) => {
  const keys: string[] = []
  for await (const object of p.h.runtime.deps.files.list(schoolPrefix(schoolId))) keys.push(object.key)
  return keys
}

/** The rows that name the student, per table (the ones an erasure must empty, and the ones it must keep). */
const studentRows = async (studentId: string) => {
  const count = async (text: string) => (await p.one<{ n: number }>(text, [A(), studentId]))[0]!.n
  const by = (table: string) =>
    count(`SELECT count(*)::int AS n FROM ${table} WHERE school_id = $1 AND student_id = $2`)
  return {
    student_health: await by('student_health'),
    student_notes: await by('student_notes'),
    student_documents: await by('student_documents'),
    attendance_marks: await by('attendance_marks'),
    student_leave_requests: await by('student_leave_requests'),
    homework_reads: await by('homework_reads'),
    homework_done: await by('homework_done'),
    message_threads: await by('message_threads'),
    parent_queries: await by('parent_queries'),
    ptm_bookings: await by('ptm_bookings'),
    report_card_notes: await by('report_card_notes'),
    past_marks: await by('past_marks'),
    consent_events: await by('consent_events'),
    student_guardians: await by('student_guardians'),
    privacy_exports: await by('privacy_exports'),
    // Kept.
    fee_accounts: await by('fee_accounts'),
    marks: await by('marks'),
    mark_moderations: await by('mark_moderations'),
    report_cards: await by('report_cards'),
    student_routes: await by('student_routes'),
    enrolments: await by('enrolments'),
  }
}

beforeAll(async () => {
  p = await createPrivacyHarness()
  target = await loadEverything(p.h, A(), 'erase-a')
  await loadEverything(p.h, p.h.b.id, 'erase-b')
  const [student] = await p.one<{ admission_no: string }>('SELECT admission_no FROM students WHERE id = $1', [
    target.studentId,
  ])
  admissionNo = student!.admission_no
  const guardians = await p.one<{ id: string; phone: string; name: string }>(
    'SELECT id, phone, name FROM guardians WHERE id = ANY($1::uuid[]) ORDER BY id',
    [target.guardianIds],
  )
  // The fees fixture named the first guardian (by id) as the payer of the student's receipts.
  payer = guardians[0]!
  other = guardians[1]!
  // The student's file: a health record, an office note, and a document with its file in the store.
  await p.h.db.pool.query(
    `INSERT INTO student_health (school_id, student_id, blood_group, allergies) VALUES ($1, $2, 'A+', 'Peanuts')
     ON CONFLICT (school_id, student_id) DO NOTHING`,
    [A(), target.studentId],
  )
  await p.h.db.pool.query(
    `INSERT INTO student_notes (id, school_id, student_id, note_date, kind, category, body, by_name)
     VALUES ($1, $2, $3, '2026-09-20', 'remark', 'Behaviour', 'An office note', 'Office')`,
    [uuidv7(), A(), target.studentId],
  )
  const admin = await p.as('admin')
  // A PNG's signature and three bytes (uploads are checked by their bytes: Prompt 36).
  const photo = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
  const file = { docType: 'Photo', fileName: 'photo.png', contentType: 'image/png', sizeBytes: photo.byteLength }
  const ticket = await p.write<{
    document: { id: string }
    upload: { url: string; headers: Record<string, string>; uploadId: string }
  }>(admin, 'POST', `/api/v1/students/${target.studentId}/documents`, file)
  await p.put(ticket.body.upload.url, ticket.body.upload.headers, photo)
  await p.write(admin, 'POST', `/api/v1/students/${target.studentId}/documents/${ticket.body.document.id}/complete`, {
    ...file,
    uploadId: ticket.body.upload.uploadId,
  })
  // The same in school B, so there is something there to lose if anything crossed over.
  await (p.h.runtime.deps.files as LocalFileStore).ensureFile(
    `${schoolPrefix(p.h.b.id)}students/x/y/z/keep.png`,
    'image/png',
    new Uint8Array([7]),
  )
  bystander = [p.kumar, p.lal].find((f) => f.studentId !== target.studentId)!
}, 180_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('an erasure request', { timeout: 60_000 }, () => {
  let parent: Browser

  it('is raised by the child’s own parent, about that child', async () => {
    parent = await p.parent(other.phone)
    const noChild = await p.write(parent, 'POST', '/api/v1/privacy/me/requests', { kind: 'erasure' })
    expect(noChild.status).toBe(400)
    // An export of the family's data first (so there is an export file to remove too).
    const access = await p.write<PrivacyRequest>(parent, 'POST', '/api/v1/privacy/me/requests', { kind: 'access' })
    expect(access.status, JSON.stringify(access.body)).toBe(201)
    const raised = await p.write<PrivacyRequest>(parent, 'POST', '/api/v1/privacy/me/requests', {
      kind: 'erasure',
      studentId: target.studentId,
      details: 'We have moved to another city. Please delete our records.',
    })
    expect(raised.status, JSON.stringify(raised.body)).toBe(201)
    request = raised.body
    expect(request).toMatchObject({ kind: 'erasure', status: 'open', erasure: { reviewedAt: null, executedAt: null } })
  })

  it('the plan says what will be deleted and what will be kept, with the reason, and refuses an enrolled student', async () => {
    const admin = await p.as('admin')
    const plan = await admin.get<ErasurePlan>(`/api/v1/privacy/requests/${request.id}/erasure`)
    expect(plan.status, JSON.stringify(plan.body)).toBe(200)
    expect(plan.body.student).toMatchObject({ id: target.studentId, admissionNo, status: 'active' })
    expect(plan.body.blockers).toHaveLength(1)
    expect(plan.body.blockers[0]).toMatch(/still enrolled/)
    const keys = plan.body.deletes.map((d) => d.key)
    for (const key of [
      'student_health',
      'student_notes',
      'student_documents',
      'message_threads',
      'consent_events',
      'files',
    ]) {
      expect(keys, key).toContain(key)
    }
    // Never a fee, receipt or result among the deletes.
    for (const key of keys)
      expect(key).not.toMatch(/^(fee|ledger|gateway|concession|report_cards|mark_moderations|audit)/)
    expect(plan.body.kept.map((k) => k.key)).toEqual(['fees', 'results', 'identity', 'audit', 'request'])
    for (const kept of plan.body.kept) {
      if (kept.key !== 'audit') expect(kept.count, kept.key).toBeGreaterThan(0)
      expect(kept.why.length, kept.key).toBeGreaterThan(10)
    }
    expect(plan.body.guardians).toHaveLength(2)
    expect(plan.body.guardians).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: payer.id, action: 'anonymise' }),
        expect.objectContaining({ id: other.id, action: 'delete' }),
      ]),
    )
    // Reviewing, and running, wait until the student has left.
    expect((await p.write(admin, 'POST', `/api/v1/privacy/requests/${request.id}/erasure/review`)).status).toBe(409)
    expect(
      (
        await p.write(admin, 'PATCH', `/api/v1/privacy/requests/${request.id}`, {
          status: 'completed',
          response: 'done',
        })
      ).status,
    ).toBe(409)
  })

  it('only the school’s leaders review; the reviewer can’t run it; nobody from another school reaches it', async () => {
    await p.h.db.pool.query(`UPDATE students SET status = 'withdrawn' WHERE id = $1`, [target.studentId])
    await p.h.db.pool.query(
      `UPDATE enrolments SET status = 'withdrawn', ends_on = '2026-09-30' WHERE school_id = $1 AND student_id = $2`,
      [A(), target.studentId],
    )
    for (const person of ['teacher', 'accountant', 'counsellor', 'frontOffice'] as const) {
      const who = await p.as(person)
      expect((await who.get(`/api/v1/privacy/requests/${request.id}/erasure`)).status, person).toBe(403)
      expect((await p.write(who, 'POST', `/api/v1/privacy/requests/${request.id}/erasure/review`)).status, person).toBe(
        403,
      )
      expect(
        (await p.write(who, 'POST', `/api/v1/privacy/requests/${request.id}/erasure/run`, { confirm: admissionNo }))
          .status,
        person,
      ).toBe(403)
    }
    expect(
      (await p.write(parent, 'POST', `/api/v1/privacy/requests/${request.id}/erasure/run`, { confirm: admissionNo }))
        .status,
    ).toBe(403)
    const adminB = await p.as('adminB')
    expect((await adminB.get(`/api/v1/privacy/requests/${request.id}/erasure`)).status).toBe(404)
    expect((await p.write(adminB, 'POST', `/api/v1/privacy/requests/${request.id}/erasure/review`)).status).toBe(404)
    expect(
      (await p.write(adminB, 'POST', `/api/v1/privacy/requests/${request.id}/erasure/run`, { confirm: admissionNo }))
        .status,
    ).toBe(404)

    const admin = await p.as('admin')
    const principal = await p.as('principal')
    // Running before a review is refused.
    expect(
      (await p.write(principal, 'POST', `/api/v1/privacy/requests/${request.id}/erasure/run`, { confirm: admissionNo }))
        .status,
    ).toBe(409)
    const reviewed = await p.write<PrivacyRequest>(
      admin,
      'POST',
      `/api/v1/privacy/requests/${request.id}/erasure/review`,
    )
    expect(reviewed.status, JSON.stringify(reviewed.body)).toBe(200)
    expect(reviewed.body).toMatchObject({ status: 'in_progress' })
    expect(reviewed.body.erasure?.reviewedByName).toContain('admin')
    // The reviewer is told they can't run it (the console disables the button); the other approver may.
    expect((await admin.get<ErasurePlan>(`/api/v1/privacy/requests/${request.id}/erasure`)).body.reviewedByYou).toBe(
      true,
    )
    expect(
      (await principal.get<ErasurePlan>(`/api/v1/privacy/requests/${request.id}/erasure`)).body.reviewedByYou,
    ).toBe(false)
    // Two steps, two people.
    const same = await p.write(admin, 'POST', `/api/v1/privacy/requests/${request.id}/erasure/run`, {
      confirm: admissionNo,
    })
    expect(same.status).toBe(403)
    // The database says the same, whatever the API did: a run by the reviewer can't be recorded.
    const forged = await p.h.db.pool
      .query(`UPDATE data_requests SET executed_by = reviewed_by, executed_at = now(), outcome = '{}' WHERE id = $1`, [
        request.id,
      ])
      .catch((e: unknown) => e)
    expect(pgCode(forged)).toBe('23514')
    const wrong = await p.write(principal, 'POST', `/api/v1/privacy/requests/${request.id}/erasure/run`, {
      confirm: 'WRONG-0001',
    })
    expect(wrong.status).toBe(400)
    // What runs is what was reviewed: if who is affected has changed since, it goes back to the reviewer.
    const [stored] = await p.one<{ plan: ErasurePlan }>(
      'SELECT erasure_plan AS plan FROM data_requests WHERE id = $1',
      [request.id],
    )
    await p.h.db.pool.query(
      `UPDATE data_requests SET erasure_plan = jsonb_set(erasure_plan, '{guardians}', '[]') WHERE id = $1`,
      [request.id],
    )
    expect(stored!.plan.guardians.length).toBeGreaterThan(0)
    const changed = await p.write<{ error: { message: string } }>(
      principal,
      'POST',
      `/api/v1/privacy/requests/${request.id}/erasure/run`,
      { confirm: admissionNo },
    )
    expect(changed.status).toBe(409)
    expect(changed.body.error.message).toContain('Review the erasure again')
    expect((await p.write(admin, 'POST', `/api/v1/privacy/requests/${request.id}/erasure/review`)).status).toBe(200)
    // Once the erasure has begun (the mark is committed before the first file goes), the parent can't withdraw the
    // request and nobody can reject it: files are never removed under a request that then closes.
    await p.h.db.pool.query(`UPDATE data_requests SET erasure_started_at = now() WHERE id = $1`, [request.id])
    expect((await p.write(parent, 'POST', `/api/v1/privacy/me/requests/${request.id}/withdraw`)).status).toBe(409)
    expect(
      (
        await p.write(admin, 'PATCH', `/api/v1/privacy/requests/${request.id}`, {
          status: 'rejected',
          response: 'No.',
        })
      ).status,
    ).toBe(409)
    await p.h.db.pool.query(`UPDATE data_requests SET erasure_started_at = NULL WHERE id = $1`, [request.id])
    // Nothing has gone yet.
    expect((await studentRows(target.studentId)).student_health).toBe(1)
  })

  it('running it deletes the student’s data and files, and keeps exactly the fee, exam and audit records', async () => {
    beforeA = await rowsPerTable(p.h, A())
    beforeB = await rowsPerTable(p.h, p.h.b.id)
    const filesB = await filesOf(p.h.b.id)
    const before = await studentRows(target.studentId)
    // The fixtures gave the student a row in each of these (attendance, leave and a bus route hang on other students).
    for (const table of [
      'student_health',
      'student_notes',
      'student_documents',
      'homework_reads',
      'homework_done',
      'message_threads',
      'parent_queries',
      'ptm_bookings',
      'report_card_notes',
      'past_marks',
      'consent_events',
      'student_guardians',
      'fee_accounts',
      'marks',
      'mark_moderations',
      'report_cards',
      'enrolments',
    ] as const) {
      expect(before[table], `the fixture has no ${table} row for the student`).toBeGreaterThan(0)
    }
    expect((await filesOf(A())).some((k) => k.includes(`/students/${target.studentId}/`))).toBe(true)

    const principal = await p.as('principal')
    const run = await p.write<PrivacyRequest>(principal, 'POST', `/api/v1/privacy/requests/${request.id}/erasure/run`, {
      confirm: admissionNo.toLowerCase(),
    })
    expect(run.status, JSON.stringify(run.body)).toBe(200)
    expect(run.body).toMatchObject({ status: 'completed', details: null })
    const outcome = run.body.erasure!.outcome!
    expect(run.body.erasure!.executedByName).toContain('principal')

    const after = await studentRows(target.studentId)
    // Gone.
    for (const table of [
      'student_health',
      'student_notes',
      'student_documents',
      'attendance_marks',
      'student_leave_requests',
      'homework_reads',
      'homework_done',
      'message_threads',
      'parent_queries',
      'ptm_bookings',
      'report_card_notes',
      'past_marks',
      'consent_events',
      'student_guardians',
      'privacy_exports',
    ] as const) {
      expect(after[table], table).toBe(0)
    }
    // Kept, to the row: the fee account and everything under it, the submitted paper's mark, its moderation trail,
    // the report card, the class history.
    expect(after.fee_accounts).toBe(before.fee_accounts)
    expect(after.mark_moderations).toBe(before.mark_moderations)
    expect(after.report_cards).toBe(before.report_cards)
    expect(after.student_routes).toBe(before.student_routes)
    expect(after.enrolments).toBe(before.enrolments)
    // One mark was on a paper still being entered (working data): it went. The submitted paper's mark stayed.
    expect(after.marks).toBe(before.marks - 1)
    const now = await rowsPerTable(p.h, A())
    for (const table of Object.keys(now)) {
      if (
        /^(ledger_entries|fee_|concession_|gateway_|day_closings|bank_deposits|late_fee_rules|instalments|route_fees|one_time_heads|report_cards|mark_moderations|payslip|payroll_|staff_)/.test(
          table,
        )
      ) {
        expect(now[table], table).toBe(beforeA[table])
      }
    }
    // The audit log only grew.
    expect(now.audit_log).toBeGreaterThan(beforeA.audit_log!)

    // The student's shell: the name and admission number the fee and exam records refer to; the rest cleared.
    const [student] = await p.one<Record<string, unknown>>(
      'SELECT first_name, admission_no, house, apaar_id, status, erased_at IS NOT NULL AS erased FROM students WHERE id = $1',
      [target.studentId],
    )
    expect(student).toMatchObject({
      admission_no: admissionNo,
      house: null,
      apaar_id: null,
      status: 'withdrawn',
      erased: true,
    })
    // The guardians: the payer on a kept receipt stays as a shell with nothing of the person; the other is gone.
    const [shell] = await p.one<Record<string, unknown>>(
      'SELECT name, phone, email, erased_at IS NOT NULL AS erased FROM guardians WHERE id = $1',
      [payer.id],
    )
    expect(shell).toEqual({ ...ERASED_GUARDIAN, email: null, erased: true })
    expect(await p.one('SELECT 1 FROM guardians WHERE id = $1', [other.id])).toEqual([])
    expect(
      await p.one('SELECT 1 FROM guardians WHERE school_id = $1 AND phone = ANY($2::text[])', [
        A(),
        [payer.phone, other.phone],
      ]),
    ).toEqual([])
    expect(
      await p.one('SELECT 1 FROM consent_events WHERE guardian_id = ANY($1::uuid[])', [target.guardianIds]),
    ).toEqual([])

    // Files: nothing of the student's is left in the store, nor the family's export.
    const filesA = await filesOf(A())
    expect(filesA.filter((k) => k.includes(`/students/${target.studentId}/`))).toEqual([])
    expect(filesA.filter((k) => k.includes('/exports/'))).toEqual([])
    expect(outcome.files).toBeGreaterThanOrEqual(2)

    // What the requester is told: what was deleted, what was kept and why.
    expect(outcome.deleted).toMatchObject({ student_health: 1, guardians: 1, guardians_anonymised: 1 })
    expect(outcome.deleted.student_documents).toBe(before.student_documents)
    expect(outcome.deleted.student_notes).toBe(before.student_notes)
    // The student's history at the school (Prompt 34) is append-only: kept, and said so.
    expect(outcome.kept.map((k) => k.key)).toEqual(['fees', 'results', 'certificates', 'identity', 'audit', 'request'])
    expect(
      (await p.one('SELECT 1 FROM student_lifecycle_events WHERE student_id = $1', [target.studentId])).length,
    ).toBeGreaterThan(0)
    expect(outcome.kept.find((k) => k.key === 'fees')!.why).toMatch(/Financial records are never edited or deleted/)
    expect(outcome.consents.length).toBeGreaterThan(0)

    // Another school, and every other student of this one, is exactly as it was.
    expect(await rowsPerTable(p.h, p.h.b.id)).toEqual(beforeB)
    expect(await filesOf(p.h.b.id)).toEqual(filesB)
    expect(now.students).toBe(beforeA.students)
    expect((await studentRows(bystander.studentId)).student_guardians).toBe(2)
    const [lalConsents] = await p.one<{ n: number }>(
      'SELECT count(*)::int AS n FROM consent_events WHERE student_id = $1',
      [bystander.studentId],
    )
    expect(lalConsents!.n).toBeGreaterThan(0)
  })

  it('leaves a trail: the review and the run in the audit log, the request itself, and the parent’s sign-in removed', async () => {
    const audit = await p.one<{ action: string; actor_type: string; after: Record<string, unknown> }>(
      `SELECT action, actor_type, after FROM audit_log WHERE school_id = $1 AND action LIKE 'privacy.%erase%' OR action = 'privacy.erasure_reviewed'
        ORDER BY occurred_at, id`,
      [A()],
    )
    // Reviewed twice: the plan changed after the first review (the test above), so it went back to the reviewer.
    expect(audit.map((a) => a.action)).toEqual([
      'privacy.erasure_reviewed',
      'privacy.erasure_reviewed',
      'privacy.student_erased',
    ])
    expect(audit[2]!.after).toMatchObject({ ref: request.ref })
    const [row] = await p.one<Record<string, unknown>>(
      `SELECT status, details, guardian_id, student_id, reviewed_by <> executed_by AS two_people, outcome IS NOT NULL AS has_outcome
         FROM data_requests WHERE id = $1`,
      [request.id],
    )
    // The request stays, without the parent's words and without a pointer to the guardian who is gone.
    expect(row).toEqual({
      status: 'completed',
      details: null,
      guardian_id: null,
      student_id: target.studentId,
      two_people: true,
      has_outcome: true,
    })
    // Their other requests (the access request and its export) went with them.
    expect(
      await p.one('SELECT 1 FROM data_requests WHERE school_id = $1 AND id <> $2 AND kind = $3', [
        A(),
        request.id,
        'access',
      ]),
    ).toEqual([])
    // The parent's account was tied to nothing else: it is gone, and the session with it.
    expect(await p.one('SELECT 1 FROM users WHERE phone = $1', [other.phone])).toEqual([])
    expect((await (await p.parent(other.phone)).get('/api/v1/privacy/me')).status).toBe(401)
    // Running it again is refused (the request is closed), as is a second erasure of the same student.
    const principal = await p.as('principal')
    expect(
      (await p.write(principal, 'POST', `/api/v1/privacy/requests/${request.id}/erasure/run`, { confirm: admissionNo }))
        .status,
    ).toBe(409)
  })

  it('a fee record still can’t be deleted by anyone at the school, with or without a purge flag', async () => {
    for (const flag of ['app.ledger_purge', 'app.offboarding_purge']) {
      const refused = await withSchool(p.h.appDb, A(), async ({ tx }) => {
        await tx.execute(sql`SELECT set_config(${flag}, ${A()}, true)`)
        return tx.execute(sql`DELETE FROM ledger_entries`)
      }).catch((e: unknown) => e)
      // app.ledger_purge: restrict_violation from the ledger's delete guard (a live school is not the demo, a sandbox
      // or a draft). app.offboarding_purge: the guard then looks for the school's offboarding record, which the
      // app's role may not even read (insufficient_privilege). Either way, nothing is deleted.
      expect(pgCode(refused), flag).toBe(flag === 'app.ledger_purge' ? '23001' : '42501')
    }
    const refused = await withSchool(p.h.appDb, A(), ({ tx }) => tx.execute(sql`DELETE FROM audit_log`)).catch(
      (e: unknown) => e,
    )
    expect(pgCode(refused)).toBe('42501')
  })

  it('an account that is still tied to something is never removed', async () => {
    const [adminUser] = await p.one<{ user_id: string }>(
      `SELECT user_id FROM user_roles WHERE school_id = $1 AND role = 'admin' LIMIT 1`,
      [A()],
    )
    const { rows } = await p.h.appDb.execute<{ removed: boolean }>(
      sql`SELECT delete_unlinked_account(${adminUser!.user_id}::uuid) AS removed`,
    )
    expect(rows[0]!.removed).toBe(false)
    expect(await p.one('SELECT 1 FROM users WHERE id = $1', [adminUser!.user_id])).toHaveLength(1)
    // A parent with a guardian record (any school) is tied too, even with no role row.
    const [someone] = await p
      .one<{ id: string }>(`INSERT INTO users (id, name, phone) VALUES ($1, 'Still a guardian', $2) RETURNING id`, [
        uuidv7(),
        bystander.father.phone,
      ])
      .catch(async () => p.one<{ id: string }>('SELECT id FROM users WHERE phone = $1', [bystander.father.phone]))
    const again = await p.h.appDb.execute<{ removed: boolean }>(
      sql`SELECT delete_unlinked_account(${someone!.id}::uuid) AS removed`,
    )
    expect(again.rows[0]!.removed).toBe(false)
  })
})

describe('a student nothing kept refers to', { timeout: 60_000 }, () => {
  it('is deleted altogether, class history and hostel stays included', async () => {
    // A student with no fee account and no marks: only a name, a class and a guardian.
    const studentId = uuidv7()
    const guardianId = uuidv7()
    const [enrolment] = await p.one<{ academic_year_id: string; section_id: string }>(
      'SELECT academic_year_id, section_id FROM enrolments WHERE school_id = $1 LIMIT 1',
      [A()],
    )
    await p.h.db.pool.query(
      `INSERT INTO students (id, school_id, admission_no, first_name, last_name, dob, gender, status)
       VALUES ($1, $2, 'AUTH-A-0900', 'Newly', 'Left', '2019-05-05', 'F', 'withdrawn')`,
      [studentId, A()],
    )
    await p.h.db.pool.query(
      `INSERT INTO enrolments (id, school_id, student_id, academic_year_id, section_id, roll_no, status, starts_on, ends_on)
       VALUES ($1, $2, $3, $4, $5, 90, 'withdrawn', '2026-04-01', '2026-06-30')`,
      [uuidv7(), A(), studentId, enrolment!.academic_year_id, enrolment!.section_id],
    )
    await p.h.db.pool.query(
      `INSERT INTO guardians (id, school_id, name, phone) VALUES ($1, $2, 'Parent Left', '+919900112233')`,
      [guardianId, A()],
    )
    await p.h.db.pool.query(
      `INSERT INTO student_guardians (school_id, student_id, guardian_id, relation, is_primary) VALUES ($1, $2, $3, 'mother', true)`,
      [A(), studentId, guardianId],
    )
    // A stay in the hostel that ended when they left (migration 0052): the erasure deletes it, nobody else may.
    const ids = { building: uuidv7(), floor: uuidv7(), room: uuidv7(), bed: uuidv7(), stay: uuidv7() }
    await p.h.db.pool.query(
      `INSERT INTO hostel_buildings (id, school_id, name, gender, position, created_at, updated_at)
       VALUES ($1, $2, 'Erasure House', 'girls', 1, now(), now())`,
      [ids.building, A()],
    )
    await p.h.db.pool.query(
      `INSERT INTO hostel_floors (id, school_id, building_id, name, position) VALUES ($1, $2, $3, 'Ground', 1)`,
      [ids.floor, A(), ids.building],
    )
    await p.h.db.pool.query(
      `INSERT INTO hostel_rooms (id, school_id, floor_id, number, kind) VALUES ($1, $2, $3, '1', 'bedroom')`,
      [ids.room, A(), ids.floor],
    )
    await p.h.db.pool.query(
      `INSERT INTO hostel_beds (id, school_id, room_id, label, position) VALUES ($1, $2, $3, 'A', 0)`,
      [ids.bed, A(), ids.room],
    )
    await p.h.db.pool.query(
      `INSERT INTO hostel_allotments (id, school_id, student_id, bed_id, from_date, to_date, end_reason, created_at)
       VALUES ($1, $2, $3, $4, '2026-04-01', '2026-06-30', 'left_school', now())`,
      [ids.stay, A(), studentId, ids.bed],
    )
    await expect(p.h.db.pool.query('DELETE FROM hostel_allotments WHERE id = $1', [ids.stay])).rejects.toThrow(
      /history/,
    )
    // A night's roll-call mark and the office's correction of it (migration 0053): the erasure deletes them; the roll
    // call itself is the building's and stays.
    const rollcall = uuidv7()
    await p.h.db.pool.query(
      `INSERT INTO hostel_rollcalls (id, school_id, building_id, night, status, submitted_at, created_at, updated_at)
       VALUES ($1, $2, $3, '2026-06-15', 'submitted', now(), now(), now())`,
      [rollcall, A(), ids.building],
    )
    await p.h.db.pool.query(
      `INSERT INTO hostel_rollcall_marks (school_id, rollcall_id, student_id, mark, marked_at)
       VALUES ($1, $2, $3, 'present', now())`,
      [A(), rollcall, studentId],
    )
    await p.h.db.pool.query(
      `INSERT INTO hostel_rollcall_corrections (id, school_id, rollcall_id, student_id, before_mark, after_mark, reason,
                                                corrected_by_name, corrected_at)
       VALUES ($1, $2, $3, $4, 'absent', 'present', 'Was in the sick room', 'Office', now())`,
      [uuidv7(), A(), rollcall, studentId],
    )
    await expect(
      p.h.db.pool.query('DELETE FROM hostel_rollcall_marks WHERE rollcall_id = $1', [rollcall]),
    ).rejects.toThrow(/record of the night/)
    const admin = await p.as('admin')
    const logged = await p.write<PrivacyRequest>(admin, 'POST', '/api/v1/privacy/requests', {
      guardianId,
      kind: 'erasure',
      studentId,
      details: 'Asked at the office.',
    })
    expect(logged.status, JSON.stringify(logged.body)).toBe(201)
    const plan = await admin.get<ErasurePlan>(`/api/v1/privacy/requests/${logged.body.id}/erasure`)
    expect(plan.body.blockers).toEqual([])
    expect(plan.body.kept.map((k) => k.key)).toEqual(['audit', 'request'])
    expect(plan.body.deletes.map((d) => d.key)).toContain('students')
    expect(plan.body.deletes.find((d) => d.key === 'hostel_allotments')?.count).toBe(1)
    expect(plan.body.deletes.find((d) => d.key === 'hostel_rollcall_marks')?.count).toBe(1)
    expect(plan.body.deletes.find((d) => d.key === 'hostel_rollcall_corrections')?.count).toBe(1)
    expect((await p.write(admin, 'POST', `/api/v1/privacy/requests/${logged.body.id}/erasure/review`)).status).toBe(200)
    const run = await p.write<PrivacyRequest>(
      await p.as('principal'),
      'POST',
      `/api/v1/privacy/requests/${logged.body.id}/erasure/run`,
      {
        confirm: 'AUTH-A-0900',
      },
    )
    expect(run.status, JSON.stringify(run.body)).toBe(200)
    expect(run.body).toMatchObject({ status: 'completed', student: null, guardian: null })
    expect(await p.one('SELECT 1 FROM students WHERE id = $1', [studentId])).toEqual([])
    expect(await p.one('SELECT 1 FROM enrolments WHERE student_id = $1', [studentId])).toEqual([])
    expect(await p.one('SELECT 1 FROM hostel_allotments WHERE student_id = $1', [studentId])).toEqual([])
    expect(await p.one('SELECT 1 FROM hostel_rollcall_marks WHERE student_id = $1', [studentId])).toEqual([])
    expect(await p.one('SELECT 1 FROM hostel_rollcall_corrections WHERE student_id = $1', [studentId])).toEqual([])
    expect(await p.one('SELECT 1 FROM hostel_rollcalls WHERE id = $1', [rollcall])).toHaveLength(1)
    // The bed stays (it is the school's layout).
    expect(await p.one('SELECT 1 FROM hostel_beds WHERE id = $1', [ids.bed])).toHaveLength(1)
    expect(await p.one('SELECT 1 FROM guardians WHERE id = $1', [guardianId])).toEqual([])
  })
})

describe('the retention schedule erases students who left long enough ago', { timeout: 60_000 }, () => {
  it('only once the school sets a period; a dry run changes nothing; the job keeps fee and exam records', async () => {
    const admin = await p.as('admin')
    // Two former students: one whose last class ended two years ago, one last month. And the Lal child, still enrolled.
    const [enrolment] = await p.one<{ academic_year_id: string; section_id: string }>(
      'SELECT academic_year_id, section_id FROM enrolments WHERE school_id = $1 LIMIT 1',
      [A()],
    )
    const former = async (admission: string, endsOn: string) => {
      const id = uuidv7()
      await p.h.db.pool.query(
        `INSERT INTO students (id, school_id, admission_no, first_name, dob, gender, status)
         VALUES ($1, $2, $3, 'Former', '2015-05-05', 'M', 'graduated')`,
        [id, A(), admission],
      )
      await p.h.db.pool.query(
        `INSERT INTO enrolments (id, school_id, student_id, academic_year_id, section_id, roll_no, status, starts_on, ends_on)
         VALUES ($1, $2, $3, $4, $5, $7, 'completed', '2022-06-01', $6)`,
        [
          uuidv7(),
          A(),
          id,
          enrolment!.academic_year_id,
          enrolment!.section_id,
          endsOn,
          admission.endsWith('1') ? 91 : 92,
        ],
      )
      await p.h.db.pool.query(`INSERT INTO student_health (school_id, student_id, blood_group) VALUES ($1, $2, 'O+')`, [
        A(),
        id,
      ])
      return id
    }
    const { db, files, clock, log } = p.h.runtime.deps
    // Without a period, the job erases nobody, however long ago they left.
    const long = await former('AUTH-A-0901', '2023-04-30')
    const recent = await former('AUTH-A-0902', '2026-09-15')
    await runRetentionJob({ db, files, clock, log })
    expect(
      await p.one('SELECT 1 FROM student_health WHERE student_id = ANY($1::uuid[])', [[long, recent]]),
    ).toHaveLength(2)

    const saved = await p.write(admin, 'PUT', '/api/v1/privacy/retention', {
      rules: [{ category: 'former_students', months: 24 }],
    })
    expect(saved.status, JSON.stringify(saved.body)).toBe(200)
    const preview = await admin.get<RetentionRunResult>('/api/v1/privacy/retention/preview')
    const row = preview.body.categories.find((c) => c.category === 'former_students')!
    expect(row).toMatchObject({ months: 24, items: 1 })
    expect(row.records).toBeGreaterThan(0)
    expect(await p.one('SELECT 1 FROM student_health WHERE student_id = $1', [long])).toHaveLength(1)

    // A period that erases students takes two people, like a single erasure: until a second leader confirms it the
    // dry run says so and the job leaves the category alone.
    expect(row.awaitingSecond).toBe(true)
    await runRetentionJob({ db, files, clock, log })
    expect(await p.one('SELECT 1 FROM student_health WHERE student_id = $1', [long])).toHaveLength(1)
    const confirm = (who: Browser, months: number) =>
      p.write<RetentionSchedule>(who, 'POST', '/api/v1/privacy/retention/confirm', {
        category: 'former_students',
        months,
      })
    expect((await confirm(admin, 24)).status).toBe(403)
    const principal = await p.as('principal')
    expect((await confirm(await p.as('teacher'), 24)).status).toBe(403)
    expect((await confirm(principal, 12)).status).toBe(409) // not the period on record
    expect(
      (await p.write(principal, 'POST', '/api/v1/privacy/retention/confirm', { category: 'notifications', months: 6 }))
        .status,
    ).toBe(409)
    const confirmed = await confirm(principal, 24)
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200)
    expect(confirmed.body.rules.find((r) => r.category === 'former_students')).toMatchObject({
      awaitingSecond: false,
      confirmedByName: expect.any(String),
    })
    // Changing the period needs a new confirmation; changing it back does too.
    await p.write(admin, 'PUT', '/api/v1/privacy/retention', { rules: [{ category: 'former_students', months: 36 }] })
    const again = await p.write<RetentionSchedule>(admin, 'PUT', '/api/v1/privacy/retention', {
      rules: [{ category: 'former_students', months: 24 }],
    })
    expect(again.body.rules.find((r) => r.category === 'former_students')!.awaitingSecond).toBe(true)
    // The database holds the two-person rule too.
    const forged = await p.h.db.pool
      .query(
        `UPDATE retention_rules SET confirmed_by = updated_by, confirmed_by_name = 'x', confirmed_at = now()
          WHERE school_id = $1 AND category = 'former_students'`,
        [A()],
      )
      .catch((e: unknown) => e)
    expect(pgCode(forged)).toBe('23514')
    expect((await confirm(principal, 24)).status).toBe(200)

    const ledger = (await rowsPerTable(p.h, A())).ledger_entries
    await runRetentionJob({ db, files, clock, log })
    expect(await p.one('SELECT 1 FROM student_health WHERE student_id = $1', [long])).toEqual([])
    // Nothing kept referred to that student: the row itself is gone.
    expect(await p.one('SELECT 1 FROM students WHERE id = $1', [long])).toEqual([])
    // The one who left recently, and the enrolled child, are untouched; so is every fee record.
    expect(await p.one('SELECT 1 FROM student_health WHERE student_id = $1', [recent])).toHaveLength(1)
    expect((await studentRows(bystander.studentId)).student_guardians).toBe(2)
    expect((await rowsPerTable(p.h, A())).ledger_entries).toBe(ledger)
    const audit = await p.one<{ actor_type: string; entity_id: string }>(
      `SELECT actor_type, entity_id FROM audit_log WHERE school_id = $1 AND action = 'privacy.student_erased' AND actor_type = 'system'`,
      [A()],
    )
    expect(audit).toEqual([{ actor_type: 'system', entity_id: long }])
  })
})
