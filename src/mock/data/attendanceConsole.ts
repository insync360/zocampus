// Attendance console fixtures: earlier corrections (so the audit isn't empty) and who checks in by app.
// Each seeded correction matches the attendance fixture: the record shows "late" today because it was corrected.
import type { AttendanceAuditNote } from '../types'
import { sections, TODAY_ISO } from './school'
import { staff } from './staff'
import { attendanceRecords, students } from './students'

const REASONS = ['Arrived at 9:20 with a note from the parent', 'Came in after the Route 2 bus broke down', 'Was at the inter-house trials during the register']
const sectionOf = (studentId: string) => students.find((s) => s.id === studentId)?.sectionId ?? ''
const classTeacher = (sectionId: string) => staff.find((s) => s.id === sections.find((x) => x.id === sectionId)?.classTeacherId)?.name ?? 'Class teacher'

function seed(): AttendanceAuditNote[] {
  const late = attendanceRecords
    .filter((r) => r.status === 'late' && r.period === undefined && r.date >= '2026-08-17' && r.date < TODAY_ISO)
    .sort((a, b) => b.date.localeCompare(a.date) || a.studentId.localeCompare(b.studentId))
  // Rahul's late mark on 2 Sep, then the latest one in each other sample section.
  const picks = [late.find((r) => r.studentId === 'stu-rahul' && r.date === '2026-09-02'), ...sections.filter((s) => s.id !== 'sec-10a').map((s) => late.find((r) => sectionOf(r.studentId) === s.id))]
  return picks
    .filter((r): r is NonNullable<typeof r> => Boolean(r))
    .map((r, i) => ({ id: `audit-seed-${i + 1}`, studentId: r.studentId, date: r.date, from: 'absent', to: 'late', reason: REASONS[i % REASONS.length], by: classTeacher(sectionOf(r.studentId)), at: '09:40' }))
}

/** Corrections made before today: absent → late, by the class teacher. */
export const seededAttendanceAudit: AttendanceAuditNote[] = seed()

/** Staff who check in from the app (geofenced); everyone else uses the biometric devices. */
export const APP_CHECKIN_STAFF = ['stf-priya']
