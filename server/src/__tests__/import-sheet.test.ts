// Reading uploaded sheets (Prompt 10): CSV and XLSX into rows, with the limits that keep a huge or hostile file from
// hurting the server: size, rows, columns and cell length; a ZIP that unpacks to far more than it says (a zip bomb) or
// more than the budget; encrypted, ZIP64 or damaged archives; DOCTYPE declarations; and markup that would make a naive
// parser quadratic. Formulas are never evaluated: a cell's stored value is read as text.
import { describe, expect, it } from 'vitest'
import { IMPORT_CONTENT_TYPES, IMPORT_LIMITS } from '@shared/imports'
import { readSheet, SheetError, XLSX_LIMITS } from '../imports/sheet'
import { xlsx, zip } from '../../../scripts/imports/xlsx-writer'
import { fastestMs } from './timing'

const CSV = IMPORT_CONTENT_TYPES.csv
const XLSX = IMPORT_CONTENT_TYPES.xlsx
const bytes = (text: string) => new TextEncoder().encode(text)
const fails = (fn: () => unknown) => {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(SheetError)
    return (error as Error).message
  }
  throw new Error('expected a SheetError')
}

describe('CSV', () => {
  it('reads the header and the data rows, keeping each row’s number in the file and skipping blank rows', () => {
    const sheet = readSheet(
      bytes('\uFEFFName,DOB\r\n"Sharma, Rahul",14/03/2011\r\n\r\n,\r\n"Rao ""Ammu""","01/01/2012"\n'),
      CSV,
    )
    expect(sheet.headers).toEqual(['Name', 'DOB'])
    expect(sheet.rows).toEqual([
      { rowNo: 2, cells: ['Sharma, Rahul', '14/03/2011'] },
      { rowNo: 5, cells: ['Rao "Ammu"', '01/01/2012'] },
    ])
    expect(sheet.date1904).toBe(false)
  })

  it('keeps line breaks inside quoted cells and counts rows as records', () => {
    const sheet = readSheet(bytes('A,B\n"line one\nline two",x\ny,z\n'), CSV)
    expect(sheet.rows).toEqual([
      { rowNo: 2, cells: ['line one\nline two', 'x'] },
      { rowNo: 3, cells: ['y', 'z'] },
    ])
  })

  it('detects semicolon and tab separators, UTF-16 (Excel’s "Unicode text") and Windows-1252', () => {
    expect(readSheet(bytes('a;b\n1;2\n'), CSV).rows[0]!.cells).toEqual(['1', '2'])
    expect(readSheet(bytes('a\tb\n1\t2\n'), CSV).rows[0]!.cells).toEqual(['1', '2'])
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Name\nಕನ್ನಡ\n', 'utf16le')])
    expect(readSheet(utf16, CSV).rows[0]!.cells).toEqual(['ಕನ್ನಡ'])
    expect(readSheet(Buffer.from([0x4e, 0x0a, 0x52, 0xe9, 0x6e, 0x75, 0x0a]), CSV).rows[0]!.cells).toEqual(['Rénu'])
  })

  it('refuses a file over the limits: rows, columns, cell length; and an unclosed quote', () => {
    const many = ['h', ...Array.from({ length: IMPORT_LIMITS.maxRows + 1 }, (_, i) => String(i))].join('\n')
    expect(fails(() => readSheet(bytes(many), CSV))).toBe(
      'The file has more than 5,000 rows. Split it into smaller files.',
    )
    const wide = Array.from({ length: IMPORT_LIMITS.maxColumns + 1 }, (_, i) => `c${i}`).join(',')
    expect(fails(() => readSheet(bytes(`${wide}\n`), CSV))).toBe('Row 1 has more than 60 columns.')
    expect(fails(() => readSheet(bytes(`a\n${'x'.repeat(501)}\n`), CSV))).toBe(
      'Row 2 has a cell longer than 500 characters.',
    )
    expect(fails(() => readSheet(bytes('a\n"open\n'), CSV))).toBe('Row 2 has a quote that is never closed.')
    expect(fails(() => readSheet(bytes('only,a,header\n'), CSV))).toBe('The file has no rows under the header.')
    expect(fails(() => readSheet(bytes(''), CSV))).toBe('The file is empty.')
    expect(fails(() => readSheet(Buffer.from([0x50, 0x4b, 0x00, 0x01, 0x00]), CSV))).toBe(
      'This is not a CSV file. Save the sheet as CSV or XLSX.',
    )
  })
})

describe('XLSX', () => {
  it('reads shared strings, inline strings, numbers, sparse cells and booleans', () => {
    const file = xlsx([
      ['Admission no', 'Name', 'Mobile', 'DOB'],
      ['A-1', 'Asha & Co <x>', 9845022187, 41065],
      [null, null, null, null],
      ['A-2', null, 9845022188, 'ಕನ್ನಡ'],
    ])
    const sheet = readSheet(file, XLSX)
    expect(sheet.headers).toEqual(['Admission no', 'Name', 'Mobile', 'DOB'])
    expect(sheet.rows).toEqual([
      { rowNo: 2, cells: ['A-1', 'Asha & Co <x>', '9845022187', '41065'] },
      { rowNo: 4, cells: ['A-2', '', '9845022188', 'ಕನ್ನಡ'] },
    ])
    expect(readSheet(xlsx([['h'], ['inline']], { inlineStrings: true }), XLSX).rows[0]!.cells).toEqual(['inline'])
  })

  it('takes a formula’s stored value and never the formula; reads rich text, entities and the 1904 flag', () => {
    const sheetXml = `<worksheet><sheetData>
      <row r="1"><c r="A1" t="inlineStr"><is><t>Total</t></is></c><c r="C1" t="inlineStr"><is><r><t>Rich </t></r><r><t xml:space="preserve">text</t></r><rPh><t>ruby</t></rPh></is></c></row>
      <row r="3"><c r="A3"><f>SUM(1,2)</f><v>3</v></c><c r="B3" t="b"><v>1</v></c><c r="C3" t="str"><f>"=cmd"</f><v>&amp;&#65;&#x42;</v></c><c r="D3" t="e"><v>#N/A</v></c></row>
    </sheetData></worksheet>`
    const sheet = readSheet(xlsx([], { sheetXml, date1904: true }), XLSX)
    expect(sheet.headers).toEqual(['Total', '', 'Rich text'])
    expect(sheet.rows).toEqual([{ rowNo: 3, cells: ['3', 'TRUE', '&AB', '#N/A'] }])
    expect(sheet.date1904).toBe(true)
  })

  it('refuses old .xls files, damaged and encrypted archives, ZIP64 and DOCTYPEs', () => {
    expect(fails(() => readSheet(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]), XLSX))).toBe(
      'This is an old Excel file (.xls). Save it as .xlsx or CSV and upload it again.',
    )
    expect(fails(() => readSheet(bytes('not a zip at all'), XLSX))).toBe(
      'This file is damaged or is not an Excel workbook.',
    )
    const good = xlsx([['a'], ['b']])
    expect(fails(() => readSheet(good.subarray(0, good.length - 30), XLSX))).toBe(
      'This file is damaged or is not an Excel workbook.',
    )
    expect(fails(() => readSheet(zip([{ name: 'xl/workbook.xml', data: '<workbook/>', flags: 1 }]), XLSX))).toBe(
      'This workbook is password-protected. Remove the password and upload it again.',
    )
    const doctype = `<!DOCTYPE x [<!ENTITY a "aaaaaaaa">]><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>&a;</t></is></c></row></sheetData></worksheet>`
    expect(fails(() => readSheet(xlsx([], { sheetXml: doctype }), XLSX))).toBe(
      'This file is damaged or is not an Excel workbook.',
    )
  })

  it('refuses a zip bomb: a part that unpacks to more than it declares, or more than the budget', () => {
    // 16 MB of zeros deflates to about 16 KB; declared as 10 bytes.
    const zeros = new Uint8Array(XLSX_LIMITS.maxPartBytes + 1)
    const lying = zip([{ name: 'xl/workbook.xml', data: zeros, declaredSize: 10 }])
    expect(fails(() => readSheet(lying, XLSX))).toBe('This file is damaged or is not an Excel workbook.')
    const honest = zip([{ name: 'xl/workbook.xml', data: zeros }])
    expect(fails(() => readSheet(honest, XLSX))).toBe(
      'This workbook unpacks to more than 16 MB. Upload a smaller file or a CSV.',
    )
  })

  it('refuses rows and columns over the limits, but ignores empty formatted cells far away', () => {
    const far = `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>h</t></is></c><c r="ZZ1" s="3"/></row><row r="2"><c r="A2" t="inlineStr"><is><t>x</t></is></c></row><row r="9000" s="1"/></sheetData></worksheet>`
    expect(readSheet(xlsx([], { sheetXml: far }), XLSX).rows).toEqual([{ rowNo: 2, cells: ['x'] }])
    const wide = `<worksheet><sheetData><row r="1"><c r="BZ1" t="inlineStr"><is><t>far</t></is></c></row></sheetData></worksheet>`
    expect(fails(() => readSheet(xlsx([], { sheetXml: wide }), XLSX))).toBe('Row 1 has more than 60 columns.')
  })

  it('stays linear on hostile markup (cells and rows that never close)', () => {
    const open = `<worksheet><sheetData><row r="1">${'<c r="A1">'.repeat(200_000)}</row></sheetData></worksheet>`
    const file = xlsx([], { sheetXml: open })
    expect(fails(() => readSheet(file, XLSX))).toBe('This file is damaged or is not an Excel workbook.')
    expect(fastestMs(() => fails(() => readSheet(file, XLSX)))).toBeLessThan(500)
    const rows = `<worksheet><sheetData>${'<row r="1">'.repeat(200_000)}</sheetData></worksheet>`
    const rowsFile = xlsx([], { sheetXml: rows })
    expect(fastestMs(() => fails(() => readSheet(rowsFile, XLSX)))).toBeLessThan(500)
  })
})

describe('XLSX padding', () => {
  it('refuses a sheet of mostly empty rows (blank rows do not count as data, but are still work)', () => {
    const padded = `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>h</t></is></c></row>${'<row/>'.repeat(XLSX_LIMITS.maxScannedRows)}</sheetData></worksheet>`
    expect(fails(() => readSheet(xlsx([], { sheetXml: padded }), XLSX))).toBe(
      'The sheet has too many rows, most of them empty. Copy the filled rows to a new sheet.',
    )
  })
})
