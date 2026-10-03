// CSV (RFC 4180, as Excel and Google Sheets write it): quoted cells with "" for a quote and line breaks inside quotes,
// CRLF or LF, a byte-order mark, and the separator Excel uses in the school's locale (comma, semicolon or tab, picked
// from the header line). Text is UTF-8, UTF-16 with a BOM (Excel's "Unicode text"), or Windows-1252 when it isn't valid
// UTF-8 (older Excel's "CSV"). One pass, character by character: linear in the file whatever it holds.
import { IMPORT_LIMITS } from '@shared/imports'
import { RowSink, SheetError } from './rows'

function decode(data: Uint8Array): string {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data.subarray(2))
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be').decode(data.subarray(2))
  // A NUL byte never appears in text: this is a binary file (an XLSX or a picture renamed .csv).
  if (data.includes(0)) throw new SheetError('This is not a CSV file. Save the sheet as CSV or XLSX.')
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(data)
  } catch {
    return new TextDecoder('windows-1252').decode(data)
  }
}

/** The separator the header line uses most (outside quotes): comma, semicolon or tab. */
function separatorOf(text: string): string {
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 }
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (ch === '"') quoted = !quoted
    else if (!quoted && (ch === '\n' || ch === '\r')) break
    else if (!quoted && ch in counts) counts[ch]!++
  }
  const [best, count] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]!
  return count > 0 ? best : ','
}

export function readCsvRows(data: Uint8Array, sink: RowSink): void {
  const text = decode(data).replace(/^\uFEFF/, '')
  const separator = separatorOf(text)
  let rowNo = 1
  let cells: string[] = []
  let cell = ''
  let quoted = false
  let i = 0
  const endCell = () => {
    cells.push(cell)
    cell = ''
  }
  const endRow = () => {
    endCell()
    sink.add(rowNo, cells)
    cells = []
    rowNo++
  }
  while (i < text.length) {
    const ch = text[i]!
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i += 2
          continue
        }
        quoted = false
      } else cell += ch
      i++
    } else if (ch === '"' && cell === '') {
      quoted = true
      i++
    } else if (ch === separator) {
      endCell()
      i++
    } else if (ch === '\r' || ch === '\n') {
      endRow()
      i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1
    } else {
      cell += ch
      i++
    }
    // Checked as we go, so a single enormous cell or line can't build up in memory.
    if (cell.length > IMPORT_LIMITS.maxCellChars) {
      throw new SheetError(`Row ${rowNo} has a cell longer than ${IMPORT_LIMITS.maxCellChars} characters.`)
    }
    if (cells.length > 20 * IMPORT_LIMITS.maxColumns)
      throw new SheetError(`Row ${rowNo} has more than ${IMPORT_LIMITS.maxColumns} columns.`)
  }
  if (quoted) throw new SheetError(`Row ${rowNo} has a quote that is never closed.`)
  if (cell !== '' || cells.length) endRow()
}
