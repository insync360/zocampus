// Staff imports (Prompt 10): the school's staff the rules check against, and the commit that writes new staff records
// in bulk. Salary structures, subjects and sections stay with payroll and the timetable (later prompts).
import { sql } from 'drizzle-orm'
import { commonSeriesPrefix, nextInSeries, type StaffType } from '@shared/people'
import type { ImportRowResult, StaffImportContext, StaffImportRecord } from '@shared/import-rules'
import { staff } from '../db/core-schema'
import type { SchoolScope } from '../db/school-scope'
import { uuidv7 } from '../lib/uuid'
import type { CreatedRecord } from './batches'
import { chunked, counter } from './util'

export async function staffContext(
  scope: SchoolScope,
  today: string,
): Promise<StaffImportContext & { types: Map<string, StaffType> }> {
  const { rows } = await scope.tx.execute<{
    id: string
    employee_id: string
    name: string
    phone: string | null
    email: string | null
    staff_type: StaffType
    joining_date: string
  }>(sql`SELECT id, employee_id, name, phone, email, staff_type, joining_date::text AS joining_date FROM staff`)
  return {
    today,
    staff: rows.map((r) => ({
      id: r.id,
      employeeId: r.employee_id,
      name: r.name,
      phone: r.phone,
      email: r.email,
      joiningDate: r.joining_date,
    })),
    types: new Map(rows.map((r) => [r.employee_id, r.staff_type])),
  }
}

/**
 * Writes the rows' staff records. An employee id left blank takes the next in the school's series for that staff type
 * ("APS-T-027"; "T-001" / "N-001" for a school without one). The caller holds the people.staff series lock and has
 * re-checked the rows in this transaction.
 */
export async function commitStaff(
  scope: SchoolScope,
  rows: readonly ImportRowResult<StaffImportRecord>[],
  ctx: StaffImportContext & { types: Map<string, StaffType> },
  options: { nowMs: number; onProgress?: (done: number, total: number) => Promise<void> },
): Promise<{ created: Record<string, number>; records: CreatedRecord[] }> {
  const { schoolId, tx } = scope
  const ids = [
    ...ctx.staff.map((s) => s.employeeId),
    ...rows.flatMap((r) => (r.record!.employeeId ? [r.record!.employeeId] : [])),
  ]
  // One counter per prefix (two staff types may share a series), each starting after every id in use.
  const series = new Map<string, () => string>()
  const prefixes = new Map<StaffType, string>()
  const nextId = (type: StaffType) => {
    let prefix = prefixes.get(type)
    if (prefix === undefined) {
      const sameType = ctx.staff.filter((s) => ctx.types.get(s.employeeId) === type).map((s) => s.employeeId)
      prefixes.set(type, (prefix = commonSeriesPrefix(sameType, type === 'teaching' ? 'T-' : 'N-')))
    }
    let next = series.get(prefix)
    if (!next) series.set(prefix, (next = counter(nextInSeries(ids, prefix, 3), prefix)))
    return next()
  }
  const records: CreatedRecord[] = []
  const values = rows.map((row) => {
    const r = row.record!
    const id = uuidv7(options.nowMs)
    records.push({ rowNo: row.rowNo, table: 'staff', id })
    return {
      id,
      schoolId,
      employeeId: r.employeeId ?? nextId(r.staffType),
      name: r.name,
      staffType: r.staffType,
      department: r.department,
      designation: r.designation,
      phone: r.phone,
      email: r.email,
      qualification: r.qualification,
      joiningDate: r.joiningDate,
      employmentType: r.employmentType,
      status: r.employmentType === 'probation' ? ('on_probation' as const) : ('active' as const),
      basicPayPaise: r.basicPayPaise,
    }
  })
  let done = 0
  for (const chunk of chunked(values, 1_000)) {
    await tx.insert(staff).values(chunk)
    done += chunk.length
    await options.onProgress?.(done, values.length)
  }
  return { created: { staff: values.length }, records }
}
