// The day-one boarders import's rules (Hostel, Task 8; spec "Allotment"): the students already in the hostel, and
// already paid for it, are loaded with no charge. Pure functions the dry run and the commit both run (the commit runs
// them again against the records as they are then), like shared/opening-balance-rules.ts.
//
// Each row puts one student (by admission number) into one bed (building, floor, room and bed, as the layout names
// them). The rules are the allotment's (server/src/hostel/allotments.ts): the student is enrolled this year, a boys'
// or girls' building takes only boys or girls (a student whose gender is not recorded goes only into a building for
// anyone), the bed is in use, the bed is free and the student has no other bed. Plus the file's own: one row per bed
// and one per student.
import type { ImportRowResult, RawImportRow } from './import-rules'
import type { ImportRowProblem } from './imports'

export interface BoarderContext {
  /** By admission number, lower case. */
  students: ReadonlyMap<
    string,
    {
      id: string
      name: string
      gender: 'M' | 'F' | 'O'
      /** Active, with a place in a class this academic year. */
      enrolled: boolean
      /** Already has a current bed. */
      boarder: boolean
    }
  >
  /** By bedKey(). */
  beds: ReadonlyMap<
    string,
    {
      id: string
      buildingGender: 'boys' | 'girls' | 'any'
      /** The bed, its bedroom and its building are all in use. */
      usable: boolean
      /** Someone has it now. */
      taken: boolean
    }
  >
}

export interface BoarderRecord {
  studentId: string
  studentName: string
  bedId: string
}

export const BOARDER_ERROR_CODES = [
  'unknown_student',
  'student_not_enrolled',
  'unknown_bed',
  'bed_taken',
  'duplicate_bed_in_file',
  'duplicate_student_in_file',
  'already_boarder',
  'gender_mismatch',
  'gender_unknown',
  'bed_not_usable',
] as const
export type BoarderErrorCode = (typeof BOARDER_ERROR_CODES)[number]

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase()

/** How the file's building, floor, room and bed find a bed: names compared without case or extra spaces. */
export function bedKey(building: string, floor: string, room: string, bed: string): string {
  return [building, floor, room, bed].map(collapse).join('|')
}

export function validateBoarderRows(
  rows: readonly RawImportRow[],
  ctx: BoarderContext,
): ImportRowResult<BoarderRecord>[] {
  const cell = (row: RawImportRow, key: string) => (row.cells[key] ?? '').trim()
  const keyOf = (row: RawImportRow) =>
    bedKey(cell(row, 'building'), cell(row, 'floor'), cell(row, 'room'), cell(row, 'bed'))
  const results = rows.map((row): ImportRowResult<BoarderRecord> => {
    const errors: ImportRowProblem[] = []
    const problem = (code: BoarderErrorCode, field: string, message: string) =>
      errors.push({ code, field, message, value: cell(row, field) })
    const admissionNo = cell(row, 'admissionNo')
    const student = admissionNo ? ctx.students.get(admissionNo.toLowerCase()) : undefined
    if (!admissionNo) problem('unknown_student', 'admissionNo', 'The admission number is missing.')
    else if (!student) {
      problem('unknown_student', 'admissionNo', `No student with admission no ${admissionNo} is on ZoCampus.`)
    }
    const missing = ['building', 'floor', 'room', 'bed'].filter((f) => !cell(row, f))
    const bed = missing.length ? undefined : ctx.beds.get(keyOf(row))
    if (missing.length) {
      problem('unknown_bed', missing[0]!, `The ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing.`)
    } else if (!bed) {
      const where = `${cell(row, 'building')}, ${cell(row, 'floor')}, room ${cell(row, 'room')}, bed ${cell(row, 'bed')}`
      problem('unknown_bed', 'bed', `No bed matches ${where}. Check the names against the hostel layout.`)
    }
    if (student && !student.enrolled) {
      problem('student_not_enrolled', 'admissionNo', `${student.name} has no class this academic year.`)
    }
    if (student?.boarder) {
      problem('already_boarder', 'admissionNo', `${student.name} already has a bed in the hostel.`)
    }
    if (bed) {
      if (!bed.usable) {
        problem(
          'bed_not_usable',
          'bed',
          `Bed ${cell(row, 'bed')} is out of order, or its room or building is not in use.`,
        )
      }
      if (bed.taken) problem('bed_taken', 'bed', `Bed ${cell(row, 'bed')} already has a boarder.`)
      if (student && bed.buildingGender !== 'any') {
        if (student.gender === 'O') {
          problem(
            'gender_unknown',
            'admissionNo',
            `${student.name}'s gender isn't recorded as a boy or a girl. Fill it in on the student's profile, or use a building for anyone.`,
          )
        } else if (student.gender !== (bed.buildingGender === 'boys' ? 'M' : 'F')) {
          problem(
            'gender_mismatch',
            'building',
            `${cell(row, 'building')} is for ${bed.buildingGender}, and ${student.name} is not.`,
          )
        }
      }
    }
    const record =
      errors.length || !student || !bed ? null : { studentId: student.id, studentName: student.name, bedId: bed.id }
    return { rowNo: row.rowNo, status: record ? 'new' : 'error', record, errors, notes: [], matchId: null }
  })

  // One row per bed and one per student in the file: every row sharing one is flagged.
  const flagRepeats = (keyFor: (row: RawImportRow) => string, code: BoarderErrorCode, field: string, what: string) => {
    const groups = new Map<string, number[]>()
    rows.forEach((row, i) => {
      const key = keyFor(row)
      if (key) groups.set(key, [...(groups.get(key) ?? []), i])
    })
    for (const indexes of groups.values()) {
      if (indexes.length < 2) continue
      for (const i of indexes) {
        const others = indexes.filter((j) => j !== i).map((j) => String(results[j]!.rowNo))
        results[i]!.errors.push({
          code,
          field,
          message: `${what} is also on row ${others.join(', ')}.`,
          value: cell(rows[i]!, field),
        })
      }
    }
  }
  flagRepeats((r) => cell(r, 'admissionNo').toLowerCase(), 'duplicate_student_in_file', 'admissionNo', 'This student')
  flagRepeats(
    (r) => (['building', 'floor', 'room', 'bed'].every((f) => cell(r, f)) ? keyOf(r) : ''),
    'duplicate_bed_in_file',
    'bed',
    'This bed',
  )
  for (const r of results) {
    if (r.errors.length) {
      r.status = 'error'
      r.record = null
    }
  }
  return results
}
