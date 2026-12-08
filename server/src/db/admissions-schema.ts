// Drizzle definitions of the admissions field tables created by migration 0043 (native app Phase 4). The migration is
// the source of truth (constraints, RLS, grants); these must match its columns. School tables: only reachable through
// withSchool.
import { boolean, date, doublePrecision, pgTable, real, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import type { ConsentLang, EnquiryStage, LeadSource, VisitFlag, VisitOutcome } from '@shared/admissions-field'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

export const admissionLeads = pgTable('admission_leads', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  /** NULL only once anonymised (as are parentName and phoneE164). */
  childName: text('child_name'),
  classApplying: text('class_applying').notNull(),
  parentName: text('parent_name'),
  phoneE164: text('phone_e164'),
  area: text('area'),
  pinCode: text('pin_code'),
  address: text('address'),
  currentSchool: text('current_school'),
  source: text('source').$type<LeadSource>().notNull(),
  stage: text('stage').$type<EnquiryStage>().notNull(),
  lostReason: text('lost_reason'),
  /** Staff id; NULL: unassigned. */
  ownerId: uuid('owner_id'),
  /** The account that created it (users.id). */
  createdBy: uuid('created_by').notNull(),
  admissionYear: text('admission_year').notNull(),
  nextFollowUp: date('next_follow_up'),
  followUpTime: text('follow_up_time'),
  admittedOwnerId: uuid('admitted_owner_id'),
  admittedStudentId: uuid('admitted_student_id'),
  reopened: boolean('reopened').notNull().default(false),
  anonymisedAt: timestamptz('anonymised_at'),
  createdAt: timestamptz('created_at').notNull(),
  updatedAt: timestamptz('updated_at').notNull(),
})

export const admissionLeadNotes = pgTable('admission_lead_notes', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  leadId: uuid('lead_id').notNull(),
  /** users.id */
  authorId: uuid('author_id').notNull(),
  /** Null once the lead is anonymised (retention keeps the row, clears the text). */
  body: text('body'),
  createdAt: timestamptz('created_at').notNull(),
})

export const admissionVisits = pgTable('admission_visits', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  leadId: uuid('lead_id').notNull(),
  /** Staff id of the recorder. */
  visitedBy: uuid('visited_by').notNull(),
  clientId: uuid('client_id').notNull(),
  deviceId: text('device_id'),
  photoKey: text('photo_key'),
  photoDeletedAt: timestamptz('photo_deleted_at'),
  consentGiven: boolean('consent_given').notNull(),
  consentParentName: text('consent_parent_name'),
  consentVersion: text('consent_version').notNull(),
  consentLang: text('consent_lang').$type<ConsentLang>().notNull(),
  lat: doublePrecision('lat'),
  lng: doublePrecision('lng'),
  accuracyM: real('accuracy_m').notNull(),
  locationAt: timestamptz('location_at').notNull(),
  capturedAt: timestamptz('captured_at').notNull(),
  receivedAt: timestamptz('received_at').notNull(),
  mockLocation: boolean('mock_location').notNull(),
  outcome: text('outcome').$type<VisitOutcome>().notNull(),
  note: text('note'),
  nextFollowUp: date('next_follow_up'),
  flags: text('flags').array().$type<VisitFlag[]>().notNull().default([]),
  anonymisedAt: timestamptz('anonymised_at'),
})

export const admissionsSchema = { admissionLeads, admissionLeadNotes, admissionVisits }
