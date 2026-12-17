// Telling the family when a boarder is marked absent at the night roll call (Hostel, Task 10; spec "Night roll call").
// A copy of src/attendance/leave-notify.ts: every parent account behind the child's guardians (by phone) gets a bell
// item (notice.hostelAbsent) and a push on their devices, in their language. A guardian who has never signed in has no
// account and gets nothing yet.
//
// The bell items are written in the roll call's own transaction (src/hr/notify.ts writeNotices); their pushes go
// through Prompt 15's sender after the commit (queueStaffPush / pushAfter), so the one message gateway applies (channel
// push only: the UAT whitelist, the staging allowlist, the school's channels, message_log). No SMS or WhatsApp.
//
// One notice per child per night (dedupe hostel-absent:<night>:<studentId>): a replay, a resubmit or a correction that
// marks the child absent again adds nothing; a correction from absent to present sends nothing; a correction to absent
// sends the one notice the night hasn't sent yet. A child on approved leave that date is never told about. It carries the child's first name and the night's date, nothing else.
import { sql } from 'drizzle-orm'
import { hostelAbsentLink, pushLanguageOf } from '@shared/notifications'
import { approvedLeave } from '../attendance/leave'
import { parentAccountsByPhone } from '../auth/push-recipients'
import type { SchoolScope } from '../db/school-scope'
import { writeNotices, type Notice } from '../hr/notify'
import type { Clock } from '../lib/clock'
import { uuidArray } from '../people/common'

/** Bell items for each boarder marked absent on a submitted roll call. Returns the ids actually added. */
export async function noticeHostelAbsences(scope: SchoolScope, clock: Clock, rollcallId: string): Promise<string[]> {
  const { rows } = await scope.tx.execute<{ student_id: string; first_name: string; night: string }>(sql`
    SELECT m.student_id, s.first_name, rc.night::text AS night
      FROM hostel_rollcall_marks m
      JOIN hostel_rollcalls rc ON rc.school_id = m.school_id AND rc.id = m.rollcall_id
      JOIN students s ON s.school_id = m.school_id AND s.id = m.student_id
     WHERE m.rollcall_id = ${rollcallId} AND m.mark = 'absent' AND rc.status = 'submitted'
     ORDER BY m.student_id`)
  // Never for a child on approved leave that date (the roll call stores them on_leave; this holds even if it didn't).
  const night = rows[0]?.night
  const leave = night
    ? new Set(
        (
          await approvedLeave(
            scope,
            rows.map((a) => a.student_id),
            night,
          )
        ).map((l) => l.studentId),
      )
    : new Set<string>()
  const absent = rows.filter((a) => !leave.has(a.student_id))
  if (absent.length === 0) return []
  const { rows: links } = await scope.tx.execute<{ student_id: string; phone: string; language: string }>(sql`
    SELECT sg.student_id, g.phone, g.language
      FROM student_guardians sg
      JOIN guardians g ON g.school_id = sg.school_id AND g.id = sg.guardian_id
     WHERE sg.student_id = ANY(${uuidArray(absent.map((a) => a.student_id))}) AND g.phone IS NOT NULL
     ORDER BY sg.student_id, sg.is_primary DESC, g.id`)
  const accounts = await parentAccountsByPhone(scope, [...new Set(links.map((l) => l.phone))])
  const notices: Notice[] = []
  for (const child of absent) {
    // Two guardian records sharing a phone are one parent; the primary guardian's language wins.
    const languageOf = new Map<string, string>()
    for (const l of links) {
      if (l.student_id === child.student_id && !languageOf.has(l.phone)) languageOf.set(l.phone, l.language)
    }
    const people = new Map<string, string>()
    for (const a of accounts) {
      const language = languageOf.get(a.phone)
      if (language !== undefined && !people.has(a.userId)) people.set(a.userId, language)
    }
    for (const [userId, language] of people) {
      notices.push({
        userId,
        key: 'notice.hostelAbsent',
        vars: { firstName: child.first_name, date: child.night },
        params: { studentId: child.student_id, rollcallId, night: child.night },
        link: hostelAbsentLink(child.student_id),
        dedupe: `hostel-absent:${child.night}:${child.student_id}`,
        language: pushLanguageOf(language),
      })
    }
  }
  return writeNotices(scope, clock, notices, 'hos')
}
