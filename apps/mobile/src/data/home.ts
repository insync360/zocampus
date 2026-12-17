// What the Home tab reads for the selected child. Each section has its own query, so one slow or failed read leaves
// the rest on screen, and every key starts with childKey(childId): switching child never shows the other's data.
//
// - attendance and leave: src/data/attendance.ts (shared with the Attendance tab, so one fetch serves both)
// - fees: GET /v1/fees/accounts/:studentId (a child with no account yet reads as null: "Not set up yet")
// - homework: GET /v1/homework/child/:studentId, newest first
// - circulars: GET /v1/circulars/inbox, the unread ones addressed to this child
// - this week: GET /v1/calendar for today and the next six days
// - marks: GET /v1/students/:id/results, the latest published exam (none yet reads as null)
// - hostel: GET /v1/hostel/children/:studentId, the child's building, room and bed (a day scholar, or Hostel off, null)
import { useQuery } from '@tanstack/react-query'
import { ApiError } from '@shared/api/client'
import type { ApiInboxCircular } from '@shared/circulars'
import type { ApiFeeAccount } from '@shared/fee-setup'
import type { GradingSchemeKey } from '@shared/exams'
import type { ApiHomework, LearningRefs } from '@shared/learning'
import type { ApiReportCard, ResultExam } from '@shared/report-cards'
import { useCalendarEntries } from './calendar'
import { childKey } from './children'
import { commsApi, examsApi, feesApi, hostelApi, learningApi } from './client'
import { addDays } from './today'

/** A read the API refuses or doesn't have for this child ("not theirs", "not set up", "not published") is an empty section. */
async function orNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read()
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404 || error.status === 409)) return null
    throw error
  }
}

export function useFeeAccount(childId: string) {
  return useQuery({
    queryKey: childKey(childId, 'home', 'fees'),
    queryFn: () => orNull(() => feesApi.account(childId)),
  })
}

export interface FeeSummary {
  /** Paise still to pay across the instalments. */
  duePaise: number
  nextDue: { dueDate: string; name: string } | null
  overdue: boolean
}

/** The fees tile: what is due, the next instalment not yet paid, and whether any is overdue. */
export function feeSummary(account: Pick<ApiFeeAccount, 'instalments'>): FeeSummary {
  const open = account.instalments.filter((i) => i.status !== 'paid')
  const next = open[0]
  return {
    duePaise: account.instalments.reduce((sum, i) => sum + i.remainingPaise, 0),
    nextDue: next ? { dueDate: next.dueDate, name: next.name } : null,
    overdue: account.instalments.some((i) => i.status === 'overdue'),
  }
}

export function useLatestHomework(childId: string) {
  return useQuery({
    queryKey: childKey(childId, 'home', 'homework'),
    queryFn: async () => {
      const list = await learningApi.childHomework(childId)
      const homework: ApiHomework | undefined = list.homework[0]
      return homework ? { homework, subject: subjectName(list.refs, homework.subjectId) } : null
    },
  })
}

function subjectName(refs: LearningRefs, subjectId: string): string {
  const s = refs.subjects.find((x) => x.id === subjectId)
  return s?.shortName ?? s?.name ?? ''
}

export function useLatestUnreadCircular(childId: string) {
  return useQuery({
    queryKey: childKey(childId, 'home', 'circular'),
    queryFn: async (): Promise<ApiInboxCircular | null> => {
      const inbox = await commsApi.inbox()
      return (
        inbox.entries
          .filter((e) => e.unread && e.studentIds.includes(childId))
          .sort((a, b) => b.sentAt.localeCompare(a.sentAt))[0] ?? null
      )
    },
  })
}

/** Today and the next six days. */
export function useWeekCalendar(childId: string, today: string) {
  return useCalendarEntries(childId, today, addDays(today, 6))
}

export interface LatestMarks {
  exam: ResultExam
  card: ApiReportCard
  /** The school's grading scheme, for the grade pill's tone (as on Learning's Marks). */
  scheme: GradingSchemeKey
}

export function useLatestMarks(childId: string) {
  return useQuery({
    queryKey: childKey(childId, 'home', 'marks'),
    queryFn: async (): Promise<LatestMarks | null> => {
      const results = await orNull(() => examsApi.studentResults(childId))
      const latest = results?.results.at(-1)
      return latest ? { exam: latest.exam, card: latest.card, scheme: results?.gradingScheme ?? 'cbse' } : null
    },
  })
}

/** Where the child sleeps, for a current boarder: { buildingName, roomNumber, bedLabel }, or null. */
export function useHostelLine(childId: string) {
  return useQuery({
    queryKey: childKey(childId, 'home', 'hostel'),
    queryFn: async () => (await orNull(() => hostelApi.childLine(childId)))?.hostel ?? null,
    staleTime: 5 * 60_000,
  })
}
