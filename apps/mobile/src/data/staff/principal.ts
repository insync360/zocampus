// The principal's Today (the web's PrincipalToday, WaitingCard and SendCircularPanel):
//   tiles and alerts   GET /v1/dashboard/school (the server's figures and "Needs your attention", as the admin sees)
//   Waiting for you    staff leave (hr.leave.decide, the People tab's shared hook), claims (hr.claims.decide), and marks
//                      submitted for moderation (academics.marks.approve: approve, or send back with a reason)
//   Send circular      title, body, audience and channel, the estimate, then send now (communication.circulars.manage);
//                      "Write with AI" when the school has a writer (GET /v1/circulars/channels `writer`). Scheduling
//                      stays on the web.
// Every list is the server's, and an action shows only if /v1/me allows it (the API checks can() again). A decision
// someone else made first (409, or a paper that moved on) refreshes the lists, so the card goes.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useRef } from 'react'
import { ApiError, newIdempotencyKey } from '@shared/api/client'
import type { CircularDraft, CircularDraftRequest } from '@shared/circular-draft'
import type { ApiCircular, CircularAudience, CircularChannel, SchoolChannels } from '@shared/circulars'
import type { ApiExam, ApiPaper, ExamList } from '@shared/exams'
import { mayDecideLeave, type ApiClaim, type ApiStaffLeaveRequest } from '@shared/hr'
import type { ApiSection } from '@shared/people'
import { commsApi, dashboardsApi, examsApi, hrApi, peopleApi } from '../client'
import { INBOX_KEYS, runWrite } from '../inbox'
import { useStaffMe } from './me'
import { PRINCIPAL_KEYS, useMay, usePrincipalExams } from './principal-school'

export const TODAY_KEYS = {
  dashboard: [...PRINCIPAL_KEYS.all, 'dashboard'] as const,
  claims: [...PRINCIPAL_KEYS.all, 'claims'] as const,
  channels: [...PRINCIPAL_KEYS.all, 'circular-channels'] as const,
}

// ── Tiles and alerts ─────────────────────────────────────────────────────────────────────────────────────────────────

export function useSchoolDashboard() {
  return useQuery({ queryKey: TODAY_KEYS.dashboard, queryFn: () => dashboardsApi.school() })
}

// ── Waiting for you ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface WaitingPaper {
  paper: ApiPaper
  exam: Pick<ApiExam, 'id' | 'name'>
  /** "10-A Maths". */
  what: string
  /** Who submitted it (their name, when the exam list names them). */
  who: string
}

/** Papers submitted and not yet approved, oldest first (as the web's queue): exams in marks entry or moderation. */
export function waitingPapers(list: ExamList | undefined): WaitingPaper[] {
  if (!list) return []
  const section = (id: string) => list.refs.sections.find((s) => s.id === id)?.label ?? ''
  const subject = (id: string) => {
    const s = list.refs.subjects.find((x) => x.id === id)
    return s?.shortName ?? s?.name ?? ''
  }
  const teacher = (id: string | null) => (id ? (list.refs.teachers.find((t) => t.id === id)?.name ?? '') : '')
  return list.exams
    .filter((e) => e.status === 'marks_entry' || e.status === 'moderation')
    .flatMap((exam) =>
      exam.papers
        .filter((p) => p.status === 'submitted')
        .map((paper) => ({
          paper,
          exam: { id: exam.id, name: exam.name },
          what: `${section(paper.sectionId)} ${subject(paper.subjectId)}`.trim(),
          who: teacher(paper.submittedBy),
        })),
    )
    .sort((a, b) => (a.paper.submittedAt ?? '').localeCompare(b.paper.submittedAt ?? ''))
}

/**
 * What is waiting for this principal. Each part is read only when /v1/me allows deciding it; a part that fails says so
 * rather than reading as "nothing waiting". Their own leave request and claim are not theirs to decide (the office's).
 */
export function useWaiting() {
  const me = useStaffMe()
  const myStaffId = me.data?.staffId ?? null
  const mayLeave = useMay('hr.leave.decide')
  const mayClaims = useMay('hr.claims.decide')
  const mayMarks = useMay('academics.marks.approve')
  const leave = useQuery({
    queryKey: PRINCIPAL_KEYS.leaveRequests,
    queryFn: () => hrApi.leaveRequests(),
    enabled: mayLeave,
  })
  const claims = useQuery({
    queryKey: TODAY_KEYS.claims,
    queryFn: () => hrApi.claims({ status: 'submitted' }),
    enabled: mayClaims,
  })
  const exams = usePrincipalExams()
  const papers = mayMarks && exams.allowed === true ? waitingPapers(exams.data) : []
  const parts = [mayLeave && leave, mayClaims && claims, mayMarks && exams.allowed === true && exams].filter(
    Boolean,
  ) as { status: string }[]
  return {
    leave: (leave.data ?? [])
      .filter((r) => r.status === 'pending' && mayDecideLeave({ staffId: myStaffId }, { staffId: r.staff.id }))
      .sort((a, b) => b.appliedOn.localeCompare(a.appliedOn) || a.from.localeCompare(b.from)),
    claims: (claims.data ?? []).filter((c) => c.status === 'submitted' && !(myStaffId && c.staff.id === myStaffId)),
    papers,
    myStaffId,
    loading: parts.some((p) => p.status === 'pending'),
    failed: parts.some((p) => p.status === 'error'),
    /** Nothing here is this role's to decide. */
    none: !mayLeave && !mayClaims && !mayMarks,
    refetch: () => {
      if (mayLeave) void leave.refetch()
      if (mayClaims) void claims.refetch()
      if (mayMarks) void exams.refetch()
    },
  }
}

/** Someone else decided it first: a decided claim or leave (409), or a paper no longer waiting for approval. */
export const isStaleDecision = (error: unknown): boolean =>
  error instanceof ApiError &&
  // An overlapping retry of this same write (idempotency_in_progress, also a 409) is not someone else's decision.
  !String(error.code).startsWith('idempotency_') &&
  (error.status === 409 ||
    error.code === 'transition_not_allowed' ||
    error.code === 'transition_blocked' ||
    error.code === 'paper_locked')

/**
 * The server definitely refused the write and wrote nothing: a 4xx other than 408 (timeout), 409 (still in progress, or
 * a conflict a retry should see again) and 429 (slow down). After anything else (no answer, a timeout, a 5xx,
 * idempotency_in_progress) the first attempt may still land, so its key must be kept.
 */
export const isDefiniteRefusal = (error: unknown): boolean =>
  error instanceof ApiError &&
  error.status >= 400 &&
  error.status < 500 &&
  error.status !== 408 &&
  error.status !== 409 &&
  error.status !== 429

/** One decision at a time from the Today screen: a second tap while one is on its way does nothing (null). */
function useOneAtATime() {
  const busy = useRef(false)
  return useCallback(async <T>(run: () => Promise<T>): Promise<T | null> => {
    if (busy.current) return null
    busy.current = true
    try {
      return await run()
    } finally {
      busy.current = false
    }
  }, [])
}

/** POST /v1/hr/claims/:id/decision, one Idempotency-Key per claim and decision until the server answers for good. */
export function useDecideClaim() {
  const client = useQueryClient()
  const once = useOneAtATime()
  const mutation = useMutation({
    mutationFn: ({ claim, decision }: { claim: ApiClaim; decision: 'approved' | 'rejected' }) =>
      runWrite(`claim-decision ${claim.id} ${decision}`, (key) => hrApi.decideClaim(claim.id, { decision }, key)),
    onSettled: () => client.invalidateQueries({ queryKey: PRINCIPAL_KEYS.all }),
  })
  const decide = useCallback(
    (claim: ApiClaim, decision: 'approved' | 'rejected') => once(() => mutation.mutateAsync({ claim, decision })),
    [once, mutation],
  )
  return { decide, deciding: mutation.isPending ? (mutation.variables?.claim.id ?? null) : null }
}

/** A submitted paper: approve it, or send it back to its teacher with the reason (both refresh the exams). */
export function useModeratePaper() {
  const client = useQueryClient()
  const once = useOneAtATime()
  const mutation = useMutation({
    mutationFn: ({ paperId, sendBack }: { paperId: string; sendBack?: string }) =>
      sendBack === undefined
        ? runWrite(`paper-approve ${paperId}`, (key) => examsApi.approve(paperId, key))
        : runWrite(`paper-send-back ${paperId} ${sendBack}`, (key) => examsApi.sendBack(paperId, sendBack, key)),
    onSettled: () => client.invalidateQueries({ queryKey: PRINCIPAL_KEYS.all }),
  })
  const approve = useCallback((paperId: string) => once(() => mutation.mutateAsync({ paperId })), [once, mutation])
  const sendBack = useCallback(
    (paperId: string, reason: string) => once(() => mutation.mutateAsync({ paperId, sendBack: reason.trim() })),
    [once, mutation],
  )
  return { approve, sendBack, moderating: mutation.isPending ? (mutation.variables?.paperId ?? null) : null }
}

/** Leave decisions use the People tab's hook (one in flight, 409 refreshes); re-exported for the Today screen. */
export { useDecideStaffLeave, isStaleLeaveDecision } from './principal-school'
export type { ApiStaffLeaveRequest }

// ── Send circular ────────────────────────────────────────────────────────────────────────────────────────────────────

export type AudienceChoice = 'all_parents' | 'all_staff' | `section:${string}`
export type ChannelChoice = 'app' | 'whatsapp' | 'sms'

/** The audience as the API takes it; a section the list no longer has is null. */
export function audienceSpec(
  choice: AudienceChoice,
  sections: readonly Pick<ApiSection, 'id' | 'className' | 'sectionName'>[],
): CircularAudience | null {
  if (choice === 'all_parents') return { kind: 'all_parents' }
  if (choice === 'all_staff') return { kind: 'all_staff' }
  const s = sections.find((x) => `section:${x.id}` === choice)
  return s ? { kind: 'section', className: s.className, sectionName: s.sectionName } : null
}

/** The app always; a paid channel on top only when the school has it switched on. */
export function channelsOf(choice: ChannelChoice): CircularChannel[] {
  return choice === 'app' ? ['push'] : ['push', choice]
}

/** The channels the school can use now, the app first. WhatsApp is the web panel's default when the school has it. */
export function channelChoices(channels: SchoolChannels | undefined): ChannelChoice[] {
  return ['app', ...(channels?.whatsapp ? (['whatsapp'] as const) : []), ...(channels?.sms ? (['sms'] as const) : [])]
}

export function useCircularChannels(enabled: boolean) {
  return useQuery({ queryKey: TODAY_KEYS.channels, queryFn: () => commsApi.channels(), enabled, staleTime: 60_000 })
}

export function useCircularSections(enabled: boolean) {
  return useQuery({ queryKey: PRINCIPAL_KEYS.sections, queryFn: () => peopleApi.sections(), enabled })
}

/** POST /v1/circulars/estimate: who it reaches now and what its paid messages bill. Writes nothing. */
export function useCircularEstimate(
  input: { audience: CircularAudience | null; channels: CircularChannel[]; title: string },
  enabled: boolean,
) {
  const { audience, channels, title } = input
  return useQuery({
    queryKey: [...PRINCIPAL_KEYS.all, 'circular-estimate', audience, channels, title],
    queryFn: () => commsApi.estimate({ audience: audience!, channels, ...(title ? { title } : {}) }),
    enabled: enabled && audience !== null,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
}

/**
 * The Idempotency-Key of one compose: the same key for every retry of the same circular (a double tap, or a retry
 * after no answer, sends it once); a new one only when the person changes it after the server definitely refused it.
 * After a timeout or no answer the key is kept even through edits, so an edited resend can't make a second circular.
 */
export function composeKey(make: () => string = newIdempotencyKey) {
  let key = make()
  let failed = false
  return {
    current: () => key,
    failed: (error: unknown) => {
      if (isDefiniteRefusal(error)) failed = true
    },
    edited: () => {
      if (!failed) return
      key = make()
      failed = false
    },
  }
}

/** POST /v1/circulars, sent now. The inbox refreshes (an "All staff" circular is the principal's too). */
export function useSendCircular() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({
      body,
      key,
    }: {
      body: { title: string; body: string; audience: CircularAudience; channels: CircularChannel[] }
      key: string
    }) => commsApi.create(body, key) as Promise<ApiCircular>,
    onSuccess: () => client.invalidateQueries({ queryKey: INBOX_KEYS.circulars }),
  })
}

/** POST /v1/circulars/draft: a title and body for the form. Never sends. */
export function useDraftCircular() {
  return useMutation({ mutationFn: (request: CircularDraftRequest): Promise<CircularDraft> => commsApi.draft(request) })
}
