// The seeded schools: the demo school, Aarambh Public School (server/db/seed/aarambh.json, exported from src/mock by
// `npm run seed:export`), and a small synthetic "Test School B", the second school for leak checks against the demo.
import { DEFAULT_LEAVE_TYPES } from '@shared/hr'
import { seedDataSchema, type SeedData } from './data'
import { readAarambhJson } from './seed-files'
import { syntheticSchool } from './synthetic'

/** A real school being onboarded (Prompt 7): Draft, with its plan recorded (₹10,000 a month) and no admin yet. */
export const TEST_SCHOOL_B: SeedData = (() => {
  const data = syntheticSchool({ key: 'test-school-b', name: 'Test School B', students: 20, lifecycleState: 'draft' })
  return {
    ...data,
    school: { ...data.school, plan: 'monthly', monthlyPricePaise: 1_000_000 },
    // Prompt 28, kept minimal: one leave request and one claim waiting, so the leak checks against the demo have a
    // second school's rows to try to reach. Its leave types are the defaults (none written), its balances the quota.
    leaveTypes: DEFAULT_LEAVE_TYPES.map((t) => ({
      code: t.code,
      name: t.name,
      paid: t.paid,
      ...(t.quotaHalfDays !== null ? { quotaHalfDays: t.quotaHalfDays } : {}),
      carryForwardMaxHalfDays: t.carryForwardMaxHalfDays,
      sortOrder: t.sortOrder,
    })),
    staffLeaveRequests: [
      {
        key: 'lv-b1',
        staffKey: 'stf-t1',
        typeCode: 'CL',
        firstDay: '2026-09-21',
        lastDay: '2026-09-21',
        reason: 'Personal work',
        status: 'pending' as const,
        appliedOn: '2026-09-10',
      },
    ],
    // Prompt 29, kept minimal: each person's salary structure since the year opened, so a run has someone to pay.
    salaryStructures: data.staff.map((s) => ({
      staffKey: s.key,
      templateKey: s.type === 'teaching' ? 'tgt' : 'office',
      effectiveMonth: '2026-04',
      basicPay: s.basicPay ?? 30_000,
    })),
    staffClaims: [
      {
        number: 1,
        staffKey: 'stf-t2',
        type: 'travel' as const,
        amount: 480,
        expenseDate: '2026-09-08',
        description: 'Bus fare to the cluster training',
        status: 'submitted' as const,
        submittedOn: '2026-09-09',
      },
    ],
  }
})()

/**
 * server/db/seed/aarambh.json, validated (embedded in the production build: ./seed-files). Aarambh is the demo school
 * (schools.is_demo, PLAT-8): the one tenant where v1.1 modules stay on.
 */
export function readAarambh(): SeedData {
  // Validated here, and returned as written (the loader parses it again; some fields are compact lines it expands).
  const raw = JSON.parse(readAarambhJson()) as SeedData
  seedDataSchema.parse(raw)
  const data = raw
  // Live since the start of the 2026-27 academic year (the mock school's year).
  return {
    ...data,
    school: { ...data.school, isDemo: true, goLiveOn: '2026-04-01' },
    // Prompt 35: every seeded guardian has agreed to the optional uses, except the Sharma family (the demo's parent
    // sign-in), who are asked at their first sign-in. The grievance officer is a made-up contact.
    privacy: {
      consent: { mode: 'granted', unanswered: ['gdn-suresh', 'gdn-kavita'] },
      officer: { name: 'Meera Nair (Principal)', email: 'privacy@aarambh.edu.in' },
    },
  }
}

export class SeedRefusedError extends Error {
  override name = 'SeedRefusedError'
}

/**
 * Which schools a seed run loads. By default both, and only for development or tests (NODE_ENV must say so, and
 * never on RDS, where the rds_iam role exists). `demoSchoolOnly` loads just Aarambh, the permanent demo tenant
 * (PLAT-8), and is allowed anywhere, staging and production included, because it is asked for explicitly.
 */
export function seedSchools({
  nodeEnv,
  onRds,
  demoSchoolOnly,
}: {
  nodeEnv: string | undefined
  onRds: boolean
  demoSchoolOnly: boolean
}): SeedData[] {
  if (demoSchoolOnly) return [readAarambh()]
  if (nodeEnv !== 'development' && nodeEnv !== 'test') {
    throw new SeedRefusedError(
      'Seeding Test School B needs NODE_ENV=development or test; use --demo-school-only for the demo school alone.',
    )
  }
  if (onRds) {
    throw new SeedRefusedError(
      'Refusing to seed Test School B on RDS; use --demo-school-only for the demo school alone.',
    )
  }
  return [readAarambh(), TEST_SCHOOL_B]
}

/**
 * Whether the demo school's people may get sign-ins (DEMO_STAFF_PASSWORD) on this run: locally (development or test,
 * not on RDS), and on staging (APP_ENV=staging), whose Parameter Store alone holds the password. Never in production:
 * a password set there stops the seed rather than being ignored silently.
 */
export function demoSignInsAllowed({
  nodeEnv,
  appEnv,
  onRds,
  password,
}: {
  nodeEnv: string | undefined
  appEnv: string | undefined
  onRds: boolean
  password: string | undefined
}): boolean {
  if (!password) return false
  if (appEnv === 'production') {
    throw new SeedRefusedError('DEMO_STAFF_PASSWORD is set in production: demo sign-ins exist on staging only.')
  }
  if (password.length < 10) throw new SeedRefusedError('DEMO_STAFF_PASSWORD must be at least 10 characters')
  const local = (nodeEnv === 'development' || nodeEnv === 'test') && !onRds
  return local || appEnv === 'staging'
}

/**
 * Whether this run may create the local demo platform owner (DEMO_PLATFORM_PASSWORD): only in local development or
 * tests, on a local database. Never on staging or production, never on RDS, never through the ops tunnel: a real
 * environment's first owner comes from scripts/ops/create-platform-owner.sh (a one-time enrolment link), so nobody's
 * password or authenticator secret ever sits in an environment variable there. A password set anywhere else stops the
 * seed before it changes a row, rather than being ignored silently.
 */
export function demoPlatformOwnerAllowed({
  nodeEnv,
  appEnv,
  onRds,
  remote,
  password,
}: {
  nodeEnv: string | undefined
  appEnv: string | undefined
  onRds: boolean
  /** Connected through the ops tunnel (SEED_DB_AUTH=password). */
  remote: boolean
  password: string | undefined
}): boolean {
  if (!password) return false
  const local =
    (nodeEnv === 'development' || nodeEnv === 'test') &&
    !onRds &&
    !remote &&
    (appEnv === undefined || appEnv === '' || appEnv === 'local' || appEnv === 'development')
  if (!local) {
    throw new SeedRefusedError(
      'DEMO_PLATFORM_PASSWORD is set outside local development: the demo platform owner is local-only. On a real ' +
        'environment, create the first owner with scripts/ops/create-platform-owner.sh.',
    )
  }
  return true
}
