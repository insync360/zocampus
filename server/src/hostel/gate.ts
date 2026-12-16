// The school's Hostel switch (Settings -> Modules). can() never reads it, so every hostel route calls
// requireHostelOn first, as the admissions routes do (src/admissions/leads.ts requireAdmissionsOn).
import { sql } from 'drizzle-orm'
import { effectiveModules, parseModuleSwitches } from '@shared/modules'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'

/** Whether the school has Hostel on (a real school only once its admin switched it on). */
export async function hostelOn({ tx }: SchoolScope): Promise<boolean> {
  const { rows } = await tx.execute<{ modules: unknown; is_demo: boolean }>(
    sql`SELECT settings -> 'modules' AS modules, is_demo FROM schools`,
  )
  const row = rows[0]
  return row ? effectiveModules(parseModuleSwitches(row.modules), row.is_demo).hos : false
}

/** 409 module_unavailable unless the school has Hostel on. */
export async function requireHostelOn(scope: SchoolScope): Promise<void> {
  if (!(await hostelOn(scope))) {
    throw new AppError('module_unavailable', 'Hostel is switched off for this school.', {
      details: { modules: ['hos'] },
    })
  }
}
