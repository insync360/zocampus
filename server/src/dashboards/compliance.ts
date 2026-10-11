// Compliance checklists on real data (Prompt 27; PRD CMP-5): each filing's readiness checks, worked out from the
// school's own records. A check about something School OS doesn't hold yet (RTE seats, audited accounts) says so and
// asks the office to check its own records: it never passes on a number nobody recorded. The statutory payroll
// filings (Prompt 30) are read from the latest LOCKED payroll month's statutory records: its EPF, ESI, professional
// tax and TDS, and who is missing the identifier a file needs.
//
// A fixed number of statements whatever the school's size (the day's registers and staff come from the dashboards'
// facts). A check whose module the role may not see says "Not shown for your role" instead of its figures.
import { sql } from 'drizzle-orm'
import type {
  ApiCompliance,
  ApiComplianceCheck,
  ComplianceFiling,
  ComplianceFix,
  ComplianceStatus,
} from '@shared/dashboards'
import type { SchoolScope } from '../db/school-scope'
import { paiseToDecimal } from '@shared/fee-reports'
import { monthLabel } from '@shared/payroll'
import { statutoryMonth, statutoryMonths } from '../payroll/statutory'
import type { SchoolFacts } from './facts'

/** Which modules the caller may read (the school's permission table). */
export interface ComplianceSees {
  students: boolean
  attendance: boolean
  academics: boolean
  finance: boolean
  hr: boolean
  /** Payroll figures: the role reads payroll and the school's salaries rule lets it see pay. */
  pay: boolean
}

/** The class the board registration list is made for. */
const BOARD_CLASS = '10'

const n = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString('en-IN')} ${count === 1 ? one : many}`
const rupees = (paise: number) =>
  `₹${Number(paiseToDecimal(paise)).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`

interface Counts {
  board: string | null
  address: string | null
  year_label: string | null
  students: number
  classes: number
  sections: number
  no_apaar: number
  board_students: number
  board_no_apaar: number
  board_no_guardian: number
  no_guardian: number
  classes_with_structure: number
  concessions: number
  receipts: number
  collected_paise: string | null
  days_closed: number
  exams: number
  exams_published: number
}

async function counts({ tx, schoolId }: SchoolScope, feeFrom: string, feeTo: string): Promise<Counts> {
  // One statement of scalar subqueries, each on a school_id-leading index (RLS adds the school to every one).
  const enrolled = sql`
    FROM students s
    JOIN enrolments en ON en.school_id = s.school_id AND en.student_id = s.id AND en.status = 'active'
    JOIN academic_years y ON y.school_id = en.school_id AND y.id = en.academic_year_id AND y.id = (SELECT app_year_id())
    JOIN sections sec ON sec.school_id = en.school_id AND sec.id = en.section_id
    JOIN classes c ON c.school_id = sec.school_id AND c.id = sec.class_id
   WHERE s.status = 'active'`
  const noApaar = sql`(s.apaar_id IS NULL OR btrim(s.apaar_id) = '')`
  const noGuardian = sql`NOT EXISTS (
    SELECT 1 FROM student_guardians sg WHERE sg.school_id = s.school_id AND sg.student_id = s.id)`
  const { rows } = await tx.execute<Counts & Record<string, unknown>>(sql`
    SELECT sch.board, sch.address,
           (SELECT label FROM academic_years WHERE id = (SELECT app_year_id()) ORDER BY starts_on DESC LIMIT 1) AS year_label,
           (SELECT count(*)::int ${enrolled}) AS students,
           (SELECT count(DISTINCT c.id)::int ${enrolled}) AS classes,
           (SELECT count(*)::int FROM sections sec
              JOIN academic_years y ON y.school_id = sec.school_id AND y.id = sec.academic_year_id AND y.id = (SELECT app_year_id())
           ) AS sections,
           (SELECT count(*)::int ${enrolled} AND ${noApaar}) AS no_apaar,
           (SELECT count(*)::int ${enrolled} AND ${noGuardian}) AS no_guardian,
           (SELECT count(*)::int ${enrolled} AND c.name = ${BOARD_CLASS}) AS board_students,
           (SELECT count(*)::int ${enrolled} AND c.name = ${BOARD_CLASS} AND ${noApaar}) AS board_no_apaar,
           (SELECT count(*)::int ${enrolled} AND c.name = ${BOARD_CLASS} AND ${noGuardian}) AS board_no_guardian,
           (SELECT count(DISTINCT c.id)::int ${enrolled} AND EXISTS (
              SELECT 1 FROM fee_structures f
               WHERE f.school_id = c.school_id AND f.class_id = c.id AND f.academic_year_id = y.id)
           ) AS classes_with_structure,
           (SELECT count(*)::int FROM concession_decisions q
             WHERE q.decision = 'approved' AND q.decided_on >= ${feeFrom}::date) AS concessions,
           (SELECT count(*)::int FROM fee_receipts r
             WHERE r.issued_on BETWEEN ${feeFrom}::date AND ${feeTo}::date
               AND NOT EXISTS (SELECT 1 FROM fee_receipt_cancellations x WHERE x.receipt_id = r.id)) AS receipts,
           (SELECT sum(p.amount_paise) FROM fee_receipts r JOIN fee_payments p ON p.id = r.payment_id
             WHERE r.issued_on BETWEEN ${feeFrom}::date AND ${feeTo}::date
               AND NOT EXISTS (SELECT 1 FROM fee_receipt_cancellations x WHERE x.receipt_id = r.id)) AS collected_paise,
           (SELECT count(*)::int FROM day_closings d
             WHERE d.closed_on BETWEEN ${feeFrom}::date AND ${feeTo}::date) AS days_closed,
           (SELECT count(*)::int FROM exams e
              JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id AND y.id = (SELECT app_year_id())
           ) AS exams,
           (SELECT count(*)::int FROM exams e
              JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id AND y.id = (SELECT app_year_id())
             WHERE e.status = 'published') AS exams_published
      FROM schools sch WHERE sch.id = ${schoolId}`)
  return rows[0]!
}

const HIDDEN = 'Not shown for your role.'

/** The six filings' checks for a school (see the header). `feeDay` is the server's real day; money is dated by it. */
export async function complianceChecks(
  scope: SchoolScope,
  facts: SchoolFacts,
  feeDay: string,
  sees: ComplianceSees,
): Promise<ApiCompliance> {
  const c = await counts(scope, facts.yearStartsOn, feeDay)
  const checks: ApiComplianceCheck[] = []
  const add = (
    filing: ComplianceFiling,
    id: string,
    label: string,
    status: ComplianceStatus,
    detail: string,
    fix?: ComplianceFix,
  ) => checks.push({ filing, id, label, status, detail, ...(fix ? { fix } : {}) })
  /** A check on a module the role may not read. */
  const hidden = (filing: ComplianceFiling, id: string, label: string) => add(filing, id, label, 'attention', HIDDEN)
  const notHeld = (filing: ComplianceFiling, id: string, label: string, detail: string) =>
    add(filing, id, label, 'attention', detail)

  // ── UDISE+ ──
  add(
    'udise',
    'profile',
    'School profile',
    c.board && c.address ? 'complete' : 'missing',
    c.board && c.address
      ? `${c.board} · the school's address is on its profile. The UDISE code isn't kept on School OS: enter it on the portal.`
      : 'The board or the address is missing from the school profile (Settings → School profile).',
  )
  if (sees.students) {
    add(
      'udise',
      'enrolment',
      'Enrolment by class',
      c.students > 0 ? 'complete' : 'missing',
      c.students > 0
        ? `${n(c.students, 'student')} in ${n(c.sections, 'section')} across ${n(c.classes, 'class', 'classes')}.`
        : 'No students are enrolled this year yet.',
      c.students > 0 ? undefined : 'students',
    )
    add(
      'udise',
      'apaar',
      'APAAR ID for every student',
      c.no_apaar > 0 ? 'missing' : c.students > 0 ? 'complete' : 'attention',
      c.no_apaar > 0
        ? `${n(c.no_apaar, 'student')} of ${c.students.toLocaleString('en-IN')} still without an APAAR ID.`
        : c.students > 0
          ? `All ${n(c.students, 'student')} have an APAAR ID.`
          : 'No students to check yet.',
      c.no_apaar > 0 ? 'data-gaps' : undefined,
    )
  } else {
    hidden('udise', 'enrolment', 'Enrolment by class')
    hidden('udise', 'apaar', 'APAAR ID for every student')
  }
  if (sees.hr || sees.attendance) {
    add(
      'udise',
      'teachers',
      'Teachers',
      facts.staff.teaching > 0 ? 'complete' : 'missing',
      facts.staff.teaching > 0
        ? `${n(facts.staff.teaching, 'teacher')} on the rolls (${n(facts.staff.total, 'staff member')} in all).`
        : 'No teaching staff are on School OS yet.',
    )
  } else hidden('udise', 'teachers', 'Teachers')
  notHeld(
    'udise',
    'rte',
    'RTE admissions',
    'RTE seats aren’t recorded on School OS yet (admissions arrive in v1.1). Use your own register.',
  )

  // ── Board registration list ──
  notHeld(
    'cbse-loc',
    'codes',
    'Affiliation and school number',
    'The affiliation and school numbers aren’t kept on School OS. Enter them on the board’s portal.',
  )
  if (sees.students) {
    add(
      'cbse-loc',
      'candidates',
      `Class ${BOARD_CLASS} candidates`,
      c.board_students > 0 ? 'complete' : 'attention',
      c.board_students > 0
        ? `${n(c.board_students, 'candidate')} enrolled in Class ${BOARD_CLASS}.`
        : `No students are enrolled in Class ${BOARD_CLASS} on School OS.`,
    )
    add(
      'cbse-loc',
      'apaar',
      'APAAR ID for every candidate',
      c.board_no_apaar > 0 ? 'missing' : c.board_students > 0 ? 'complete' : 'attention',
      c.board_no_apaar > 0
        ? `${n(c.board_no_apaar, 'candidate')} still without an APAAR ID.`
        : c.board_students > 0
          ? 'Every candidate has an APAAR ID.'
          : 'No candidates to check yet.',
      c.board_no_apaar > 0 ? 'data-gaps-top-class' : undefined,
    )
    add(
      'cbse-loc',
      'parents',
      'Parent details',
      c.board_no_guardian > 0 ? 'missing' : c.board_students > 0 ? 'complete' : 'attention',
      c.board_no_guardian > 0
        ? `${n(c.board_no_guardian, 'candidate')} with no parent or guardian on record.`
        : c.board_students > 0
          ? 'Every candidate has a parent or guardian on record.'
          : 'No candidates to check yet.',
      c.board_no_guardian > 0 ? 'students' : undefined,
    )
  } else {
    hidden('cbse-loc', 'candidates', `Class ${BOARD_CLASS} candidates`)
    hidden('cbse-loc', 'apaar', 'APAAR ID for every candidate')
    hidden('cbse-loc', 'parents', 'Parent details')
  }
  notHeld(
    'cbse-loc',
    'subjects',
    'Subject choices',
    'Subject choices per candidate aren’t recorded on School OS yet. Check them against your own list.',
  )

  // ── RTE ──
  notHeld(
    'rte',
    'seats',
    'RTE seats and reimbursement claim',
    'RTE seats, admissions under the quota and income certificates aren’t on School OS yet (admissions arrive in v1.1).',
  )

  // ── Statutory payroll filings ──
  if (!sees.pay) hidden('payroll-filings', 'payroll', 'Payroll month')
  else {
    const months = await statutoryMonths(scope)
    if (!months.length) {
      add(
        'payroll-filings',
        'payroll',
        'Payroll month',
        'attention',
        'No payroll month is locked on School OS yet, so there is nothing to file from here.',
        'payroll',
      )
    } else {
      const m = await statutoryMonth(scope, months[0]!)
      const label = monthLabel(m.month)
      const missing = (code: string) => m.exceptions.filter((x) => x.code === code).length
      add('payroll-filings', 'payroll', 'Payroll month', 'complete', `${label} is the latest locked payroll month.`)
      const uan = missing('uan_missing')
      add(
        'payroll-filings',
        'epf',
        'EPF return (ECR)',
        m.epf.members === 0 ? 'complete' : m.blocked.epf_ecr || uan ? 'missing' : 'complete',
        m.epf.members === 0
          ? `Nobody is under provident fund in ${label}.`
          : m.blocked.epf_ecr
            ? m.blocked.epf_ecr
            : uan
              ? `UAN missing for ${n(uan, 'member')} of ${m.epf.members}: they are not in the ECR file.`
              : `${rupees(m.epf.employeePaise + m.epf.employerPaise)} for ${n(m.epf.members, 'member')}, employee and employer share.`,
        m.epf.members > 0 && (m.blocked.epf_ecr || uan) ? 'statutory' : undefined,
      )
      const ip = missing('esi_ip_missing')
      add(
        'payroll-filings',
        'esi',
        'ESI',
        ip ? 'missing' : 'complete',
        m.esi.members === 0
          ? `Nobody is under ESI in ${label}.`
          : ip
            ? `ESI IP number missing for ${n(ip, 'person', 'people')} of ${m.esi.members}.`
            : `${rupees(m.esi.employeePaise + m.esi.employerPaise)} for ${n(m.esi.members, 'member')}, employee and employer share.`,
        ip ? 'statutory' : undefined,
      )
      add(
        'payroll-filings',
        'pt',
        'Professional Tax',
        'complete',
        m.pt.amountPaise === 0
          ? `No professional tax was deducted in ${label}.`
          : `${rupees(m.pt.amountPaise)} for ${n(m.pt.members, 'person', 'people')}.`,
      )
      const pan = missing('pan_missing')
      add(
        'payroll-filings',
        'tds',
        'TDS (Form 24Q)',
        pan ? 'missing' : 'complete',
        m.tds.amountPaise === 0
          ? `No TDS was deducted in ${label}.`
          : pan
            ? `${rupees(m.tds.amountPaise)} for ${n(m.tds.members, 'person', 'people')}; PAN missing for ${pan}.`
            : `${rupees(m.tds.amountPaise)} for ${n(m.tds.members, 'person', 'people')}.`,
        pan ? 'statutory' : undefined,
      )
    }
  }

  // ── State fee-regulation return ──
  if (sees.finance) {
    add(
      'fee-return',
      'structure',
      'Fee structure',
      c.classes === 0 ? 'attention' : c.classes_with_structure >= c.classes ? 'complete' : 'missing',
      c.classes === 0
        ? 'No classes have students yet.'
        : c.classes_with_structure >= c.classes
          ? `A fee structure is set for all ${n(c.classes, 'class', 'classes')} with students, for ${c.year_label ?? 'this year'}.`
          : `${n(c.classes_with_structure, 'class', 'classes')} of ${c.classes} have a fee structure for ${c.year_label ?? 'this year'}.`,
      c.classes > 0 && c.classes_with_structure < c.classes ? 'fee-structure' : undefined,
    )
    add(
      'fee-return',
      'concessions',
      'Concession register',
      'complete',
      c.concessions > 0
        ? `${n(c.concessions, 'concession')} approved this year.`
        : 'No concessions approved this year.',
    )
    add(
      'fee-return',
      'collections',
      'Collections',
      c.receipts > 0 ? 'complete' : 'attention',
      c.receipts > 0
        ? `${rupees(Number(c.collected_paise ?? 0))} collected on ${n(c.receipts, 'receipt')} since ${facts.yearStartsOn}.`
        : 'No fees have been collected on School OS this year.',
    )
  } else {
    hidden('fee-return', 'structure', 'Fee structure')
    hidden('fee-return', 'concessions', 'Concession register')
    hidden('fee-return', 'collections', 'Collections')
  }
  notHeld(
    'fee-return',
    'audit',
    'Audited accounts',
    'Audited accounts aren’t kept on School OS. Attach them from your own records.',
  )

  // ── Inspection pack ──
  if (sees.attendance) {
    const a = facts.attendance
    const open = a.sections - a.sectionsMarked
    add(
      'inspection',
      'attendance',
      'Attendance registers',
      a.sections === 0 ? 'attention' : open > 0 ? 'missing' : 'complete',
      a.sections === 0
        ? 'No sections are set up for this year.'
        : open > 0
          ? `${n(open, 'register')} of ${a.sections} not marked for ${facts.today}.`
          : `All ${n(a.sections, 'register')} marked for ${facts.today}.`,
      open > 0 ? 'attendance-unmarked' : undefined,
    )
    add(
      'inspection',
      'staff',
      'Teacher attendance',
      facts.staff.total === 0 || facts.staff.recorded === 0 ? 'attention' : 'complete',
      facts.staff.total === 0
        ? 'No staff are on School OS yet.'
        : facts.staff.recorded === 0
          ? `No staff check-ins are recorded for ${facts.today} yet.`
          : `${facts.staff.present} of ${n(facts.staff.total, 'staff member')} in school on ${facts.today}.`,
    )
  } else {
    hidden('inspection', 'attendance', 'Attendance registers')
    hidden('inspection', 'staff', 'Teacher attendance')
  }
  if (sees.finance) {
    add(
      'inspection',
      'daybook',
      'Fee receipts and day book',
      c.receipts > 0 ? 'complete' : 'attention',
      c.receipts > 0
        ? `${n(c.receipts, 'receipt')} issued this year; ${n(c.days_closed, 'day')} closed.`
        : 'No receipts have been issued on School OS this year.',
    )
  } else hidden('inspection', 'daybook', 'Fee receipts and day book')
  if (sees.academics) {
    add(
      'inspection',
      'exams',
      'Exam results',
      c.exams_published > 0 ? 'complete' : 'attention',
      c.exams_published > 0
        ? `${n(c.exams_published, 'exam')} of ${c.exams} published this year.`
        : c.exams > 0
          ? `None of this year's ${n(c.exams, 'exam')} is published yet.`
          : 'No exams have been created this year.',
    )
  } else hidden('inspection', 'exams', 'Exam results')
  notHeld(
    'inspection',
    'admissions',
    'Admission and library registers',
    'Admissions and the library arrive in v1.1: add those registers from your own records.',
  )

  return { today: facts.today, yearLabel: c.year_label, checks }
}
