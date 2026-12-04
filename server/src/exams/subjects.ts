// Subjects typed in Create exam ("Add subject"). Inside the exam's transaction, each typed name becomes one of the
// school's subjects: the one with that name (ignoring case and extra spaces), or a new subject with a code the school
// doesn't use (shared/exam-subjects.ts). A per-school lock makes two exams typing the same new name at once share one
// subject. The query names the school as well as relying on row-level security, so another school's subject is
// never matched.
import { sql } from 'drizzle-orm'
import { cleanSubjectName, subjectCodeFor, subjectNameKey } from '@shared/exam-subjects'
import type { CreateExamSubject } from '@shared/exams'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'

export interface ResolvedPaper {
  subjectId: string
  maxMarks: number
  date: string
}

export interface CreatedSubject {
  id: string
  name: string
  code: string
}

/** The papers with every subject as an id, and the subjects made for typed names (for the audit). */
export async function resolveExamSubjects(
  scope: SchoolScope,
  rows: CreateExamSubject[],
  nowMs: number,
): Promise<{ papers: ResolvedPaper[]; created: CreatedSubject[] }> {
  const { tx, schoolId } = scope
  const created: CreatedSubject[] = []
  let papers: ResolvedPaper[]
  if (!rows.some((r) => r.subjectName !== undefined)) {
    papers = rows.map((r) => ({ subjectId: r.subjectId!, maxMarks: r.maxMarks, date: r.date }))
  } else {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`subjects:${schoolId}`}))`)
    const { rows: existing } = await tx.execute<{ id: string; name: string; code: string }>(
      sql`SELECT id, name, code FROM subjects WHERE school_id = ${schoolId}`,
    )
    const byKey = new Map(existing.map((s) => [subjectNameKey(s.name), s.id] as const))
    const codes = existing.map((s) => s.code)
    papers = []
    for (const r of rows) {
      if (r.subjectName === undefined) {
        papers.push({ subjectId: r.subjectId, maxMarks: r.maxMarks, date: r.date })
        continue
      }
      const name = cleanSubjectName(r.subjectName)
      let id = byKey.get(subjectNameKey(name))
      if (!id) {
        id = uuidv7(nowMs)
        const code = subjectCodeFor(name, codes)
        codes.push(code)
        await tx.execute(sql`
          INSERT INTO subjects (id, school_id, name, code) VALUES (${id}, ${schoolId}, ${name}, ${code})`)
        byKey.set(subjectNameKey(name), id)
        created.push({ id, name, code })
      }
      papers.push({ subjectId: id, maxMarks: r.maxMarks, date: r.date })
    }
  }
  if (new Set(papers.map((p) => p.subjectId)).size !== papers.length) {
    throw new AppError('bad_request', 'A subject is chosen twice.')
  }
  return { papers, created }
}
