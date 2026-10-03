// Reading an uploaded sheet (Prompt 10): CSV or XLSX bytes → the header row and the data rows, each with its row
// number in the file. Both readers enforce IMPORT_LIMITS while they read (rows, columns, cell length), so a huge file
// is refused early instead of being held in memory; the XLSX reader adds the archive's own limits (xlsx.ts).
//
// Never evaluated: formulas (a cell's stored value is read as text), external links, macros. Values are not trimmed
// here; the rules (shared/import-rules.ts) decide what spaces mean.
import { IMPORT_CONTENT_TYPES, IMPORT_LIMITS, type ImportContentType } from '@shared/imports'
import { readCsvRows } from './csv'
import { RowSink, SheetError, type SheetRow } from './rows'
import { readXlsxRows, XLSX_LIMITS } from './xlsx'

export { SheetError, XLSX_LIMITS, type SheetRow }

export interface Sheet {
  headers: string[]
  rows: SheetRow[]
  /** The workbook counts dates from 1904 (old Mac Excel): date serials need 1,462 days added. */
  date1904: boolean
}

export function readSheet(data: Uint8Array, contentType: ImportContentType): Sheet {
  if (data.length === 0) throw new SheetError('The file is empty.')
  if (data.length > IMPORT_LIMITS.maxBytes) throw new SheetError('The file is larger than 5 MB.')
  const sink = new RowSink()
  let date1904 = false
  if (contentType === IMPORT_CONTENT_TYPES.xlsx) date1904 = readXlsxRows(data, sink).date1904
  else readCsvRows(data, sink)
  const [header, ...rows] = sink.rows
  if (!header) throw new SheetError('The file is empty.')
  if (!rows.length) throw new SheetError('The file has no rows under the header.')
  return { headers: header.cells, rows, date1904 }
}
