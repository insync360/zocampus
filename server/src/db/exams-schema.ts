// Drizzle definitions of the tables migration 0023 creates (exams, papers, marks and last year's marks; Prompt 25). The
// migration is the source of truth (constraints, RLS, grants, the marks-within-max trigger); these must match its
// columns. School tables: only reachable through withSchool. The exams code writes them with SQL (server/src/exams);
// the seed and the import of last year's marks load them through these. numeric marks come back as strings.
import { boolean, date, numeric, pgTable, primaryKey, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core'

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

export const examsSchema = { exams, examPapers, marks, pastMarks }
