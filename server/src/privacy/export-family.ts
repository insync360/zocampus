// The family export (Prompt 35; PRD CMP-2, CMP-3): everything ZoCampus holds about a guardian and their children, as
// CSV files and the children's documents, for the guardian to keep (a request to see their data).
//
// WHAT IS IN IT is decided here, one query per file, and nowhere else. The rule: the family's own data, and nothing that
// is someone else's.
//   - Only the students given (a guardian's own children; the route checked that) and only the guardian rows of the
//     person who asked. Another guardian of the same child appears by name and relation only: their phone and email
//     are theirs. Queries and PTM bookings are the asking guardian's own; of a child's conversation with a teacher,
//     the teacher's messages and the asking guardian's own, never what the other parent wrote.
//   - No other student, no class list, no rank against classmates beyond what the published report card already says.
//   - Staff appear only as the school shows them to parents (a teacher's name on a message or a leave decision): no
//     phone, email, pay or staff record.
//   - Never the school's internal notes: office notes and incidents (student_notes), the moderation trail of marks, a
//     concession's or refund's internal reason, the audit log. Unpublished marks are left out, as they are in the app.
// A file with no rows is still written, with its header, so the reader can see it was looked for.
//
// The same builder makes a single student's export for the school (studentId without a guardian): the guardian-only
// files are then empty, so it stays safe to hand to the family.
import { sql, type SQL } from 'drizzle-orm'
import { csvRow } from '@shared/fee-reports'
import { parentAccountsByPhone } from '../auth/push-recipients'
import type { SchoolScope } from '../db/school-scope'
import type { FileStore } from '../storage/files'
import { childrenOfGuardians, guardianPerson } from './consents'
import type { PartedZip } from './zip'

const BOM = '﻿'
/** A document larger than this is listed but not copied in (uploads are capped at 10 MB, so none should be). */
const MAX_DOCUMENT_BYTES = 12 * 1024 * 1024

type Cell = string | number | null
type Row = Record<string, unknown>

const cell = (value: unknown): Cell => {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'number') return value
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

/** A CSV file from rows: the header is the given columns, in order. */
export function csvFile(columns: readonly string[], rows: readonly Row[]): string {
  return BOM + csvRow(columns) + rows.map((r) => csvRow(columns.map((c) => cell(r[c])))).join('')
}

export interface FamilyExportInput {
  run: <T>(fn: (scope: SchoolScope) => Promise<T>) => Promise<T>
  files: FileStore
  zip: PartedZip
  now: Date
  /** The guardian who asked (family); null for a single student's export. */
  guardianId: string | null
  /** One student (student scope); null: every child of the guardian. */
  studentId: string | null
}

const README = (generatedAt: string, forGuardian: boolean) => `ZoCampus data export
Prepared: ${generatedAt}

This archive holds the information ZoCampus keeps about ${forGuardian ? 'you and your children' : 'this student'} at this school.

Each .csv file is a table (open it in a spreadsheet, or read it with any program). The first line names the columns.
Text that a spreadsheet could read as a formula (it starts with = + - or @, for example a phone number written
+91...) has an apostrophe (') in front, so it stays text. Amounts ending in _paise are in paise (100 paise = 1 rupee).
Times are in UTC; dates are Indian dates.

The documents folder holds the files the school keeps for each child.

Not included, because it is not your data or is the school's own working record: other students and families, staff
records, the school's internal notes, and marks that have not been published. Another guardian of the same child is
listed by name only; their messages and contact details are theirs to ask for.
`

/** Builds the archive. Returns the row count per file, and the number of documents. */
export async function buildFamilyExport(input: FamilyExportInput): Promise<Record<string, number>> {
  const { run, files, zip, now } = input
  const contents: Record<string, number> = {}

  // Who it is about, read once: the asking person's guardian rows and the students covered.
  const subject = await run(async (scope) => {
    const mine = input.guardianId ? await guardianPerson(scope, input.guardianId) : []
    const links = input.guardianId
      ? await childrenOfGuardians(
          scope,
          mine.map((g) => g.id),
        )
      : []
    const studentIds = input.studentId
      ? input.guardianId
        ? links.filter((l) => l.studentId === input.studentId).map((l) => l.studentId)
        : [input.studentId]
      : links.map((l) => l.studentId)
    const accounts = mine.length ? await parentAccountsByPhone(scope, [...new Set(mine.map((g) => g.phone))]) : []
    return { guardianIds: mine.map((g) => g.id), studentIds, userIds: accounts.map((a) => a.userId) }
  })
  const students = sql.param(subject.studentIds)
  const guardians = sql.param(subject.guardianIds)
  const users = sql.param(subject.userIds)

  const file = async (name: string, columns: readonly string[], query: SQL) => {
    const rows = await run(async ({ tx }) => (await tx.execute<Row>(query)).rows)
    await zip.add(name, csvFile(columns, rows))
    contents[name] = rows.length
    return rows
  }

  await zip.add('README.txt', README(now.toISOString(), input.guardianId !== null))

  await file(
    'students.csv',
    ['student_id', 'admission_no', 'first_name', 'last_name', 'date_of_birth', 'gender', 'house', 'apaar_id', 'status'],
    sql`SELECT id AS student_id, admission_no, first_name, last_name, dob::text AS date_of_birth, gender, house,
               apaar_id, status
          FROM students WHERE id = ANY(${students}::uuid[]) ORDER BY admission_no`,
  )
  // The asking guardian's own record in full; any other guardian of these children by name and relation only.
  await file(
    'guardians.csv',
    ['student_id', 'relation', 'is_primary', 'name', 'phone', 'email', 'language', 'has_whatsapp', 'this_is_you'],
    sql`SELECT sg.student_id, sg.relation, sg.is_primary, g.name,
               CASE WHEN g.id = ANY(${guardians}::uuid[]) THEN g.phone END AS phone,
               CASE WHEN g.id = ANY(${guardians}::uuid[]) THEN g.email END AS email,
               CASE WHEN g.id = ANY(${guardians}::uuid[]) THEN g.language END AS language,
               CASE WHEN g.id = ANY(${guardians}::uuid[]) THEN g.has_whatsapp END AS has_whatsapp,
               g.id = ANY(${guardians}::uuid[]) AS this_is_you
          FROM student_guardians sg
          JOIN guardians g ON g.school_id = sg.school_id AND g.id = sg.guardian_id
         WHERE sg.student_id = ANY(${students}::uuid[])
         ORDER BY sg.student_id, sg.is_primary DESC, g.name`,
  )
  await file(
    'classes.csv',
    ['student_id', 'academic_year', 'class', 'section', 'roll_no', 'status', 'from', 'to'],
    sql`SELECT e.student_id, y.label AS academic_year, c.name AS class, sec.name AS section, e.roll_no, e.status,
               e.starts_on::text AS "from", e.ends_on::text AS "to"
          FROM enrolments e
          JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id
          JOIN sections sec ON sec.school_id = e.school_id AND sec.id = e.section_id
          JOIN classes c ON c.school_id = sec.school_id AND c.id = sec.class_id
         WHERE e.student_id = ANY(${students}::uuid[]) ORDER BY e.student_id, e.starts_on`,
  )
  await file(
    'health.csv',
    [
      'student_id',
      'blood_group',
      'allergies',
      'measurements',
      'emergency_name',
      'emergency_relation',
      'emergency_phone',
    ],
    sql`SELECT student_id, blood_group, allergies, measurements, emergency_name, emergency_relation, emergency_phone
          FROM student_health WHERE student_id = ANY(${students}::uuid[]) ORDER BY student_id`,
  )
  await file(
    'attendance.csv',
    ['student_id', 'date', 'period', 'status'],
    sql`SELECT m.student_id, r.register_date::text AS date, r.period, m.status
          FROM attendance_marks m
          JOIN attendance_registers r ON r.school_id = m.school_id AND r.id = m.register_id
         WHERE m.student_id = ANY(${students}::uuid[]) ORDER BY m.student_id, r.register_date, r.period NULLS FIRST`,
  )
  await file(
    'leave-requests.csv',
    ['student_id', 'from', 'to', 'reason', 'note', 'status', 'applied_by', 'applied_at', 'decided_by', 'decided_at'],
    sql`SELECT student_id, from_date::text AS "from", to_date::text AS "to", reason, note, status,
               applied_by_name AS applied_by, applied_at, decided_by_name AS decided_by, decided_at
          FROM student_leave_requests WHERE student_id = ANY(${students}::uuid[]) ORDER BY student_id, from_date`,
  )
  // Published results only (as the app shows them).
  await file(
    'marks.csv',
    ['student_id', 'exam', 'term', 'subject', 'marks', 'absent', 'max_marks', 'published_on'],
    sql`SELECT m.student_id, x.name AS exam, x.term, sub.name AS subject, m.marks, m.absent, p.max_marks,
               x.published_on::text AS published_on
          FROM marks m
          JOIN exam_papers p ON p.school_id = m.school_id AND p.id = m.paper_id
          JOIN exams x ON x.school_id = p.school_id AND x.id = p.exam_id
          JOIN subjects sub ON sub.school_id = p.school_id AND sub.id = p.subject_id
         WHERE m.student_id = ANY(${students}::uuid[]) AND x.status = 'published'
         ORDER BY m.student_id, x.published_on, x.name, sub.name`,
  )
  await file(
    'report-cards.csv',
    ['student_id', 'exam', 'version', 'issued_at', 'report_card'],
    sql`SELECT rc.student_id, x.name AS exam, rc.version, rc.issued_at, rc.data AS report_card
          FROM report_cards rc
          JOIN exams x ON x.school_id = rc.school_id AND x.id = rc.exam_id
         WHERE rc.student_id = ANY(${students}::uuid[]) AND rc.is_current
         ORDER BY rc.student_id, rc.issued_at`,
  )
  await file(
    'previous-marks.csv',
    ['student_id', 'academic_year', 'class', 'exam', 'subject', 'marks', 'absent', 'max_marks'],
    sql`SELECT pm.student_id, pm.academic_year, pm.class_name AS class, pm.exam_name AS exam, sub.name AS subject,
               pm.marks, pm.absent, pm.max_marks
          FROM past_marks pm
          JOIN subjects sub ON sub.school_id = pm.school_id AND sub.id = pm.subject_id
         WHERE pm.student_id = ANY(${students}::uuid[]) ORDER BY pm.student_id, pm.academic_year, pm.exam_name`,
  )
  await file(
    'homework.csv',
    ['student_id', 'subject', 'title', 'due_on', 'opened_at', 'done_at'],
    sql`SELECT x.student_id, sub.name AS subject, h.title, h.due_on::text AS due_on, min(x.read_at) AS opened_at,
               min(x.done_at) AS done_at
          FROM (
            SELECT school_id, homework_id, student_id, read_at, NULL::timestamptz AS done_at FROM homework_reads
             WHERE student_id = ANY(${students}::uuid[])
            UNION ALL
            SELECT school_id, homework_id, student_id, NULL, done_at FROM homework_done
             WHERE student_id = ANY(${students}::uuid[])
          ) x
          JOIN homework h ON h.school_id = x.school_id AND h.id = x.homework_id
          JOIN subjects sub ON sub.school_id = h.school_id AND sub.id = h.subject_id
         GROUP BY x.student_id, sub.name, h.title, h.due_on, h.id ORDER BY x.student_id, h.due_on`,
  )
  await file(
    'fees-ledger.csv',
    ['student_id', 'academic_year', 'entry_no', 'date', 'type', 'amount_paise', 'description', 'payment_mode'],
    sql`SELECT a.student_id, y.label AS academic_year, l.entry_no, l.effective_on::text AS date, l.entry_type AS type,
               l.amount_paise, l.description, l.payment_mode
          FROM ledger_entries l
          JOIN fee_accounts a ON a.school_id = l.school_id AND a.id = l.account_id
          JOIN academic_years y ON y.school_id = a.school_id AND y.id = a.academic_year_id
         WHERE a.student_id = ANY(${students}::uuid[]) ORDER BY a.student_id, l.entry_no`,
  )
  await file(
    'fee-payments.csv',
    ['student_id', 'paid_on', 'amount_paise', 'mode', 'channel', 'reference', 'paid_by', 'receipt_no', 'cancelled'],
    sql`SELECT a.student_id, p.paid_on::text AS paid_on, p.amount_paise, p.mode, p.channel, p.reference,
               p.payer_name AS paid_by, r.receipt_no,
               EXISTS (SELECT 1 FROM fee_receipt_cancellations c
                        WHERE c.school_id = r.school_id AND c.receipt_id = r.id) AS cancelled
          FROM fee_payments p
          JOIN fee_accounts a ON a.school_id = p.school_id AND a.id = p.account_id
          LEFT JOIN fee_receipts r ON r.school_id = p.school_id AND r.payment_id = p.id
         WHERE a.student_id = ANY(${students}::uuid[]) ORDER BY a.student_id, p.paid_on, p.id`,
  )
  await file(
    'fee-refunds.csv',
    ['student_id', 'requested_on', 'amount_paise', 'mode', 'reference', 'decision'],
    sql`SELECT a.student_id, f.requested_on::text AS requested_on, f.amount_paise, f.mode, f.reference,
               (SELECT d.decision FROM fee_refund_decisions d
                 WHERE d.school_id = f.school_id AND d.refund_id = f.id ORDER BY d.decided_at DESC LIMIT 1) AS decision
          FROM fee_refunds f
          JOIN fee_accounts a ON a.school_id = f.school_id AND a.id = f.account_id
         WHERE a.student_id = ANY(${students}::uuid[]) ORDER BY a.student_id, f.requested_on`,
  )
  await file(
    'bus-routes.csv',
    ['student_id', 'academic_year', 'route', 'area'],
    sql`SELECT sr.student_id, y.label AS academic_year, rf.name AS route, rf.area
          FROM student_routes sr
          JOIN academic_years y ON y.school_id = sr.school_id AND y.id = sr.academic_year_id
          JOIN route_fees rf ON rf.school_id = sr.school_id AND rf.id = sr.route_fee_id
         WHERE sr.student_id = ANY(${students}::uuid[]) ORDER BY sr.student_id, y.label`,
  )
  // Hostel stays (Hostel, Task 5): which bed, from when until when.
  await file(
    'hostel-stays.csv',
    ['student_id', 'building', 'floor', 'room', 'bed', 'from', 'to', 'end_reason'],
    sql`SELECT a.student_id, bl.name AS building, f.name AS floor, r.number AS room, b.label AS bed,
               a.from_date::text AS "from", a.to_date::text AS "to", a.end_reason
          FROM hostel_allotments a
          JOIN hostel_beds b ON b.school_id = a.school_id AND b.id = a.bed_id
          JOIN hostel_rooms r ON r.school_id = b.school_id AND r.id = b.room_id
          JOIN hostel_floors f ON f.school_id = r.school_id AND f.id = r.floor_id
          JOIN hostel_buildings bl ON bl.school_id = f.school_id AND bl.id = f.building_id
         WHERE a.student_id = ANY(${students}::uuid[]) ORDER BY a.student_id, a.from_date, a.created_at`,
  )
  // The hostel night roll call (Task 10): each night's mark and its note ("Away with permission"), and the reason for
  // any correction the office made to it.
  await file(
    'hostel-roll-call.csv',
    ['student_id', 'night', 'building', 'mark', 'note', 'corrected_reason'],
    sql`SELECT m.student_id, rc.night::text AS night, bl.name AS building, m.mark, m.note,
               (SELECT string_agg(c.reason, '; ' ORDER BY c.corrected_at) FROM hostel_rollcall_corrections c
                 WHERE c.school_id = m.school_id AND c.rollcall_id = m.rollcall_id
                   AND c.student_id = m.student_id) AS corrected_reason
          FROM hostel_rollcall_marks m
          JOIN hostel_rollcalls rc ON rc.school_id = m.school_id AND rc.id = m.rollcall_id
          JOIN hostel_buildings bl ON bl.school_id = rc.school_id AND bl.id = rc.building_id
         WHERE m.student_id = ANY(${students}::uuid[]) ORDER BY m.student_id, rc.night, bl.name`,
  )
  // The asking guardian's own conversations with the school. A child has one conversation with each teacher, which
  // both parents can write in: the teacher's messages are the family's, the other parent's own messages are theirs.
  await file(
    'messages.csv',
    ['student_id', 'teacher', 'sent_at', 'from', 'message'],
    sql`SELECT t.student_id, st.name AS teacher, m.sent_at, m.sender AS "from", m.body AS message
          FROM thread_messages m
          JOIN message_threads t ON t.school_id = m.school_id AND t.id = m.thread_id
          JOIN staff st ON st.school_id = t.school_id AND st.id = t.staff_id
         WHERE t.student_id = ANY(${students}::uuid[])
           AND (m.sender = 'staff' OR m.guardian_id = ANY(${guardians}::uuid[]))
         ORDER BY t.student_id, m.sent_at, m.id`,
  )
  await file(
    'queries.csv',
    ['student_id', 'query_no', 'category', 'status', 'sent_at', 'from', 'message'],
    sql`SELECT q.student_id, 'Q-' || q.number AS query_no, q.category, q.status, m.sent_at, m.sender AS "from",
               m.body AS message
          FROM parent_queries q
          JOIN query_messages m ON m.school_id = q.school_id AND m.query_id = q.id
         WHERE q.student_id = ANY(${students}::uuid[]) AND q.guardian_id = ANY(${guardians}::uuid[])
         ORDER BY q.number, m.sent_at, m.id`,
  )
  await file(
    'ptm-bookings.csv',
    ['student_id', 'teacher', 'slot_time', 'booked_at'],
    sql`SELECT b.student_id, st.name AS teacher, b.slot_time, b.booked_at
          FROM ptm_bookings b
          JOIN staff st ON st.school_id = b.school_id AND st.id = b.staff_id
         WHERE b.student_id = ANY(${students}::uuid[]) AND b.guardian_id = ANY(${guardians}::uuid[])
         ORDER BY b.booked_at`,
  )
  await file(
    'circulars-received.csv',
    ['title', 'sent_at', 'channel', 'delivered_at', 'read_at'],
    sql`SELECT c.title, c.sent_at, r.channel, r.delivered_at, r.read_at
          FROM circular_recipients r
          JOIN circulars c ON c.school_id = r.school_id AND c.id = r.circular_id
         WHERE r.guardian_id = ANY(${guardians}::uuid[]) ORDER BY c.sent_at, c.id`,
  )
  await file(
    'notifications.csv',
    ['created_at', 'kind', 'details', 'read_at'],
    sql`SELECT created_at, title_key AS kind, title_vars AS details, read_at
          FROM notifications WHERE user_id = ANY(${users}::uuid[]) ORDER BY created_at, id`,
  )
  await file(
    'consents.csv',
    ['student_id', 'purpose', 'decision', 'decided_at', 'method', 'notice_version', 'language', 'signed_on'],
    sql`SELECT student_id, purpose, decision, decided_at, method, notice_version, language, signed_on::text AS signed_on
          FROM consent_events
         WHERE guardian_id = ANY(${guardians}::uuid[])
            OR (student_id = ANY(${students}::uuid[]) AND ${subject.guardianIds.length === 0})
         ORDER BY seq`,
  )
  await file(
    'privacy-requests.csv',
    ['request_no', 'kind', 'status', 'student_id', 'raised_at', 'details', 'response', 'closed_at'],
    sql`SELECT 'DR-' || number AS request_no, kind, status, student_id, raised_at, details, response, closed_at
          FROM data_requests
         WHERE guardian_id = ANY(${guardians}::uuid[])
            OR (student_id = ANY(${students}::uuid[]) AND ${subject.guardianIds.length === 0})
         ORDER BY number`,
  )

  // Prompt 34: the transfer certificates issued to the children, and their history at the school.
  await file(
    'certificates.csv',
    ['student_id', 'certificate', 'certificate_no', 'issued_on', 'issued_by', 'details'],
    sql`SELECT c.student_id, c.kind AS certificate, c.certificate_no, c.issued_on, c.issued_by_name AS issued_by,
               c.data::text AS details
          FROM student_certificates c WHERE c.student_id = ANY(${students}::uuid[]) ORDER BY c.issued_on, c.seq`,
  )
  await file(
    'history.csv',
    ['student_id', 'event', 'effective_on', 'from_status', 'to_status', 'reason', 'note'],
    sql`SELECT l.student_id, l.kind AS event, l.effective_on, l.from_status, l.to_status, l.reason_code AS reason, l.note
          FROM student_lifecycle_events l WHERE l.student_id = ANY(${students}::uuid[]) ORDER BY l.effective_on, l.event_no`,
  )

  // The children's documents, and the list of them.
  const documents = await file(
    'documents.csv',
    // file_key (where the file is stored) is read for the copy below and left out of the list.
    ['student_id', 'admission_no', 'document', 'file_name', 'content_type', 'size_bytes', 'uploaded_at'],
    sql`SELECT d.student_id, s.admission_no, d.doc_type AS document, d.file_name, d.content_type, d.size_bytes,
               d.uploaded_at, d.file_key
          FROM student_documents d
          JOIN students s ON s.school_id = d.school_id AND s.id = d.student_id
         WHERE d.student_id = ANY(${students}::uuid[]) AND d.file_key IS NOT NULL
         ORDER BY s.admission_no, d.doc_type`,
  )
  let copied = 0
  const missing: string[] = []
  for (const doc of documents) {
    const key = String(doc.file_key)
    const name = `documents/${String(doc.admission_no)}/${String(doc.document)}-${String(doc.file_name)}`
    const bytes =
      Number(doc.size_bytes ?? 0) > MAX_DOCUMENT_BYTES
        ? null
        : await files.getBytes(key, MAX_DOCUMENT_BYTES).catch(() => null)
    if (!bytes) {
      missing.push(name)
      continue
    }
    await zip.add(name, bytes)
    copied++
  }
  // A file that is listed but could not be copied in is named, never left out unsaid.
  if (missing.length) {
    await zip.add(
      'documents-not-included.txt',
      `These files are listed in documents.csv but are not in this archive (too large, or not found in the store).\nAsk the school office for them.\n\n${missing.join('\n')}\n`,
    )
    contents['documents-not-included'] = missing.length
  }
  contents.documents = copied
  return contents
}
