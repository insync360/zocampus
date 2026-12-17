// The hostel layout, read (Hostel, Task 3): buildings, their live floors, rooms and beds, each bed's boarder (Task 5) and how
// full the hostel is; and the pieces the editor (layout-edit.ts) shares: finding a live floor, room or bed (404 when
// it is not this school's or has been retired) and refusing to retire a bed someone sleeps in.
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import type {
  ApiBedBoarder,
  ApiHostelBuilding,
  ApiHostelFeeCategory,
  ApiHostelFloor,
  ApiHostelLayout,
  ApiHostelRoom,
} from '@shared/hostel'
import { hostelBeds, hostelBuildings, hostelFloors, hostelRooms } from '../db/hostel-schema'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { feeYear } from '../fees/setup'
import { currentBoarders } from './allotments-read'
import { roomCategoriesIn } from './fee-categories'
import { wardensOf } from './wardens'

export type BuildingRow = typeof hostelBuildings.$inferSelect
export type FloorRow = typeof hostelFloors.$inferSelect
export type RoomRow = typeof hostelRooms.$inferSelect
export type BedRow = typeof hostelBeds.$inferSelect

// ── Who sleeps where ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The current boarder of each of these beds that has one (hostel_allotments with no to_date). Every layout check that
 * must not move a boarder asks here.
 */
export function occupiedBeds(scope: SchoolScope, bedIds: readonly string[]): Promise<Map<string, ApiBedBoarder>> {
  return currentBoarders(scope, bedIds)
}

/** 409 bed_occupied, naming the boarder, if any of these beds has one. */
export async function refuseOccupied(scope: SchoolScope, beds: readonly Pick<BedRow, 'id' | 'label'>[]): Promise<void> {
  if (beds.length === 0) return
  const occupied = await occupiedBeds(
    scope,
    beds.map((b) => b.id),
  )
  const bed = beds.find((b) => occupied.has(b.id))
  if (bed) throw bedOccupied(occupied.get(bed.id)!.name, bed.label)
}

export function bedOccupied(studentName: string, bedLabel: string): AppError {
  return new AppError('bed_occupied', `${studentName} is in bed ${bedLabel}. Move them to another bed first.`, {
    details: { studentName, bedLabel },
  })
}

// ── Finding a live part of the layout (locked for the edit) ─────────────────────────────────────────────────────────
//
// THE LOCK ORDER, for every hostel write: building, then floor, then room, then bed, then (allotments) the student and
// the allotment. A write may skip levels but never locks upward: a lock taken after a lower one is a deadlock waiting
// to happen with a write going the other way (a room shrink holding the room while an allotment holds a bed in it).
// Ids are read without a lock first, then locked top-down, and anything a rule depends on is read from the locked rows.

const notFound = (what: string) => new AppError('not_found', `That ${what} doesn't exist.`)

export async function lockBuilding({ tx }: SchoolScope, id: string): Promise<BuildingRow> {
  const [row] = await tx.select().from(hostelBuildings).where(eq(hostelBuildings.id, id)).for('update')
  if (!row) throw notFound('building')
  return row
}

export async function lockFloor({ tx }: SchoolScope, id: string): Promise<FloorRow> {
  const [row] = await tx
    .select()
    .from(hostelFloors)
    .where(and(eq(hostelFloors.id, id), isNull(hostelFloors.retiredAt)))
    .for('update')
  if (!row) throw notFound('floor')
  return row
}

export async function lockRoom(scope: SchoolScope, id: string): Promise<{ room: RoomRow; floor: FloorRow }> {
  const [room] = await scope.tx
    .select()
    .from(hostelRooms)
    .where(and(eq(hostelRooms.id, id), isNull(hostelRooms.retiredAt)))
    .for('update')
  if (!room) throw notFound('room')
  const [floor] = await scope.tx.select().from(hostelFloors).where(eq(hostelFloors.id, room.floorId))
  return { room, floor: floor! }
}

/** A live bed and its room, locked room first, then the bed (the lock order above). */
export async function lockBed(
  scope: SchoolScope,
  id: string,
): Promise<{ bed: BedRow; room: RoomRow; floor: FloorRow }> {
  const [peek] = await scope.tx
    .select({ roomId: hostelBeds.roomId })
    .from(hostelBeds)
    .where(and(eq(hostelBeds.id, id), isNull(hostelBeds.retiredAt)))
  if (!peek) throw notFound('bed')
  const { room, floor } = await lockRoom(scope, peek.roomId)
  const [bed] = await scope.tx
    .select()
    .from(hostelBeds)
    .where(and(eq(hostelBeds.id, id), isNull(hostelBeds.retiredAt)))
    .for('update')
  if (!bed || bed.roomId !== room.id) throw notFound('bed')
  return { bed, room, floor }
}

/**
 * The bed an allotment takes, with its room, floor and building as they are once locked, in the lock order above: the
 * building, floor and room shared (two allotments in one room don't wait for each other; a layout edit of any of them
 * does, and so does a change to the building's gender or use), then the bed for update. 404 when any of them is not
 * this school's or has been retired.
 */
export async function lockBedForAllot(
  scope: SchoolScope,
  id: string,
): Promise<{ bed: BedRow; room: RoomRow; floor: FloorRow; building: BuildingRow }> {
  const { tx } = scope
  const { rows } = await tx.execute<{ room_id: string; floor_id: string; building_id: string }>(sql`
    SELECT b.room_id, r.floor_id, f.building_id
      FROM hostel_beds b
      JOIN hostel_rooms r ON r.school_id = b.school_id AND r.id = b.room_id
      JOIN hostel_floors f ON f.school_id = r.school_id AND f.id = r.floor_id
     WHERE b.id = ${id}`)
  const path = rows[0]
  if (!path) throw notFound('bed')
  const [building] = await tx
    .select()
    .from(hostelBuildings)
    .where(eq(hostelBuildings.id, path.building_id))
    .for('share')
  const [floor] = await tx
    .select()
    .from(hostelFloors)
    .where(and(eq(hostelFloors.id, path.floor_id), isNull(hostelFloors.retiredAt)))
    .for('share')
  const [room] = await tx
    .select()
    .from(hostelRooms)
    .where(and(eq(hostelRooms.id, path.room_id), isNull(hostelRooms.retiredAt)))
    .for('share')
  const [bed] = await tx
    .select()
    .from(hostelBeds)
    .where(and(eq(hostelBeds.id, id), isNull(hostelBeds.retiredAt)))
    .for('update')
  if (!building || !floor || !room || !bed) throw notFound('bed')
  return { bed, room, floor, building }
}

/** A room's live beds, in order. */
export async function liveBedsOf({ tx }: SchoolScope, roomIds: readonly string[]): Promise<BedRow[]> {
  if (roomIds.length === 0) return []
  return tx
    .select()
    .from(hostelBeds)
    .where(and(inArray(hostelBeds.roomId, [...roomIds]), isNull(hostelBeds.retiredAt)))
    .orderBy(asc(hostelBeds.position), asc(hostelBeds.label))
}

// ── The layout ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The layout of every building, or of `buildingIds` only (a warden's own). Retired floors, rooms and beds are left
 * out; inactive buildings are shown (as inactive). Occupancy counts the in-use beds of bedrooms in active buildings.
 * `withFees` (school-wide readers) adds each room's category this year, by the name rule (fee-categories.ts).
 */
export async function readLayout(
  scope: SchoolScope,
  opts: { buildingIds?: readonly string[]; withFees?: boolean } = {},
): Promise<ApiHostelLayout> {
  const { tx } = scope
  const empty: ApiHostelLayout = { buildings: [], occupancy: { beds: 0, filled: 0 } }
  if (opts.buildingIds && opts.buildingIds.length === 0) return empty
  const buildings = await tx
    .select()
    .from(hostelBuildings)
    .where(opts.buildingIds ? inArray(hostelBuildings.id, [...opts.buildingIds]) : undefined)
    .orderBy(asc(hostelBuildings.position), asc(hostelBuildings.id))
  if (buildings.length === 0) return empty
  const buildingIds = buildings.map((b) => b.id)
  const floors = await tx
    .select()
    .from(hostelFloors)
    .where(and(inArray(hostelFloors.buildingId, buildingIds), isNull(hostelFloors.retiredAt)))
    .orderBy(asc(hostelFloors.position), asc(hostelFloors.id))
  const rooms = floors.length
    ? await tx
        .select()
        .from(hostelRooms)
        .where(
          and(
            inArray(
              hostelRooms.floorId,
              floors.map((f) => f.id),
            ),
            isNull(hostelRooms.retiredAt),
          ),
        )
        // "9" before "10": shorter numbers first, then as text.
        .orderBy(sql`length(${hostelRooms.number})`, asc(hostelRooms.number), asc(hostelRooms.id))
    : []
  const beds = await liveBedsOf(
    scope,
    rooms.map((r) => r.id),
  )
  const current = await occupiedBeds(
    scope,
    beds.map((b) => b.id),
  )
  const wardens = await wardensOf(scope, buildingIds)
  const year = opts.withFees ? await feeYear(scope) : null
  const categories =
    opts.withFees && year
      ? await roomCategoriesIn(
          scope,
          rooms.map((r) => r.id),
          year.id,
        )
      : new Map<string, ApiHostelFeeCategory>()

  const bedsOf = groupBy(beds, (b) => b.roomId)
  const roomsOf = groupBy(rooms, (r) => r.floorId)
  const floorsOf = groupBy(floors, (f) => f.buildingId)
  const occupancy = { beds: 0, filled: 0 }
  const activeBuilding = new Map(buildings.map((b) => [b.id, b.active]))

  const view: ApiHostelBuilding[] = buildings.map((b) => ({
    id: b.id,
    name: b.name,
    gender: b.gender,
    active: b.active,
    position: b.position,
    wardens: wardens.get(b.id) ?? [],
    floors: (floorsOf.get(b.id) ?? []).map((f): ApiHostelFloor => ({
      id: f.id,
      name: f.name,
      position: f.position,
      rooms: (roomsOf.get(f.id) ?? []).map((r): ApiHostelRoom => {
        const roomBeds = (bedsOf.get(r.id) ?? []).map((bed) => ({
          id: bed.id,
          label: bed.label,
          status: bed.status,
          position: bed.position,
          current: current.get(bed.id) ?? null,
        }))
        if (r.kind === 'bedroom' && activeBuilding.get(f.buildingId)) {
          for (const bed of roomBeds) {
            if (bed.status !== 'in_use') continue
            occupancy.beds += 1
            if (bed.current) occupancy.filled += 1
          }
        }
        return {
          id: r.id,
          number: r.number,
          kind: r.kind,
          feeCategoryId: r.feeCategoryId,
          ac: r.ac,
          attachedBath: r.attachedBath,
          notes: r.notes,
          status: r.status,
          beds: roomBeds,
          ...(opts.withFees ? { category: categories.get(r.id) ?? null } : {}),
        }
      }),
    })),
  }))
  return { buildings: view, occupancy }
}

/** One building as the layout shows it after an edit (the editor is the admin, a school-wide reader: with fees). */
export async function readBuilding(scope: SchoolScope, id: string): Promise<ApiHostelBuilding> {
  const [building] = (await readLayout(scope, { buildingIds: [id], withFees: true })).buildings
  if (!building) throw notFound('building')
  return building
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const row of rows) {
    const list = out.get(key(row))
    if (list) list.push(row)
    else out.set(key(row), [row])
  }
  return out
}
