// Telling the family when the class teacher decides a child's leave request (launch fix; PRD ATT-5). The parents get
// a bell item (notice.studentLeaveApproved / notice.studentLeaveDeclined) and a push on their devices, in their
// language, opening the child's attendance. Who: every parent account behind the child's guardians (by phone), the
// same people homework and the absent alert reach, so the parent who did not apply hears too. A guardian who has never
// signed in has no account and gets nothing yet.
//
// The bell items are written in the decision's own transaction (src/hr/notify.ts writeNotices); their pushes go through
// Prompt 15's sender (queueStaffPush / pushStaffNotices: the staff-notice-push job, or after the commit when the queue
// isn't running), so the one message gateway applies (channel push only: the UAT whitelist, the school's channels,
// message_log). No SMS or WhatsApp, so nothing is charged against the school's cap.
//
// A notice carries the child's first name and the leave's first day: never the reason or the family's note (which may
// be about the child's health).
import { sql } from 'drizzle-orm'
import type { ApiLeaveRequest } from '@shared/attendance-office'
import { pushLanguageOf, studentLeaveLink } from '@shared/notifications'
import { parentAccountsByPhone } from '../auth/push-recipients'
import type { SchoolScope } from '../db/school-scope'
import { writeNotices } from '../hr/notify'
import type { Clock } from '../lib/clock'

const OUTCOME = {
  approved: 'notice.studentLeaveApproved',
  declined: 'notice.studentLeaveDeclined',
} as const

/**
 * Bell items for a decided request: one per parent account of the child (two guardian records sharing a phone are one
 * parent; the primary guardian's language wins). Only a request that is now approved or declined: anything else (a
 * no-op) tells nobody. Dedupe student-leave:<id>:<decision>, so a replay adds nothing. Returns the ids added.
 */
export async function noticeStudentLeaveDecided(
  scope: SchoolScope,
  clock: Clock,
  leave: ApiLeaveRequest,
): Promise<string[]> {
  if (leave.status !== 'approved' && leave.status !== 'declined') return []
  const { rows: links } = await scope.tx.execute<{ phone: string; language: string }>(sql`
    SELECT g.phone, g.language
      FROM students s
      JOIN student_guardians sg ON sg.school_id = s.school_id AND sg.student_id = s.id
      JOIN guardians g ON g.school_id = sg.school_id AND g.id = sg.guardian_id
     WHERE s.id = ${leave.student.id} AND g.phone IS NOT NULL
     ORDER BY sg.is_primary DESC, g.id`)
  const accounts = await parentAccountsByPhone(scope, [...new Set(links.map((l) => l.phone))])
  const languageOf = new Map<string, string>()
  for (const l of links) if (!languageOf.has(l.phone)) languageOf.set(l.phone, l.language)
  const people = new Map<string, string>()
  for (const a of accounts) if (!people.has(a.userId)) people.set(a.userId, languageOf.get(a.phone) ?? 'en')
  return writeNotices(
    scope,
    clock,
    [...people].map(([userId, language]) => ({
      userId,
      key: OUTCOME[leave.status as keyof typeof OUTCOME],
      vars: { name: leave.student.firstName, date: leave.from },
      params: { requestId: leave.id, studentId: leave.student.id },
      link: studentLeaveLink(leave.student.id),
      dedupe: `student-leave:${leave.id}:${leave.status}`,
      language: pushLanguageOf(language),
    })),
    'att',
  )
}
