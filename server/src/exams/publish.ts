// Publishing an exam's results (Prompt 26; ACA-4), all or nothing in one transaction:
//
//   1. the exam is taken FOR UPDATE, then every one of its papers (by id), so no paper can be submitted, sent back,
//      approved, reopened or moderated while this runs, and a second publish waits and then finds it published;
//   2. every paper must be approved (as it was, or after moderation) with marks or absent for every student of its
//      class; anything else is 409 transition_blocked naming each paper, and nothing changes;
//   3. a card is frozen for every student of every class (version 1: marks, grades, rank, attendance, remarks), the
//      papers and then the exam become published, dated the real day (the server's clock in IST, for the demo school
//      too: "published on" is when someone pressed Publish);
//   4. a bell item for each parent account of each student ("results are out for <child>"); the pushes go out through
//      the message gateway after the commit (the results-push job, or the request when the queue isn't running).
//
// A failure anywhere rolls all of it back: no card, no status, no bell item. Nothing ever unpublishes an exam: results
// a family has seen are not withdrawn. A mark found wrong afterwards is corrected by the exam cell (a "correction" in
// the trail), which leaves every frozen card as issued until the card is reissued (reissueCards: the next version, the
// old one kept and retired, the family told).
import { sql } from 'drizzle-orm'
import { publishBlockers, type ExamStatus, type PublishBlocker } from '@shared/exams'
import { pushLanguageOf } from '@shared/notifications'
import { resultFingerprint, resultsLink, type ReportCardData } from '@shared/report-cards'
import { parentAccountsByPhone } from '../auth/push-recipients'
import type { Database } from '../db/pool'
import { withSchool, type SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import type { MessageGateway } from '../messaging'
import { pushNotifications, type PushOutcome } from '../notifications/push'
import { uuidArray } from '../people/common'
import { buildCards, freezeCards, type BuiltCard } from './cards'
import { syncExamStatus } from './moderation'
import { examPapers, findExam, lockExam } from './read'

export interface PublishOptions {
  /** The day results go out (the real day in IST; the seed: the day the demo's exam was published). */
  today: string
  /** When the cards are issued. */
  at: Date
  /** The account publishing (null: the seed). */
  by: string | null
  /** Whether families get a bell item (the seed's published exams tell nobody). */
  notify: boolean
  nowMs: number
}

export interface Published {
  before: ExamStatus
  papers: number
  reportCards: number
  notified: number
}

const blockerMessage = (blockers: readonly PublishBlocker[]): string => {
  const first = blockers[0]!
  if (first.code === 'exam_status') {
    return first.status === 'published'
      ? 'These results are already published.'
      : 'Marks entry for this exam has not opened yet, so there is nothing to publish.'
  }
  if (first.code === 'no_papers') return 'This exam has no papers to publish.'
  const waiting = blockers.filter((b) => b.code === 'paper_not_approved').length
  const blank = blockers.filter((b) => b.code === 'paper_incomplete').length
  const parts = [
    waiting ? `${waiting} ${waiting === 1 ? 'paper is' : 'papers are'} not approved yet` : '',
    blank ? `${blank} approved ${blank === 1 ? 'paper has' : 'papers have'} students without marks` : '',
  ].filter(Boolean)
  return `Results can’t be published: ${parts.join(' and ')}. Nothing was published.`
}

/** Publishes the exam (see the header). 404 as null; 409 transition_blocked with every blocker. */
export async function publishExam(
  scope: SchoolScope,
  examId: string,
  options: PublishOptions,
): Promise<Published | null> {
  const { tx } = scope
  if (!(await lockExam(scope, examId, 'update'))) return null
  const exam = (await findExam(scope, examId))!
  const papers = await examPapers(scope, examId, true)
  const blockers = publishBlockers(exam.status, papers)
  if (blockers.length) throw new AppError('transition_blocked', blockerMessage(blockers), { details: blockers })

  // An exam that wasn't settled yet (every paper approved while it still said marks entry) moves on first.
  await syncExamStatus(scope, examId)
  const cards = await buildCards(scope, { ...exam, publishedOn: options.today }, { asOf: options.today })
  // Checked again on the cards themselves: a student who joined a class after the papers were counted would
  // otherwise get a card with a blank on it.
  const blank = cards.filter((card) => card.data.subjects.some((s) => s.marks === null && !s.absent))
  if (blank.length) {
    const n = blank.length
    throw new AppError(
      'transition_blocked',
      `Results can’t be published: ${n} ${n === 1 ? 'student has' : 'students have'} a paper with no marks. Nothing was published.`,
      { details: blank.map((card): PublishBlocker => ({ code: 'student_incomplete', studentId: card.studentId })) },
    )
  }
  const reportCards = await freezeCards(scope, examId, cards, {
    issuedAt: options.at,
    issuedBy: options.by,
    nowMs: options.nowMs,
  })
  await tx.execute(sql`UPDATE exam_papers SET status = 'published' WHERE exam_id = ${examId}`)
  await tx.execute(
    sql`UPDATE exams SET status = 'published', published_on = ${options.today}::date WHERE id = ${examId}`,
  )
  const notified = options.notify
    ? await writeResultsNotices(scope, { id: examId, name: exam.name }, cards, 1, options.at)
    : 0
  return { before: exam.status, papers: papers.length, reportCards, notified }
}

/**
 * A bell item (notice.results) for every parent account of every student with a card: one per person and child,
 * written once per card version (dedupe results:<exam>:<student>:v<version>). It names the child and the exam, never a
 * mark. Returns how many were written.
 */
export async function writeResultsNotices(
  scope: SchoolScope,
  exam: { id: string; name: string },
  cards: readonly Pick<BuiltCard, 'studentId' | 'data'>[],
  version: number | ((studentId: string) => number),
  now: Date,
): Promise<number> {
  if (!cards.length) return 0
  const firstName = new Map(cards.map((c) => [c.studentId, c.data.student.firstName]))
  const { rows: links } = await scope.tx.execute<{ student_id: string; phone: string; language: string }>(sql`
    SELECT sg.student_id, g.phone, g.language
      FROM student_guardians sg
      JOIN guardians g ON g.school_id = sg.school_id AND g.id = sg.guardian_id
      JOIN students s ON s.school_id = sg.school_id AND s.id = sg.student_id AND s.status = 'active'
     WHERE sg.student_id = ANY(${uuidArray([...firstName.keys()])})
     ORDER BY sg.student_id, sg.is_primary DESC, g.id`)
  const accounts = await parentAccountsByPhone(scope, [...new Set(links.map((l) => l.phone))])
  const usersByPhone = new Map<string, string[]>()
  for (const a of accounts) usersByPhone.set(a.phone, [...(usersByPhone.get(a.phone) ?? []), a.userId])
  // One per person and child: two guardian records sharing a phone are one parent.
  const items = new Map<string, { userId: string; studentId: string; language: string }>()
  for (const link of links) {
    for (const userId of usersByPhone.get(link.phone) ?? []) {
      const key = `${userId}|${link.student_id}`
      if (!items.has(key)) items.set(key, { userId, studentId: link.student_id, language: link.language })
    }
  }
  if (!items.size) return 0
  const at = now.toISOString()
  const versionOf = typeof version === 'number' ? () => version : version
  let written = 0
  const all = [...items.values()]
  for (let i = 0; i < all.length; i += 500) {
    const values = all.slice(i, i + 500).map(
      (p) => sql`(${uuidv7(now.getTime())}::uuid, ${scope.schoolId}::uuid, ${p.userId}::uuid, 'notice.results',
                  ${JSON.stringify({ exam: exam.name, name: firstName.get(p.studentId) ?? '' })}::jsonb,
                  ${JSON.stringify({ examId: exam.id, studentId: p.studentId })}::jsonb,
                  ${resultsLink(p.studentId, exam.id)}, 'aca', ${pushLanguageOf(p.language)},
                  ${`results:${exam.id}:${p.studentId}:v${versionOf(p.studentId)}`}, ${at}::timestamptz)`,
    )
    const inserted = await scope.tx.execute(sql`
      INSERT INTO notifications (id, school_id, user_id, title_key, title_vars, params, link, module, language,
                                 dedupe_key, created_at)
      VALUES ${sql.join(values, sql`, `)}
      ON CONFLICT (school_id, user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`)
    written += inserted.rowCount ?? 0
  }
  return written
}

export interface ResultsPushDeps {
  db: Database
  clock: Clock
  gateway: MessageGateway
}

/** The results-push job: the exam's bell items not pushed yet, through the message gateway. */
export async function pushResults(deps: ResultsPushDeps, schoolId: string, examId: string): Promise<PushOutcome> {
  const ids = await withSchool(deps.db, schoolId, async ({ tx }) => {
    const { rows } = await tx.execute<{ id: string }>(sql`
      SELECT id FROM notifications
       WHERE title_key = 'notice.results' AND params ->> 'examId' = ${examId} AND pushed_at IS NULL`)
    return rows.map((r) => r.id)
  })
  return pushNotifications(deps, schoolId, ids)
}

export interface Reissued {
  reissued: number
  unchanged: number
  notified: number
  /** For the audit: each reissued student's result before and after. */
  changes: { studentId: string; before: ReportCardSummary; after: ReportCardSummary; version: number }[]
}

export interface ReportCardSummary {
  total: number
  totalMax: number
  rank: number | null
}

const summaryOf = (d: Pick<ReportCardData, 'total' | 'totalMax' | 'rank'>): ReportCardSummary => ({
  total: d.total,
  totalMax: d.totalMax,
  rank: d.rank,
})

/**
 * Reissues the cards of these students of a published exam from the marks as corrected: a new version for each whose
 * result has changed (the one before is kept, retired), and a bell item for their parents. A student whose card would
 * be the same gets nothing. 409 unless the exam is published; 400 for a student with no card in it.
 */
export async function reissueCards(
  scope: SchoolScope,
  examId: string,
  studentIds: readonly string[],
  reason: string,
  options: { today: string; at: Date; by: string; nowMs: number },
): Promise<Reissued | null> {
  if (!(await lockExam(scope, examId, 'update'))) return null
  const exam = (await findExam(scope, examId))!
  if (exam.status !== 'published') {
    throw new AppError('transition_not_allowed', 'Report cards are reissued only after results are published.')
  }
  const { rows: current } = await scope.tx.execute<{
    student_id: string
    section_id: string
    version: number
    data: ReportCardData
  }>(sql`
    SELECT student_id, section_id, version, data FROM report_cards
     WHERE exam_id = ${examId} AND is_current AND student_id = ANY(${uuidArray(studentIds)})
       FOR UPDATE`)
  const currentOf = new Map(current.map((c) => [c.student_id, c]))
  const missing = studentIds.filter((id) => !currentOf.has(id))
  if (missing.length) {
    throw new AppError('bad_request', 'Some of these students have no report card for this exam.', {
      details: { studentIds: missing },
    })
  }
  // Built for the classes the cards were issued in, as they were issued (frozenClass): the rank is among the same
  // classmates, on the marks as they are now.
  const built = await buildCards(scope, exam, {
    asOf: exam.publishedOn ?? options.today,
    sectionIds: [...new Set(current.map((c) => c.section_id))],
    studentIds,
    frozenClass: true,
  })
  const changed = built.filter((card) => {
    const was = currentOf.get(card.studentId)!
    return was.section_id === card.sectionId && resultFingerprint(was.data) !== resultFingerprint(card.data)
  })
  // A reissue changes what the correction changed: the result. Everything else on the card stays as first issued.
  const cards = changed.map((card) => {
    const was = currentOf.get(card.studentId)!.data
    const { subjects, total, totalMax, fullMax, pct, grade, rank, rankOf, classSize, classAvgTotal, classAvgPct } =
      card.data
    return {
      ...card,
      data: {
        ...was,
        subjects,
        total,
        totalMax,
        fullMax,
        pct,
        grade,
        rank,
        rankOf,
        classSize,
        classAvgTotal,
        classAvgPct,
        // The grades above are by the scheme in force now; the card's scale footnote must be the same one.
        gradingScheme: card.data.gradingScheme,
      },
    }
  })
  await freezeCards(scope, examId, cards, { issuedAt: options.at, issuedBy: options.by, reason, nowMs: options.nowMs })
  const versionOf = (studentId: string) => currentOf.get(studentId)!.version + 1
  const notified = await writeResultsNotices(scope, exam, cards, versionOf, options.at)
  return {
    reissued: cards.length,
    unchanged: studentIds.length - cards.length,
    notified,
    changes: cards.map((card) => ({
      studentId: card.studentId,
      before: summaryOf(currentOf.get(card.studentId)!.data),
      after: summaryOf(card.data),
      version: versionOf(card.studentId),
    })),
  }
}
