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
import { userNames } from '../auth/users'
import { userRoles } from '../db/auth-schema'
import { auditLog } from '../db/core-schema'
import { withSchool } from '../db/school-scope'
import { auditEntityFieldOf, auditFieldOf } from '../audit/audit'
import { canSeeField } from '@shared/permissions'
import { principalOf } from '../auth/principal'
import { hideFields, permission, schoolIdOf } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { decodeCursor, encodeCursor } from '../http/cursor'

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

export function auditRoutes() {
  const r = new Hono<AppEnv>()
  r.get('/audit', permission('audit.view', { scope: 'school-only' }), validate('query', query), async (c) => {
    // The session's school, or a support view's (which reads the log read-only, like everything else).
    const schoolId = schoolIdOf(c)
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
    const { rows, members, team } = await withSchool(c.var.deps.db, schoolId, async ({ tx }) => {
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
      // Prompt 33: a platform team member who looked at the school (or asked to) is named, from the school's own
      // record of the request (support_grants keeps the name as it was; the school can't read the platform's people).
      const platformIds = [
        ...new Set(
          found.slice(0, q.limit).flatMap((e) => (e.actorType === 'platform' && e.actorId ? [e.actorId] : [])),
        ),
      ]
      const asked = platformIds.length
        ? await tx.execute<{ id: string; name: string }>(
            sql`SELECT DISTINCT ON (requested_by) requested_by AS id, requested_by_name AS name
                  FROM support_grants WHERE requested_by = ANY(${sql.param(platformIds)}::uuid[])
                 ORDER BY requested_by, requested_at DESC`,
          )
        : { rows: [] }
      return {
        rows: found,
        members: held.map((r) => r.userId),
        team: new Map(asked.rows.map((r) => [r.id, r.name])),
      }
    })
    const page = rows.slice(0, q.limit)
    const names = await userNames(c.var.deps.db, members)
    // Field rules apply inside before/after too (AUDIT_FIELDS): pay, dues, phones and health notes.
    const principal = await principalOf(c)
    const memberIds = new Set(members)
    const visible = (entityType: string, value: unknown) => {
      if (!value) return null
      // A support view (Prompt 33) reads what happened, when and by whom, and its own access trail in full; never
      // the before and after of the school's records (they include what its hidden tables hide).
      if (principal.support && entityType !== 'support_access') return null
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
        name:
          e.actorType === 'user' && e.actorId
            ? (names.get(e.actorId) ?? null)
            : e.actorType === 'platform' && e.actorId
              ? (team.get(e.actorId) ?? null)
              : null,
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
