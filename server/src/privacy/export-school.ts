// The whole-school export (Prompt 35; PRD CMP-3: "a full school export downloads and opens"): every row the school
// has, one CSV per table, and every file it has in the store. For the school's own leaders (Settings → Privacy) and for
// the platform when a school is offboarded (the school gets its data before anything is deleted).
//
// The tables are found from the catalogue (every table with a school_id column), so a table added later is exported
// without anyone remembering to add it; what is LEFT OUT is listed here, with the reason:
//   - sign-in and transport plumbing that is not the school's data: sessions, one-time codes, idempotency keys, push
//     subscriptions, spend holds;
//   - the platform's own records about the school: its invoices and drafts, usage counts, the platform audit, the
//     offboarding record, which platform notices name it, and the team's internal notes on its support tickets;
//   - earlier exports themselves;
//   - in any table, a column that holds a secret or a hash of one (a gateway's sealed keys, an invite's token hash, a
//     sealed bank account number): useless outside this system, and dangerous in a file.
// Both callers pass an explicit school id, and every query filters on it: as app_user row-level security says the
// same thing again; as platform_app (which reads every school) the filter is the only limit, so it is never optional.
import { sql } from 'drizzle-orm'
import { csvRow } from '@shared/fee-reports'
import type { Transaction } from '../db/pool'
import { isUuid } from '../lib/uuid'
import { schoolPrefix, type FileStore } from '../storage/files'
import type { PartedZip } from './zip'

const BOM = '﻿'

/** Tables with a school_id that are not the school's data to take away (see the header). */
export const SCHOOL_EXPORT_SKIPPED = new Set([
  'sessions',
  'otp_challenges',
  'idempotency_keys',
  'push_subscriptions',
  'push_devices',
  'messaging_spend_holds',
  'billing_invoices',
  'billing_invoice_drafts',
  'usage_daily',
  'platform_audit',
  'school_offboardings',
  'privacy_exports',
  // Prompt 33: the support view's own sign-in rows (code and token hashes), and which platform notices name the school.
  'support_sessions',
  'platform_notice_schools',
])

/**
 * Rows a school's export never carries, whoever builds it: the platform team's internal notes on a ticket. The school's
 * own connection can't read them at all (a RESTRICTIVE policy, migration 0031); the platform's can, so the filter is
 * written into the query.
 */
export const SCHOOL_EXPORT_ROW_FILTER: Readonly<Record<string, string>> = {
  support_ticket_messages: 'NOT internal',
}

/** Columns never written to a file: secrets, and hashes of secrets. */
export function isSecretColumn(column: string): boolean {
  return (
    /(^|_)(hash|sealed|secret|token|password|fingerprint)($|_)/.test(column) ||
    column === 'p256dh' ||
    column === 'auth' ||
    column === 'key_id'
  )
}

const ROWS_PER_FETCH = 2_000
/** A table is cut into files of this many rows, so no single CSV has to be held in memory whole. */
const ROWS_PER_FILE = 50_000
/** A stored file larger than this is listed in files.csv but not copied in. */
const MAX_FILE_BYTES = 64 * 1024 * 1024

export interface SchoolExportInput {
  schoolId: string
  /** One short transaction per call: withSchool (the school's leaders) or withPlatform (offboarding). */
  run: <T>(fn: (tx: Transaction) => Promise<T>) => Promise<T>
  files: FileStore
  zip: PartedZip
  now: Date
}

const ident = (name: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`school export: unexpected identifier ${name}`)
  return `"${name}"`
}

const README = (
  generatedAt: string,
  skipped: readonly string[],
  withheld: readonly { table: string; columns: string[] }[],
) => `ZoCampus: school data export
Prepared: ${generatedAt}

data/      one .csv file per table (a large table is cut into numbered files). The first line names the columns.
           Text that a spreadsheet could read as a formula (it starts with = + - or @, for example a phone number
           written +91...) has an apostrophe (') in front, so it stays text. Columns ending in _paise are amounts in
           paise (100 paise = 1 rupee). Times are in UTC. Lists and structured values are written as JSON.
files/     every file the school has stored (documents, attachments, receipts, import sheets), under its storage path.
files.csv  the list of those files with their sizes.

Not included: sign-in sessions and codes, secrets (payment gateway keys, invitation tokens, full bank account
numbers are stored sealed and are left out), and the platform's own records (its invoices to the school and usage
counts).${skipped.length ? `\nTables left out: ${skipped.join(', ')}.` : ''}${
  withheld.length
    ? `\nColumns left out because whoever prepared this export may not read them: ${withheld
        .map((t) => `${t.table} (${t.columns.join(', ')})`)
        .join('; ')}.`
    : ''
}

This archive contains personal data of students, parents and staff. Keep it safe.
`

/** Builds the archive. Returns the row count per table and the number of files copied. */
export async function buildSchoolExport(input: SchoolExportInput): Promise<Record<string, number>> {
  const { schoolId, run, files, zip, now } = input
  if (!isUuid(schoolId)) throw new Error('school export: a school id is required')
  const contents: Record<string, number> = {}

  // Every table that carries a school_id, with the columns this role may read, in order. A table the role can't read
  // at all is not skipped quietly: unless it is on the list above, the export stops, because a "full" export with a
  // table missing is worse than none. A column the role can't read (the platform never sees a gateway's raw payloads
  // or sealed keys) is left out and named in the README.
  const tables = await run(async (tx) => {
    const { rows } = await tx.execute<{
      table_name: string
      columns: string[] | null
      unreadable: string[] | null
    }>(sql`
      SELECT c.relname AS table_name,
             array_agg(a.attname::text ORDER BY a.attnum)
               FILTER (WHERE has_column_privilege(c.oid, a.attnum, 'SELECT')) AS columns,
             array_agg(a.attname::text ORDER BY a.attnum)
               FILTER (WHERE NOT has_column_privilege(c.oid, a.attnum, 'SELECT')) AS unreadable
        FROM pg_class c
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
       WHERE c.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = current_schema())
         AND c.relkind IN ('r', 'p')
         AND EXISTS (SELECT 1 FROM pg_attribute s
                      WHERE s.attrelid = c.oid AND s.attname = 'school_id' AND s.attnum > 0 AND NOT s.attisdropped)
       GROUP BY c.relname ORDER BY c.relname`)
    return rows.map((r) => ({ table_name: r.table_name, columns: r.columns ?? [], unreadable: r.unreadable ?? [] }))
  })
  const exported = tables.filter((t) => !SCHOOL_EXPORT_SKIPPED.has(t.table_name))
  const closed = exported.filter((t) => !t.columns.includes('school_id'))
  if (closed.length) throw new Error(`school export: no read access to ${closed.map((t) => t.table_name).join(', ')}`)
  const withheld = exported
    .map((t) => ({ table: t.table_name, columns: t.unreadable.filter((c) => !isSecretColumn(c)) }))
    .filter((t) => t.columns.length)
  await zip.add(
    'README.txt',
    README(
      now.toISOString(),
      tables.filter((t) => SCHOOL_EXPORT_SKIPPED.has(t.table_name)).map((t) => t.table_name),
      withheld,
    ),
  )

  // The school's own row: its profile, never the platform's columns about it.
  const school = await run(async (tx) => {
    const { rows } = await tx.execute<Record<string, unknown>>(sql`
      SELECT name, subdomain, board, address, city, state, gstin, settings::text AS settings
        FROM schools WHERE id = ${schoolId}::uuid`)
    return rows
  })
  const schoolColumns = ['name', 'subdomain', 'board', 'address', 'city', 'state', 'gstin', 'settings']
  await zip.add(
    'data/school.csv',
    BOM +
      csvRow(schoolColumns) +
      school.map((r) => csvRow(schoolColumns.map((c) => (r[c] as string | null) ?? null))).join(''),
  )
  contents.school = school.length

  for (const table of exported) {
    const columns = table.columns.filter((c) => !isSecretColumn(c))
    const list = columns.map((c) => `${ident(c)}::text AS ${ident(c)}`).join(', ')
    const header = BOM + csvRow(columns)
    let total = 0
    // One read-only transaction per table, through a cursor: a steady view of the table, a page at a time.
    await run(async (tx) => {
      await tx.execute(
        sql.raw(
          `DECLARE school_export NO SCROLL CURSOR FOR SELECT ${list} FROM ${ident(table.table_name)} ` +
            `WHERE school_id = '${schoolId}'::uuid` +
            (SCHOOL_EXPORT_ROW_FILTER[table.table_name] ? ` AND ${SCHOOL_EXPORT_ROW_FILTER[table.table_name]}` : ''),
        ),
      )
      let chunk: string[] = []
      let part = 0
      const flush = async (last: boolean) => {
        if (!chunk.length && !(last && part === 0)) return
        part++
        const name =
          last && part === 1
            ? `data/${table.table_name}.csv`
            : `data/${table.table_name}-${String(part).padStart(4, '0')}.csv`
        await zip.add(name, header + chunk.join(''))
        chunk = []
      }
      for (;;) {
        const { rows } = await tx.execute<Record<string, string | null>>(
          sql.raw(`FETCH FORWARD ${ROWS_PER_FETCH} FROM school_export`),
        )
        for (const row of rows) chunk.push(csvRow(columns.map((c) => row[c] ?? null)))
        total += rows.length
        if (rows.length < ROWS_PER_FETCH) break
        if (chunk.length >= ROWS_PER_FILE) await flush(false)
      }
      await flush(true)
      await tx.execute(sql.raw('CLOSE school_export'))
    })
    contents[table.table_name] = total
  }

  // Every stored file, except earlier exports (this one would otherwise contain the last).
  const listing: string[] = [BOM + csvRow(['path', 'size_bytes', 'included'])]
  const prefix = schoolPrefix(schoolId)
  let copied = 0
  for await (const object of files.list(prefix)) {
    const rest = object.key.slice(prefix.length)
    if (rest.startsWith('exports/')) continue
    let included = false
    if (object.sizeBytes <= MAX_FILE_BYTES) {
      const bytes = await files.getBytes(object.key, MAX_FILE_BYTES).catch(() => null)
      if (bytes) {
        await zip.add(`files/${rest}`, bytes)
        included = true
        copied++
      }
    }
    listing.push(csvRow([rest, object.sizeBytes, included ? 'yes' : 'no']))
  }
  await zip.add('files.csv', listing.join(''))
  contents.files = copied
  return contents
}
