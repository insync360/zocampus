// The sample sheet (Prompt 10) has errors on exactly the rows it says, as the dry run sees them: what the browser check
// relies on ("the report lists exactly those rows").
import { describe, expect, it } from 'vitest'
import { matchColumns, validateStudentRows, type RawImportRow } from '../../../shared/import-rules'
import { ERRORS, HEADER, sampleRows } from '../make-sample'

describe('the sample student sheet', () => {
  it('fails the dry run on exactly its deliberate error rows', () => {
    const sections = ['10-A', '9-B', '8-A', '6-B']
    const rows = sampleRows(1200, sections)
    const { mapping, ignored } = matchColumns('students', HEADER)
    expect(ignored).toEqual([])
    const raw: RawImportRow[] = rows.map((cells, i) => ({
      rowNo: i + 2,
      cells: Object.fromEntries(
        Object.entries(mapping).flatMap(([field, col]) => (col === null ? [] : [[field, cells[col] ?? '']])),
      ),
    }))
    const results = validateStudentRows(raw, {
      today: '2026-10-02',
      sections: sections.map((s, i) => ({ id: `s${i}`, className: s.split('-')[0]!, sectionName: s.split('-')[1]! })),
      students: [],
      rolls: [],
      guardians: [],
    })
    const failing = results.filter((r) => r.status === 'error').map((r) => r.rowNo)
    expect(failing).toEqual(Object.keys(ERRORS).map(Number))
    expect(results.filter((r) => r.status === 'new')).toHaveLength(1200 - failing.length)
  })
})
