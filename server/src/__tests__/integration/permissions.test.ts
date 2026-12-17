// Permissions and the audit log (Prompt 6; AUTH-7, AUTH-8), end to end against Postgres: the settings endpoints, the
// route gate (403), scope (a teacher's own sections), field rules (salaries), the audit entries written in the same
// transaction as the change, and the database's own check on who may change permissions (RESTRICTIVE policies).
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { MeResponse } from '@shared/auth'
import {
  DEFAULT_FIELD_PERMISSIONS,
  DEFAULT_PERMISSIONS,
  type AuditPage,
  type PermissionSettings,
} from '@shared/permissions'
import { createApp, type App } from '../../app'
import { withSchool, type SchoolActor } from '../../db/school-scope'
import { authorize, authorizeList, permission, withSchoolFor } from '../../http/permission'
import { SECTION_FIELDS, STAFF_FIELDS } from '../../routes/people'
import { seedSchoolUsers } from '../../db/seed/users'
import { defaultRows } from '../../permissions/defaults'
import { applyPermissionChanges } from '../../permissions/store'
import { pgCode } from './leak/leak-checks'
import { Browser, createAuthHarness, type Harness } from './auth-harness'

let h: Harness
const PASSWORD = 'correct horse battery'
const people: Record<
  'admin' | 'principal' | 'teacher' | 'accountant',
  { email: string; userId: string; staffId: string }
> = {} as never
let ownSection: string
let otherSection: string
let schoolBAdmin: { email: string }

beforeAll(async () => {
  h = await createAuthHarness()
  const hasher = h.runtime.deps.auth.hasher
  const staffRow = async (schoolId: string, employeeId: string) => {
    const { rows } = await h.db.pool.query(
      'SELECT id, name, phone, email FROM staff WHERE school_id = $1 AND employee_id = $2',
      [schoolId, employeeId],
    )
    return rows[0] as { id: string; name: string; phone: string; email: string }
  }
  const roles = { admin: 'N-001', principal: 'P-001', teacher: 'T-001', accountant: 'T-002' } as const
  for (const [role, employeeId] of Object.entries(roles) as [keyof typeof roles, string][]) {
    const s = await staffRow(h.a.id, employeeId)
    const { userIds } = await seedSchoolUsers(
      h.appDb,
      h.a.id,
      [{ name: s.name, email: s.email, phone: s.phone, roles: [role], staffId: s.id, password: PASSWORD }],
      { hasher },
    )
    people[role] = { email: s.email, userId: userIds[0]!, staffId: s.id }
  }
  const b = await staffRow(h.b.id, 'N-001')
  await seedSchoolUsers(
    h.appDb,
    h.b.id,
    [{ name: b.name, email: b.email, phone: b.phone, roles: ['admin'], staffId: b.id, password: PASSWORD }],
    { hasher },
  )
  schoolBAdmin = { email: b.email }
  const { rows } = await h.db.pool.query<{ id: string; teacher: string }>(
    'SELECT id, class_teacher_id AS teacher FROM sections WHERE school_id = $1 ORDER BY name, class_id',
    [h.a.id],
  )
  ownSection = rows.find((r) => r.teacher === people.teacher.staffId)!.id
  otherSection = rows.find((r) => r.teacher !== people.teacher.staffId)!.id
}, 90_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

// One sign-in per person (the sign-in rate limit is per IP); each call gets a fresh browser with that session.
const sessions = new Map<string, Map<string, string>>()
async function as(role: keyof typeof people, school = 'auth-a', email = people[role].email) {
  const browser = new Browser(h.app, school)
  const known = sessions.get(`${school}:${email}`)
  if (known) {
    for (const [k, v] of known) browser.cookies.set(k, v)
    return browser
  }
  await browser.open()
  const r = await browser.post('/api/v1/auth/password/sign-in', { identifier: email, password: PASSWORD })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  sessions.set(`${school}:${email}`, new Map(browser.cookies))
  return browser
}

let keys = 0
const key = () => `00000000-0000-4000-8000-${String(++keys).padStart(12, '0')}`
const put = (browser: Browser, body: unknown) =>
  browser.request<PermissionSettings>('PUT', '/api/v1/settings/permissions', body, {
    headers: { 'idempotency-key': key() },
  })

async function auditRows(schoolId: string, actionPrefix: string) {
  const { rows } = await h.db.pool.query(
    `SELECT actor_type, actor_id, action, entity_type, entity_key, before, after, request_id
       FROM audit_log WHERE school_id = $1 AND action LIKE $2 ORDER BY occurred_at, id`,
    [schoolId, `${actionPrefix}%`],
  )
  return rows
}

describe('the seeded table', () => {
  it('every school starts with the mock school’s table and field rules', async () => {
    const admin = await as('admin')
    const r = await admin.get<PermissionSettings>('/api/v1/settings/permissions')
    expect(r.status).toBe(200)
    expect(r.body.matrix).toEqual(DEFAULT_PERMISSIONS)
    expect(r.body.fields).toEqual(DEFAULT_FIELD_PERMISSIONS)
  })
})

describe('the route gate', () => {
  it('a signed-out request gets 401', async () => {
    const browser = new Browser(h.app, 'auth-a')
    await browser.open()
    expect((await browser.get('/api/v1/settings/permissions')).status).toBe(401)
  })

  it('a teacher gets 403 forbidden from the settings and the audit log', async () => {
    const teacher = await as('teacher')
    for (const path of ['/api/v1/settings/permissions', '/api/v1/audit']) {
      const r = await teacher.get(path)
      expect(r.status, path).toBe(403)
      expect(r.body).toMatchObject({ error: { code: 'forbidden' } })
    }
    const write = await put(teacher, { fields: { fee_dues: { teacher: true } } })
    expect(write.status).toBe(403)
    const { rows } = await h.db.pool.query(
      `SELECT allowed FROM field_permissions WHERE school_id = $1 AND field = 'fee_dues' AND role = 'teacher'`,
      [h.a.id],
    )
    expect(rows[0].allowed).toBe(false)
  })
})

describe('changing permissions', () => {
  it('“Teachers can see fee status” reaches the teacher’s /me, and is audited with the admin as actor', async () => {
    const teacher = await as('teacher')
    const before = await teacher.get<MeResponse>('/api/v1/me')
    expect(before.body.permissions.fields.fee_dues).toBe(false)

    const admin = await as('admin')
    const r = await put(admin, { fields: { fee_dues: { teacher: true } } })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.fields.fee_dues.teacher).toBe(true)

    const after = await teacher.get<MeResponse>('/api/v1/me')
    expect(after.body.permissions.fields.fee_dues).toBe(true)

    const entries = await auditRows(h.a.id, 'permissions.field_changed')
    expect(entries).toEqual([
      expect.objectContaining({
        actor_type: 'user',
        actor_id: people.admin.userId,
        entity_type: 'field_permissions',
        entity_key: 'fee_dues.teacher',
        before: { allowed: false },
        after: { allowed: true },
      }),
    ])
    expect(entries[0].request_id).toBeTruthy()
    // School B's table is untouched.
    const { rows } = await h.db.pool.query(
      `SELECT allowed FROM field_permissions WHERE school_id = $1 AND field = 'fee_dues' AND role = 'teacher'`,
      [h.b.id],
    )
    expect(rows[0].allowed).toBe(false)
  })

  it('matrix cells follow the table’s rule (Edit gives View), one audit entry per changed cell, none for no change', async () => {
    const principal = await as('principal')
    const r = await put(principal, { matrix: { counsellor: { com: ['edit', 'approve'], stu: ['view'] } } })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.matrix.counsellor.com).toEqual(['view', 'edit', 'approve'])
    const entries = await auditRows(h.a.id, 'permissions.module_changed')
    expect(entries).toEqual([
      expect.objectContaining({
        actor_id: people.principal.userId,
        entity_type: 'role_permissions',
        entity_key: 'counsellor.com',
        before: { levels: ['view', 'edit'] },
        after: { levels: ['view', 'edit', 'approve'] },
      }),
    ])
    const again = await put(principal, { matrix: { counsellor: { com: ['view', 'edit', 'approve'] } } })
    expect(again.status).toBe(200)
    expect(await auditRows(h.a.id, 'permissions.module_changed')).toHaveLength(1)
  })

  it('refuses unknown roles, modules and levels', async () => {
    const admin = await as('admin')
    for (const body of [
      { matrix: { staff: { stu: ['view'] } } },
      { matrix: { teacher: { xyz: ['view'] } } },
      { matrix: { teacher: { stu: ['delete'] } } },
      { fields: { shoe_size: { teacher: true } } },
      { other: 1 },
    ]) {
      const r = await put(admin, body)
      expect(r.status, JSON.stringify(body)).toBe(400)
    }
  })

  it('an admin of school B changes only school B', async () => {
    const adminB = await as('admin', 'auth-b', schoolBAdmin.email)
    const r = await put(adminB, { matrix: { parent: { fin: [] } } })
    expect(r.status).toBe(200)
    const { rows } = await h.db.pool.query(
      `SELECT school_id::text, bool_or(allowed) AS any FROM role_permissions
        WHERE role = 'parent' AND module = 'fin' AND school_id IN ($1, $2) GROUP BY 1`,
      [h.a.id, h.b.id],
    )
    expect(Object.fromEntries(rows.map((x) => [x.school_id, x.any]))).toEqual({ [h.a.id]: true, [h.b.id]: false })
  })
})

describe('the database checks who changes permissions too (RESTRICTIVE policies)', () => {
  const tryUpdate = (actor: SchoolActor | undefined) =>
    withSchool(
      h.appDb,
      h.a.id,
      ({ tx }) =>
        tx.execute(sql`UPDATE role_permissions SET allowed = allowed WHERE role = 'teacher' AND module = 'fin'`),
      actor,
    ).catch((e: unknown) => e)

  it('refuses a write with no actor, a teacher, or a role the person doesn’t hold', async () => {
    expect(pgCode(await tryUpdate(undefined))).toBe('42501')
    expect(pgCode(await tryUpdate({ userId: people.teacher.userId, role: 'teacher' }))).toBe('42501')
    expect(pgCode(await tryUpdate({ userId: people.teacher.userId, role: 'admin' }))).toBe('42501')
    const insert = await withSchool(h.appDb, h.a.id, ({ tx }) =>
      tx.execute(
        sql`INSERT INTO field_permissions (school_id, field, role, allowed) VALUES (${h.a.id}, 'salaries', 'teacher', true)
            ON CONFLICT (school_id, field, role) DO UPDATE SET allowed = excluded.allowed`,
      ),
    ).catch((e: unknown) => e)
    expect(pgCode(insert)).toBe('42501')
  })

  it('allows the admin acting as admin', async () => {
    const result = await tryUpdate({ userId: people.admin.userId, role: 'admin' })
    expect(result).toMatchObject({ rowCount: 3 })
  })

  it('has no system actor for app_user: a write without a person is refused', async () => {
    const asSystem = await withSchool(h.appDb, h.a.id, async ({ tx }) => {
      await tx.execute(sql`SELECT set_config('app.actor_role', 'system', true)`)
      return tx.execute(sql`UPDATE role_permissions SET allowed = allowed WHERE role = 'teacher' AND module = 'fin'`)
    }).catch((e: unknown) => e)
    expect(pgCode(asSystem)).toBe('42501')
  })

  it('refuses a disabled person, even one who still holds the role', async () => {
    await h.db.pool.query('UPDATE users SET disabled_at = now() WHERE id = $1', [people.principal.userId])
    try {
      expect(pgCode(await tryUpdate({ userId: people.principal.userId, role: 'principal' }))).toBe('42501')
    } finally {
      await h.db.pool.query('UPDATE users SET disabled_at = NULL WHERE id = $1', [people.principal.userId])
    }
    expect(await tryUpdate({ userId: people.principal.userId, role: 'principal' })).toMatchObject({ rowCount: 3 })
  })

  it('platform_app wrote every school’s defaults (as the seed and onboarding do)', async () => {
    const { rows } = await h.db.pool.query(`SELECT count(*)::int AS n FROM role_permissions WHERE school_id = $1`, [
      h.c.id,
    ])
    // Written by loadSchool through withPlatform: every default cell (198 with Hostel's, migration 0051).
    expect(rows[0].n).toBe(defaultRows(h.c.id).roles.length)
  })

  it('an admin of school A, acting as admin, still can’t reach school B’s table (the school policy, not just the actor)', async () => {
    const admin: SchoolActor = { userId: people.admin.userId, role: 'admin' }
    const update = await withSchool(
      h.appDb,
      h.a.id,
      ({ tx }) => tx.execute(sql`UPDATE role_permissions SET allowed = NOT allowed WHERE school_id = ${h.b.id}`),
      admin,
    )
    expect(update.rowCount).toBe(0)
    const insert = await withSchool(
      h.appDb,
      h.a.id,
      ({ tx }) =>
        tx.execute(
          sql`INSERT INTO field_permissions (school_id, field, role, allowed) VALUES (${h.b.id}, 'salaries', 'parent', true)`,
        ),
      admin,
    ).catch((e: unknown) => e)
    expect(pgCode(insert)).toBe('42501')
    const move = await withSchool(
      h.appDb,
      h.a.id,
      ({ tx }) => tx.execute(sql`UPDATE field_permissions SET school_id = ${h.b.id} WHERE school_id = ${h.a.id}`),
      admin,
    ).catch((e: unknown) => e)
    expect(pgCode(move)).toBe('42501')
  })

  it('never lets app_user delete a row', async () => {
    const error = await withSchool(h.appDb, h.a.id, ({ tx }) => tx.execute(sql`DELETE FROM role_permissions`), {
      userId: people.admin.userId,
      role: 'admin',
    }).catch((e: unknown) => e)
    expect(pgCode(error)).toBe('42501')
  })
})

describe('the audit entry is part of the change’s transaction', () => {
  const adminActor = (): SchoolActor => ({ userId: people.admin.userId, role: 'admin' })
  const teacherFin = async () => {
    const { rows } = await h.db.pool.query(
      `SELECT level FROM role_permissions WHERE school_id = $1 AND role = 'teacher' AND module = 'fin' AND allowed`,
      [h.a.id],
    )
    return rows.map((r) => r.level)
  }

  it('a failure after the write rolls back the change and its audit entry', async () => {
    const entriesBefore = (await auditRows(h.a.id, 'permissions.')).length
    const boom = new Error('boom')
    const result = await withSchool(
      h.appDb,
      h.a.id,
      async (scope) => {
        await applyPermissionChanges(
          scope,
          { actorId: people.admin.userId, requestId: 'req-1' },
          {
            matrix: { teacher: { fin: ['view'] } },
          },
        )
        expect(await teacherFin()).toEqual([]) // not visible outside the transaction
        throw boom
      },
      adminActor(),
    ).catch((e: unknown) => e)
    expect(result).toBe(boom)
    expect(await teacherFin()).toEqual([])
    expect(await auditRows(h.a.id, 'permissions.')).toHaveLength(entriesBefore)
  })

  it('an audit entry that can’t be written rolls back the change', async () => {
    const result = await withSchool(
      h.appDb,
      h.a.id,
      (scope) =>
        // A user actor without an id breaks audit_log's CHECK, so the entry fails after the write succeeded.
        applyPermissionChanges(
          scope,
          { actorId: null as never, requestId: 'req-2' },
          {
            matrix: { teacher: { fin: ['view'] } },
          },
        ),
      adminActor(),
    ).catch((e: unknown) => e)
    expect(pgCode(result)).toBe('23514')
    expect(await teacherFin()).toEqual([])
  })
})

describe('scope and field rules on reads', () => {
  it('a teacher reads her own section’s students, never another section’s', async () => {
    const teacher = await as('teacher')
    const own = await teacher.get<{ students: { name: string; guardians: { phone?: string }[] }[] }>(
      `/api/v1/sections/${ownSection}/students`,
    )
    expect(own.status).toBe(200)
    expect(own.body.students.length).toBeGreaterThan(0)
    // Teachers see guardian phones by default.
    expect(own.body.students[0]!.guardians[0]!.phone).toMatch(/^\+91/)
    const other = await teacher.get(`/api/v1/sections/${otherSection}/students`)
    expect(other.status).toBe(403)
    expect(other.body).toMatchObject({ error: { code: 'forbidden' } })
    // An id that isn't a section at all is refused the same way (no hint whether it exists).
    const unknown = await teacher.get('/api/v1/sections/00000000-0000-4000-8000-000000000000/students')
    expect(unknown.status).toBe(403)
  })

  it('every field rule key is a real property of an allowed response (a rename can’t silently stop stripping)', async () => {
    const admin = await as('admin')
    const section = await admin.get<{ students: { guardians: Record<string, unknown>[] }[] }>(
      `/api/v1/sections/${ownSection}/students`,
    )
    const guardian = section.body.students[0]!.guardians[0]!
    for (const key of Object.keys(SECTION_FIELDS)) expect(guardian, key).toHaveProperty(key)
    const staffRecord = await admin.get<Record<string, unknown>>(`/api/v1/staff/${people.principal.staffId}`)
    for (const key of Object.keys(STAFF_FIELDS)) expect(staffRecord.body, key).toHaveProperty(key)
  })

  it('the admin reads any section; a missing one is 404', async () => {
    const admin = await as('admin')
    expect((await admin.get(`/api/v1/sections/${otherSection}/students`)).status).toBe(200)
    expect((await admin.get('/api/v1/sections/00000000-0000-4000-8000-000000000000/students')).status).toBe(404)
  })

  it('guardian phones are stripped when the role’s flag is off', async () => {
    const admin = await as('admin')
    expect((await put(admin, { fields: { guardian_phones: { teacher: false } } })).status).toBe(200)
    const teacher = await as('teacher')
    const r = await teacher.get<{ students: { guardians: Record<string, unknown>[] }[] }>(
      `/api/v1/sections/${ownSection}/students`,
    )
    expect(r.body.students[0]!.guardians[0]).not.toHaveProperty('phone')
    expect(r.body.students[0]!.guardians[0]).toHaveProperty('name')
    expect((await put(admin, { fields: { guardian_phones: { teacher: true } } })).status).toBe(200)
  })

  it('an accountant sees salaries only while the flag is on; a teacher can’t read staff records', async () => {
    const accountant = await as('accountant')
    const path = `/api/v1/staff/${people.principal.staffId}`
    const on = await accountant.get<Record<string, unknown>>(path)
    expect(on.status).toBe(200)
    expect(on.body.basicPayPaise).toBe(3_000_000)

    const admin = await as('admin')
    expect((await put(admin, { fields: { salaries: { accountant: false } } })).status).toBe(200)
    const off = await accountant.get<Record<string, unknown>>(path)
    expect(off.status).toBe(200)
    expect(off.body).not.toHaveProperty('basicPayPaise')
    expect(off.body).toMatchObject({ name: expect.any(String), employeeId: 'P-001' })

    const teacher = await as('teacher')
    expect((await teacher.get(path)).status).toBe(403)
  })
})

describe('GET /api/v1/audit', () => {
  it('lists newest first with actor names, filters, and pages with a cursor', async () => {
    const admin = await as('admin')
    const all = await admin.get<AuditPage>('/api/v1/audit?action=permissions.*&limit=200')
    expect(all.status).toBe(200)
    expect(all.body.entries.length).toBeGreaterThanOrEqual(3)
    expect(all.body.entries.every((e) => e.action.startsWith('permissions.'))).toBe(true)
    const times = all.body.entries.map((e) => e.occurredAt)
    expect([...times].sort().reverse()).toEqual(times)
    const mine = all.body.entries.find((e) => e.actor.id === people.admin.userId)
    expect(mine?.actor.name).toBe('Office Admin')

    const byActor = await admin.get<AuditPage>(`/api/v1/audit?actor=${people.principal.userId}`)
    expect(byActor.body.entries.length).toBeGreaterThan(0)
    expect(byActor.body.entries.every((e) => e.actor.id === people.principal.userId)).toBe(true)

    const byEntity = await admin.get<AuditPage>('/api/v1/audit?entity=field_permissions')
    expect(byEntity.body.entries.every((e) => e.entityType === 'field_permissions')).toBe(true)

    const first = await admin.get<AuditPage>('/api/v1/audit?action=permissions.*&limit=1')
    expect(first.body.entries).toHaveLength(1)
    expect(first.body.nextCursor).toBeTruthy()
    const second = await admin.get<AuditPage>(
      `/api/v1/audit?action=permissions.*&limit=1&cursor=${encodeURIComponent(first.body.nextCursor!)}`,
    )
    expect(second.body.entries[0]!.id).toBe(all.body.entries[1]!.id)

    const future = await admin.get<AuditPage>('/api/v1/audit?from=2099-01-01')
    expect(future.body.entries).toEqual([])
    const bad = await admin.get('/api/v1/audit?cursor=not-a-cursor')
    expect(bad.status).toBe(400)
    const impossible = Buffer.from(JSON.stringify(['2026-13-45T25:00:00.000000Z', all.body.entries[0]!.id])).toString(
      'base64url',
    )
    expect((await admin.get(`/api/v1/audit?cursor=${impossible}`)).status).toBe(400)
  })

  it('names only people who belong to this school (a sign-in attempt can’t turn it into a name lookup)', async () => {
    // School B's admin tries school A's sign-in: A's log records the failure against that account.
    const stranger = new Browser(h.app, 'auth-a')
    await stranger.open()
    await stranger.post('/api/v1/auth/password/sign-in', {
      identifier: schoolBAdmin.email,
      password: 'wrong password!!',
    })
    const admin = await as('admin')
    const r = await admin.get<AuditPage>('/api/v1/audit?action=auth.sign_in_failed&limit=200')
    expect(r.body.entries.length).toBeGreaterThan(0)
    for (const e of r.body.entries) expect(e.actor).toMatchObject({ id: null, name: null })
    const own = await admin.get<AuditPage>('/api/v1/audit?action=auth.sign_in&limit=1')
    expect(own.body.entries[0]!.actor.name).toEqual(expect.any(String))
  })

  it('a member’s wrong password is recorded against them as wrong_password', async () => {
    const { rows: before } = await h.db.pool.query(
      'SELECT max(occurred_at)::text AS t FROM audit_log WHERE school_id = $1',
      [h.a.id],
    )
    const browser = new Browser(h.app, 'auth-a')
    await browser.open()
    await browser.post('/api/v1/auth/password/sign-in', { identifier: people.teacher.email, password: 'not it at all' })
    const { rows } = await h.db.pool.query(
      `SELECT actor_type, actor_id, after FROM audit_log
        WHERE school_id = $1 AND action = 'auth.sign_in_failed' AND occurred_at > $2::timestamptz`,
      [h.a.id, before[0].t],
    )
    expect(rows).toEqual([
      { actor_type: 'user', actor_id: people.teacher.userId, after: { method: 'password', reason: 'wrong_password' } },
    ])
  })

  it('records a failed sign-in by someone with no role here as a system entry, without their id', async () => {
    const { rows: before } = await h.db.pool.query(
      'SELECT max(occurred_at)::text AS t FROM audit_log WHERE school_id = $1',
      [h.a.id],
    )
    const stranger = new Browser(h.app, 'auth-a')
    await stranger.open()
    await stranger.post('/api/v1/auth/password/sign-in', { identifier: schoolBAdmin.email, password: 'wrong again!!' })
    const { rows } = await h.db.pool.query(
      `SELECT actor_type, actor_id, entity_id, after FROM audit_log
        WHERE school_id = $1 AND action = 'auth.sign_in_failed' AND occurred_at > $2::timestamptz`,
      [h.a.id, before[0].t],
    )
    expect(rows).toEqual([
      { actor_type: 'system', actor_id: null, entity_id: null, after: { method: 'password', reason: 'unknown' } },
    ])
  })

  it('hides pay, dues, phones and health notes in before/after from a role whose flag is off', async () => {
    await h.db.pool.query(
      `INSERT INTO audit_log (id, school_id, actor_type, action, entity_type, before, after)
       VALUES (gen_random_uuid(), $1, 'system', 'staff.update', 'staff', $2, $3)`,
      [h.a.id, { basicPayPaise: 100, house: 'Blue' }, { basicPayPaise: 200, house: 'Red' }],
    )
    const admin = await as('admin')
    const seen = await admin.get<AuditPage>('/api/v1/audit?action=staff.update')
    expect(seen.body.entries[0]!.after).toEqual({ basicPayPaise: 200, house: 'Red' })
    expect((await put(admin, { fields: { salaries: { principal: false } } })).status).toBe(200)
    const principal = await as('principal')
    const hidden = await principal.get<AuditPage>('/api/v1/audit?action=staff.update')
    expect(hidden.body.entries[0]!.before).toEqual({ house: 'Blue' })
    expect(hidden.body.entries[0]!.after).toEqual({ house: 'Red' })
    // A payroll entry is pay as a whole: no before/after at all without the flag.
    await h.db.pool.query(
      `INSERT INTO audit_log (id, school_id, actor_type, action, entity_type, before, after)
       VALUES (gen_random_uuid(), $1, 'system', 'payroll.lock', 'payroll_run', $2, $3)`,
      [h.a.id, { month: '2026-09', status: 'open' }, { month: '2026-09', status: 'locked' }],
    )
    const payroll = await principal.get<AuditPage>('/api/v1/audit?action=payroll.lock')
    expect(payroll.body.entries[0]).toMatchObject({ before: null, after: null })
    expect((await admin.get<AuditPage>('/api/v1/audit?action=payroll.lock')).body.entries[0]!.after).toEqual({
      month: '2026-09',
      status: 'locked',
    })
    expect((await put(admin, { fields: { salaries: { principal: true } } })).status).toBe(200)
  })

  it('refuses a date that doesn’t exist', async () => {
    const admin = await as('admin')
    expect((await admin.get('/api/v1/audit?from=2026-02-30')).status).toBe(400)
  })

  it('shows only the school’s own entries', async () => {
    const adminB = await as('admin', 'auth-b', schoolBAdmin.email)
    // Both schools have permission entries by now (B changes one here; A's tests above made several).
    expect((await put(adminB, { matrix: { counsellor: { ops: ['view'] } } })).status).toBe(200)
    const r = await adminB.get<AuditPage>('/api/v1/audit?limit=200')
    expect(r.body.entries.length).toBeGreaterThan(0)
    const { rows } = await h.db.pool.query<{ id: string; school_id: string }>(
      'SELECT id::text, school_id::text FROM audit_log WHERE id = ANY($1::uuid[])',
      [r.body.entries.map((e) => e.id)],
    )
    expect(rows).toHaveLength(r.body.entries.length)
    expect(new Set(rows.map((x) => x.school_id))).toEqual(new Set([h.b.id]))
    const { rows: inA } = await h.db.pool.query(
      `SELECT count(*)::int AS n FROM audit_log WHERE school_id = $1 AND action LIKE 'permissions.%'`,
      [h.a.id],
    )
    expect(inA[0].n).toBeGreaterThan(0)
  })
})

describe('scope can’t be forgotten', () => {
  // Test-only routes on the real app: one that declares an action but never checks the record, one that declares it
  // for whole-school roles only, and one that checks the record.
  let app: App
  beforeAll(() => {
    app = createApp(h.runtime.deps, {
      mount: ({ v1 }) => {
        v1.get('/test/forgot-scope', permission('students.view'), (c) => c.json({ leaked: true }))
        v1.get('/test/school-only', permission('students.view', { scope: 'school-only' }), (c) => c.json({ ok: true }))
        v1.get('/test/checked/:id', permission('students.view'), async (c) => {
          await authorize(c, 'students.view', { sectionId: c.req.param('id') })
          return c.json({ ok: true })
        })
        // A redirect is a success too: its Location could carry what the scope check would have refused.
        v1.get('/test/forgot-redirect', permission('students.view'), (c) => c.redirect('/somewhere?leak=1'))
        // Checked, but for a different action than the gate's: doesn't count.
        v1.get('/test/wrong-action/:id', permission('students.view'), async (c) => {
          await authorize(c, 'attendance.view', { sectionId: c.req.param('id') })
          return c.json({ ok: true })
        })
        // A list filtered by the principal's scope.
        v1.get('/test/list', permission('students.view'), async (c) => {
          const scope = await authorizeList(c, 'students.view')
          return c.json(scope)
        })
        // A write that forgets the scope check: must roll back before commit, not only refuse the response.
        v1.post('/test/forgot-write', permission('attendance.edit'), async (c) => {
          await withSchoolFor(c, ({ tx }) => tx.execute(sql`UPDATE students SET house = 'Leaked'`))
          return c.json({ ok: true })
        })
        v1.post('/test/checked-write/:id', permission('attendance.edit'), async (c) => {
          await authorize(c, 'attendance.edit', { sectionId: c.req.param('id') })
          await withSchoolFor(c, ({ tx }) => tx.execute(sql`UPDATE students SET house = house WHERE false`))
          return c.json({ ok: true })
        })
      },
    })
  })
  const on = async (role: keyof typeof people) => {
    const signedIn = await as(role)
    const browser = new Browser(app, 'auth-a')
    for (const [k, v] of signedIn.cookies) browser.cookies.set(k, v)
    return browser
  }

  it('a scoped role gets 500, not the data, from a route that never checked the record, and it is logged', async () => {
    const teacher = await on('teacher')
    const r = await teacher.get('/api/v1/test/forgot-scope')
    expect(r.status).toBe(500)
    expect(r.body).toMatchObject({ error: { code: 'internal_error' } })
    expect(JSON.stringify(r.body)).not.toContain('leaked')
    expect(h.runtime.logs.some((l) => l.level === 'error' && String(l.msg).includes('scope'))).toBe(true)
  })

  it('a redirect without a scope check is refused too (no Location goes out)', async () => {
    const teacher = await on('teacher')
    const r = await teacher.get('/api/v1/test/forgot-redirect')
    expect(r.status).toBe(500)
    expect(r.headers.get('location')).toBeNull()
  })

  it('a check of a different action doesn’t count', async () => {
    const teacher = await on('teacher')
    expect((await teacher.get(`/api/v1/test/wrong-action/${ownSection}`)).status).toBe(500)
  })

  it('authorizeList hands the route the principal’s own scope to filter by', async () => {
    const teacher = await on('teacher')
    const mine = await teacher.get('/api/v1/test/list')
    expect(mine.status).toBe(200)
    expect(mine.body).toEqual({ sectionIds: [ownSection] })
    const admin = await on('admin')
    expect((await admin.get('/api/v1/test/list')).body).toEqual({ all: true })
  })

  it('a write that forgets the scope check rolls back: nothing changes', async () => {
    const teacher = await on('teacher')
    const r = await teacher.post('/api/v1/test/forgot-write', {})
    expect(r.status).toBe(500)
    const { rows } = await h.db.pool.query(`SELECT count(*)::int AS n FROM students WHERE house = 'Leaked'`)
    expect(rows[0].n).toBe(0)
    expect((await teacher.post(`/api/v1/test/checked-write/${ownSection}`, {})).status).toBe(200)
  })

  it('a whole-school role is unaffected', async () => {
    const admin = await on('admin')
    expect((await admin.get('/api/v1/test/forgot-scope')).status).toBe(200)
  })

  it('a route that checks the record works for the scoped role', async () => {
    const teacher = await on('teacher')
    expect((await teacher.get(`/api/v1/test/checked/${ownSection}`)).status).toBe(200)
    expect((await teacher.get(`/api/v1/test/checked/${otherSection}`)).status).toBe(403)
  })

  it('school-only routes refuse scoped roles with 403 and serve whole-school roles', async () => {
    expect((await (await on('teacher')).get('/api/v1/test/school-only')).status).toBe(403)
    expect((await (await on('admin')).get('/api/v1/test/school-only')).status).toBe(200)
  })
})
