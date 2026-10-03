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
import { fileURLToPath } from 'node:url'
import { academicYears, bellSchedule, school, sections, subjects, TODAY_ISO } from '@/mock/data/school'
import { staff } from '@/mock/data/staff'
import { staffDocumentFiles, staffProfiles } from '@/mock/data/staffRecords'
import { studentDocuments, studentHealth, studentNotes } from '@/mock/data/studentRecords'
import { attendanceRecords, guardians, studentLeaveRequests, students } from '@/mock/data/students'
import { staffAttendance } from '@/mock/data/staff'
import { schoolSections } from '@/mock/data/console'
import { APP_CHECKIN_STAFF, seededAttendanceAudit } from '@/mock/data/attendanceConsole'
import type { AttendanceStatus } from '@/mock/types'
import { timetableSlots } from '@/mock/data/timetable'
import { initialSubjectTeachers } from '@/mock/data/timetableConsole'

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
    staffAttendance: staffAttendance.map((d) => ({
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
  }
}

export function render(): string {
  return `${JSON.stringify(buildAarambh(), null, 2)}\n`
}

function main() {
  const output = render()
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

main()
