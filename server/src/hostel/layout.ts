// The hostel layout, read (Hostel, Task 3): buildings, their live floors, rooms and beds, each bed's boarder and how
// full the hostel is; and the pieces the editor (layout-edit.ts) shares: finding a live floor, room or bed (404 when
// it is not this school's or has been retired) and refusing to retire a bed someone sleeps in.
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { ApiBedBoarder, ApiHostelBuilding, ApiHostelFloor, ApiHostelLayout, ApiHostelRoom } from '@shared/hostel'
import { hostelBeds, hostelBuildings, hostelFloors, hostelRooms } from '../db/hostel-schema'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { wardensOf } from './wardens'

export type BuildingRow = typeof hostelBuildings.$inferSelect
export type FloorRow = typeof hostelFloors.$inferSelect
export type RoomRow = typeof hostelRooms.$inferSelect
export type BedRow = typeof hostelBeds.$inferSelect

// ── Who sleeps where ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The current boarder of each of these beds that has one. There are no allotments yet (Task 5 adds hostel_allotments
 * and replaces this body), so for now no bed has a boarder. Every layout check that must not move a boarder asks here.
 */
export async function occupiedBeds(
  _scope: SchoolScope,
  _bedIds: readonly string[],
): Promise<Map<string, ApiBedBoarder>> {
  return new Map()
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

export async function lockBed(
  scope: SchoolScope,
  id: string,
): Promise<{ bed: BedRow; room: RoomRow; floor: FloorRow }> {
  const [bed] = await scope.tx
    .select()
    .from(hostelBeds)
    .where(and(eq(hostelBeds.id, id), isNull(hostelBeds.retiredAt)))
    .for('update')
  if (!bed) throw notFound('bed')
  const { room, floor } = await lockRoom(scope, bed.roomId)
  return { bed, room, floor }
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
 */
export async function readLayout(
  scope: SchoolScope,
  opts: { buildingIds?: readonly string[] } = {},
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
        }
      }),
    })),
  }))
  return { buildings: view, occupancy }
}

/** One building as the layout shows it (after an edit). */
export async function readBuilding(scope: SchoolScope, id: string): Promise<ApiHostelBuilding> {
  const [building] = (await readLayout(scope, { buildingIds: [id] })).buildings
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
