// audit(): every sensitive write records who, what, before, after and when (AUTH-8; CLAUDE.md "Audit"). It takes the
// write's SchoolScope, so the entry is part of the same transaction: the change and its entry commit or roll back
// together, and an entry that can't be written undoes the change.
//
// What is stored:
// - who: the signed-in person (actor_type 'user', actor_id) from the session, and the request id; the time is the
//   database's clock (audit_log's trigger), so it can't be back-dated.
// - before / after: only the keys that changed (diff-minimised); a no-op writes no entry at all.
// - personal data is never stored as written. Phones keep their last 4 digits ("••••2187"), emails their first letter
//   and domain ("s•••@gmail.com"), so an admin can still tell which number or address changed; health notes,
//   allergies, addresses, Aadhaar and other free-text personal fields become "[redacted]" (the entry still shows that
//   the field changed). Other text has phone numbers, emails and Aadhaar numbers masked, like the logs. Names are
//   kept: the log is for the school's own admins, and "who was renamed to what" is what they need from it.
// Changes are compared before masking, so a new number that masks the same as the old one is still recorded.
import type { Context } from 'hono'
import type { FieldKey } from '@shared/permissions'
import { auditLog } from '../db/core-schema'
import type { SchoolScope } from '../db/school-scope'
import type { AppEnv } from '../http/types'
import { AppError } from '../lib/errors'
import { REDACTED, redactText } from '../lib/redact'
import { uuidv7 } from '../lib/uuid'

export interface AuditContext {
  /** The signed-in person making the change. */
  actorId: string
  requestId?: string | null
}

export interface AuditEntity {
  /** The table or kind of thing: "role_permissions", "student". */
  type: string
  id?: string | null
  /** For a cell of a table with no id of its own: "teacher.fin". */
  key?: string | null
}

type Json = Record<string, unknown>

/** The signed-in person and request, for audit(). */
export function auditContextOf(c: Context<AppEnv>): AuditContext {
  const session = c.var.session
  if (!session) throw new AppError('unauthorized', 'Sign in to continue.')
  return { actorId: session.userId, requestId: c.var.requestId }
}

/**
 * Writes one audit entry in the scope's transaction, with before/after cut to what changed and personal data masked.
 * Returns false (and writes nothing) when nothing changed.
 */
export async function audit(
  scope: SchoolScope,
  ctx: AuditContext,
  action: string,
  entity: AuditEntity,
  before: Json | null,
  after: Json | null,
): Promise<boolean> {
  const diff = auditDiff(before, after)
  if (!diff) return false
  await scope.tx.insert(auditLog).values({
    id: uuidv7(),
    schoolId: scope.schoolId,
    actorType: 'user',
    actorId: ctx.actorId,
    action,
    entityType: entity.type,
    entityId: entity.id ?? null,
    entityKey: entity.key ?? null,
    before: diff.before,
    after: diff.after,
    requestId: ctx.requestId ?? null,
  })
  return true
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Only the changed keys of before and after, masked; null when nothing changed. */
export function auditDiff(before: Json | null, after: Json | null): { before: Json | null; after: Json | null } | null {
  if (!before || !after) {
    if (!before && !after) return null
    return { before: before && maskObject(before), after: after && maskObject(after) }
  }
  const b: Json = {}
  const a: Json = {}
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (same(before[key], after[key])) continue
    if (key in before) b[key] = maskAuditValue(key, before[key])
    if (key in after) a[key] = maskAuditValue(key, after[key])
  }
  return Object.keys(a).length || Object.keys(b).length ? { before: b, after: a } : null
}

const PHONE_KEY = /phone|mobile|whatsapp|contact/i
const EMAIL_KEY = /e-?mail/i
// Free text or identifiers that are personal (or sensitive under the DPDP Act) whatever they say.
const SECRET_KEY =
  /health|medical|allerg|address|aadhaar|apaar|passport|password|note|condition|dob|birth|blood|disab|religion|caste|bank|account|ifsc|remark|comment|counsel/i
// Any run of 10 or more digits: phone, account, Aadhaar or card numbers, whatever the key says.
const LONG_NUMBER = /\d{10,}/g

/** A key's words: "emergencyTel" → ["emergency", "tel"], "pan_number" → ["pan", "number"]. */
function words(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}
const isSecret = (key: string) => SECRET_KEY.test(key) || words(key).includes('pan')
const isPhone = (key: string) => PHONE_KEY.test(key) || words(key).some((w) => w === 'tel' || w === 'telephone')

function maskObject(value: Json): Json {
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskAuditValue(k, v)]))
}

/** One value as audit_log stores it, by its key (see the header). */
export function maskAuditValue(key: string, value: unknown): unknown {
  if (value === null || value === undefined) return value ?? null
  // Before recursing: a personal key hides everything under it ({ address: { line1, city } }).
  if (isSecret(key)) return REDACTED
  if (Array.isArray(value)) return value.map((v) => maskAuditValue(key, v))
  if (typeof value === 'object') return maskObject(value as Json)
  if (isPhone(key)) {
    const digits = String(value).replace(/\D/g, '')
    return digits.length >= 4 ? `••••${digits.slice(-4)}` : REDACTED
  }
  if (EMAIL_KEY.test(key)) {
    const [local, domain] = String(value).split('@')
    return local && domain ? `${local[0]}•••@${domain}` : REDACTED
  }
  if (typeof value === 'number') {
    const text = String(value)
    return /\d{10,}/.test(text) ? maskText(text) : value
  }
  return typeof value === 'string' ? maskText(value) : value
}

function maskText(text: string): string {
  return redactText(text).replace(LONG_NUMBER, '[number]')
}

/**
 * AUDIT_FIELDS: which field rule guards a before/after key, so GET /api/v1/audit hides pay, dues, phones and health
 * notes from a role whose flag is off (any record's fields can turn up in the log). By the key's words, so "payment"
 * isn't pay and "procedure" isn't a due.
 */
export function auditFieldOf(key: string): FieldKey | undefined {
  const w = words(key)
  if (w.some((x) => x === 'salary' || x === 'salaries' || x === 'pay')) return 'salaries'
  if (w.some((x) => x === 'due' || x === 'dues' || x === 'fee' || x === 'fees')) return 'fee_dues'
  if (w.some((x) => x === 'phone' || x === 'phones' || x === 'mobile')) return 'guardian_phones'
  if (w.some((x) => x.startsWith('health'))) return 'health_notes'
  return undefined
}

/** An object's values masked by key, for audit details written elsewhere (sign-in events). */
export function maskAuditDetail(value: Record<string, unknown>): Record<string, unknown> {
  return maskObject(value)
}
