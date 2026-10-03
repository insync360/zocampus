// Drizzle definitions of the tables migration 0015 creates (Prompt 14): head counts for sections still on paper,
// student leave requests and staff attendance. The migration is the source of truth (constraints, RLS, grants); these
// must match its columns. School tables: only reachable through withSchool.
import { date, pgTable, primaryKey, smallint, text, time, timestamp, uuid } from 'drizzle-orm/pg-core'
import { LEAVE_STATUSES, STAFF_DAY_SOURCES, STAFF_DAY_STATUSES } from '@shared/attendance-office'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })
const audit = {
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
}

export const sectionHeadcounts = pgTable('section_headcounts', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  sectionId: uuid('section_id').notNull(),
  headcountDate: date('headcount_date').notNull(),
  present: smallint('present').notNull(),
  total: smallint('total').notNull(),
  recordedBy: uuid('recorded_by'),
  recordedByStaffId: uuid('recorded_by_staff_id'),
  recordedByName: text('recorded_by_name').notNull(),
  recordedAt: timestamptz('recorded_at').notNull(),
  ...audit,
})

export const studentLeaveRequests = pgTable('student_leave_requests', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  studentId: uuid('student_id').notNull(),
  fromDate: date('from_date').notNull(),
  toDate: date('to_date').notNull(),
  reason: text('reason').notNull(),
  note: text('note'),
  status: text('status', { enum: LEAVE_STATUSES }).notNull(),
  appliedBy: uuid('applied_by'),
  appliedByGuardianId: uuid('applied_by_guardian_id'),
  appliedByName: text('applied_by_name').notNull(),
  appliedAt: timestamptz('applied_at').notNull(),
  decidedBy: uuid('decided_by'),
  decidedByStaffId: uuid('decided_by_staff_id'),
  decidedByName: text('decided_by_name'),
  decidedAt: timestamptz('decided_at'),
  ...audit,
})

export const staffAttendance = pgTable(
  'staff_attendance',
  {
    schoolId: uuid('school_id').notNull(),
    staffId: uuid('staff_id').notNull(),
    attendanceDate: date('attendance_date').notNull(),
    status: text('status', { enum: STAFF_DAY_STATUSES }).notNull(),
    checkIn: time('check_in', { precision: 0 }),
    checkOut: time('check_out', { precision: 0 }),
    source: text('source', { enum: STAFF_DAY_SOURCES }).notNull(),
    reason: text('reason'),
    recordedBy: uuid('recorded_by'),
    recordedByName: text('recorded_by_name'),
    recordedAt: timestamptz('recorded_at').notNull(),
    ...audit,
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.staffId, t.attendanceDate] })],
)

export const attendanceOfficeSchema = { sectionHeadcounts, studentLeaveRequests, staffAttendance }
