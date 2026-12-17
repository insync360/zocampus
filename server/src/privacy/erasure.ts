// Erasing a student's data (Prompt 35, to the main session's brief). A reviewed, two-step action by the school's
// leaders, never self-service; the nightly retention job runs the same code for students who left long enough ago
// (when the school set a period).
//
// WHAT GOES: everything ZoCampus holds about the student that the PRD does not make permanent. The health record,
// documents and their files, attendance marks, leave requests, homework ticks, messages and queries, PTM bookings,
// hostel stays and roll-call marks, remarks, last year's imported marks, marks still being entered, consent answers,
// earlier privacy requests and exports, the import spreadsheets the student came in on, and the links to guardians. A
// guardian with no other child here goes too, with their sign-in.
//
// WHAT STAYS, and why (shared/privacy.ts ERASURE_KEPT): fee records, exam results on submitted papers and published
// report cards, the audit log. ZoCampus can't delete these at a real school at all: database triggers refuse, and
// this code never asks them to (it sets no purge flag). Because those records refer to the student, a shell of the
// student row stays too: name, admission number, date of birth, gender and class history, with the house and APAAR id
// cleared and erased_at set. A guardian named as the payer on a fee receipt stays as a shell with the name, phone and
// email replaced.
//
// Everything runs inside the caller's SchoolScope, so it can only ever reach the session's own school.
import { sql } from 'drizzle-orm'
import { ERASURE_KEPT, type ErasureOutcome, type ErasurePlan } from '@shared/privacy'
import { parentAccountCount, removeParentAccess } from '../auth/erase-account'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { schoolPrefix, type FileStore } from '../storage/files'
import { consentHistory } from './consents'

/** What an erased guardian's shell holds instead of the person's details. +999 is not a country code. */
export const ERASED_GUARDIAN = { name: 'Erased guardian', phone: '+99900000000' } as const

const ACTIVE_IMPORT = ['uploading', 'inspecting', 'validating', 'committing']

type StudentRow = {
  id: string
  first_name: string
  last_name: string | null
  admission_no: string
  status: string
  erased_at: Date | string | null
}

async function studentRow({ tx }: SchoolScope, id: string, lock: boolean): Promise<StudentRow | null> {
  const { rows } = await tx.execute<StudentRow>(sql`
    SELECT id, first_name, last_name, admission_no, status, erased_at FROM students
     WHERE id = ${id}::uuid ${lock ? sql`FOR UPDATE` : sql``}`)
  return rows[0] ?? null
}

/** The deletes, in the order they run. `count` is the plan's number; `run` deletes and returns how many went. */
function steps(studentId: string) {
  const s = sql`${studentId}::uuid`
  return [
    { key: 'student_health', label: 'Health record', where: sql`student_health WHERE student_id = ${s}` },
    { key: 'student_notes', label: 'Office notes and remarks', where: sql`student_notes WHERE student_id = ${s}` },
    { key: 'student_documents', label: 'Documents', where: sql`student_documents WHERE student_id = ${s}` },
    {
      // A closed (archived) year is read-only (0033): its marks stay, and are counted as kept.
      key: 'attendance_marks',
      label: 'Attendance marks',
      where: sql`attendance_marks WHERE student_id = ${s} AND register_id NOT IN (SELECT r.id FROM attendance_registers r JOIN sections c ON c.school_id = r.school_id AND c.id = r.section_id JOIN academic_years y ON y.school_id = c.school_id AND y.id = c.academic_year_id WHERE y.archived_at IS NOT NULL)`,
    },
    {
      key: 'student_leave_requests',
      label: 'Leave requests',
      where: sql`student_leave_requests WHERE student_id = ${s}`,
    },
    { key: 'homework_reads', label: 'Homework opened', where: sql`homework_reads WHERE student_id = ${s}` },
    { key: 'homework_done', label: 'Homework ticked done', where: sql`homework_done WHERE student_id = ${s}` },
    {
      key: 'thread_messages',
      label: 'Messages with teachers',
      where: sql`thread_messages WHERE thread_id IN (SELECT id FROM message_threads WHERE student_id = ${s})`,
    },
    { key: 'message_threads', label: 'Conversations', where: sql`message_threads WHERE student_id = ${s}` },
    {
      key: 'query_messages',
      label: 'Query messages',
      where: sql`query_messages WHERE query_id IN (SELECT id FROM parent_queries WHERE student_id = ${s})`,
    },
    { key: 'parent_queries', label: 'Queries', where: sql`parent_queries WHERE student_id = ${s}` },
    { key: 'ptm_bookings', label: 'PTM bookings', where: sql`ptm_bookings WHERE student_id = ${s}` },
    {
      key: 'report_card_notes',
      label: 'Report card remarks',
      where: sql`report_card_notes WHERE student_id = ${s} AND exam_id NOT IN (SELECT x.id FROM exams x JOIN academic_years y ON y.school_id = x.school_id AND y.id = x.academic_year_id WHERE y.archived_at IS NOT NULL)`,
    },
    { key: 'past_marks', label: 'Last year’s imported marks', where: sql`past_marks WHERE student_id = ${s}` },
    {
      // Marks on a paper still being entered are working data; a submitted paper's marks are results (kept).
      key: 'marks',
      label: 'Marks still being entered',
      where: sql`marks WHERE student_id = ${s} AND paper_id IN (
        SELECT p.id FROM exam_papers p JOIN exams x ON x.school_id = p.school_id AND x.id = p.exam_id
         WHERE p.status = 'draft' AND x.status = 'marks_entry'
           AND x.academic_year_id NOT IN (SELECT y.id FROM academic_years y WHERE y.archived_at IS NOT NULL))`,
    },
    { key: 'consent_events', label: 'Consent answers', where: sql`consent_events WHERE student_id = ${s}` },
    {
      // Bell items about the student in a guardian's list (an absence alert names the child).
      key: 'notifications',
      label: 'Notifications about the student',
      where: sql`notifications WHERE params ->> 'studentId' = ${studentId} OR position(${studentId} in link) > 0`,
    },
    {
      // Hostel stays (migration 0052): history to the school, but the student's own; deleted only by an erasure,
      // which names the student for its transaction (app.erase_student) before it deletes. A stay the hostel fee was
      // charged for is named by that ledger entry, a fee record, and stays with it.
      key: 'hostel_allotments',
      label: 'Hostel beds and stays',
      where: sql`hostel_allotments WHERE student_id = ${s} AND NOT EXISTS (
        SELECT 1 FROM ledger_entries l
         WHERE l.school_id = hostel_allotments.school_id AND l.hostel_allotment_id = hostel_allotments.id)`,
    },
    {
      // The hostel night roll call (migration 0053): the student's marks and the admin's corrections of them. The
      // roll call itself is the building's and stays. Deleted only by an erasure naming the student (as above).
      key: 'hostel_rollcall_corrections',
      label: 'Hostel roll-call corrections',
      where: sql`hostel_rollcall_corrections WHERE student_id = ${s}`,
    },
    {
      key: 'hostel_rollcall_marks',
      label: 'Hostel roll-call marks',
      where: sql`hostel_rollcall_marks WHERE student_id = ${s}`,
    },
    { key: 'student_guardians', label: 'Links to guardians', where: sql`student_guardians WHERE student_id = ${s}` },
  ] as const
}

/** Counts of what is kept for the student. */
async function keptCounts({ tx }: SchoolScope, studentId: string) {
  const { rows } = await tx.execute<{
    fees: number
    results: number
    routes: number
    enrolments: number
    archived: number
    lifecycle: number
  }>(sql`
    SELECT (SELECT count(*) FROM fee_accounts a WHERE a.student_id = ${studentId}::uuid)::int
           + (SELECT count(*) FROM ledger_entries l JOIN fee_accounts a ON a.school_id = l.school_id AND a.id = l.account_id
               WHERE a.student_id = ${studentId}::uuid)::int
           + (SELECT count(*) FROM fee_payments p JOIN fee_accounts a ON a.school_id = p.school_id AND a.id = p.account_id
               WHERE a.student_id = ${studentId}::uuid)::int AS fees,
           (SELECT count(*) FROM marks m WHERE m.student_id = ${studentId}::uuid AND NOT (m.paper_id IN (
              SELECT p.id FROM exam_papers p JOIN exams x ON x.school_id = p.school_id AND x.id = p.exam_id
               WHERE p.status = 'draft' AND x.status = 'marks_entry')))::int
           + (SELECT count(*) FROM mark_moderations mm WHERE mm.student_id = ${studentId}::uuid)::int
           + (SELECT count(*) FROM report_cards rc WHERE rc.student_id = ${studentId}::uuid)::int AS results,
           (SELECT count(*) FROM student_routes sr WHERE sr.student_id = ${studentId}::uuid)::int AS routes,
           (SELECT count(*) FROM enrolments e WHERE e.student_id = ${studentId}::uuid)::int AS enrolments,
           -- What a closed year holds of the student: read-only (0033), so kept.
           (SELECT count(*) FROM attendance_marks m WHERE m.student_id = ${studentId}::uuid AND NOT (m.register_id NOT IN (SELECT r.id FROM attendance_registers r JOIN sections c ON c.school_id = r.school_id AND c.id = r.section_id JOIN academic_years y ON y.school_id = c.school_id AND y.id = c.academic_year_id WHERE y.archived_at IS NOT NULL)))::int
           + (SELECT count(*) FROM report_card_notes n WHERE n.student_id = ${studentId}::uuid AND NOT (n.exam_id NOT IN (SELECT x.id FROM exams x JOIN academic_years y ON y.school_id = x.school_id AND y.id = x.academic_year_id WHERE y.archived_at IS NOT NULL)))::int
           + (SELECT count(*) FROM enrolments e JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id
               WHERE e.student_id = ${studentId}::uuid AND y.archived_at IS NOT NULL)::int AS archived,
           -- The lifecycle history and the certificates issued: append-only (0033), so kept.
           (SELECT count(*) FROM student_lifecycle_events l WHERE l.student_id = ${studentId}::uuid)::int
           + (SELECT count(*) FROM student_certificates c WHERE c.student_id = ${studentId}::uuid)::int AS lifecycle`)
  return rows[0] ?? { fees: 0, results: 0, routes: 0, enrolments: 0, archived: 0, lifecycle: 0 }
}

interface GuardianFate {
  id: string
  name: string
  phone: string
  action: 'delete' | 'anonymise' | 'keep'
  why: string
}

/** What happens to each guardian linked to the student. */
async function guardianFates({ tx }: SchoolScope, studentId: string): Promise<GuardianFate[]> {
  const { rows } = await tx.execute<{ id: string; name: string; phone: string; others: number; payer: boolean }>(sql`
    SELECT g.id, g.name, g.phone,
           (SELECT count(*) FROM student_guardians o
             WHERE o.school_id = g.school_id AND o.guardian_id = g.id AND o.student_id <> ${studentId}::uuid)::int
             AS others,
           (EXISTS (SELECT 1 FROM fee_payments p WHERE p.school_id = g.school_id AND p.payer_guardian_id = g.id)
            OR EXISTS (SELECT 1 FROM gateway_orders o WHERE o.school_id = g.school_id AND o.payer_guardian_id = g.id))
             AS payer
      FROM guardians g
      JOIN student_guardians sg ON sg.school_id = g.school_id AND sg.guardian_id = g.id
     WHERE sg.student_id = ${studentId}::uuid AND g.erased_at IS NULL
     ORDER BY g.name, g.id`)
  return rows.map((g) =>
    g.others > 0
      ? { id: g.id, name: g.name, phone: g.phone, action: 'keep', why: 'Has another child at the school.' }
      : g.payer
        ? {
            id: g.id,
            name: g.name,
            phone: g.phone,
            action: 'anonymise',
            why: 'Named as the payer on a fee payment, which is kept. On the guardian record the name, phone and email are replaced; the receipts themselves keep the payer’s name as written.',
          }
        : { id: g.id, name: g.name, phone: g.phone, action: 'delete', why: 'Has no other child at the school.' },
  )
}

/** The import batches (finished ones) that have a staged row for the student or one of these guardians. */
async function importBatchesOf({ tx }: SchoolScope, entityIds: readonly string[]) {
  const { rows } = await tx.execute<{ id: string; file_key: string }>(sql`
    SELECT DISTINCT b.id, b.file_key
      FROM import_batches b
     WHERE b.status <> ALL(${sql.param(ACTIVE_IMPORT)}::text[])
       AND (EXISTS (SELECT 1 FROM import_records r
                     WHERE r.school_id = b.school_id AND r.batch_id = b.id
                       AND (r.entity_id = ANY(${sql.param([...entityIds])}::uuid[])
                            OR r.related_id = ANY(${sql.param([...entityIds])}::uuid[])))
            OR EXISTS (SELECT 1 FROM import_rows w
                        WHERE w.school_id = b.school_id AND w.batch_id = b.id
                          AND w.match_id = ANY(${sql.param([...entityIds])}::uuid[])))`)
  return rows
}

export interface ErasurePreparation {
  plan: ErasurePlan
  /** Files to remove before the rows go: every upload under the student's folder, exports, forms, import sheets. */
  fileKeys: string[]
}

/**
 * What an erasure of this student would delete and keep, with counts, and the files it would remove. Read-only.
 * `requestId`: the erasure request being worked (it is kept; other requests about the student go).
 */
export async function prepareErasure(
  scope: SchoolScope,
  files: FileStore,
  studentId: string,
  requestId: string | null,
): Promise<ErasurePreparation> {
  const { tx, schoolId } = scope
  const student = await studentRow(scope, studentId, false)
  if (!student) throw new AppError('not_found', 'No such student.')
  const blockers: string[] = []
  if (student.erased_at !== null) blockers.push('This student’s data has already been erased.')
  if (student.status === 'active') {
    blockers.push(
      'This student is still enrolled. The school uses these records while the student is here: withdraw the student first, then run the erasure.',
    )
  }
  const { rows: importing } = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM import_batches WHERE status = ANY(${sql.param(ACTIVE_IMPORT)}::text[])`)
  if ((importing[0]?.n ?? 0) > 0) blockers.push('An import is running. Try again when it has finished.')

  const deletes: ErasurePlan['deletes'] = []
  for (const step of steps(studentId)) {
    const { rows } = await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM ${step.where}`)
    deletes.push({ key: step.key, label: step.label, count: rows[0]?.n ?? 0 })
  }
  const fates = await guardianFates(scope, studentId)
  const going = fates.filter((g) => g.action !== 'keep')
  const goingIds = going.map((g) => g.id)
  // A family export of any guardian of the student holds the student's data, whoever stays.
  const linkedIds = fates.map((g) => g.id)

  const { rows: other } = await tx.execute<{ requests: number; exports: number; guardian_consents: number }>(sql`
    SELECT (SELECT count(*) FROM data_requests r
             WHERE (r.student_id = ${studentId}::uuid OR r.guardian_id = ANY(${sql.param(goingIds)}::uuid[]))
               AND r.id IS DISTINCT FROM ${requestId}::uuid)::int AS requests,
           (SELECT count(*) FROM privacy_exports e
             WHERE e.student_id = ${studentId}::uuid OR e.guardian_id = ANY(${sql.param(linkedIds)}::uuid[]))::int
             AS exports,
           (SELECT count(*) FROM consent_events c
             WHERE c.student_id IS NULL AND c.guardian_id = ANY(${sql.param(goingIds)}::uuid[]))::int
             AS guardian_consents`)
  deletes.push({ key: 'data_requests', label: 'Earlier privacy requests', count: other[0]?.requests ?? 0 })
  deletes.push({ key: 'privacy_exports', label: 'Data exports', count: other[0]?.exports ?? 0 })
  if (going.length) {
    deletes.push({
      key: 'guardian_consents',
      label: 'The guardians’ own consent answers',
      count: other[0]?.guardian_consents ?? 0,
    })
    deletes.push({
      key: 'parent_accounts',
      label: 'Parent sign-ins',
      count: await parentAccountCount(scope, [...new Set(going.map((g) => g.phone))]),
    })
  }
  const batches = await importBatchesOf(scope, [studentId, ...goingIds])
  deletes.push({ key: 'import_files', label: 'Import spreadsheets the student was in', count: batches.length })

  // Files: every upload under the student's folder (a replaced document's old file too), then the rest by key.
  const fileKeys: string[] = []
  for await (const object of files.list(`${schoolPrefix(schoolId)}students/${studentId}/`)) fileKeys.push(object.key)
  const { rows: exportParts } = await tx.execute<{ parts: { key: string }[] }>(sql`
    SELECT parts FROM privacy_exports
     WHERE student_id = ${studentId}::uuid OR guardian_id = ANY(${sql.param(linkedIds)}::uuid[])`)
  for (const row of exportParts) for (const part of row.parts) fileKeys.push(part.key)
  // A paper form goes once no other answer rests on it (one form can cover two children).
  const { rows: forms } = await tx.execute<{ form_key: string }>(sql`
    SELECT DISTINCT c.form_key FROM consent_events c
     WHERE c.form_key IS NOT NULL
       AND (c.student_id = ${studentId}::uuid
            OR (c.student_id IS NULL AND c.guardian_id = ANY(${sql.param(goingIds)}::uuid[])))
       AND NOT EXISTS (
         SELECT 1 FROM consent_events o
          WHERE o.school_id = c.school_id AND o.form_key = c.form_key
            AND NOT (o.student_id = ${studentId}::uuid
                     OR (o.student_id IS NULL AND o.guardian_id = ANY(${sql.param(goingIds)}::uuid[]))))`)
  for (const form of forms) fileKeys.push(form.form_key)
  for (const batch of batches) fileKeys.push(batch.file_key)
  deletes.push({ key: 'files', label: 'Stored files', count: new Set(fileKeys).size })

  const counts = await keptCounts(scope, studentId)
  const { rows: audits } = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM audit_log WHERE entity_id = ${studentId}::uuid`)
  const keptCount: Record<string, number> = {
    fees: counts.fees + counts.routes,
    results: counts.results,
    identity: 1 + counts.enrolments,
    certificates: counts.lifecycle,
    archived: counts.archived,
    audit: audits[0]?.n ?? 0,
    request: requestId ? 1 : 0,
  }
  const nothingRefers = counts.fees + counts.routes + counts.results + counts.archived + counts.lifecycle === 0
  // The audit log is kept whether or not an entry names the student (its count is of the entries that do).
  const kept: ErasurePlan['kept'] = ERASURE_KEPT.filter(
    (k) => (k.key === 'audit' || keptCount[k.key]! > 0) && !(k.key === 'identity' && nothingRefers),
  ).map((k) => ({ key: k.key, label: k.label, what: k.what, why: k.why, count: keptCount[k.key]! }))
  if (nothingRefers) {
    deletes.push({ key: 'students', label: 'The student record and class history', count: 1 + counts.enrolments })
  }
  return {
    plan: {
      student: {
        id: student.id,
        name: [student.first_name, student.last_name].filter(Boolean).join(' '),
        admissionNo: student.admission_no,
        status: student.status,
      },
      blockers,
      deletes: deletes.filter((d) => d.count > 0),
      kept,
      guardians: fates.map(({ id, name, action, why }) => ({ id, name, action, why })),
    },
    fileKeys: [...new Set(fileKeys)],
  }
}

/** Removes the files an erasure listed. Before the rows: a deleted record never leaves a file behind it. */
export async function deleteErasureFiles(files: FileStore, keys: readonly string[]): Promise<number> {
  let removed = 0
  for (const key of keys) if (await files.delete(key)) removed++
  return removed
}

/**
 * Deletes the student's rows (the files are already gone) and returns what was deleted and kept. The caller holds the
 * request (if any) and writes the audit entry in the same transaction. Refuses while a blocker stands.
 */
export async function eraseStudentRows(
  scope: SchoolScope,
  files: FileStore,
  studentId: string,
  options: {
    /** The erasure request being run and who runs it (null: the retention job). */
    request: { id: string; by: { userId: string; name: string } } | null
    now: Date
    filesRemoved: number
  },
): Promise<ErasureOutcome> {
  const { tx } = scope
  const locked = await studentRow(scope, studentId, true)
  if (!locked) throw new AppError('not_found', 'No such student.')
  const requestId = options.request?.id ?? null
  const { plan } = await prepareErasure(scope, files, studentId, requestId)
  if (plan.blockers.length) {
    throw new AppError('conflict', plan.blockers[0]!, {
      details: plan.blockers.map((message) => ({ path: 'student', message, code: 'custom' })),
    })
  }
  const fates = await guardianFates(scope, studentId)
  const going = fates.filter((g) => g.action !== 'keep')
  const goingIds = going.map((g) => g.id)
  const linkedIds = fates.map((g) => g.id)
  const history = await consentHistory(scope, { studentIds: [studentId], guardianIds: goingIds })
  const deleted: Record<string, number> = {}
  const remove = async (key: string, where: ReturnType<typeof sql>) => {
    const result = await tx.execute(sql`DELETE FROM ${where}`)
    deleted[key] = (deleted[key] ?? 0) + (result.rowCount ?? 0)
  }

  if (options.request) {
    // The request being run is stamped first (who ran it and when; the outcome is filled in by the caller at the
    // end), so it may lose its pointers to the rows that go. It stays, without the parent's own words.
    await tx.execute(sql`
      UPDATE data_requests
         SET status = 'completed', closed_at = ${options.now.toISOString()}::timestamptz,
             executed_by = ${options.request.by.userId}::uuid, executed_by_name = ${options.request.by.name},
             executed_at = ${options.now.toISOString()}::timestamptz, outcome = '{}'::jsonb,
             handled_by = ${options.request.by.userId}::uuid, handled_by_name = ${options.request.by.name},
             export_id = NULL, details = NULL,
             guardian_id = CASE WHEN guardian_id = ANY(${sql.param(goingIds)}::uuid[]) THEN NULL ELSE guardian_id END
       WHERE id = ${options.request.id}::uuid`)
  }
  // Requests name their export: other requests about the student or by a guardian who is going, then the exports
  // (a guardian who stays keeps their requests, without the export that held this student).
  await remove(
    'data_requests',
    sql`data_requests WHERE (student_id = ${studentId}::uuid OR guardian_id = ANY(${sql.param(goingIds)}::uuid[]))
          AND id IS DISTINCT FROM ${requestId}::uuid`,
  )
  await tx.execute(sql`
    UPDATE data_requests SET export_id = NULL
     WHERE export_id IN (SELECT id FROM privacy_exports
                          WHERE student_id = ${studentId}::uuid OR guardian_id = ANY(${sql.param(linkedIds)}::uuid[]))`)
  await remove(
    'privacy_exports',
    sql`privacy_exports WHERE student_id = ${studentId}::uuid OR guardian_id = ANY(${sql.param(linkedIds)}::uuid[])`,
  )
  // The staged rows of the imports the student (or a guardian who is going) came in on; the spreadsheets themselves
  // were removed with the files.
  const ids = sql.param([studentId, ...goingIds])
  await remove(
    'import_rows',
    sql`import_rows w WHERE w.match_id = ANY(${ids}::uuid[]) OR EXISTS (
          SELECT 1 FROM import_records r
           WHERE r.school_id = w.school_id AND r.batch_id = w.batch_id AND r.row_no = w.row_no
             AND (r.entity_id = ANY(${ids}::uuid[]) OR r.related_id = ANY(${ids}::uuid[])))`,
  )
  await remove(
    'import_records',
    sql`import_records WHERE entity_id = ANY(${ids}::uuid[]) OR related_id = ANY(${ids}::uuid[])`,
  )
  // Hostel stays are deleted only for the student this transaction names (0052's guard; a student who has left).
  await tx.execute(sql`SELECT set_config('app.erase_student', ${studentId}, true)`)
  for (const step of steps(studentId)) await remove(step.key, step.where)

  // Guardians with no other child here.
  if (goingIds.length) {
    const g = sql.param(goingIds)
    await remove('guardian_consents', sql`consent_events WHERE guardian_id = ANY(${g}::uuid[])`)
    await remove('circular_recipients', sql`circular_recipients WHERE guardian_id = ANY(${g}::uuid[])`)
    await remove('homework_reads', sql`homework_reads WHERE guardian_id = ANY(${g}::uuid[])`)
    await remove('homework_done', sql`homework_done WHERE guardian_id = ANY(${g}::uuid[])`)
    await tx.execute(sql`
      UPDATE student_leave_requests SET applied_by_guardian_id = NULL WHERE applied_by_guardian_id = ANY(${g}::uuid[])`)
    const shells = going.filter((x) => x.action === 'anonymise').map((x) => x.id)
    const gone = going.filter((x) => x.action === 'delete').map((x) => x.id)
    if (shells.length) {
      await tx.execute(sql`
        UPDATE guardians
           SET name = ${ERASED_GUARDIAN.name}, phone = ${ERASED_GUARDIAN.phone}, email = NULL, has_whatsapp = false,
               language = 'en', erased_at = ${options.now.toISOString()}::timestamptz
         WHERE id = ANY(${sql.param(shells)}::uuid[])`)
      deleted.guardians_anonymised = shells.length
    }
    if (gone.length) await remove('guardians', sql`guardians WHERE id = ANY(${sql.param(gone)}::uuid[])`)
    // Their sign-in here, once no guardian record carries the phone any more.
    const access = await removeParentAccess(scope, [...new Set(going.map((x) => x.phone))])
    deleted.parent_accounts = access.access
  }

  // The student: gone altogether when nothing kept refers to them, else the shell.
  const counts = await keptCounts(scope, studentId)
  const refers = counts.fees + counts.routes + counts.results + counts.archived + counts.lifecycle > 0
  if (refers) {
    await tx.execute(sql`
      UPDATE students SET house = NULL, apaar_id = NULL, erased_at = ${options.now.toISOString()}::timestamptz
       WHERE id = ${studentId}::uuid`)
  } else {
    if (requestId) await tx.execute(sql`UPDATE data_requests SET student_id = NULL WHERE id = ${requestId}::uuid`)
    await remove('enrolments', sql`enrolments WHERE student_id = ${studentId}::uuid`)
    await remove('students', sql`students WHERE id = ${studentId}::uuid`)
  }

  return {
    deleted: Object.fromEntries(Object.entries(deleted).filter(([, n]) => n > 0)),
    files: options.filesRemoved,
    kept: plan.kept.map(({ key, label, why, count }) => ({ key, label, why, count })),
    guardians: fates.map(({ action, why }) => ({ action, why })),
    consents: history.map((h) => ({
      purpose: h.purpose,
      decision: h.decision,
      on: h.decidedAt.slice(0, 10),
      method: h.method,
    })),
  }
}
