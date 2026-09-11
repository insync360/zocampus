// Teacher marks-entry fixtures (Prompt 12).
import type { MarksImportRow, Student } from '../types'
import { createRng } from './util'

/** When each published exam's results went out to parents. */
export const examPublishedOn: Record<string, string> = {
  'ex-ct1': '2026-07-03',
  'ex-ut1': '2026-08-28',
}

/** The demo spreadsheet the "Import from Excel" dropzone pretends to read. */
export const MARKS_IMPORT_FILE = 'Mid-term-marks.xlsx'

// Two deliberate errors in every demo sheet.
const OVER_MAX_ROLL = 9
const UNKNOWN_ROLL = 17
const UNKNOWN_NAME = 'Rohan Mehta'

/**
 * A parsed marks sheet for a class: one row per student in roll order (fixed seed, so every preview is identical).
 * Roll 9's marks are 5 above the maximum, and roll 17 carries a name that isn't on the class list.
 */
export function buildMarksImportRows(roster: Pick<Student, 'id' | 'rollNo' | 'firstName' | 'lastName'>[], maxMarks: number): MarksImportRow[] {
  const rng = createRng(1717 + maxMarks)
  return roster.map((s) => {
    const marks = Math.min(maxMarks, Math.max(Math.round(maxMarks * 0.3), Math.round(maxMarks * (0.72 + rng.normal() * 0.1))))
    const name = `${s.firstName} ${s.lastName}`
    if (s.rollNo === OVER_MAX_ROLL) return { rollNo: s.rollNo, name, marks: maxMarks + 5, studentId: s.id, error: `Marks ${maxMarks + 5} exceed max ${maxMarks}` }
    if (s.rollNo === UNKNOWN_ROLL) return { rollNo: s.rollNo, name: UNKNOWN_NAME, marks, error: `Roll ${s.rollNo} not found` }
    return { rollNo: s.rollNo, name, marks, studentId: s.id }
  })
}
