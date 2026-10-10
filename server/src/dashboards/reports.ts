// The reports the viewer reads from the server (Prompt 27; PRD ACA-6), and each report's rows for its export. A report
// and its export are built by the same function here, so a file's totals are the screen's.
import {
  attendanceRegisterRow,
  isBelowThreshold,
  percentOf,
  REPORT_ROW_CAP,
  type ApiBelowThresholdReport,
  type ApiBelowThresholdRow,
  type ApiDataGapsReport,
  type AttendanceRegisterRow,
} from '@shared/dashboards'
import { BEHIND_GAP, type ApiSyllabusPlan } from '@shared/learning'
import { overviewOn } from '../attendance/office'
import type { SchoolScope } from '../db/school-scope'
import { learningRefs } from '../learning/common'
import { listPlans } from '../learning/syllabus'
import { countDirectory, directoryPage, scopedStudents } from './directory'
import type { SchoolFacts } from './facts'

const ALL = { all: true } as const

/**
 * Students whose attendance this year is under a level, lowest first: the school's per-student figures (the ones the
 * dashboard's alert counts), joined to the students' directory. Only students with a register day are counted.
 */
export async function belowThresholdReport(
  scope: SchoolScope,
  facts: Pick<SchoolFacts, 'today' | 'yearStartsOn' | 'studentYear'>,
  options: { threshold: number; sectionId?: string; cap?: number },
): Promise<ApiBelowThresholdReport> {
  const cap = options.cap ?? REPORT_ROW_CAP
  // One section: "students counted" and "the lowest" are that section's, like the rows.
  const inSection = options.sectionId
    ? new Set((await scopedStudents(scope, { sectionIds: [options.sectionId] })).map((s) => s.id))
    : null
  const pctOf = new Map<string, { pct: number; days: number }>()
  let lowest: number | null = null
  let counted = 0
  for (const [id, y] of facts.studentYear) {
    if (inSection && !inSection.has(id)) continue
    const pct = percentOf(y.score, y.days)
    if (pct === null) continue
    counted += 1
    if (lowest === null || pct < lowest) lowest = pct
    if (isBelowThreshold(pct, options.threshold)) pctOf.set(id, { pct, days: y.days })
  }
  const ids = [...pctOf.keys()]
  const students = ids.length
    ? await directoryPage(scope, { scope: ALL, studentIds: ids, sectionId: options.sectionId }, ids.length)
    : []
  const rows: ApiBelowThresholdRow[] = students
    .map(({ apaarId: _apaar, ...s }) => ({ ...s, attendancePct: pctOf.get(s.id)!.pct, days: pctOf.get(s.id)!.days }))
    .sort((a, b) => a.attendancePct - b.attendancePct || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  return {
    today: facts.today,
    from: facts.yearStartsOn,
    threshold: options.threshold,
    rows: rows.slice(0, cap),
    studentsCounted: counted,
    lowestPct: lowest,
    truncated: rows.length > cap,
  }
}

/** Active students with no APAAR id (UDISE+ and the board list need one), in class and roll order. */
export async function dataGapsReport(
  scope: SchoolScope,
  options: { className?: string; cap?: number },
): Promise<ApiDataGapsReport> {
  const cap = options.cap ?? REPORT_ROW_CAP
  const page = await directoryPage(scope, { scope: ALL, missingApaar: true, className: options.className }, cap + 1)
  return {
    rows: page.slice(0, cap).map(({ apaarId: _apaar, ...s }) => s),
    students: await countDirectory(scope, { scope: ALL, className: options.className }),
    truncated: page.length > cap,
  }
}

/** The attendance register report: every section of the day, as the console's Today has it. */
export async function attendanceRegisterRows(
  scope: SchoolScope,
  date: string,
  filter: { className?: string; status?: 'marked' | 'unmarked' },
): Promise<AttendanceRegisterRow[]> {
  const overview = await overviewOn(scope, date)
  return overview.sections
    .map(attendanceRegisterRow)
    .filter(
      (r) =>
        (!filter.className || r.section.className === filter.className) &&
        (!filter.status || (filter.status === 'marked' ? r.present !== null : r.present === null)),
    )
}

export interface SyllabusPacingRow {
  plan: ApiSyllabusPlan
  classLabel: string
  className: string
  subject: string
  teacher: string
}

/** Syllabus pacing: every plan with the figures the academics screens show, largest gap first. */
export async function syllabusPacingRows(
  scope: SchoolScope,
  today: string,
  filter: { className?: string; behind?: boolean },
): Promise<SyllabusPacingRow[]> {
  const plans = await listPlans(scope, ALL, today)
  const refs = await learningRefs(scope, {
    sectionIds: plans.map((p) => p.sectionId),
    subjectIds: plans.map((p) => p.subjectId),
    teacherIds: plans.map((p) => p.teacherId),
  })
  const sections = new Map(refs.sections.map((s) => [s.id, s]))
  const subjects = new Map(refs.subjects.map((s) => [s.id, s.name]))
  const teachers = new Map(refs.teachers.map((t) => [t.id, t.name]))
  return plans
    .map((plan) => ({
      plan,
      classLabel: sections.get(plan.sectionId)?.label ?? '',
      className: sections.get(plan.sectionId)?.className ?? '',
      subject: subjects.get(plan.subjectId) ?? '',
      teacher: teachers.get(plan.teacherId) ?? '',
    }))
    .filter(
      (r) => (!filter.className || r.className === filter.className) && (!filter.behind || r.plan.gap > BEHIND_GAP),
    )
}
