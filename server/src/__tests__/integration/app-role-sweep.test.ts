// The app session's role is the session's activeRole, never every role the person holds. Swept across the app's own
// route table: every /api/v1 route gated by an action is called on the API host by three app sessions of people who
// differ only in their desk roles: teacher only, teacher + admin, teacher + accountant (no staff record, no sections,
// so none owns any record). The desk roles must add nothing: wherever the teacher-only session is refused, so are the
// others, and nowhere does a dual-role session get a success the teacher-only one doesn't.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { issueAppSession } from '../../auth/app-sessions'
import { grantRoles } from '../../auth/users'
import { users } from '../../db/auth-schema'
import { withSchool } from '../../db/school-scope'
import { declaredAccess } from '../../http/permission'
import { routeRegistrations } from '../../http/route-gates'
import { uuidv7 } from '../../lib/uuid'
import { API_HOST, TEST_DEVICE } from './app-client'
import { createAuthHarness, type Harness } from './auth-harness'

let h: Harness
const tokens: Record<'teacher' | 'teacherAdmin' | 'teacherAccountant', string> = {
  teacher: '',
  teacherAdmin: '',
  teacherAccountant: '',
}

beforeAll(async () => {
  h = await createAuthHarness({ env: { APP_API_HOST: API_HOST } })
  let n = 0
  const person = async (roles: ('teacher' | 'admin' | 'accountant')[]) => {
    const id = uuidv7()
    n += 1
    await h.appDb.insert(users).values({ id, name: 'Sweep Person', phone: `+9119922${String(n).padStart(5, '0')}` })
    await withSchool(h.appDb, h.a.id, (scope) => grantRoles(scope, id, roles, h.runtime.clock.now()))
    const issued = await issueAppSession(h.appDb, {
      userId: id,
      schoolId: h.a.id,
      method: 'password',
      activeRole: 'teacher',
      deviceId: TEST_DEVICE,
      now: h.runtime.clock.now(),
    })
    return issued.accessToken
  }
  tokens.teacher = await person(['teacher'])
  tokens.teacherAdmin = await person(['teacher', 'admin'])
  tokens.teacherAccountant = await person(['teacher', 'accountant'])
}, 90_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

const ANY_ID = '01890000-0000-7000-8000-000000000000'

async function call(token: string, method: string, path: string): Promise<number> {
  const write = method !== 'GET' && method !== 'HEAD'
  const res = await h.app.request(path, {
    method,
    headers: {
      host: API_HOST,
      authorization: `Bearer ${token}`,
      'x-school': h.a.subdomain,
      'x-device-id': TEST_DEVICE,
      ...(write ? { 'idempotency-key': randomUUID(), 'content-type': 'application/json' } : {}),
    },
    body: write ? '{}' : undefined,
  })
  await res.body?.cancel()
  return res.status
}

describe('an app session acts only as its activeRole', () => {
  it('teacher + admin and teacher + accountant reach nothing a teacher-only app session cannot', async () => {
    const routes = routeRegistrations(h.app.routes).filter((r) => {
      const access = declaredAccess(r.handlers[0])
      return (
        r.path.startsWith('/api/v1/') &&
        !r.path.startsWith('/api/v1/auth/') &&
        access !== undefined &&
        !['public', 'signed_in', 'platform'].includes(access)
      )
    })
    expect(routes.length).toBeGreaterThan(200)
    const problems: string[] = []
    const refusedForTeacher: string[] = []
    for (const r of routes) {
      const name = `${r.method} ${r.path}`
      const path = r.path.replace(/:([A-Za-z]+)(\{[^}]*\})?/g, ANY_ID)
      const teacher = await call(tokens.teacher, r.method, path)
      if (teacher === 401) problems.push(`${name}: the teacher-only session itself got 401`)
      if (teacher === 403) refusedForTeacher.push(name)
      for (const who of ['teacherAdmin', 'teacherAccountant'] as const) {
        const status = await call(tokens[who], r.method, path)
        if (teacher === 403 && status !== 403 && status !== 404) problems.push(`${name}: ${who} ${status}, teacher 403`)
        if (status < 400 && teacher >= 400) problems.push(`${name}: ${who} ${status}, teacher ${teacher}`)
      }
    }
    expect(problems).toEqual([])
    // The sweep really covers the desk routes: these are the admin's and the accountant's, refused to a teacher.
    expect(refusedForTeacher).toEqual(
      expect.arrayContaining([
        'PUT /api/v1/settings/permissions',
        'PUT /api/v1/settings/modules',
        'GET /api/v1/fees/concessions',
        'POST /api/v1/fees/counter/collect',
        'POST /api/v1/students',
      ]),
    )
    console.info(`role sweep: ${routes.length} routes; ${refusedForTeacher.length} refused to every app session here`)
  }, 300_000)
})
