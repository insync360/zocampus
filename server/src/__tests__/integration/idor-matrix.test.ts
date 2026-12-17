// THE IDOR MATRIX (Prompt 36, ASVS V4.2.1). Every /api/v1 route with a record id in its path, called over HTTP by
// real sign-ins with ids that are not theirs, in three classes:
//
//   1. cross-school:  people of school A with school B's ids. Never a 2xx or 3xx, never a 5xx, and school B's rows are
//                     byte-for-byte the same afterwards (every school table, hashed before and after).
//   2. cross-family:  a parent of school A with the ids of another family's records at A (another child, their
//                     guardian, their receipts...). Never a 2xx or 3xx.
//   3. cross-section: a teacher of school A with the ids of another teacher's section's records. Never a 2xx or 3xx.
//
// The routes come from the app's own route table, so a new :id route is in the matrix the day it is added; ID_TABLES
// says which table each parameter is a row of, and a route it can't place fails the first test. GET routes also get a
// positive control (someone at A reads their OWN record with a 2xx), which proves the id mapping is right, so a refusal
// in the matrix means "not yours" rather than "not found anyway". Writes are sent with a body built from the route's
// own zod schema (bodyFrom: every required field, ids in it taken from the same side as the path's), so they reach
// the handler's own checks; the few a generated body can't satisfy (a refinement across fields) are counted and listed.
// The database's own isolation (row-level security for every school table) is proved separately by the leak suite.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { routeRegistrations } from '../../http/route-gates'
import { validatedSchema, validatedTarget } from '../../http/validate'
import { loadAuthFixture } from './leak/auth-fixture'
import { loadAttendanceFixture } from './leak/attendance-fixture'
import { loadCircularsFixture } from './leak/circulars-fixture'
import { loadExamsFixture } from './leak/exams-fixture'
import { loadFeesFixture } from './leak/fees-fixture'
import { loadHrFixture } from './leak/hr-fixture'
import { loadImportFixture } from './leak/import-fixture'
import { loadLearningFixture } from './leak/learning-fixture'
import { loadLifecycleFixture } from './leak/lifecycle-fixture'
import { loadNotificationsFixture } from './leak/notifications-fixture'
import { loadPaymentsFixture } from './leak/payments-fixture'
import { loadPayrollFixture } from './leak/payroll-fixture'
import { loadThreadsFixture } from './leak/threads-fixture'
import { loadTimetableFixture } from './leak/timetable-fixture'
import { loadSupportFixture, supportFixtureUser } from './leak/support-fixture'
import { loadPrivacyFixture } from './leak/privacy-fixture'
import { loadAdmissionsFixture } from './leak/admissions-fixture'
import { loadHostelFixture } from './leak/hostel-fixture'
import { schoolTables } from './leak/leak-checks'
import type { Browser } from './auth-harness'
import { createPeopleHarness, type PeopleHarness, type Person } from './people-harness'

/**
 * Which table each id parameter is a row of: the first rule whose pattern matches the route's path (without
 * /api/v1) wins. Parameters that are names, not records (:key, :mode, :kind, :step, :date), are in LITERALS.
 */
const ID_TABLES: [RegExp, Record<string, string>][] = [
  [/^\/students\/:id\/documents\/:docId/, { id: 'students', docId: 'student_documents' }],
  [/^\/staff\/:id\/documents\/:docId/, { id: 'staff', docId: 'staff_documents' }],
  [/^\/(attendance\/)?students\/:id/, { id: 'students' }],
  [/^\/(attendance\/|timetable\/)?sections\/:id/, { id: 'sections' }],
  [/^\/guardians\/:id/, { id: 'guardians' }],
  [/^\/staff\/:id/, { id: 'staff' }],
  [/^\/certificates\/:id/, { id: 'student_certificates' }],
  [/^\/imports\/[a-z_]+\/:id/, { id: 'import_batches' }],
  [/^\/notifications\/:id/, { id: 'notifications' }],
  [/^\/attendance\/registers\/:id/, { id: 'attendance_registers' }],
  [/^\/attendance\/leave\/:id/, { id: 'student_leave_requests' }],
  [/^\/attendance\/staff-days\/:staffId/, { staffId: 'staff' }],
  [/^\/timetable\/teachers\/:id/, { id: 'staff' }],
  [/^\/timetable\/substitutions\/:id/, { id: 'substitutions' }],
  [/^\/circulars\/:id/, { id: 'circulars' }],
  [/^\/threads\/:id/, { id: 'message_threads' }],
  [/^\/queries\/:id/, { id: 'parent_queries' }],
  [/^\/ptm\/:eventId/, { eventId: 'calendar_events' }],
  [/^\/fees\/structures\/:classId/, { classId: 'classes' }],
  [/^\/fees\/route-fees\/:id/, { id: 'route_fees' }],
  [/^\/fees\/accounts\/:studentId/, { studentId: 'students' }],
  [/^\/homework\/child\/:studentId/, { studentId: 'students' }],
  [/^\/homework\/:id/, { id: 'homework' }],
  [/^\/syllabus\/plans\/:id\/chapters\/:chapterId/, { id: 'syllabus_plans', chapterId: 'syllabus_chapters' }],
  [/^\/syllabus\/plans\/:id/, { id: 'syllabus_plans' }],
  [/^\/exams\/:examId\/report-card-notes\/:studentId/, { examId: 'exams', studentId: 'students' }],
  [/^\/exams\/:id/, { id: 'exams' }],
  [/^\/exam-papers\/:id/, { id: 'exam_papers' }],
  [/^\/fees\/receipts\/:id/, { id: 'fee_receipts' }],
  [/^\/fees\/day-closings\/:id/, { id: 'day_closings' }],
  [/^\/fees\/concessions\/requests\/:id/, { id: 'concession_requests' }],
  [/^\/fees\/refunds\/:id/, { id: 'fee_refunds' }],
  [/^\/fees\/online\/orders\/:id/, { id: 'gateway_orders' }],
  [/^\/fees\/online\/mismatches\/:id/, { id: 'gateway_mismatches' }],
  [/^\/hr\/leave\/requests\/:id/, { id: 'staff_leave_requests' }],
  [/^\/hr\/holidays\/:id/, { id: 'holidays' }],
  [/^\/hr\/claims\/:id/, { id: 'staff_claims' }],
  [/^\/payroll\/(structures|bank-accounts|statutory\/identifiers|statutory\/tds)\/:staffId/, { staffId: 'staff' }],
  [/^\/payroll\/loans\/:id/, { id: 'staff_loans' }],
  [/^\/payroll\/adjustments\/:id/, { id: 'payroll_adjustments' }],
  [/^\/payroll\/runs\/:id/, { id: 'payroll_runs' }],
  [/^\/payroll\/payslips\/:id/, { id: 'payslips' }],
  [/^\/support\/tickets\/:id\/messages\/:messageId/, { id: 'support_tickets', messageId: 'support_ticket_messages' }],
  [/^\/support\/tickets\/:id/, { id: 'support_tickets' }],
  // Prompt 35: a family's or the office's privacy requests, and the exports they make.
  [/^\/privacy\/(me\/)?requests\/:id/, { id: 'data_requests' }],
  [/^\/privacy\/exports\/:id/, { id: 'privacy_exports' }],
  // Native app Phase 4: admissions leads, a staff member's "Admissions visits" switch, and a visit's photo.
  [/^\/admissions\/leads\/:id/, { id: 'admission_leads' }],
  [/^\/admissions\/staff\/:id/, { id: 'staff' }],
  [/^\/admissions\/visits\/:id/, { id: 'admission_visits' }],
  // Hostel (Dec 2026): the layout's buildings, floors, rooms and beds.
  [/^\/hostel\/buildings\/:id/, { id: 'hostel_buildings' }],
  [/^\/hostel\/floors\/:id/, { id: 'hostel_floors' }],
  [/^\/hostel\/rooms\/:id/, { id: 'hostel_rooms' }],
  [/^\/hostel\/beds\/:id/, { id: 'hostel_beds' }],
  // Hostel allotments (Task 5): an allotment, and a student's stays.
  [/^\/hostel\/allotments\/:id/, { id: 'hostel_allotments' }],
  [/^\/hostel\/students\/:id/, { id: 'students' }],
  // Hostel fee categories (Task 7).
  [/^\/hostel\/fee-categories\/:id/, { id: 'hostel_fee_categories' }],
  // The night roll call (Task 10): a building's register for a night.
  [/^\/hostel\/rollcalls\/:buildingId/, { buildingId: 'hostel_buildings' }],
  // The parent's hostel line (Task 12): a child.
  [/^\/hostel\/children\/:studentId/, { studentId: 'students' }],
]

/** Parameters that name a thing every school has (a template, a step, a mode): no record to take from another. */
const LITERALS: Record<string, string> = {
  key: 'x',
  mode: 'test',
  kind: 'epf',
  step: 'profile',
  date: '2026-10-01',
  night: '2026-10-01',
}

/** Required query strings, by route path; {table} is replaced with a row of that table at the same school. */
const QUERIES: Record<string, string> = {
  '/attendance/sections/:id/month': 'month=2026-09',
  '/attendance/students/:id/days': 'from=2026-09-01&to=2026-09-30',
  '/exams/:id/report-cards': 'sectionId={sections}',
}

/**
 * Fields added to a write's generated body where its schema has no required field but refuses an empty body (a
 * refinement), keyed by method and path: just enough to reach the handler's record check.
 */
const BODY_EXTRA: Record<string, Record<string, unknown>> = {
  'PATCH /admissions/leads/:id': { stage: 'contacted' }, // "nothing to change" refuses {}
  // The hostel layout's patches refuse {} too.
  'PATCH /hostel/buildings/:id': { name: 'Matrix Block' },
  'PATCH /hostel/floors/:id': { name: 'Matrix floor' },
  'PATCH /hostel/rooms/:id': { ac: true },
  'PATCH /hostel/beds/:id': { label: 'Z' },
  'PATCH /hostel/fee-categories/:id': { amountPaise: 100 },
}

/** Rows of the right kind for a route (an import batch of the route's own kind). */
function whereFor(path: string, table: string): string {
  const kind = /^\/imports\/([a-z_]+)\//.exec(path)?.[1]
  return table === 'import_batches' && kind ? `kind = '${kind}'` : 'TRUE'
}

/**
 * GET routes no generic fixture can make readable for anyone at A, so they have no positive control (the refusals in
 * the matrix still stand for them). Each with why.
 */
const NO_POSITIVE_CONTROL = new Set([
  '/students/:id/documents/:docId/download', // the fixture's document has no uploaded file
  '/staff/:id/documents/:docId/download', // the same
  '/circulars/:id/attachment', // the fixture's circular has no attachment
  '/homework/:id/attachment', // the fixture's homework has no attachment
  '/hr/claims/:id/receipt', // the fixture's claim has no receipt, and only its claimant reads it
  '/support/tickets/:id/messages/:messageId/attachment', // the fixture's message has no attachment
  '/payroll/payslips/:id', // only the payslip's own person reads it (payroll.payslips.own), and none of them signs in
  '/exams/:id/analysis', // 409 until the exam is published; the fixture's isn't
  '/privacy/requests/:id/erasure', // 409 unless the request is an erasure; the fixtures' are access requests
  '/admissions/visits/:id/photo', // the fixture's visit has no photo (and no consent for one)
  // Only a parent reads it, for their own child, and the matrix takes the school's first student (any family's); the
  // parent's own child reading it is hostel-rollcall-office.test.ts.
  '/hostel/children/:studentId',
])

/** Who may try a route, in order: a refusal by role (403 with a school-wide role) moves on to the next. */
const CALLERS: Person[] = ['admin', 'accountant', 'principal', 'teacher']

interface MatrixRoute {
  method: string
  path: string // without /api/v1
  params: string[]
  tables: Record<string, string>
  /** The JSON Schema of the route's body (from its zod schema), for writes. */
  body?: JsonSchema
}

type JsonSchema = {
  type?: string | string[]
  properties?: Record<string, JsonSchema>
  required?: string[]
  items?: JsonSchema
  minItems?: number
  enum?: unknown[]
  const?: unknown
  anyOf?: JsonSchema[]
  oneOf?: JsonSchema[]
  allOf?: JsonSchema[]
  format?: string
  pattern?: string
  minLength?: number
  maxLength?: number
  minimum?: number
  exclusiveMinimum?: number
  maximum?: number
  default?: unknown
}

/** Which table an id in a body is a row of, by its field name. */
const BODY_ID_TABLES: Record<string, string> = {
  studentId: 'students',
  studentIds: 'students',
  sectionId: 'sections',
  sectionIds: 'sections',
  staffId: 'staff',
  teacherId: 'staff',
  substituteId: 'staff',
  guardianId: 'guardians',
  examId: 'exams',
  paperId: 'exam_papers',
  classId: 'classes',
  subjectId: 'subjects',
  leaveTypeId: 'leave_types',
  headId: 'fee_heads',
  feeHeadId: 'fee_heads',
  instalmentId: 'instalments',
  receiptId: 'fee_receipts',
  planId: 'syllabus_plans',
  chapterId: 'syllabus_chapters',
  eventId: 'calendar_events',
  threadId: 'message_threads',
  routeId: 'route_fees',
  homeworkId: 'homework',
  registerId: 'attendance_registers',
  bedId: 'hostel_beds',
}

const NIL = '00000000-0000-7000-8000-000000000000'

/** Class 1's counts when last raised (the ratchet). */
const PROVEN_AT_LEAST = 135
const AT_VALIDATION_AT_MOST = 11

/** A value that satisfies `schema`, with ids taken by `pick` from the table their field name names. */
async function sampleOf(
  schema: JsonSchema,
  field: string,
  pick: (table: string) => Promise<string | undefined>,
): Promise<unknown> {
  if (schema.const !== undefined) return schema.const
  if (schema.enum?.length) return schema.enum[0]
  if (schema.default !== undefined && schema.type !== 'object') return schema.default
  const options = schema.anyOf ?? schema.oneOf
  if (options?.length) {
    const first = options.find((o) => o.type !== 'null') ?? options[0]!
    return sampleOf(first, field, pick)
  }
  if (schema.allOf?.length) return sampleOf(Object.assign({}, ...schema.allOf), field, pick)
  const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== 'null') : schema.type
  switch (type) {
    case 'object': {
      const out: Record<string, unknown> = {}
      for (const name of schema.required ?? []) {
        const inner = schema.properties?.[name]
        if (inner) out[name] = await sampleOf(inner, name, pick)
      }
      return out
    }
    case 'array': {
      const count = Math.max(1, schema.minItems ?? 1)
      const item = schema.items ?? {}
      // studentIds → studentId (each item is one of them).
      const single = field.endsWith('s') ? field.slice(0, -1) : field
      return Promise.all(Array.from({ length: count }, () => sampleOf(item, single, pick)))
    }
    case 'integer':
    case 'number':
      return schema.minimum ?? (schema.exclusiveMinimum !== undefined ? schema.exclusiveMinimum + 1 : 1)
    case 'boolean':
      return false
    case 'null':
      return null
    case 'string':
    default: {
      if (schema.format === 'uuid' || /Id$|Ids$/.test(field)) {
        const table = BODY_ID_TABLES[field] ?? BODY_ID_TABLES[`${field}Id`]
        return (table ? await pick(table) : undefined) ?? NIL
      }
      if (schema.format === 'date' || /\\d\{4\}-\\d\{2\}-\\d\{2\}/.test(schema.pattern ?? '')) return '2026-10-01'
      if (schema.format === 'date-time') return '2026-10-01T04:30:00.000Z'
      if (schema.format === 'email') return 'matrix@example.invalid'
      if (/\\d\{4\}-\\d\{2\}\$/.test(schema.pattern ?? '')) return '2026-10'
      if (/:/.test(schema.pattern ?? '') && /\\d/.test(schema.pattern ?? '')) return '09:00'
      if (/\^\\d\{6\}\$/.test(schema.pattern ?? '')) return '123456'
      const length = Math.min(Math.max(schema.minLength ?? 1, 12), schema.maxLength ?? 12)
      return 'Matrix text body'.slice(0, length).padEnd(length, 'x')
    }
  }
}

interface Owner {
  /** A row of `table` that belongs to the caller (for the positive control), or undefined. */
  own(table: string): Promise<string | undefined>
  /** A row of `table` at the same school that does NOT belong to the caller, or undefined (not ownable). */
  other(table: string): Promise<string | undefined>
}

let p: PeopleHarness
let routes: MatrixRoute[] = []
let unmapped: string[] = []
let columnsOf: Map<string, Set<string>>
const key = () => p.key()

beforeAll(async () => {
  p = await createPeopleHarness()
  const { h } = p
  for (const school of [h.a, h.b]) {
    const { userId } = await loadAuthFixture(h.appDb, school.id, `idor-${school.subdomain}`)
    await loadImportFixture(h.appDb, school.id, userId)
    await loadAttendanceFixture(h.appDb, school.id, userId)
    await loadNotificationsFixture(h.db.pool, school.id, userId)
    await loadTimetableFixture(h.appDb, school.id)
    await loadFeesFixture(h.appDb, school.id)
    await loadPaymentsFixture(h.appDb, school.id)
    await loadCircularsFixture(h.db.pool, school.id)
    await loadLearningFixture(h.db.pool, school.id)
    await loadExamsFixture(h.db.pool, school.id)
    await loadThreadsFixture(h.db.pool, school.id)
    await loadHrFixture(h.db.pool, school.id)
    await loadPayrollFixture(h.db.pool, school.id)
    await loadLifecycleFixture(h.db.pool, school.id)
    await loadSupportFixture(h.db.pool, school.id, await supportFixtureUser(h.db.pool), userId)
    await loadPrivacyFixture(h.db.pool, school.id)
    // Admissions (native app Phase 4): a lead with a note and a visit, and the module on (its routes are 409 when off).
    await loadAdmissionsFixture(h.db.pool, school.id, userId)
    // Hostel (Dec 2026): a building, floor, room, bed and boarder, and the module on (its routes are 409 when off).
    await loadHostelFixture(h.db.pool, school.id)
    await h.db.pool.query(
      `UPDATE schools
          SET settings = settings || jsonb_build_object('modules',
                           coalesce(settings -> 'modules', '{}'::jsonb) || '{"adm": true, "hos": true}'::jsonb)
        WHERE id = $1`,
      [school.id],
    )
    // Every family has a request with its own export, so another family's is always there to try (class 2).
    await h.db.pool.query(
      `WITH fam AS (
         SELECT DISTINCT ON (g.id) g.id AS guardian_id, sg.student_id
           FROM guardians g JOIN student_guardians sg ON sg.school_id = g.school_id AND sg.guardian_id = g.id
          WHERE g.school_id = $1::uuid
            AND NOT EXISTS (SELECT 1 FROM data_requests d WHERE d.school_id = g.school_id AND d.guardian_id = g.id)
          ORDER BY g.id, sg.student_id
       ), ex AS (
         INSERT INTO privacy_exports (id, school_id, scope, guardian_id, status, requested_by, requested_by_name,
                                      requested_at)
         SELECT gen_random_uuid(), $1::uuid, 'family', guardian_id, 'queued', gen_random_uuid(), 'Matrix', now()
           FROM fam RETURNING id, guardian_id
       )
       INSERT INTO data_requests (id, school_id, number, kind, status, guardian_id, student_id, raised_via, raised_by,
                                  raised_by_name, raised_at, due_on, export_id)
       SELECT gen_random_uuid(), $1::uuid, 100 + row_number() OVER (ORDER BY fam.guardian_id), 'access', 'in_progress',
              fam.guardian_id, fam.student_id, 'app', gen_random_uuid(), 'Matrix', now(), current_date + 30, ex.id
         FROM fam JOIN ex ON ex.guardian_id = fam.guardian_id`,
      [school.id],
    )
    // A holiday (the HR fixture has none), so the holiday routes are in the matrix too.
    await h.db.pool.query(
      `INSERT INTO holidays (id, school_id, academic_year_id, starts_on, ends_on, name, kind)
       SELECT gen_random_uuid(), $1::uuid, y.id, DATE '2026-10-20', DATE '2026-10-20', 'Matrix Holiday', 'school'
         FROM academic_years y WHERE y.school_id = $1::uuid ORDER BY y.starts_on DESC LIMIT 1
       ON CONFLICT DO NOTHING`,
      [school.id],
    )
    // A failed import batch of each other kind, so every /imports/<kind>/:id route has a row of its own kind.
    await h.db.pool.query(
      `INSERT INTO import_batches (id, school_id, kind, status, file_name, file_key, content_type, size_bytes,
                                   problem, created_by)
       SELECT gen_random_uuid(), $1::uuid, k, 'failed', k || '.csv', 'schools/' || $1::text || '/imports/x/' || k || '.csv',
              'text/csv', 120, 'fixture', $2::uuid
         FROM unnest(ARRAY['staff', 'opening_balances', 'marks', 'boarders']) AS k`,
      [school.id, userId],
    )
  }
  const { rows } = await h.db.pool.query<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = $1`,
    [h.db.schema],
  )
  columnsOf = new Map()
  for (const r of rows) columnsOf.set(r.table_name, (columnsOf.get(r.table_name) ?? new Set()).add(r.column_name))

  for (const r of routeRegistrations(h.app.routes)) {
    if (!r.path.startsWith('/api/v1/') || !r.path.includes(':')) continue
    const path = r.path.slice('/api/v1'.length)
    const params = [...path.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1]!)
    const ids = params.filter((name) => !Object.hasOwn(LITERALS, name))
    if (ids.length === 0) continue // only names: the session's own school is the only one it can reach
    const tables = ID_TABLES.find(([pattern]) => pattern.test(path))?.[1]
    if (!tables || ids.some((name) => !tables[name])) unmapped.push(`${r.method} ${r.path}`)
    else {
      const schema = validatedSchema(r.handlers.find((handler) => validatedTarget(handler) === 'json'))
      let body: JsonSchema | undefined
      if (schema) {
        try {
          body = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as JsonSchema
        } catch {
          body = { type: 'object' }
        }
      }
      routes.push({ method: r.method, path, params, tables, body })
    }
  }
}, 180_000)

afterAll(() => p?.close(), 60_000)

const firstId = async (schoolId: string, table: string, where = 'TRUE', args: unknown[] = []) => {
  const { rows } = await p.h.db.pool.query<{ id: string }>(
    `SELECT id::text FROM ${table} WHERE school_id = $1 AND (${where}) ORDER BY id LIMIT 1`,
    [schoolId, ...args],
  )
  return rows[0]?.id
}

function urlFor(route: MatrixRoute, ids: Record<string, string>, query = ''): string {
  let url = route.path
  for (const name of route.params) url = url.replace(`:${name}`, ids[name] ?? LITERALS[name]!)
  return `/api/v1${url}${query ? `?${query}` : ''}`
}

/** The route's required query, with its {table} rows taken from `schoolId`. */
async function queryFor(route: MatrixRoute, schoolId: string): Promise<string> {
  let query = QUERIES[route.path] ?? ''
  for (const [, table] of query.matchAll(/\{([a-z_]+)\}/g)) {
    query = query.replace(`{${table}}`, (await firstId(schoolId, table!)) ?? '00000000-0000-7000-8000-000000000000')
  }
  return query
}

async function send(
  browser: Browser,
  route: MatrixRoute,
  url: string,
  pick: (table: string) => Promise<string | undefined> = async () => undefined,
) {
  const headers = { 'idempotency-key': crypto.randomUUID() }
  const write = route.method !== 'GET' && route.method !== 'DELETE'
  const generated = !write ? undefined : route.body ? await sampleOf(route.body, '', pick) : {}
  const extra = BODY_EXTRA[`${route.method} ${route.path}`]
  const body = extra && generated && typeof generated === 'object' ? { ...generated, ...extra } : generated
  return browser.request(route.method, url, body, { headers })
}

/** Resolves every id parameter of the route with `pick`; undefined if any has no row. */
async function idsFor(route: MatrixRoute, pick: (table: string, where: string) => Promise<string | undefined>) {
  const ids: Record<string, string> = {}
  for (const [name, table] of Object.entries(route.tables)) {
    const id = await pick(table, whereFor(route.path, table))
    if (!id) return undefined
    ids[name] = id
  }
  return ids
}

/** Every school table's rows at one school, hashed, so a write that reached it shows. */
async function fingerprint(schoolId: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const table of await schoolTables(p.h.db.pool, p.h.db.schema)) {
    const { rows } = await p.h.db.pool.query<{ md5: string | null; n: string }>(
      `SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) AS md5, count(*) AS n FROM ${table} t WHERE school_id = $1`,
      [schoolId],
    )
    out[table] = `${rows[0]!.n}:${rows[0]!.md5 ?? '-'}`
  }
  return out
}

const refused = (status: number) => status >= 400 && status < 500

describe('the IDOR matrix', { timeout: 600_000 }, () => {
  it('places every :id route of the app (a new one needs its table in ID_TABLES)', () => {
    expect(unmapped).toEqual([])
    expect(routes.length).toBeGreaterThan(120)
    console.info(`IDOR matrix: ${routes.length} routes with record ids`)
  })

  it('class 1, cross-school: school A never reaches school B by id, and B is unchanged', async () => {
    const { h } = p
    const before = await fingerprint(h.b.id)
    const callers = await Promise.all(CALLERS.map((person) => p.as(person)))
    const parent = await p.asParent()
    const leaks: string[] = []
    const crashes: string[] = []
    const unproven: string[] = []
    const atValidation: string[] = []
    /** Refused with some other 4xx (a state, a module switched off, a business rule): no proof of the record check. */
    const otherRefusals: Record<string, string[]> = {}
    let proven = 0
    for (const route of routes) {
      const bIds = await idsFor(route, (table, where) => firstId(h.b.id, table, where))
      if (!bIds) {
        unproven.push(`${route.method} ${route.path}: school B has no row`)
        continue
      }
      const url = urlFor(route, bIds, await queryFor(route, h.b.id))
      let outcome: 'proven' | 'validation' | 'role' | 'other' = 'role'
      let other = ''
      const who = [...CALLERS, 'parent']
      for (const [index, browser] of [...callers, parent].entries()) {
        const res = await send(browser, route, url, (table) => firstId(h.b.id, table))
        if (!refused(res.status)) {
          ;(res.status >= 500 ? crashes : leaks).push(`${route.method} ${route.path} as ${who[index]} → ${res.status}`)
          break
        }
        const code = (res.body.error as { code?: string } | undefined)?.code
        // A 403 "forbidden" can be the role's (try someone else); anything else came after the gate let them in.
        if (res.status === 403 && code === 'forbidden') continue
        // Only "no such record" proves the record check (row-level security makes B's rows not exist for A).
        if (res.status === 404) outcome = 'proven'
        else if (code === 'validation_failed') outcome = 'validation'
        else {
          outcome = 'other'
          other = `${res.status} ${code}`
        }
        break
      }
      if (outcome === 'proven') proven += 1
      else if (outcome === 'validation') atValidation.push(`${route.method} ${route.path}`)
      else if (outcome === 'other') (otherRefusals[other] ??= []).push(`${route.method} ${route.path}`)
      else unproven.push(`${route.method} ${route.path}: every caller refused by role`)
    }
    console.info(
      `IDOR class 1: ${proven} routes refused on the record, ${atValidation.length} writes stopped at body ` +
        `validation (a generated body can't satisfy them):\n${atValidation.join('\n')}\n` +
        `${unproven.length} refused by role or with no row:\n${unproven.join('\n')}\n` +
        `refused for other reasons: ${JSON.stringify(otherRefusals, null, 1)}`,
    )
    expect(leaks).toEqual([])
    expect(crashes).toEqual([])
    // A GET never stops at validation (their required queries are in QUERIES), so each is refused on the record.
    expect(atValidation.filter((r) => r.startsWith('GET '))).toEqual([])
    // A ratchet: these only ever go up (a fall means a route stopped proving its record check). Raise them when they do.
    expect(proven).toBeGreaterThanOrEqual(PROVEN_AT_LEAST)
    expect(atValidation.length).toBeLessThanOrEqual(AT_VALIDATION_AT_MOST)
    expect(await fingerprint(h.b.id)).toEqual(before)
  })

  it('positive control: each GET route reads its own school’s record (so the matrix ids are the right kind)', async () => {
    const { h } = p
    const callers = [...(await Promise.all(CALLERS.map((person) => p.as(person)))), await p.asParent()]
    const missed: string[] = []
    const unexpected: string[] = []
    for (const route of routes.filter((r) => r.method === 'GET')) {
      const aIds = await idsFor(route, (table, where) => firstId(h.a.id, table, where))
      if (!aIds) {
        missed.push(`${route.path}: school A has no row`)
        if (!NO_POSITIVE_CONTROL.has(route.path)) unexpected.push(`${route.path}: school A has no row`)
        continue
      }
      let ok = false
      const seen: number[] = []
      const url = urlFor(route, aIds, await queryFor(route, h.a.id))
      for (const browser of callers) {
        const res = await send(browser, route, url)
        seen.push(res.status)
        if (res.status < 300) {
          ok = true
          break
        }
      }
      if (!ok) {
        missed.push(`${route.path}: ${seen.join('/')}`)
        if (!NO_POSITIVE_CONTROL.has(route.path)) unexpected.push(`${route.path}: ${seen.join('/')}`)
      } else if (NO_POSITIVE_CONTROL.has(route.path)) {
        unexpected.push(`${route.path}: now has a positive control (take it off NO_POSITIVE_CONTROL)`)
      }
    }
    console.info(`IDOR positive control: ${missed.length} GET routes without one:\n${missed.join('\n')}`)
    expect(unexpected).toEqual([])
  })

  /** Runs a scoped class: `owner` says which rows are the caller's; a 2xx on another's row is a leak. */
  async function scopedClass(browser: Browser, owner: Owner) {
    const leaks: string[] = []
    const crashes: string[] = []
    let proven = 0
    let notApplicable = 0
    for (const route of routes) {
      const otherIds = await idsFor(route, (table) => owner.other(table))
      const query = await queryFor(route, p.h.a.id)
      if (!otherIds) {
        notApplicable += 1
        continue
      }
      // Only routes this person can use at all are proof. A GET must answer for their own record; a write, sent for
      // their own record, must get past the role (any answer but 403 "forbidden": it may still fail on its body).
      const ownIds = await idsFor(route, (table) => owner.own(table))
      const own = ownIds
        ? await send(
            browser,
            route,
            urlFor(route, ownIds, query),
            async (table) => (await owner.own(table)) ?? firstId(p.h.a.id, table),
          )
        : undefined
      const ownCode = (own?.body.error as { code?: string } | undefined)?.code
      const usable =
        route.method === 'GET' ? own !== undefined && own.status < 300 : own !== undefined && ownCode !== 'forbidden'
      if (!usable) {
        notApplicable += 1
        continue
      }
      const res = await send(
        browser,
        route,
        urlFor(route, otherIds, query),
        async (table) => (await owner.other(table)) ?? firstId(p.h.a.id, table),
      )
      if (!refused(res.status))
        (res.status >= 500 ? crashes : leaks).push(`${route.method} ${route.path} → ${res.status}`)
      else proven += 1
    }
    return { leaks, crashes, proven, notApplicable }
  }

  /** An owner for rows linked to some students and sections: other rows are any not linked to them. */
  function ownerBy(studentIds: string[], sectionIds: string[], guardianIds: string[]): Owner {
    const { h } = p
    const linkTo = (table: string): { where: string; args: unknown[] } | undefined => {
      const columns = columnsOf.get(table) ?? new Set()
      if (table === 'students') return { where: 'id = ANY($2::uuid[])', args: [studentIds] }
      if (table === 'sections') return { where: 'id = ANY($2::uuid[])', args: [sectionIds] }
      if (table === 'guardians') return { where: 'id = ANY($2::uuid[])', args: [guardianIds] }
      // A family's own rows are theirs by guardian (a request about the whole family has no student).
      if (guardianIds.length && columns.has('guardian_id')) {
        return { where: 'guardian_id = ANY($2::uuid[])', args: [guardianIds] }
      }
      if (columns.has('student_id')) return { where: 'student_id = ANY($2::uuid[])', args: [studentIds] }
      if (columns.has('section_id')) return { where: 'section_id = ANY($2::uuid[])', args: [sectionIds] }
      return undefined
    }
    return {
      own: async (table) => {
        const link = linkTo(table)
        return link ? firstId(h.a.id, table, link.where, link.args) : undefined
      },
      other: async (table) => {
        const link = linkTo(table)
        // Rows with no link at all (a school-wide record) aren't "another family's": skipped.
        if (!link) return undefined
        const column = link.where.split(' ')[0]
        return firstId(h.a.id, table, `${column} IS NOT NULL AND NOT (${link.where})`, link.args)
      },
    }
  }

  it('class 2, cross-family: a parent never reaches another family’s records', async () => {
    const { h } = p
    const parent = await p.asParent()
    const { rows: kids } = await h.db.pool.query<{ student_id: string; guardian_id: string; section_id: string }>(
      `SELECT sg.student_id, sg.guardian_id, e.section_id
         FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
         LEFT JOIN enrolments e ON e.student_id = sg.student_id
        WHERE g.school_id = $1 AND g.phone = $2`,
      [h.a.id, h.phoneA],
    )
    expect(kids.length).toBeGreaterThan(0)
    const result = await scopedClass(
      parent,
      ownerBy(
        kids.map((k) => k.student_id),
        // Section-level records (homework, registers) of the child's own section are the family's to read.
        kids.map((k) => k.section_id).filter(Boolean),
        kids.map((k) => k.guardian_id),
      ),
    )
    console.info(`IDOR class 2: ${result.proven} refusals proven, ${result.notApplicable} not applicable`)
    expect(result.leaks).toEqual([])
    expect(result.crashes).toEqual([])
    expect(result.proven).toBeGreaterThanOrEqual(12) // the ratchet: raise it when it goes up
  })

  it('class 3, cross-section: a teacher never reaches another section’s records', async () => {
    const { h } = p
    const teacher = await p.as('teacher')
    const { rows } = await h.db.pool.query<{ id: string }>(
      `SELECT e.student_id AS id FROM enrolments e WHERE e.school_id = $1 AND e.section_id = $2`,
      [h.a.id, p.sections.own],
    )
    const result = await scopedClass(
      teacher,
      ownerBy(
        rows.map((r) => r.id),
        [p.sections.own],
        [],
      ),
    )
    console.info(`IDOR class 3: ${result.proven} refusals proven, ${result.notApplicable} not applicable`)
    expect(result.leaks).toEqual([])
    expect(result.crashes).toEqual([])
    expect(result.proven).toBeGreaterThanOrEqual(8) // the ratchet: raise it when it goes up
  })

  it('keys are fresh per request (the matrix never replays a stored answer)', () => {
    expect(key()).not.toEqual(key())
  })
})
