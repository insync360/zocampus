// Syllabus plans and chapters (Prompt 24; COM-8): the readers (every figure worked out here with shared/learning.ts,
// for the school's day, so the teacher's ring, the principal's gap and the dashboard's counts agree), Create plan, the
// office's inline chapter edits, Recalculate expected, and the teacher's progress update.
import { sql } from 'drizzle-orm'
import {
  chapterStatusFor,
  isBehind,
  isStale,
  replanChapters,
  syllabusProgress,
  type ApiChapter,
  type ApiSyllabusPlan,
  type ChapterEditBody,
  type SyllabusPlanCreateBody,
} from '@shared/learning'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'

type PlanRow = {
  id: string
  section_id: string
  subject_id: string
  teacher_id: string
  last_updated_on: string | null
  tracked_expected_pct: number | null
  tracked_actual_pct: number | null
}

type ChapterRow = {
  id: string
  plan_id: string
  position: number
  title: string
  target_start: string
  target_end: string
  actual_end: string | null
  progress_pct: number
  note: string | null
}

const PLAN_COLUMNS = sql`p.id, p.section_id, p.subject_id, p.teacher_id, p.last_updated_on::text AS last_updated_on,
  p.tracked_expected_pct, p.tracked_actual_pct`
const CHAPTER_COLUMNS = sql`c.id, c.plan_id, c.position, c.title, c.target_start::text AS target_start,
  c.target_end::text AS target_end, c.actual_end::text AS actual_end, c.progress_pct, c.note`

function toChapter(c: ChapterRow): ApiChapter {
  return {
    id: c.id,
    position: c.position,
    title: c.title,
    targetStart: c.target_start,
    targetEnd: c.target_end,
    actualEnd: c.actual_end,
    progressPct: c.progress_pct,
    status: chapterStatusFor(c.progress_pct),
    note: c.note,
  }
}

/** A plan with its figures for `today`. */
export function toPlan(p: PlanRow, chapters: ChapterRow[], today: string): ApiSyllabusPlan {
  const tracked = p.tracked_expected_pct !== null && p.tracked_actual_pct !== null
  const list = chapters.map(toChapter)
  const { expectedPct, actualPct } = tracked
    ? { expectedPct: p.tracked_expected_pct!, actualPct: p.tracked_actual_pct! }
    : syllabusProgress(list, today)
  const gap = expectedPct - actualPct
  return {
    id: p.id,
    sectionId: p.section_id,
    subjectId: p.subject_id,
    teacherId: p.teacher_id,
    lastUpdated: p.last_updated_on,
    tracked,
    expectedPct,
    actualPct,
    gap,
    behind: isBehind(gap),
    stale: isStale(p.last_updated_on, today),
    chapters: list,
  }
}

export type PlanFilter =
  { all: true } | { teacherId: string; classSubjects: { sectionId: string; subjectId: string }[] }

/**
 * The plans in a filter, largest gap first: every plan of this year's sections, or a teacher's (hers, or a
 * class-subject she teaches).
 */
export async function listPlans(scope: SchoolScope, filter: PlanFilter, today: string): Promise<ApiSyllabusPlan[]> {
  const { tx } = scope
  const where =
    'all' in filter
      ? sql`TRUE`
      : sql`(p.teacher_id = ${filter.teacherId} OR (p.section_id, p.subject_id) IN (
              SELECT * FROM unnest(${sql.param(filter.classSubjects.map((c) => c.sectionId))}::uuid[],
                                   ${sql.param(filter.classSubjects.map((c) => c.subjectId))}::uuid[])))`
  const { rows: plans } = await tx.execute<PlanRow>(sql`
    SELECT ${PLAN_COLUMNS} FROM syllabus_plans p
      JOIN sections sec ON sec.school_id = p.school_id AND sec.id = p.section_id
      JOIN academic_years y ON y.school_id = sec.school_id AND y.id = sec.academic_year_id AND y.id = (SELECT app_year_id())
     WHERE ${where}
     ORDER BY p.id`)
  if (!plans.length) return []
  const { rows: chapters } = await tx.execute<ChapterRow>(sql`
    SELECT ${CHAPTER_COLUMNS} FROM syllabus_chapters c
     WHERE c.plan_id = ANY(${sql.param(plans.map((p) => p.id))}::uuid[])
     ORDER BY c.plan_id, c.position`)
  const byPlan = new Map<string, ChapterRow[]>()
  for (const c of chapters) byPlan.set(c.plan_id, [...(byPlan.get(c.plan_id) ?? []), c])
  return plans
    .map((p) => toPlan(p, byPlan.get(p.id) ?? [], today))
    .sort((a, b) => b.gap - a.gap || a.id.localeCompare(b.id))
}

/** One plan's row (locked for a write when `lock`), or null. */
export async function getPlanRow({ tx }: SchoolScope, id: string, lock = false): Promise<PlanRow | null> {
  const { rows } = await tx.execute<PlanRow>(sql`
    SELECT ${PLAN_COLUMNS} FROM syllabus_plans p WHERE p.id = ${id} ${lock ? sql`FOR UPDATE OF p` : sql``}`)
  return rows[0] ?? null
}

export async function getPlan(scope: SchoolScope, id: string, today: string): Promise<ApiSyllabusPlan | null> {
  const row = await getPlanRow(scope, id)
  if (!row) return null
  return toPlan(row, await chaptersOf(scope, id), today)
}

async function chaptersOf({ tx }: SchoolScope, planId: string): Promise<ChapterRow[]> {
  const { rows } = await tx.execute<ChapterRow>(sql`
    SELECT ${CHAPTER_COLUMNS} FROM syllabus_chapters c WHERE c.plan_id = ${planId} ORDER BY c.position`)
  return rows
}

/** What the create needs checked: the section is this year's, the teacher is on the staff (not left). */
export async function planTargets(
  { tx }: SchoolScope,
  input: Pick<SyllabusPlanCreateBody, 'sectionId' | 'subjectId' | 'teacherId'>,
): Promise<{ section: boolean; subject: boolean; teacher: boolean }> {
  const { rows } = await tx.execute<{ section: boolean; subject: boolean; teacher: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM sections sec
                     JOIN academic_years y ON y.school_id = sec.school_id AND y.id = sec.academic_year_id AND y.id = (SELECT app_year_id())
                    WHERE sec.id = ${input.sectionId}) AS section,
           EXISTS (SELECT 1 FROM subjects WHERE id = ${input.subjectId}) AS subject,
           EXISTS (SELECT 1 FROM staff WHERE id = ${input.teacherId} AND status <> 'left') AS teacher`)
  return rows[0] ?? { section: false, subject: false, teacher: false }
}

/** Create plan: the plan (counted as updated today) and its chapters. 409 when the class-subject has one. */
export async function createPlan(
  scope: SchoolScope,
  input: SyllabusPlanCreateBody,
  today: string,
  createdBy: string,
  now: Date,
): Promise<string> {
  const { tx, schoolId } = scope
  const id = uuidv7(now.getTime())
  const inserted = await tx.execute(sql`
    INSERT INTO syllabus_plans (id, school_id, section_id, subject_id, teacher_id, last_updated_on, created_by)
    VALUES (${id}, ${schoolId}, ${input.sectionId}, ${input.subjectId}, ${input.teacherId}, ${today}::date, ${createdBy})
    ON CONFLICT (school_id, section_id, subject_id) DO NOTHING`)
  if (!inserted.rowCount) throw new AppError('conflict', 'This class and subject already has a plan.')
  const values = input.chapters.map(
    (c, i) => sql`(${uuidv7(now.getTime())}::uuid, ${schoolId}::uuid, ${id}::uuid, ${i + 1}, ${c.title},
                   ${c.targetStart}::date, ${c.targetEnd}::date)`,
  )
  await tx.execute(sql`
    INSERT INTO syllabus_chapters (id, school_id, plan_id, position, title, target_start, target_end)
    VALUES ${sql.join(values, sql`, `)}`)
  return id
}

export interface ChapterChange {
  chapterId: string
  before: Record<string, unknown>
  after: Record<string, unknown>
}

/** The fields of a chapter the office or the teacher may change, as the audit shows them. */
function auditFields(c: ChapterRow) {
  return {
    targetStart: c.target_start,
    targetEnd: c.target_end,
    actualEnd: c.actual_end,
    progressPct: c.progress_pct,
  }
}

async function writeChapter(
  { tx }: SchoolScope,
  next: Pick<ChapterRow, 'id' | 'target_start' | 'target_end' | 'actual_end' | 'progress_pct' | 'note'>,
) {
  await tx.execute(sql`
    UPDATE syllabus_chapters
       SET target_start = ${next.target_start}::date, target_end = ${next.target_end}::date,
           actual_end = ${next.actual_end}::date, progress_pct = ${next.progress_pct}, note = ${next.note}
     WHERE id = ${next.id}`)
}

/**
 * The office's inline edit of one chapter (the plan is locked by the caller). Dates: the end never before the start
 * (a start after the end moves the end with it, as the screen does); "completed on" only at 100% and never after
 * today. Progress: 100% records a completion day (the one given, the one it had, or today), anything less clears it.
 * The teacher's last update stays.
 */
export async function editChapter(
  scope: SchoolScope,
  planId: string,
  chapterId: string,
  edit: ChapterEditBody,
  today: string,
): Promise<ChapterChange> {
  const chapter = (await chaptersOf(scope, planId)).find((c) => c.id === chapterId)
  if (!chapter) throw new AppError('not_found', 'No such chapter in this plan.')
  const next = { ...chapter }
  if (edit.targetStart !== undefined) {
    next.target_start = edit.targetStart
    if (edit.targetEnd === undefined && next.target_end < edit.targetStart) next.target_end = edit.targetStart
  }
  if (edit.targetEnd !== undefined) next.target_end = edit.targetEnd
  if (next.target_end < next.target_start) throw new AppError('bad_request', 'A chapter cannot end before it starts.')
  if (edit.progressPct !== undefined) {
    next.progress_pct = edit.progressPct
    next.actual_end = edit.progressPct >= 100 ? (chapter.actual_end ?? today) : null
  }
  if (edit.actualEnd !== undefined) {
    if (next.progress_pct < 100) throw new AppError('bad_request', 'Set progress to 100% first.')
    if (edit.actualEnd > today) throw new AppError('bad_request', 'The completion date cannot be later than today.')
    next.actual_end = edit.actualEnd
  }
  await writeChapter(scope, next)
  return { chapterId, before: auditFields(chapter), after: auditFields(next) }
}

/**
 * Recalculate expected: the unfinished chapters spread evenly from today to the plan's last target date (the plan is
 * locked by the caller). 409 when every chapter is complete or the plan has none. Returns the expected figure before
 * and after, and how many chapters moved.
 */
export async function recalculatePlan(
  scope: SchoolScope,
  planId: string,
  today: string,
): Promise<{ moved: number; expectedBefore: number; expectedAfter: number }> {
  const chapters = await chaptersOf(scope, planId)
  const asDates = chapters.map((c) => ({
    ...c,
    targetStart: c.target_start,
    targetEnd: c.target_end,
    progressPct: c.progress_pct,
  }))
  const open = asDates.filter((c) => c.progressPct < 100)
  if (!open.length) throw new AppError('conflict', 'Every chapter is complete: there is nothing to spread.')
  const lastEnd = asDates.reduce((m, c) => (c.targetEnd > m ? c.targetEnd : m), '')
  if (lastEnd <= today) {
    throw new AppError('conflict', 'The last target date has passed. Move the last chapter later first.')
  }
  const replanned = replanChapters(asDates, today)
  let moved = 0
  for (const c of replanned) {
    if (c.targetStart === c.target_start && c.targetEnd === c.target_end) continue
    moved++
    await writeChapter(scope, { ...c, target_start: c.targetStart, target_end: c.targetEnd })
  }
  return {
    moved,
    expectedBefore: syllabusProgress(asDates, today).expectedPct,
    expectedAfter: syllabusProgress(replanned, today).expectedPct,
  }
}

/**
 * The teacher's progress update on one chapter (the plan is locked by the caller): progress, the completion day at
 * 100% (kept if it had one, else today), the note (empty clears it), and the plan's last update moves to today.
 */
export async function updateProgress(
  scope: SchoolScope,
  planId: string,
  chapterId: string,
  input: { progressPct: number; note?: string },
  today: string,
  lastUpdatedBefore: string | null,
): Promise<ChapterChange & { noteChanged: boolean }> {
  const chapter = (await chaptersOf(scope, planId)).find((c) => c.id === chapterId)
  if (!chapter) throw new AppError('not_found', 'No such chapter in this plan.')
  const note = input.note === undefined ? chapter.note : input.note.trim() || null
  const next = {
    ...chapter,
    progress_pct: input.progressPct,
    actual_end: input.progressPct >= 100 ? (chapter.actual_end ?? today) : null,
    note,
  }
  await writeChapter(scope, next)
  await scope.tx.execute(sql`UPDATE syllabus_plans SET last_updated_on = ${today}::date WHERE id = ${planId}`)
  return {
    chapterId,
    before: { ...auditFields(chapter), lastUpdated: lastUpdatedBefore },
    after: { ...auditFields(next), lastUpdated: today },
    noteChanged: note !== chapter.note,
  }
}
