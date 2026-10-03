// Drizzle definitions of the attendance tables created by migration 0013 (Prompt 13): registers, marks and
// corrections. The migration is the source of truth (constraints, RLS, grants); these must match its columns.
// School tables: only reachable through withSchool.
import { date, jsonb, pgTable, primaryKey, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { MARK_STATUSES, type MarkChange } from '@shared/attendance'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })
const audit = {
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
}

export const attendanceRegisters = pgTable('attendance_registers', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  sectionId: uuid('section_id').notNull(),
  registerDate: date('register_date').notNull(),
  /** null: the morning (daily) register. */
  period: smallint('period'),
  submittedBy: uuid('submitted_by'),
  submittedByStaffId: uuid('submitted_by_staff_id'),
  submittedByName: text('submitted_by_name').notNull(),
  submittedAt: timestamptz('submitted_at').notNull(),
  submissionKey: uuid('submission_key'),
  ...audit,
})

export const attendanceMarks = pgTable(
  'attendance_marks',
  {
    schoolId: uuid('school_id').notNull(),
    registerId: uuid('register_id').notNull(),
    studentId: uuid('student_id').notNull(),
    status: text('status', { enum: MARK_STATUSES }).notNull(),
    ...audit,
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.registerId, t.studentId] })],
)

export const attendanceCorrections = pgTable('attendance_corrections', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  registerId: uuid('register_id').notNull(),
  reason: text('reason').notNull(),
  changes: jsonb('changes').$type<MarkChange[]>().notNull(),
  /** null: a correction the seed loaded (0015), which names only the staff member. */
  correctedBy: uuid('corrected_by'),
  correctedByStaffId: uuid('corrected_by_staff_id'),
  correctedByName: text('corrected_by_name').notNull(),
  correctedAt: timestamptz('corrected_at').notNull(),
})

export const attendanceSchema = { attendanceRegisters, attendanceMarks, attendanceCorrections }
