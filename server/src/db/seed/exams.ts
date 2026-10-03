// Loads a seed school's exams, papers and marks (Prompt 25), inside loadSchool's withSchool transaction. Ids derive
// from the seed's keys, and every insert is "where missing", so a re-seed keeps the school's own exams and the marks its
// teachers have changed since (as homework and the timetable's week); --reset and the demo reset load them again.
// Seeded marks have no "entered by" (they came with the demo's data), and seeded submissions none either.
import { examPapers, exams, marks } from '../exams-schema'
import type { SchoolScope } from '../school-scope'
import type { z } from 'zod'
import type { seedDataSchema } from './data'

/** Rows per insert (well under Postgres's 65,535 parameters). */
const CHUNK = 500

export async function loadExams(
  { tx, schoolId }: SchoolScope,
  data: z.output<typeof seedDataSchema>['exams'],
  ctx: {
    id: (kind: string, key: string) => string
    sectionId: (key: string) => string
    currentYearId: string
  },
): Promise<void> {
  if (!data.length) return
  const { id, sectionId } = ctx
  await tx
    .insert(exams)
    .values(
      data.map((e) => ({
        id: id('exam', e.key),
        schoolId,
        academicYearId: ctx.currentYearId,
        name: e.name,
        term: e.term,
        status: e.status,
        publishedOn: e.status === 'published' ? (e.publishedOn ?? null) : null,
        createdBy: null,
      })),
    )
    .onConflictDoNothing()
  const paperId = (examKey: string, sectionKey: string, subjectKey: string) =>
    id('exam-paper', `${examKey}:${sectionKey}:${subjectKey}`)
  const papers = data.flatMap((e) =>
    e.papers.map((p) => ({
      id: paperId(e.key, p.sectionKey, p.subjectKey),
      schoolId,
      examId: id('exam', e.key),
      sectionId: sectionId(p.sectionKey),
      subjectId: id('subject', p.subjectKey),
      maxMarks: p.maxMarks,
      paperOn: p.date,
      // A seeded submission has no submitter (the demo starts with none: every Mid-term paper is a draft).
      status: p.status === 'submitted' ? ('draft' as const) : p.status,
    })),
  )
  for (let i = 0; i < papers.length; i += CHUNK) {
    await tx
      .insert(examPapers)
      .values(papers.slice(i, i + CHUNK))
      .onConflictDoNothing()
  }
  const rows = data.flatMap((e) =>
    e.papers.flatMap((p) =>
      p.marks.map((m) => ({
        schoolId,
        paperId: paperId(e.key, p.sectionKey, p.subjectKey),
        studentId: id('student', m.studentKey),
        marks: m.absent || m.marks === null ? null : String(m.marks),
        absent: m.absent || m.marks === null,
        enteredBy: null,
      })),
    ),
  )
  for (let i = 0; i < rows.length; i += CHUNK) {
    await tx
      .insert(marks)
      .values(rows.slice(i, i + CHUNK))
      .onConflictDoNothing()
  }
}
