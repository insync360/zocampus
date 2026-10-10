// Loads a seed school's exams, papers, marks and report cards (Prompts 25 and 26), inside loadSchool's withSchool
// transaction. Ids derive from the seed's keys, and everything is loaded "where missing": a re-seed adds an exam or a
// paper the school doesn't have yet and leaves the rest alone (the school's own exams, the marks its teachers have
// changed, a paper someone approved); --reset and the demo reset load them again.
//
// The database guards exam records now (migration 0026): a paper moves only along its state machine and a locked
// paper's marks don't change. So a seeded exam is loaded the way a school would get there: in marks entry with draft
// papers, the marks entered, then each paper submitted (by its teacher, when the seed names one), and a published exam
// approved and published through the same code as the API's Publish (src/exams/publish.ts), which freezes its report
// cards as of the day it was published. Nobody is notified. Seeded marks have no "entered by" (they came with the
// demo's data).
import { inArray, sql } from 'drizzle-orm'
import { CO_SCHOLASTIC_AREAS } from '@shared/report-cards'
import { buildCards, freezeCards } from '../../exams/cards'
import { syncExamStatus } from '../../exams/moderation'
import { publishExam } from '../../exams/publish'
import { examPapers, exams, marks, reportCardNotes } from '../exams-schema'
import type { SchoolScope } from '../school-scope'
import type { z } from 'zod'
import type { seedDataSchema } from './data'

/** Rows per insert (well under Postgres's 65,535 parameters). */
const CHUNK = 500

const ist = (local: string) => new Date(`${local}:00+05:30`)

type SeedData = z.output<typeof seedDataSchema>

export async function loadExams(
  scope: SchoolScope,
  data: SeedData['exams'],
  notes: SeedData['reportCardNotes'],
  ctx: {
    id: (kind: string, key: string) => string
    sectionId: (key: string) => string
    /** The section a seeded student is in (their key → their section's key). */
    sectionOfStudent: (studentKey: string) => string | undefined
    currentYearId: string
    nowMs: number
  },
): Promise<void> {
  if (!data.length) return
  const { tx, schoolId } = scope
  const { id, sectionId } = ctx
  const examId = (key: string) => id('exam', key)
  const paperId = (examKey: string, sectionKey: string, subjectKey: string) =>
    id('exam-paper', `${examKey}:${sectionKey}:${subjectKey}`)

  // 1. Exams: a draft stays a draft; every other one starts in marks entry and moves on below.
  const newExams = new Set(
    (
      await tx
        .insert(exams)
        .values(
          data.map((e) => ({
            id: examId(e.key),
            schoolId,
            academicYearId: ctx.currentYearId,
            name: e.name,
            term: e.term,
            status: e.status === 'draft' ? ('draft' as const) : ('marks_entry' as const),
            publishedOn: null,
            createdBy: null,
          })),
        )
        .onConflictDoNothing()
        .returning({ id: exams.id })
    ).map((r) => r.id),
  )

  // 2. Papers, as drafts.
  const papers = data.flatMap((e) =>
    e.papers.map((p) => ({ exam: e, paper: p, id: paperId(e.key, p.sectionKey, p.subjectKey) })),
  )
  const newPapers = new Set<string>()
  for (let i = 0; i < papers.length; i += CHUNK) {
    const inserted = await tx
      .insert(examPapers)
      .values(
        papers.slice(i, i + CHUNK).map(({ exam, paper, id: pid }) => ({
          id: pid,
          schoolId,
          examId: examId(exam.key),
          sectionId: sectionId(paper.sectionKey),
          subjectId: id('subject', paper.subjectKey),
          maxMarks: paper.maxMarks,
          paperOn: paper.date,
          status: 'draft' as const,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: examPapers.id })
    for (const r of inserted) newPapers.add(r.id)
  }

  // 3. Marks, for the papers just added to an exam just added (a paper the school already had keeps its marks, and
  //    an exam that has moved on takes no marks: the lock would refuse them).
  const fresh = papers.filter(
    (p) => newPapers.has(p.id) && newExams.has(examId(p.exam.key)) && p.exam.status !== 'draft',
  )
  const rows = fresh.flatMap(({ paper, id: pid }) =>
    paper.marks.map((m) => ({
      schoolId,
      paperId: pid,
      studentId: id('student', m.studentKey),
      marks: m.absent || m.marks === null ? null : String(m.marks),
      absent: m.absent || m.marks === null,
      enteredBy: null,
    })),
  )
  for (let i = 0; i < rows.length; i += CHUNK) {
    await tx
      .insert(marks)
      .values(rows.slice(i, i + CHUNK))
      .onConflictDoNothing()
  }

  // 4. The class teacher's remarks and co-scholastic grades, for every seeded exam the student's class sits.
  const noteRows = data.flatMap((e) => {
    const sections = new Set(e.papers.map((p) => p.sectionKey))
    return notes
      .filter((n) => sections.has(ctx.sectionOfStudent(n.studentKey) ?? ''))
      .map((n) => ({
        schoolId,
        examId: examId(e.key),
        studentId: id('student', n.studentKey),
        remark: n.remark,
        coScholastic: n.coScholastic.map((grade, i) => ({ area: CO_SCHOLASTIC_AREAS[i] ?? `Area ${i + 1}`, grade })),
        updatedBy: null,
      }))
  })
  for (let i = 0; i < noteRows.length; i += CHUNK) {
    await tx
      .insert(reportCardNotes)
      .values(noteRows.slice(i, i + CHUNK))
      .onConflictDoNothing()
  }

  // 5. Submitted papers (and every paper of a published exam): by the teacher the seed names, when it names one.
  for (const { exam, paper, id: pid } of fresh) {
    if (paper.status === 'draft' && exam.status !== 'published') continue
    await tx
      .update(examPapers)
      .set({
        status: 'submitted',
        submittedBy: paper.submittedByKey ? id('staff', paper.submittedByKey) : null,
        submittedAt: ist(paper.submittedAt ?? `${paper.date}T16:00`),
      })
      .where(sql`${examPapers.id} = ${pid} AND ${examPapers.status} = 'draft'`)
  }

  // 6. Published exams: approved, then published on their day through the API's own publish (it freezes the cards).
  for (const exam of data) {
    const eid = examId(exam.key)
    if (!newExams.has(eid)) continue
    if (exam.status === 'published') {
      const day =
        exam.publishedOn ??
        exam.papers
          .map((p) => p.date)
          .sort()
          .at(-1)!
      await tx
        .update(examPapers)
        .set({ status: 'approved', decidedByRole: 'admin', decidedAt: ist(`${day}T09:00`) })
        .where(sql`${examPapers.examId} = ${eid} AND ${examPapers.status} = 'submitted'`)
      const published = await publishExam(scope, eid, {
        today: day,
        at: ist(`${day}T10:00`),
        by: null,
        notify: false,
        nowMs: ctx.nowMs,
      })
      if (!published) throw new Error(`seed: exam ${exam.key} was not found to publish`)
    } else {
      // In moderation once none of its papers is a draft.
      await syncExamStatus(scope, eid)
    }
  }

  // 7. A published exam seeded before report cards existed (migration 0026) gets its cards now, as of its day.
  const seeded = await tx
    .select({ id: exams.id, name: exams.name, term: exams.term, publishedOn: exams.publishedOn })
    .from(exams)
    .where(
      sql`${inArray(
        exams.id,
        data.map((e) => examId(e.key)),
      )} AND ${exams.status} = 'published'
          AND NOT EXISTS (SELECT 1 FROM report_cards c WHERE c.school_id = ${exams.schoolId} AND c.exam_id = ${exams.id})`,
    )
  for (const exam of seeded) {
    if (!exam.publishedOn) continue
    const cards = await buildCards(scope, exam, { asOf: exam.publishedOn })
    await freezeCards(scope, exam.id, cards, {
      issuedAt: ist(`${exam.publishedOn}T10:00`),
      issuedBy: null,
      nowMs: ctx.nowMs,
    })
  }
}
