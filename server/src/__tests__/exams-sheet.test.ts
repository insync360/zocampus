// The teacher's "Import from Excel" preview on the server (Prompt 25; ACA-2): the demo's Mid-term sheet for a class of
// 40, as an .xlsx and as a .csv, read with Prompt 10's readers and matched with the shared rules: rows 9 (5 above the
// max) and 17 (a name that isn't on the class list) are flagged, the other 38 are ready.
import { describe, expect, it } from 'vitest'
import type { ApiPaperStudent } from '@shared/exams'
import { previewMarksSheet } from '../exams/sheet'
import { xlsx } from '../../../scripts/imports/xlsx-writer'
import { AppError } from '../lib/errors'

const roster: ApiPaperStudent[] = Array.from({ length: 40 }, (_, i) => ({
  id: `stu-${i + 1}`,
  admissionNo: `APS-${1000 + i}`,
  firstName: ['Aarav', 'Diya', 'Kabir', 'Meera'][i % 4]!,
  lastName: `Rao${String.fromCharCode(65 + (i % 26))}`,
  rollNo: i + 1,
}))
const MAX = 80

/** The mock's demo sheet (src/mock/data/staffMarks.ts): roll 9 is 85, roll 17 is "Rohan Mehta". */
const sheet: (string | number)[][] = [
  ['Roll no', 'Student name', 'Marks'],
  ...roster.map((s) => [
    s.rollNo,
    s.rollNo === 17 ? 'Rohan Mehta' : `${s.firstName} ${s.lastName}`,
    s.rollNo === 9 ? MAX + 5 : 40 + (s.rollNo % 30),
  ]),
]

describe('the marks sheet preview', () => {
  it('flags rows 9 and 17 in the demo’s .xlsx and readies the other 38', () => {
    const preview = previewMarksSheet(
      { fileName: 'Mid-term-marks.xlsx', contentBase64: xlsx(sheet).toString('base64') },
      roster,
      MAX,
    )
    expect(preview).toMatchObject({ fileName: 'Mid-term-marks.xlsx', ready: 38, problems: 2 })
    expect(preview.rows.filter((r) => r.error).map((r) => [r.rowNo, r.rollNo, r.error])).toEqual([
      [10, 9, 'over_max'],
      [18, 17, 'not_found'],
    ])
    expect(preview.rows[0]).toMatchObject({ rollNo: 1, studentId: 'stu-1', marks: 41, error: null })
  })

  it('reads the same sheet as a .csv', () => {
    const text = sheet.map((r) => r.join(',')).join('\r\n')
    const preview = previewMarksSheet(
      { fileName: 'marks.csv', contentBase64: Buffer.from(text).toString('base64') },
      roster,
      MAX,
    )
    expect(preview.rows.filter((r) => r.error).map((r) => r.rollNo)).toEqual([9, 17])
  })

  it('refuses a file it can’t read, and a sheet without Roll and Marks columns', () => {
    const read = (fileName: string, text: string) => () =>
      previewMarksSheet({ fileName, contentBase64: Buffer.from(text).toString('base64') }, roster, MAX)
    expect(read('marks.pdf', 'x')).toThrow(AppError)
    expect(read('marks.csv', 'Name,Score\nA,1')).toThrow(/Roll no/)
    expect(read('marks.csv', 'Roll no,Marks')).toThrow(/no rows/)
  })
})
