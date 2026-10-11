// A person's statutory identifiers (Prompt 30): PAN, UAN and ESI insured-person number. Kept with the care of a salary
// account number (src/payroll/bank.ts): each value is sealed by the application before it reaches the database
// (encryptSecret: AES-256-GCM under a key derived from AUTH_SECRET, 'v1:<key id>:...'; AUTH_SECRET_PREVIOUS keeps old
// ones readable through a rotation). This file is the only place a sealed column is written or opened:
//
//   - what is sealed is { s: <school id>, p: <staff id>, f: <field>, v: <value> }, and opening checks all three, so a
//     sealed value copied onto another school's, another person's or another field's column opens for nobody;
//   - a value is opened for exactly two things: "show" for one field of one person, and the statutory files of a
//     locked run; the routes audit both before anything leaves;
//   - everything else (the list, the month's figures, the audit log) carries the last four characters only;
//   - beside each sealed value is a keyed hash of it within the school, with a unique index: the same PAN, UAN or
//     insured-person number can't be put on two people (a file would otherwise carry one member twice), and telling
//     so opens nothing.
import { sql } from 'drizzle-orm'
import {
  IDENTIFIER_FIELDS,
  IDENTIFIER_FORMAT,
  IDENTIFIER_LABEL,
  type ApiStaffIdentifiers,
  type IdentifierField,
  type IdentifiersBody,
} from '@shared/statutory'
import { decryptSecret, encryptSecret, type AuthSecrets } from '../auth/crypto'
import type { SchoolScope } from '../db/school-scope'
import { HR_STAFF_COLUMNS, toHrStaff, type HrActor, type HrStaffRow } from '../hr/common'
import { istDateOf } from '../lib/clock'
import { AppError, pgCodeOf } from '../lib/errors'

const COLUMN: Record<IdentifierField, 'pan' | 'uan' | 'esi_ip'> = { pan: 'pan', uan: 'uan', esiIp: 'esi_ip' }

export const sealIdentifier = (
  secrets: AuthSecrets,
  schoolId: string,
  staffId: string,
  field: IdentifierField,
  value: string,
) => encryptSecret(secrets, JSON.stringify({ s: schoolId, p: staffId, f: field, v: value }))

/** A keyed hash of the value within the school: the same value on another person gives the same hash. */
export const identifierFingerprint = (secrets: AuthSecrets, schoolId: string, field: IdentifierField, value: string) =>
  secrets.subjectHash(`statutory-id:${schoolId}:${field}:${value}`)

const UNREADABLE = 'The statutory identifiers can’t be read right now.'

/** The value, or an error when it can't be read (a rotated key that isn't loaded, or a value moved). */
export function openIdentifier(
  secrets: AuthSecrets,
  schoolId: string,
  staffId: string,
  field: IdentifierField,
  sealed: string,
): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(decryptSecret(secrets, sealed))
  } catch {
    throw new AppError('service_unavailable', UNREADABLE)
  }
  const { s, p, f, v } = (parsed ?? {}) as { s?: unknown; p?: unknown; f?: unknown; v?: unknown }
  if (s !== schoolId || p !== staffId || f !== field || typeof v !== 'string' || !IDENTIFIER_FORMAT[field].test(v)) {
    throw new AppError('service_unavailable', UNREADABLE)
  }
  return v
}

interface IdRow extends Record<string, unknown> {
  pan_sealed: string | null
  pan_last4: string | null
  uan_sealed: string | null
  uan_last4: string | null
  esi_ip_sealed: string | null
  esi_ip_last4: string | null
  ids_updated_by_name: string | null
  ids_updated_at: Date | string | null
}

const toApi = (r: HrStaffRow & IdRow): ApiStaffIdentifiers => ({
  staff: toHrStaff(r),
  panLast4: r.pan_last4,
  uanLast4: r.uan_last4,
  esiIpLast4: r.esi_ip_last4,
  updatedOn: r.ids_updated_at ? istDateOf(new Date(r.ids_updated_at)) : null,
  updatedByName: r.ids_updated_by_name,
})

const SELECT_IDS = sql`
  SELECT ${HR_STAFF_COLUMNS}, i.pan_sealed, i.pan_last4, i.uan_sealed, i.uan_last4, i.esi_ip_sealed, i.esi_ip_last4,
         i.updated_by_name AS ids_updated_by_name, i.updated_at AS ids_updated_at
    FROM staff st LEFT JOIN staff_statutory_ids i ON i.school_id = st.school_id AND i.staff_id = st.id`

/** Everyone on the staff now and what is on file for each, masked. Never a value. */
export async function listIdentifiers({ tx }: SchoolScope): Promise<ApiStaffIdentifiers[]> {
  const { rows } = await tx.execute<HrStaffRow & IdRow>(
    sql`${SELECT_IDS} WHERE st.status <> 'left' ORDER BY st.name, st.id LIMIT 5000`,
  )
  return rows.map(toApi)
}

/**
 * Sets, replaces or removes a person's identifiers (a field left out stays as it is). A value already on file for
 * someone else in the school is refused (409 `identifier_taken`), without saying whose.
 */
export async function saveIdentifiers(
  scope: SchoolScope,
  secrets: AuthSecrets,
  staffId: string,
  body: IdentifiersBody,
  actor: HrActor,
): Promise<{ before: ApiStaffIdentifiers; after: ApiStaffIdentifiers; changed: IdentifierField[] }> {
  const { tx, schoolId } = scope
  const { rows: old } = await tx.execute<HrStaffRow & IdRow>(
    sql`${SELECT_IDS} WHERE st.id = ${staffId} FOR UPDATE OF st`,
  )
  if (!old[0]) throw new AppError('not_found', 'No such staff member.')
  const before = toApi(old[0])
  const next = { ...old[0] } as IdRow & Record<string, unknown>
  const fingerprints: Record<string, string | null> = {}
  const changed: IdentifierField[] = []
  for (const field of IDENTIFIER_FIELDS) {
    const value = body[field]
    if (value === undefined) continue
    const column = COLUMN[field]
    changed.push(field)
    if (value === null) {
      next[`${column}_sealed`] = null
      next[`${column}_last4`] = null
      fingerprints[column] = null
    } else {
      if (!IDENTIFIER_FORMAT[field].test(value)) {
        throw new AppError('bad_request', `That is not a ${IDENTIFIER_LABEL[field]}.`)
      }
      next[`${column}_sealed`] = sealIdentifier(secrets, schoolId, staffId, field, value)
      next[`${column}_last4`] = value.slice(-4)
      fingerprints[column] = identifierFingerprint(secrets, schoolId, field, value)
    }
  }
  const set = (column: 'pan' | 'uan' | 'esi_ip') =>
    column in fingerprints
      ? sql`${fingerprints[column] ?? null}`
      : sql`(SELECT ${sql.raw(`${column}_fingerprint`)} FROM staff_statutory_ids WHERE staff_id = ${staffId}::uuid)`
  try {
    await tx.execute(sql`
      INSERT INTO staff_statutory_ids (school_id, staff_id, pan_sealed, pan_last4, pan_fingerprint, uan_sealed, uan_last4,
                                       uan_fingerprint, esi_ip_sealed, esi_ip_last4, esi_ip_fingerprint, updated_by,
                                       updated_by_name)
      VALUES (${schoolId}::uuid, ${staffId}::uuid, ${next.pan_sealed}, ${next.pan_last4}, ${set('pan')},
              ${next.uan_sealed}, ${next.uan_last4}, ${set('uan')}, ${next.esi_ip_sealed}, ${next.esi_ip_last4},
              ${set('esi_ip')}, ${actor.userId}::uuid, ${actor.name})
      ON CONFLICT (school_id, staff_id) DO UPDATE
        SET pan_sealed = EXCLUDED.pan_sealed, pan_last4 = EXCLUDED.pan_last4, pan_fingerprint = EXCLUDED.pan_fingerprint,
            uan_sealed = EXCLUDED.uan_sealed, uan_last4 = EXCLUDED.uan_last4, uan_fingerprint = EXCLUDED.uan_fingerprint,
            esi_ip_sealed = EXCLUDED.esi_ip_sealed, esi_ip_last4 = EXCLUDED.esi_ip_last4,
            esi_ip_fingerprint = EXCLUDED.esi_ip_fingerprint, updated_by = EXCLUDED.updated_by,
            updated_by_name = EXCLUDED.updated_by_name`)
  } catch (error) {
    if (pgCodeOf(error) === '23505') {
      throw new AppError('conflict', 'That number is already on file for someone else. Check it and try again.', {
        details: { reason: 'identifier_taken' },
      })
    }
    throw error
  }
  const { rows } = await tx.execute<HrStaffRow & IdRow>(sql`${SELECT_IDS} WHERE st.id = ${staffId}`)
  return { before, after: toApi(rows[0]!), changed }
}

/** One field of one person, in full (the route audits the read in the same transaction). */
export async function revealIdentifier(
  scope: SchoolScope,
  secrets: AuthSecrets,
  staffId: string,
  field: IdentifierField,
): Promise<{ ids: ApiStaffIdentifiers; value: string }> {
  const { rows } = await scope.tx.execute<HrStaffRow & IdRow>(sql`${SELECT_IDS} WHERE st.id = ${staffId}`)
  const row = rows[0]
  const sealed = row?.[`${COLUMN[field]}_sealed`]
  if (!row || !sealed) throw new AppError('not_found', `No ${IDENTIFIER_LABEL[field]} is on file for this person.`)
  return { ids: toApi(row), value: openIdentifier(secrets, scope.schoolId, staffId, field, sealed) }
}

/**
 * What the audit log records: which identifiers are on file and their last four characters, never a value. (The keys
 * avoid the words the audit log treats as personal data, so the endings are kept, as a salary account's are.)
 */
export const identifiersForAudit = (a: ApiStaffIdentifiers) => ({
  taxNumberEnding: a.panLast4,
  pfNumberEnding: a.uanLast4,
  esiNumberEnding: a.esiIpLast4,
})
