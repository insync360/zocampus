// "Import from Excel" on the teacher's marks screen (Prompt 25; ACA-2): reads an uploaded sheet (CSV or XLSX, with
// Prompt 10's readers and their limits) and matches it to the paper's class with the shared rules, for the preview
// that flags bad rows (shared/exams.ts matchMarksSheet). Nothing is written: the valid rows fill the screen, and the
// teacher saves or submits them like typed marks.
import {
  marksSheetColumns,
  matchMarksSheet,
  MAX_MARKS_SHEET_BYTES,
  MAX_MARKS_SHEET_ROWS,
  type ApiPaperStudent,
  type MarksSheetPreview,
} from '@shared/exams'
import { importContentTypeOf } from '@shared/imports'
import { AppError } from '../lib/errors'
import { readSheet, SheetError } from '../imports/sheet'

/** The preview of a sheet for a paper's class, or a 400 saying why the file can't be read. */
export function previewMarksSheet(
  input: { fileName: string; contentBase64: string },
  roster: readonly ApiPaperStudent[],
  max: number,
): MarksSheetPreview {
  const contentType = importContentTypeOf(input.fileName)
  if (!contentType) throw new AppError('bad_request', 'Upload a .xlsx or .csv file.')
  const bytes = Buffer.from(input.contentBase64, 'base64')
  if (!bytes.length) throw new AppError('bad_request', 'The file is empty.')
  if (bytes.length > MAX_MARKS_SHEET_BYTES) throw new AppError('payload_too_large', 'The file is larger than 512 KB.')
  let sheet
  try {
    sheet = readSheet(new Uint8Array(bytes), contentType)
  } catch (error) {
    if (error instanceof SheetError) throw new AppError('bad_request', error.message)
    throw error
  }
  if (sheet.rows.length > MAX_MARKS_SHEET_ROWS) {
    throw new AppError('bad_request', `The sheet has more than ${MAX_MARKS_SHEET_ROWS} rows. Upload one class's marks.`)
  }
  const columns = marksSheetColumns(sheet.headers)
  if ('problem' in columns) throw new AppError('bad_request', columns.problem)
  const rows = matchMarksSheet(sheet.rows, columns, roster, max)
  const problems = rows.filter((r) => r.error).length
  return { fileName: input.fileName, rows, ready: rows.length - problems, problems }
}
