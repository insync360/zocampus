// Drizzle definitions of the tables migration 0021 creates (homework and syllabus plans, Prompt 24). The migration is
// the source of truth (constraints, RLS, grants); these must match its columns. School tables: only reachable through
// withSchool. The learning code writes them with SQL (server/src/learning); the seed loads them through these.
import { date, integer, pgTable, primaryKey, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

export const homework = pgTable('homework', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  sectionId: uuid('section_id').notNull(),
  subjectId: uuid('subject_id').notNull(),
  teacherId: uuid('teacher_id').notNull(),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  dueOn: date('due_on', { mode: 'string' }).notNull(),
  postedOn: date('posted_on', { mode: 'string' }).notNull(),
  postedAt: timestamptz('posted_at').notNull(),
  attachmentName: text('attachment_name'),
  attachmentKey: text('attachment_key'),
  attachmentType: text('attachment_type'),
  attachmentSize: integer('attachment_size'),
  createdBy: uuid('created_by'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

export const homeworkReads = pgTable(
  'homework_reads',
  {
    schoolId: uuid('school_id').notNull(),
    homeworkId: uuid('homework_id').notNull(),
    studentId: uuid('student_id').notNull(),
    guardianId: uuid('guardian_id').notNull(),
    readAt: timestamptz('read_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.homeworkId, t.studentId, t.guardianId] })],
)

export const homeworkDone = pgTable(
  'homework_done',
  {
    schoolId: uuid('school_id').notNull(),
    homeworkId: uuid('homework_id').notNull(),
    studentId: uuid('student_id').notNull(),
    guardianId: uuid('guardian_id'),
    doneAt: timestamptz('done_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.homeworkId, t.studentId] })],
)

export const syllabusPlans = pgTable('syllabus_plans', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  sectionId: uuid('section_id').notNull(),
  subjectId: uuid('subject_id').notNull(),
  teacherId: uuid('teacher_id').notNull(),
  lastUpdatedOn: date('last_updated_on', { mode: 'string' }),
  trackedExpectedPct: smallint('tracked_expected_pct'),
  trackedActualPct: smallint('tracked_actual_pct'),
  createdBy: uuid('created_by'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

export const syllabusChapters = pgTable('syllabus_chapters', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  planId: uuid('plan_id').notNull(),
  position: smallint('position').notNull(),
  title: text('title').notNull(),
  targetStart: date('target_start', { mode: 'string' }).notNull(),
  targetEnd: date('target_end', { mode: 'string' }).notNull(),
  actualEnd: date('actual_end', { mode: 'string' }),
  progressPct: smallint('progress_pct').notNull().default(0),
  note: text('note'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

export const learningSchema = { homework, homeworkReads, homeworkDone, syllabusPlans, syllabusChapters }
