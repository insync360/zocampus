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
