// Fee setup (Prompt 16; PRD FEE-1): the year's structures per class (versioned), route fees, one-time heads and the
// sibling rule, read for the Structure tab and written as new structure versions. Every function takes a SchoolScope.
//
// An edit never changes a structure version: it writes the next version, with every head and instalment copied and
// the change applied. Accounts name the version they were generated from and their charges are already in the ledger,
// so an edit only ever affects accounts generated afterwards ("changes apply to new accounts only").
import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { MAX_AMOUNT_PAISE, rupeesOfPaise } from '@shared/fee-ledger'
import type {
  ApiClassFees,
  ApiFeeHead,
  ApiFeeSetup,
  ApiFeeStructure,
  ApiFeeYear,
  ApiInstalmentPlan,
  ApiRouteFee,
  ApiSiblingRule,
} from '@shared/fee-setup'
import {
  concessionRules,
  feeHeads,
  feeStructures,
  instalments,
  oneTimeHeads,
  routeFees,
  type FEE_STRUCTURE_SOURCES,
} from '../db/fees-schema'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { lockSeries } from '../people/common'

/** Who wrote something: their account (null for the seed) and their name as it was. */
export interface FeeActor {
  userId: string | null
  name: string
}

/**
 * The person writing, as fee records name them: their staff name here, else their account's name (looked up by the
 * caller through src/auth/users.ts: only sign-in code reads the identity tables).
 */
export async function feeActor({ tx }: SchoolScope, userId: string, accountName: string | null): Promise<FeeActor> {
  const { rows } = await tx.execute<{ name: string }>(
    sql`SELECT name FROM staff WHERE user_id = ${userId} ORDER BY id LIMIT 1`,
  )
  return { userId, name: rows[0]?.name?.trim() || accountName?.trim() || 'School staff' }
}

export interface FeeYear extends ApiFeeYear {
  startsOn: string
}

/** The school's current academic year, or the one with this label. */
export async function feeYear({ tx }: SchoolScope, label?: string): Promise<FeeYear | null> {
  const { rows } = await tx.execute<{ id: string; label: string; starts_on: string }>(
    label
      ? sql`SELECT id, label, starts_on::text AS starts_on FROM academic_years WHERE label = ${label}`
      : sql`SELECT id, label, starts_on::text AS starts_on FROM academic_years WHERE id = (SELECT app_year_id())
             ORDER BY starts_on DESC LIMIT 1`,
  )
  const row = rows[0]
  return row ? { id: row.id, label: row.label, startsOn: row.starts_on } : null
}

/** The year that ends the day before this one starts (academic years run April to March). */
export async function previousYearOf({ tx }: SchoolScope, year: FeeYear): Promise<FeeYear | null> {
  const { rows } = await tx.execute<{ id: string; label: string; starts_on: string }>(
    sql`SELECT id, label, starts_on::text AS starts_on FROM academic_years
         WHERE starts_on = (${year.startsOn}::date - interval '1 year')::date`,
  )
  const row = rows[0]
  return row ? { id: row.id, label: row.label, startsOn: row.starts_on } : null
}

export interface StructureRow extends ApiFeeStructure {
  classId: string
  heads: (ApiFeeHead & { id: string })[]
  instalments: (ApiInstalmentPlan & { id: string })[]
}

/** The latest version of each class's structure in a year (one class, or all). */
export async function latestStructures(
  scope: SchoolScope,
  yearId: string,
  classId?: string,
): Promise<Map<string, StructureRow>> {
  const { tx } = scope
  const { rows } = await tx.execute<{
    id: string
    class_id: string
    version: number
    source: (typeof FEE_STRUCTURE_SOURCES)[number]
    created_at: Date | string
    created_by_name: string
  }>(sql`
    SELECT DISTINCT ON (class_id) id, class_id, version, source, created_at, created_by_name
      FROM fee_structures
     WHERE academic_year_id = ${yearId} ${classId ? sql`AND class_id = ${classId}` : sql``}
     ORDER BY class_id, version DESC`)
  const out = new Map<string, StructureRow>()
  if (!rows.length) return out
  const ids = rows.map((r) => r.id)
  const heads = await tx
    .select()
    .from(feeHeads)
    .where(sql`${feeHeads.structureId} = ANY(${sql.param(ids)}::uuid[])`)
    .orderBy(asc(feeHeads.position))
  const plans = await tx
    .select()
    .from(instalments)
    .where(sql`${instalments.structureId} = ANY(${sql.param(ids)}::uuid[])`)
    .orderBy(asc(instalments.seq))
  for (const r of rows) {
    out.set(r.class_id, {
      id: r.id,
      classId: r.class_id,
      version: r.version,
      source: r.source,
      createdAt: new Date(r.created_at).toISOString(),
      createdByName: r.created_by_name,
      heads: heads
        .filter((h) => h.structureId === r.id)
        .map((h) => ({
          id: h.id,
          name: h.name,
          category: h.category,
          amountPaise: h.amountPaise,
          frequency: h.frequency,
        })),
      instalments: plans
        .filter((p) => p.structureId === r.id)
        .map((p) => ({ id: p.id, seq: p.seq, name: p.name, dueDate: p.dueDate })),
    })
  }
  return out
}

const publicStructure = (s: StructureRow): ApiFeeStructure => ({
  id: s.id,
  version: s.version,
  source: s.source,
  createdAt: s.createdAt,
  createdByName: s.createdByName,
  heads: s.heads.map(({ name, category, amountPaise, frequency }) => ({ name, category, amountPaise, frequency })),
  instalments: s.instalments.map(({ seq, name, dueDate }) => ({ seq, name, dueDate })),
})

/** Classes with a section in the year, in class order. */
export async function yearClasses(
  { tx }: SchoolScope,
  yearId: string,
): Promise<{ id: string; name: string; sortOrder: number }[]> {
  const { rows } = await tx.execute<{ id: string; name: string; sort_order: number }>(sql`
    SELECT c.id, c.name, c.sort_order FROM classes c
     WHERE EXISTS (SELECT 1 FROM sections s WHERE s.class_id = c.id AND s.academic_year_id = ${yearId})
     ORDER BY c.sort_order, c.name`)
  return rows.map((r) => ({ id: r.id, name: r.name, sortOrder: r.sort_order }))
}

/** The latest version of a rule in a year (the sibling rule: 'sibling'). */
export async function latestRule(
  { tx }: SchoolScope,
  yearId: string,
  ruleKey: string,
): Promise<typeof concessionRules.$inferSelect | null> {
  const [row] = await tx
    .select()
    .from(concessionRules)
    .where(and(eq(concessionRules.academicYearId, yearId), eq(concessionRules.ruleKey, ruleKey)))
    .orderBy(desc(concessionRules.version))
    .limit(1)
  return row ?? null
}

export function siblingRuleOf(row: typeof concessionRules.$inferSelect | null): ApiSiblingRule | null {
  if (!row || row.percentBp === null) return null
  return {
    id: row.id,
    version: row.version,
    name: row.name,
    percentBp: row.percentBp,
    capPaise: row.capPaise,
    appliesTo: row.appliesTo,
    active: row.active,
  }
}

/** Everything the Structure tab shows, for one year. */
export async function readSetup(scope: SchoolScope, year: FeeYear): Promise<ApiFeeSetup> {
  const { tx } = scope
  const previousYear = await previousYearOf(scope, year)
  const classes = await yearClasses(scope, year.id)
  const current = await latestStructures(scope, year.id)
  const before = previousYear ? await latestStructures(scope, previousYear.id) : new Map<string, StructureRow>()
  const classList: ApiClassFees[] = classes.map((c) => {
    const s = current.get(c.id)
    return { classId: c.id, className: c.name, sortOrder: c.sortOrder, structure: s ? publicStructure(s) : null }
  })
  const { rows: routes } = await tx.execute<{
    id: string
    route_key: string
    name: string
    area: string | null
    amount_paise: string
    students: number
  }>(sql`
    SELECT r.id, r.route_key, r.name, r.area, r.amount_paise,
           (SELECT count(*)::int FROM student_routes sr WHERE sr.route_fee_id = r.id) AS students
      FROM route_fees r WHERE r.academic_year_id = ${year.id} ORDER BY r.route_key`)
  const oneTime = await tx
    .select()
    .from(oneTimeHeads)
    .where(eq(oneTimeHeads.academicYearId, year.id))
    .orderBy(asc(oneTimeHeads.position))
  const { rows: counts } = await tx.execute<{ generated: number; enrolled: number }>(sql`
    SELECT (SELECT count(*)::int FROM fee_accounts WHERE academic_year_id = ${year.id}) AS generated,
           (SELECT count(DISTINCT e.student_id)::int FROM enrolments e
             WHERE e.academic_year_id = ${year.id} AND e.status = 'active') AS enrolled`)
  return {
    year: { id: year.id, label: year.label },
    previousYear: previousYear ? { id: previousYear.id, label: previousYear.label } : null,
    classes: classList,
    previous: classes.flatMap((c) => {
      const s = before.get(c.id)
      return s ? [{ classId: c.id, className: c.name, heads: publicStructure(s).heads }] : []
    }),
    routeFees: routes.map((r): ApiRouteFee => ({
      id: r.id,
      key: r.route_key,
      name: r.name,
      area: r.area,
      amountPaise: Number(r.amount_paise),
      students: r.students,
    })),
    oneTimeHeads: oneTime.map((h) => ({
      id: h.id,
      name: h.name,
      amountPaise: h.amountPaise,
      refundable: h.refundable,
      note: h.note ?? '',
    })),
    siblingRule: siblingRuleOf(await latestRule(scope, year.id, 'sibling')),
    accounts: counts[0] ?? { generated: 0, enrolled: 0 },
  }
}

export interface NewStructureVersion {
  yearId: string
  classId: string
  baseVersion: number | null
  heads: readonly ApiFeeHead[]
  instalments?: readonly ApiInstalmentPlan[]
  source: (typeof FEE_STRUCTURE_SOURCES)[number]
  copiedFrom?: string | null
  actor: FeeActor
  /** Ids for the new rows (the seed's are stable); a fresh UUID v7 each by default. */
  newId?: (kind: 'structure' | 'head' | 'instalment', key: string) => string
}

/** Checks a structure's heads and plan beyond what the request schema can: names, categories, dates in order. */
export function checkStructure(heads: readonly ApiFeeHead[], plan: readonly ApiInstalmentPlan[], year?: FeeYear) {
  if (!heads.length) throw new AppError('bad_request', 'A structure needs at least one fee head.')
  // One instalment can carry the whole year (annual heads go with the first): keep the year within one amount's limit.
  if (heads.reduce((s, h) => s + h.amountPaise, 0) > MAX_AMOUNT_PAISE) {
    throw new AppError('bad_request', 'A class’s fees add up to more than ₹1 crore a year. Check the amounts.')
  }
  const names = new Set<string>()
  for (const h of heads) {
    const key = h.name.trim().toLowerCase()
    if (names.has(key)) throw new AppError('bad_request', `Two heads are called ${h.name.trim()}.`)
    names.add(key)
  }
  for (const category of ['tuition', 'transport'] as const) {
    if (heads.filter((h) => h.category === category).length > 1) {
      throw new AppError('bad_request', `A structure can have only one ${category} head.`)
    }
  }
  if (!plan.length) throw new AppError('bad_request', 'A structure needs an instalment plan.')
  const seqs = plan.map((p) => p.seq)
  if (new Set(seqs).size !== seqs.length) throw new AppError('bad_request', 'Two instalments have the same number.')
  const ordered = [...plan].sort((a, b) => a.seq - b.seq)
  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i]!.dueDate <= ordered[i - 1]!.dueDate) {
      throw new AppError('bad_request', 'Instalments must fall due one after another.')
    }
  }
  if (year) {
    const end = `${Number(year.startsOn.slice(0, 4)) + 1}-03-31`
    if (ordered.some((p) => p.dueDate < year.startsOn || p.dueDate > end)) {
      throw new AppError('bad_request', `Every instalment must fall due within ${year.label}.`)
    }
  }
}

/**
 * Writes the next version of a class's structure. The edit must have been made on the current version (baseVersion;
 * null for a class with none yet), else 409: someone changed it meanwhile. Serialised per school with a lock, so two
 * edits can't both become the same version.
 */
export async function writeStructureVersion(
  scope: SchoolScope,
  input: NewStructureVersion,
): Promise<{ before: StructureRow | null; after: StructureRow }> {
  const { tx, schoolId } = scope
  await lockSeries(scope, 'fees.structures')
  const before = (await latestStructures(scope, input.yearId, input.classId)).get(input.classId) ?? null
  if ((before?.version ?? null) !== input.baseVersion) {
    throw new AppError(
      'conflict',
      'Someone changed this structure just now. Reload to see their change, then make yours again.',
      { details: { currentVersion: before?.version ?? null } },
    )
  }
  const plan = input.instalments ?? before?.instalments
  if (!plan) throw new AppError('bad_request', 'A class’s first structure needs its instalment plan.')
  const year = await tx.execute<{ label: string; starts_on: string }>(
    sql`SELECT label, starts_on::text AS starts_on FROM academic_years WHERE id = ${input.yearId}`,
  )
  const y = year.rows[0]
  if (!y) throw new AppError('not_found', 'No such academic year.')
  checkStructure(input.heads, plan, { id: input.yearId, label: y.label, startsOn: y.starts_on })
  const version = (before?.version ?? 0) + 1
  const newId = input.newId ?? (() => uuidv7())
  const structureId = newId('structure', `${input.classId}:${version}`)
  await tx.insert(feeStructures).values({
    id: structureId,
    schoolId,
    academicYearId: input.yearId,
    classId: input.classId,
    version,
    source: input.source,
    copiedFrom: input.source === 'copy_previous_year' ? (input.copiedFrom ?? null) : null,
    createdBy: input.actor.userId,
    createdByName: input.actor.name,
  })
  await tx.insert(feeHeads).values(
    input.heads.map((h, i) => ({
      id: newId('head', `${input.classId}:${version}:${i + 1}`),
      schoolId,
      structureId,
      position: i + 1,
      name: h.name.trim(),
      category: h.category,
      amountPaise: h.amountPaise,
      frequency: h.frequency,
    })),
  )
  await tx.insert(instalments).values(
    [...plan]
      .sort((a, b) => a.seq - b.seq)
      .map((p) => ({
        id: newId('instalment', `${input.classId}:${version}:${p.seq}`),
        schoolId,
        structureId,
        seq: p.seq,
        name: p.name.trim(),
        dueDate: p.dueDate,
      })),
  )
  const after = (await latestStructures(scope, input.yearId, input.classId)).get(input.classId)!
  return { before, after }
}

/**
 * The heads as the audit log records them, by name: "₹40,000 termly" (rupees, as the office reads them; the audit
 * masker would turn a long run of paise digits into "[number]").
 */
export function headsForAudit(heads: readonly ApiFeeHead[]): Record<string, string> {
  return Object.fromEntries(heads.map((h) => [h.name, `${rupeesOfPaise(h.amountPaise)} ${h.frequency}`]))
}

/** Changes a route's annual fee (accounts already generated keep theirs). */
export async function setRouteFee(
  scope: SchoolScope,
  yearId: string,
  id: string,
  amountPaise: number,
): Promise<{ before: ApiRouteFee; after: ApiRouteFee }> {
  const { tx } = scope
  const read = async () => {
    const { rows } = await tx.execute<{
      id: string
      route_key: string
      name: string
      area: string | null
      amount_paise: string
      students: number
    }>(sql`
      SELECT r.id, r.route_key, r.name, r.area, r.amount_paise,
             (SELECT count(*)::int FROM student_routes sr WHERE sr.route_fee_id = r.id) AS students
        FROM route_fees r WHERE r.id = ${id} AND r.academic_year_id = ${yearId}`)
    const r = rows[0]
    return r
      ? {
          id: r.id,
          key: r.route_key,
          name: r.name,
          area: r.area,
          amountPaise: Number(r.amount_paise),
          students: r.students,
        }
      : null
  }
  await tx.execute(sql`SELECT 1 FROM route_fees WHERE id = ${id} FOR UPDATE`)
  const before = await read()
  if (!before) throw new AppError('not_found', 'No such route this year.')
  await tx.update(routeFees).set({ amountPaise }).where(eq(routeFees.id, id))
  return { before, after: (await read())! }
}
