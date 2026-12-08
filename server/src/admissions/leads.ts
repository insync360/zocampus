// Admissions leads on real data (native app Phase 4, lane A1). The contract is shared/admissions-field.ts; the routes
// are routes/admissions.ts. Every function runs inside the request's school transaction (RLS); none decides who may
// call it beyond what is said here: the route works out the caller's kind (office, field) first.
//
// The rules:
//   - A lead is one family (phone) for one admission year: a second lead for the same phone and year is refused with
//     duplicate_lead (details: the existing lead's id and its owner's name). A Lost one is reopened instead (New again,
//     "Reopened"). An advisory lock on (school, year, phone) makes the check hold under concurrent writes; the unique
//     index is the last word.
//   - A field person (a sales executive, or staff with the "Admissions visits" switch) sees and changes only the leads
//     they own, and moves a stage only as fieldMayMove allows. The office moves stages freely.
//   - Leads are owned by staff who can hold them (assignable): field visitors, or staff whose role works the office's
//     Admissions. Anyone else is 422 not_assignable.
//   - Admitted fixes the credit: admitted_owner_id = the owner at that moment, and the owner can't change any more
//     (409 admitted_locked). Leaving Admitted clears the credit.
//   - Turning a person's "Admissions visits" switch off stamps when, and their open leads (not Admitted, not Lost) go
//     back to Unassigned unless they can still hold leads another way.
import { sql, type SQL } from 'drizzle-orm'
import {
  defaultAdmissionYear,
  fieldMayMove,
  LEADS_PAGE_DEFAULT,
  LEADS_PAGE_MAX,
  type ApiLead,
  type ApiLeadNote,
  type Assignee,
  type EnquiryStage,
  type LeadPage,
  type LeadSource,
} from '@shared/admissions-field'
import { appRolesOf } from '@shared/app-auth'
import { ROLE_PRIORITY, type SchoolRole } from '@shared/auth'
import { effectiveModules, parseModuleSwitches } from '@shared/modules'
import { can, isMatrixRole, moduleLevelsOf, type Principal } from '@shared/permissions'
import type { SchoolScope } from '../db/school-scope'
import { encodeCursor } from '../http/cursor'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { userNames } from '../auth/users'
import { orderedUuidv7 } from '../lib/uuid'
import { likeEscape, uuidArray } from '../people/common'
import { loadRolePermissions } from '../permissions/store'

// ── The module ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Whether the school has Admissions on (a real school only once its admin switched it on). */
export async function admissionsOn({ tx }: SchoolScope): Promise<boolean> {
  const { rows } = await tx.execute<{ modules: unknown; is_demo: boolean }>(
    sql`SELECT settings -> 'modules' AS modules, is_demo FROM schools`,
  )
  const row = rows[0]
  return row ? effectiveModules(parseModuleSwitches(row.modules), row.is_demo).adm : false
}

/** 409 module_unavailable unless the school has Admissions on. */
export async function requireAdmissionsOn(scope: SchoolScope): Promise<void> {
  if (!(await admissionsOn(scope))) {
    throw new AppError('module_unavailable', 'Admissions is switched off for this school.', {
      details: { modules: ['adm'] },
    })
  }
}

// ── Who is asking ────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the caller may do with leads, from their principal. */
export interface LeadActor {
  userId: string
  staffId: string | null
  /** Works leads in the office (admissions.leads.work). */
  office: boolean
  /** Records visits (admissions.field.visit): owns what they add, sees only their own unless office too. */
  field: boolean
  viewAll: boolean
  assign: boolean
}

export function leadActorOf(p: Principal): LeadActor {
  const field = p.staffId !== null && can(p, 'admissions.field.visit', { staffId: p.staffId })
  return {
    userId: p.userId,
    staffId: p.staffId,
    office: can(p, 'admissions.leads.work'),
    field,
    viewAll: can(p, 'admissions.leads.view_all'),
    assign: can(p, 'admissions.leads.assign'),
  }
}

// ── Reading ──────────────────────────────────────────────────────────────────────────────────────────────────────────

interface LeadRow {
  id: string
  child_name: string
  class_applying: string
  parent_name: string
  phone_e164: string
  area: string | null
  pin_code: string | null
  address: string | null
  current_school: string | null
  source: LeadSource
  stage: EnquiryStage
  lost_reason: string | null
  owner_id: string | null
  owner_name: string | null
  created_by: string
  admission_year: string
  next_follow_up: string | null
  follow_up_time: string | null
  admitted_owner_id: string | null
  admitted_student_id: string | null
  reopened: boolean
  visited_by_others: boolean
  created_at: Date | string
  updated_at: Date | string
  page_time: string
  [key: string]: unknown
}

const LEAD_COLUMNS = sql`l.id, l.child_name, l.class_applying, l.parent_name, l.phone_e164, l.area, l.pin_code,
  l.address, l.current_school, l.source, l.stage, l.lost_reason, l.owner_id, o.name AS owner_name, l.created_by,
  l.admission_year, l.next_follow_up::text AS next_follow_up, l.follow_up_time,
  l.admitted_owner_id, l.admitted_student_id, l.reopened,
  EXISTS (SELECT 1 FROM admission_visits v
           WHERE v.school_id = l.school_id AND v.lead_id = l.id AND v.visited_by IS DISTINCT FROM l.owner_id)
    AS visited_by_others,
  l.created_at, l.updated_at,
  to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS page_time`

const LEAD_FROM = sql`FROM admission_leads l
  LEFT JOIN staff o ON o.school_id = l.school_id AND o.id = l.owner_id`

const iso = (v: Date | string) => (v instanceof Date ? v : new Date(v)).toISOString()

function toApiLead(r: LeadRow, notes: ApiLeadNote[], names: Map<string, string>): ApiLead {
  const lead: ApiLead = {
    id: r.id,
    childName: r.child_name,
    classApplying: r.class_applying,
    parentName: r.parent_name,
    phone: r.phone_e164,
    source: r.source,
    stage: r.stage,
    ownerId: r.owner_id,
    ownerName: r.owner_name,
    createdBy: r.created_by,
    createdByName: names.get(r.created_by) ?? '',
    admissionYear: r.admission_year,
    nextFollowUp: r.next_follow_up,
    admittedOwnerId: r.admitted_owner_id,
    admittedStudentId: r.admitted_student_id,
    reopened: r.reopened,
    visitedByOthers: r.visited_by_others,
    notes,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  }
  if (r.area) lead.area = r.area
  if (r.pin_code) lead.pinCode = r.pin_code
  if (r.address) lead.address = r.address
  if (r.current_school) lead.currentSchool = r.current_school
  if (r.lost_reason) lead.lostReason = r.lost_reason
  if (r.follow_up_time) lead.followUpTime = r.follow_up_time
  return lead
}

// Names of the people who created leads and wrote notes come from sign-in's userNames: only src/auth/** may read the
// users table (auth-boundary.test.ts).
async function notesOf(
  { tx }: SchoolScope,
  leadIds: readonly string[],
  names: (ids: readonly string[]) => Promise<Map<string, string>>,
): Promise<Map<string, ApiLeadNote[]>> {
  const out = new Map<string, ApiLeadNote[]>()
  if (!leadIds.length) return out
  const { rows } = await tx.execute<{
    lead_id: string
    created_at: Date | string
    author_id: string | null
    /** Null once the lead is anonymised (retention clears the text); such leads are never read, but stay safe. */
    body: string | null
  }>(sql`
    SELECT n.lead_id, n.created_at, n.author_id, n.body
      FROM admission_lead_notes n
     WHERE n.lead_id = ANY(${uuidArray(leadIds)})
     ORDER BY n.created_at, n.id`)
  const by = await names(rows.flatMap((r) => (r.author_id ? [r.author_id] : [])))
  for (const r of rows) {
    const list = out.get(r.lead_id) ?? []
    if (r.body === null) continue
    list.push({ at: iso(r.created_at), by: (r.author_id && by.get(r.author_id)) || '', text: r.body })
    out.set(r.lead_id, list)
  }
  return out
}

async function withNotes(scope: SchoolScope, rows: LeadRow[]): Promise<ApiLead[]> {
  const names = (ids: readonly string[]) => userNames(scope.tx, [...new Set(ids)])
  const notes = await notesOf(
    scope,
    rows.map((r) => r.id),
    names,
  )
  const creators = await names(rows.map((r) => r.created_by).filter((id): id is string => !!id))
  return rows.map((r) => toApiLead(r, notes.get(r.id) ?? [], creators))
}

/** Leads by id as the API shows them (anonymised ones are never shown), in the order given. */
export async function leadsByIds(scope: SchoolScope, ids: readonly string[]): Promise<ApiLead[]> {
  if (!ids.length) return []
  const { rows } = await scope.tx.execute<LeadRow>(sql`
    SELECT ${LEAD_COLUMNS} ${LEAD_FROM}
     WHERE l.id = ANY(${uuidArray(ids)}) AND l.anonymised_at IS NULL`)
  const leads = await withNotes(scope, rows)
  const byId = new Map(leads.map((l) => [l.id, l]))
  return ids.flatMap((id) => byId.get(id) ?? [])
}

/** One lead the actor may see (an office person: any; a field person: their own), else 404. */
export async function visibleLead(scope: SchoolScope, actor: LeadActor, id: string): Promise<ApiLead> {
  const [lead] = await leadsByIds(scope, [id])
  if (!lead || !mayTouch(actor, lead.ownerId)) throw new AppError('not_found', 'No such lead.')
  return lead
}

/** An office person reaches every lead; anyone else (a field person) only their own. */
function mayTouch(actor: LeadActor, ownerId: string | null): boolean {
  return actor.office || (actor.field && ownerId !== null && ownerId === actor.staffId)
}

export interface LeadFilter {
  mine?: boolean
  stage?: EnquiryStage
  ownerId?: string
  unassigned?: boolean
  area?: string
  pin?: string
  q?: string
  year?: string
  cursor?: { time: string; id: string }
  limit?: number
}

/**
 * A page of leads, newest first. Without admissions.leads.view_all the caller gets only their own (as with mine=1);
 * owner and unassigned filters need view_all (403 otherwise).
 */
export async function listLeads(scope: SchoolScope, actor: LeadActor, f: LeadFilter): Promise<LeadPage> {
  if (!actor.viewAll && (f.ownerId !== undefined || f.unassigned)) {
    throw new AppError('forbidden', "You don't have permission to see other people's leads.")
  }
  const own = f.mine || !actor.viewAll
  const where: SQL[] = [sql`l.anonymised_at IS NULL`]
  if (own) where.push(actor.staffId ? sql`l.owner_id = ${actor.staffId}::uuid` : sql`false`)
  if (f.ownerId !== undefined) where.push(sql`l.owner_id = ${f.ownerId}::uuid`)
  if (f.unassigned) where.push(sql`l.owner_id IS NULL`)
  if (f.stage) where.push(sql`l.stage = ${f.stage}`)
  if (f.area) where.push(sql`lower(l.area) = lower(${f.area})`)
  if (f.pin) where.push(sql`l.pin_code = ${f.pin}`)
  if (f.year) where.push(sql`l.admission_year = ${f.year}`)
  if (f.q) {
    const like = `%${likeEscape(f.q)}%`
    const digits = f.q.replace(/[^0-9]/g, '')
    where.push(sql`(l.child_name ILIKE ${like} OR l.parent_name ILIKE ${like}
      ${digits.length >= 3 ? sql`OR l.phone_e164 LIKE ${`%${digits}%`}` : sql``})`)
  }
  const filter = sql.join(where, sql` AND `)
  const limit = Math.min(Math.max(f.limit ?? LEADS_PAGE_DEFAULT, 1), LEADS_PAGE_MAX)
  const after = f.cursor ? sql`AND (l.created_at, l.id) < (${f.cursor.time}::timestamptz, ${f.cursor.id}::uuid)` : sql``
  const { rows } = await scope.tx.execute<LeadRow>(sql`
    SELECT ${LEAD_COLUMNS} ${LEAD_FROM}
     WHERE ${filter} ${after}
     ORDER BY l.created_at DESC, l.id DESC
     LIMIT ${limit + 1}`)
  const { rows: counted } = await scope.tx.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM admission_leads l WHERE ${filter}`,
  )
  const page = rows.slice(0, limit)
  const last = page[page.length - 1]
  return {
    items: await withNotes(scope, page),
    total: counted[0]?.n ?? 0,
    nextCursor: rows.length > limit && last ? encodeCursor(last.page_time, last.id) : null,
  }
}

// ── Who can hold leads ───────────────────────────────────────────────────────────────────────────────────────────────

interface StaffPerson {
  staff_id: string
  name: string
  user_id: string
  admissions_field: boolean
  roles: SchoolRole[]
  [key: string]: unknown
}

/** Active staff with an account here, with their roles and switch. */
async function staffPeople({ tx }: SchoolScope, staffId?: string): Promise<StaffPerson[]> {
  const { rows } = await tx.execute<StaffPerson>(sql`
    SELECT st.id AS staff_id, st.name, st.user_id, st.admissions_field,
           coalesce(array_agg(ur.role ORDER BY ur.role) FILTER (WHERE ur.role IS NOT NULL), '{}') AS roles
      FROM staff st
      LEFT JOIN user_roles ur ON ur.school_id = st.school_id AND ur.user_id = st.user_id
     WHERE st.user_id IS NOT NULL AND st.status <> 'left'
       ${staffId ? sql`AND st.id = ${staffId}::uuid` : sql``}
     GROUP BY st.id, st.name, st.user_id, st.admissions_field
     ORDER BY st.name, st.id`)
  return rows
}

/** For each person: may they hold leads, and do they do field visits. */
async function holdingOf(scope: SchoolScope, people: StaffPerson[]) {
  const tables = new Map<string, Awaited<ReturnType<typeof loadRolePermissions>>>()
  const tableOf = async (role: SchoolRole) => {
    if (!isMatrixRole(role)) return { modules: {}, fields: {} }
    let table = tables.get(role)
    if (!table) {
      table = await loadRolePermissions(scope, role)
      tables.set(role, table)
    }
    return table
  }
  const out = new Map<string, { field: boolean; office: boolean }>()
  for (const person of people) {
    let field = false
    let office = false
    const roles = person.roles
      .filter((r) => r !== 'parent')
      .sort((a, b) => ROLE_PRIORITY.indexOf(a) - ROLE_PRIORITY.indexOf(b))
    for (const role of roles) {
      const table = await tableOf(role)
      const p: Principal = {
        userId: person.user_id,
        role,
        scope: 'school',
        staffId: person.staff_id,
        sectionIds: [],
        childIds: [],
        modules: moduleLevelsOf(role, table.modules),
        fields: table.fields,
        admissionsField: person.admissions_field,
      }
      field ||= can(p, 'admissions.field.visit')
      office ||= can(p, 'admissions.leads.work')
    }
    out.set(person.staff_id, { field, office })
  }
  return out
}

/** GET /assignees: everyone who can own leads; `field` for those who do field visits; `fieldSwitch`, their own switch. */
export async function assignees(scope: SchoolScope): Promise<Assignee[]> {
  const people = await staffPeople(scope)
  const holding = await holdingOf(scope, people)
  return people.flatMap((p) => {
    const h = holding.get(p.staff_id)
    return h && (h.field || h.office)
      ? [{ id: p.staff_id, name: p.name, field: h.field, fieldSwitch: p.admissions_field }]
      : []
  })
}

/** Of these staff, those who do field visits (a sales executive, or the switch on with an app role). */
export async function fieldStaffIds(scope: SchoolScope, staffIds: readonly string[]): Promise<Set<string>> {
  const wanted = new Set(staffIds)
  const people = (await staffPeople(scope)).filter((p) => wanted.has(p.staff_id))
  const holding = await holdingOf(scope, people)
  return new Set(people.filter((p) => holding.get(p.staff_id)?.field).map((p) => p.staff_id))
}

/** The person (staff id) if they can own leads, else 422 not_assignable. Returns their name. */
export async function assignableName(scope: SchoolScope, staffId: string): Promise<string> {
  const [person] = await staffPeople(scope, staffId)
  const h = person ? (await holdingOf(scope, [person])).get(person.staff_id) : undefined
  if (!person || !h || !(h.field || h.office)) {
    throw new AppError(
      'not_assignable',
      "That person can't own leads: they neither do field visits nor work Admissions.",
    )
  }
  return person.name
}

// ── Writing ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Serialises writes about one family and year, so the duplicate check holds under concurrent requests. */
export async function lockFamily({ tx, schoolId }: SchoolScope, year: string, phone: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`admission_lead:${schoolId}:${year}:${phone}`}, 0))`,
  )
}

export interface Existing {
  id: string
  stage: EnquiryStage
  owner_id: string | null
  owner_name: string | null
  [key: string]: unknown
}

export async function familyLead(
  { tx }: SchoolScope,
  year: string,
  phone: string,
  except?: string,
): Promise<Existing | undefined> {
  const { rows } = await tx.execute<Existing>(sql`
    SELECT l.id, l.stage, l.owner_id, o.name AS owner_name
      FROM admission_leads l LEFT JOIN staff o ON o.school_id = l.school_id AND o.id = l.owner_id
     WHERE l.admission_year = ${year} AND l.phone_e164 = ${phone} AND l.anonymised_at IS NULL
       ${except ? sql`AND l.id <> ${except}::uuid` : sql``}
     FOR UPDATE OF l`)
  return rows[0]
}

const duplicate = (e: Existing) =>
  new AppError('duplicate_lead', 'This family already has a lead this admission year.', {
    details: { leadId: e.id, ownerName: e.owner_name },
  })

export interface NewLead {
  childName: string
  classApplying: string
  parentName: string
  phone: string
  area?: string
  pinCode?: string
  address?: string
  currentSchool?: string
  source?: LeadSource
  admissionYear?: string
  nextFollowUp?: string
  followUpTime?: string
  ownerId?: string | null
  note?: string
}

export interface CreatedLead {
  lead: ApiLead
  /** A Lost lead of the same family and year, brought back instead of adding one. */
  reopened: boolean
  before: Record<string, unknown> | null
}

/**
 * POST /leads. A field person owns what they add (source field); the office may name an owner (assign) or leave it
 * unassigned. The same family this year: a Lost lead is reopened (New, "Reopened", the new owner); any other is 409.
 */
export async function createLead(
  scope: SchoolScope,
  clock: Clock,
  actor: LeadActor,
  input: NewLead,
): Promise<CreatedLead> {
  const officeWrite = actor.office
  let ownerId: string | null
  if (officeWrite) {
    if (input.ownerId && !actor.assign) throw new AppError('forbidden', "You don't have permission to assign leads.")
    ownerId = input.ownerId ?? null
    if (ownerId) await assignableName(scope, ownerId)
  } else {
    if (input.ownerId !== undefined && input.ownerId !== actor.staffId) {
      throw new AppError('forbidden', 'A lead you add is yours.')
    }
    ownerId = actor.staffId
  }
  const source: LeadSource = officeWrite ? (input.source ?? 'walk_in') : 'field'
  const now = clock.now()
  const year = input.admissionYear ?? defaultAdmissionYear(now)
  await lockFamily(scope, year, input.phone)
  const existing = await familyLead(scope, year, input.phone)
  if (existing && existing.stage !== 'lost') throw duplicate(existing)

  let id: string
  let before: Record<string, unknown> | null = null
  if (existing) {
    id = existing.id
    before = { stage: 'lost', ownerId: existing.owner_id }
    await scope.tx.execute(sql`
      UPDATE admission_leads SET stage = 'new', reopened = true, lost_reason = NULL, owner_id = ${ownerId}::uuid,
             child_name = ${input.childName}, class_applying = ${input.classApplying}, parent_name = ${input.parentName},
             area = coalesce(${input.area ?? null}, area), pin_code = coalesce(${input.pinCode ?? null}, pin_code),
             address = coalesce(${input.address ?? null}, address),
             current_school = coalesce(${input.currentSchool ?? null}, current_school),
             next_follow_up = coalesce(${input.nextFollowUp ?? null}::date, next_follow_up),
             follow_up_time = coalesce(${input.followUpTime ?? null}, follow_up_time),
             updated_at = ${now}
       WHERE id = ${id}::uuid`)
  } else {
    // Ordered: leads list newest first by (created_at, id), and a fixed clock gives many the same created_at.
    id = orderedUuidv7(now.getTime())
    await scope.tx.execute(sql`
      INSERT INTO admission_leads (id, school_id, child_name, class_applying, parent_name, phone_e164, area, pin_code,
             address, current_school, source, stage, owner_id, created_by, admission_year, next_follow_up,
             follow_up_time, created_at, updated_at)
      VALUES (${id}::uuid, ${scope.schoolId}::uuid, ${input.childName}, ${input.classApplying}, ${input.parentName},
             ${input.phone}, ${input.area ?? null}, ${input.pinCode ?? null}, ${input.address ?? null},
             ${input.currentSchool ?? null}, ${source}, 'new', ${ownerId}::uuid, ${actor.userId}::uuid, ${year},
             ${input.nextFollowUp ?? null}::date, ${input.followUpTime ?? null}, ${now}, ${now})`)
  }
  if (input.note) await insertNote(scope, now, id, actor.userId, input.note)
  const [lead] = await leadsByIds(scope, [id])
  return { lead: lead!, reopened: existing !== undefined, before }
}

async function insertNote(scope: SchoolScope, now: Date, leadId: string, authorId: string, text: string) {
  await scope.tx.execute(sql`
    INSERT INTO admission_lead_notes (id, school_id, lead_id, author_id, body, created_at)
    VALUES (${orderedUuidv7(now.getTime())}::uuid, ${scope.schoolId}::uuid, ${leadId}::uuid, ${authorId}::uuid, ${text}, ${now})`)
}

interface LockedLead {
  id: string
  stage: EnquiryStage
  owner_id: string | null
  phone_e164: string
  admission_year: string
  lost_reason: string | null
  [key: string]: unknown
}

async function lockLead({ tx }: SchoolScope, id: string): Promise<LockedLead | undefined> {
  const { rows } = await tx.execute<LockedLead>(sql`
    SELECT id, stage, owner_id, phone_e164, admission_year, lost_reason FROM admission_leads
     WHERE id = ${id}::uuid AND anonymised_at IS NULL FOR UPDATE`)
  return rows[0]
}

export interface LeadPatch {
  childName?: string
  classApplying?: string
  parentName?: string
  phone?: string
  area?: string | null
  pinCode?: string | null
  address?: string | null
  currentSchool?: string | null
  source?: LeadSource
  stage?: EnquiryStage
  lostReason?: string | null
  admissionYear?: string
  nextFollowUp?: string | null
  followUpTime?: string | null
  admittedStudentId?: string | null
}

/** What the audit log keeps of a lead: never the family's names, phone or address, nor free text. */
export const leadAuditView = (l: ApiLead) => ({
  stage: l.stage,
  source: l.source,
  ownerId: l.ownerId,
  admissionYear: l.admissionYear,
  classApplying: l.classApplying,
  nextFollowUp: l.nextFollowUp,
  admittedOwnerId: l.admittedOwnerId,
  admittedStudentId: l.admittedStudentId,
  reopened: l.reopened,
})

/** Fields only the office changes. */
const OFFICE_ONLY = ['source', 'admissionYear', 'admittedStudentId'] as const

/** PATCH /leads/:id. Returns the lead before and after. */
export async function updateLead(
  scope: SchoolScope,
  clock: Clock,
  actor: LeadActor,
  id: string,
  patch: LeadPatch,
): Promise<{ before: ApiLead; after: ApiLead }> {
  const locked = await lockLead(scope, id)
  if (!locked || !mayTouch(actor, locked.owner_id)) throw new AppError('not_found', 'No such lead.')
  const [before] = await leadsByIds(scope, [id])
  if (!actor.office) {
    if (OFFICE_ONLY.some((k) => patch[k] !== undefined)) {
      throw new AppError('forbidden', 'Only the school office can change that.')
    }
    if (patch.stage !== undefined && patch.stage !== locked.stage && !fieldMayMove(locked.stage, patch.stage)) {
      throw new AppError('forbidden', 'From the field a lead can only become Contacted or Lost.')
    }
  }
  const stage = patch.stage ?? locked.stage
  const lostReason = patch.lostReason !== undefined ? patch.lostReason : stage === 'lost' ? locked.lost_reason : null
  if (stage === 'lost' && !lostReason) throw new AppError('bad_request', 'Say why the lead was lost.')
  if (stage !== 'lost' && patch.lostReason) throw new AppError('bad_request', 'Only a Lost lead has a reason.')

  const phone = patch.phone ?? locked.phone_e164
  const year = patch.admissionYear ?? locked.admission_year
  if (phone !== locked.phone_e164 || year !== locked.admission_year) {
    await lockFamily(scope, year, phone)
    const other = await familyLead(scope, year, phone, id)
    if (other) throw duplicate(other)
  }
  if (patch.admittedStudentId) {
    const { rows } = await scope.tx.execute(sql`SELECT 1 FROM students WHERE id = ${patch.admittedStudentId}::uuid`)
    if (!rows.length) throw new AppError('not_found', 'No such student.')
  }

  const sets: SQL[] = []
  const set = (column: string, value: unknown, cast = '') =>
    sets.push(sql`${sql.identifier(column)} = ${value}${sql.raw(cast)}`)
  if (patch.childName !== undefined) set('child_name', patch.childName)
  if (patch.classApplying !== undefined) set('class_applying', patch.classApplying)
  if (patch.parentName !== undefined) set('parent_name', patch.parentName)
  if (patch.phone !== undefined) set('phone_e164', patch.phone)
  if (patch.area !== undefined) set('area', patch.area || null)
  if (patch.pinCode !== undefined) set('pin_code', patch.pinCode)
  if (patch.address !== undefined) set('address', patch.address || null)
  if (patch.currentSchool !== undefined) set('current_school', patch.currentSchool || null)
  if (patch.source !== undefined) set('source', patch.source)
  if (patch.admissionYear !== undefined) set('admission_year', patch.admissionYear)
  if (patch.nextFollowUp !== undefined) set('next_follow_up', patch.nextFollowUp, '::date')
  if (patch.followUpTime !== undefined) set('follow_up_time', patch.followUpTime)
  if (patch.admittedStudentId !== undefined) set('admitted_student_id', patch.admittedStudentId, '::uuid')
  set('stage', stage)
  set('lost_reason', lostReason)
  // The credit: fixed to the owner when the lead becomes Admitted, gone when it stops being Admitted.
  if (stage === 'admitted' && locked.stage !== 'admitted') sets.push(sql`admitted_owner_id = owner_id`)
  if (stage !== 'admitted') sets.push(sql`admitted_owner_id = NULL`)
  set('updated_at', clock.now())
  await scope.tx.execute(sql`UPDATE admission_leads SET ${sql.join(sets, sql`, `)} WHERE id = ${id}::uuid`)
  const [after] = await leadsByIds(scope, [id])
  return { before: before!, after: after! }
}

/** POST /leads/:id/notes */
export async function addNote(
  scope: SchoolScope,
  clock: Clock,
  actor: LeadActor,
  id: string,
  text: string,
): Promise<ApiLead> {
  const locked = await lockLead(scope, id)
  if (!locked || !mayTouch(actor, locked.owner_id)) throw new AppError('not_found', 'No such lead.')
  const now = clock.now()
  await insertNote(scope, now, id, actor.userId, text)
  await scope.tx.execute(sql`UPDATE admission_leads SET updated_at = ${now} WHERE id = ${id}::uuid`)
  const [lead] = await leadsByIds(scope, [id])
  return lead!
}

/**
 * POST /leads/assign: every lead to `ownerId` (null: unassigned). All or nothing: an unknown lead is 404, an Admitted
 * one whose owner would change is 409 admitted_locked. Returns each lead before and after (unchanged
 * ones too: see ownerChanges).
 */
export async function assignLeads(
  scope: SchoolScope,
  clock: Clock,
  leadIds: readonly string[],
  ownerId: string | null,
): Promise<{ before: ApiLead; after: ApiLead }[]> {
  if (ownerId) await assignableName(scope, ownerId)
  const { rows } = await scope.tx.execute<{ id: string; stage: EnquiryStage; owner_id: string | null }>(sql`
    SELECT id, stage, owner_id FROM admission_leads
     WHERE id = ANY(${uuidArray(leadIds)}) AND anonymised_at IS NULL
     ORDER BY id FOR UPDATE`)
  if (rows.length !== leadIds.length) throw new AppError('not_found', 'No such lead.')
  const locked = rows.filter((r) => r.stage === 'admitted' && r.owner_id !== ownerId)
  if (locked.length) {
    throw new AppError('admitted_locked', "An Admitted lead's owner can't change: the admission is theirs.", {
      details: { leadIds: locked.map((r) => r.id) },
    })
  }
  const before = await leadsByIds(scope, leadIds)
  await scope.tx.execute(sql`
    UPDATE admission_leads SET owner_id = ${ownerId}::uuid, updated_at = ${clock.now()}
     WHERE id = ANY(${uuidArray(leadIds)}) AND owner_id IS DISTINCT FROM ${ownerId}::uuid`)
  const after = await leadsByIds(scope, leadIds)
  return before.map((b, i) => ({ before: b, after: after[i]! }))
}

/** Of assignLeads' pairs, those whose owner actually changed. */
export function ownerChanges(pairs: { before: ApiLead; after: ApiLead }[]): { before: ApiLead; after: ApiLead }[] {
  return pairs.filter(({ before, after }) => before.ownerId !== after.ownerId)
}

/**
 * PUT /staff/:id/field: the "Admissions visits" switch. Off stamps when; the person's open leads (not Admitted, not
 * Lost) go back to Unassigned unless they can still hold leads another way (a sales executive, or office Admissions);
 * `unassignedIds` names them, for each lead's own audit. On is refused (422 not_app_user) for someone who can't use the
 * app: no account here, or only desk roles (admin, accountant, front office, counsellor).
 */
export async function setStaffField(
  scope: SchoolScope,
  clock: Clock,
  staffId: string,
  on: boolean,
): Promise<{ before: { on: boolean }; on: boolean; offAt: string | null; unassignedIds: string[] }> {
  const { rows } = await scope.tx.execute<{ admissions_field: boolean; admissions_field_off_at: Date | string | null }>(
    sql`SELECT admissions_field, admissions_field_off_at FROM staff WHERE id = ${staffId}::uuid FOR UPDATE`,
  )
  const row = rows[0]
  if (!row) throw new AppError('not_found', 'No such staff member.')
  const now = clock.now()
  if (on === row.admissions_field) {
    const offAt = row.admissions_field_off_at ? iso(row.admissions_field_off_at) : null
    return { before: { on }, on, offAt: on ? null : offAt, unassignedIds: [] }
  }
  if (on) {
    const [person] = await staffPeople(scope, staffId)
    if (!person || appRolesOf(person.roles.filter((r) => r !== 'parent')).length === 0) {
      throw new AppError(
        'not_app_user',
        "Admissions visits are done in the ZoCampus app, and this person can't use it: give them a teaching, " +
          'staff or sales role first.',
      )
    }
  }
  await scope.tx.execute(sql`
    UPDATE staff SET admissions_field = ${on}, admissions_field_off_at = ${on ? null : now}
     WHERE id = ${staffId}::uuid`)
  let unassignedIds: string[] = []
  if (!on) {
    const [person] = await staffPeople(scope, staffId)
    const h = person ? (await holdingOf(scope, [person])).get(staffId) : undefined
    if (!h || !(h.field || h.office)) {
      const { rows: moved } = await scope.tx.execute<{ id: string }>(sql`
        UPDATE admission_leads SET owner_id = NULL, updated_at = ${now}
         WHERE owner_id = ${staffId}::uuid AND stage NOT IN ('admitted', 'lost') AND anonymised_at IS NULL
        RETURNING id`)
      unassignedIds = moved.map((m) => m.id).sort()
    }
  }
  return { before: { on: row.admissions_field }, on, offAt: on ? null : now.toISOString(), unassignedIds }
}
