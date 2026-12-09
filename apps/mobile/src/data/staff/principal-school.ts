// The principal's People, Money and Academics tabs: what each reads and the few things each may do. Everything comes
// through the shared endpoint factories (the same ones the web uses); the server scopes every list, and an action is
// offered only if /v1/me `permissions.actions` allows it (hiding is never the security: the API checks can() again).
//   People   students (filters all / below 75% / absent today / fee pending, class filter), staff (check-in today,
//            year attendance, leave balance), and deciding a staff leave request (hr.leave.decide)
//   Money    summary tiles, defaulters, the outstanding and collection reports, and fee reminders: an estimate first,
//            then a send with one Idempotency-Key per send (finance.remind). Expenses are not here (Ruling S-R3).
//   Academics syllabus plans by gap (behind / not updated this week) with "Nudge teacher" (academics.syllabus.nudge),
//            exams with their status, and a published exam's class averages and analysis.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo, useRef } from 'react'
import { ApiError, newIdempotencyKey } from '@shared/api/client'
import type { ApiStudentFigure, ApiStudentFigures } from '@shared/dashboards'
import { isBelowThreshold } from '@shared/dashboards'
import type { ApiAbsentee } from '@shared/attendance-office'
import type { ExamStatus, ApiExam, ApiPaper } from '@shared/exams'
import { reminderKeys } from '@shared/fee-reminder-send'
import type { ReminderSendChannel } from '@shared/fee-reports'
import { type ApiLeaveBalance, type ApiStaffLeaveRequest, type ApiLeaveType, halfDaysToDays } from '@shared/hr'
import { isBehind, isStale, type ApiSyllabusPlan } from '@shared/learning'
import type { ApiSection, ApiStaff, ApiStudent } from '@shared/people'
import { dashboardsApi, examsApi, feesApi, hrApi, learningApi, officeApi, peopleApi } from '../client'
import { runWrite, useToday } from '../inbox'
import { useStaffMe } from './me'
import { fullName } from './students'

export const PRINCIPAL_KEYS = {
  all: ['staff', 'principal'] as const,
  students: ['staff', 'principal', 'students'] as const,
  sections: ['staff', 'principal', 'sections'] as const,
  figures: ['staff', 'principal', 'figures'] as const,
  absent: (date: string) => ['staff', 'principal', 'absent', date] as const,
  staff: ['staff', 'principal', 'staff'] as const,
  staffFigures: ['staff', 'principal', 'staff-figures'] as const,
  staffToday: (date: string) => ['staff', 'principal', 'staff-today', date] as const,
  balances: ['staff', 'principal', 'balances'] as const,
  leaveRequests: ['staff', 'principal', 'leave-requests'] as const,
  summary: ['staff', 'principal', 'money', 'summary'] as const,
  defaulters: ['staff', 'principal', 'money', 'defaulters'] as const,
  outstanding: ['staff', 'principal', 'money', 'outstanding'] as const,
  collections: ['staff', 'principal', 'money', 'collections'] as const,
  channels: ['staff', 'principal', 'money', 'channels'] as const,
  plans: ['staff', 'principal', 'plans'] as const,
  exams: ['staff', 'principal', 'exams'] as const,
  analysis: (examId: string) => ['staff', 'principal', 'analysis', examId] as const,
}

// ── Permissions ──────────────────────────────────────────────────────────────────────────────────────────────────────

export type PrincipalAction =
  | 'finance.remind'
  | 'hr.leave.decide'
  | 'academics.syllabus.nudge'
  // Today (lane P1): claims, marks moderation and circulars.
  | 'hr.claims.decide'
  | 'academics.marks.approve'
  | 'communication.circulars.manage'

/** Whether /v1/me says this session may take the action. False while /v1/me is not in. */
export function useMay(action: PrincipalAction): boolean {
  const me = useStaffMe()
  return me.data?.permissions.actions.includes(action) === true
}

/**
 * Whether /v1/me gives this role View on a module (hr, fin, aca): true or false, null while /v1/me is not in. A call
 * to a module the role may not read is never made (the API would refuse it anyway).
 */
export function useCanView(module: 'hr' | 'fin' | 'aca'): boolean | null {
  const me = useStaffMe()
  if (!me.data) return null
  return me.data.permissions.modules[module]?.includes('view') === true
}

type Settled = { status: 'pending' | 'error' | 'success'; error: unknown }
/** A group that is not allowed settles as an empty success (its screen says "not shown for your role"); unknown waits. */
const gated = (allowed: boolean | null, state: Settled): Settled =>
  allowed === null ? { status: 'pending', error: null } : allowed ? state : { status: 'success', error: null }

/** A query set's overall state for <Loadable>: error if any required one failed, success once all are in. */
export function settle(...queries: { status: 'pending' | 'error' | 'success'; error: unknown }[]): {
  status: 'pending' | 'error' | 'success'
  error: unknown
} {
  const failed = queries.find((q) => q.status === 'error')
  if (failed) return { status: 'error', error: failed.error }
  return { status: queries.every((q) => q.status === 'success') ? 'success' : 'pending', error: null }
}

// ── People: students ──────────────────────────────────────────────────────────────────────────────────────────────────

export const STUDENT_FILTERS = ['all', 'below75', 'absent', 'fees'] as const
export type StudentFilter = (typeof STUDENT_FILTERS)[number]

/** `?filter=` as a deep link gives it; anything unknown reads as "all". */
export const parseStudentFilter = (raw: string | undefined | null): StudentFilter =>
  raw === 'below75' || raw === 'absent' || raw === 'fees' ? raw : 'all'

const classOf = (s: ApiStudent) => s.enrolment?.section.label ?? ''
const natural = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })

/** The class-sections the list holds, in class order. */
export const studentClasses = (students: readonly ApiStudent[]): string[] =>
  [...new Set(students.map(classOf).filter(Boolean))].sort(natural)

/** `?class=` as a deep link gives it: a class the list holds, else none ("All classes"). */
export const parseClass = (raw: string | undefined | null, classes: readonly string[]): string | null =>
  raw && classes.includes(raw) ? raw : null

export interface StudentLists {
  everyone: ApiStudent[]
  lists: Record<StudentFilter, ApiStudent[]>
}

/**
 * The students per chip, inside the chosen class. A student with no register day is never "below 75%"; a student whose
 * fee status is unknown (the school's rule hides it, or no account) is never counted as fee pending.
 */
export function studentLists(
  students: readonly ApiStudent[],
  figures: ApiStudentFigures | undefined,
  absentIds: ReadonlySet<string>,
  className: string | null,
): StudentLists {
  const byId = new Map<string, ApiStudentFigure>((figures?.students ?? []).map((f) => [f.studentId, f]))
  const threshold = figures?.threshold ?? 75
  const everyone = [...students].sort(
    (a, b) => natural(classOf(a), classOf(b)) || (a.enrolment?.rollNo ?? 0) - (b.enrolment?.rollNo ?? 0),
  )
  const inClass = everyone.filter((s) => !className || classOf(s) === className)
  return {
    everyone,
    lists: {
      all: inClass,
      below75: inClass.filter((s) => isBelowThreshold(byId.get(s.id)?.attendancePct, threshold)),
      absent: inClass.filter((s) => absentIds.has(s.id)),
      fees: inClass.filter((s) => {
        const status = byId.get(s.id)?.feeStatus
        return status === 'due' || status === 'overdue'
      }),
    },
  }
}

/** A name, admission number or class search (a class label matches whole). */
export function searchStudents(list: readonly ApiStudent[], query: string): ApiStudent[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...list]
  return list.filter(
    (s) =>
      fullName(s).toLowerCase().includes(q) ||
      s.admissionNo.toLowerCase().includes(q) ||
      classOf(s).toLowerCase() === q,
  )
}

/** `enabled` false (People showing its other tab) reads nothing from the server; what is cached still shows. */
export function usePrincipalStudents(enabled = true) {
  const today = useToday()
  const students = useQuery({ queryKey: PRINCIPAL_KEYS.students, queryFn: () => peopleApi.allStudents(), enabled })
  const sections = useQuery({ queryKey: PRINCIPAL_KEYS.sections, queryFn: () => peopleApi.sections(), enabled })
  // Figures and today's absentees refine the list: a failure there leaves the chips at 0, never blocks the list.
  const figures = useQuery({ queryKey: PRINCIPAL_KEYS.figures, queryFn: () => dashboardsApi.students(), enabled })
  const overview = useQuery({
    queryKey: PRINCIPAL_KEYS.absent(today),
    queryFn: () => officeApi.overview(today),
    enabled,
  })
  const absentIds = useMemo(
    () => new Set<string>((overview.data?.absentees ?? []).map((a: ApiAbsentee) => a.student.id)),
    [overview.data],
  )
  return {
    ...settle(students, sections),
    refetch: () => {
      void students.refetch()
      void sections.refetch()
      void figures.refetch()
      void overview.refetch()
    },
    students: students.data ?? [],
    sections: sections.data as ApiSection[] | undefined,
    figures: figures.data,
    absentIds,
    today,
    updatedAt: students.dataUpdatedAt,
  }
}

// ── People: staff ─────────────────────────────────────────────────────────────────────────────────────────────────────

export const departmentsOf = (staff: readonly ApiStaff[]): string[] =>
  [...new Set(staff.map((s) => (s.department ?? '').trim()).filter(Boolean))].sort(natural)

export const parseDepartment = (raw: string | undefined | null, departments: readonly string[]): string | null =>
  raw && departments.includes(raw) ? raw : null

export function searchStaff(list: readonly ApiStaff[], query: string, department: string | null): ApiStaff[] {
  const q = query.trim().toLowerCase()
  return list.filter(
    (s) =>
      (!department || (s.department ?? '').trim() === department) &&
      (!q || [s.name, s.designation ?? '', s.employeeId, s.department ?? ''].some((v) => v.toLowerCase().includes(q))),
  )
}

/** "CL 8 · SL 10 · EL 11": the days left of each type with a quota, in the school's order. "—" when none are known. */
export function leaveSummary(
  balances: readonly ApiLeaveBalance[],
  types: readonly ApiLeaveType[],
  staffId: string,
): string {
  const order = new Map(types.map((t) => [t.code, t.sortOrder]))
  const mine = balances
    .filter((b) => b.staffId === staffId)
    .sort((a, b) => (order.get(a.typeCode) ?? 99) - (order.get(b.typeCode) ?? 99))
    .slice(0, 3)
  return mine.length ? mine.map((b) => `${b.typeCode} ${halfDaysToDays(b.availableHalfDays)}`).join(' · ') : '—'
}

/** `enabled` false (People showing its other tab) reads nothing from the server; what is cached still shows. */
export function usePrincipalStaff(enabled = true) {
  const today = useToday()
  const hr = useCanView('hr')
  const staff = useQuery({ queryKey: PRINCIPAL_KEYS.staff, queryFn: () => peopleApi.allStaff(), enabled })
  const figures = useQuery({ queryKey: PRINCIPAL_KEYS.staffFigures, queryFn: () => dashboardsApi.staff(), enabled })
  const days = useQuery({
    queryKey: PRINCIPAL_KEYS.staffToday(today),
    queryFn: () => officeApi.staffDays(today, today),
    enabled,
  })
  const balances = useQuery({
    queryKey: PRINCIPAL_KEYS.balances,
    queryFn: () => hrApi.leaveBalances(),
    enabled: enabled && hr === true,
  })
  const requests = useQuery({
    queryKey: PRINCIPAL_KEYS.leaveRequests,
    queryFn: () => hrApi.leaveRequests(),
    enabled: enabled && hr === true,
  })
  return {
    // The leave requests never block the staff list: they show a small note when they are not shown or fail.
    ...settle(staff),
    leaveShown: hr === true && !requests.isError,
    refetch: () => {
      void staff.refetch()
      void figures.refetch()
      void days.refetch()
      void balances.refetch()
      void requests.refetch()
    },
    staff: (staff.data ?? []).filter((s) => s.status !== 'left'),
    attendanceOf: (id: string) => figures.data?.staff.find((f) => f.staffId === id),
    dayOf: (id: string) => days.data?.items.find((d) => d.staffId === id),
    balances: balances.data?.balances ?? [],
    leaveTypes: balances.data?.types ?? [],
    requests: requests.data ?? [],
    updatedAt: staff.dataUpdatedAt,
  }
}

/** Someone decided it first (409); an overlapping retry of this same write (idempotency_*) is not that. */
export const isStaleLeaveDecision = (error: unknown) =>
  error instanceof ApiError && error.status === 409 && !String(error.code).startsWith('idempotency_')

/**
 * POST /v1/hr/leave/requests/:id/decision. One Idempotency-Key per request and decision until the server answers for
 * good. A stale decision (someone decided it first, 409) refreshes the lists so the request shows as decided.
 */
export function useDecideStaffLeave() {
  const client = useQueryClient()
  const mutation = useMutation({
    mutationFn: ({ request, decision }: { request: ApiStaffLeaveRequest; decision: 'approved' | 'rejected' }) =>
      runWrite(`staff-leave-decision ${request.id} ${decision}`, (key) =>
        hrApi.decideLeave(request.id, { decision }, key),
      ),
    onSettled: () => client.invalidateQueries({ queryKey: PRINCIPAL_KEYS.all }),
  })
  const busy = useRef(false)
  const decide = useCallback(
    async (request: ApiStaffLeaveRequest, decision: 'approved' | 'rejected') => {
      if (busy.current) return null
      busy.current = true
      try {
        return await mutation.mutateAsync({ request, decision })
      } finally {
        busy.current = false
      }
    },
    [mutation],
  )
  return { decide, deciding: mutation.isPending ? (mutation.variables?.request.id ?? null) : null }
}

// ── Money ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export function usePrincipalMoney() {
  const fin = useCanView('fin')
  const on = { enabled: fin === true }
  const summary = useQuery({ queryKey: PRINCIPAL_KEYS.summary, queryFn: () => feesApi.summary(), ...on })
  // The first page, up to the server's whole-school maximum, and the totals across every page.
  const defaulters = useQuery({ queryKey: PRINCIPAL_KEYS.defaulters, queryFn: () => feesApi.defaulters(), ...on })
  const outstanding = useQuery({ queryKey: PRINCIPAL_KEYS.outstanding, queryFn: () => feesApi.outstanding(), ...on })
  const collections = useQuery({ queryKey: PRINCIPAL_KEYS.collections, queryFn: () => feesApi.collections(), ...on })
  return {
    ...gated(fin, settle(summary, defaulters)),
    allowed: fin,
    refetch: () => {
      void summary.refetch()
      void defaulters.refetch()
      void outstanding.refetch()
      void collections.refetch()
    },
    summary: summary.data,
    defaulters: defaulters.data,
    outstanding: outstanding.data,
    outstandingStatus: fin === true ? outstanding.status : ('success' as const),
    collections: collections.data,
    collectionsStatus: fin === true ? collections.status : ('success' as const),
    updatedAt: summary.dataUpdatedAt,
  }
}

/** Whether WhatsApp can carry a reminder now (GET /v1/fees/reminders/channels). Only asked for when the role may remind. */
export function useReminderChannels(enabled: boolean) {
  return useQuery({
    queryKey: PRINCIPAL_KEYS.channels,
    queryFn: () => feesApi.reminderChannels(),
    enabled,
    staleTime: 60_000,
  })
}

/** What one send would do: who is reminded and what its paid messages cost. Writes nothing. */
export function useReminderEstimate(studentIds: readonly string[], channel: ReminderSendChannel, enabled: boolean) {
  return useQuery({
    queryKey: [...PRINCIPAL_KEYS.all, 'reminder-estimate', channel, studentIds.join(',')],
    queryFn: () => feesApi.estimateReminders({ studentIds: [...studentIds], channel }),
    enabled: enabled && studentIds.length > 0,
    staleTime: 0,
    gcTime: 0,
  })
}

/** One Idempotency-Key per send (channel and students), kept for retries of that send; never shared with another channel or list. */
const sendKeys = reminderKeys(newIdempotencyKey)

export function useSendReminders() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ studentIds, channel }: { studentIds: string[]; channel: ReminderSendChannel }) => {
      const run = await feesApi.sendReminders({ studentIds, channel }, sendKeys.keyFor(channel, studentIds))
      sendKeys.sent(channel, studentIds)
      return run
    },
    onSuccess: () => client.invalidateQueries({ queryKey: PRINCIPAL_KEYS.defaulters }),
  })
}

// ── Academics ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const SYLLABUS_FILTERS = ['all', 'behind', 'stale'] as const
export type SyllabusFilter = (typeof SYLLABUS_FILTERS)[number]
export const parseSyllabusFilter = (raw: string | undefined | null): SyllabusFilter =>
  raw === 'behind' || raw === 'stale' ? raw : 'all'

/** Whether a plan matches a chip: behind is the shared gap rule, stale is "no update since this week's Monday". */
export function planMatches(
  plan: Pick<ApiSyllabusPlan, 'gap' | 'lastUpdated'>,
  filter: SyllabusFilter,
  today: string,
): boolean {
  return filter === 'all' || (filter === 'behind' ? isBehind(plan.gap) : isStale(plan.lastUpdated, today))
}

export function usePrincipalPlans() {
  const aca = useCanView('aca')
  const plans = useQuery({ queryKey: PRINCIPAL_KEYS.plans, queryFn: () => learningApi.plans(), enabled: aca === true })
  const data = plans.data
  const label = useCallback(
    (plan: Pick<ApiSyllabusPlan, 'sectionId' | 'subjectId' | 'teacherId'>) => {
      const section = data?.refs.sections.find((s) => s.id === plan.sectionId)?.label ?? ''
      const subject = data?.refs.subjects.find((s) => s.id === plan.subjectId)
      return `${section} ${subject?.shortName ?? subject?.name ?? ''}`.trim()
    },
    [data],
  )
  const teacherName = useCallback((id: string) => data?.refs.teachers.find((t) => t.id === id)?.name ?? '', [data])
  return {
    ...gated(aca, { status: plans.status, error: plans.error }),
    allowed: aca,
    refetch: plans.refetch,
    data,
    label,
    teacherName,
    updatedAt: plans.dataUpdatedAt,
  }
}

/** POST /v1/syllabus/plans/:id/nudge: a notice to the plan's teacher. */
export function useNudgeTeacher() {
  return useMutation({ mutationFn: (planId: string) => learningApi.nudge(planId) })
}

/** Papers that have their marks in (submitted or fully entered): the "x of y papers" a marks-entry exam shows. */
export function examProgress(papers: readonly Pick<ApiPaper, 'status' | 'entered' | 'total'>[]): {
  done: number
  total: number
} {
  return {
    done: papers.filter((p) => p.status !== 'draft' || (p.total > 0 && p.entered >= p.total)).length,
    total: papers.length,
  }
}

export const isPublished = (exam: Pick<ApiExam, 'status'>): boolean =>
  (exam.status satisfies ExamStatus) === 'published'

export function usePrincipalExams() {
  const aca = useCanView('aca')
  const exams = useQuery({ queryKey: PRINCIPAL_KEYS.exams, queryFn: () => examsApi.exams(), enabled: aca === true })
  return {
    ...gated(aca, { status: exams.status, error: exams.error }),
    allowed: aca,
    refetch: exams.refetch,
    data: exams.data,
    updatedAt: exams.dataUpdatedAt,
  }
}

/** A published exam's class averages and analysis (GET /v1/exams/:id/analysis). */
export function useExamAnalysis(examId: string | null) {
  return useQuery({
    queryKey: PRINCIPAL_KEYS.analysis(examId ?? ''),
    queryFn: () => examsApi.analysis(examId!),
    enabled: Boolean(examId),
  })
}
