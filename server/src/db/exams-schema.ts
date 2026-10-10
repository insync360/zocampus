// Drizzle definitions of the tables migrations 0023 and 0026 create (exams, papers, marks and last year's marks, Prompt
// 25; the moderation trail, report-card notes and the frozen report cards, Prompt 26). The migrations are the source of
// truth (constraints, RLS, grants, the marks lock and the state-machine triggers); these must match their columns.
// School tables: only reachable through withSchool. The exams code writes them with SQL (server/src/exams); the seed
// and the import of last year's marks load them through these. numeric marks come back as strings.
import {
  bigint,
  boolean,
  date,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

export const exams = pgTable('exams', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  academicYearId: uuid('academic_year_id').notNull(),
  name: text('name').notNull(),
  term: text('term').notNull(),
  status: text('status', { enum: ['draft', 'marks_entry', 'moderation', 'published'] })
    .notNull()
    .default('draft'),
  publishedOn: date('published_on', { mode: 'string' }),
  createdBy: uuid('created_by'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

export const examPapers = pgTable('exam_papers', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  examId: uuid('exam_id').notNull(),
  sectionId: uuid('section_id').notNull(),
  subjectId: uuid('subject_id').notNull(),
  maxMarks: smallint('max_marks').notNull(),
  paperOn: date('paper_on', { mode: 'string' }).notNull(),
  status: text('status', { enum: ['draft', 'submitted', 'moderated', 'approved', 'published'] })
    .notNull()
    .default('draft'),
  submittedBy: uuid('submitted_by'),
  submittedByUser: uuid('submitted_by_user'),
  submittedAt: timestamptz('submitted_at'),
  decidedBy: uuid('decided_by'),
  decidedByUser: uuid('decided_by_user'),
  decidedByRole: text('decided_by_role', { enum: ['admin', 'principal'] }),
  decidedAt: timestamptz('decided_at'),
  sentBackBy: uuid('sent_back_by'),
  sentBackByUser: uuid('sent_back_by_user'),
  sentBackAt: timestamptz('sent_back_at'),
  sentBackReason: text('sent_back_reason'),
  changedInModeration: boolean('changed_in_moderation').notNull().default(false),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

export const marks = pgTable(
  'marks',
  {
    schoolId: uuid('school_id').notNull(),
    paperId: uuid('paper_id').notNull(),
    studentId: uuid('student_id').notNull(),
    marks: numeric('marks', { precision: 4, scale: 1 }),
    absent: boolean('absent').notNull().default(false),
    enteredBy: uuid('entered_by'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.paperId, t.studentId] })],
)

export const pastMarks = pgTable('past_marks', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  studentId: uuid('student_id').notNull(),
  academicYear: text('academic_year').notNull(),
  examName: text('exam_name').notNull(),
  subjectId: uuid('subject_id').notNull(),
  marks: numeric('marks', { precision: 4, scale: 1 }),
  absent: boolean('absent').notNull().default(false),
  maxMarks: smallint('max_marks').notNull(),
  className: text('class_name'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

export const markModerations = pgTable('mark_moderations', {
  id: uuid('id').primaryKey(),
  seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
  schoolId: uuid('school_id').notNull(),
  paperId: uuid('paper_id').notNull(),
  studentId: uuid('student_id').notNull(),
  kind: text('kind', { enum: ['moderation', 'correction'] }).notNull(),
  hadMark: boolean('had_mark').notNull(),
  oldMarks: numeric('old_marks', { precision: 4, scale: 1 }),
  oldAbsent: boolean('old_absent'),
  newMarks: numeric('new_marks', { precision: 4, scale: 1 }),
  newAbsent: boolean('new_absent').notNull(),
  reason: text('reason').notNull(),
  byUser: uuid('by_user').notNull(),
  byStaff: uuid('by_staff'),
  at: timestamptz('at').notNull().defaultNow(),
})

export const reportCardNotes = pgTable(
  'report_card_notes',
  {
    schoolId: uuid('school_id').notNull(),
    examId: uuid('exam_id').notNull(),
    studentId: uuid('student_id').notNull(),
    remark: text('remark').notNull().default(''),
    coScholastic: jsonb('co_scholastic').notNull().default([]),
    updatedBy: uuid('updated_by'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.examId, t.studentId] })],
)

export const reportCards = pgTable('report_cards', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  examId: uuid('exam_id').notNull(),
  studentId: uuid('student_id').notNull(),
  sectionId: uuid('section_id').notNull(),
  version: smallint('version').notNull().default(1),
  isCurrent: boolean('is_current').notNull().default(true),
  supersededAt: timestamptz('superseded_at'),
  data: jsonb('data').notNull(),
  issuedAt: timestamptz('issued_at').notNull(),
  issuedBy: uuid('issued_by'),
  reason: text('reason'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

export const examsSchema = { exams, examPapers, marks, pastMarks, markModerations, reportCardNotes, reportCards }
