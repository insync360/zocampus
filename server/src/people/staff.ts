// Staff records (Prompt 9; PRD CORE-3). Lists are two statements whatever the page size: the page (and its total) and
// the page's class-teacher sections this year.
import { eq, sql, type SQL } from 'drizzle-orm'
import {
  commonSeriesPrefix,
  nextInSeries,
  type ApiStaff,
  type EmploymentTypeName,
  type Page,
  type SortOrder,
  type StaffSort,
  type StaffStatus,
  type StaffType,
} from '@shared/people'
import { staff } from '../db/core-schema'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { uuidv7 } from '../lib/uuid'
import { currentYear, uuidArray, likeEscape, lockSeries, mapConstraintErrors, sectionRef } from './common'

export type StaffFilterScope = { all: true } | { staffId: string | null }

export interface StaffListOptions {
  q?: string
  department?: string
  staffType?: StaffType
  status: StaffStatus | 'all' | 'current'
  sort: StaffSort
  order: SortOrder
  page: number
  limit: number
  scope: StaffFilterScope
}

type StaffRow = typeof staff.$inferSelect

const ORDER: Record<StaffSort, SQL[]> = {
  name: [sql`name`],
  employeeId: [sql`employee_id`],
  department: [sql`department`, sql`name`],
  joiningDate: [sql`joining_date`],
  createdAt: [sql`created_at`],
}

const SELECT_STAFF = sql`SELECT id, employee_id AS "employeeId", name, staff_type AS "staffType", department,
    designation, phone, email, qualification, joining_date::text AS "joiningDate", employment_type AS "employmentType",
    status, last_working_day::text AS "lastWorkingDay", reporting_to_id AS "reportingToId",
    basic_pay_paise AS "basicPayPaise", created_at AS "createdAt" FROM staff`

type StaffSelect = Omit<StaffRow, 'schoolId' | 'userId' | 'updatedAt' | 'basicPayPaise' | 'createdAt'> & {
  basicPayPaise: string | number | null
  createdAt: Date | string
}

export async function listStaff(scope: SchoolScope, options: StaffListOptions): Promise<Page<ApiStaff>> {
  const where: SQL[] = [sql`true`]
  if ('staffId' in options.scope) where.push(options.scope.staffId ? sql`id = ${options.scope.staffId}` : sql`false`)
  // 'current' (the default) leaves out people who have left.
  if (options.status === 'current') where.push(sql`status <> 'left'`)
  else if (options.status !== 'all') where.push(sql`status = ${options.status}`)
  if (options.department) where.push(sql`department = ${options.department}`)
  if (options.staffType) where.push(sql`staff_type = ${options.staffType}`)
  const q = options.q?.trim()
  if (q) {
    const pattern = `%${likeEscape(q)}%`
    where.push(sql`(name ILIKE ${pattern} OR employee_id ILIKE ${pattern} OR designation ILIKE ${pattern})`)
  }
  const condition = sql.join(where, sql` AND `)
  const direction = options.order === 'desc' ? sql`DESC NULLS LAST` : sql`ASC NULLS LAST`
  const orderBy = sql.join([...ORDER[options.sort].map((c) => sql`${c} ${direction}`), sql`id`], sql`, `)
  const { rows: totals } = await scope.tx.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM staff WHERE ${condition}`,
  )
  const { rows } = await scope.tx.execute<StaffSelect>(
    sql`${SELECT_STAFF} WHERE ${condition} ORDER BY ${orderBy}
        LIMIT ${options.limit} OFFSET ${(options.page - 1) * options.limit}`,
  )
  return { items: await toApiStaff(scope, rows), total: totals[0]?.n ?? 0, page: options.page, limit: options.limit }
}

export async function getStaffMember(scope: SchoolScope, id: string): Promise<ApiStaff | null> {
  const { rows } = await scope.tx.execute<StaffSelect>(sql`${SELECT_STAFF} WHERE id = ${id}`)
  const [member] = await toApiStaff(scope, rows)
  return member ?? null
}

async function toApiStaff(scope: SchoolScope, rows: StaffSelect[]): Promise<ApiStaff[]> {
  if (!rows.length) return []
  const year = await currentYear(scope)
  const { rows: classes } = year
    ? await scope.tx.execute<{ id: string; teacher: string; class_name: string; section_name: string }>(
        sql`SELECT sec.id, sec.class_teacher_id AS teacher, cl.name AS class_name, sec.name AS section_name
              FROM sections sec JOIN classes cl ON cl.school_id = sec.school_id AND cl.id = sec.class_id
             WHERE sec.academic_year_id = ${year.id}
               AND sec.class_teacher_id = ANY(${uuidArray(rows.map((r) => r.id))})
             ORDER BY cl.sort_order, cl.name, sec.name`,
      )
    : { rows: [] }
  return rows.map((r) => ({
    id: r.id,
    employeeId: r.employeeId,
    name: r.name,
    staffType: r.staffType,
    department: r.department,
    designation: r.designation,
    phone: r.phone,
    email: r.email,
    qualification: r.qualification,
    joiningDate: r.joiningDate,
    employmentType: r.employmentType,
    status: r.status,
    lastWorkingDay: r.lastWorkingDay,
    reportingToId: r.reportingToId,
    basicPayPaise: r.basicPayPaise === null ? null : Number(r.basicPayPaise),
    classTeacherOf: classes
      .filter((c) => c.teacher === r.id)
      .map((c) => sectionRef(c.id, c.class_name, c.section_name)),
    createdAt: new Date(r.createdAt).toISOString(),
  }))
}

const DUPLICATE = { employee_id: 'Someone already has that employee id.' }

export interface NewStaffInput {
  employeeId?: string
  name: string
  staffType: StaffType
  department?: string
  designation?: string
  phone?: string
  email?: string
  qualification?: string
  joiningDate: string
  employmentType: EmploymentTypeName
  reportingToId?: string
  basicPayPaise?: number
}

/** The next employee id in the series of this staff type ("APS-T-026"); "T-001" / "N-001" for a new school. */
async function nextEmployeeId(scope: SchoolScope, staffType: StaffType): Promise<string> {
  const { rows } = await scope.tx.execute<{ employee_id: string; staff_type: StaffType }>(
    sql`SELECT employee_id, staff_type FROM staff`,
  )
  const sameType = rows.filter((r) => r.staff_type === staffType).map((r) => r.employee_id)
  const prefix = commonSeriesPrefix(sameType, staffType === 'teaching' ? 'T-' : 'N-')
  return nextInSeries(
    rows.map((r) => r.employee_id),
    prefix,
    3,
  )
}

export async function createStaff(scope: SchoolScope, clock: Clock, input: NewStaffInput): Promise<string> {
  await lockSeries(scope, 'people.staff')
  const employeeId = input.employeeId ?? (await nextEmployeeId(scope, input.staffType))
  const id = uuidv7(clock.now().getTime())
  await mapConstraintErrors(
    () =>
      scope.tx.insert(staff).values({
        id,
        schoolId: scope.schoolId,
        employeeId,
        name: input.name,
        staffType: input.staffType,
        department: input.department || null,
        designation: input.designation || null,
        phone: input.phone || null,
        email: input.email || null,
        qualification: input.qualification || null,
        joiningDate: input.joiningDate,
        employmentType: input.employmentType,
        status: input.employmentType === 'probation' ? 'on_probation' : 'active',
        reportingToId: input.reportingToId ?? null,
        basicPayPaise: input.basicPayPaise ?? null,
      }),
    DUPLICATE,
  )
  return id
}

export type StaffChanges = Partial<{
  name: string
  department: string | null
  designation: string | null
  phone: string | null
  email: string | null
  qualification: string | null
  employmentType: EmploymentTypeName
  status: StaffStatus
  lastWorkingDay: string | null
  reportingToId: string | null
  basicPayPaise: number | null
}>

export async function updateStaff(scope: SchoolScope, id: string, changes: StaffChanges): Promise<void> {
  if (!Object.keys(changes).length) return
  await mapConstraintErrors(() => scope.tx.update(staff).set(changes).where(eq(staff.id, id)), DUPLICATE)
}
