import { CircleAlert, CircleCheck, TriangleAlert, Wrench, type LucideIcon } from 'lucide-react'
import {
  NOTICE_STATUS_LABEL,
  type IncidentImpact,
  type NoticeStatus,
  type OverallStatus,
  type PublicNotice,
} from '@shared/support'
import type { StatusKey } from '@/lib/design'
import { StatusPill } from '@/components/app'

// Shared by the public status page and the platform console's Status tab (Prompt 33, BILL-6). English: one is a
// public page, the other a console screen. Every state is an icon and words, never colour alone.

export const OVERALL: Record<OverallStatus, { label: string; icon: LucideIcon; tone: string; variant: StatusKey }> = {
  operational: { label: 'All systems operational', icon: CircleCheck, tone: 'text-good', variant: 'good' },
  maintenance: { label: 'Planned maintenance in progress', icon: Wrench, tone: 'text-warn', variant: 'warn' },
  degraded: { label: 'Some features are affected', icon: TriangleAlert, tone: 'text-warn', variant: 'warn' },
  outage: { label: 'School OS is unavailable', icon: CircleAlert, tone: 'text-bad', variant: 'bad' },
}

export const IMPACT_LABEL: Record<IncidentImpact, string> = {
  degraded: 'Some features affected',
  outage: 'Unavailable',
}

const STATUS_VARIANT: Record<NoticeStatus, StatusKey> = {
  investigating: 'bad',
  identified: 'bad',
  monitoring: 'warn',
  resolved: 'good',
  scheduled: 'neutral',
  in_progress: 'warn',
  completed: 'good',
  cancelled: 'neutral',
}

export function NoticeStatusPill({ status }: { status: NoticeStatus }) {
  return (
    <StatusPill variant={STATUS_VARIANT[status]} size="sm">
      {NOTICE_STATUS_LABEL[status]}
    </StatusPill>
  )
}

const IST_DAY = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})
const IST_TIME = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
})
const time = (iso: string) => IST_TIME.format(new Date(iso)).toUpperCase()

/** "Sun, 11 Oct 2026, 11:00 PM IST": always India time, with the zone named. */
export function formatIst(iso: string): string {
  return `${IST_DAY.format(new Date(iso))}, ${time(iso)} IST`
}

/** "Sun, 11 Oct 2026, 11:00 PM – 1:00 AM IST" (the end's day is added when it differs). */
export function formatIstWindow(startIso: string, endIso: string): string {
  const startDay = IST_DAY.format(new Date(startIso))
  const endDay = IST_DAY.format(new Date(endIso))
  return startDay === endDay
    ? `${startDay}, ${time(startIso)} – ${time(endIso)} IST`
    : `${startDay}, ${time(startIso)} – ${endDay}, ${time(endIso)} IST`
}

/** When a notice is or was: a maintenance window, or since when an incident runs (and until when, once over). */
export function noticeWhen(n: Pick<PublicNotice, 'kind' | 'startsAt' | 'endsAt'>): string {
  if (n.kind === 'maintenance' && n.endsAt) return formatIstWindow(n.startsAt, n.endsAt)
  return n.endsAt ? `${formatIst(n.startsAt)} until ${formatIst(n.endsAt)}` : `Since ${formatIst(n.startsAt)}`
}
