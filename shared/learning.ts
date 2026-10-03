// Homework and syllabus (Prompt 24; PRD COM-8): the contract between the API and the app, and the pure rules both
// sides compute with, so a figure on one screen is the figure on every other (the principal's gap, the dashboard's
// "behind" and "not updated this week" counts, the teacher's ring, Recalculate expected).
//
//   expected %  where the chapters' target dates say the plan should be on a day: a chapter due by then counts 100, one
//               not started by then 0, one in between the share of its span gone by (syllabusProgress)
//   actual %    the average of the chapters' progress
//   gap         expected − actual, in points; "behind" is a gap of more than BEHIND_GAP (10)
//   stale       not updated this week: no progress update since Monday (the IST week; isStale)
//
// Days are ISO dates ("2026-09-10") and all arithmetic is on calendar days (no time zone). The server passes the
// school's day: the IST date, or for the demo school the mock's fixed day (DEMO_SCHOOL_TODAY), which its data was
// seeded around.
import type { ISODate } from './types/common'

// ── Rules ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The demo school's fixed day (the mock's TODAY, Thursday 10 September 2026). */
export const DEMO_SCHOOL_TODAY: ISODate = '2026-09-10'
/** The demo school's fixed clock (the mock's NOW_TIME): new homework there is stamped no earlier than this. */
export const DEMO_SCHOOL_NOW_TIME = '13:10'

/** More than this many points behind = behind schedule (the dashboard alert, the principal's chips, the console). */
export const BEHIND_GAP = 10

export type ChapterStatus = 'not_started' | 'in_progress' | 'completed'

/** 0% = not started, 100% = completed, anything between = in progress. */
export function chapterStatusFor(progressPct: number): ChapterStatus {
  return progressPct <= 0 ? 'not_started' : progressPct >= 100 ? 'completed' : 'in_progress'
}

const DAY_MS = 86_400_000
const dayNumber = (iso: ISODate) =>
  Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / DAY_MS

export function isISODate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const d = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value
}

/** "2026-09-10" + 1 → "2026-09-11". */
export function addDaysISO(iso: ISODate, days: number): ISODate {
  return new Date((dayNumber(iso) + days) * DAY_MS).toISOString().slice(0, 10)
}

/** Whole days from `a` to `b` (negative when b is earlier). */
export function daysBetweenISO(a: ISODate, b: ISODate): number {
  return Math.round(dayNumber(b) - dayNumber(a))
}

/** The Monday of the week `today` is in (Sunday belongs to the week that started six days earlier). */
export function weekStartOf(today: ISODate): ISODate {
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay() // 0 = Sunday
  return addDaysISO(today, weekday === 0 ? -6 : 1 - weekday)
}

/** Not updated this week: never updated, or last updated before this week's Monday. */
export function isStale(lastUpdated: ISODate | null | undefined, today: ISODate): boolean {
  return !lastUpdated || lastUpdated < weekStartOf(today)
}

export function isBehind(gap: number): boolean {
  return gap > BEHIND_GAP
}

export interface ChapterDates {
  targetStart: ISODate
  targetEnd: ISODate
  progressPct: number
}

/** Actual (average progress) and expected (by the target dates, on `today`), both 0–100 and rounded. */
export function syllabusProgress(
  chapters: readonly ChapterDates[],
  today: ISODate,
): { actualPct: number; expectedPct: number } {
  const n = chapters.length || 1
  const actual = chapters.reduce((s, c) => s + c.progressPct, 0) / n
  const expected =
    chapters.reduce((s, c) => {
      if (c.targetEnd <= today) return s + 100
      if (c.targetStart > today) return s
      const span = dayNumber(c.targetEnd) - dayNumber(c.targetStart)
      const done = dayNumber(today) - dayNumber(c.targetStart)
      return s + (span > 0 ? (done / span) * 100 : 100)
    }, 0) / n
  return { actualPct: Math.round(actual), expectedPct: Math.round(expected) }
}

/** `n` consecutive date ranges covering start..end as evenly as whole days allow (Create plan, Recalculate). */
export function spreadDates(start: ISODate, end: ISODate, n: number): { targetStart: ISODate; targetEnd: ISODate }[] {
  const days = Math.max(daysBetweenISO(start, end) + 1, 1)
  return Array.from({ length: n }, (_, i) => {
    const from = Math.floor((i * days) / n)
    const to = Math.max(from, Math.floor(((i + 1) * days) / n) - 1)
    return { targetStart: addDaysISO(start, from), targetEnd: addDaysISO(start, to) }
  })
}

/**
 * Recalculate expected: the unfinished chapters spread evenly from `today` to the plan's last target date (or today,
 * if that has passed); completed chapters keep their dates. Returns the chapters in order with their new dates.
 */
export function replanChapters<C extends ChapterDates>(chapters: readonly C[], today: ISODate): C[] {
  const open = chapters.filter((c) => c.progressPct < 100)
  const lastEnd = chapters.reduce((m, c) => (c.targetEnd > m ? c.targetEnd : m), today)
  // A plan that hasn't reached its first open chapter yet (next term's) isn't pulled forward.
  const firstOpen = open.reduce((m, c) => (c.targetStart < m ? c.targetStart : m), lastEnd)
  const start = firstOpen > today ? firstOpen : today
  const ranges = spreadDates(start, lastEnd, open.length)
  let i = 0
  return chapters.map((c) => (c.progressPct >= 100 ? c : { ...c, ...ranges[i++]! }))
}

// ── Contract: shared shapes ─────────────────────────────────────────────────────────────────────────────────────────

/** The records a response names, so the app can map the API's ids (the demo bridge matches by these natural keys). */
export interface LearningRefs {
  sections: { id: string; className: string; sectionName: string; label: string }[]
  subjects: { id: string; code: string; name: string; shortName: string | null }[]
  teachers: { id: string; employeeId: string; name: string }[]
}

// ── Contract: homework ──────────────────────────────────────────────────────────────────────────────────────────────

export const HOMEWORK_ATTACHMENT_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const
export type HomeworkAttachmentType = (typeof HOMEWORK_ATTACHMENT_TYPES)[number]
export const MAX_HOMEWORK_ATTACHMENT_BYTES = 10 * 1024 * 1024
export const MAX_HOMEWORK_TITLE = 120
export const MAX_HOMEWORK_DESCRIPTION = 2000

export interface HomeworkAttachment {
  fileName: string
  contentType: string | null
  sizeBytes: number | null
  /** A file is stored for it (seeded homework names a file but has none). */
  hasFile: boolean
}

/** One homework, as GET /homework and GET /homework/child/:studentId return it. */
export interface ApiHomework {
  id: string
  sectionId: string
  subjectId: string
  teacherId: string
  title: string
  description: string
  dueDate: ISODate
  /** When it was posted, in IST: "2026-09-09T16:10". */
  postedAt: string
  attachment: HomeworkAttachment | null
  /** Staff only: the class's families (students) at least one of whose parents has opened it, and the class size. */
  seen?: number
  total?: number
  /** Staff only: the students whose parents ticked it done. */
  doneStudentIds?: string[]
  /** A parent's view of one child: whether that child's parents ticked it done. */
  done?: boolean
}

/** GET /homework?sectionId=&subjectId= (staff) and GET /homework/child/:studentId (a parent), newest first. */
export interface HomeworkList {
  homework: ApiHomework[]
  refs: LearningRefs
  /** Pass back as ?cursor= for the next (older) page; null on the last page. */
  nextCursor: string | null
}

/** Page size of the homework lists (default and maximum). */
export const MAX_HOMEWORK_PAGE = 500

export interface HomeworkAttachmentInput {
  uploadId: string
  fileName: string
  contentType: HomeworkAttachmentType
  sizeBytes: number
}

/** POST /homework (a teacher, for a class-subject she teaches). */
export interface HomeworkCreateBody {
  sectionId: string
  subjectId: string
  title: string
  description?: string
  dueDate: ISODate
  attachment?: HomeworkAttachmentInput
}

/** POST /homework/attachments: a signed link to upload the file to, then name `uploadId` in POST /homework. */
export interface HomeworkUploadTicket {
  uploadId: string
  method: 'PUT'
  url: string
  headers: Record<string, string>
  expiresAt: string
}

/** POST /homework/:id/seen (a parent opened it for one child). */
export interface HomeworkSeenBody {
  studentId: string
}

/** PUT /homework/:id/done: the parent's tick for one child. */
export interface HomeworkDoneBody {
  studentId: string
  done: boolean
}

export interface HomeworkDoneResult {
  homeworkId: string
  studentId: string
  done: boolean
}

// ── Contract: syllabus ──────────────────────────────────────────────────────────────────────────────────────────────

export const MAX_CHAPTERS = 60
export const MAX_CHAPTER_TITLE = 120
export const MAX_CHAPTER_NOTE = 500

export interface ApiChapter {
  id: string
  /** 1-based, the chapter's place in the plan. */
  position: number
  title: string
  targetStart: ISODate
  targetEnd: ISODate
  actualEnd: ISODate | null
  progressPct: number
  status: ChapterStatus
  /** The teacher's note from the last progress update. */
  note: string | null
}

export interface ApiSyllabusPlan {
  id: string
  sectionId: string
  subjectId: string
  teacherId: string
  /** The teacher's last progress update (a new plan counts as updated the day it was made). */
  lastUpdated: ISODate | null
  /**
   * Tracked from the teacher's weekly update, with no chapter plan on School OS (the demo school's other classes): the
   * figures are the last reported ones and `chapters` is empty.
   */
  tracked: boolean
  expectedPct: number
  actualPct: number
  /** expectedPct − actualPct. */
  gap: number
  behind: boolean
  stale: boolean
  chapters: ApiChapter[]
}

/** GET /syllabus/plans: the plans in the caller's scope, largest gap first, with the day the figures are for. */
export interface SyllabusPlanList {
  /** The school's day the figures were worked out for (the IST date; the demo school's fixed day). */
  today: ISODate
  /** This week's Monday: "not updated this week" means last updated before it. */
  weekStart: ISODate
  plans: ApiSyllabusPlan[]
  refs: LearningRefs
}

/** One plan with the day its figures are for (GET /syllabus/plans/:id and every syllabus write). */
export interface SyllabusPlanResult {
  today: ISODate
  weekStart: ISODate
  plan: ApiSyllabusPlan
  refs: LearningRefs
}

/** POST /syllabus/plans (the console's Create plan). */
export interface SyllabusPlanCreateBody {
  sectionId: string
  subjectId: string
  teacherId: string
  chapters: { title: string; targetStart: ISODate; targetEnd: ISODate }[]
}

/** PATCH /syllabus/plans/:id/chapters/:chapterId (the console's inline edits; the teacher's last update stays). */
export interface ChapterEditBody {
  targetStart?: ISODate
  targetEnd?: ISODate
  /** Only for a chapter at 100%; never later than today. */
  actualEnd?: ISODate
  progressPct?: number
}

/** POST /syllabus/plans/:id/chapters/:chapterId/progress (the teacher's Update progress; moves her last update). */
export interface ChapterProgressBody {
  progressPct: number
  /** Empty clears the note. */
  note?: string
}

/** POST /syllabus/plans/:id/nudge */
export interface NudgeResult {
  planId: string
  /** False when the teacher has no account to notify yet (or was already nudged about this plan today). */
  notified: boolean
  reason?: 'no_account' | 'already_today'
}

// ── Links ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Where a homework's bell item opens: the parent's Learning → Homework on that child and homework. */
export function homeworkLink(studentId: string, homeworkId: string): string {
  return `/parent/learning?tab=homework&child=${encodeURIComponent(studentId)}&hw=${encodeURIComponent(homeworkId)}`
}

/** Where a nudge opens: the teacher's Class page on that class-subject's syllabus. */
export function nudgeLink(sectionId: string, subjectId: string): string {
  return `/staff/class?section=${encodeURIComponent(sectionId)}&subject=${encodeURIComponent(subjectId)}&tab=syllabus`
}
