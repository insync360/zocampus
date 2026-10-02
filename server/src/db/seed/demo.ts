// The seeded schools: the demo school, Aarambh Public School (server/db/seed/aarambh.json, exported from src/mock by
// `npm run seed:export`), and a small synthetic "Test School B", the second school for leak checks against the demo.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { migrationsDir } from '../migration-files'
import { seedDataSchema, type SeedData } from './data'
import { syntheticSchool } from './synthetic'

export const TEST_SCHOOL_B: SeedData = syntheticSchool({
  key: 'test-school-b',
  name: 'Test School B',
  students: 20,
  lifecycleState: 'uat',
})

/** server/db/seed/aarambh.json, validated. */
export function readAarambh(): SeedData {
  const file = join(dirname(migrationsDir()), 'seed', 'aarambh.json')
  return seedDataSchema.parse(JSON.parse(readFileSync(file, 'utf8')))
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
