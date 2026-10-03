// Last year's marks as an import kind (Prompt 25; PRD CORE-4): pure functions the dry run and the commit both run (the
// commit runs them again against the records as they are then), like shared/opening-balance-rules.ts.
//
// Each row is one student's marks in one subject of one exam of an earlier year ("Annual examination 2025-26,
// Mathematics, 68 of 80"), written to past_marks so a school's history comes with it to School OS. The student is
// matched by admission number (and name, when the file gives one); the subject by its code, name or short name among
// the school's subjects. A row already on file with the same marks is "existing" (left alone); with different marks it
// is an error (undo the earlier import first).
import { type Check, type ImportRowResult, type RawImportRow } from './import-rules'
import type { ImportRowProblem } from './imports'
import { markProblem, MAX_PAPER_MARKS } from './exams'

export interface PastMarksContext {
  /** This year's label ("2026-27"): imported marks are for an earlier year. */
  currentYear: string
  students: readonly { id: string; admissionNo: string; name: string }[]
  subjects: readonly { id: string; code: string; name: string; shortName: string | null }[]
  /** Marks already on file, by student, year, exam (as written, compared case-insensitively) and subject. */
  existing: readonly {
    studentId: string
    academicYear: string
    exam: string
    subjectId: string
    marks: number | null
    absent: boolean
    maxMarks: number
  }[]
}

export interface PastMarksRecord {
  studentId: string
  studentName: string
  academicYear: string
  exam: string
  subjectId: string
  subjectName: string
  marks: number | null
  absent: boolean
  maxMarks: number
  className: string | null
}

const ok = <T>(value: T): Check<T> => ({ ok: true, value })
const fail = <T>(message: string): Check<T> => ({ ok: false, message })
const collapse = (text: string) => text.replace(/\s+/g, ' ').trim()
const key = (text: string) => collapse(text).toLowerCase()
const subjectKey = (text: string) =>
  text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')

/** The year before a label: "2026-27" → "2025-26". */
export function previousYearLabel(label: string): string {
  const start = Number(label.slice(0, 4)) - 1
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`
}

/** "2025-26", "2025-2026" or "2025/26" → "2025-26"; refused when it isn't an academic year before this one. */
export function parseAcademicYear(raw: string, currentYear: string): Check<string> {
  const m = /^(\d{4})\s*[-/–]\s*(\d{2}|\d{4})$/.exec(raw.trim())
  if (!m) return fail(`${raw.trim()} is not an academic year. Write it as 2025-26.`)
  const start = Number(m[1])
  const end = Number(m[2]!.length === 4 ? m[2] : `${String(start + 1).slice(0, 2)}${m[2]}`)
  if (end !== start + 1) return fail(`${raw.trim()} is not an academic year. Write it as 2025-26.`)
  const label = `${start}-${String(end % 100).padStart(2, '0')}`
  if (label >= currentYear) return fail(`${label} is not an earlier year. Enter this year’s marks in Marks entry.`)
  if (start < 2000) return fail(`${label} is too long ago. Check the year.`)
  return ok(label)
}

/** Validates every row (see the header). */
export function validatePastMarksRows(
  rows: readonly RawImportRow[],
  ctx: PastMarksContext,
): ImportRowResult<PastMarksRecord>[] {
  const byNo = new Map(ctx.students.map((s) => [s.admissionNo.trim().toLowerCase(), s]))
  const subjectByKey = new Map<string, (typeof ctx.subjects)[number]>()
  for (const s of ctx.subjects) {
    for (const k of [s.code, s.name, s.shortName ?? '']) if (subjectKey(k)) subjectByKey.set(subjectKey(k), s)
  }
  const defaultYear = previousYearLabel(ctx.currentYear)
  const cell = (row: RawImportRow, field: string) => (row.cells[field] ?? '').trim()

  const results = rows.map((row): ImportRowResult<PastMarksRecord> => {
    const errors: ImportRowProblem[] = []
    const problem = (field: string, message: string) => errors.push({ field, message, value: cell(row, field) })

    const admissionNo = cell(row, 'admissionNo')
    const student = admissionNo ? byNo.get(admissionNo.toLowerCase()) : undefined
    if (!admissionNo) problem('admissionNo', 'The admission number is missing.')
    else if (!student) problem('admissionNo', `No student with admission no ${admissionNo} is on School OS.`)
    const given = collapse(cell(row, 'studentName'))
    if (student && given && key(given) !== key(student.name)) {
      problem('studentName', `Admission no ${student.admissionNo} is ${student.name} on School OS, not ${given}.`)
    }

    let academicYear = defaultYear
    if (cell(row, 'academicYear')) {
      const parsed = parseAcademicYear(cell(row, 'academicYear'), ctx.currentYear)
      if (parsed.ok) academicYear = parsed.value
      else problem('academicYear', parsed.message)
    }

    const exam = collapse(cell(row, 'exam'))
    if (!exam) problem('exam', 'The exam is missing (for example Annual examination).')
    else if (exam.length > 80) problem('exam', 'The exam’s name is longer than 80 characters.')

    const subjectText = cell(row, 'subject')
    const subject = subjectText ? subjectByKey.get(subjectKey(subjectText)) : undefined
    if (!subjectText) problem('subject', 'The subject is missing.')
    else if (!subject) problem('subject', `${subjectText} is not one of the school’s subjects. Use its name or code.`)

    const maxText = cell(row, 'maxMarks')
    let maxMarks: number | null = null
    if (!maxText) problem('maxMarks', 'The maximum marks are missing.')
    else if (!/^\d{1,3}$/.test(maxText) || Number(maxText) < 1 || Number(maxText) > MAX_PAPER_MARKS) {
      problem('maxMarks', `${maxText} is not a maximum from 1 to ${MAX_PAPER_MARKS}.`)
    } else maxMarks = Number(maxText)

    const marksText = cell(row, 'marks')
    let marks: number | null = null
    let absent = false
    if (!marksText) problem('marks', 'The marks are missing. Write AB for a student who was absent.')
    else if (/^(ab|a|abs|absent)$/i.test(marksText)) absent = true
    else if (!/^\d+(\.\d+)?$/.test(marksText)) problem('marks', `${marksText} is not a mark. Write AB for absent.`)
    else if (maxMarks !== null) {
      const value = Number(marksText)
      const wrong = markProblem(value, maxMarks)
      if (wrong === 'over_max') problem('marks', `${marksText} is above the maximum of ${maxMarks}.`)
      else if (wrong) problem('marks', `${marksText} is not whole or half marks.`)
      else marks = value
    }

    const className = collapse(cell(row, 'className')) || null
    if (className && className.length > 20) problem('className', 'The class is longer than 20 characters.')

    const record =
      errors.length || !student || !subject || maxMarks === null || !exam
        ? null
        : {
            studentId: student.id,
            studentName: student.name,
            academicYear,
            exam,
            subjectId: subject.id,
            subjectName: subject.name,
            marks,
            absent,
            maxMarks,
            className,
          }
    return { rowNo: row.rowNo, status: record ? 'new' : 'error', record, errors, notes: [], matchId: null }
  })

  // One mark per student, year, exam and subject in the file: every row naming the same one is flagged.
  const groups = new Map<string, number[]>()
  results.forEach((r, i) => {
    if (!r.record) return
    const k = [r.record.studentId, r.record.academicYear, key(r.record.exam), r.record.subjectId].join('|')
    groups.set(k, [...(groups.get(k) ?? []), i])
  })
  for (const indexes of groups.values()) {
    if (indexes.length < 2) continue
    for (const i of indexes) {
      const others = indexes.filter((j) => j !== i).map((j) => String(results[j]!.rowNo))
      results[i]!.errors.push({
        field: 'subject',
        message: `The same student, exam and subject is also on row ${others.join(', ')}.`,
        value: cell(rows[i]!, 'subject'),
      })
    }
  }

  // Marks already on file.
  const onFile = new Map(
    ctx.existing.map((e) => [[e.studentId, e.academicYear, key(e.exam), e.subjectId].join('|'), e] as const),
  )
  for (const r of results) {
    if (r.errors.length || !r.record) continue
    const rec = r.record
    const found = onFile.get([rec.studentId, rec.academicYear, key(rec.exam), rec.subjectId].join('|'))
    if (!found) continue
    const shown = (e: { marks: number | null; absent: boolean; maxMarks: number }) =>
      e.absent ? 'absent' : `${e.marks} of ${e.maxMarks}`
    if (found.marks === rec.marks && found.absent === rec.absent && found.maxMarks === rec.maxMarks) {
      r.status = 'existing'
      r.matchId = rec.studentId
      r.notes.push(
        `${rec.studentName}’s ${rec.subjectName} marks for ${rec.exam} ${rec.academicYear} are already on School OS (${shown(found)}); this row will be left as it is.`,
      )
      continue
    }
    r.errors.push({
      field: 'marks',
      message: `${rec.studentName} already has ${shown(found)} in ${rec.subjectName} for ${rec.exam} ${rec.academicYear}. Undo that import first, then import again.`,
      value: cell(rows[results.indexOf(r)]!, 'marks'),
    })
  }
  for (const r of results) {
    if (r.errors.length) {
      r.status = 'error'
      r.record = null
      r.matchId = null
    }
  }
  return results
}
