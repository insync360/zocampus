// The absent alert (Prompt 15; PRD ATT-8): after a register is submitted, the parents of each absent student get a
// notification in the bell and a push on their devices, in their language. WhatsApp, when the school switches it on,
// comes with Prompt 21's adapters.
//
// The job `absent-alert` carries { schoolId, registerId } (ids only, src/jobs/enqueue.ts). It:
//   1. reads the register's date and absent students through the AbsenceSource seam (./absence-source.ts);
//   2. finds each student's guardians (their phone and language) and the parent accounts behind those phones
//      (src/auth/push-recipients.ts): a guardian who has never signed in has no account and gets nothing yet;
//   3. writes one notification per parent per absent student, with the dedupe key absent:<date>:<student>, so a re-run
//      of the job (a retry, the register corrected, a second register the same day) never notifies anyone twice about
//      the same child on the same day;
//   4. pushes the items not pushed yet (./push.ts), through the gateway.
// A school that is read-only (suspended, offboarded) gets nothing: nobody marks registers there, and its tables refuse
// writes.
import { sql } from 'drizzle-orm'
import { isLifecycleState, isReadOnly } from '@shared/lifecycle'
import { absentAlertLink, pushLanguageOf } from '@shared/notifications'
import { parentAccountsByPhone } from '../auth/push-recipients'
import { withSchool, type SchoolScope } from '../db/school-scope'
import type { SchoolEnqueue } from '../jobs/enqueue'
import { isUuid, uuidv7 } from '../lib/uuid'
import type { AbsenceSource } from './absence-source'
import { pushNotifications, type PushDeps, type PushOutcome } from './push'

export interface AbsentAlertDeps extends PushDeps {
  absences: AbsenceSource
}

export type AbsentAlertResult =
  { skipped: 'no_register' | 'read_only' } | ({ absent: number; notified: number } & PushOutcome)

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** Puts the absent alert for a register on its queue, in the caller's transaction (the register submit). */
export function enqueueAbsentAlert(enqueue: SchoolEnqueue, scope: SchoolScope, registerId: string): Promise<string> {
  return enqueue(scope, 'absent-alert', { registerId })
}

export async function runAbsentAlert(
  deps: AbsentAlertDeps,
  schoolId: string,
  registerId: string,
): Promise<AbsentAlertResult> {
  const now = deps.clock.now()
  const written = await withSchool(deps.db, schoolId, async (scope) => {
    const { tx } = scope
    const school = await tx.execute<{ lifecycle_state: string }>(sql`SELECT lifecycle_state FROM schools`)
    const state = school.rows[0]?.lifecycle_state
    if (!state || !isLifecycleState(state) || isReadOnly(state)) return { skipped: 'read_only' as const }

    const register = await deps.absences.absentStudents(scope, registerId)
    if (!register) return { skipped: 'no_register' as const }
    if (!ISO_DATE.test(register.date)) throw new Error('absence source: the register date must be YYYY-MM-DD')
    const studentIds = [...new Set(register.studentIds)].filter(isUuid)
    if (!studentIds.length) return { absent: 0, notified: 0, ids: [] as string[] }

    // Each absent (active) student with each guardian's phone and language.
    const { rows: links } = await tx.execute<{
      student_id: string
      first_name: string
      phone: string
      language: string
    }>(sql`
      SELECT s.id AS student_id, s.first_name, g.phone, g.language
        FROM students s
        JOIN student_guardians sg ON sg.school_id = s.school_id AND sg.student_id = s.id
        JOIN guardians g ON g.school_id = sg.school_id AND g.id = sg.guardian_id
       WHERE s.id = ANY(${sql.param(studentIds)}::uuid[]) AND s.status = 'active'
       ORDER BY s.id, sg.is_primary DESC, g.id`)
    const accounts = await parentAccountsByPhone(scope, [...new Set(links.map((l) => l.phone))])
    const accountsByPhone = new Map<string, string[]>()
    for (const a of accounts) accountsByPhone.set(a.phone, [...(accountsByPhone.get(a.phone) ?? []), a.userId])

    // One item per (person, student): two guardian rows with the same phone are one parent. The primary guardian's
    // language wins when they differ.
    const items = new Map<string, { userId: string; studentId: string; name: string; language: string }>()
    for (const link of links) {
      for (const userId of accountsByPhone.get(link.phone) ?? []) {
        const key = `${userId}:${link.student_id}`
        if (!items.has(key)) {
          items.set(key, { userId, studentId: link.student_id, name: link.first_name, language: link.language })
        }
      }
    }
    const keys = [...items.values()].map((i) => ({ ...i, dedupe: `absent:${register.date}:${i.studentId}` }))
    let notified = 0
    if (keys.length) {
      const at = now.toISOString()
      const values = keys.map(
        (i) => sql`(${uuidv7(now.getTime())}::uuid, ${scope.schoolId}::uuid, ${i.userId}::uuid, 'notice.absent',
                    ${JSON.stringify({ name: i.name, date: register.date })}::jsonb,
                    ${JSON.stringify({ studentId: i.studentId, registerId })}::jsonb,
                    ${absentAlertLink(i.studentId)}, 'att', ${pushLanguageOf(i.language)}, ${i.dedupe},
                    ${at}::timestamptz)`,
      )
      const inserted = await tx.execute(sql`
        INSERT INTO notifications (id, school_id, user_id, title_key, title_vars, params, link, module, language,
                                   dedupe_key, created_at)
        VALUES ${sql.join(values, sql`, `)}
        ON CONFLICT (school_id, user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`)
      // New items only: a re-run notifies nobody again.
      notified = inserted.rowCount ?? 0
    }
    // The items for these students and people not pushed yet: the new ones, and any an earlier run wrote but didn't
    // get to push (it failed in between).
    const { rows: pending } = keys.length
      ? await tx.execute<{ id: string }>(sql`
          SELECT n.id FROM notifications n
            JOIN unnest(${sql.param(keys.map((k) => k.userId))}::uuid[], ${sql.param(keys.map((k) => k.dedupe))}::text[]) AS k(user_id, dedupe)
              ON n.user_id = k.user_id AND n.dedupe_key = k.dedupe
           WHERE n.pushed_at IS NULL`)
      : { rows: [] }
    return { absent: studentIds.length, ids: pending.map((p) => p.id), notified }
  })
  if (written.skipped) return { skipped: written.skipped }
  const push = await pushNotifications(deps, schoolId, written.ids)
  return { absent: written.absent, notified: written.notified, ...push }
}
