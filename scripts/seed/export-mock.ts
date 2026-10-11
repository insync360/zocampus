// Exports the demo school, Aarambh Public School, from the UI's mock data (src/mock) to server/db/seed/aarambh.json,
// which `npm run db:seed` loads. The server never imports src/, so this root-level tool is the one bridge between
// them. The mock is generated with fixed seeds, so the output is identical on every run.
//
//   npm run seed:export           write server/db/seed/aarambh.json
//   npm run seed:export -- --check exit 1 if the committed file differs from the mock (a test runs this)
//
// Runs with tsx and the app's @/ alias through scripts/seed/tsconfig.json. Only the static fixtures are read (the
// data files, not @/mock's index, which pulls in the zustand store).
import { readFileSync, writeFileSync } from 'node:fs'
import { format, resolveConfig } from 'prettier'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  academicYears,
  bellSchedule,
  feeStructures,
  routes,
  school,
  sections,
  subjects,
  TODAY_ISO,
} from '@/mock/data/school'
import { leaveRequests, payslips, staff } from '@/mock/data/staff'
import { reimbursementClaims } from '@/mock/data/staffMe'
import { DEFAULT_LEAVE_TYPES } from '@shared/hr'
import { staffDocumentFiles, staffProfiles } from '@/mock/data/staffRecords'
import { studentDocuments, studentHealth, studentNotes } from '@/mock/data/studentRecords'
import {
  attendanceRecords,
  feeAccounts,
  guardians,
  payments,
  studentLeaveRequests,
  students,
} from '@/mock/data/students'
import {
  concessionRequests,
  concessionRules,
  feeSetup,
  oneTimeFees,
  previousYearHeads,
  routeFees,
} from '@/mock/data/fees'
import { staffAttendance } from '@/mock/data/staff'
import { schoolSections, syllabusSnapshots } from '@/mock/data/console'
import {
  exams as fixtureExams,
  homework as fixtureHomework,
  marks as fixtureMarks,
  syllabusPlans as fixturePlans,
} from '@/mock/data/academics'
import { examPublishedOn } from '@/mock/data/staffMarks'
import { coScholasticGrades, termRemarks } from '@/mock/data/reportCards'
import { TEACHING } from '@/mock/data/staff'
import { homeworkSeenBy } from '@/mock/data/staffClass'
import { APP_CHECKIN_STAFF, seededAttendanceAudit } from '@/mock/data/attendanceConsole'
import type { AttendanceStatus } from '@/mock/types'
import { timetableSlots } from '@/mock/data/timetable'
import { initialSubjectTeachers } from '@/mock/data/timetableConsole'
import { announcements, messageThreads, parentQueries, PTM, ptmTakenSlots } from '@/mock/data/comms'
import { COMM_TEMPLATES, ptmTakenBy, QUERY_TEAM } from '@/mock/data/communication'
import {
  ATTENDANCE_NOT_LOCKED,
  HOLIDAYS,
  OTHER_DEDUCTIONS,
  PAYROLL_RUNS,
  salaryAssignments,
  STAFF_BANK,
} from '@/mock/data/hr'
import { calendarEvents } from '@/mock/data/school'
import type { Announcement, Student } from '@/mock/types'

export const OUTPUT = fileURLToPath(new URL('../../server/db/seed/aarambh.json', import.meta.url))

/** "2026-27" → 1 April 2026 to 31 March 2027. */
function yearRange(label: string) {
  const start = Number(label.slice(0, 4))
  return { startsOn: `${start}-04-01`, endsOn: `${start + 1}-03-31` }
}

/** Periods a teacher other than the class teacher marked in the mock: Priya's P2 9-B and P3 8-A today. */
const PERIOD_MARKER = 'stf-priya'

/**
 * The mock's attendance as registers (Prompt 13): one per section, date and period, marked by the class teacher (the
 * morning register) or Priya (her period registers). The history has no times in the mock; a register always has one,
 * so each section's history takes the time its class teacher marked today.
 */
export function buildRegisters() {
  const sectionOf = new Map(students.map((s) => [s.id, s.sectionId]))
  const teacherOf = new Map(sections.map((s) => [s.id, s.classTeacherId]))
  const morningTime = new Map<string, string>()
  for (const r of attendanceRecords) {
    if (r.markedAt && !r.period) morningTime.set(sectionOf.get(r.studentId)!, r.markedAt)
  }
  type Register = {
    sectionKey: string
    date: string
    period?: number
    markedAt: string
    markedByKey: string
    marks: Record<string, Exclude<AttendanceStatus, 'present' | 'holiday'>>
  }
  const registers = new Map<string, Register>()
  for (const r of attendanceRecords) {
    const sectionKey = sectionOf.get(r.studentId)!
    const slot = `${sectionKey}|${r.date}|${r.period ?? 0}`
    let reg = registers.get(slot)
    if (!reg) {
      reg = {
        sectionKey,
        date: r.date,
        ...(r.period ? { period: r.period } : {}),
        markedAt: r.markedAt ?? morningTime.get(sectionKey)!,
        markedByKey: r.markedBy ?? (r.period ? PERIOD_MARKER : teacherOf.get(sectionKey)!),
        marks: {},
      }
      registers.set(slot, reg)
    }
    if (r.status !== 'present' && r.status !== 'holiday') reg.marks[r.studentId] = r.status
  }
  return [...registers.values()].sort(
    (a, b) =>
      a.date.localeCompare(b.date) || a.sectionKey.localeCompare(b.sectionKey) || (a.period ?? 0) - (b.period ?? 0),
  )
}

/** The whole school's other sections (Prompt 14): on School OS without their students yet, so they take head counts. */
const otherSections = () => schoolSections.filter((s) => !s.sample)

/**
 * Today's head counts (Prompt 14): every section still on paper whose morning register the mock has as marked (all but
 * 9-C and 3-B), by its class teacher (a staff member, or a primary teacher known by name only).
 */
export function buildHeadcounts() {
  return otherSections().flatMap((s) =>
    s.register
      ? [
          {
            sectionKey: s.id,
            date: TODAY_ISO,
            present: s.register.present,
            total: s.strength,
            markedAt: s.register.markedAt,
            ...(s.classTeacherId ? { markedByKey: s.classTeacherId } : {}),
            markedByName: s.classTeacher,
          },
        ]
      : [],
  )
}

/** The corrections before today (Prompt 14): absent → late on a morning register, by the section's class teacher. */
export function buildCorrections() {
  const sectionOf = new Map(students.map((s) => [s.id, s.sectionId]))
  const teacherOf = new Map(sections.map((s) => [s.id, s.classTeacherId]))
  return seededAttendanceAudit.map((a) => {
    const sectionKey = sectionOf.get(a.studentId)!
    return {
      key: a.id,
      sectionKey,
      date: a.date,
      ...(a.period ? { period: a.period } : {}),
      reason: a.reason,
      at: a.at,
      byKey: teacherOf.get(sectionKey)!,
      changes: [{ studentKey: a.studentId, before: a.from, after: a.to }],
    }
  })
}

// ── Communication (Prompt 22) ───────────────────────────────────────────────────────────────────────────────────────

/** A stable 0–1 number for a string (FNV-1a), so who has read a seeded circular is the same on every export. */
function unitHash(text: string) {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) / 4294967296
}

/** The circular's audience as the API stores it, from the mock's audience text. */
export function audienceOf(text: string): { kind: string; value?: string } {
  if (text === 'All parents') return { kind: 'all_parents' }
  if (text === 'All staff') return { kind: 'all_staff' }
  const range = /^Classes (\d+)[–-](\d+) parents$/.exec(text)
  if (range) return { kind: 'class_range', value: `${range[1]}-${range[2]}` }
  const section = /^Class (\d+)-([A-Z]) parents$/.exec(text)
  if (section) return { kind: 'section', value: `${section[1]}-${section[2]}` }
  const cls = /^Class (\d+) parents$/.exec(text)
  if (cls) return { kind: 'class', value: cls[1] }
  const route = routes.find((r) => text === `${r.name} parents`)
  if (route) return { kind: 'route', value: route.id }
  throw new Error(`export-mock: an audience the API can't store: ${text}`)
}

/** Whether a circular reached this student's parents (the mock's isForStudent, on the static fixtures). */
function reaches(a: Announcement, s: Student): boolean {
  const { kind, value } = audienceOf(a.audience)
  const section = sections.find((x) => x.id === s.sectionId)
  if (!section) return false
  switch (kind) {
    case 'all_parents':
      return true
    case 'class':
      return section.className === value
    case 'section':
      return `${section.className}-${section.sectionName}` === value
    case 'class_range': {
      const [from, to] = value!.split('-').map(Number)
      return Number(section.className) >= from! && Number(section.className) <= to!
    }
    case 'route':
      return s.routeId === value
    default:
      return false
  }
}

/** The demo parent's own read state comes from the fixture; everyone else's is dealt out at the circular's read rate. */
const DEMO_PARENT = 'gdn-suresh'

export function buildCirculars() {
  const guardianOf = new Map(guardians.map((g) => [g.id, g]))
  return announcements.map((a) => {
    const rate = a.delivered ? a.read / a.delivered : 0
    const read = (who: string) => (who === DEMO_PARENT ? !a.unread : unitHash(`${a.id}|${who}`) < rate)
    const { kind, value } = audienceOf(a.audience)
    let recipients: { guardianKey?: string; staffKey?: string; studentKeys: string[]; channel: string; read: boolean }[]
    if (kind === 'all_staff') {
      recipients = staff.map((st) => ({
        staffKey: st.id,
        studentKeys: [],
        channel: a.channels.includes('whatsapp') ? 'whatsapp' : 'app',
        read: read(st.id),
      }))
    } else {
      // One copy per guardian, listing every child of theirs it reached.
      const children = new Map<string, string[]>()
      for (const s of students) {
        if (!reaches(a, s)) continue
        for (const g of s.guardianIds) children.set(g, [...(children.get(g) ?? []), s.id])
      }
      recipients = [...children.entries()].map(([g, kids]) => {
        const hasWhatsApp = guardianOf.get(g)?.hasWhatsApp ?? false
        const channel =
          a.channels.includes('whatsapp') && hasWhatsApp ? 'whatsapp' : a.channels.includes('sms') ? 'sms' : 'app'
        return { guardianKey: g, studentKeys: kids, channel, read: read(g) }
      })
    }
    // The rest of the school (the mock's whole-school figures), counted but not listed: all delivered.
    const extraRecipients = Math.max(0, a.delivered - recipients.length)
    const extraRead = Math.min(extraRecipients, Math.max(0, a.read - recipients.filter((r) => r.read).length))
    return {
      key: a.id,
      title: a.title,
      body: a.body,
      audienceKind: kind,
      ...(value ? { audienceValue: value } : {}),
      audienceLabel: a.audience,
      channels: a.channels,
      sentAt: a.sentAt,
      sentBy: a.sentBy,
      ...(a.attachmentName ? { attachmentName: a.attachmentName } : {}),
      ...(a.templateId ? { templateKey: a.templateId, templateVars: a.templateVars ?? {} } : {}),
      recipients: recipients.map(
        (r) =>
          `${r.guardianKey ? `g:${r.guardianKey}` : `s:${r.staffKey}`}|${r.studentKeys.join(',')}|${r.channel}|${r.read ? 1 : 0}`,
      ),
      extraRecipients,
      extraDelivered: extraRecipients,
      extraRead,
    }
  })
}

// ── Homework and syllabus (Prompt 24) ───────────────────────────────────────────────────────────────────────────────

/** The demo family's children: their parents haven't opened any seeded homework, so "seen by" rises when they do. */
const DEMO_CHILDREN = new Set(['stu-rahul', 'stu-ananya'])

/**
 * The twelve homework posts, each with the families who have opened it ("Seen by 31 of 40 parents" is hw-1): the
 * mock's count, dealt out in roll order, skipping the Sharma children. No Done ticks: the mock starts with none.
 */
export function buildHomework() {
  return fixtureHomework.map((h) => {
    const roster = students
      .filter((s) => s.sectionId === h.sectionId && !DEMO_CHILDREN.has(s.id))
      .sort((a, b) => a.rollNo - b.rollNo)
    const count = homeworkSeenBy[h.id] ?? 0
    if (count > roster.length) throw new Error(`export-mock: ${h.id} is seen by more families than ${h.sectionId} has`)
    return {
      key: h.id,
      sectionKey: h.sectionId,
      subjectKey: h.subjectId,
      teacherKey: h.teacherId,
      title: h.title,
      description: h.description,
      dueDate: h.dueDate,
      postedAt: h.postedAt,
      ...(h.attachmentName ? { attachmentName: h.attachmentName } : {}),
      seenBy: roster.slice(0, count).map((s) => s.id),
    }
  })
}

/**
 * Priya's three Maths plans with their chapters (10-A: 20 chapters, 61% against 75% expected on 10 Sep), and the rest
 * of the school's tracked class-subjects (syllabusSnapshots), which have no chapter plan on School OS: their reported
 * figures only.
 */
export function buildSyllabusPlans() {
  const plans = fixturePlans.map((p) => ({
    key: p.id,
    sectionKey: p.sectionId,
    subjectKey: p.subjectId,
    teacherKey: p.teacherId,
    ...(p.lastUpdated ? { lastUpdated: p.lastUpdated } : {}),
    chapters: p.chapters.map((c) => ({
      key: c.id,
      title: c.title,
      targetStart: c.targetStart,
      targetEnd: c.targetEnd,
      progressPct: c.progressPct,
      ...(c.actualEnd ? { actualEnd: c.actualEnd } : {}),
      ...(c.note ? { note: c.note } : {}),
    })),
  }))
  const tracked = syllabusSnapshots.map((s) => ({
    key: `snap-${s.sectionId}-${s.subjectId}`,
    sectionKey: s.sectionId,
    subjectKey: s.subjectId,
    teacherKey: s.teacherId,
    lastUpdated: s.lastUpdated,
    tracked: { expectedPct: s.expectedPct, actualPct: s.actualPct },
    chapters: [],
  }))
  return [...plans, ...tracked]
}

// ── Exams and marks (Prompt 25) ─────────────────────────────────────────────────────────────────────────────────────

/** When the Mid-term's finished papers were submitted: the afternoon before the demo's fixed day. */
const MID_TERM_SUBMITTED_AT = '2026-09-09T16:30'

/**
 * The mock's three exams, each paper (section × subject) with the marks entered: the June Class Test (out of 20) and
 * Unit Test 1 (out of 25), published on their mock dates with every mark in, and the Mid-term in marks entry: Maths is
 * complete for 6-B and entered up to roll 32 for 10-A ("32 of 40 entered"), blank for 9-B and 8-A, and Social Science
 * is blank everywhere. The mock's exam cell counts a paper with every mark in as submitted (17 of the Mid-term's 24);
 * the API approves only what a teacher submitted (Prompt 26), so those 17 are seeded as submitted by the teacher who
 * takes the class-subject, and the exam cell still opens at 17 of 24. Priya's 10-A Maths stays a draft for her to finish.
 */
export function buildExams() {
  const classSize = new Map<string, number>()
  for (const s of students) classSize.set(s.sectionId, (classSize.get(s.sectionId) ?? 0) + 1)
  const byPaper = new Map<string, { studentKey: string; marks: number | null; absent: boolean }[]>()
  const sectionOf = new Map(students.map((s) => [s.id, s.sectionId]))
  const rollOf = new Map(students.map((s) => [s.id, s.rollNo]))
  const ordered = [...fixtureMarks].sort((a, b) => (rollOf.get(a.studentId) ?? 0) - (rollOf.get(b.studentId) ?? 0))
  for (const m of ordered) {
    if (m.marks === null && !m.absent) continue
    const k = `${m.examId}|${sectionOf.get(m.studentId)}|${m.subjectId}`
    byPaper.set(k, [
      ...(byPaper.get(k) ?? []),
      { studentKey: m.studentId, marks: m.absent ? null : m.marks, absent: m.absent },
    ])
  }
  return fixtureExams.map((e) => ({
    key: e.id,
    name: e.name,
    term: e.term,
    status: e.status,
    ...(e.status === 'published' && examPublishedOn[e.id] ? { publishedOn: examPublishedOn[e.id] } : {}),
    papers: e.sectionIds.flatMap((sectionKey) =>
      e.subjects.map((p) => {
        const marks = byPaper.get(`${e.id}|${sectionKey}|${p.subjectId}`) ?? []
        const complete = marks.length > 0 && marks.length === classSize.get(sectionKey)
        const teacher = TEACHING[sectionKey]?.[p.subjectId]
        const submitted = e.status === 'marks_entry' && complete && Boolean(teacher)
        return {
          sectionKey,
          subjectKey: p.subjectId,
          maxMarks: p.maxMarks,
          date: p.date,
          status:
            e.status === 'published' ? ('published' as const) : submitted ? ('submitted' as const) : ('draft' as const),
          ...(submitted ? { submittedByKey: teacher, submittedAt: MID_TERM_SUBMITTED_AT } : {}),
          marks,
        }
      }),
    ),
  }))
}

const HOLIDAY_KIND = { National: 'national', State: 'state', Festival: 'festival', School: 'school' } as const

/** "cr-sibling" → "sibling": the server's rule keys (the sibling rule must be keyed "sibling"). */
const ruleKey = (id: string) => id.replace(/^cr-/, '')
const categoryOf = (name: string): 'tuition' | 'transport' | 'other' =>
  name === 'Tuition' ? 'tuition' : name === 'Transport' ? 'transport' : 'other'

/**
 * Fees (Prompt 16): this year's structures (Classes 1–10, as the Structure tab sets them up), last year's (for "Copy
 * from previous year"), route fees and riders, one-time heads, the concession rules, the merit scholarships approved
 * when the year opened, and every payment the mock records, which the seed loads as payments made before School OS
 * (ledger entries, never receipts), with the receipt number the counter goes on from. The sibling discount isn't exported: account generation applies the rule.
 */
export function buildFees() {
  const plan = feeStructures[0]!.instalments
  const lastYear = academicYears[academicYears.indexOf(school.academicYear) + 1]!
  const shift = (iso: string) => `${Number(iso.slice(0, 4)) - 1}${iso.slice(4)}`
  const ruleOfName = new Map(concessionRules.map((r) => [r.name, ruleKey(r.id)]))
  return {
    accountsRaisedOn: '2026-06-01',
    structures: [
      ...feeSetup.map((f) => ({
        year: school.academicYear,
        className: f.className,
        heads: f.heads.map((h) => ({
          name: h.name,
          category: categoryOf(h.name),
          amount: h.amount,
          frequency: h.frequency,
        })),
        instalments: plan.map((i) => ({ name: i.name, dueDate: i.dueDate })),
      })),
      ...feeSetup.map((f) => ({
        year: lastYear,
        className: f.className,
        heads: (previousYearHeads[f.className] ?? []).map((h) => ({
          name: h.name,
          category: categoryOf(h.name),
          amount: h.amount,
          frequency: 'termly' as const,
        })),
        instalments: plan.map((i) => ({ name: i.name, dueDate: shift(i.dueDate) })),
      })),
    ],
    routeFees: routeFees.map((f) => {
      const route = routes.find((r) => r.id === f.routeId)!
      return { key: f.routeId, name: route.name, area: route.area, amount: f.amount }
    }),
    studentRoutes: students.flatMap((s) => (s.routeId ? [{ studentKey: s.id, routeKey: s.routeId }] : [])),
    oneTimeHeads: oneTimeFees.map((f) => ({ name: f.name, amount: f.amount, refundable: f.refundable, note: f.note })),
    concessionRules: concessionRules.map((r) => ({
      key: ruleKey(r.id),
      name: r.name,
      kind: r.kind,
      value: r.value,
      appliesTo: r.appliesTo === 'Tuition' ? ('tuition' as const) : ('all' as const),
      ...(r.cap ? { cap: r.cap } : {}),
      eligibility: r.eligibility,
      approver: r.approver.toLowerCase() as 'accountant' | 'principal' | 'admin',
      active: r.active,
      ...(r.id === 'cr-sibling' ? { automatic: 'sibling' as const } : {}),
    })),
    approvedConcessions: feeAccounts.flatMap((a) =>
      a.concessions
        .filter((c) => c.name !== 'Sibling discount')
        .map((c) => ({ studentKey: a.studentId, ruleKey: ruleOfName.get(c.name)!, amount: c.amount })),
    ),
    // Prompt 18: the three requests waiting for approval (Staff ward, Merit, Management ₹8,000).
    concessionRequests: concessionRequests
      .filter((q) => q.status === 'pending')
      .map((q) => ({
        key: q.id,
        studentKey: q.studentId,
        ruleKey: ruleKey(q.ruleId),
        amount: q.amount,
        reason: q.reason,
        requestedByName: staff.find((s) => s.id === q.requestedBy)?.name ?? 'School office',
        requestedOn: q.requestedOn,
      })),
    // Prompt 18: a late-fee rule the office can switch on (₹50 a day after 7 days' grace, at most ₹500 an instalment).
    // Off, so the demo's figures only move when someone switches it on.
    lateFeeRule: {
      kind: 'fixed' as const,
      value: 50,
      per: 'day' as const,
      graceDays: 7,
      cap: 500,
      active: false,
      effectiveFrom: `${school.academicYear.slice(0, 4)}-04-01`,
    },
    // The counter (Prompt 17) goes on from the mock's last receipt number: AY26-0335 → AY26-0336.
    receiptSeries: {
      financialYear: school.academicYear,
      lastNumber: payments.reduce((max, p) => Math.max(max, Number(p.receiptNo.split('-')[1]) || 0), 0),
    },
    priorPayments: payments
      .filter((p) => p.status === 'success')
      .map((p) => ({
        key: p.id,
        studentKey: p.studentId,
        date: p.date,
        amount: p.amount,
        mode: p.mode,
        instalment: p.head,
      })),
  }
}

export function buildAarambh() {
  const profileOf = new Map(staffProfiles.map((p) => [p.staffId, p]))
  return {
    school: {
      key: 'aarambh',
      name: school.name,
      subdomain: 'aarambh',
      // The demo school is a permanent live tenant (PLAT-8).
      lifecycleState: 'live',
      board: school.board,
      address: school.address,
      // The mock's address is in Bengaluru; it has no separate city and state fields.
      city: 'Bengaluru',
      state: 'Karnataka',
    },
    academicYears: academicYears.map((label) => ({
      label,
      ...yearRange(label),
      current: label === school.academicYear,
    })),
    bellSchedule: bellSchedule.map(({ period, startTime, endTime }) => ({ period, startTime, endTime })),
    subjects: subjects.map((s) => ({ key: s.id, name: s.name, code: s.code, shortName: s.shortName })),
    sections: [
      ...sections.map((s) => ({
        key: s.id,
        className: s.className,
        sectionName: s.sectionName,
        room: s.room,
        classTeacherKey: s.classTeacherId,
      })),
      // The rest of the school (Prompt 14): no students on School OS yet, so the console takes their head counts.
      ...otherSections().map((s) => ({
        key: s.id,
        className: s.className,
        sectionName: s.sectionName,
        ...(s.classTeacherId ? { classTeacherKey: s.classTeacherId } : {}),
      })),
    ],
    staff: staff.map((s) => {
      const p = profileOf.get(s.id)
      return {
        key: s.id,
        employeeId: s.employeeId,
        name: s.name,
        type: s.type,
        department: s.department,
        designation: s.designation,
        joiningDate: s.joiningDate,
        basicPay: s.salary.basic,
        phone: p?.phone,
        email: p?.email,
        qualification: p?.qualification,
        employmentType: p?.employmentType ?? 'Permanent',
        status: p?.status ?? 'Active',
        lastDay: p?.lastDay,
        reportingToKey: p?.reportingTo,
      }
    }),
    staffDocuments: staffDocumentFiles.map((d) => ({
      key: d.id,
      staffKey: d.staffId,
      name: d.name,
      fileName: d.fileName,
      uploadedOn: d.uploadedOn,
      masked: d.masked,
    })),
    students: students.map((s) => ({
      key: s.id,
      admissionNo: s.admissionNo,
      firstName: s.firstName,
      lastName: s.lastName,
      sectionKey: s.sectionId,
      rollNo: s.rollNo,
      dob: s.dob,
      gender: s.gender,
      house: s.house,
      apaarId: s.apaarId || undefined,
    })),
    guardians: guardians.map((g) => ({
      key: g.id,
      name: g.name,
      relation: g.relation,
      phone: g.phone,
      email: g.email,
      language: g.language,
      hasWhatsApp: g.hasWhatsApp,
    })),
    studentGuardians: students.flatMap((s) => s.guardianIds.map((guardianKey) => ({ studentKey: s.id, guardianKey }))),
    // The student file (Prompt 9): the office's notes and incidents, health records and documents.
    studentNotes: studentNotes.map((n) => ({
      key: n.id,
      studentKey: n.studentId,
      date: n.date,
      kind: n.kind,
      category: n.category,
      text: n.text,
      by: n.by,
    })),
    studentHealth: studentHealth.map((h) => ({
      studentKey: h.studentId,
      bloodGroup: h.bloodGroup,
      allergies: h.allergies,
      measurements: h.measurements,
      emergencyContact: h.emergencyContact,
    })),
    studentDocuments: studentDocuments.map((d) => ({
      key: d.id,
      studentKey: d.studentId,
      name: d.name,
      fileName: d.fileName,
      uploadedOn: d.uploadedOn,
      masked: d.masked,
    })),
    // Attendance (Prompt 13): 60 school days of morning registers, today's, and Priya's two period registers today.
    attendanceRegisters: buildRegisters(),
    // Prompt 14: today's head counts, earlier corrections, parents' leave requests and staff check-ins.
    sectionHeadcounts: buildHeadcounts(),
    attendanceCorrections: buildCorrections(),
    studentLeaves: studentLeaveRequests.map((l) => ({
      key: l.id,
      studentKey: l.studentId,
      firstDay: l.from,
      lastDay: l.to,
      reason: l.reason,
      ...(l.note ? { note: l.note } : {}),
      status: l.status === 'rejected' ? ('declined' as const) : l.status,
      appliedOn: l.appliedOn,
      guardianKey: l.appliedBy,
    })),
    // Prompt 29: the mock's payroll flags the transport crew's attendance as "not locked" (theirs comes from the bus
    // log): their days of the open payroll month are not in yet, which is what the payroll run flags.
    staffAttendance: staffAttendance
      .filter((d) => !attendanceStillOpen(d.staffId, d.date))
      .map((d) => ({
        staffKey: d.staffId,
        date: d.date,
        status: d.status as Exclude<AttendanceStatus, 'holiday'>,
        ...(d.checkIn ? { checkIn: d.checkIn } : {}),
        ...(d.checkOut ? { checkOut: d.checkOut } : {}),
        source: APP_CHECKIN_STAFF.includes(d.staffId) && d.date === TODAY_ISO ? ('app' as const) : ('device' as const),
      })),
    // The timetable (Prompt 12): the sample sections' week and their subject teachers.
    timetableSlots: timetableSlots.map((l) => ({
      sectionKey: l.sectionId,
      day: l.day,
      period: l.period,
      subjectKey: l.subjectId,
      teacherKey: l.teacherId,
      room: l.room,
    })),
    subjectTeachers: sections.flatMap((s) =>
      Object.entries(initialSubjectTeachers[s.id] ?? {}).map(([subjectKey, teacherKey]) => ({
        sectionKey: s.id,
        subjectKey,
        teacherKey,
      })),
    ),
    // Communication (Prompt 22): the six templates, HR's holiday list (the calendar's holidays are the same days, so
    // they are not repeated as events), the calendar's other events, and the twelve circulars with their read state.
    messageTemplates: COMM_TEMPLATES.map((t) => ({
      key: t.id,
      name: t.name,
      use: t.use,
      title: t.title,
      variables: t.variables,
      bodies: t.bodies,
    })),
    holidays: HOLIDAYS.map((h) => ({
      key: h.id,
      date: h.date,
      ...(h.endDate ? { endDate: h.endDate } : {}),
      name: h.name,
      kind: HOLIDAY_KIND[h.kind],
    })),
    calendarEvents: calendarEvents
      .filter((e) => e.type !== 'holiday')
      .map((e) => ({
        key: e.id,
        title: e.title,
        date: e.date,
        ...(e.endDate ? { endDate: e.endDate } : {}),
        type: e.type,
        audience: 'Whole school',
      })),
    circulars: buildCirculars(),
    // Homework and syllabus (Prompt 24).
    homework: buildHomework(),
    homeworkDone: [],
    syllabusPlans: buildSyllabusPlans(),
    // Exams and marks (Prompt 25).
    exams: buildExams(),
    // Report cards (Prompt 26): each student's co-scholastic grades and the class teacher's term remark, as the mock's
    // report card prints them.
    reportCardNotes: students.map((s) => ({
      studentKey: s.id,
      remark: termRemarks[s.id] ?? `${s.firstName} has made steady progress this term.`,
      coScholastic: coScholasticGrades[s.id] ?? [],
    })),
    // Messages, queries and the PTM (Prompt 23): the four threads (two waiting on Priya), Q-1021 and Q-1024 with the
    // team each is with, and the 12 Sep PTM with the slots other families took (10:30 is free with Priya).
    messageThreads: messageThreads.map((t) => ({
      key: t.id,
      studentKey: t.studentId,
      staffKey: t.staffId,
      guardianKey: t.guardianId,
      messages: t.messages.map((m) => ({ key: m.id, sender: m.from, authorKey: m.authorId, text: m.text, at: m.at })),
    })),
    parentQueries: parentQueries.map((q) => {
      const team = QUERY_TEAM[q.category].staffId
      const classTeacher = sections.find(
        (s) => s.id === students.find((x) => x.id === q.studentId)?.sectionId,
      )?.classTeacherId
      const assignee = q.category === 'Academics' ? classTeacher : team
      return {
        number: Number(q.id.slice(2)),
        studentKey: q.studentId,
        guardianKey: q.guardianId,
        category: q.category,
        status: q.status,
        ...(assignee ? { assigneeKey: assignee } : {}),
        raisedAt: q.createdAt,
        updatedAt: q.updatedAt,
        messages: q.messages.map((m) => ({ key: m.id, sender: m.from, author: m.author, text: m.text, at: m.at })),
      }
    }),
    ptms: [
      {
        eventKey: PTM.eventId,
        start: PTM.start,
        end: PTM.end,
        slotMinutes: PTM.slotMinutes as 15,
        teacherKeys: sections.map((s) => s.classTeacherId),
        sectionKeys: sections.map((s) => s.id),
        // The PTM circular (an-1) is its invite.
        invitedAt: announcements.find((a) => a.id === 'an-1')?.sentAt,
        bookings: Object.entries(ptmTakenSlots).flatMap(([staffKey, times]) =>
          times.map((time) => {
            const family = ptmTakenBy[`${staffKey}|${time}`]!
            return { staffKey, time, studentKey: family.studentId, guardianKey: family.guardianId }
          }),
        ),
      },
    ],
    fees: buildFees(),
    // Staff leave and claims (Prompt 28): the API's four leave types, each person's days left (the mock's balances, in
    // half days), the mock's seven leave requests (decided ones by the principal) and its eight claims (decided by the
    // principal; the paid ones went out with that month's salary, through the accountant).
    leaveTypes: DEFAULT_LEAVE_TYPES.map((t) => ({
      code: t.code,
      name: t.name,
      paid: t.paid,
      ...(t.quotaHalfDays !== null ? { quotaHalfDays: t.quotaHalfDays } : {}),
      carryForwardMaxHalfDays: t.carryForwardMaxHalfDays,
      sortOrder: t.sortOrder,
    })),
    staffLeaveBalances: staff.flatMap((s) =>
      (['CL', 'SL', 'EL'] as const).map((typeCode) => ({
        staffKey: s.id,
        typeCode,
        leftHalfDays: s.leaveBalance[typeCode] * 2,
      })),
    ),
    staffLeaveRequests: leaveRequests.map((l) => ({
      key: l.id,
      staffKey: l.staffId,
      typeCode: l.type,
      firstDay: l.from,
      lastDay: l.to,
      ...(l.halfDay ? { halfDay: true } : {}),
      reason: l.reason,
      status: l.status,
      appliedOn: l.appliedOn,
      ...(l.status !== 'pending' ? { decidedByKey: PRINCIPAL_KEY } : {}),
    })),
    staffClaims: reimbursementClaims.map((c) => ({
      number: Number(c.id.replace(/\D/g, '')),
      staffKey: c.staffId,
      type: c.type === 'Travel' ? ('travel' as const) : ('other' as const),
      amount: c.amount,
      expenseDate: c.date,
      description: c.description,
      ...(c.receiptName ? { receiptName: c.receiptName } : {}),
      status: c.status,
      submittedOn: c.submittedOn,
      ...(c.note ? { note: c.note } : {}),
      ...(c.status !== 'submitted' ? { decidedByKey: PRINCIPAL_KEY } : {}),
      ...(c.status === 'paid'
        ? {
            payout: 'payroll' as const,
            payrollMonth: c.submittedOn.slice(0, 7),
            paidOn: monthEnd(c.submittedOn.slice(0, 7)),
            paidByKey: ACCOUNTANT_KEY,
          }
        : {}),
    })),
    // Payroll (Prompt 29): everyone's structure since the year opened (HR's template, the staff record's basic pay
    // and TDS), salary accounts (made-up numbers ending in the mock's four digits; two people have given none),
    // Kiran Kumar's salary advance, and July and August as they were paid.
    salaryStructures: staff.map((s) => {
      const tds = s.salary.deductions.find((d) => d.name === 'TDS')?.amount ?? 0
      return {
        staffKey: s.id,
        templateKey: salaryAssignments.find((a) => a.staffId === s.id)!.templateId,
        effectiveMonth: PAYROLL_YEAR_START,
        basicPay: s.salary.basic,
        ...(tds ? { tdsMonthly: tds } : {}),
      }
    }),
    staffBankAccounts: staff.flatMap((s, i) => {
      const bank = STAFF_BANK[s.id]
      if (!bank) return []
      return [
        {
          staffKey: s.id,
          holderName: s.name,
          bankName: bank.bank,
          ifsc: BANK_IFSC[bank.bank] ?? 'SBIN0040512',
          // Twelve digits: a fixed, made-up prefix and the four the mock shows ("•••• 4821").
          accountNumber: `50${String(100000 + i * 7919).slice(0, 6)}${bank.accountNo.replace(/\D/g, '').slice(-4)}`,
        },
      ]
    }),
    staffLoans: Object.entries(OTHER_DEDUCTIONS).flatMap(([staffKey, lines]) =>
      lines.map((line, i) => ({
        key: `loan-${staffKey}-${i + 1}`,
        staffKey,
        kind: 'advance' as const,
        description: line.name,
        // An August advance repaid over three months from the open payroll month.
        principal: line.amount * 3,
        instalment: line.amount,
        startMonth: OPEN_PAYROLL_MONTH,
        createdOn: '2026-08-20',
        createdByKey: ACCOUNTANT_KEY,
      })),
    ),
    // Statutory (Prompt 30). MADE-UP identifiers, never a real person's: a PAN and a UAN for everyone except the two
    // the demo leaves out on purpose (Neha Joshi has no UAN yet; Joseph Mathew's PAN is the one the mock's Form 16
    // list is waiting on), so the files show their exceptions. Nobody is under ESI, so nobody has an IP number.
    staffStatutoryIds: staff.map((s, i) => ({
      staffKey: s.id,
      ...(s.id === 'stf-joseph'
        ? {}
        : { pan: `AAAPZ${String(1000 + ((i * 37) % 9000)).padStart(4, '0')}${'ABCDEFGHJK'[i % 10]}` }),
      ...(s.name === 'Neha Joshi' ? {} : { uan: `10${String(1000000000 + i * 7919).slice(0, 10)}` }),
    })),
    // The school's registrations (made up), and its own EPF rule: the platform's default leaves the pension (EPS)
    // share unset (the prompt names no figure), so the demo school enters one for the ECR to be shown.
    statutory: {
      tan: 'BLRA12345B',
      ptRegistration: 'PTR-DEMO-0001',
      rules: [
        // ESI is off by default (a school says when it is covered). The demo switches it on, as the mock applies it:
        // nobody at Aarambh is paid ₹21,000 or less, so nothing is deducted and the Statutory tab says so.
        {
          kind: 'esi' as const,
          effectiveMonth: PAYROLL_YEAR_START,
          rule: {
            enabled: true,
            employeeBp: 75,
            employerBp: 325,
            wageCeilingPaise: 2_100_000,
            rounding: 'up_rupee',
            dueDay: 15,
          },
          note: 'Demo school: ESI switched on, at the figures Prompt 30 names.',
        },
        {
          kind: 'epf' as const,
          effectiveMonth: PAYROLL_YEAR_START,
          rule: {
            enabled: true,
            employeeBp: 1200,
            employerBp: 1200,
            epsBp: 833,
            wageCeilingPaise: 1_500_000,
            wageCodes: ['basic'],
            rounding: 'nearest_rupee',
            dueDay: 15,
          },
          note: 'Demo school only: the pension share (8.33%) is entered here so the ECR can be shown. Prompt 30 names no figure for it; a real school enters its own.',
        },
      ],
    },
    payrollHistory: PAYROLL_RUNS.filter((r) => r.status === 'processed').map((r) => ({
      month: r.month,
      lockedOn: r.lockedOn!,
      payslipsOn: r.payslipsOn!,
      paidOn: r.paidOn!,
      lockedByKey: r.lockedBy ?? ACCOUNTANT_KEY,
      payslips: payslips
        .filter((p) => p.month === r.month)
        .map((p) => ({
          staffKey: p.staffId,
          earnings: p.earnings.map((l) => ({ code: PAY_CODE[l.name] ?? 'other', name: l.name, amount: l.amount })),
          deductions: p.deductions.map((l) => ({ code: PAY_CODE[l.name] ?? 'other', name: l.name, amount: l.amount })),
        })),
    })),
  }
}

/** The payroll month the mock has still to run, and the month every structure has been in force since. */
const OPEN_PAYROLL_MONTH = PAYROLL_RUNS.find((r) => r.status === 'open')!.month
const PAYROLL_YEAR_START = '2026-04'
/** The mock's payslip line names as the API's codes (shared/payroll.ts DEFAULT_SALARY_TEMPLATES). */
const PAY_CODE: Record<string, string> = {
  Basic: 'basic',
  HRA: 'hra',
  DA: 'da',
  'Transport allowance': 'ta',
  'Provident fund': 'pf',
  'Professional tax': 'pt',
  TDS: 'tds',
}
const BANK_IFSC: Record<string, string> = {
  'Canara Bank': 'CNRB0000417',
  'State Bank of India': 'SBIN0040512',
  'HDFC Bank': 'HDFC0001234',
  'ICICI Bank': 'ICIC0000628',
  'Karnataka Bank': 'KARB0000052',
}
const OPEN_ATTENDANCE_STAFF = new Set(
  staff.filter((s) => ATTENDANCE_NOT_LOCKED.includes(s.department)).map((s) => s.id),
)
const attendanceStillOpen = (staffId: string, date: string) =>
  OPEN_ATTENDANCE_STAFF.has(staffId) && date.startsWith(OPEN_PAYROLL_MONTH)

/** Who decided the mock's leave and claims, and who paid: the principal and the accountant. */
const PRINCIPAL_KEY = 'stf-meera'
const ACCOUNTANT_KEY = 'stf-shalini'
/** "2026-08" → "2026-08-31": salary day, when a claim paid with payroll went out. */
function monthEnd(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return `${month}-${String(new Date(Date.UTC(y!, m!, 0)).getUTCDate()).padStart(2, '0')}`
}

export function render(): string {
  return `${JSON.stringify(buildAarambh(), null, 2)}\n`
}

async function main() {
  // As Prettier writes JSON (format:check covers the file): short lists such as a circular's channels stay on one line.
  const output = await format(render(), { ...(await resolveConfig(OUTPUT)), parser: 'json' })
  const data = buildAarambh()
  const summary = `${data.students.length} students, ${data.guardians.length} guardians, ${data.staff.length} staff`
  if (process.argv.includes('--check')) {
    let current = ''
    try {
      current = readFileSync(OUTPUT, 'utf8').replace(/\r\n/g, '\n')
    } catch {
      // missing: reported below
    }
    if (current !== output) {
      console.error(`server/db/seed/aarambh.json is out of date with src/mock. Run: npm run seed:export`)
      process.exit(1)
    }
    console.log(`server/db/seed/aarambh.json matches src/mock (${summary})`)
    return
  }
  writeFileSync(OUTPUT, output)
  console.log(`wrote server/db/seed/aarambh.json (${summary})`)
}

// Only when run as the tool (scripts/seed/fee-figures.ts imports buildAarambh).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
