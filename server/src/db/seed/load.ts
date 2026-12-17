// Loads a seed school: the schools row as platform_app (withPlatform), then everything else as app_user inside
// withSchool, so the seed goes through exactly the isolation the API uses. Idempotent: ids are derived from the
// record keys (ids.ts) and every insert is an upsert, so a second run leaves the same rows and values (only
// updated_at moves, and one audit entry is added). With `reset`, the school's rows are deleted and loaded again in
// the same transaction, so a failed load leaves the school as it was (the schools row and audit_log stay).
import { count, getTableColumns, getTableName, sql, type SQL } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import type { Database } from '../pool'
import { withPlatform, withSchool, type PlatformDatabase, type SchoolTx } from '../school-scope'
import * as t from '../core-schema'
import { studentDocuments, studentHealth, studentNotes } from '../people-schema'
import { holidays, messageTemplates, schoolSetupSteps } from '../onboarding-schema'
import { admissionLeadNotes, admissionLeads, admissionVisits } from '../admissions-schema'
import {
  hostelAllotments,
  hostelBeds,
  hostelBuildings,
  hostelFeeCategories,
  hostelFloors,
  hostelRollcallCorrections,
  hostelRollcallMarks,
  hostelRollcalls,
  hostelRollcallSubmissions,
  hostelRooms,
  hostelWardens,
} from '../hostel-schema'
import { staffInvites, userRoles } from '../auth-schema'
import { importBatches, importRecords, importRows } from '../imports-schema'
import { notifications, pushDevices, pushSubscriptions } from '../notifications-schema'
import { attendanceCorrections, attendanceMarks, attendanceRegisters } from '../attendance-schema'
import { sectionHeadcounts, staffAttendance, studentLeaveRequests } from '../attendance-office-schema'
import { fieldPermissions, rolePermissions } from '../permissions-schema'
import { substitutions, subjectTeachers, timetableSettings, timetableSlots } from '../timetable-schema'
import { calendarEvents, circularRecipients, circulars } from '../circulars-schema'
import { homework, homeworkDone, homeworkReads, syllabusChapters, syllabusPlans } from '../learning-schema'
import { messageThreads, parentQueries, ptmBookings, ptmSetups, queryMessages, threadMessages } from '../threads-schema'
import {
  bankDeposits,
  concessionDecisions,
  concessionRequests,
  concessionRules,
  dayClosings,
  feeAccountNotes,
  feeAccounts,
  feeHeads,
  feePayments,
  feeReceiptCancellations,
  feeReceipts,
  feeRefundDecisions,
  feeReminderRuns,
  feeReminders,
  feeRefunds,
  feeStructures,
  instalments,
  lateFeeRules,
  ledgerEntries,
  oneTimeHeads,
  routeFees,
  studentRoutes,
} from '../fees-schema'
import { loadFees } from './fees'
import {
  gatewayAccounts,
  gatewayEvents,
  gatewayMismatchResolutions,
  gatewayMismatches,
  gatewayOrders,
  gatewayPayments,
  gatewayReconciliationRuns,
  gatewaySettlements,
  simGatewayPayments,
} from '../payments-schema'
import { loadExams } from './exams'
import { loadHr } from './hr'
import { loadPayroll } from './payroll'
import { loadPrivacy } from './privacy'
import {
  consentEvents,
  dataRequests,
  privacyExports,
  privacySettings,
  retentionRules,
  retentionRuns,
} from '../privacy-schema'
import type { AuthSecrets } from '../../auth/crypto'
import {
  payrollAdjustments,
  payrollRuns,
  payslipLines,
  payslips,
  payslipStatutory,
  salaryTemplates,
  salaryTemplateVersions,
  schoolStatutorySettings,
  staffStatutoryIds,
  staffTdsEntries,
  statutoryRules,
  staffBankAccounts,
  staffLoans,
  staffSalaryStructures,
} from '../payroll-schema'
import { leaveBalanceEntries, leaveTypes, staffClaims, staffLeaveDays, staffLeaveRequests } from '../hr-schema'
import {
  rolloverDecisions,
  rolloverFeeCarries,
  rolloverRuns,
  studentCertificates,
  studentLifecycleEvents,
} from '../lifecycle-schema'
import {
  examPapers,
  exams,
  markModerations,
  marks as examMarks,
  pastMarks,
  reportCardNotes,
  reportCards,
} from '../exams-schema'
import { seedDefaultPermissions } from '../../permissions/defaults'
import { uuidv7 } from '../../lib/uuid'
import { seedId } from './ids'
import { seedDataSchema, type SeedData } from './data'

export interface LoadResult {
  schoolId: string
  /** Rows the school has in each table after loading (as the school itself sees them, through RLS). */
  counts: Record<string, number>
}

/** The school's id for a seed key; stable across runs. */
export const schoolIdFor = (schoolKey: string) => seedId(schoolKey, 'school')

/** "+91 98450 22187" → "+919845022187" (E.164, as the database stores phones). */
export function toE164(phone: string): string {
  const compact = phone.replace(/[\s()-]/g, '')
  if (!/^\+[1-9]\d{7,14}$/.test(compact)) throw new Error(`Not an international phone number: ${phone}`)
  return compact
}

const STAFF_STATUS = { Active: 'active', 'On probation': 'on_probation', 'Notice period': 'notice_period' } as const
const EMPLOYMENT = { Permanent: 'permanent', Probation: 'probation', Contract: 'contract' } as const

/** ON CONFLICT ... DO UPDATE SET every listed column to the incoming value. */
function incoming<T extends PgTable>(table: T, keys: (keyof T['_']['columns'])[]): Record<string, SQL> {
  const columns = getTableColumns(table) as Record<string, { name: string }>
  return Object.fromEntries(keys.map((k) => [k, sql.raw(`excluded.${columns[k as string]!.name}`)]))
}

export async function loadSchool(
  app: Database,
  platform: PlatformDatabase,
  input: SeedData,
  {
    now = new Date(),
    reset = false,
    secrets,
  }: {
    now?: Date
    reset?: boolean
    /** Seals the seed's salary bank accounts (Prompt 29). Without it they are not loaded. */
    secrets?: AuthSecrets
  } = {},
): Promise<LoadResult & { deleted?: Record<string, number> }> {
  const data = seedDataSchema.parse(input)
  const schoolKey = data.school.key
  const id = (kind: string, key: string) => seedId(schoolKey, `${kind}:${key}`)
  const schoolId = schoolIdFor(schoolKey)

  await withPlatform(platform, async (tx) => {
    const s = data.school
    await tx
      .insert(t.schools)
      .values({
        id: schoolId,
        name: s.name,
        subdomain: s.subdomain,
        lifecycleState: s.lifecycleState,
        board: s.board,
        address: s.address ?? null,
        city: s.city ?? null,
        state: s.state ?? null,
        gstin: s.gstin ?? null,
        isDemo: s.isDemo ?? false,
        plan: s.plan ?? null,
        monthlyPricePaise: s.monthlyPricePaise ?? null,
        goLiveOn: s.goLiveOn ?? null,
      })
      .onConflictDoUpdate({
        target: t.schools.id,
        // The lifecycle state and the demo flag are set when the school is created and never by a re-seed: the
        // lifecycle moves only through transition_school (migration 0006), and platform_app can't change is_demo. A
        // re-seed fills a missing plan or price but never overwrites one (the plan is the platform's to change).
        set: {
          ...incoming(t.schools, ['name', 'subdomain', 'board', 'address', 'city', 'state', 'gstin']),
          plan: sql`coalesce(${t.schools.plan}, excluded.plan)`,
          monthlyPricePaise: sql`coalesce(${t.schools.monthlyPricePaise}, excluded.monthly_price_paise)`,
          // A reset also forgets the school's own settings.
          ...(reset ? { settings: {} } : {}),
        },
      })
    // The permission table (Prompt 6), written by platform_app as onboarding will: missing cells are added, the
    // school's own choices kept. A reset puts the defaults back only once the reload has succeeded (below).
    await seedDefaultPermissions(tx, schoolId)
  })

  const loaded = await withSchool(app, schoolId, async ({ tx }) => {
    const deleted = reset ? await deleteSchoolRows(tx, schoolId) : undefined
    // A school that was rolled over (Prompt 34) is no longer the school this file describes: its seeded year is
    // archived and read-only, so a plain re-seed can't put its rows back. Only a reset restores the seeded year.
    const { rows: archived } = await tx.execute<{ label: string }>(
      sql`SELECT label FROM academic_years WHERE archived_at IS NOT NULL ORDER BY starts_on DESC LIMIT 1`,
    )
    if (archived[0]) {
      throw new Error(
        `${data.school.name} has been rolled over (${archived[0].label} is archived): seed it with --reset to restore the seeded year`,
      )
    }
    const current = data.academicYears.find((y) => y.current) ?? data.academicYears[0]!
    const currentYearId = id('year', current.label)
    const sectionId = (key: string) => id('section', `${current.label}:${key}`)

    await tx
      .insert(t.academicYears)
      .values(
        data.academicYears.map((y) => ({
          id: id('year', y.label),
          schoolId,
          label: y.label,
          startsOn: y.startsOn,
          endsOn: y.endsOn,
          isCurrent: y.current,
        })),
      )
      .onConflictDoUpdate({
        target: t.academicYears.id,
        set: incoming(t.academicYears, ['startsOn', 'endsOn', 'isCurrent']),
      })

    const classNames = [...new Set(data.sections.map((s) => s.className))]
    await tx
      .insert(t.classes)
      .values(
        classNames.map((name) => ({
          id: id('class', name),
          schoolId,
          name,
          sortOrder: Number.isFinite(Number(name)) ? Number(name) : 0,
        })),
      )
      .onConflictDoUpdate({ target: t.classes.id, set: incoming(t.classes, ['name', 'sortOrder']) })

    if (data.subjects.length) {
      await tx
        .insert(t.subjects)
        .values(
          data.subjects.map((s) => ({
            id: id('subject', s.key),
            schoolId,
            name: s.name,
            code: s.code,
            shortName: s.shortName ?? null,
          })),
        )
        .onConflictDoUpdate({ target: t.subjects.id, set: incoming(t.subjects, ['name', 'code', 'shortName']) })
    }

    if (data.bellSchedule.length) {
      await tx
        .insert(t.bellPeriods)
        .values(
          data.bellSchedule.map((p) => ({
            id: id('period', String(p.period)),
            schoolId,
            period: p.period,
            startsAt: p.startTime,
            endsAt: p.endTime,
          })),
        )
        .onConflictDoUpdate({
          target: t.bellPeriods.id,
          set: incoming(t.bellPeriods, ['period', 'startsAt', 'endsAt']),
        })
    }

    // One statement, so reporting_to can point at any staff member in the file (checked at the end of it).
    await tx
      .insert(t.staff)
      .values(
        data.staff.map((s) => ({
          id: id('staff', s.key),
          schoolId,
          employeeId: s.employeeId,
          name: s.name,
          staffType: s.type === 'teaching' ? ('teaching' as const) : ('non_teaching' as const),
          department: s.department ?? null,
          designation: s.designation ?? null,
          phone: s.phone ? toE164(s.phone) : null,
          email: s.email ?? null,
          qualification: s.qualification ?? null,
          joiningDate: s.joiningDate,
          employmentType: EMPLOYMENT[s.employmentType],
          status: STAFF_STATUS[s.status],
          lastWorkingDay: s.lastDay ?? null,
          reportingToId: s.reportingToKey ? id('staff', s.reportingToKey) : null,
          basicPayPaise: s.basicPay === undefined ? null : s.basicPay * 100,
        })),
      )
      .onConflictDoUpdate({
        target: t.staff.id,
        set: incoming(t.staff, [
          'employeeId',
          'name',
          'staffType',
          'department',
          'designation',
          'phone',
          'email',
          'qualification',
          'joiningDate',
          'employmentType',
          'status',
          'lastWorkingDay',
          'reportingToId',
          'basicPayPaise',
        ]),
      })

    if (data.staffDocuments.length) {
      await tx
        .insert(t.staffDocuments)
        .values(
          data.staffDocuments.map((d) => {
            const docId = id('staff-document', d.key)
            const staffId = id('staff', d.staffKey)
            return {
              id: docId,
              schoolId,
              staffId,
              docType: d.name,
              fileName: d.fileName,
              // The demo has no real files; the key is where an upload would live in the private bucket.
              fileKey: d.uploadedOn ? `schools/${schoolId}/staff/${staffId}/${docId}/${d.fileName}` : null,
              contentType: d.uploadedOn ? 'application/pdf' : null,
              maskedValue: d.masked ?? null,
              uploadedAt: d.uploadedOn ? new Date(`${d.uploadedOn}T10:00:00+05:30`) : null,
            }
          }),
        )
        .onConflictDoUpdate({
          target: t.staffDocuments.id,
          set: incoming(t.staffDocuments, [
            'docType',
            'fileName',
            'fileKey',
            'contentType',
            'maskedValue',
            'uploadedAt',
          ]),
        })
    }

    await tx
      .insert(t.sections)
      .values(
        data.sections.map((s) => ({
          // Sections belong to a year: the mock's sections are this year's.
          id: sectionId(s.key),
          schoolId,
          academicYearId: currentYearId,
          classId: id('class', s.className),
          name: s.sectionName,
          room: s.room ?? null,
          classTeacherId: s.classTeacherKey ? id('staff', s.classTeacherKey) : null,
        })),
      )
      .onConflictDoUpdate({
        target: t.sections.id,
        set: incoming(t.sections, ['academicYearId', 'classId', 'name', 'room', 'classTeacherId']),
      })

    await tx
      .insert(t.students)
      .values(
        data.students.map((s) => ({
          id: id('student', s.key),
          schoolId,
          admissionNo: s.admissionNo,
          firstName: s.firstName,
          lastName: s.lastName || null,
          dob: s.dob,
          gender: s.gender,
          house: s.house ?? null,
          apaarId: s.apaarId || null,
        })),
      )
      .onConflictDoUpdate({
        target: t.students.id,
        set: incoming(t.students, ['admissionNo', 'firstName', 'lastName', 'dob', 'gender', 'house', 'apaarId']),
      })

    await tx
      .insert(t.guardians)
      .values(
        data.guardians.map((g) => ({
          id: id('guardian', g.key),
          schoolId,
          name: g.name,
          phone: toE164(g.phone),
          email: g.email ?? null,
          language: g.language,
          hasWhatsapp: g.hasWhatsApp,
        })),
      )
      .onConflictDoUpdate({
        target: t.guardians.id,
        set: incoming(t.guardians, ['name', 'phone', 'email', 'language', 'hasWhatsapp']),
      })

    const relationOf = new Map(data.guardians.map((g) => [g.key, g.relation]))
    const firstGuardian = new Map<string, string>()
    for (const link of data.studentGuardians) {
      if (!firstGuardian.has(link.studentKey)) firstGuardian.set(link.studentKey, link.guardianKey)
    }
    await tx
      .insert(t.studentGuardians)
      .values(
        data.studentGuardians.map((l) => ({
          schoolId,
          studentId: id('student', l.studentKey),
          guardianId: id('guardian', l.guardianKey),
          relation: relationOf.get(l.guardianKey) ?? ('guardian' as const),
          isPrimary: firstGuardian.get(l.studentKey) === l.guardianKey,
        })),
      )
      .onConflictDoUpdate({
        target: [t.studentGuardians.schoolId, t.studentGuardians.studentId, t.studentGuardians.guardianId],
        set: incoming(t.studentGuardians, ['relation', 'isPrimary']),
      })

    await tx
      .insert(t.enrolments)
      .values(
        data.students.map((s) => ({
          id: id('enrolment', `${s.key}:${current.label}`),
          schoolId,
          studentId: id('student', s.key),
          academicYearId: currentYearId,
          sectionId: sectionId(s.sectionKey),
          rollNo: s.rollNo,
          status: 'active' as const,
          startsOn: current.startsOn,
        })),
      )
      .onConflictDoUpdate({ target: t.enrolments.id, set: incoming(t.enrolments, ['sectionId', 'rollNo', 'startsOn']) })

    // The student file (Prompt 9). Notes and documents have their own keys; a health record is one per student.
    if (data.studentNotes.length) {
      await tx
        .insert(studentNotes)
        .values(
          data.studentNotes.map((n) => ({
            id: id('student-note', n.key),
            schoolId,
            studentId: id('student', n.studentKey),
            noteDate: n.date,
            kind: n.kind,
            category: n.category,
            body: n.text,
            createdBy: null,
            byName: n.by,
          })),
        )
        .onConflictDoUpdate({
          target: studentNotes.id,
          set: incoming(studentNotes, ['noteDate', 'kind', 'category', 'body', 'byName']),
        })
    }
    if (data.studentHealth.length) {
      await tx
        .insert(studentHealth)
        .values(
          data.studentHealth.map((h) => ({
            schoolId,
            studentId: id('student', h.studentKey),
            bloodGroup: h.bloodGroup,
            allergies: h.allergies,
            measurements: h.measurements,
            emergencyName: h.emergencyContact.name || null,
            emergencyRelation: h.emergencyContact.relation || null,
            emergencyPhone: h.emergencyContact.phone ? toE164(h.emergencyContact.phone) : null,
          })),
        )
        .onConflictDoUpdate({
          target: [studentHealth.schoolId, studentHealth.studentId],
          set: incoming(studentHealth, [
            'bloodGroup',
            'allergies',
            'measurements',
            'emergencyName',
            'emergencyRelation',
            'emergencyPhone',
          ]),
        })
    }
    if (data.studentDocuments.length) {
      await tx
        .insert(studentDocuments)
        .values(
          data.studentDocuments.map((d) => {
            const docId = id('student-document', d.key)
            const studentId = id('student', d.studentKey)
            const isImage = /\.(jpe?g|png)$/i.test(d.fileName)
            return {
              id: docId,
              schoolId,
              studentId,
              docType: d.name,
              fileName: d.fileName,
              // The demo has no real files; the key is where an upload would live in the private bucket.
              fileKey: d.uploadedOn ? `schools/${schoolId}/students/${studentId}/${docId}/${d.fileName}` : null,
              contentType: d.uploadedOn ? (isImage ? 'image/jpeg' : 'application/pdf') : null,
              maskedValue: d.masked ?? null,
              uploadedAt: d.uploadedOn ? new Date(`${d.uploadedOn}T10:00:00+05:30`) : null,
            }
          }),
        )
        .onConflictDoUpdate({
          target: studentDocuments.id,
          set: incoming(studentDocuments, [
            'docType',
            'fileName',
            'fileKey',
            'contentType',
            'maskedValue',
            'uploadedAt',
          ]),
        })
    }

    // Attendance registers (Prompt 13): who marked each and when; a student not listed in `marks` was present.
    if (data.attendanceRegisters.length) {
      const nameOf = new Map(data.staff.map((s) => [s.key, s.name]))
      const sectionStudents = new Map<string, string[]>()
      for (const s of data.students)
        sectionStudents.set(s.sectionKey, [...(sectionStudents.get(s.sectionKey) ?? []), s.key])
      const registers = data.attendanceRegisters.map((r) => ({
        id: id('attendance-register', `${r.sectionKey}:${r.date}:${r.period ?? 'day'}`),
        source: r,
      }))
      for (let i = 0; i < registers.length; i += SEED_CHUNK) {
        await tx
          .insert(attendanceRegisters)
          .values(
            registers.slice(i, i + SEED_CHUNK).map(({ id: registerId, source: r }) => ({
              id: registerId,
              schoolId,
              sectionId: sectionId(r.sectionKey),
              registerDate: r.date,
              period: r.period ?? null,
              submittedBy: null,
              submittedByStaffId: id('staff', r.markedByKey),
              submittedByName: nameOf.get(r.markedByKey) ?? 'Class teacher',
              submittedAt: new Date(`${r.date}T${r.markedAt}:00+05:30`),
              submissionKey: null,
            })),
          )
          // A register is never updated (app_user has no UPDATE on it): a re-seed keeps the registers it finds, and a
          // slot someone has since marked through the API keeps that register.
          .onConflictDoNothing()
      }
      const { rows: present } = await tx.execute<{ id: string }>(
        sql`SELECT id FROM attendance_registers WHERE id = ANY(${sql.param(registers.map((r) => r.id))}::uuid[])`,
      )
      const seeded = new Set(present.map((r) => r.id))
      const marks = registers
        .filter((r) => seeded.has(r.id))
        .flatMap(({ id: registerId, source: r }) =>
          (sectionStudents.get(r.sectionKey) ?? []).map((studentKey) => ({
            schoolId,
            registerId,
            studentId: id('student', studentKey),
            status: r.marks[studentKey] ?? ('present' as const),
          })),
        )
      for (let i = 0; i < marks.length; i += SEED_CHUNK * 4) {
        await tx
          .insert(attendanceMarks)
          .values(marks.slice(i, i + SEED_CHUNK * 4))
          // A mark a correction changed stays as corrected (its correction row says so): only missing marks are added.
          .onConflictDoNothing()
      }
    }

    // Prompt 14. Corrections the mock's history records (absent → late on a morning register), by the class teacher.
    // Their marks are already as corrected. A re-seed adds missing ones only.
    if (data.attendanceCorrections.length) {
      const nameOf = new Map(data.staff.map((s) => [s.key, s.name]))
      await tx
        .insert(attendanceCorrections)
        .values(
          data.attendanceCorrections.map((k) => ({
            id: id('attendance-correction', k.key),
            schoolId,
            registerId: id('attendance-register', `${k.sectionKey}:${k.date}:${k.period ?? 'day'}`),
            reason: k.reason,
            changes: k.changes.map((ch) => ({
              studentId: id('student', ch.studentKey),
              from: ch.before,
              to: ch.after,
            })),
            correctedBy: null,
            correctedByStaffId: id('staff', k.byKey),
            correctedByName: nameOf.get(k.byKey) ?? 'Class teacher',
            correctedAt: new Date(`${k.date}T${k.at}:00+05:30`),
          })),
        )
        .onConflictDoNothing()
    }
    // Head counts of the sections still on paper. A re-count made through the API stays.
    if (data.sectionHeadcounts.length) {
      await tx
        .insert(sectionHeadcounts)
        .values(
          data.sectionHeadcounts.map((h) => ({
            id: id('headcount', `${h.sectionKey}:${h.date}`),
            schoolId,
            sectionId: sectionId(h.sectionKey),
            headcountDate: h.date,
            present: h.present,
            total: h.total,
            recordedBy: null,
            recordedByStaffId: h.markedByKey ? id('staff', h.markedByKey) : null,
            recordedByName: h.markedByName,
            recordedAt: new Date(`${h.date}T${h.markedAt}:00+05:30`),
          })),
        )
        .onConflictDoNothing()
    }
    // Parents' leave requests: applied in the morning, a decided one decided by the class teacher that evening. A
    // decision made through the API stays.
    if (data.studentLeaves.length) {
      const guardianName = new Map(data.guardians.map((g) => [g.key, g.name]))
      const sectionOfStudent = new Map(data.students.map((st) => [st.key, st.sectionKey]))
      const teacherOf = new Map(data.sections.map((sec) => [sec.key, sec.classTeacherKey]))
      const staffName = new Map(data.staff.map((st) => [st.key, st.name]))
      await tx
        .insert(studentLeaveRequests)
        .values(
          data.studentLeaves.map((l) => {
            const teacher = teacherOf.get(sectionOfStudent.get(l.studentKey) ?? '')
            const decided = l.status !== 'pending'
            return {
              id: id('student-leave', l.key),
              schoolId,
              studentId: id('student', l.studentKey),
              fromDate: l.firstDay,
              toDate: l.lastDay,
              reason: l.reason,
              note: l.note ?? null,
              status: l.status,
              appliedBy: null,
              appliedByGuardianId: id('guardian', l.guardianKey),
              appliedByName: guardianName.get(l.guardianKey) ?? 'Parent',
              appliedAt: new Date(`${l.appliedOn}T08:00:00+05:30`),
              decidedBy: null,
              decidedByStaffId: decided && teacher ? id('staff', teacher) : null,
              decidedByName: decided ? (teacher ? (staffName.get(teacher) ?? 'Class teacher') : 'Class teacher') : null,
              decidedAt: decided ? new Date(`${l.appliedOn}T17:00:00+05:30`) : null,
            }
          }),
        )
        .onConflictDoNothing()
    }
    // Staff days from the devices and the app. A check-in or manual entry made through the API stays.
    if (data.staffAttendance.length) {
      const days = data.staffAttendance.map((d) => ({
        schoolId,
        staffId: id('staff', d.staffKey),
        attendanceDate: d.date,
        status: d.status,
        checkIn: d.checkIn ?? null,
        checkOut: d.checkOut ?? null,
        source: d.source,
        reason: null,
        recordedBy: null,
        recordedByName: null,
        recordedAt: new Date(`${d.date}T${d.checkOut ?? d.checkIn ?? '09:00'}:00+05:30`),
      }))
      for (let i = 0; i < days.length; i += SEED_CHUNK) {
        await tx
          .insert(staffAttendance)
          .values(days.slice(i, i + SEED_CHUNK))
          .onConflictDoNothing()
      }
    }

    // The timetable (Prompt 12). Loaded only into a year that has none yet: once the office edits the week its lessons
    // have new ids, so a re-seed keeps the school's own timetable (like its permission table); --reset (above) emptied
    // it, so a reset loads the seed's week again.
    const [{ placed } = { placed: 0 }] = await tx
      .select({ placed: count() })
      .from(timetableSlots)
      .where(sql`${timetableSlots.academicYearId} = ${currentYearId}`)
    if (data.timetableSlots.length && !placed) {
      await tx.insert(timetableSlots).values(
        data.timetableSlots.map((l) => ({
          id: id('lesson', `${current.label}:${l.sectionKey}:${l.day}:${l.period}`),
          schoolId,
          academicYearId: currentYearId,
          sectionId: sectionId(l.sectionKey),
          day: l.day,
          period: l.period,
          subjectId: id('subject', l.subjectKey),
          teacherId: id('staff', l.teacherKey),
          room: l.room ?? null,
        })),
      )
    }
    const [{ mapped } = { mapped: 0 }] = await tx
      .select({ mapped: count() })
      .from(subjectTeachers)
      .where(sql`${subjectTeachers.sectionId} IN (SELECT id FROM sections WHERE academic_year_id = ${currentYearId})`)
    // Likewise the subject teachers: only into a year that has none, so mappings the office removed stay removed.
    if (data.subjectTeachers.length && !mapped) {
      await tx
        .insert(subjectTeachers)
        .values(
          data.subjectTeachers.map((m) => ({
            schoolId,
            sectionId: sectionId(m.sectionKey),
            subjectId: id('subject', m.subjectKey),
            teacherId: id('staff', m.teacherKey),
          })),
        )
        .onConflictDoNothing()
    }

    // Communication (Prompt 22). Loaded only where missing, so a re-seed keeps the school's own edits (a template's
    // wording, HR's holidays, read receipts) the way the permission table is kept.
    if (data.messageTemplates.length) {
      await tx
        .insert(messageTemplates)
        .values(
          data.messageTemplates.map((m) => ({
            id: id('template', m.key),
            schoolId,
            key: m.key,
            name: m.name,
            useNote: m.use || null,
            title: m.title,
            variables: m.variables,
            bodies: m.bodies,
          })),
        )
        .onConflictDoNothing()
    }
    if (data.holidays.length) {
      await tx
        .insert(holidays)
        .values(
          data.holidays.map((h) => ({
            id: id('holiday', h.key),
            schoolId,
            academicYearId: currentYearId,
            startsOn: h.date,
            endsOn: h.endDate ?? h.date,
            name: h.name,
            kind: h.kind,
          })),
        )
        .onConflictDoNothing()
    }
    if (data.calendarEvents.length) {
      await tx
        .insert(calendarEvents)
        .values(
          data.calendarEvents.map((e) => ({
            id: id('calendar-event', e.key),
            schoolId,
            title: e.title,
            eventType: e.type,
            startsOn: e.date,
            endsOn: e.endDate ?? e.date,
            audience: e.audience,
            createdBy: null,
          })),
        )
        .onConflictDoNothing()
    }
    if (data.circulars.length) {
      const { rows: templateRows } = await tx.execute<{ id: string; key: string }>(
        sql`SELECT id, key FROM message_templates`,
      )
      const templateOf = new Map(templateRows.map((t) => [t.key, t.id]))
      const at = (local: string) => new Date(`${local}:00+05:30`)
      await tx
        .insert(circulars)
        .values(
          data.circulars.map((c) => ({
            id: id('circular', c.key),
            schoolId,
            title: c.title,
            body: c.body,
            audienceKind: c.audienceKind,
            audienceValue: c.audienceValue ?? null,
            audienceLabel: c.audienceLabel,
            channels: c.channels,
            templateId: c.templateKey ? (templateOf.get(c.templateKey) ?? null) : null,
            templateVars: c.templateKey ? c.templateVars : {},
            attachmentName: c.attachmentName ?? null,
            status: 'sent' as const,
            sentAt: at(c.sentAt),
            // Seeded history: nothing is left to hand to the gateway.
            dispatchedAt: at(c.sentAt),
            dispatchSettledAt: at(c.sentAt),
            batchIds: [],
            createdBy: null,
            sentByName: c.sentBy,
            extraRecipients: c.extraRecipients,
            extraDelivered: c.extraDelivered,
            extraRead: c.extraRead,
          })),
        )
        .onConflictDoNothing()
      const recipients = data.circulars.flatMap((c) =>
        c.recipients.map((r) => ({
          id: id('circular-recipient', `${c.key}:${r.guardianKey ?? r.staffKey}`),
          schoolId,
          circularId: id('circular', c.key),
          kind: r.staffKey ? ('staff' as const) : ('parent' as const),
          guardianId: r.guardianKey ? id('guardian', r.guardianKey) : null,
          staffId: r.staffKey ? id('staff', r.staffKey) : null,
          studentIds: r.studentKeys.map((k) => id('student', k)),
          channel: r.channel,
          // Delivered before the school was on ZoCampus (seed/data.ts): no message_log rows of their own.
          deliveredAt: at(c.sentAt),
          readAt: r.read ? at(c.sentAt) : null,
        })),
      )
      for (let i = 0; i < recipients.length; i += SEED_CHUNK) {
        await tx
          .insert(circularRecipients)
          .values(recipients.slice(i, i + SEED_CHUNK))
          .onConflictDoNothing()
      }
    }

    // Homework and syllabus (Prompt 24): the homework with who has opened it (one guardian per family: the student's
    // first) and the Done ticks; the plans with their chapters. Inserts only: a re-seed keeps the school's own posts,
    // reads, ticks and progress (as the timetable's week, a reset loads them again).
    if (data.homework.length) {
      const istAt = (local: string) => new Date(`${local}:00+05:30`)
      await tx
        .insert(homework)
        .values(
          data.homework.map((h) => ({
            id: id('homework', h.key),
            schoolId,
            sectionId: sectionId(h.sectionKey),
            subjectId: id('subject', h.subjectKey),
            teacherId: id('staff', h.teacherKey),
            title: h.title,
            description: h.description,
            dueOn: h.dueDate,
            postedOn: h.postedAt.slice(0, 10),
            postedAt: istAt(h.postedAt),
            attachmentName: h.attachmentName ?? null,
            createdBy: null,
          })),
        )
        .onConflictDoNothing()
      const firstGuardian = new Map<string, string>()
      for (const link of data.studentGuardians) {
        if (!firstGuardian.has(link.studentKey)) firstGuardian.set(link.studentKey, link.guardianKey)
      }
      const reads = data.homework.flatMap((h) =>
        h.seenBy.flatMap((studentKey) => {
          const guardianKey = firstGuardian.get(studentKey)
          if (!guardianKey) throw new Error(`seed: ${studentKey} has no guardian to have seen ${h.key}`)
          return [
            {
              schoolId,
              homeworkId: id('homework', h.key),
              studentId: id('student', studentKey),
              guardianId: id('guardian', guardianKey),
              readAt: istAt(h.postedAt),
            },
          ]
        }),
      )
      for (let i = 0; i < reads.length; i += SEED_CHUNK) {
        await tx
          .insert(homeworkReads)
          .values(reads.slice(i, i + SEED_CHUNK))
          .onConflictDoNothing()
      }
      if (data.homeworkDone.length) {
        const postedOf = new Map(data.homework.map((h) => [h.key, h.postedAt]))
        await tx
          .insert(homeworkDone)
          .values(
            data.homeworkDone.map((d) => ({
              schoolId,
              homeworkId: id('homework', d.homeworkKey),
              studentId: id('student', d.studentKey),
              guardianId: null,
              doneAt: istAt(postedOf.get(d.homeworkKey) ?? '2026-04-01T00:00'),
            })),
          )
          .onConflictDoNothing()
      }
    }
    if (data.syllabusPlans.length) {
      await tx
        .insert(syllabusPlans)
        .values(
          data.syllabusPlans.map((p) => ({
            id: id('syllabus-plan', p.key),
            schoolId,
            sectionId: sectionId(p.sectionKey),
            subjectId: id('subject', p.subjectKey),
            teacherId: id('staff', p.teacherKey),
            lastUpdatedOn: p.lastUpdated ?? null,
            trackedExpectedPct: p.tracked?.expectedPct ?? null,
            trackedActualPct: p.tracked?.actualPct ?? null,
            createdBy: null,
          })),
        )
        .onConflictDoNothing()
      const chapters = data.syllabusPlans.flatMap((p) =>
        p.chapters.map((c, i) => ({
          id: id('syllabus-chapter', c.key),
          schoolId,
          planId: id('syllabus-plan', p.key),
          position: i + 1,
          title: c.title,
          targetStart: c.targetStart,
          targetEnd: c.targetEnd,
          actualEnd: c.progressPct >= 100 ? (c.actualEnd ?? c.targetEnd) : null,
          progressPct: c.progressPct,
          note: c.note ?? null,
        })),
      )
      for (let i = 0; i < chapters.length; i += SEED_CHUNK) {
        await tx
          .insert(syllabusChapters)
          .values(chapters.slice(i, i + SEED_CHUNK))
          .onConflictDoNothing()
      }
    }

    // Exams, papers and marks (Prompt 25), and their report cards (Prompt 26): loaded where missing, like homework.
    {
      const sectionOf = new Map(data.students.map((s) => [s.key, s.sectionKey]))
      await loadExams({ tx, schoolId }, data.exams, data.reportCardNotes, {
        id,
        sectionId,
        sectionOfStudent: (studentKey) => sectionOf.get(studentKey),
        currentYearId,
        nowMs: now.getTime(),
      })
    }

    // Staff leave and claims (Prompt 28): types, the balance ledger, requests and claims, loaded where missing.
    await loadHr({ tx, schoolId }, data, {
      id,
      currentYear: { id: currentYearId, startsOn: current.startsOn, endsOn: current.endsOn },
    })

    // Payroll (Prompt 29): templates, structures, bank accounts, loans and the months paid before ZoCampus.
    await loadPayroll({ tx, schoolId }, data, { id, secrets })

    // Privacy (Prompt 35): the grievance officer and the seed guardians' consent answers, where missing.
    await loadPrivacy({ tx, schoolId }, data, { id, yearStartsOn: current.startsOn })

    // Messages, queries and PTMs (Prompt 23). Loaded only where missing (a re-seed keeps the school's own messages,
    // replies and bookings), like the circulars above.
    {
      const at = (local: string) => new Date(`${local}:00+05:30`)
      for (const thread of data.messageThreads) {
        const last = thread.messages[thread.messages.length - 1]!
        // The parent's messages the teacher hasn't answered yet are unread on her side.
        let waiting = 0
        for (const m of [...thread.messages].reverse()) {
          if (m.sender !== 'parent') break
          waiting += 1
        }
        await tx
          .insert(messageThreads)
          .values({
            id: id('thread', thread.key),
            schoolId,
            studentId: id('student', thread.studentKey),
            staffId: id('staff', thread.staffKey),
            guardianId: id('guardian', thread.guardianKey),
            lastMessageAt: at(last.at),
            lastFrom: last.sender,
            staffUnread: waiting,
          })
          .onConflictDoNothing()
        // The child and teacher may have a thread already (written in the app before this thread was seeded): its
        // messages go there.
        const [existing] = await tx
          .select({ id: messageThreads.id })
          .from(messageThreads)
          .where(
            sql`${messageThreads.studentId} = ${id('student', thread.studentKey)} AND ${messageThreads.staffId} = ${id('staff', thread.staffKey)}`,
          )
        const threadId = existing?.id ?? id('thread', thread.key)
        await tx
          .insert(threadMessages)
          .values(
            thread.messages.map((m) => ({
              id: id('thread-message', m.key),
              schoolId,
              threadId,
              sender: m.sender,
              guardianId: m.sender === 'parent' ? id('guardian', m.authorKey) : null,
              staffId: m.sender === 'staff' ? id('staff', m.authorKey) : null,
              body: m.text,
              sentAt: at(m.at),
            })),
          )
          .onConflictDoNothing()
      }
      for (const q of data.parentQueries) {
        const queryId = id('parent-query', String(q.number))
        const firstReply = q.messages.find((m) => m.sender === 'school')
        await tx
          .insert(parentQueries)
          .values({
            id: queryId,
            schoolId,
            number: q.number,
            studentId: id('student', q.studentKey),
            guardianId: id('guardian', q.guardianKey),
            category: q.category,
            status: q.status,
            assigneeStaffId: q.assigneeKey ? id('staff', q.assigneeKey) : null,
            raisedAt: at(q.raisedAt),
            lastActivityAt: at(q.updatedAt),
            firstReplyAt: firstReply ? at(firstReply.at) : null,
            resolvedAt: q.status === 'resolved' ? at(q.updatedAt) : null,
          })
          .onConflictDoNothing()
        await tx
          .insert(queryMessages)
          .values(
            q.messages.map((m) => ({
              id: id('query-message', m.key),
              schoolId,
              queryId,
              sender: m.sender,
              authorName: m.author,
              body: m.text,
              sentAt: at(m.at),
            })),
          )
          .onConflictDoNothing()
      }
      for (const ptm of data.ptms) {
        const ptmId = id('ptm', ptm.eventKey)
        await tx
          .insert(ptmSetups)
          .values({
            id: ptmId,
            schoolId,
            eventId: id('calendar-event', ptm.eventKey),
            startsAt: ptm.start,
            endsAt: ptm.end,
            slotMinutes: ptm.slotMinutes,
            teacherIds: ptm.teacherKeys.map((k) => id('staff', k)),
            sectionIds: ptm.sectionKeys.map(sectionId),
            invitedAt: ptm.invitedAt ? at(ptm.invitedAt) : null,
          })
          .onConflictDoNothing()
        if (ptm.bookings.length) {
          // Booked before the school was on ZoCampus (booked_by is null): the console shows them, not "in the app".
          await tx
            .insert(ptmBookings)
            .values(
              ptm.bookings.map((b) => ({
                id: id('ptm-booking', `${ptm.eventKey}:${b.staffKey}:${b.time}`),
                schoolId,
                ptmId,
                staffId: id('staff', b.staffKey),
                slotTime: b.time,
                studentId: id('student', b.studentKey),
                guardianId: id('guardian', b.guardianKey),
                bookedAt: ptm.invitedAt ? at(ptm.invitedAt) : now,
              })),
            )
            .onConflictDoNothing()
        }
      }
    }

    // Fees (Prompt 16): structures, routes, rules, every enrolled student's account (through the API's own
    // generation) and the payments made before ZoCampus.
    if (data.fees) {
      await loadFees({ tx, schoolId }, data.fees, {
        id,
        yearId: (label) => id('year', label),
        currentYear: { label: current.label, startsOn: current.startsOn },
        classId: (name) => id('class', name),
      })
    }

    const counts = await countRows(tx)
    // Append-only: every load leaves its own entry.
    await tx.insert(t.auditLog).values({
      id: uuidv7(now.getTime()),
      schoolId,
      occurredAt: now,
      actorType: 'system',
      action: 'seed.load',
      entityType: 'school',
      entityId: schoolId,
      after: counts,
    })
    counts.audit_log = (counts.audit_log ?? 0) + 1
    return { schoolId, counts, ...(deleted ? { deleted } : {}) }
  })
  // After the reload, so a failed reload leaves the permissions (and the audit log) as they were. app_user can't
  // delete the table, so the reset above left it; this puts the defaults back and audits that it did.
  if (reset) await withPlatform(platform, (tx) => seedDefaultPermissions(tx, schoolId, { reset: true }))
  return loaded
}

/** Rows per insert statement for the larger seed tables (well under Postgres's 65,535 parameters). */
const SEED_CHUNK = 500

// Children before parents, so every foreign key is satisfied as rows go.
/** The fee tables, children first: deleted under the purge (migration 0017's guard is on each). */
const FEE_TABLES = [
  ledgerEntries,
  feeRefundDecisions,
  feeRefunds,
  concessionDecisions,
  concessionRequests,
  lateFeeRules,
  feeReceiptCancellations,
  feeReceipts,
  bankDeposits,
  dayClosings,
  // Online payments (Prompt 19): a mismatch's resolution names the fee payment it posted; the fee payments name
  // their gateway payments; the gateway's records name the orders, the orders the fee accounts and gateway accounts.
  gatewayMismatchResolutions,
  gatewayMismatches,
  feePayments,
  gatewaySettlements,
  gatewayPayments,
  gatewayEvents,
  simGatewayPayments,
  gatewayOrders,
  gatewayReconciliationRuns,
  gatewayAccounts,
  feeAccounts,
  studentRoutes,
  instalments,
  feeHeads,
  feeStructures,
  routeFees,
  oneTimeHeads,
  concessionRules,
] as const

/**
 * The payroll tables deleted under app.payroll_purge (migration 0029), children first: lines name payslips, claims,
 * adjustments and loans; adjustments the run that applied them; structures and versions their template.
 */
const PAYROLL_TABLES = [
  // Migration 0032: each payslip's statutory record first (it names the payslip).
  payslipStatutory,
  payslipLines,
  payslips,
  payrollAdjustments,
  payrollRuns,
  staffLoans,
  staffSalaryStructures,
  staffBankAccounts,
  // Migration 0032: TDS entries and identifiers (they name the staff), the school's own rules and registrations.
  staffTdsEntries,
  staffStatutoryIds,
  statutoryRules,
  schoolStatutorySettings,
  salaryTemplateVersions,
  salaryTemplates,
] as const

/** The exam tables deleted under app.exam_purge (migration 0026), children first. */
const EXAM_TABLES = [reportCards, reportCardNotes, markModerations, examMarks, examPapers, exams] as const

/**
 * The student lifecycle's and the rollover's records (Prompt 34, migration 0033), children first: a carried balance
 * names its ledger entry and accounts, a certificate its event, an event its enrolments and its rollover. Deleted, like
 * every row of an archived year, under app.year_purge (deleteSchoolRows sets it for the whole reset).
 */
const LIFECYCLE_TABLES = [rolloverFeeCarries, studentCertificates, studentLifecycleEvents, rolloverDecisions] as const

const RESET_ORDER = [
  // Admissions leads (native app Phase 4) first: they name the staff and students deleted below; their visits and notes
  // name them, so those first. Leads and visits are permanent to the app (anonymised, never deleted); a reset deletes
  // them under 0033's year purge, which deleteSchoolRows asks for (migration 0046). Visit photos stay in the file store
  // like every other upload a reset leaves; the admissions retention job sweeps photos that no visit names.
  admissionVisits,
  admissionLeadNotes,
  admissionLeads,
  // Hostel (Dec 2026): allotments name the students and beds deleted below; the wardens name the staff; beds, rooms
  // and floors before the buildings they are in. The layout is retired and allotments are closed, never deleted, in
  // the app; a reset deletes them under the same year purge (migrations 0051 and 0052's guards). The night roll calls
  // (0053) name the buildings and students: their corrections, marks and the phones' submissions first.
  hostelRollcallCorrections,
  hostelRollcallMarks,
  hostelRollcallSubmissions,
  hostelRollcalls,
  hostelAllotments,
  hostelWardens,
  hostelBeds,
  hostelRooms,
  // Task 7: the fee categories the rooms named.
  hostelFeeCategories,
  hostelFloors,
  hostelBuildings,
  // Privacy (Prompt 35) first of all: requests name their export, and all three name students and guardians. The
  // school's privacy settings and retention periods go too, so a reset puts the seed's back.
  dataRequests,
  privacyExports,
  consentEvents,
  retentionRuns,
  retentionRules,
  privacySettings,
  // Prompt 34 first of all: the carried balances name the ledger entries and accounts deleted next, and the
  // lifecycle's history names the students and enrolments.
  ...LIFECYCLE_TABLES,
  // Fees (Prompt 16): the ledger first (it refers to accounts, instalments, rules and import batches), deleted
  // wholesale under the ledger's one documented bypass (migration 0017: app.ledger_purge for this school, which must be
  // the demo school, a training sandbox or a draft school; deleteSchoolRows sets it just for this table), then what it
  // refers to. The counter's records (Prompt 17) between: the ledger names the payments, the payments the accounts.
  // Prompt 18's refunds, concession requests and late-fee rules right after the ledger (it names them; they name the
  // receipts, payments, accounts, rules and the year). Prompt 20's reminders first of all: they name the accounts and
  // instalments, and nothing names them (not financial records: no purge needed).
  feeReminders,
  feeReminderRuns,
  // Hostel (Task 7): the office's notes on the accounts deleted below.
  feeAccountNotes,
  ledgerEntries,
  feeRefundDecisions,
  feeRefunds,
  concessionDecisions,
  concessionRequests,
  lateFeeRules,
  feeReceiptCancellations,
  feeReceipts,
  bankDeposits,
  dayClosings,
  // Online payments (Prompt 19): a mismatch's resolution names the fee payment it posted; the fee payments name
  // their gateway payments; the gateway's records name the orders, the orders the fee accounts and gateway accounts.
  gatewayMismatchResolutions,
  gatewayMismatches,
  feePayments,
  gatewaySettlements,
  gatewayPayments,
  gatewayEvents,
  simGatewayPayments,
  gatewayOrders,
  gatewayReconciliationRuns,
  gatewayAccounts,
  feeAccounts,
  studentRoutes,
  instalments,
  feeHeads,
  feeStructures,
  routeFees,
  oneTimeHeads,
  concessionRules,
  // Notifications (Prompt 15): the bell's items are about the people deleted below; devices subscribe again at the
  // next sign-in.
  notifications,
  pushSubscriptions,
  pushDevices,
  // Messages, queries and PTM bookings (Prompt 23) name students, guardians and staff; PTM setups name their calendar
  // event (so before calendarEvents).
  threadMessages,
  messageThreads,
  queryMessages,
  parentQueries,
  ptmBookings,
  ptmSetups,
  // Circulars (Prompt 22): recipients name guardians, staff and their circular; circulars name templates.
  circularRecipients,
  circulars,
  calendarEvents,
  // Homework and syllabus (Prompt 24): reads and ticks name students and guardians; homework and plans name sections,
  // subjects and staff; chapters name their plan.
  homeworkDone,
  homeworkReads,
  homework,
  syllabusChapters,
  syllabusPlans,
  // Exams (Prompts 25 and 26): report cards, their notes and the moderation trail name the exams, papers and students;
  // marks name students and their paper; papers name sections, subjects and staff. Deleted under the exam records' one
  // documented bypass (migration 0026: app.exam_purge for this school, which must be the demo school, a training
  // sandbox or a draft school; deleteSchoolRows sets it around these tables). Past marks name students and subjects.
  reportCards,
  reportCardNotes,
  markModerations,
  examMarks,
  examPapers,
  exams,
  pastMarks,
  // Imports first (their rows refer to their batch; nothing refers to them).
  importRecords,
  importRows,
  importBatches,
  // Attendance (Prompt 13): corrections and marks refer to their register; registers to sections, students and staff.
  attendanceCorrections,
  attendanceMarks,
  attendanceRegisters,
  // Prompt 14: head counts refer to sections, leave requests to students, guardians and staff, staff days to staff.
  sectionHeadcounts,
  studentLeaveRequests,
  staffAttendance,
  // Staff leave and claims (Prompt 28): the days and the ledger name their request; requests and claims name staff,
  // a leave type and the year. The ledger and the claims have a delete guard (migration 0027): only a school whose
  // data isn't real (demo, training, draft) can be reset once it has any.
  // Payroll (Prompt 29) before them: payslip lines name the claims. Locked runs, payslips, loans and adjustments are
  // permanent records, deleted under their own documented bypass (migration 0029: app.payroll_purge for this school,
  // which must be the demo school, a training sandbox or a draft school; deleteSchoolRows sets it around these).
  ...PAYROLL_TABLES,
  staffLeaveDays,
  leaveBalanceEntries,
  staffLeaveRequests,
  staffClaims,
  leaveTypes,
  // The timetable (Prompt 12) refers to sections, subjects, staff and the year.
  substitutions,
  timetableSlots,
  subjectTeachers,
  timetableSettings,
  // Sign-in (Prompt 5): who is who in the school. The people (users) are platform-level and stay; the seed's demo
  // users are linked again after a reset.
  staffInvites,
  userRoles,
  // Onboarding and the school's own setup (Prompt 8): holidays reference academic_years, so before them.
  schoolSetupSteps,
  holidays,
  messageTemplates,
  studentNotes,
  studentHealth,
  studentDocuments,
  t.enrolments,
  t.studentGuardians,
  t.students,
  t.guardians,
  t.sections,
  t.staffDocuments,
  t.staff,
  t.bellPeriods,
  t.subjects,
  t.classes,
  // A rollover names the two years it went between (Prompt 34).
  rolloverRuns,
  t.academicYears,
] as const

/** Deletes the school's rows (as the school itself, through RLS). The schools row and audit_log stay. */
// staff.user_id goes with the staff rows.
export function resetSchool(app: Database, schoolId: string): Promise<Record<string, number>> {
  return withSchool(app, schoolId, ({ tx }) => deleteSchoolRows(tx, schoolId))
}

async function deleteSchoolRows(tx: SchoolTx, schoolId: string): Promise<Record<string, number>> {
  const deleted: Record<string, number> = {}
  // A school that was rolled over has an archived year, whose rows are read-only, and the lifecycle's history and
  // certificates are permanent records (migration 0033): this transaction may delete this school's only while the
  // purge is asked for, and only if its records aren't real (the demo school, a training sandbox, a draft school).
  await tx.execute(sql`SELECT set_config('app.year_purge', ${schoolId}, true)`)
  for (const table of RESET_ORDER) {
    // The fee ledger is append-only; its trigger lets this transaction delete this school's rows only while the
    // purge is asked for, and only if the school's fee data isn't real money (demo, training, draft). Any other school
    // with ledger entries can't be reset: the delete fails and the whole reset rolls back.
    if (table === FEE_TABLES[0]) await tx.execute(sql`SELECT set_config('app.ledger_purge', ${schoolId}, true)`)
    // Published marks, the moderation trail and report cards are guarded the same way (migration 0026): this
    // transaction may delete this school's only while the purge is asked for, and only if its results aren't real.
    if (table === EXAM_TABLES[0]) await tx.execute(sql`SELECT set_config('app.exam_purge', ${schoolId}, true)`)
    if (table === PAYROLL_TABLES[0]) await tx.execute(sql`SELECT set_config('app.payroll_purge', ${schoolId}, true)`)
    const result = await tx.delete(table)
    if (table === PAYROLL_TABLES[PAYROLL_TABLES.length - 1])
      await tx.execute(sql`SELECT set_config('app.payroll_purge', '', true)`)
    if (table === FEE_TABLES[FEE_TABLES.length - 1])
      await tx.execute(sql`SELECT set_config('app.ledger_purge', '', true)`)
    if (table === EXAM_TABLES[EXAM_TABLES.length - 1])
      await tx.execute(sql`SELECT set_config('app.exam_purge', '', true)`)
    deleted[tableName(table)] = result.rowCount ?? 0
  }
  await tx.execute(sql`SELECT set_config('app.year_purge', '', true)`)
  return deleted
}

const COUNTED = [...RESET_ORDER, rolePermissions, fieldPermissions, t.auditLog] as const

async function countRows(tx: SchoolTx): Promise<Record<string, number>> {
  const counts: Record<string, number> = {}
  for (const table of COUNTED) {
    const [row] = await tx.select({ n: count() }).from(table as PgTable)
    counts[tableName(table)] = row?.n ?? 0
  }
  return counts
}

const tableName = (table: PgTable) => getTableName(table)

/** The tables a reset empties (seed.test.ts: every school table is here or in RESET_KEEPS). */
export const RESET_TABLES: readonly string[] = RESET_ORDER.map((table) => getTableName(table))

/** School tables a reset leaves alone, and why. */
export const RESET_KEEPS: Record<string, string> = {
  audit_log: 'append-only: the record of what happened, including the reset itself',
  message_log: 'append-only: what the message gateway did (Prompt 11)',
  messaging_spend_holds: 'transient cap reservations of dispatches in flight (Prompt 21): each expires within the hour',
  role_permissions: 'the permission table: a reset puts the defaults back through write_default_permissions',
  field_permissions: 'the permission table: as role_permissions',
  handover_checklist: 'the platform team’s go-live checklist (Prompt 11): written only by set_handover_item',
  number_series: 'the gapless receipt, TC and invoice counters: never deleted, so a number is never issued twice',
  support_grants: 'the record of who asked to view the school and what became of it (Prompt 33): never deleted',
  support_sessions: 'the support views opened under those grants: never deleted',
  support_tickets: 'tickets raised with the platform team: a permanent record (they name accounts, not staff rows)',
  support_ticket_messages: 'the tickets’ conversations: append-only',
  platform_notice_schools: 'which schools a platform notice is for: the platform’s rows, not the school’s to delete',
}
