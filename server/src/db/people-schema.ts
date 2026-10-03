// Drizzle definitions of the student-file tables created by migration 0007 (Prompt 9): office notes, the health
// record and documents. The migration is the source of truth (constraints, RLS, grants); these must match its columns.
// School tables: only reachable through withSchool.
import { bigint, date, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { NOTE_CATEGORIES, NOTE_KINDS, type HealthMeasurement } from '@shared/people'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })
const audit = {
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
}

export const studentNotes = pgTable('student_notes', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  studentId: uuid('student_id').notNull(),
  noteDate: date('note_date').notNull(),
  kind: text('kind', { enum: NOTE_KINDS }).notNull(),
  category: text('category', { enum: NOTE_CATEGORIES }).notNull(),
  body: text('body').notNull(),
  createdBy: uuid('created_by'),
  byName: text('by_name').notNull(),
  ...audit,
})

export const studentHealth = pgTable(
  'student_health',
  {
    schoolId: uuid('school_id').notNull(),
    studentId: uuid('student_id').notNull(),
    bloodGroup: text('blood_group'),
    allergies: text('allergies'),
    measurements: jsonb('measurements').$type<HealthMeasurement[]>().notNull().default([]),
    emergencyName: text('emergency_name'),
    emergencyRelation: text('emergency_relation'),
    emergencyPhone: text('emergency_phone'),
    ...audit,
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.studentId] })],
)

export const studentDocuments = pgTable('student_documents', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  studentId: uuid('student_id').notNull(),
  docType: text('doc_type').notNull(),
  fileName: text('file_name').notNull(),
  fileKey: text('file_key'),
  contentType: text('content_type'),
  sizeBytes: bigint('size_bytes', { mode: 'number' }),
  maskedValue: text('masked_value'),
  uploadedAt: timestamptz('uploaded_at'),
  ...audit,
})

export const peopleSchema = { studentNotes, studentHealth, studentDocuments }
