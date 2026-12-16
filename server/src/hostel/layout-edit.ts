// The hostel layout editor (Hostel, Task 3): the admin's buildings and floors here, rooms and beds in layout-rooms.ts.
// Every function runs inside the request's school transaction (RLS), locks what it changes, asks the caller's `guard`
// about the building before writing anything (the route's can() check on the building), audits each change, and
// answers with the building id.
//
// Nothing with history is deleted (a database guard refuses it outside demo and training resets): a floor, room or
// bed is retired (retired_at), a building made inactive. Retiring a floor retires its rooms and beds, retiring a room
// its beds; a bed someone sleeps in is never retired or put out of order (409 bed_occupied, naming them).
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { z } from 'zod'
import type { buildingBody, buildingPatchBody, floorBody, floorPatchBody } from '@shared/hostel'
import { audit, type AuditContext } from '../audit/audit'
import { hostelBeds, hostelBuildings, hostelFloors, hostelRooms } from '../db/hostel-schema'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { uuidv7 } from '../lib/uuid'
import { liveBedsOf, lockBuilding, lockFloor, refuseOccupied, type BedRow } from './layout'
import { setWardens } from './wardens'

export interface EditContext {
  clock: Clock
  audit: AuditContext
  /** Throws unless the caller may edit this building's layout. */
  guard: (buildingId: string) => Promise<unknown>
}

// The parsed bodies (defaults applied).
type BuildingInput = z.output<typeof buildingBody>
type BuildingPatchInput = z.output<typeof buildingPatchBody>
type FloorInput = z.output<typeof floorBody>
type FloorPatchInput = z.output<typeof floorPatchBody>

// ── Buildings ────────────────────────────────────────────────────────────────────────────────────────────────────────

export async function createBuilding(scope: SchoolScope, ec: EditContext, input: BuildingInput): Promise<string> {
  const id = uuidv7()
  await ec.guard(id)
  const now = ec.clock.now()
  const position = await nextPosition(scope, sql`hostel_buildings`, sql`TRUE`)
  await scope.tx.insert(hostelBuildings).values({
    id,
    schoolId: scope.schoolId,
    name: input.name,
    gender: input.gender,
    position,
    createdAt: now,
    updatedAt: now,
  })
  await audit(scope, ec.audit, 'hostel_building.create', { type: 'hostel_building', id }, null, {
    name: input.name,
    gender: input.gender,
    position,
  })
  return id
}

/** Rename, change who lives there, or make it (in)active: inactive is refused while anyone boards there. */
export async function patchBuilding(
  scope: SchoolScope,
  ec: EditContext,
  id: string,
  input: BuildingPatchInput,
): Promise<string> {
  const before = await lockBuilding(scope, id)
  await ec.guard(id)
  if (input.active === false && before.active) {
    const floors = await scope.tx
      .select({ id: hostelFloors.id })
      .from(hostelFloors)
      .where(and(eq(hostelFloors.buildingId, id), isNull(hostelFloors.retiredAt)))
    await refuseOccupied(
      scope,
      await liveBedsOfFloors(
        scope,
        floors.map((f) => f.id),
      ),
    )
  }
  const after = {
    name: input.name ?? before.name,
    gender: input.gender ?? before.gender,
    active: input.active ?? before.active,
  }
  await scope.tx
    .update(hostelBuildings)
    .set({ ...after, updatedAt: ec.clock.now() })
    .where(eq(hostelBuildings.id, id))
  await audit(
    scope,
    ec.audit,
    'hostel_building.update',
    { type: 'hostel_building', id },
    { name: before.name, gender: before.gender, active: before.active },
    after,
  )
  return id
}

/** The building's whole warden list; removing someone is audited with both lists. */
export async function putWardens(
  scope: SchoolScope,
  ec: EditContext,
  id: string,
  staffIds: readonly string[],
): Promise<string> {
  await lockBuilding(scope, id)
  await ec.guard(id)
  const { before, after } = await setWardens(scope, ec.clock.now(), id, staffIds)
  await audit(
    scope,
    ec.audit,
    'hostel_wardens.set',
    { type: 'hostel_wardens', id },
    { staffIds: before },
    { staffIds: after },
  )
  return id
}

// ── Floors ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A floor after the building's last one. */
export async function createFloor(
  scope: SchoolScope,
  ec: EditContext,
  buildingId: string,
  input: FloorInput,
): Promise<string> {
  await lockBuilding(scope, buildingId)
  await ec.guard(buildingId)
  const id = uuidv7()
  const position = await nextPosition(scope, sql`hostel_floors`, sql`building_id = ${buildingId}`)
  await scope.tx.insert(hostelFloors).values({ id, schoolId: scope.schoolId, buildingId, name: input.name, position })
  await audit(scope, ec.audit, 'hostel_floor.create', { type: 'hostel_floor', id }, null, {
    buildingId,
    name: input.name,
    position,
  })
  return buildingId
}

/** Rename or move a floor, or retire it with its rooms and beds (refused while anyone boards there). */
export async function patchFloor(
  scope: SchoolScope,
  ec: EditContext,
  id: string,
  input: FloorPatchInput,
): Promise<string> {
  const floor = await lockFloor(scope, id)
  await ec.guard(floor.buildingId)
  const now = ec.clock.now()
  let retired = { rooms: 0, beds: 0 }
  if (input.retired) {
    const rooms = await scope.tx
      .select({ id: hostelRooms.id })
      .from(hostelRooms)
      .where(and(eq(hostelRooms.floorId, id), isNull(hostelRooms.retiredAt)))
      .for('update')
    const beds = await liveBedsOf(
      scope,
      rooms.map((r) => r.id),
    )
    await refuseOccupied(scope, beds)
    await retireBeds(scope, now, beds)
    if (rooms.length > 0) {
      await scope.tx
        .update(hostelRooms)
        .set({ retiredAt: now })
        .where(
          inArray(
            hostelRooms.id,
            rooms.map((r) => r.id),
          ),
        )
    }
    retired = { rooms: rooms.length, beds: beds.length }
  }
  const after = { name: input.name ?? floor.name, position: input.position ?? floor.position }
  await scope.tx
    .update(hostelFloors)
    .set({ ...after, ...(input.retired ? { retiredAt: now } : {}) })
    .where(eq(hostelFloors.id, id))
  await audit(
    scope,
    ec.audit,
    input.retired ? 'hostel_floor.retire' : 'hostel_floor.update',
    { type: 'hostel_floor', id },
    { name: floor.name, position: floor.position, retired: false },
    {
      ...after,
      retired: input.retired === true,
      ...(input.retired ? { roomsRetired: retired.rooms, bedsRetired: retired.beds } : {}),
    },
  )
  return floor.buildingId
}

// ── Helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Retires these beds (the caller checked nobody sleeps in them). */
export async function retireBeds(scope: SchoolScope, now: Date, beds: readonly Pick<BedRow, 'id'>[]): Promise<void> {
  if (beds.length === 0) return
  await scope.tx
    .update(hostelBeds)
    .set({ retiredAt: now })
    .where(
      inArray(
        hostelBeds.id,
        beds.map((b) => b.id),
      ),
    )
}

async function liveBedsOfFloors(scope: SchoolScope, floorIds: readonly string[]): Promise<BedRow[]> {
  if (floorIds.length === 0) return []
  const rooms = await scope.tx
    .select({ id: hostelRooms.id })
    .from(hostelRooms)
    .where(and(inArray(hostelRooms.floorId, [...floorIds]), isNull(hostelRooms.retiredAt)))
  return liveBedsOf(
    scope,
    rooms.map((r) => r.id),
  )
}

/** The next position after the last one (0 for the first). */
async function nextPosition(
  { tx }: SchoolScope,
  table: ReturnType<typeof sql>,
  where: ReturnType<typeof sql>,
): Promise<number> {
  const { rows } = await tx.execute<{ next: number }>(
    sql`SELECT coalesce(max(position) + 1, 0)::int AS next FROM ${table} WHERE ${where}`,
  )
  return rows[0]?.next ?? 0
}
