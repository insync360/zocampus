// Rows in the attendance tables (Prompt 13: attendance_registers, attendance_marks, attendance_corrections) for a
// leak-suite school, written as the API writes them: inside withSchool, as app_user.
import { sql } from 'drizzle-orm'
import { attendanceCorrections, attendanceMarks, attendanceRegisters } from '../../../db/attendance-schema'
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
  })
  return { registerId }
}
