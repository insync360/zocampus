// Shared set-up for the sign-in integration tests: the real app against a throwaway schema with three schools, and a
// tiny "browser" that keeps cookies and sends the CSRF header like the app's API client.
import { createApp, type App } from '../../app'
import { guardians, studentGuardians } from '../../db/core-schema'
import { createDatabase, type Database } from '../../db/pool'
import { createPlatformDatabase, withSchool, type PlatformDatabase } from '../../db/school-scope'
import { loadSchool } from '../../db/seed/load'
import { syntheticSchool } from '../../db/seed/synthetic'
import { uuidv7 } from '../../lib/uuid'
import {
  createTestRuntime,
  createTestSchema,
  type TestDatabase,
  type TestRuntime,
  type TestRuntimeOptions,
} from './test-db'

export const DAY_MS = 24 * 3600 * 1000

export interface SchoolFixture {
  id: string
  subdomain: string
  name: string
}

export interface Harness {
  db: TestDatabase
  runtime: TestRuntime
  app: App
  appDb: Database
  platformDb: PlatformDatabase
  a: SchoolFixture
  b: SchoolFixture
  c: SchoolFixture
  /** A guardian phone at school A only. */
  phoneA: string
  /** A guardian phone at school B only. */
  phoneB: string
  /** A phone held by guardians at both A and C (the school picker). */
  sharedPhone: string
  close(): Promise<void>
}

/**
 * Sign-in doesn't await its sends (a response must not reveal them), and every send now goes through the message
 * gateway, which reads the school's policy first. So a test that reads the outbox right after a request waits for the
 * gateway's in-flight sends here, as if the message had arrived.
 */
export function settlingSends(app: App, runtime: TestRuntime): App {
  const request = app.request.bind(app)
  app.request = (async (...args: Parameters<App['request']>) => {
    const res = await request(...args)
    await runtime.deps.messaging.gateway.idle()
    return res
  }) as App['request']
  return app
}

export async function createAuthHarness(options: TestRuntimeOptions = {}): Promise<Harness> {
  const db = await createTestSchema()
  const runtime = createTestRuntime(db, options)
  const app = settlingSends(createApp(runtime.deps), runtime)
  const appDb = createDatabase(db.appPool)
  const platformDb = createPlatformDatabase(db.platformPool)
  const load = async (key: string, name: string) => {
    const r = await loadSchool(appDb, platformDb, syntheticSchool({ key, name, students: 4, lifecycleState: 'live' }))
    return { id: r.schoolId, subdomain: key, name }
  }
  const a = await load('auth-a', 'Auth School A')
  const b = await load('auth-b', 'Auth School B')
  const c = await load('auth-c', 'Auth School C')
  const phoneOf = async (schoolId: string, offset: number) => {
    const { rows } = await db.pool.query<{ phone: string }>(
      'SELECT phone FROM guardians WHERE school_id = $1 ORDER BY phone OFFSET $2 LIMIT 1',
      [schoolId, offset],
    )
    return rows[0]!.phone
  }
  const phoneA = await phoneOf(a.id, 0)
  const sharedPhone = await phoneOf(a.id, 1)
  const phoneB = await phoneOf(b.id, 0)
  // The same parent at school C: a guardian row there with A's second phone, linked to a C student.
  await withSchool(appDb, c.id, async ({ tx, schoolId }) => {
    const [student] = await tx.select({ id: studentGuardians.studentId }).from(studentGuardians).limit(1)
    const id = uuidv7()
    await tx.insert(guardians).values({ id, schoolId, name: 'Shared Parent', phone: sharedPhone, language: 'en' })
    await tx.insert(studentGuardians).values({ schoolId, studentId: student!.id, guardianId: id, relation: 'father' })
  })
  return {
    db,
    runtime,
    app,
    appDb,
    platformDb,
    a,
    b,
    c,
    phoneA,
    phoneB,
    sharedPhone,
    async close() {
      await runtime.close()
      await db.drop()
    },
  }
}

export interface Reply<T = Record<string, unknown>> {
  status: number
  body: T
  headers: Headers
}

/** Keeps cookies between requests and sends the CSRF header, like the app's API client. */
export class Browser {
  readonly cookies = new Map<string, string>()

  constructor(
    private readonly app: App,
    public school?: string,
  ) {}

  async request<T = Record<string, unknown>>(
    method: string,
    path: string,
    body?: unknown,
    options: { csrf?: boolean; headers?: Record<string, string>; school?: string | null } = {},
  ): Promise<Reply<T>> {
    const headers: Record<string, string> = { ...options.headers }
    const school = options.school === undefined ? this.school : options.school
    if (school) headers['x-school'] = school
    if (this.cookies.size) headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    const csrf = this.cookies.get('sos_csrf')
    if (options.csrf !== false && csrf && method !== 'GET') headers['x-csrf-token'] = csrf
    if (body !== undefined) headers['content-type'] = 'application/json'
    const res = await this.app.request(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';')
      const index = pair!.indexOf('=')
      const name = pair!.slice(0, index)
      const value = pair!.slice(index + 1)
      if (/max-age=0/i.test(line) || !value) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
    const text = await res.text()
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as T, headers: res.headers }
  }

  get<T = Record<string, unknown>>(path: string, options?: Parameters<Browser['request']>[3]) {
    return this.request<T>('GET', path, undefined, options)
  }

  post<T = Record<string, unknown>>(path: string, body?: unknown, options?: Parameters<Browser['request']>[3]) {
    return this.request<T>('POST', path, body ?? {}, options)
  }

  /** The app's first call: learns the school and receives the CSRF cookie. */
  async open() {
    return this.get('/api/v1/auth/school')
  }
}

/** The newest code the log sender "sent" to this phone or email. */
export function lastCode(h: Harness, to: string): string | undefined {
  return h.runtime.deps.auth.outbox?.latest(to)?.code
}

export function lastLink(h: Harness, to: string): string | undefined {
  return h.runtime.deps.auth.outbox?.latest(to)?.link
}

export async function auditActions(h: Harness, schoolId: string): Promise<string[]> {
  const { rows } = await h.db.pool.query<{ action: string }>(
    `SELECT action FROM audit_log WHERE school_id = $1 AND action LIKE 'auth.%' ORDER BY occurred_at, id`,
    [schoolId],
  )
  return rows.map((r) => r.action)
}

export async function staffIdByEmployee(h: Harness, schoolId: string, employeeId: string): Promise<string> {
  const { rows } = await h.db.pool.query<{ id: string }>(
    'SELECT id FROM staff WHERE school_id = $1 AND employee_id = $2',
    [schoolId, employeeId],
  )
  return rows[0]!.id
}
