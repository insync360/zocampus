import type { ReactNode } from 'react'
import { Construction } from 'lucide-react'
import { LIFECYCLE_LABEL, type LifecycleState } from '@shared/lifecycle'
import { formatDate, formatTime } from '@/lib/format'
import type { StatusKey } from '@/lib/design'
import { EmptyState, PageHeader, StatusPill } from '@/components/app'

/** Status colour per lifecycle state: live is good, the stages before it need attention, suspended needs action. */
const STATE_VARIANT: Record<LifecycleState, StatusKey> = {
  draft: 'neutral',
  setup: 'warn',
  uat: 'warn',
  handover: 'warn',
  live: 'good',
  suspended: 'bad',
  offboarded: 'neutral',
}

export function StatePill({ state, size }: { state: LifecycleState; size?: 'sm' | 'md' }) {
  return (
    <StatusPill variant={STATE_VARIANT[state]} size={size}>
      {LIFECYCLE_LABEL[state]}
    </StatusPill>
  )
}

/** "Fri, 2 Oct 2026, 10:00 AM" for an ISO instant (the browser's time zone: IST for the team). */
export function formatInstant(iso: string): string {
  const d = new Date(iso)
  return `${formatDate(d, { year: true, lang: 'en' })}, ${formatTime(d)}`
}

/** A "YYYY-MM-DD" date. */
export function formatDay(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  return formatDate(new Date(y!, m! - 1, d!), { year: true, lang: 'en' })
}

/** The placeholder for console sections that later prompts build. */
export function ComingSoon({ title, prompt, children }: { title: string; prompt: string; children?: ReactNode }) {
  return (
    <>
      <PageHeader title={title} />
      <EmptyState
        icon={Construction}
        title={`Coming in ${prompt}`}
        description={`${title} is built in ${prompt} of the backend plan. Schools and Audit work today.`}
      />
      {children}
    </>
  )
}
