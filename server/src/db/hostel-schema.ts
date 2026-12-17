// Drizzle definitions of the hostel tables: the layout (migration 0051, Hostel step 1) and allotments (0052). The migration is the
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

export const hostelSchema = {
  hostelBuildings,
  hostelFloors,
  hostelRooms,
  hostelBeds,
  hostelWardens,
  hostelAllotments,
  hostelFeeCategories,
}
