import { ShieldAlert, ShieldCheck } from 'lucide-react'
import {
  SUPPORT_ACCESS_MINUTES,
  SUPPORT_GRANT_STATUS_LABEL,
  type SupportAccessMinutes,
  type SupportGrantKind,
  type SupportGrantStatus,
} from '@shared/support'
import { cn } from '@/lib/utils'
import type { StatusKey } from '@/lib/design'
import { formatDate, formatTime } from '@/lib/format'
import { StatusPill } from '@/components/app'

// Pieces shared by the two sides of support access (Prompt 33, BILL-5): the platform console's Access tab and the
// school's Settings → Support access. English: both are console screens.

const STATUS_VARIANT: Record<SupportGrantStatus, StatusKey> = {
  pending: 'warn',
  active: 'bad', // someone outside the school can read its data right now: the state that needs eyes on it
  declined: 'neutral',
  lapsed: 'neutral',
  withdrawn: 'neutral',
  expired: 'neutral',
  revoked: 'neutral',
  ended: 'neutral',
}

/** A grant's status, in words (never colour alone). `labels` lets the school's side word it from its own seat. */
export function GrantStatusPill({
  status,
  labels = SUPPORT_GRANT_STATUS_LABEL,
}: {
  status: SupportGrantStatus
  labels?: Record<SupportGrantStatus, string>
}) {
  return (
    <StatusPill variant={STATUS_VARIANT[status]} size="sm">
      {labels[status]}
    </StatusPill>
  )
}

/** How the access came about: asked for and granted, or opened by the platform owner without consent. */
export function GrantKind({ kind, withoutConsent = 'Without consent (break-glass)' }: { kind: SupportGrantKind; withoutConsent?: string }) {
  return kind === 'break_glass' ? (
    <span className="inline-flex items-center gap-1.5 text-xs font-bold text-bad">
      <ShieldAlert className="size-3.5 shrink-0" aria-hidden />
      {withoutConsent}
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink2">
      <ShieldCheck className="size-3.5 shrink-0" aria-hidden />
      With consent
    </span>
  )
}

/** 15, 30 or 60 minutes. */
export function MinutesChoice({
  name,
  value,
  onChange,
  disabled,
}: {
  name: string
  value: SupportAccessMinutes
  onChange: (minutes: SupportAccessMinutes) => void
  disabled?: boolean
}) {
  return (
    <div role="radiogroup" aria-label="How long" className="flex flex-wrap gap-2">
      {SUPPORT_ACCESS_MINUTES.map((m) => {
        const checked = value === m
        return (
          <label
            key={m}
            className={cn(
              'flex h-control cursor-pointer items-center gap-2 rounded-control border px-3 text-sm font-semibold has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-role',
              checked ? 'border-role bg-role-tint text-role' : 'border-line bg-paper text-ink2 hover:bg-paper2',
              disabled && 'cursor-not-allowed opacity-60',
            )}
          >
            <input type="radio" name={name} className="sr-only" checked={checked} disabled={disabled} onChange={() => onChange(m)} />
            <span
              className={cn('flex size-4 items-center justify-center rounded-full border-2', checked ? 'border-role' : 'border-ink3')}
              aria-hidden
            >
              {checked && <span className="size-2 rounded-full bg-role" />}
            </span>
            {m} minutes
          </label>
        )
      })}
    </div>
  )
}

/** "Fri, 2 Oct 2026, 10:00 AM" for an ISO instant (the browser's time zone). */
export function formatWhen(iso: string): string {
  const d = new Date(iso)
  return `${formatDate(d, { year: true, lang: 'en' })}, ${formatTime(d)}`
}

/** A callout: a tinted box with an icon and text. `tone` bad for warnings that must be read. */
export function Callout({ tone = 'info', icon, children }: { tone?: 'info' | 'bad'; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div
      className={cn(
        'flex items-start gap-3 rounded-card border p-4 text-sm',
        tone === 'bad' ? 'border-bad/40 bg-paper text-ink' : 'border-line bg-paper2 text-ink2',
      )}
    >
      <span className={cn('mt-0.5 shrink-0', tone === 'bad' ? 'text-bad' : 'text-ink3')}>{icon}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}
