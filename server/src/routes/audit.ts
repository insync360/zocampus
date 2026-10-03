// GET /api/v1/audit: the school's audit log, newest first (Settings → Audit log; AUTH-8). Admin and principal only.
//
//   ?actor=<user id>        one person's changes
//   ?entity=<entity type>   e.g. role_permissions, field_permissions, user
//   ?action=<action>        exact ("auth.sign_in"), or a prefix with a trailing * ("permissions.*")
//   ?from=YYYY-MM-DD&to=YYYY-MM-DD   days in IST, both inclusive
//   ?limit=1..200 (50)  ?cursor=<nextCursor>   keyset pages (occurred_at, id), so a page never repeats or skips rows
//
// RLS limits it to the session's school. Personal data was masked when the entries were written (src/audit/audit.ts).
import { and, desc, eq, inArray, like, sql, type SQL } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AuditEntryDto, AuditPage } from '@shared/permissions'
import { signedIn } from '../auth/middleware'
import { userNames } from '../auth/users'
import { userRoles } from '../db/auth-schema'
import { auditLog } from '../db/core-schema'
import { withSchool } from '../db/school-scope'
import { auditEntityFieldOf, auditFieldOf } from '../audit/audit'
import { canSeeField } from '@shared/permissions'
import { principalOf } from '../auth/principal'
import { hideFields, permission } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { isUuid } from '../lib/uuid'

const day = z.iso.date('Use a real date, YYYY-MM-DD.')
const query = z.strictObject({
  actor: z.uuid().optional(),
  entity: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,62}$/)
    .optional(),
  action: z
    .string()
    .regex(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*(\.\*)?$/)
    .max(100)
    .optional(),
  from: day.optional(),
  to: day.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(200).optional(),
})

// The exact time as Postgres has it (microseconds; a JS Date keeps only milliseconds), so a cursor resumes exactly.
const exactTime = sql<string>`to_char(${auditLog.occurredAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`

function encodeCursor(time: string, id: string): string {
  return Buffer.from(JSON.stringify([time, id])).toString('base64url')
}

function decodeCursor(cursor: string): { time: string; id: string } {
  try {
    const [time, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown[]
    if (
      typeof time === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(time) &&
      typeof id === 'string' &&
      isUuid(id) &&
      // A real instant: round-trips through Date (so 2026-13-45T... is a 400 here, not a database error).
      new Date(Date.parse(time)).toISOString().slice(0, 19) === time.slice(0, 19)
    ) {
      return { time, id }
    }
  } catch {
    // falls through
  }
  throw new AppError('bad_request', 'That page cursor is not valid.')
}

export function auditRoutes() {
  const r = new Hono<AppEnv>()
  r.get('/audit', permission('audit.view', { scope: 'school-only' }), validate('query', query), async (c) => {
    const session = signedIn(c)
    const q = c.req.valid('query')
    const where: SQL[] = []
    if (q.actor) where.push(eq(auditLog.actorId, q.actor))
    if (q.entity) where.push(eq(auditLog.entityType, q.entity))
    if (q.action) {
      where.push(
        q.action.endsWith('.*')
          ? like(auditLog.action, `${q.action.slice(0, -1).replaceAll('_', '\\_')}%`)
          : eq(auditLog.action, q.action),
      )
    }
    if (q.from) where.push(sql`${auditLog.occurredAt} >= (${q.from}::date)::timestamp AT TIME ZONE 'Asia/Kolkata'`)
    if (q.to) {
      where.push(sql`${auditLog.occurredAt} < ((${q.to}::date) + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'`)
    }
    if (q.cursor) {
      const { time, id } = decodeCursor(q.cursor)
      // A row comparison, served by audit_log_school_time_id_idx (school_id, occurred_at DESC, id DESC).
      where.push(sql`(${auditLog.occurredAt}, ${auditLog.id}) < (${time}::timestamptz, ${id}::uuid)`)
    }
    const { rows, members } = await withSchool(c.var.deps.db, session.schoolId, async ({ tx }) => {
      const found = await tx
        .select({
          id: auditLog.id,
          time: exactTime,
          actorType: auditLog.actorType,
          actorId: auditLog.actorId,
          action: auditLog.action,
          entityType: auditLog.entityType,
          entityId: auditLog.entityId,
          entityKey: auditLog.entityKey,
          before: auditLog.before,
          after: auditLog.after,
        })
        .from(auditLog)
        .where(and(...where))
        .orderBy(desc(auditLog.occurredAt), desc(auditLog.id))
        .limit(q.limit + 1)
      const actorIds = [
        ...new Set(found.slice(0, q.limit).flatMap((e) => (e.actorType === 'user' && e.actorId ? [e.actorId] : []))),
      ]
      // Names only for people who belong to this school. A failed sign-in records the account it matched, which may
      // belong only to another school; naming it would turn the log into a phone-or-email-to-name lookup.
      const held = actorIds.length
        ? await tx
            .selectDistinct({ userId: userRoles.userId })
            .from(userRoles)
            .where(inArray(userRoles.userId, actorIds))
        : []
      return { rows: found, members: held.map((r) => r.userId) }
    })
    const page = rows.slice(0, q.limit)
    const names = await userNames(c.var.deps.db, members)
    // Field rules apply inside before/after too (AUDIT_FIELDS): pay, dues, phones and health notes.
    const principal = await principalOf(c)
    const memberIds = new Set(members)
    const visible = (entityType: string, value: unknown) => {
      if (!value) return null
      // A whole entity guarded by a field rule (a payroll run is pay): nothing of its before/after without the flag.
      const guard = auditEntityFieldOf(entityType)
      if (guard && !canSeeField(principal, guard)) return null
      return hideFields(principal, value as Record<string, unknown>, auditFieldOf)
    }
    const entries: AuditEntryDto[] = page.map((e) => ({
      id: e.id,
      occurredAt: new Date(e.time).toISOString(),
      actor: {
        type: e.actorType,
        // Someone who isn't a member here is shown as nobody in particular (no id, no name).
        id: e.actorType === 'user' && e.actorId && !memberIds.has(e.actorId) ? null : e.actorId,
        name: e.actorType === 'user' && e.actorId ? (names.get(e.actorId) ?? null) : null,
      },
      action: e.action,
      entityType: e.entityType,
      entityId: e.entityId,
      entityKey: e.entityKey,
      before: visible(e.entityType, e.before),
      after: visible(e.entityType, e.after),
    }))
    const last = page.at(-1)
    const body: AuditPage = {
      entries,
      nextCursor: rows.length > q.limit && last ? encodeCursor(last.time, last.id) : null,
    }
    return c.json(body)
  })
  return r
}
