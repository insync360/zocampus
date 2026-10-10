import { describe, expect, it } from 'vitest'
import { matchColumns } from '../import-rules'
import { importTemplateCsv } from '../imports'
import { parseAcademicYear, previousYearLabel, validatePastMarksRows, type PastMarksContext } from '../past-marks-rules'

const ctx: PastMarksContext = {
  currentYear: '2026-27',
  students: [
    { id: 'st-1', admissionNo: 'APS-2019-1004', name: 'Ananya Sharma' },
    { id: 'st-2', admissionNo: 'APS-2016-0042', name: 'Rahul Sharma' },
  ],
  subjects: [
    { id: 'sub-mat', code: 'MAT', name: 'Mathematics', shortName: 'Maths' },
    { id: 'sub-eng', code: 'ENG', name: 'English', shortName: null },
  ],
  existing: [
    {
      studentId: 'st-2',
      academicYear: '2025-26',
      exam: 'Annual examination',
      subjectId: 'sub-eng',
      marks: 70,
      absent: false,
      maxMarks: 80,
    },
  ],
}

const row = (rowNo: number, cells: Record<string, string>) => ({
  rowNo,
  cells: {
    admissionNo: 'APS-2019-1004',
    exam: 'Annual examination',
    subject: 'Maths',
    marks: '68',
    maxMarks: '80',
    ...cells,
  },
})

describe('last year’s marks: the kind', () => {
  it('matches the template’s own headers and common ones', () => {
    const headers = importTemplateCsv('marks').split('\r\n')[0]!.split(',')
    const { mapping } = matchColumns('marks', headers)
    for (const field of ['admissionNo', 'studentName', 'academicYear', 'exam', 'subject', 'marks', 'maxMarks']) {
      expect(mapping[field], field).not.toBeNull()
    }
    expect(
      matchColumns('marks', ['Adm No', 'Session', 'Examination', 'Subject code', 'Marks obtained', 'Out of']).mapping,
    ).toMatchObject({ admissionNo: 0, academicYear: 1, exam: 2, subject: 3, marks: 4, maxMarks: 5 })
  })
})

describe('last year’s marks: the rules', () => {
  it('reads the academic year in its usual forms, only before this year', () => {
    expect(previousYearLabel('2026-27')).toBe('2025-26')
    expect(parseAcademicYear('2025-26', '2026-27')).toEqual({ ok: true, value: '2025-26' })
    expect(parseAcademicYear('2024/2025', '2026-27')).toEqual({ ok: true, value: '2024-25' })
    expect(parseAcademicYear('2026-27', '2026-27').ok).toBe(false)
    expect(parseAcademicYear('2025-27', '2026-27').ok).toBe(false)
    expect(parseAcademicYear('last year', '2026-27').ok).toBe(false)
  })

  it('a good row is new, with the subject by its short name and last year by default', () => {
    const [r] = validatePastMarksRows([row(2, {})], ctx)
    expect(r).toMatchObject({
      status: 'new',
      record: {
        studentId: 'st-1',
        academicYear: '2025-26',
        subjectId: 'sub-mat',
        marks: 68,
        absent: false,
        maxMarks: 80,
      },
    })
  })

  it('AB is absent; marks above max, unknown students and subjects, and a wrong name are errors', () => {
    const out = validatePastMarksRows(
      [
        row(2, { marks: 'AB' }),
        row(3, { marks: '85' }),
        row(4, { admissionNo: 'APS-0000' }),
        row(5, { subject: 'Astronomy' }),
        row(6, { studentName: 'Somebody Else' }),
        row(7, { maxMarks: '0' }),
        row(8, { marks: '12.3' }),
      ],
      ctx,
    )
    expect(out[0]).toMatchObject({ status: 'new', record: { absent: true, marks: null } })
    expect(out.slice(1).map((r) => [r.rowNo, r.status, r.errors[0]?.field])).toEqual([
      [3, 'error', 'marks'],
      [4, 'error', 'admissionNo'],
      [5, 'error', 'subject'],
      [6, 'error', 'studentName'],
      [7, 'error', 'maxMarks'],
      [8, 'error', 'marks'],
    ])
    expect(out[1]!.errors[0]!.message).toBe('85 is above the maximum of 80.')
  })

  it('the same student, exam and subject twice in the file flags both rows', () => {
    const out = validatePastMarksRows([row(2, {}), row(3, { subject: 'MAT', exam: 'annual  Examination' })], ctx)
    expect(out.map((r) => r.status)).toEqual(['error', 'error'])
    expect(out[0]!.errors[0]!.message).toContain('row 3')
  })

  it('marks already on file: the same are existing, different ones an error', () => {
    const same = row(2, { admissionNo: 'APS-2016-0042', subject: 'English', marks: '70' })
    const different = row(3, { admissionNo: 'APS-2016-0042', subject: 'ENG', marks: '71', exam: 'Annual Examination' })
    const [a] = validatePastMarksRows([same], ctx)
    const [b] = validatePastMarksRows([different], ctx)
    expect(a).toMatchObject({ status: 'existing', matchId: 'st-2' })
    expect(b!.status).toBe('error')
    expect(b!.errors[0]!.message).toContain('Undo that import first')
  })
})
