// The school's own setup wizard and profile on the API (Prompt 8; PRD PLAT-5, CORE-7). Everything runs as app_user
// inside withSchool, so a school only ever reads and writes its own rows.
//
// Setup progress is one school_setup_steps row per completed step, with what the step saved. Steps are done in order:
// a step can be saved (again) once every step before it is done, so the wizard opens at the school's real progress
// (shared/onboarding.ts setupDone) after a reload or on another device. Each save is audited (setup.step_completed).
//
// The profile is the schools row (name, board, address) plus schools.settings.profile (phone, email, website,
// financial year, languages offered) and the current academic year. Saving is audited (settings.profile_changed;
// the audit helper masks the phone and email).
import { and, asc, eq, sql } from 'drizzle-orm'
import {
  SCHOOL_LANGUAGE_LABEL,
  SETUP_STEPS,
  setupDone,
  type MessagingChannel,
  type SchoolLanguage,
  type SchoolProfileData,
  type SetupProgress,
  type SetupStep,
} from '@shared/onboarding'
import { audit, type AuditContext } from '../audit/audit'
import { academicYears, classes, schools, sections, subjects } from '../db/core-schema'
import { schoolSetupSteps } from '../db/onboarding-schema'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'

const invalid = (path: string, message: string) =>
  new AppError('validation_failed', message, { details: [{ path, message, code: 'custom' }] })

type Json = Parameters<typeof audit>[4]

async function schoolRow({ tx }: SchoolScope, forUpdate = false) {
  const query = tx
    .select({
      name: schools.name,
      board: schools.board,
      address: schools.address,
      settings: schools.settings,
      languages: schools.languages,
      channels: schools.messagingChannels,
    })
    .from(schools)
  const [row] = forUpdate ? await query.for('update') : await query
  if (!row) throw new AppError('not_found', 'School not found.')
  return row
}

export async function setupProgress(scope: SchoolScope): Promise<SetupProgress> {
  const { tx } = scope
  const steps = await tx
    .select({ step: schoolSetupSteps.step, completedAt: schoolSetupSteps.completedAt, data: schoolSetupSteps.data })
    .from(schoolSetupSteps)
  const school = await schoolRow(scope)
  const [year] = await tx.select({ id: academicYears.id }).from(academicYears).where(eq(academicYears.isCurrent, true))
  const classRows = await tx
    .select({
      name: classes.name,
      sections: sql<string[]>`coalesce(array_agg(${sections.name} ORDER BY ${sections.name})
                               FILTER (WHERE ${sections.id} IS NOT NULL), '{}')`,
    })
    .from(classes)
    .leftJoin(
      sections,
      and(
        eq(sections.schoolId, classes.schoolId),
        eq(sections.classId, classes.id),
        year ? eq(sections.academicYearId, year.id) : sql`false`,
      ),
    )
    .groupBy(classes.id, classes.name, classes.sortOrder)
    .orderBy(asc(classes.sortOrder), asc(classes.name))
  const subjectRows = await tx.select({ name: subjects.name }).from(subjects).orderBy(asc(subjects.name))
  const { rows: counts } = await tx.execute<{ staff: number; students: number }>(sql`
    SELECT (SELECT count(*) FROM staff WHERE status <> 'left')::int AS staff,
           (SELECT count(*) FROM students WHERE status = 'active')::int AS students`)
  return {
    done: setupDone(new Set(steps.map((s) => s.step))),
    total: SETUP_STEPS.length,
    steps: Object.fromEntries(
      steps.map((s) => [s.step, { completedAt: s.completedAt.toISOString(), data: s.data }]),
    ) as SetupProgress['steps'],
    structure: {
      board: school.board,
      classes: classRows.map((c) => ({ name: c.name, sections: c.sections })),
      subjects: subjectRows.map((s) => s.name),
      staff: counts[0]?.staff ?? 0,
      students: counts[0]?.students ?? 0,
      channels: school.channels as MessagingChannel[],
      languages: school.languages as SchoolLanguage[],
    },
  }
}

/** The step's data, checked beyond its shape against the school (dates inside the year, channels the school has). */
function checkStepData(
  step: SetupStep,
  data: Record<string, unknown>,
  school: { channels: string[]; languages: string[] },
) {
  if (step === 'year') {
    const { yearStart, yearEnd, terms } = data as {
      yearStart: string
      yearEnd: string
      terms: { name: string; from: string; to: string }[]
    }
    if (yearStart >= yearEnd) throw invalid('data.yearEnd', 'The year has to end after it starts.')
    terms.forEach((t, i) => {
      if (t.from > t.to) throw invalid(`data.terms.${i}`, `${t.name} has to end after it starts.`)
      if (t.from < yearStart || t.to > yearEnd) throw invalid(`data.terms.${i}`, `${t.name} falls outside the year.`)
      if (i > 0 && t.from <= terms[i - 1]!.to) throw invalid(`data.terms.${i}`, `${t.name} overlaps the term before.`)
    })
  }
  if (step === 'messages') {
    // Messages go out in the languages the School OS team switched on (the template languages).
    const offered = school.languages.map((l) => SCHOOL_LANGUAGE_LABEL[l as SchoolLanguage]).filter(Boolean)
    const parentLanguage = data.parentLanguage as string
    if (!offered.includes(parentLanguage)) {
      throw invalid('data.parentLanguage', `Messages can go out in ${offered.join(', ')} for this school.`)
    }
    if (!(data.languages as string[]).includes(parentLanguage)) {
      throw invalid('data.parentLanguage', "Choose the parents' language from the languages offered.")
    }
    const channels = (data.channels as string[]).filter((c) => c !== 'app')
    const off = channels.filter((c) => !school.channels.includes(c))
    if (off.length) {
      throw invalid('data.channels', `Not switched on for this school yet: ${off.join(', ')}. Ask the School OS team.`)
    }
  }
}

export async function completeSetupStep(
  scope: SchoolScope,
  ctx: AuditContext,
  input: { step: SetupStep; data: Record<string, unknown>; userId: string; now: Date },
): Promise<SetupProgress> {
  const { tx, schoolId } = scope
  // Serialise saves for the school (two tabs at once), then check the order.
  const school = await schoolRow(scope, true)
  const done = await tx.select({ step: schoolSetupSteps.step, data: schoolSetupSteps.data }).from(schoolSetupSteps)
  const index = SETUP_STEPS.indexOf(input.step)
  const reached = setupDone(new Set(done.map((d) => d.step)))
  if (index > reached) {
    throw new AppError('conflict', `Finish step ${reached + 1} first.`, { details: { done: reached } })
  }
  checkStepData(input.step, input.data, school)
  const previous = done.find((d) => d.step === input.step)
  const [row] = await tx
    .insert(schoolSetupSteps)
    .values({
      id: uuidv7(input.now.getTime()),
      schoolId,
      step: input.step,
      completedAt: input.now,
      completedBy: input.userId,
      data: input.data,
    })
    .onConflictDoUpdate({
      target: [schoolSetupSteps.schoolId, schoolSetupSteps.step],
      set: { completedAt: input.now, completedBy: input.userId, data: input.data },
    })
    .returning({ id: schoolSetupSteps.id })
  await audit(
    scope,
    ctx,
    'setup.step_completed',
    { type: 'setup_step', id: row!.id, key: input.step },
    previous ? ({ step: input.step, data: previous.data } as Json) : null,
    { step: input.step, data: input.data } as Json,
  )
  return setupProgress(scope)
}

// ── The profile ─────────────────────────────────────────────────────────────────────────────────────────────────────

type ProfileSettings = Partial<Pick<SchoolProfileData, 'phone' | 'email' | 'website' | 'financialYear' | 'languages'>>

function profileOf(settings: Record<string, unknown>): ProfileSettings {
  const p = settings.profile
  return p && typeof p === 'object' && !Array.isArray(p) ? (p as ProfileSettings) : {}
}

export async function schoolProfile(scope: SchoolScope): Promise<SchoolProfileData> {
  const school = await schoolRow(scope)
  const years = await scope.tx
    .select({ label: academicYears.label, current: academicYears.isCurrent })
    .from(academicYears)
    .orderBy(sql`${academicYears.startsOn} DESC`)
  const p = profileOf(school.settings)
  return {
    name: school.name,
    board: school.board ?? '',
    academicYear: years.find((y) => y.current)?.label ?? years[0]?.label ?? '',
    academicYears: years.map((y) => y.label),
    address: school.address ?? '',
    phone: p.phone ?? '',
    email: p.email ?? '',
    website: p.website ?? '',
    financialYear: p.financialYear === 'jan-dec' ? 'jan-dec' : 'apr-mar',
    languages: Array.isArray(p.languages) ? p.languages : ['English'],
  }
}

export type ProfileUpdate = Partial<Omit<SchoolProfileData, 'academicYears'>>

export async function updateSchoolProfile(
  scope: SchoolScope,
  ctx: AuditContext,
  update: ProfileUpdate,
): Promise<SchoolProfileData> {
  const { tx, schoolId } = scope
  await schoolRow(scope, true)
  const before = await schoolProfile(scope)
  const next = { ...before, ...update }
  if (update.academicYear !== undefined && update.academicYear !== before.academicYear) {
    if (!before.academicYears.includes(update.academicYear)) {
      throw invalid('academicYear', 'Choose one of the school’s academic years.')
    }
    // Never back to a year that was rolled over, and never past a year whose students are still in class: that move
    // is the year rollover's (Prompt 34; the database refuses both too, migration 0033).
    const [target] = await tx
      .select({ archivedAt: academicYears.archivedAt })
      .from(academicYears)
      .where(eq(academicYears.label, update.academicYear))
    if (target?.archivedAt) {
      throw new AppError('conflict', `${update.academicYear} is archived. An archived year can't be the current year.`)
    }
    // One current year at a time (a partial unique index): clear, then set.
    await tx.update(academicYears).set({ isCurrent: false }).where(eq(academicYears.isCurrent, true))
    await tx.update(academicYears).set({ isCurrent: true }).where(eq(academicYears.label, update.academicYear))
  }
  const profile: ProfileSettings = {
    phone: next.phone,
    email: next.email,
    website: next.website,
    financialYear: next.financialYear,
    languages: next.languages,
  }
  await tx.execute(sql`
    UPDATE schools
       SET name = ${next.name}, board = ${next.board || null}, address = ${next.address || null},
           settings = jsonb_set(settings, '{profile}', coalesce(settings -> 'profile', '{}'::jsonb) || ${JSON.stringify(profile)}::jsonb, true)
     WHERE id = ${schoolId}`)
  const { academicYears: _years, ...beforeAudit } = before
  const { academicYears: _nextYears, ...afterAudit } = next
  await audit(scope, ctx, 'settings.profile_changed', { type: 'school', id: schoolId }, beforeAudit, afterAudit)
  return schoolProfile(scope)
}
