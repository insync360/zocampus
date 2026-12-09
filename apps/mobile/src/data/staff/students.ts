// The teacher's Students tab: her students with their attendance, a student's profile (month attendance, latest marks,
// homework done, fee status when the school's field rule allows it), parents' leave requests to decide, and the parent
// message threads. Everything is read through the shared endpoint factories; the server scopes each list to the
// teacher's own sections, and the app never relies on hiding for security.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo, useRef } from 'react'
import { ApiError } from '@shared/api/client'
import type { ApiLeaveRequest, ApiStudentDays, LeaveStatus } from '@shared/attendance-office'
import type { ApiStudentFigure } from '@shared/dashboards'
import type { ApiSection, ApiStudent } from '@shared/people'
import type { ApiReportCard, ResultExam } from '@shared/report-cards'
import type { ApiThread, ThreadsPage } from '@shared/threads'
import { summariseMonth, type MonthSummary } from '../attendance'
import { dashboardsApi, examsApi, learningApi, officeApi, peopleApi } from '../client'
import { runWrite } from '../inbox'
import { useStaffMe } from './me'

export const STUDENTS_KEYS = {
  all: ['staff', 'students'] as const,
  roster: ['staff', 'students', 'roster'] as const,
  sections: ['staff', 'students', 'sections'] as const,
  figures: ['staff', 'students', 'figures'] as const,
  leave: ['staff', 'students', 'leave'] as const,
  days: (id: string, from: string, to: string) => ['staff', 'students', 'days', id, from, to] as const,
  results: (id: string) => ['staff', 'students', 'results', id] as const,
  homework: (sectionId: string) => ['staff', 'students', 'homework', sectionId] as const,
}

// ── Lists ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export const fullName = (s: Pick<ApiStudent, 'firstName' | 'lastName'>) =>
  [s.firstName, s.lastName].filter(Boolean).join(' ')

/** What the roster screen needs: the students (her sections), their sections, the year's figures and the leave requests. */
export function useTeacherRoster() {
  const students = useQuery({ queryKey: STUDENTS_KEYS.roster, queryFn: () => peopleApi.allStudents() })
  const sections = useQuery({ queryKey: STUDENTS_KEYS.sections, queryFn: () => peopleApi.sections() })
  // Figures and leave requests refine the list; they never block it (the pill shows "—" until they arrive).
  const figures = useQuery({ queryKey: STUDENTS_KEYS.figures, queryFn: () => dashboardsApi.students() })
  const leave = useQuery({ queryKey: STUDENTS_KEYS.leave, queryFn: () => officeApi.leave() })
  const status: 'error' | 'success' | 'pending' =
    students.isError || sections.isError ? 'error' : students.isSuccess && sections.isSuccess ? 'success' : 'pending'
  return {
    status,
    error: students.error ?? sections.error,
    refetch: () => {
      void students.refetch()
      void sections.refetch()
      void figures.refetch()
      void leave.refetch()
    },
    students: students.data ?? [],
    sections: sections.data ?? [],
    figures: figures.data,
    leave: leave.data ?? [],
    updatedAt: Math.max(students.dataUpdatedAt, sections.dataUpdatedAt),
  }
}

/** The sections that have students in the list, her own class first, then highest class first. */
export function teacherSections(
  students: readonly ApiStudent[],
  sections: readonly ApiSection[],
  staffId: string | null,
): ApiSection[] {
  const ids = new Set(students.map((s) => s.enrolment?.sectionId).filter((id): id is string => Boolean(id)))
  const own = (s: ApiSection) => Number(Boolean(staffId) && s.classTeacherId === staffId)
  return sections
    .filter((s) => ids.has(s.id))
    .sort((a, b) => own(b) - own(a) || b.classSortOrder - a.classSortOrder || a.label.localeCompare(b.label))
}

/** A section's students by roll number, filtered by a name or roll search. */
export function studentsOf(students: readonly ApiStudent[], sectionId: string, query: string): ApiStudent[] {
  const q = query.trim().toLowerCase()
  return students
    .filter((s) => s.enrolment?.sectionId === sectionId)
    .filter((s) => !q || fullName(s).toLowerCase().includes(q) || String(s.enrolment?.rollNo ?? '').startsWith(q))
    .sort((a, b) => (a.enrolment?.rollNo ?? 0) - (b.enrolment?.rollNo ?? 0))
}

export function figureOf(
  figures: { students: ApiStudentFigure[] } | undefined,
  id: string,
): ApiStudentFigure | undefined {
  return figures?.students.find((f) => f.studentId === id)
}

/** The web's attendance bands: 90 and over good, 75 to 90 attention, below 75 action. */
export const attendanceTone = (pct: number): 'good' | 'warn' | 'bad' =>
  pct >= 90 ? 'good' : pct >= 75 ? 'warn' : 'bad'

/** Students with a leave request waiting for a decision. */
export const pendingLeaveStudents = (leave: readonly ApiLeaveRequest[]): Set<string> =>
  new Set(leave.filter((l) => l.status === 'pending').map((l) => l.student.id))

/** Students whose parents wrote last and are waiting for an answer. */
export const waitingStudents = (threads: readonly ApiThread[] | undefined): Set<string> =>
  new Set((threads ?? []).filter((t) => t.waiting).map((t) => t.student.id))

// ── Field rule ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Whether the school's `fee_dues` field rule lets this session see fee status ("Teachers can see fee status"): from
 * /v1/me permissions.fields, as the web's useServerFieldRule. False while /v1/me is not in.
 */
export function useCanSeeFees(): boolean {
  const me = useStaffMe()
  return me.data?.permissions.fields.fee_dues === true
}

// ── Profile ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface MonthAttendance {
  summary: MonthSummary
  days: ApiStudentDays['days']
  leaves: ApiLeaveRequest[]
}

/** This month's register days for a student, with their leave requests (an absence under approved leave shows as leave). */
export function useStudentMonth(studentId: string, today: string) {
  const month = today.slice(0, 7)
  const from = `${month}-01`
  const days = useQuery({
    queryKey: STUDENTS_KEYS.days(studentId, from, today),
    queryFn: () => officeApi.studentDays(studentId, from, today),
  })
  const leaves = useQuery({
    queryKey: [...STUDENTS_KEYS.leave, studentId],
    queryFn: () => officeApi.leave({ studentId }),
  })
  const data = useMemo<MonthAttendance | undefined>(
    () =>
      days.data
        ? {
            summary: summariseMonth(days.data.days, leaves.data ?? [], month),
            days: days.data.days,
            leaves: leaves.data ?? [],
          }
        : undefined,
    [days.data, leaves.data, month],
  )
  return {
    status: days.status,
    error: days.error,
    refetch: days.refetch,
    data,
    month,
    leaves: leaves.data ?? [],
    leavesStatus: leaves.status,
    refetchLeaves: leaves.refetch,
  }
}

/** The student's latest published exam: the exam and the card's subject rows. Null when nothing is published. */
export function latestResult(results: { exam: ResultExam; card: ApiReportCard }[] | undefined) {
  if (!results?.length) return null
  return (
    [...results].sort(
      (a, b) =>
        (b.exam.publishedOn ?? '').localeCompare(a.exam.publishedOn ?? '') || b.exam.to.localeCompare(a.exam.to),
    )[0] ?? null
  )
}

export function useStudentMarks(studentId: string) {
  return useQuery({ queryKey: STUDENTS_KEYS.results(studentId), queryFn: () => examsApi.studentResults(studentId) })
}

/** How many of the section's homework the student's parents ticked done. */
export function useStudentHomework(sectionId: string | undefined, studentId: string) {
  const q = useQuery({
    queryKey: STUDENTS_KEYS.homework(sectionId ?? ''),
    queryFn: () => learningApi.sectionHomework(sectionId!),
    enabled: Boolean(sectionId),
  })
  const done = q.data ? q.data.homework.filter((h) => h.doneStudentIds?.includes(studentId)).length : 0
  return { status: q.status, error: q.error, refetch: q.refetch, done, total: q.data?.homework.length ?? 0 }
}

// ── Guardian contact ───────────────────────────────────────────────────────────────────────────────────────────────

/** A dialable number: E.164 as the API stores it, or a 10-digit Indian mobile (made +91 first). Anything else: null. */
export function dialNumber(phone: string | undefined | null): string | null {
  if (!phone) return null
  const compact = phone.replace(/[\s()-]/g, '')
  const e164 = /^\d{10}$/.test(compact) ? `+91${compact}` : compact
  return /^\+[1-9]\d{7,14}$/.test(e164) ? e164 : null
}
export const telUrl = (phone: string): string | null => {
  const n = dialNumber(phone)
  return n ? `tel:${n}` : null
}
export const whatsappUrl = (phone: string): string | null => {
  const n = dialNumber(phone)
  return n ? `https://wa.me/${n.slice(1)}` : null
}

// ── Leave decisions ────────────────────────────────────────────────────────────────────────────────────────────────

export type LeaveDecision = 'approved' | 'declined'

/** The server refused because the request is not pending any more (someone decided it first). */
export const isStaleDecision = (error: unknown) =>
  error instanceof ApiError && error.status === 409 && error.code === 'conflict'

/**
 * POST /v1/attendance/leave/:id/decision. One Idempotency-Key per request and decision until the server answers for
 * good (a retry after a timeout reuses it). A stale decision (409) refreshes the lists so the request shows as decided.
 */
export function useDecideLeave(): {
  /** Null: another decision is on its way, so this tap did nothing. */
  decide: (leave: ApiLeaveRequest, decision: LeaveDecision) => Promise<ApiLeaveRequest | null>
  deciding: string | null
} {
  const client = useQueryClient()
  const mutation = useMutation({
    mutationFn: ({ leave, decision }: { leave: ApiLeaveRequest; decision: LeaveDecision }) =>
      runWrite(`leave-decision ${leave.id} ${decision}`, (key) => officeApi.decideLeave(leave.id, { decision }, key)),
    onSettled: () => client.invalidateQueries({ queryKey: STUDENTS_KEYS.all }),
  })
  // A second tap in the same frame (before `deciding` re-renders) is refused here.
  const busy = useRef(false)
  const decide = useCallback(
    async (leave: ApiLeaveRequest, decision: LeaveDecision) => {
      if (busy.current) return null
      busy.current = true
      try {
        return await mutation.mutateAsync({ leave, decision })
      } finally {
        busy.current = false
      }
    },
    [mutation],
  )
  return { decide, deciding: mutation.isPending ? (mutation.variables?.leave.id ?? null) : null }
}

/** A request's status as the web words it (common: status.*). */
export const leaveStatusKey = (status: LeaveStatus) => `status.${status}` as const

// ── Messages ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Waiting threads first, then the most recent conversation; threads nobody has written in are left out. */
export function teacherThreads(page: ThreadsPage | undefined): ApiThread[] {
  return (page?.threads ?? [])
    .filter((t) => t.id)
    .sort(
      (a, b) => Number(b.waiting) - Number(a.waiting) || (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''),
    )
}
