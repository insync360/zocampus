// Drizzle definitions of the hostel layout tables created by migration 0051 (Hostel, step 1). The migration is the
// source of truth (constraints, RLS, grants); these must match its columns. School tables: only reachable through
// withSchool.
import { boolean, pgTable, primaryKey, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core'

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

export const hostelSchema = { hostelBuildings, hostelFloors, hostelRooms, hostelBeds, hostelWardens }
