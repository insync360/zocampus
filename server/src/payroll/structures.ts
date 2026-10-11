// Salary templates and each person's structure (Prompt 29; PRD HR-3). A template's components and a person's
// structure (template, basic pay, monthly TDS) are in force FROM A MONTH; the one that applies to a payroll month is
// the latest at or before it. History is kept: nothing in force in a locked payroll month can be written again (the
// route refuses it with a reason; migration 0029's trigger refuses it for every writer).
//
// A school with no template rows has the defaults of shared/payroll.ts; the API writes them the first time the school
// writes payroll (ensureSalaryTemplates), like leave types.
//
// Repositories take a SchoolScope (withSchool); the routes decide who may call them.
import { sql } from 'drizzle-orm'
import {
  addMonths,
  componentsProblem,
  DEFAULT_SALARY_TEMPLATES,
  DEFAULT_TEMPLATE_MONTH,
  monthOf,
  resolveStructure,
  type ApiResolvedStructure,
  type ApiSalarySetup,
  type ApiSalaryTemplate,
  type ApiStaffStructure,
  type AssignStructureBody,
  type SalaryComponent,
  type TemplateChangeBody,
} from '@shared/payroll'
import type { StatutoryRules } from '@shared/statutory-rules'
import type { SchoolScope } from '../db/school-scope'
import { currentHrStaff, hrStaffById, toHrStaff, type HrActor } from '../hr/common'
import type { Clock } from '../lib/clock'
import { istDateOf } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { lockSeries } from '../people/common'
import { rulesFor, ruleVersions } from './statutory-rules'

/** Every payroll write of a school runs one at a time: a run, its lock, and anything a run reads to be calculated. */
export async function lockPayroll(scope: SchoolScope): Promise<void> {
  await lockSeries(scope, 'payroll')
}

export const refusal = (reason: string, message: string, details: Record<string, unknown> = {}) =>
  new AppError('conflict', message, { details: { reason, ...details } })

/** The school's latest locked (or published) payroll month, or null. */
export async function lastLockedMonth({ tx, schoolId }: SchoolScope): Promise<string | null> {
  const { rows } = await tx.execute<{ month: string | null }>(
    sql`SELECT payroll_last_locked_month(${schoolId}::uuid) AS month`,
  )
  return rows[0]?.month ?? null
}

// ── Templates ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface TemplateRow {
  /** Null for a default the school hasn't written yet. */
  id: string | null
  key: string
  name: string
  description: string
  basicMinPaise: number
  basicMaxPaise: number
}

export interface VersionRow {
  templateId: string
  effectiveMonth: string
  components: SalaryComponent[]
  summary: string | null
  byName: string
  at: Date
}

async function storedTemplates({ tx }: SchoolScope): Promise<(TemplateRow & { id: string })[]> {
  const { rows } = await tx.execute<{
    id: string
    key: string
    name: string
    description: string
    basic_min_paise: string | number
    basic_max_paise: string | number
  }>(sql`SELECT id, key, name, description, basic_min_paise, basic_max_paise FROM salary_templates
          ORDER BY sort_order, key`)
  return rows.map((r) => ({
    id: r.id,
    key: r.key,
    name: r.name,
    description: r.description,
    basicMinPaise: Number(r.basic_min_paise),
    basicMaxPaise: Number(r.basic_max_paise),
  }))
}

export async function templateVersions({ tx }: SchoolScope): Promise<VersionRow[]> {
  const { rows } = await tx.execute<{
    template_id: string
    effective_month: string
    components: SalaryComponent[]
    summary: string | null
    created_by_name: string
    created_at: Date | string
  }>(sql`SELECT template_id, effective_month, components, summary, created_by_name, created_at
           FROM salary_template_versions ORDER BY template_id, effective_month`)
  return rows.map((r) => ({
    templateId: r.template_id,
    effectiveMonth: r.effective_month,
    components: r.components,
    summary: r.summary,
    byName: r.created_by_name,
    at: new Date(r.created_at),
  }))
}

/**
 * The school's templates and their versions: its own rows, or the defaults (in force from the beginning) until it has
 * any. Never writes.
 */
export async function templatesOf(scope: SchoolScope): Promise<{ templates: TemplateRow[]; versions: VersionRow[] }> {
  const stored = await storedTemplates(scope)
  if (stored.length) return { templates: stored, versions: await templateVersions(scope) }
  return {
    templates: DEFAULT_SALARY_TEMPLATES.map((t) => ({
      id: null,
      key: t.key,
      name: t.name,
      description: t.description,
      basicMinPaise: t.basicMinPaise,
      basicMaxPaise: t.basicMaxPaise,
    })),
    versions: DEFAULT_SALARY_TEMPLATES.map((t) => ({
      // A default's "id" is its key until it is written.
      templateId: t.key,
      effectiveMonth: DEFAULT_TEMPLATE_MONTH,
      components: t.components,
      summary: null,
      byName: 'School OS',
      at: new Date(0),
    })),
  }
}

/**
 * The school's templates as rows, writing the defaults the first time the school writes payroll. Serialised by the
 * payroll lock (call it under lockPayroll).
 */
export async function ensureSalaryTemplates(
  scope: SchoolScope,
  clock: Clock,
): Promise<(TemplateRow & { id: string })[]> {
  const stored = await storedTemplates(scope)
  if (stored.length) return stored
  const now = clock.now()
  for (const [i, t] of DEFAULT_SALARY_TEMPLATES.entries()) {
    const id = uuidv7(now.getTime())
    const { rows } = await scope.tx.execute<{ id: string }>(sql`
      INSERT INTO salary_templates (id, school_id, key, name, description, basic_min_paise, basic_max_paise, sort_order)
      VALUES (${id}::uuid, ${scope.schoolId}::uuid, ${t.key}, ${t.name}, ${t.description}, ${t.basicMinPaise},
              ${t.basicMaxPaise}, ${i + 1})
      ON CONFLICT ON CONSTRAINT salary_templates_one_per_key DO NOTHING RETURNING id`)
    if (!rows[0]) continue
    await scope.tx.execute(sql`
      INSERT INTO salary_template_versions (id, school_id, template_id, effective_month, components, created_by_name,
                                            created_at)
      VALUES (${uuidv7(now.getTime())}::uuid, ${scope.schoolId}::uuid, ${id}::uuid, ${DEFAULT_TEMPLATE_MONTH},
              ${JSON.stringify(t.components)}::jsonb, 'School OS', ${now.toISOString()}::timestamptz)`)
  }
  return storedTemplates(scope)
}

/** The version of a template in force in a month: the latest at or before it. */
export function versionFor(versions: readonly VersionRow[], templateId: string, month: string): VersionRow | null {
  let found: VersionRow | null = null
  for (const v of versions) {
    if (
      v.templateId === templateId &&
      v.effectiveMonth <= month &&
      (!found || v.effectiveMonth > found.effectiveMonth)
    ) {
      found = v
    }
  }
  return found
}

// ── Each person's structure ─────────────────────────────────────────────────────────────────────────────────────────

export interface StructureRow {
  staffId: string
  effectiveMonth: string
  templateId: string | null
  basicPayPaise: number
  tdsMonthlyPaise: number
}

export async function structureRows({ tx }: SchoolScope, staffId?: string): Promise<StructureRow[]> {
  const { rows } = await tx.execute<{
    staff_id: string
    effective_month: string
    template_id: string | null
    basic_pay_paise: string | number
    tds_monthly_paise: string | number
  }>(sql`SELECT staff_id, effective_month, template_id, basic_pay_paise, tds_monthly_paise
           FROM staff_salary_structures ${staffId ? sql`WHERE staff_id = ${staffId}` : sql``}
          ORDER BY staff_id, effective_month`)
  return rows.map((r) => ({
    staffId: r.staff_id,
    effectiveMonth: r.effective_month,
    templateId: r.template_id,
    basicPayPaise: Number(r.basic_pay_paise),
    tdsMonthlyPaise: Number(r.tds_monthly_paise),
  }))
}

/** A person's structure in a month (the latest at or before it), and the next one after it. */
export function structureFor(
  rows: readonly StructureRow[],
  staffId: string,
  month: string,
): { current: StructureRow | null; upcoming: StructureRow | null } {
  let current: StructureRow | null = null
  let upcoming: StructureRow | null = null
  for (const r of rows) {
    if (r.staffId !== staffId) continue
    if (r.effectiveMonth <= month) {
      if (!current || r.effectiveMonth > current.effectiveMonth) current = r
    } else if (!upcoming || r.effectiveMonth < upcoming.effectiveMonth) upcoming = r
  }
  return { current, upcoming }
}

/** What a structure pays in a month: its template's components in force then (none without a template). */
export function componentsOf(
  structure: Pick<StructureRow, 'templateId'>,
  versions: readonly VersionRow[],
  month: string,
): SalaryComponent[] {
  return structure.templateId ? (versionFor(versions, structure.templateId, month)?.components ?? []) : []
}

function resolved(
  row: StructureRow,
  templates: readonly TemplateRow[],
  versions: readonly VersionRow[],
  month: string,
  rules: StatutoryRules,
): ApiResolvedStructure {
  return {
    effectiveMonth: row.effectiveMonth,
    templateKey: templates.find((t) => t.id === row.templateId)?.key ?? null,
    basicPayPaise: row.basicPayPaise,
    tdsMonthlyPaise: row.tdsMonthlyPaise,
    // PF, ESI and professional tax as a payslip of that month would take them: by the rules in force in it.
    ...resolveStructure(row.basicPayPaise, row.tdsMonthlyPaise, componentsOf(row, versions, month), { month, rules }),
  }
}

/** GET /payroll/structures: the templates as they stand this month, what is scheduled, and everyone's structure. */
export async function salarySetup(scope: SchoolScope, today: string): Promise<ApiSalarySetup> {
  const month = monthOf(today)
  const { templates, versions } = await templatesOf(scope)
  const rows = await structureRows(scope)
  const staff = await currentHrStaff(scope)
  const locked = await lastLockedMonth(scope)
  const statutory = await ruleVersions(scope)
  const rulesOf = (m: string) => rulesFor(statutory.versions, m).rules
  const apiTemplates: ApiSalaryTemplate[] = templates.map((t) => {
    const id = t.id ?? t.key
    const now = versionFor(versions, id, month)
    return {
      key: t.key,
      name: t.name,
      description: t.description,
      basicMinPaise: t.basicMinPaise,
      basicMaxPaise: t.basicMaxPaise,
      components: now?.components ?? [],
      effectiveMonth: now?.effectiveMonth ?? month,
      scheduled: versions
        .filter((v) => v.templateId === id && v.effectiveMonth > month)
        .map((v) => ({
          effectiveMonth: v.effectiveMonth,
          summary: v.summary,
          components: v.components,
          byName: v.byName,
          on: istDateOf(v.at),
        })),
    }
  })
  const structures: ApiStaffStructure[] = staff.map((s) => {
    const { current, upcoming } = structureFor(rows, s.id, month)
    return {
      staff: toHrStaff(s),
      current: current ? resolved(current, templates, versions, month, rulesOf(month)) : null,
      upcoming: upcoming
        ? resolved(upcoming, templates, versions, upcoming.effectiveMonth, rulesOf(upcoming.effectiveMonth))
        : null,
    }
  })
  return {
    month,
    earliestEffectiveMonth: locked ? addMonths(locked, 1) : null,
    templates: apiTemplates,
    staff: structures,
    statutoryRules: rulesOf(month),
  }
}

/** A change may take effect from a month after the latest locked run, and at most two years ahead. */
export async function checkEffectiveMonth(scope: SchoolScope, effectiveMonth: string, today: string): Promise<void> {
  const locked = await lastLockedMonth(scope)
  if (locked && effectiveMonth <= locked) {
    throw refusal(
      'payroll_locked',
      `Payroll is locked up to ${locked}. Choose ${addMonths(locked, 1)} or a later month: earlier months never change.`,
      { lockedMonth: locked, earliestEffectiveMonth: addMonths(locked, 1) },
    )
  }
  if (effectiveMonth > addMonths(monthOf(today), 24)) {
    throw new AppError('bad_request', 'Choose a month within the next two years.')
  }
}

/**
 * A template's components from a month onward (PUT: saving the same month again replaces what was scheduled for it).
 * Earlier versions stay as they were, so earlier payroll months are worked out as before.
 */
export async function scheduleTemplateChange(
  scope: SchoolScope,
  clock: Clock,
  key: string,
  body: TemplateChangeBody,
  actor: HrActor,
  today: string,
): Promise<{ before: SalaryComponent[] | null; template: string; replaced: boolean }> {
  const problem = componentsProblem(body.components)
  if (problem) throw new AppError('bad_request', problem)
  await lockPayroll(scope)
  const templates = await ensureSalaryTemplates(scope, clock)
  const template = templates.find((t) => t.key === key)
  if (!template) throw new AppError('not_found', 'The school has no such salary structure.')
  await checkEffectiveMonth(scope, body.effectiveMonth, today)
  const versions = await templateVersions(scope)
  const before = versionFor(versions, template.id, body.effectiveMonth)
  const now = clock.now().toISOString()
  const { rows } = await scope.tx.execute<{ inserted: boolean }>(sql`
    INSERT INTO salary_template_versions (id, school_id, template_id, effective_month, components, summary, created_by,
                                          created_by_name, created_at)
    VALUES (${uuidv7(clock.now().getTime())}::uuid, ${scope.schoolId}::uuid, ${template.id}::uuid,
            ${body.effectiveMonth}, ${JSON.stringify(body.components)}::jsonb, ${body.summary?.trim() || null},
            ${actor.userId}::uuid, ${actor.name}, ${now}::timestamptz)
    ON CONFLICT ON CONSTRAINT salary_template_versions_one_per_month DO UPDATE
      SET components = EXCLUDED.components, summary = EXCLUDED.summary, created_by = EXCLUDED.created_by,
          created_by_name = EXCLUDED.created_by_name, created_at = EXCLUDED.created_at
    RETURNING (xmax = 0) AS inserted`)
  return { before: before?.components ?? null, template: template.name, replaced: rows[0]?.inserted === false }
}

/**
 * A person's structure from a month onward: the template (or none), the basic pay and the monthly TDS. Saving the same
 * month again replaces it. Nobody sets their own pay (403). When it is in force this month, the staff record's basic
 * pay follows it, so the profile and payroll agree.
 */
export async function assignStructure(
  scope: SchoolScope,
  clock: Clock,
  staffId: string,
  body: AssignStructureBody,
  actor: HrActor,
  today: string,
): Promise<{ before: StructureRow | null; after: StructureRow; staffName: string; template: string | null }> {
  if (actor.staffId === staffId) {
    throw new AppError('forbidden', "You can't set your own pay.", { details: { reason: 'own_pay' } })
  }
  await lockPayroll(scope)
  const staff = await hrStaffById(scope, staffId)
  if (!staff) throw new AppError('not_found', 'No such staff member.')
  const templates = await ensureSalaryTemplates(scope, clock)
  const template = body.templateKey === null ? null : templates.find((t) => t.key === body.templateKey)
  if (template === undefined) throw new AppError('bad_request', 'The school has no such salary structure.')
  await checkEffectiveMonth(scope, body.effectiveMonth, today)
  const existing = await structureRows(scope, staffId)
  const { current } = structureFor(existing, staffId, body.effectiveMonth)
  const { rows: pay } = await scope.tx.execute<{ basic_pay_paise: string | number | null }>(
    sql`SELECT basic_pay_paise FROM staff WHERE id = ${staffId}`,
  )
  const basicPayPaise = body.basicPayPaise ?? current?.basicPayPaise ?? Number(pay[0]?.basic_pay_paise ?? 0)
  const tdsMonthlyPaise = body.tdsMonthlyPaise ?? current?.tdsMonthlyPaise ?? 0
  const now = clock.now().toISOString()
  await scope.tx.execute(sql`
    INSERT INTO staff_salary_structures (id, school_id, staff_id, effective_month, template_id, basic_pay_paise,
                                         tds_monthly_paise, created_by, created_by_name, created_at)
    VALUES (${uuidv7(clock.now().getTime())}::uuid, ${scope.schoolId}::uuid, ${staffId}::uuid, ${body.effectiveMonth},
            ${template?.id ?? null}::uuid, ${basicPayPaise}, ${tdsMonthlyPaise}, ${actor.userId}::uuid, ${actor.name},
            ${now}::timestamptz)
    ON CONFLICT ON CONSTRAINT staff_salary_structures_one_per_month DO UPDATE
      SET template_id = EXCLUDED.template_id, basic_pay_paise = EXCLUDED.basic_pay_paise,
          tds_monthly_paise = EXCLUDED.tds_monthly_paise, created_by = EXCLUDED.created_by,
          created_by_name = EXCLUDED.created_by_name, created_at = EXCLUDED.created_at`)
  // The staff record shows the basic pay in force now.
  const after = await structureRows(scope, staffId)
  const inForce = structureFor(after, staffId, monthOf(today)).current
  if (inForce) {
    await scope.tx.execute(
      sql`UPDATE staff SET basic_pay_paise = ${inForce.basicPayPaise}
           WHERE id = ${staffId} AND basic_pay_paise IS DISTINCT FROM ${inForce.basicPayPaise}`,
    )
  }
  return {
    before: existing.find((r) => r.effectiveMonth === body.effectiveMonth) ?? current,
    after: after.find((r) => r.effectiveMonth === body.effectiveMonth)!,
    staffName: staff.name,
    template: template?.name ?? null,
  }
}
