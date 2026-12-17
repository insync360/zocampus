// The day-one boarders import's rules (Hostel, Task 8): each row error, and a clean row.
import { describe, expect, it } from 'vitest'
import { bedKey, validateBoarderRows, type BoarderContext } from '../boarders-import-rules'

const student = (id: string, gender: 'M' | 'F' | 'O', over: Record<string, unknown> = {}) => ({
  id,
  name: `Student ${id}`,
  gender,
  enrolled: true,
  boarder: false,
  ...over,
})
const bed = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  buildingGender: 'boys' as const,
  usable: true,
  taken: false,
  ...over,
})

const ctx: BoarderContext = {
  students: new Map([
    ['a-1', student('s1', 'M')],
    ['a-2', student('s2', 'M')],
    ['a-girl', student('sg', 'F')],
    ['a-unknown', student('so', 'O')],
    ['a-out', student('sx', 'M', { enrolled: false })],
    ['a-in', student('si', 'M', { boarder: true })],
  ]),
  beds: new Map([
    [bedKey('Boys', 'Ground', '101', 'A'), bed('b1')],
    [bedKey('Boys', 'Ground', '101', 'B'), bed('b2')],
    [bedKey('Boys', 'Ground', '102', 'A'), bed('b3', { taken: true })],
    [bedKey('Boys', 'Ground', '102', 'B'), bed('b4', { usable: false })],
    [bedKey('Open', 'First', '201', 'A'), bed('b5', { buildingGender: 'any' })],
  ]),
}

const row = (rowNo: number, admissionNo: string, building: string, floor: string, room: string, bedLabel: string) => ({
  rowNo,
  cells: { admissionNo, building, floor, room, bed: bedLabel },
})
const codes = (rows: ReturnType<typeof row>[]) => validateBoarderRows(rows, ctx).map((r) => r.errors.map((e) => e.code))

describe('validateBoarderRows', () => {
  it('a clean row is new, with the student and the bed', () => {
    const [r] = validateBoarderRows([row(2, 'A-1', ' boys ', 'ground', '101', 'a')], ctx)
    expect(r).toMatchObject({ status: 'new', errors: [], record: { studentId: 's1', bedId: 'b1' } })
  })

  it('an unknown student', () => {
    expect(codes([row(2, 'NOPE', 'Boys', 'Ground', '101', 'A')])).toEqual([['unknown_student']])
  })

  it('an unknown bed', () => {
    expect(codes([row(2, 'A-1', 'Boys', 'Ground', '999', 'A')])).toEqual([['unknown_bed']])
    expect(codes([row(2, 'A-1', 'Boys', 'Ground', '', 'A')])).toEqual([['unknown_bed']])
  })

  it('a bed that has a boarder, a bed out of use', () => {
    expect(codes([row(2, 'A-1', 'Boys', 'Ground', '102', 'A')])).toEqual([['bed_taken']])
    expect(codes([row(2, 'A-1', 'Boys', 'Ground', '102', 'B')])).toEqual([['bed_not_usable']])
  })

  it('a student who already has a bed, or no class this year', () => {
    expect(codes([row(2, 'A-IN', 'Boys', 'Ground', '101', 'A')])).toEqual([['already_boarder']])
    expect(codes([row(2, 'A-OUT', 'Boys', 'Ground', '101', 'A')])).toEqual([['student_not_enrolled']])
  })

  it('gender: a girl in the boys’ building; an unrecorded gender only where anyone may stay', () => {
    expect(codes([row(2, 'A-GIRL', 'Boys', 'Ground', '101', 'A')])).toEqual([['gender_mismatch']])
    expect(codes([row(2, 'A-UNKNOWN', 'Boys', 'Ground', '101', 'A')])).toEqual([['gender_unknown']])
    const [ok] = validateBoarderRows([row(2, 'A-UNKNOWN', 'Open', 'First', '201', 'A')], ctx)
    expect(ok!.status).toBe('new')
  })

  it('the same bed or the same student twice in the file flags every row', () => {
    expect(codes([row(2, 'A-1', 'Boys', 'Ground', '101', 'A'), row(3, 'A-2', 'Boys', 'Ground', '101', 'A')])).toEqual([
      ['duplicate_bed_in_file'],
      ['duplicate_bed_in_file'],
    ])
    expect(codes([row(2, 'A-1', 'Boys', 'Ground', '101', 'A'), row(3, 'A-1', 'Boys', 'Ground', '101', 'B')])).toEqual([
      ['duplicate_student_in_file'],
      ['duplicate_student_in_file'],
    ])
  })

  it('an error row has no record', () => {
    const [r] = validateBoarderRows([row(2, 'NOPE', 'Boys', 'Ground', '101', 'A')], ctx)
    expect(r).toMatchObject({ status: 'error', record: null })
  })
})
