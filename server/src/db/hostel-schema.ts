// Drizzle definitions of the hostel tables: the layout (migration 0051, Hostel step 1), allotments (0052) and the night roll call (0053). The migration is the
// source of truth (constraints, RLS, grants); these must match its columns. School tables: only reachable through
// withSchool.
import { bigint, boolean, date, pgTable, primaryKey, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core'

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

/** Who lives in a building. */
export type HostelGender = 'boys' | 'girls' | 'any'
/** A bedroom, or a non-residential room (warden's room, store, sick room, common room). */
export type HostelRoomKind = 'bedroom' | 'warden' | 'store' | 'sick' | 'common'
export type HostelRoomStatus = 'in_use' | 'repair'
export type HostelBedStatus = 'in_use' | 'out_of_order'

export const hostelBuildings = pgTable('hostel_buildings', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  name: text('name').notNull(),
  gender: text('gender').$type<HostelGender>().notNull(),
  active: boolean('active').notNull().default(true),
  position: smallint('position').notNull(),
  createdAt: timestamptz('created_at').notNull(),
  updatedAt: timestamptz('updated_at').notNull(),
})

export const hostelFloors = pgTable('hostel_floors', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  buildingId: uuid('building_id').notNull(),
  name: text('name').notNull(),
  position: smallint('position').notNull(),
  /** Set instead of deleting once the floor has history. */
  retiredAt: timestamptz('retired_at'),
})

export const hostelRooms = pgTable('hostel_rooms', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  floorId: uuid('floor_id').notNull(),
  /** Unique among the floor's live rooms. */
  number: text('number').notNull(),
  kind: text('kind').$type<HostelRoomKind>().notNull(),
  /** The room's hostel fee category (hostel_fee_categories, migration 0052); NULL: none yet. */
  feeCategoryId: uuid('fee_category_id'),
  ac: boolean('ac').notNull().default(false),
  attachedBath: boolean('attached_bath').notNull().default(false),
  notes: text('notes'),
  status: text('status').$type<HostelRoomStatus>().notNull().default('in_use'),
  retiredAt: timestamptz('retired_at'),
})

export const hostelBeds = pgTable('hostel_beds', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  roomId: uuid('room_id').notNull(),
  /** Unique among the room's live beds. */
  label: text('label').notNull(),
  status: text('status').$type<HostelBedStatus>().notNull().default('in_use'),
  position: smallint('position').notNull(),
  retiredAt: timestamptz('retired_at'),
})

/** Who is warden of a building (staff id). Removing a warden deletes the row. */
export const hostelWardens = pgTable(
  'hostel_wardens',
  {
    schoolId: uuid('school_id').notNull(),
    buildingId: uuid('building_id').notNull(),
    staffId: uuid('staff_id').notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.buildingId, t.staffId] })],
)

export type HostelAllotmentEndReason = 'moved' | 'left_hostel' | 'left_school' | 'year_end' | 'other'
export type HostelAllotmentSource = 'office' | 'upload' | 'rollover'

/**
 * One stay of a student in a bed (migration 0052). Current while to_date is NULL; at most one current row per bed and
 * per student. A closed row never changes, and a row is deleted only by a demo or training reset or an erasure.
 */
export const hostelAllotments = pgTable('hostel_allotments', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  studentId: uuid('student_id').notNull(),
  bedId: uuid('bed_id').notNull(),
  fromDate: date('from_date', { mode: 'string' }).notNull(),
  toDate: date('to_date', { mode: 'string' }),
  endReason: text('end_reason').$type<HostelAllotmentEndReason>(),
  note: text('note'),
  source: text('source').$type<HostelAllotmentSource>().notNull().default('office'),
  charged: boolean('charged').notNull().default(false),
  /** A hostel fee asked for before the student had a fee account this year (0052 §8): charged at generation. */
  pendingChargePaise: bigint('pending_charge_paise', { mode: 'number' }),
  pendingDueOn: date('pending_due_on', { mode: 'string' }),
  pendingReason: text('pending_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamptz('created_at').notNull(),
})

/** A hostel fee category of an academic year (migration 0052, Task 7): a name and a yearly amount in paise. */
export const hostelFeeCategories = pgTable('hostel_fee_categories', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  academicYearId: uuid('academic_year_id').notNull(),
  name: text('name').notNull(),
  amountPaise: bigint('amount_paise', { mode: 'number' }).notNull(),
  createdAt: timestamptz('created_at').notNull(),
  updatedAt: timestamptz('updated_at').notNull(),
})

/** One building's roll call for one night (migration 0053). Submitted stays submitted. */
export const hostelRollcalls = pgTable('hostel_rollcalls', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  buildingId: uuid('building_id').notNull(),
  night: date('night', { mode: 'string' }).notNull(),
  status: text('status').$type<'open' | 'submitted'>().notNull().default('open'),
  submittedBy: uuid('submitted_by'),
  submittedByName: text('submitted_by_name'),
  submittedAt: timestamptz('submitted_at'),
  createdAt: timestamptz('created_at').notNull(),
  updatedAt: timestamptz('updated_at').notNull(),
})

/** One boarder's mark on a roll call (0053). marked_at: when it was made (an offline phone's recorded time). */
export const hostelRollcallMarks = pgTable(
  'hostel_rollcall_marks',
  {
    schoolId: uuid('school_id').notNull(),
    rollcallId: uuid('rollcall_id').notNull(),
    studentId: uuid('student_id').notNull(),
    mark: text('mark').$type<'present' | 'absent' | 'on_leave' | 'away_permitted'>().notNull(),
    note: text('note'),
    markedBy: uuid('marked_by'),
    markedAt: timestamptz('marked_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.rollcallId, t.studentId] })],
)

/** The admin's change to one boarder's mark on a roll call, with a reason (0053). Append-only. */
export const hostelRollcallCorrections = pgTable('hostel_rollcall_corrections', {
  id: uuid('id').primaryKey(),
  schoolId: uuid('school_id').notNull(),
  rollcallId: uuid('rollcall_id').notNull(),
  studentId: uuid('student_id').notNull(),
  beforeMark: text('before_mark'),
  beforeNote: text('before_note'),
  afterMark: text('after_mark').notNull(),
  afterNote: text('after_note'),
  reason: text('reason').notNull(),
  correctedBy: uuid('corrected_by'),
  correctedByName: text('corrected_by_name').notNull(),
  correctedAt: timestamptz('corrected_at').notNull(),
})

/** Each roll-call write a phone sent, by its clientId (0053): the same clientId again changes nothing. */
export const hostelRollcallSubmissions = pgTable(
  'hostel_rollcall_submissions',
  {
    schoolId: uuid('school_id').notNull(),
    clientId: uuid('client_id').notNull(),
    rollcallId: uuid('rollcall_id').notNull(),
    userId: uuid('user_id'),
    recordedAt: timestamptz('recorded_at'),
    receivedAt: timestamptz('received_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.schoolId, t.clientId] })],
)

export const hostelSchema = {
  hostelBuildings,
  hostelFloors,
  hostelRooms,
  hostelBeds,
  hostelWardens,
  hostelAllotments,
  hostelFeeCategories,
  hostelRollcalls,
  hostelRollcallMarks,
  hostelRollcallCorrections,
  hostelRollcallSubmissions,
}
