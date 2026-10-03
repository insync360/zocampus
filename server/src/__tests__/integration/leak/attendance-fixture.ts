// Rows in the attendance tables (Prompt 13: attendance_registers, attendance_marks, attendance_corrections; Prompt 14:
// section_headcounts, student_leave_requests, staff_attendance) for a leak-suite school, written as the API writes
// them: inside withSchool, as app_user.
import { sql } from 'drizzle-orm'
import { attendanceCorrections, attendanceMarks, attendanceRegisters } from '../../../db/attendance-schema'
import { sectionHeadcounts, staffAttendance, studentLeaveRequests } from '../../../db/attendance-office-schema'
import type { Database } from '../../../db/pool'
import { withSchool } from '../../../db/school-scope'
import { uuidv7 } from '../../../lib/uuid'

export async function loadAttendanceFixture(
  app: Database,
  schoolId: string,
  userId: string,
): Promise<{ registerId: string }> {
  const registerId = uuidv7()
  await withSchool(app, schoolId, async ({ tx }) => {
    const { rows } = await tx.execute<{ section_id: string; student_id: string }>(
      sql`SELECT section_id, student_id FROM enrolments WHERE status = 'active' ORDER BY section_id, student_id LIMIT 1`,
    )
    const { section_id: sectionId, student_id: studentId } = rows[0]!
    await tx.insert(attendanceRegisters).values({
      id: registerId,
      schoolId,
      sectionId,
      registerDate: '2026-09-10',
      period: null,
      submittedBy: userId,
      submittedByName: 'Leak Fixture',
      submittedAt: new Date('2026-09-10T03:25:00Z'),
      submissionKey: uuidv7(),
    })
    await tx.insert(attendanceMarks).values({ schoolId, registerId, studentId, status: 'absent' })
    await tx.insert(attendanceCorrections).values({
      id: uuidv7(),
      schoolId,
      registerId,
      reason: 'Marked wrongly',
      changes: [{ studentId, from: 'present', to: 'absent' }],
      correctedBy: userId,
      correctedByName: 'Leak Fixture',
      correctedAt: new Date('2026-09-10T07:40:00Z'),
    })
    const { rows: staffRows } = await tx.execute<{ id: string }>(sql`SELECT id FROM staff ORDER BY id LIMIT 1`)
    const staffId = staffRows[0]!.id
    await tx.insert(sectionHeadcounts).values({
      id: uuidv7(),
      schoolId,
      sectionId,
      headcountDate: '2026-09-09',
      present: 30,
      total: 32,
      recordedBy: userId,
      recordedByName: 'Leak Fixture',
      recordedAt: new Date('2026-09-09T03:30:00Z'),
    })
    await tx.insert(studentLeaveRequests).values({
      id: uuidv7(),
      schoolId,
      studentId,
      fromDate: '2026-09-11',
      toDate: '2026-09-11',
      reason: 'Sick',
      status: 'pending',
      appliedBy: userId,
      appliedByName: 'Leak Fixture',
      appliedAt: new Date('2026-09-10T02:30:00Z'),
    })
    await tx.insert(staffAttendance).values({
      schoolId,
      staffId,
      attendanceDate: '2026-09-10',
      status: 'present',
      checkIn: '08:10',
      source: 'app',
      recordedAt: new Date('2026-09-10T02:40:00Z'),
    })
  })
  return { registerId }
}
