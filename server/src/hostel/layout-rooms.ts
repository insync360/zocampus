// The hostel layout editor's rooms and beds (Hostel, Task 3); buildings, floors and the rules every edit follows are in
// layout-edit.ts. A room's beds are labelled A..T or 1..20; a bed someone sleeps in is never retired or put out of
// order (409 bed_occupied), and a live room's number is unique on its floor (409 room_number_taken).
import { and, eq, inArray, isNull, ne } from 'drizzle-orm'
import type { z } from 'zod'
import {
  bedLabelStyleOf,
  nextBedLabels,
  quickFloorRooms,
  type bedPatchBody,
  type quickRoomsBody,
  type roomBody,
  type roomPatchBody,
} from '@shared/hostel'
import { audit } from '../audit/audit'
import { hostelBeds, hostelRooms } from '../db/hostel-schema'
import type { SchoolScope } from '../db/school-scope'
import { AppError, pgCodeOf } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import {
  bedOccupied,
  liveBedsOf,
  lockBed,
  lockFloor,
  lockRoom,
  occupiedBeds,
  refuseOccupied,
  type BedRow,
  type RoomRow,
} from './layout'
import { retireBeds, type EditContext } from './layout-edit'

// The parsed bodies (defaults applied, an empty note made null).
type QuickRooms = z.output<typeof quickRoomsBody>
type NewRoom = z.output<typeof roomBody>
type RoomPatchInput = z.output<typeof roomPatchBody>
type BedPatchInput = z.output<typeof bedPatchBody>

// ── Rooms ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The quick floor setup: N bedrooms of M beds numbered from X; refused if any number is taken on the floor. */
export async function quickRooms(
  scope: SchoolScope,
  ec: EditContext,
  floorId: string,
  input: QuickRooms,
): Promise<string> {
  const floor = await lockFloor(scope, floorId)
  await ec.guard(floor.buildingId)
  const plan = quickFloorRooms(input)
  await refuseTakenNumbers(
    scope,
    floorId,
    plan.map((r) => r.number),
  )
  for (const room of plan) {
    await insertRoom(scope, ec, floorId, {
      number: room.number,
      kind: 'bedroom',
      bedCount: room.beds.length,
      bedLabels: input.bedLabels,
    })
  }
  return floor.buildingId
}

/** One room on a floor, with its beds. */
export async function createRoom(
  scope: SchoolScope,
  ec: EditContext,
  floorId: string,
  input: NewRoom,
): Promise<string> {
  const floor = await lockFloor(scope, floorId)
  await ec.guard(floor.buildingId)
  await refuseTakenNumbers(scope, floorId, [input.number])
  checkFeeCategory(input.feeCategoryId)
  await insertRoom(scope, ec, floorId, input)
  return floor.buildingId
}

/**
 * Change a room: its facts, its kind (a bedroom with boarders stays one), its bed count (more beds get the next labels;
 * fewer retires empty beds, last first, refused when the boarders would not fit), or retire it with its beds.
 */
export async function patchRoom(
  scope: SchoolScope,
  ec: EditContext,
  id: string,
  input: RoomPatchInput,
): Promise<string> {
  const { room, floor } = await lockRoom(scope, id)
  await ec.guard(floor.buildingId)
  const now = ec.clock.now()
  const beds = await liveBedsOf(scope, [id])
  if (input.number !== undefined && input.number !== room.number)
    await refuseTakenNumbers(scope, floor.id, [input.number], id)
  if (input.feeCategoryId !== undefined) checkFeeCategory(input.feeCategoryId)
  if (input.retired || (input.kind !== undefined && input.kind !== 'bedroom' && room.kind === 'bedroom')) {
    await refuseOccupied(scope, beds)
  }
  let labels = beds.map((b) => b.label)
  if (input.retired) {
    await retireBeds(scope, now, beds)
    labels = []
  } else if (input.bedCount !== undefined && input.bedCount !== beds.length) {
    labels = await setBedCount(scope, now, room, beds, input.bedCount)
  }
  const after = {
    number: input.number ?? room.number,
    kind: input.kind ?? room.kind,
    feeCategoryId: input.feeCategoryId === undefined ? room.feeCategoryId : input.feeCategoryId,
    ac: input.ac ?? room.ac,
    attachedBath: input.attachedBath ?? room.attachedBath,
    notes: input.notes === undefined ? room.notes : input.notes,
    status: input.status ?? room.status,
  }
  await mapRoomNumberClash(() =>
    scope.tx
      .update(hostelRooms)
      .set({ ...after, ...(input.retired ? { retiredAt: now } : {}) })
      .where(eq(hostelRooms.id, id)),
  )
  await audit(
    scope,
    ec.audit,
    input.retired ? 'hostel_room.retire' : 'hostel_room.update',
    { type: 'hostel_room', id },
    { ...roomView(room), beds: beds.map((b) => b.label), retired: false },
    { ...after, beds: labels, retired: input.retired === true },
  )
  return floor.buildingId
}

// ── Beds ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Rename a bed, put it out of order or back in use, or retire it; one with a boarder is never taken out of use. */
export async function patchBed(scope: SchoolScope, ec: EditContext, id: string, input: BedPatchInput): Promise<string> {
  const { bed, floor } = await lockBed(scope, id)
  await ec.guard(floor.buildingId)
  if (input.retired || (input.status === 'out_of_order' && bed.status !== 'out_of_order')) {
    await refuseOccupied(scope, [bed])
  }
  if (input.label !== undefined && input.label !== bed.label) {
    const [clash] = await scope.tx
      .select({ id: hostelBeds.id })
      .from(hostelBeds)
      .where(
        and(
          eq(hostelBeds.roomId, bed.roomId),
          eq(hostelBeds.label, input.label),
          isNull(hostelBeds.retiredAt),
          ne(hostelBeds.id, id),
        ),
      )
    if (clash) throw new AppError('conflict', `This room already has a bed ${input.label}.`)
  }
  const after = { label: input.label ?? bed.label, status: input.status ?? bed.status }
  await scope.tx
    .update(hostelBeds)
    .set({ ...after, ...(input.retired ? { retiredAt: ec.clock.now() } : {}) })
    .where(eq(hostelBeds.id, id))
  await audit(
    scope,
    ec.audit,
    input.retired ? 'hostel_bed.retire' : 'hostel_bed.update',
    { type: 'hostel_bed', id },
    { roomId: bed.roomId, label: bed.label, status: bed.status, retired: false },
    { roomId: bed.roomId, ...after, retired: input.retired === true },
  )
  return floor.buildingId
}

// ── Helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────────

// ── Helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const roomView = (r: RoomRow) => ({
  number: r.number,
  kind: r.kind,
  feeCategoryId: r.feeCategoryId,
  ac: r.ac,
  attachedBath: r.attachedBath,
  notes: r.notes,
  status: r.status,
})

async function insertRoom(scope: SchoolScope, ec: EditContext, floorId: string, input: NewRoom): Promise<void> {
  const id = uuidv7()
  const labels = nextBedLabels([], input.bedCount, input.bedLabels)
  const row = {
    number: input.number,
    kind: input.kind,
    feeCategoryId: input.feeCategoryId ?? null,
    ac: input.ac ?? false,
    attachedBath: input.attachedBath ?? false,
    notes: input.notes ?? null,
    status: 'in_use' as const,
  }
  await mapRoomNumberClash(() => scope.tx.insert(hostelRooms).values({ id, schoolId: scope.schoolId, floorId, ...row }))
  if (labels.length > 0) {
    await scope.tx
      .insert(hostelBeds)
      .values(labels.map((label, i) => ({ id: uuidv7(), schoolId: scope.schoolId, roomId: id, label, position: i })))
  }
  await audit(scope, ec.audit, 'hostel_room.create', { type: 'hostel_room', id }, null, {
    floorId,
    ...row,
    beds: labels,
  })
}

/** Grows or shrinks a room to `target` live beds; the labels it ends with. */
async function setBedCount(
  scope: SchoolScope,
  now: Date,
  room: RoomRow,
  beds: readonly BedRow[],
  target: number,
): Promise<string[]> {
  const labels = beds.map((b) => b.label)
  if (target > beds.length) {
    const added = nextBedLabels(labels, target - beds.length, bedLabelStyleOf(labels))
    const start = beds.reduce((max, b) => Math.max(max, b.position + 1), 0)
    await scope.tx.insert(hostelBeds).values(
      added.map((label, i) => ({
        id: uuidv7(),
        schoolId: scope.schoolId,
        roomId: room.id,
        label,
        position: start + i,
      })),
    )
    return [...labels, ...added]
  }
  const occupied = await occupiedBeds(
    scope,
    beds.map((b) => b.id),
  )
  const empty = beds.filter((b) => !occupied.has(b.id)).reverse()
  const drop = beds.length - target
  if (empty.length < drop) {
    const last = [...beds].reverse().find((b) => occupied.has(b.id))!
    throw bedOccupied(occupied.get(last.id)!.name, last.label)
  }
  const retiring = empty.slice(0, drop)
  await retireBeds(scope, now, retiring)
  const gone = new Set(retiring.map((b) => b.id))
  return beds.filter((b) => !gone.has(b.id)).map((b) => b.label)
}

/** 409 room_number_taken if a live room on the floor (other than `except`) has any of these numbers. */
async function refuseTakenNumbers(
  scope: SchoolScope,
  floorId: string,
  numbers: readonly string[],
  except?: string,
): Promise<void> {
  const taken = await scope.tx
    .select({ number: hostelRooms.number })
    .from(hostelRooms)
    .where(
      and(
        eq(hostelRooms.floorId, floorId),
        isNull(hostelRooms.retiredAt),
        inArray(hostelRooms.number, [...numbers]),
        except ? ne(hostelRooms.id, except) : undefined,
      ),
    )
  if (taken.length > 0) throw roomNumberTaken(taken.map((r) => r.number))
}

const roomNumberTaken = (numbers: readonly string[]) =>
  new AppError(
    'room_number_taken',
    numbers.length
      ? `This floor already has room ${numbers.join(', ')}.`
      : 'This floor already has a room with that number.',
    { details: { numbers } },
  )

/** The unique index on live room numbers is the last word under concurrent edits. */
async function mapRoomNumberClash<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (pgCodeOf(error) === '23505') throw roomNumberTaken([])
    throw error
  }
}

/**
 * Hostel fee categories arrive with migration 0052 (Task 7, which replaces this): until then a room can't be given
 * one, so no id that names nothing (or another school's row) is ever stored.
 */
function checkFeeCategory(feeCategoryId: string | null | undefined): void {
  if (feeCategoryId) throw new AppError('bad_request', 'Hostel fee categories are not available yet.')
}
