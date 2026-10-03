// Pieces both sheet readers share: the error worded for the uploader, and the row collector that enforces the limits.
import { IMPORT_LIMITS } from '@shared/imports'

/** A problem with the file, worded for the person who uploaded it. */
export class SheetError extends Error {
  override name = 'SheetError'
}

export interface SheetRow {
  /** The row's number in the file: the spreadsheet row, or the CSV record (1-based). */
  rowNo: number
  cells: string[]
}

/** Collects rows as a reader produces them, enforcing the limits (blank rows are skipped, not counted). */
export class RowSink {
  readonly rows: SheetRow[] = []

  add(rowNo: number, cells: string[]) {
    // Trailing empty cells (formatting far to the right) don't count; a value beyond the last allowed column does.
    let last = cells.length - 1
    while (last >= 0 && cells[last] === '') last--
    if (last < 0) return
    if (last >= IMPORT_LIMITS.maxColumns)
      throw new SheetError(`Row ${rowNo} has more than ${IMPORT_LIMITS.maxColumns} columns.`)
    for (const cell of cells) {
      if (cell.length > IMPORT_LIMITS.maxCellChars) {
        throw new SheetError(`Row ${rowNo} has a cell longer than ${IMPORT_LIMITS.maxCellChars} characters.`)
      }
    }
    // The header plus maxRows data rows.
    if (this.rows.length > IMPORT_LIMITS.maxRows) {
      throw new SheetError(
        `The file has more than ${IMPORT_LIMITS.maxRows.toLocaleString('en-IN')} rows. Split it into smaller files.`,
      )
    }
    this.rows.push({ rowNo, cells: cells.slice(0, last + 1) })
  }
}
