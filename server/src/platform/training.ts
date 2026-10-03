// Training sandboxes (Prompt 11; PRD PLAT-7): Platform → School → "Create training sandbox" makes a separate tenant at
// <subdomain>-training with the school's settings and structure and generated fake people; "Reset" replaces its people
// with new fake ones. Used to train staff who join mid-year.
//
// One platform_app transaction each, through SECURITY DEFINER functions (migration 0011): create_training_sandbox
// (which creates the school through create_school, copies the settings, marks it as a sandbox and loads the people)
// and reset_training_sandbox (which refuses any school that isn't a sandbox). The sandbox is then moved Draft → Setup
// through transition_school with the console's own checks (a sandbox needs no plan: it is never billed), so the
// platform can invite its admin from School detail → Settings, like any school.
//
// What is copied from the real school: its settings (modules, grading, number formats, languages, messaging channels,
// cap, markup, the UAT whitelist, the brand accent) and its structure (this year, classes, sections, subjects,
// holidays, message templates). Never its people, its profile (the office's phone and email), its GSTIN or its plan.
import { sql } from 'drizzle-orm'
import { TRAINING_SUFFIX } from '@shared/onboarding'
import type { PlatformTx } from '../db/school-scope'
import { buildTrainingPeople, type TrainingSection } from '../db/seed/training'
import { AppError, pgCodeOf } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { requireOwner } from './onboarding'
import { transitionSchool } from './schools'

export interface SandboxCreated {
  sandboxId: string
  subdomain: string
  created: boolean
  people: { staff: number; students: number; guardians: number }
}

export interface SandboxReset {
  sandboxId: string
  deleted: Record<string, number>
  loaded: { staff: number; students: number; guardians: number }
}

type Structure = {
  year: { label: string; startsOn: string }
  classes: { id: string; name: string; sortOrder: number }[]
  sections: { id: string; classId: string; name: string }[]
  subjects: { name: string; code: string; shortName: string | null }[]
  holidays: { date: string; name: string; kind: string }[]
  templates: { key: string; name: string; use: string | null; title: string; variables: string[]; bodies: unknown }[]
}

/** The school's current-year structure (no people), as platform_app. */
async function structureOf(tx: PlatformTx, schoolId: string): Promise<Structure> {
  const { rows: years } = await tx.execute<{ id: string; label: string; starts_on: string }>(sql`
    SELECT id, label, starts_on::text FROM academic_years WHERE school_id = ${schoolId} AND is_current`)
  const year = years[0]
  if (!year) throw new AppError('conflict', 'The school has no current academic year to copy.')
  const { rows: classes } = await tx.execute<{ id: string; name: string; sort_order: number }>(sql`
    SELECT id, name, sort_order FROM classes WHERE school_id = ${schoolId} ORDER BY sort_order, name`)
  const { rows: sections } = await tx.execute<{ id: string; class_id: string; name: string }>(sql`
    SELECT id, class_id, name FROM sections WHERE school_id = ${schoolId} AND academic_year_id = ${year.id}
     ORDER BY class_id, name`)
  const { rows: subjects } = await tx.execute<{ name: string; code: string; short_name: string | null }>(sql`
    SELECT name, code, short_name FROM subjects WHERE school_id = ${schoolId} ORDER BY code`)
  const { rows: holidays } = await tx.execute<{ date: string; name: string; kind: string }>(sql`
    SELECT starts_on::text AS date, name, kind FROM holidays
     WHERE school_id = ${schoolId} AND academic_year_id = ${year.id} ORDER BY starts_on, name`)
  const { rows: templates } = await tx.execute<{
    key: string
    name: string
    use_note: string | null
    title: string
    variables: string[]
    bodies: unknown
  }>(sql`SELECT key, name, use_note, title, variables, bodies FROM message_templates WHERE school_id = ${schoolId}`)
  return {
    year: { label: year.label, startsOn: year.starts_on },
    classes: classes.map((c) => ({ id: c.id, name: c.name, sortOrder: c.sort_order })),
    sections: sections.map((s) => ({ id: s.id, classId: s.class_id, name: s.name })),
    subjects: subjects.map((s) => ({ name: s.name, code: s.code, shortName: s.short_name })),
    holidays,
    templates: templates.map((t) => ({ ...t, use: t.use_note })),
  }
}

/** The create_school seed for the sandbox: the parent's structure under new ids, with fresh number series. */
function sandboxSeed(structure: Structure, ids: () => string) {
  const classIds = new Map(structure.classes.map((c) => [c.id, ids()]))
  const sections = structure.sections.map((s) => ({ id: ids(), class_id: classIds.get(s.classId)!, name: s.name }))
  return {
    seed: {
      academic_year: { id: ids(), label: structure.year.label, starts_on: structure.year.startsOn },
      classes: structure.classes.map((c) => ({ id: classIds.get(c.id)!, name: c.name, sort_order: c.sortOrder })),
      sections,
      subjects: structure.subjects.map((s) => ({ id: ids(), name: s.name, code: s.code, short_name: s.shortName })),
      holidays: structure.holidays.map((h) => ({ id: ids(), date: h.date, name: h.name, kind: h.kind })),
      templates: structure.templates.map((t) => ({ id: ids(), ...t })),
      number_series: (['receipt', 'tc', 'invoice'] as const).map((kind) => ({
        id: ids(),
        kind,
        financial_year: structure.year.label,
        next_value: 1,
      })),
    },
    sections: sections.map((s): TrainingSection => ({
      id: s.id,
      name: s.name,
      className: structure.classes.find((c) => classIds.get(c.id) === s.class_id)?.name ?? '',
    })),
  }
}

const count = (counts: unknown, key: string) =>
  counts && typeof counts === 'object' && typeof (counts as Record<string, unknown>)[key] === 'number'
    ? ((counts as Record<string, number>)[key] ?? 0)
    : 0

export async function createTrainingSandbox(
  tx: PlatformTx,
  input: { parentId: string; sandboxId: string; platformUserId: string; requestId: string; now: Date },
): Promise<SandboxCreated> {
  await requireOwner(tx, input.platformUserId, 'create a training sandbox')
  const { rows } = await tx.execute<{ subdomain: string }>(
    sql`SELECT subdomain FROM schools WHERE id = ${input.parentId}`,
  )
  if (!rows[0]) throw new AppError('not_found', 'There is no such school.')
  const subdomain = `${rows[0].subdomain}${TRAINING_SUFFIX}`
  const ids = () => uuidv7(input.now.getTime())
  const { seed, sections } = sandboxSeed(await structureOf(tx, input.parentId), ids)
  const people = buildTrainingPeople({ sections, ids, joiningDate: seed.academic_year.starts_on })

  let created: boolean
  try {
    const result = await tx.execute<{ created: boolean }>(sql`
      SELECT create_training_sandbox(${input.parentId}::uuid, ${input.sandboxId}::uuid, ${input.platformUserId}::uuid,
                                     ${input.requestId}, ${JSON.stringify(seed)}::jsonb,
                                     ${JSON.stringify(people)}::jsonb) AS created`)
    created = result.rows[0]!.created
  } catch (error) {
    const code = pgCodeOf(error)
    if (code === 'TS001') {
      throw new AppError(
        'conflict',
        'This school can’t have a training sandbox (a sandbox, the demo school, or offboarded).',
      )
    }
    if (code === 'TS002') throw new AppError('conflict', 'This school already has a training sandbox.')
    if (code === '23505') {
      throw new AppError('subdomain_taken', `Another school already uses ${subdomain}.`, {
        details: [{ path: 'subdomain', message: `${subdomain} is taken.` }],
      })
    }
    if (code === 'OB001') throw new AppError('conflict', 'That sandbox id belongs to another school.')
    if (code === '42501') throw new AppError('forbidden', 'Only a platform owner can create a training sandbox.')
    if (code === '23503') throw new AppError('not_found', 'There is no such school.')
    throw error
  }

  if (created) {
    // Nobody signs in to a Draft school: into Setup, so its admin can be invited (no plan needed: never billed).
    await transitionSchool(tx, {
      schoolId: input.sandboxId,
      request: { to: 'setup', reason: 'Training sandbox created' },
      platformUserId: input.platformUserId,
      requestId: input.requestId,
      now: input.now,
    })
  }
  const { rows: counted } = await tx.execute<{ staff: number; students: number; guardians: number }>(sql`
    SELECT (SELECT count(*) FROM staff WHERE school_id = ${input.sandboxId})::int AS staff,
           (SELECT count(*) FROM students WHERE school_id = ${input.sandboxId})::int AS students,
           (SELECT count(*) FROM guardians WHERE school_id = ${input.sandboxId})::int AS guardians`)
  return { sandboxId: input.sandboxId, subdomain, created, people: counted[0]! }
}

export async function resetTrainingSandbox(
  tx: PlatformTx,
  input: { sandboxId: string; platformUserId: string; requestId: string; now: Date },
): Promise<SandboxReset> {
  await requireOwner(tx, input.platformUserId, 'reset a training sandbox')
  const { rows } = await tx.execute<{ is_training: boolean }>(
    sql`SELECT is_training FROM schools WHERE id = ${input.sandboxId}`,
  )
  if (!rows[0]) throw new AppError('not_found', 'There is no such school.')
  if (!rows[0].is_training) throw new AppError('conflict', 'Only a training sandbox can be reset.')
  const { rows: sections } = await tx.execute<{ id: string; name: string; class_name: string; starts_on: string }>(sql`
    SELECT sec.id, sec.name, c.name AS class_name, y.starts_on::text
      FROM sections sec
      JOIN academic_years y ON y.school_id = sec.school_id AND y.id = sec.academic_year_id AND y.is_current
      JOIN classes c ON c.school_id = sec.school_id AND c.id = sec.class_id
     WHERE sec.school_id = ${input.sandboxId}
     ORDER BY c.sort_order, c.name, sec.name`)
  const people = buildTrainingPeople({
    sections: sections.map((s) => ({ id: s.id, name: s.name, className: s.class_name })),
    ids: () => uuidv7(input.now.getTime()),
    joiningDate: sections[0]?.starts_on ?? input.now.toISOString().slice(0, 10),
  })
  let result: { deleted: Record<string, number>; loaded: unknown }
  try {
    const { rows: out } = await tx.execute<{ result: { deleted: Record<string, number>; loaded: unknown } }>(sql`
      SELECT reset_training_sandbox(${input.sandboxId}::uuid, ${input.platformUserId}::uuid, ${input.requestId},
                                    ${JSON.stringify(people)}::jsonb, ${input.now.toISOString()}::timestamptz) AS result`)
    result = out[0]!.result
  } catch (error) {
    const code = pgCodeOf(error)
    if (code === 'TS003') throw new AppError('conflict', 'Only a training sandbox can be reset.')
    if (code === 'TS004') throw new AppError('conflict', 'The sandbox has no current academic year.')
    if (code === 'TS005') throw new AppError('conflict', 'An import is running in the sandbox. Reset once it finishes.')
    if (code === '42501') throw new AppError('forbidden', 'Only a platform owner can reset a training sandbox.')
    throw error
  }
  return {
    sandboxId: input.sandboxId,
    deleted: result.deleted,
    loaded: {
      staff: count(result.loaded, 'staff'),
      students: count(result.loaded, 'students'),
      guardians: count(result.loaded, 'guardians'),
    },
  }
}
