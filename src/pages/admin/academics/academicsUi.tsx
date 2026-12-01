import type { ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import type { StatusKey } from '@/lib/design'
import { formatDate, formatDayMonth, parseISODate } from '@/lib/format'
import { cn } from '@/lib/utils'
import { getStaff, learningToday, sectionLabel, TEACHING, type Exam, type ExamStatus, type PaperStatus } from '@/mock'
import { cachedExamStaffName } from '@/data/exams/read'
import { DEMO_SCHOOL } from '@/data/people/bridge'
import { isApiSource } from '@/data/source'
import { useSession } from '@/store'
import { StatusPill } from '@/components/app'
import { findActiveItem } from '@/components/shell/nav'
import { useVisibleNav } from '@/components/shell/useVisibleNav'
import PlaceholderPage from '@/pages/PlaceholderPage'

export const teacherName = (id?: string) => (id ? (getStaff(id)?.name ?? cachedExamStaffName(id) ?? id) : 'Not assigned')

/**
 * Who a paper is whose, for the exam cell. The demo school and a dev-switcher session know who teaches each
 * class-subject (the mock's map); any other school names whoever submitted the paper, and nobody until someone has.
 */
export function paperTeacher(sectionId: string, subjectId: string, submittedBy?: string): { id?: string; name: string } {
  const known = isApiSource() && useSession.getState().school?.subdomain !== DEMO_SCHOOL ? undefined : TEACHING[sectionId]?.[subjectId]
  const id = known ?? (submittedBy || undefined)
  return { id, name: id ? teacherName(id) : 'the teacher' }
}

const pad = (n: number) => String(n).padStart(2, '0')
/** A local date as "2026-09-10". Date maths only; the clock is never read. */
export const isoOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const addDaysISO = (iso: string, n: number) => {
  const d = parseISODate(iso)
  d.setDate(d.getDate() + n)
  return isoOf(d)
}
export const daysBetween = (from: string, to: string) => Math.round((parseISODate(to).getTime() - parseISODate(from).getTime()) / 86_400_000)

export const agoText = (iso: string) => {
  const d = daysBetween(iso, learningToday())
  return d === 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`
}

/** n back-to-back date ranges covering start..end, one per chapter (each at least a day). */
export function spreadDates(start: string, end: string, n: number): { targetStart: string; targetEnd: string }[] {
  const days = Math.max(daysBetween(start, end) + 1, 1)
  return Array.from({ length: n }, (_, i) => {
    const from = Math.floor((i * days) / n)
    const to = Math.max(from, Math.floor(((i + 1) * days) / n) - 1)
    return { targetStart: addDaysISO(start, from), targetEnd: addDaysISO(start, to) }
  })
}

/** "10-A, 9-B, 8-A and 6-B" */
export function listText(items: string[]) {
  return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}
export const sectionsText = (ids: string[]) => listText(ids.map(sectionLabel))

/** "31 Aug – 5 Sep" across an exam's papers. */
export function examDates(exam: Exam) {
  const d = exam.subjects.map((s) => s.date).sort()
  if (!d.length) return '—'
  return d[0] === d[d.length - 1] ? formatDate(parseISODate(d[0])) : `${formatDayMonth(parseISODate(d[0]))} – ${formatDayMonth(parseISODate(d[d.length - 1]))}`
}

export const planUrl = (id: string) => `/admin/academics/${id}`
export const examUrl = (id: string, tab?: string) => `/admin/exams/${id}${tab ? `?tab=${tab}` : ''}`

/** The admin's pages, and a role's the school gave the menu to. Others get the placeholder, which sends them to their own menu. */
export function AdminOnly({ children }: { children: ReactNode }) {
  const role = useSession((s) => s.currentRole)
  const menu = useVisibleNav(role)
  const { pathname } = useLocation()
  const given = findActiveItem(menu, pathname)?.module !== undefined
  return role === 'admin' || given ? <>{children}</> : <PlaceholderPage />
}

export const EXAM_STATUS: Record<ExamStatus, { label: string; variant: StatusKey }> = {
  draft: { label: 'Draft', variant: 'neutral' },
  marks_entry: { label: 'Marks entry', variant: 'warn' },
  moderation: { label: 'In moderation', variant: 'warn' },
  published: { label: 'Published', variant: 'good' },
}

export const PAPER_STATUS: Record<PaperStatus, { label: string; variant: StatusKey; hint: string }> = {
  not_started: { label: 'Not started', variant: 'neutral', hint: 'No marks yet' },
  draft: { label: 'Draft', variant: 'warn', hint: 'Teacher still entering' },
  submitted: { label: 'Submitted', variant: 'neutral', hint: 'Ready for you to moderate' },
  moderated: { label: 'Moderated', variant: 'good', hint: 'Approved, locked for teachers' },
  published: { label: 'Published', variant: 'good', hint: 'Parents can see it' },
}

export const PAPER_ORDER: PaperStatus[] = ['not_started', 'draft', 'submitted', 'moderated', 'published']

/** A paper's status pill. "Submitted" is Academics violet: it is the exam cell's cue to review. */
export function PaperPill({ status, size = 'sm' }: { status: PaperStatus; size?: 'sm' | 'md' }) {
  if (status === 'submitted') {
    return (
      <span
        className={cn(
          'inline-flex items-center gap-1.5 rounded-full bg-aca-tint font-semibold whitespace-nowrap text-aca ring-1 ring-aca/25 ring-inset',
          size === 'sm' ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs',
        )}
      >
        <span className="size-1.5 shrink-0 rounded-full bg-aca" aria-hidden />
        Submitted
      </span>
    )
  }
  return (
    <StatusPill variant={PAPER_STATUS[status].variant} size={size} className={status === 'published' ? 'font-bold' : undefined}>
      {PAPER_STATUS[status].label}
    </StatusPill>
  )
}

/** Label-value pairs in a tinted page header. */
export function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm">
      {items.map(([k, v]) => (
        <div key={k} className="flex gap-1.5">
          <dt className="text-ink3">{k}</dt>
          <dd className="font-semibold text-ink tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  )
}
