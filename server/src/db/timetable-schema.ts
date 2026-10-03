// Drizzle definitions of the timetable tables created by migration 0012 (Prompt 12; PRD ATT-7): the builder's
// settings, subject teachers, the weekly lessons and substitutions. The migration is the source of truth (constraints,
// RLS, grants); these must match its columns. School tables: only reachable through withSchool.
import { date, jsonb, pgTable, primaryKey, smallint, text, time, timestamp, uuid } from 'drizzle-orm/pg-core'
import type { Bell } from '@shared/timetable'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })
const audit = {
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
}

export const timetableSettings = pgTable(
  'timetable_settings',
  {
    schoolId: uuid('school_id').notNull(),
    academicYearId: uuid('academic_year_id').notNull(),
    periodsPerDay: smallint('periods_per_day').notNull(),
    bells: jsonb('bells').$type<Bell[]>().notNull(),
    lunchAfter: smallint('lunch_after').notNull(),
    lunchStarts: time('lunch_starts').notNull(),
    lunchEnds: time('lunch_ends').notNull(),
    workingDays: smallint('working_days').array().notNull(),
    updatedBy: uuid('updated_by'),
    ...audit,
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.academicYearId] })],
)

export const subjectTeachers = pgTable(
  'subject_teachers',
  {
    schoolId: uuid('school_id').notNull(),
    sectionId: uuid('section_id').notNull(),
    subjectId: uuid('subject_id').notNull(),
    teacherId: uuid('teacher_id').notNull(),
    ...audit,
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.sectionId, t.subjectId] })],
)

export const timetableSlots = pgTable('timetable_slots', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  academicYearId: uuid('academic_year_id').notNull(),
  sectionId: uuid('section_id').notNull(),
  day: smallint('day').notNull(),
  period: smallint('period').notNull(),
  subjectId: uuid('subject_id').notNull(),
  teacherId: uuid('teacher_id').notNull(),
  room: text('room'),
  ...audit,
})

export const substitutions = pgTable('substitutions', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  academicYearId: uuid('academic_year_id').notNull(),
  onDate: date('on_date').notNull(),
  sectionId: uuid('section_id').notNull(),
  period: smallint('period').notNull(),
  subjectId: uuid('subject_id').notNull(),
  absentTeacherId: uuid('absent_teacher_id').notNull(),
  substituteId: uuid('substitute_id').notNull(),
  assignedAt: timestamptz('assigned_at').notNull(),
  assignedBy: uuid('assigned_by'),
  notifiedAt: timestamptz('notified_at'),
  ...audit,
})

export const timetableSchema = { timetableSettings, subjectTeachers, timetableSlots, substitutions }
