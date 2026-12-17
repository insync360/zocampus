// Undoing a committed import (Prompt 10; PRD CORE-4): deletes what the commit created, but only while nothing depends
// on it.
//
// What "depends on the batch" means. A batch created records (import_records: students, guardians, the links between
// them, enrolments; or staff). The batch can be undone only while all of these hold:
//
//   1. Nothing refers to them. Every foreign key in the database that points at a table the batch wrote (found from
//      the catalogue, so tables added by later modules — attendance, fees, marks — are covered without changing this
//      code) is checked for rows referring to one of the batch's records, other than the rows the batch created itself.
//      So: an office note, a health record or a document added for an imported student; the student moved to another
//      section (a new enrolment); a guardian from this batch linked to a student from elsewhere (a later import, say);
//      an imported teacher made class teacher, sent a sign-in invite, or given a document; anything a later module
//      records against them (attendance, fee entries, marks).
//   2. Nothing was changed. A record edited after the commit (updated_at later than the batch's committed_at) would
//      lose that edit, so it blocks too: a corrected name, a new roll number, a staff member who accepted an invite.
//   3. The batch is committed (not already undone).
//
// The check runs inside the undo's transaction after the batch's records are locked (FOR UPDATE), so nothing can start
// referring to them or change them between the check and the delete; and the foreign keys stay the last guard: a
// reference the check didn't foresee makes the delete fail (23503) and the whole undo roll back.
import { sql, type SQL } from 'drizzle-orm'
import type { SchoolScope } from '../db/school-scope'
import { parentAccountsOnlyThrough } from '../auth/users'
import { createdRecords } from './batches'

/** Tables a commit may create rows in, with the reason their being edited blocks an undo. */
const EDIT_REASONS: Record<string, (n: number) => string> = {
  students: (n) => `${n} ${n === 1 ? 'student has' : 'students have'} been changed since the import.`,
  guardians: (n) =>
    `${n} ${n === 1 ? 'parent’s details have' : 'parents’ details have'} been changed since the import.`,
  enrolments: (n) =>
    `${n} ${n === 1 ? 'student’s class or roll number has' : 'students’ class or roll number have'} changed since the import.`,
  staff: (n) => `${n} staff ${n === 1 ? 'record has' : 'records have'} been changed since the import.`,
  past_marks: (n) => `${n} of last year’s ${n === 1 ? 'marks has' : 'marks have'} been changed since the import.`,
}

/** Why a reference blocks an undo, by "<referring table>.<column>"; anything else gets the general wording. */
const REFERENCE_REASONS: Record<string, (n: number) => string> = {
  'enrolments.student_id': (n) => `${n} ${n === 1 ? 'student has' : 'students have'} moved section since the import.`,
  'student_notes.student_id': (n) =>
    `${n} office ${n === 1 ? 'note has' : 'notes have'} been added for these students.`,
  'student_health.student_id': (n) =>
    `${n} health ${n === 1 ? 'record has' : 'records have'} been added for these students.`,
  'student_documents.student_id': (n) =>
    `${n} ${n === 1 ? 'document has' : 'documents have'} been added for these students.`,
  'student_guardians.student_id': (n) =>
    `${n} more ${n === 1 ? 'parent has' : 'parents have'} been linked to these students.`,
  'student_guardians.guardian_id': (n) =>
    `${n} ${n === 1 ? 'parent' : 'parents'} from this import ${n === 1 ? 'is' : 'are'} also linked to other students.`,
  'sections.class_teacher_id': (n) =>
    `${n} ${n === 1 ? 'section has' : 'sections have'} a class teacher from this import.`,
  'staff.reporting_to_id': (n) =>
    `${n} staff ${n === 1 ? 'member reports' : 'members report'} to someone from this import.`,
  'staff_documents.staff_id': (n) => `${n} ${n === 1 ? 'document has' : 'documents have'} been added for these staff.`,
  'staff_invites.staff_id': (n) => `${n} sign-in ${n === 1 ? 'invite has' : 'invites have'} been sent to these staff.`,
  // Fees (Prompt 16).
  'fee_accounts.student_id': (n) =>
    `${n} ${n === 1 ? 'student has a fee account' : 'students have fee accounts'} now; fee records are never deleted.`,
  'student_routes.student_id': (n) =>
    `${n} ${n === 1 ? 'student has been put on a bus route' : 'students have been put on bus routes'}.`,
  // Exams (Prompt 25).
  'marks.student_id': (n) => `${n} exam ${n === 1 ? 'mark has' : 'marks have'} been entered for these students.`,
  'past_marks.student_id': (n) =>
    `${n} of last year’s ${n === 1 ? 'marks has' : 'marks have'} been imported for these students.`,
}

export interface BatchRecords {
  /** entity table → ids the batch created there. */
  ids: Map<string, string[]>
  /** Links without an id of their own: student_guardians as (student, guardian). */
  links: { studentId: string; guardianId: string }[]
}

/**
 * The tables a commit may write: what this build's commits write. A later kind adds its tables here. ledger_entries
 * (opening balances, Prompt 16) is append-only: its undo writes reversals (src/imports/opening-balances.ts) and never
 * comes through deleteRecords, which refuses it.
 */
export const UNDOABLE_TABLES = [
  'students',
  'guardians',
  'student_guardians',
  'enrolments',
  'staff',
  'ledger_entries',
  // Last year's marks (Prompt 25).
  'past_marks',
  // Day-one boarders (Hostel Task 8): its undo is src/imports/boarders.ts (the stays are deleted there, not here).
  'hostel_allotments',
] as const

/** Tables whose rows an undo never deletes. */
const APPEND_ONLY = new Set(['ledger_entries'])

export async function batchRecords(scope: SchoolScope, batchId: string): Promise<BatchRecords> {
  const ids = new Map<string, string[]>()
  const links: BatchRecords['links'] = []
  for (const r of await createdRecords(scope, batchId)) {
    // Table names go into SQL as identifiers: only ever one this build writes.
    if (!(UNDOABLE_TABLES as readonly string[]).includes(r.table))
      throw new Error(`import_records names an unknown table: ${r.table}`)
    if (r.table === 'student_guardians') links.push({ studentId: r.id, guardianId: r.relatedId! })
    else ids.set(r.table, [...(ids.get(r.table) ?? []), r.id])
  }
  return { ids, links }
}

const uuids = (ids: readonly string[]): SQL => sql`${sql.param([...ids])}::uuid[]`
const ident = (name: string) => sql.identifier(name)

/** Locks the batch's records against changes until the transaction ends (the undo's check-then-delete). */
export async function lockRecords({ tx }: SchoolScope, records: BatchRecords): Promise<void> {
  for (const [table, ids] of records.ids) {
    await tx.execute(sql`SELECT 1 FROM ${ident(table)} WHERE id = ANY(${uuids(ids)}) FOR UPDATE`)
  }
  // The links too: an edit to a link's relation either shows up in the check or waits for the undo.
  if (records.links.length) {
    await tx.execute(
      sql`SELECT 1 FROM student_guardians r
           JOIN unnest(${uuids(records.links.map((l) => l.studentId))}, ${uuids(records.links.map((l) => l.guardianId))})
                AS mine(student_id, guardian_id) ON mine.student_id = r.student_id AND mine.guardian_id = r.guardian_id
           FOR UPDATE OF r`,
    )
  }
}

interface ForeignKey {
  schema: string
  table: string
  column: string
  target: string
  hasId: boolean
  readable: boolean
}

/**
 * Every foreign key pointing at the id of one of these tables (in the tables' own schema): the referring table and
 * column, whether it has an id column of its own, and whether this role may read it.
 */
async function foreignKeysInto({ tx }: SchoolScope, targets: readonly string[]): Promise<ForeignKey[]> {
  const { rows } = await tx.execute<{
    schema: string
    table: string
    column: string
    target: string
    has_id: boolean
    readable: boolean
  }>(sql`
    SELECT ns.nspname AS schema, src.relname AS table, tgt.relname AS target, a.attname AS column,
           EXISTS (SELECT 1 FROM pg_attribute i WHERE i.attrelid = con.conrelid AND i.attname = 'id' AND NOT i.attisdropped)
             AS has_id,
           has_table_privilege(con.conrelid, 'SELECT') AS readable
      FROM pg_constraint con
      JOIN pg_class src ON src.oid = con.conrelid
      JOIN pg_namespace ns ON ns.oid = src.relnamespace
      JOIN pg_class tgt ON tgt.oid = con.confrelid
      JOIN LATERAL unnest(con.conkey, con.confkey) AS k(src_att, tgt_att) ON true
      JOIN pg_attribute ta ON ta.attrelid = con.confrelid AND ta.attnum = k.tgt_att AND ta.attname = 'id'
      JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.src_att
     WHERE con.contype = 'f'
       AND con.confrelid = ANY(ARRAY(SELECT to_regclass(t)::oid FROM unnest(${sql.param([...targets])}::text[]) AS t))
     ORDER BY 2, 4`)
  return rows.map((r) => ({
    schema: r.schema,
    table: r.table,
    column: r.column,
    target: r.target,
    hasId: r.has_id,
    readable: r.readable,
  }))
}

/**
 * Why the batch can't be undone (empty when it can): records edited since the commit, and rows elsewhere referring to
 * the batch's records. "Since the commit" compares with the batch's committed_at in SQL: the database's clock, to the
 * microsecond (a JavaScript Date would round it to the millisecond and make every record look edited).
 */
export async function undoBlockers(scope: SchoolScope, batchId: string, records: BatchRecords): Promise<string[]> {
  const { tx } = scope
  const reasons: string[] = []
  // A fixed order (students, guardians, enrolments, staff, then any later kind's), so the reasons read the same each time.
  const known = Object.keys(EDIT_REASONS)
  const tables = [...records.ids.keys()].sort(
    (a, b) => (known.indexOf(a) + 1 || 99) - (known.indexOf(b) + 1 || 99) || a.localeCompare(b),
  )

  for (const table of tables) {
    const { rows } = await tx.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM ${ident(table)}
           WHERE id = ANY(${uuids(records.ids.get(table)!)})
             AND updated_at > (SELECT committed_at FROM import_batches WHERE id = ${batchId})`,
    )
    const n = rows[0]?.n ?? 0
    if (n)
      reasons.push(
        (EDIT_REASONS[table] ?? ((k: number) => `${k} records in ${table} have been changed since the import.`))(n),
      )
  }

  // Links (no id of their own) edited after the commit: relation or primary flag.
  if (records.links.length) {
    const { rows } = await tx.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM student_guardians r
           JOIN unnest(${uuids(records.links.map((l) => l.studentId))}, ${uuids(records.links.map((l) => l.guardianId))})
                AS mine(student_id, guardian_id) ON mine.student_id = r.student_id AND mine.guardian_id = r.guardian_id
           WHERE r.updated_at > (SELECT committed_at FROM import_batches WHERE id = ${batchId})`,
    )
    const n = rows[0]?.n ?? 0
    if (n)
      reasons.push(
        `${n} ${n === 1 ? 'parent’s relation has' : 'parents’ relations have'} been changed since the import.`,
      )
  }

  // Parents who signed in through a guardian from this batch (no foreign key: sign-in links by phone).
  const parents = await parentAccountsOnlyThrough(scope, records.ids.get('guardians') ?? [])
  if (parents) {
    reasons.push(
      `${parents} ${parents === 1 ? 'parent has' : 'parents have'} signed in to ZoCampus with a number from this import.`,
    )
  }

  for (const fk of await foreignKeysInto(scope, tables)) {
    const ids = records.ids.get(fk.target)
    if (!ids?.length) continue
    if (!fk.readable) {
      reasons.push(`ZoCampus can’t check ${fk.table} for records from this import.`)
      continue
    }
    // The batch's own rows in the referring table don't count.
    const own = records.ids.get(fk.table)
    let notOwn: SQL = sql`true`
    if (fk.table === 'student_guardians') {
      notOwn = records.links.length
        ? sql`NOT EXISTS (SELECT 1 FROM unnest(${uuids(records.links.map((l) => l.studentId))}, ${uuids(records.links.map((l) => l.guardianId))})
                            AS mine(student_id, guardian_id)
                           WHERE mine.student_id = r.student_id AND mine.guardian_id = r.guardian_id)`
        : sql`true`
    } else if (fk.hasId && own?.length) {
      notOwn = sql`NOT (r.id = ANY(${uuids(own)}))`
    }
    const { rows } = await tx.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM ${ident(fk.schema)}.${ident(fk.table)} r
           WHERE r.${ident(fk.column)} = ANY(${uuids(ids)}) AND ${notOwn}`,
    )
    const n = rows[0]?.n ?? 0
    if (!n) continue
    const reason = REFERENCE_REASONS[`${fk.table}.${fk.column}`]
    reasons.push(
      reason
        ? reason(n)
        : `${n} ${n === 1 ? 'record' : 'records'} in ${fk.table} refer to ${fk.target} from this import.`,
    )
  }
  return reasons
}

/** Deletes what the batch created, children first. Returns the rows deleted per table. */
export async function deleteRecords({ tx }: SchoolScope, records: BatchRecords): Promise<Record<string, number>> {
  for (const table of records.ids.keys()) {
    if (APPEND_ONLY.has(table)) throw new Error(`an import undo tried to delete from the append-only ${table}`)
  }
  const deleted: Record<string, number> = {}
  if (records.links.length) {
    const result = await tx.execute(
      sql`DELETE FROM student_guardians r
           USING unnest(${uuids(records.links.map((l) => l.studentId))}, ${uuids(records.links.map((l) => l.guardianId))})
                 AS mine(student_id, guardian_id)
           WHERE r.student_id = mine.student_id AND r.guardian_id = mine.guardian_id`,
    )
    deleted.student_guardians = result.rowCount ?? 0
  }
  // Enrolments before students; students before... nothing else of the batch refers to guardians or staff once the
  // links are gone. Tables a later kind adds go after these, in the order its commit wrote them, reversed.
  const order = ['enrolments', 'students', 'guardians', 'staff']
  const tables = [
    ...order.filter((t) => records.ids.has(t)),
    ...[...records.ids.keys()].filter((t) => !order.includes(t)).reverse(),
  ]
  for (const table of tables) {
    const result = await tx.execute(sql`DELETE FROM ${ident(table)} WHERE id = ANY(${uuids(records.ids.get(table)!)})`)
    deleted[table] = result.rowCount ?? 0
  }
  return deleted
}
