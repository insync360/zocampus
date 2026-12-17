// Hostel allotments, written (Hostel, Task 5; spec "Allotment"): allot a student into a free bed, move a boarder to
// another bed, vacate a bed. Each runs inside the request's school transaction (RLS), asks the caller's `guard` about
// every building it touches before writing, audits the change, and answers with the allotment as it now is.
//
// The rules: the student is at the school with a place in a class this year; the bed is in use in a bedroom that is in
// use, in an active building; a boys' or girls' building takes only boys or girls (a student whose gender is not
// recorded as either goes only into a building for anyone); the bed is free and the student has no other bed.
//
// Locks follow the hostel's one order (layout.ts): building, floor and room shared, then the bed for update
// (lockBedForAllot), then the student, then the allotment; the rules read the locked rows. So a layout edit or a
// building made inactive at the same moment either waits for the allotment (and then sees the boarder) or goes first
// (and the allotment sees the change). Two office users racing for one bed: the second waits on the bed, then finds it
// taken (409 bed_taken). Two beds for one student at once: the student's row is locked next. The partial unique
// indexes behind both (migration 0052) catch anything else, mapped to the same codes.
//
// Nothing is overwritten: a move ends the old allotment ("moved") and starts a new one; a vacate ends it. The hostel
// fee (`charge`, Task 7, charges.ts) is written in the same transaction: on allot, the amount offered is the room's
// category amount for the year; on a move, the difference when the new room's category is dearer (a cheaper room
// charges nothing and leaves the accountant a note), or the new room's amount in full when the old stay holds no fee
// this year (moveOfferOf). Less than offered, nothing included, needs a reason. A student
// with no fee account this year yet keeps the terms on the allotment for the account's generation. A student whose
// account already has this year's hostel fee (left, then back) is offered 0. A move that charges nothing keeps the old
// stay's fee state on the new one. Any failure, a clash on the ledger's one-charge-per-allotment key included, rolls the
// whole allotment back.
import { sql } from 'drizzle-orm'
import type { z } from 'zod'
import {
  HOSTEL_FEE_ON_ACCOUNT_TEXT,
  moveOfferOf,
  stayHoldsYearFee,
  type allotBody,
  type ApiAllotment,
  type moveBody,
  type vacateBody,
} from '@shared/hostel'
import { audit, type AuditContext } from '../audit/audit'
import { hostelAllotments } from '../db/hostel-schema'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { constraintOf, pgErrorCode } from '../people/common'
import { feeYear, type FeeActor } from '../fees/setup'
import { readAllotment, studentNameSql } from './allotments-read'
import {
  carryTerms,
  chargeAllotment,
  chargeKeptTerms,
  hostelFeeOnAccount,
  noteCheaperMove,
  type ChargeOutcome,
} from './charges'
import { bedCategoryAmount } from './fee-categories'
import { lockBedForAllot, type BedRow, type BuildingRow, type RoomRow } from './layout'

type AllotInput = z.output<typeof allotBody>
type MoveInput = z.output<typeof moveBody>
type VacateInput = z.output<typeof vacateBody>

export interface AllotActor {
  audit: AuditContext
  /** Throws unless the caller may allot in this building. */
  guard: (buildingId: string) => Promise<unknown>
  /** The person as fee records name them (the hostel fee charge and the account note). */
  fee: (scope: SchoolScope) => Promise<FeeActor>
  /** The request's idempotency key (a UUID): the hostel fee charge's ledger entry id. */
  idempotencyKey: string
}

/** The amount offered for this bed's room this year (its category's), or null when it has none. */
async function offeredFor(scope: SchoolScope, bedId: string): Promise<number | null> {
  const year = await feeYear(scope)
  return year ? bedCategoryAmount(scope, bedId, year.id) : null
}

async function chargeIt(
  scope: SchoolScope,
  clock: Clock,
  target: { id: string; studentId: string; offeredPaise: number | null },
  charge: AllotInput['charge'],
  actor: AllotActor,
): Promise<ChargeOutcome> {
  return chargeAllotment(scope, clock, target, charge, {
    fee: await actor.fee(scope),
    requestId: actor.audit.requestId ?? null,
    idempotencyKey: actor.idempotencyKey,
  })
}

/** The hostel fee as the audit entry records it: what was offered, what was asked, why, and what became of it. */
function chargeAudit(offeredPaise: number | null, charge: AllotInput['charge'], outcome: ChargeOutcome) {
  return {
    offeredPaise,
    amountPaise: charge.amountPaise,
    dueOn: charge.dueOn,
    reason: charge.reason ?? null,
    entryId: outcome.entryId,
    waiting: outcome.waiting,
  }
}

interface StudentFacts {
  name: string
  gender: 'M' | 'F' | 'O'
  enrolled: boolean
}

// ── Checks ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The student, locked for the rest of the transaction (404 when not this school's). */
async function lockStudent({ tx }: SchoolScope, studentId: string): Promise<StudentFacts> {
  const { rows } = await tx.execute<{ name: string; gender: 'M' | 'F' | 'O'; status: string; placed: boolean }>(sql`
    SELECT ${studentNameSql('s')} AS name, s.gender, s.status,
           EXISTS (SELECT 1 FROM enrolments e
                     JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id AND y.is_current
                    WHERE e.school_id = s.school_id AND e.student_id = s.id AND e.status = 'active') AS placed
      FROM students s WHERE s.id = ${studentId} FOR UPDATE OF s`)
  const row = rows[0]
  if (!row) throw new AppError('not_found', "That student doesn't exist.")
  return { name: row.name, gender: row.gender, enrolled: row.status === 'active' && row.placed }
}

function refuseUnusable(bed: BedRow, room: RoomRow, building: BuildingRow): void {
  const why =
    bed.status !== 'in_use'
      ? `Bed ${bed.label} is out of order.`
      : room.kind !== 'bedroom'
        ? `Room ${room.number} is not a bedroom.`
        : room.status !== 'in_use'
          ? `Room ${room.number} is under repair.`
          : !building.active
            ? `${building.name} is not in use.`
            : null
  if (why) throw new AppError('bed_not_usable', `${why} Choose another bed.`)
}

function refuseStudent(student: StudentFacts, building: BuildingRow): void {
  if (!student.enrolled) {
    throw new AppError('student_not_enrolled', `${student.name} has no class this academic year.`)
  }
  if (building.gender === 'any') return
  if (student.gender === 'O') {
    throw new AppError(
      'gender_unknown',
      `${student.name}'s gender isn't recorded as a boy or a girl. Fill it in on the student's profile, or choose a building for anyone.`,
    )
  }
  const wanted = building.gender === 'boys' ? 'M' : 'F'
  if (student.gender !== wanted) {
    throw new AppError(
      'gender_mismatch',
      `${building.name} is for ${building.gender}. Choose a bed in another building.`,
    )
  }
}

async function refuseTaken(
  { tx }: SchoolScope,
  bed: BedRow,
  studentId: string,
  student: StudentFacts,
  except?: string,
): Promise<void> {
  const { rows } = await tx.execute<{ bed_id: string; student_id: string; id: string }>(sql`
    SELECT id, bed_id, student_id FROM hostel_allotments
     WHERE to_date IS NULL AND (bed_id = ${bed.id} OR student_id = ${studentId})`)
  if (rows.some((r) => r.bed_id === bed.id)) throw bedTaken(bed.label)
  if (rows.some((r) => r.student_id === studentId && r.id !== except)) throw alreadyBoarder(student.name)
}

const bedTaken = (label: string) =>
  new AppError('bed_taken', `Bed ${label} already has a boarder. Choose another bed.`, { details: { bedLabel: label } })
const alreadyBoarder = (name: string) =>
  new AppError('already_boarder', `${name} already has a bed. Move them instead.`, { details: { studentName: name } })

/** Inserts a current allotment; a clash on the partial unique indexes is bed_taken or already_boarder. */
async function insertCurrent(
  scope: SchoolScope,
  clock: Clock,
  row: { studentId: string; bed: BedRow; from: string; createdBy: string },
  studentName: string,
): Promise<string> {
  const id = uuidv7()
  try {
    await scope.tx.insert(hostelAllotments).values({
      id,
      schoolId: scope.schoolId,
      studentId: row.studentId,
      bedId: row.bed.id,
      fromDate: row.from,
      source: 'office',
      charged: false,
      createdBy: row.createdBy,
      createdAt: clock.now(),
    })
  } catch (error) {
    if (pgErrorCode(error) === '23505') {
      const name = constraintOf(error)
      if (name.includes('bed_current')) throw bedTaken(row.bed.label)
      if (name.includes('student_current')) throw alreadyBoarder(studentName)
    }
    throw error
  }
  return id
}

/** The allotment, locked; 404 when not this school's, 409 when it has already ended. */
async function lockCurrent({ tx }: SchoolScope, id: string) {
  const { rows } = await tx.execute<{
    id: string
    student_id: string
    bed_id: string
    from_date: string
    ended: boolean
  }>(
    sql`SELECT id, student_id, bed_id, from_date::text AS from_date, to_date IS NOT NULL AS ended
          FROM hostel_allotments WHERE id = ${id} FOR UPDATE`,
  )
  const row = rows[0]
  if (!row) throw new AppError('not_found', "That allotment doesn't exist.")
  if (row.ended) throw new AppError('conflict', 'This allotment has already ended.')
  return row
}

// ── Writes ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A student into a free bed from today. */
export async function allot(
  scope: SchoolScope,
  clock: Clock,
  input: AllotInput,
  actor: AllotActor,
): Promise<ApiAllotment> {
  const { bed, room, building } = await lockBedForAllot(scope, input.bedId)
  await actor.guard(building.id)
  refuseUnusable(bed, room, building)
  const student = await lockStudent(scope, input.studentId)
  refuseStudent(student, building)
  await refuseTaken(scope, bed, input.studentId, student)
  const from = clock.todayIST()
  // Left and back the same year: this year's hostel fee is on the account already, so nothing more is offered.
  const covered = await hostelFeeOnAccount(scope, input.studentId)
  const offeredPaise = covered ? 0 : await offeredFor(scope, bed.id)
  if (covered && input.charge.amountPaise > 0 && !input.charge.reason?.trim()) {
    throw new AppError('reason_required', `${HOSTEL_FEE_ON_ACCOUNT_TEXT} Give a reason to charge another.`, {
      details: { offeredPaise, hostelFeeOnAccount: true },
    })
  }
  const id = await insertCurrent(
    scope,
    clock,
    { studentId: input.studentId, bed, from, createdBy: actor.audit.actorId },
    student.name,
  )
  const outcome = await chargeIt(scope, clock, { id, studentId: input.studentId, offeredPaise }, input.charge, actor)
  await audit(scope, actor.audit, 'hostel_allotment.allot', { type: 'hostel_allotment', id }, null, {
    studentId: input.studentId,
    bedId: bed.id,
    buildingId: building.id,
    from,
    charge: { ...chargeAudit(offeredPaise, input.charge, outcome), hostelFeeOnAccount: covered },
  })
  return readAllotment(scope, id)
}

/** The boarder to another free bed: the old allotment ends today ("moved"), a new one starts today. */
export async function move(
  scope: SchoolScope,
  clock: Clock,
  allotmentId: string,
  input: MoveInput,
  actor: AllotActor,
): Promise<ApiAllotment> {
  const before = await readAllotment(scope, allotmentId)
  const { bed, room, building } = await lockBedForAllot(scope, input.bedId)
  await actor.guard(before.buildingId)
  await actor.guard(building.id)
  const student = await lockStudent(scope, before.studentId)
  const current = await lockCurrent(scope, allotmentId)
  if (current.bed_id === bed.id) throw new AppError('bad_request', `${student.name} is already in that bed.`)
  refuseUnusable(bed, room, building)
  refuseStudent(student, building)
  await refuseTaken(scope, bed, current.student_id, student, current.id)
  const today = clock.todayIST()
  const [was, now] = [await offeredFor(scope, current.bed_id), await offeredFor(scope, bed.id)]
  const { rows } = await scope.tx.execute<{ to_date: string }>(sql`
    UPDATE hostel_allotments SET to_date = GREATEST(from_date, ${today}::date), end_reason = 'moved'
     WHERE id = ${current.id} RETURNING to_date::text AS to_date`)
  const id = await insertCurrent(
    scope,
    clock,
    { studentId: current.student_id, bed, from: today, createdBy: actor.audit.actorId },
    student.name,
  )
  // No charge given is charging nothing: a reason is needed when something was offered.
  const charge = input.charge ?? { amountPaise: 0, dueOn: today }
  // Terms the old stay kept before the account existed are charged now that it does (before this move's difference).
  const keptEntryId = await chargeKeptTerms(
    scope,
    clock,
    { id: current.id, studentId: current.student_id },
    {
      fee: await actor.fee(scope),
      requestId: actor.audit.requestId ?? null,
      idempotencyKey: actor.idempotencyKey,
    },
  )
  // The old stay holds this year's fee: only a dearer room's difference is offered (nothing with either category
  // unknown). It holds none (generation couldn't charge it, or its charge was reversed): the new room in full.
  const oldFee = (await readAllotment(scope, current.id)).fee
  const holds = !oldFee || stayHoldsYearFee(oldFee)
  const offeredPaise = moveOfferOf(was, now, oldFee)
  const target = { id, studentId: current.student_id, offeredPaise }
  const outcome = await chargeIt(scope, clock, target, charge, actor)
  // Nothing charged on the new stay: it keeps the old stay's fee state (terms, waiver, day-one, last year's charge).
  if (!outcome.entryId && holds) await carryTerms(scope, current.id, id)
  if (holds && was !== null && now !== null && now < was) {
    await noteCheaperMove(scope, clock, current.student_id, { audit: actor.audit, fee: await actor.fee(scope) })
  }
  await audit(
    scope,
    actor.audit,
    'hostel_allotment.move',
    { type: 'hostel_allotment', id },
    { allotmentId: current.id, bedId: current.bed_id, to: null },
    {
      allotmentId: id,
      bedId: bed.id,
      from: today,
      endedOn: rows[0]!.to_date,
      charge: chargeAudit(offeredPaise, charge, outcome),
      keptTermsEntryId: keptEntryId,
    },
  )
  return readAllotment(scope, id)
}

/** The boarder leaves the bed on `on`: not before the stay began, not after today. */
export async function vacate(
  scope: SchoolScope,
  clock: Clock,
  allotmentId: string,
  input: VacateInput,
  actor: AllotActor,
): Promise<ApiAllotment> {
  const before = await readAllotment(scope, allotmentId)
  await actor.guard(before.buildingId)
  const current = await lockCurrent(scope, allotmentId)
  const today = clock.todayIST()
  if (input.on < current.from_date) {
    throw new AppError('bad_request', `The bed was allotted on ${current.from_date}; it can't be left before that.`)
  }
  if (input.on > today) throw new AppError('bad_request', 'Choose today or an earlier day.')
  await scope.tx.execute(sql`
    UPDATE hostel_allotments SET to_date = ${input.on}::date, end_reason = ${input.reason}, note = ${input.note ?? null}
     WHERE id = ${current.id}`)
  await audit(
    scope,
    actor.audit,
    'hostel_allotment.vacate',
    { type: 'hostel_allotment', id: current.id },
    { studentId: current.student_id, bedId: current.bed_id, to: null, endReason: null },
    {
      studentId: current.student_id,
      bedId: current.bed_id,
      to: input.on,
      endReason: input.reason,
      note: input.note ?? null,
    },
  )
  return readAllotment(scope, current.id)
}
