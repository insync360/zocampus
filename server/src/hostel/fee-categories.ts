// Hostel fee categories (Hostel, Task 7; spec "Hostel fee"): per academic year, like route fees, a name and a yearly
// amount ("Non-AC 4-bed", ₹60,000). Each room names one (hostel_rooms.fee_category_id). A change applies to charges
// made afterwards: what is already on a fee account stays as it was (the ledger is append-only).
//
// A room's category is of one year; in another year the room's category is that year's category of the same name (the
// rollover copies the categories into the new year when it has none, so the names match). Every function runs inside
// the request's school transaction (RLS): another school's category is not found.
import { sql } from 'drizzle-orm'
import type { z } from 'zod'
import type { ApiHostelFeeCategory, feeCategoryBody, feeCategoryPatchBody } from '@shared/hostel'
import { audit, type AuditContext } from '../audit/audit'
import { hostelFeeCategories } from '../db/hostel-schema'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { pgErrorCode, uuidArray } from '../people/common'

type CategoryInput = z.output<typeof feeCategoryBody>
type CategoryPatch = z.output<typeof feeCategoryPatchBody>

type CategoryRow = {
  id: string
  academic_year_id: string
  name: string
  amount_paise: string
}

const toApi = (r: CategoryRow): ApiHostelFeeCategory => ({
  id: r.id,
  academicYearId: r.academic_year_id,
  name: r.name,
  amountPaise: Number(r.amount_paise),
})

const nameTaken = (name: string) =>
  new AppError('conflict', `This year already has a hostel fee category called "${name}".`)

/** The year's categories, by name. */
export async function listCategories({ tx }: SchoolScope, yearId: string): Promise<ApiHostelFeeCategory[]> {
  const { rows } = await tx.execute<CategoryRow>(sql`
    SELECT id, academic_year_id, name, amount_paise::text AS amount_paise FROM hostel_fee_categories
     WHERE academic_year_id = ${yearId} ORDER BY name, id`)
  return rows.map(toApi)
}

export async function createCategory(
  scope: SchoolScope,
  clock: Clock,
  yearId: string,
  input: CategoryInput,
  ctx: AuditContext,
): Promise<ApiHostelFeeCategory> {
  const id = uuidv7()
  const now = clock.now()
  try {
    await scope.tx.insert(hostelFeeCategories).values({
      id,
      schoolId: scope.schoolId,
      academicYearId: yearId,
      name: input.name,
      amountPaise: input.amountPaise,
      createdAt: now,
      updatedAt: now,
    })
  } catch (error) {
    if (pgErrorCode(error) === '23505') throw nameTaken(input.name)
    throw error
  }
  await audit(scope, ctx, 'hostel_fee_category.create', { type: 'hostel_fee_category', id }, null, {
    yearId,
    name: input.name,
    amountPaise: input.amountPaise,
  })
  return { id, academicYearId: yearId, name: input.name, amountPaise: input.amountPaise }
}

export async function updateCategory(
  scope: SchoolScope,
  clock: Clock,
  id: string,
  input: CategoryPatch,
  ctx: AuditContext,
): Promise<ApiHostelFeeCategory> {
  const { rows } = await scope.tx.execute<CategoryRow>(sql`
    SELECT id, academic_year_id, name, amount_paise::text AS amount_paise FROM hostel_fee_categories
     WHERE id = ${id} FOR UPDATE`)
  const row = rows[0]
  if (!row) throw new AppError('not_found', "That hostel fee category doesn't exist.")
  const before = toApi(row)
  const after = { ...before, ...input }
  try {
    await scope.tx.execute(sql`
      UPDATE hostel_fee_categories SET name = ${after.name}, amount_paise = ${after.amountPaise},
             updated_at = ${clock.now()} WHERE id = ${id}`)
  } catch (error) {
    if (pgErrorCode(error) === '23505') throw nameTaken(after.name)
    throw error
  }
  await audit(
    scope,
    ctx,
    'hostel_fee_category.update',
    { type: 'hostel_fee_category', id },
    { name: before.name, amountPaise: before.amountPaise },
    { name: after.name, amountPaise: after.amountPaise },
  )
  return after
}

/** 404 unless the category is this school's (any year): a room may name it. */
export async function requireCategory({ tx }: SchoolScope, id: string): Promise<void> {
  const { rows } = await tx.execute(sql`SELECT 1 FROM hostel_fee_categories WHERE id = ${id}`)
  if (!rows.length) throw new AppError('not_found', "That hostel fee category doesn't exist.")
}

/**
 * The one rule for a room's category in a year (SQL, `r` an alias of hostel_rooms): `c` is that year's category with
 * the name of the one the room names (rc, of any year). A room with no category, or a year with none of that name,
 * joins no row.
 */
const categoryOfRoomIn = (yearId: string) => sql`
      JOIN hostel_fee_categories rc ON rc.school_id = r.school_id AND rc.id = r.fee_category_id
      JOIN hostel_fee_categories c ON c.school_id = rc.school_id AND c.academic_year_id = ${yearId} AND c.name = rc.name`

/**
 * The yearly amount of the bed's room's category in a year (the category of that year with the room's category's
 * name), or null when the room has no category or the year has none of that name.
 */
export async function bedCategoryAmount({ tx }: SchoolScope, bedId: string, yearId: string): Promise<number | null> {
  const { rows } = await tx.execute<{ amount_paise: string }>(sql`
    SELECT c.amount_paise::text AS amount_paise
      FROM hostel_beds b
      JOIN hostel_rooms r ON r.school_id = b.school_id AND r.id = b.room_id
      ${categoryOfRoomIn(yearId)}
     WHERE b.id = ${bedId}`)
  return rows[0] ? Number(rows[0].amount_paise) : null
}

/** Each of these rooms' category in a year, by the same rule (rooms with none are left out). */
export async function roomCategoriesIn(
  { tx }: SchoolScope,
  roomIds: readonly string[],
  yearId: string,
): Promise<Map<string, ApiHostelFeeCategory>> {
  if (roomIds.length === 0) return new Map()
  const { rows } = await tx.execute<CategoryRow & { room_id: string }>(sql`
    SELECT r.id AS room_id, c.id, c.academic_year_id, c.name, c.amount_paise::text AS amount_paise
      FROM hostel_rooms r
      ${categoryOfRoomIn(yearId)}
     WHERE r.id = ANY(${uuidArray(roomIds)})`)
  return new Map(rows.map((r) => [r.room_id, toApi(r)]))
}

/**
 * The year rollover's preparation: the old year's categories copied into the new year (same names and amounts) when it
 * has none yet, like route fees, so continuing boarders' rooms have a category there. Returns how many were added.
 */
export async function copyCategories(scope: SchoolScope, fromYearId: string, toYearId: string, now: Date) {
  const { rows: had } = await scope.tx.execute(
    sql`SELECT 1 FROM hostel_fee_categories WHERE academic_year_id = ${toYearId} LIMIT 1`,
  )
  if (had.length) return 0
  const from = await listCategories(scope, fromYearId)
  for (const c of from) {
    await scope.tx.insert(hostelFeeCategories).values({
      id: uuidv7(now.getTime()),
      schoolId: scope.schoolId,
      academicYearId: toYearId,
      name: c.name,
      amountPaise: c.amountPaise,
      createdAt: now,
      updatedAt: now,
    })
  }
  return from.length
}
