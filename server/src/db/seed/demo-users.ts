// The demo school's people who can sign in locally (Prompt 5), matching the six demo users in README.md:
//   Suresh Sharma (parent: his mock guardian phone, a code from the log or /api/dev/outbox),
//   Priya (teacher), Meera (principal), Ramesh (admin, and admissions counsellor in the mock, so he has two roles to
//   switch between), Shalini (accountant), Mary (non-teaching staff): their email or phone + DEMO_STAFF_PASSWORD;
// plus one platform owner (DEMO_PLATFORM_EMAIL / DEMO_PLATFORM_PASSWORD / DEMO_PLATFORM_TOTP_SECRET).
// Development and tests only; the passwords come from the local .env, never from the repository.
import type { SchoolRole } from '@shared/auth'
import { toE164 } from './load'
import type { SeedData } from './data'
import { seedId } from './ids'
import type { SeedUser } from './users'

const DEMO_STAFF: { key: string; roles: SchoolRole[] }[] = [
  { key: 'stf-priya', roles: ['teacher'] },
  { key: 'stf-meera', roles: ['principal'] },
  { key: 'stf-ramesh', roles: ['admin', 'counsellor'] },
  { key: 'stf-shalini', roles: ['accountant'] },
  { key: 'stf-mary', roles: ['staff'] },
]
const DEMO_PARENT = 'gdn-suresh'

/** The demo people; without a password (the platform's demo reset) their passwords are left as they are. */
export function demoUsers(data: SeedData, password?: string): SeedUser[] {
  const schoolKey = data.school.key
  const staff = DEMO_STAFF.map(({ key, roles }) => {
    const s = data.staff.find((x) => x.key === key)
    if (!s) throw new Error(`Demo staff ${key} is missing from the seed file`)
    return {
      name: s.name,
      email: s.email ?? null,
      phone: s.phone ? toE164(s.phone) : null,
      roles,
      staffId: seedId(schoolKey, `staff:${key}`),
      ...(password ? { password } : {}),
    }
  })
  const g = data.guardians.find((x) => x.key === DEMO_PARENT)
  if (!g) throw new Error(`Demo parent ${DEMO_PARENT} is missing from the seed file`)
  // No password: parents sign in with a code.
  const parent: SeedUser = { name: g.name, phone: toE164(g.phone), roles: ['parent'] }
  return [...staff, parent]
}
