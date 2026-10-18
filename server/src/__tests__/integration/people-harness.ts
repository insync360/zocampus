// Set-up for the People API tests (Prompt 9): the auth harness's three synthetic schools, with sign-ins for each role
// at school A and an admin at school B. School A has sections 1-A (class teacher T-001) and 2-A (T-002).
import { expect } from 'vitest'
import type { SchoolRole } from '@shared/auth'
import { seedSchoolUsers } from '../../db/seed/users'
import { Browser, createAuthHarness, lastCode, type Harness } from './auth-harness'

export const PASSWORD = 'correct horse battery'

export type Person =
  'admin' | 'principal' | 'teacher' | 'otherTeacher' | 'accountant' | 'counsellor' | 'frontOffice' | 'adminB'

export interface PeopleHarness {
  h: Harness
  /** Staff ids of the signed-in people (school A, except adminB). */
  staffIds: Record<Person, string>
  /** School A's sections: 1-A is the teacher's, 2-A the other teacher's. */
  sections: { own: string; other: string }
  as(person: Person): Promise<Browser>
  /** A parent at school A (the guardian with phoneA), signed in with a code. */
  asParent(): Promise<Browser>
  /** A fresh Idempotency-Key for a write. */
  key(): string
  /** Forgets every sign-in, so the next as() signs in again (after a test moves the clock past the sessions' life). */
  signInAgain(): void
  close(): Promise<void>
}

export async function createPeopleHarness(): Promise<PeopleHarness> {
  const h = await createAuthHarness()
  const hasher = h.runtime.deps.auth.hasher
  const people: Record<Person, { school: string; schoolId: string; employeeId: string; role: SchoolRole }> = {
    admin: { school: h.a.subdomain, schoolId: h.a.id, employeeId: 'N-001', role: 'admin' },
    principal: { school: h.a.subdomain, schoolId: h.a.id, employeeId: 'P-001', role: 'principal' },
    teacher: { school: h.a.subdomain, schoolId: h.a.id, employeeId: 'T-001', role: 'teacher' },
    otherTeacher: { school: h.a.subdomain, schoolId: h.a.id, employeeId: 'T-002', role: 'teacher' },
    // The accountant shares the principal's staff record (synthetic schools have four staff); a separate user.
    accountant: { school: h.a.subdomain, schoolId: h.a.id, employeeId: 'P-001', role: 'accountant' },
    // The counsellor and front office too (people of their own, without a staff link).
    counsellor: { school: h.a.subdomain, schoolId: h.a.id, employeeId: 'N-001', role: 'counsellor' },
    frontOffice: { school: h.a.subdomain, schoolId: h.a.id, employeeId: 'N-001', role: 'front_office' },
    adminB: { school: h.b.subdomain, schoolId: h.b.id, employeeId: 'N-001', role: 'admin' },
  }
  const emails = {} as Record<Person, string>
  const staffIds = {} as Record<Person, string>
  for (const [person, p] of Object.entries(people) as [Person, (typeof people)[Person]][]) {
    const { rows } = await h.db.pool.query<{ id: string; name: string }>(
      'SELECT id, name FROM staff WHERE school_id = $1 AND employee_id = $2',
      [p.schoolId, p.employeeId],
    )
    const email = `${person.toLowerCase()}@people.example`
    // The accountant, counsellor and front office are people of their own (no staff link: the record already has one).
    const staffId = ['accountant', 'counsellor', 'frontOffice'].includes(person) ? undefined : rows[0]!.id
    await seedSchoolUsers(
      h.appDb,
      p.schoolId,
      [{ name: `${rows[0]!.name} (${person})`, email, roles: [p.role], staffId, password: PASSWORD }],
      {
        hasher,
      },
    )
    emails[person] = email
    staffIds[person] = rows[0]!.id
  }
  const { rows } = await h.db.pool.query<{ id: string; teacher: string }>(
    'SELECT id, class_teacher_id AS teacher FROM sections WHERE school_id = $1',
    [h.a.id],
  )
  const sections = {
    own: rows.find((r) => r.teacher === staffIds.teacher)!.id,
    other: rows.find((r) => r.teacher === staffIds.otherTeacher)!.id,
  }

  const cookies = new Map<string, Map<string, string>>()
  const fresh = (school: string, jar?: Map<string, string>) => {
    const browser = new Browser(h.app, school)
    for (const [k, v] of jar ?? []) browser.cookies.set(k, v)
    return browser
  }
  let keys = 0
  return {
    h,
    staffIds,
    sections,
    async as(person) {
      const p = people[person]
      const known = cookies.get(person)
      if (known) return fresh(p.school, known)
      const browser = fresh(p.school)
      await browser.open()
      const r = await browser.post('/api/v1/auth/password/sign-in', { identifier: emails[person], password: PASSWORD })
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      cookies.set(person, new Map(browser.cookies))
      return browser
    },
    async asParent() {
      const known = cookies.get('parent')
      if (known) return fresh(h.a.subdomain, known)
      const browser = fresh(h.a.subdomain)
      await browser.open()
      expect((await browser.post('/api/v1/auth/otp/request', { phone: h.phoneA })).status).toBe(202)
      const r = await browser.post('/api/v1/auth/otp/verify', { phone: h.phoneA, code: lastCode(h, h.phoneA) })
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      cookies.set('parent', new Map(browser.cookies))
      return browser
    },
    key: () => `00000000-0000-4000-9000-${String(++keys).padStart(12, '0')}`,
    signInAgain: () => cookies.clear(),
    close: () => h.close(),
  }
}
