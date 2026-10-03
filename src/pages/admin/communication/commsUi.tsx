import { useEffect, useState } from 'react'
import { MessageCircle, MessageSquareText, Smartphone, type LucideIcon } from 'lucide-react'
import type { StatusKey } from '@/lib/design'
import { cn } from '@/lib/utils'
import { schoolSections, type Channel, type QueryStatus, type RecipientStatus, type TemplateLang } from '@/mock'

/** Same labels and colours as the parent's My queries. */
export const QUERY_STATUS: Record<QueryStatus, { label: string; variant: StatusKey }> = {
  open: { label: 'Open', variant: 'warn' },
  in_progress: { label: 'In progress', variant: 'neutral' },
  resolved: { label: 'Resolved', variant: 'good' },
}

export const RECIPIENT_STATUS: Record<RecipientStatus, { label: string; variant: StatusKey }> = {
  read: { label: 'Read', variant: 'good' },
  delivered: { label: 'Delivered', variant: 'neutral' },
  failed: { label: 'Failed', variant: 'bad' },
  resent: { label: 'Delivered by SMS', variant: 'neutral' },
  unreachable: { label: 'Not reachable', variant: 'neutral' },
}

export const CHANNEL_META: Record<Channel, { label: string; icon: LucideIcon }> = {
  push: { label: 'App', icon: Smartphone },
  whatsapp: { label: 'WhatsApp', icon: MessageCircle },
  sms: { label: 'SMS', icon: MessageSquareText },
}

export function ChannelIcons({ channels }: { channels: Channel[] }) {
  const names = channels.map((c) => CHANNEL_META[c].label).join(', ')
  return (
    <span className="flex items-center gap-1.5 text-ink2" title={names}>
      {channels.map((c) => {
        const Icon = CHANNEL_META[c].icon
        return <Icon key={c} className="size-4" aria-hidden />
      })}
      <span className="sr-only">{names}</span>
    </span>
  )
}

export const LANGS: { id: TemplateLang; label: string; name: string }[] = [
  { id: 'en', label: 'EN', name: 'English' },
  { id: 'hi', label: 'हि', name: 'हिन्दी' },
  { id: 'kn', label: 'ಕ', name: 'ಕನ್ನಡ' },
]

/** Whole-school classes, highest first. */
export const CLASS_NAMES = [...new Set(schoolSections.map((s) => s.className))].sort((a, b) => (Number(b) || 0) - (Number(a) || 0))

/** "{student_name}" → the value, leaving unknown variables as they are. */
export const renderVars = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/g, (m, k: string) => values[k] ?? m)

/** What the in-app circular says for each variable: the app shows one text to every family. */
export const GENERIC_VALUES: Record<string, string> = {
  student_name: 'your child',
  class: "your child's class",
  due_amount: 'the amount due',
  due_date: 'the due date',
  date: 'the date shown',
  month: 'this month',
  receipt_no: 'your receipt',
}

/** "5h", "1d 17h" */
export function ageText(hours: number) {
  const h = Math.max(0, Math.round(hours))
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d ${h % 24}h`
}

/** Queries: within 24 hours is fine, then attention, then action after 48 hours. */
export const slaVariant = (hours: number): StatusKey => (hours > 48 ? 'bad' : hours > 24 ? 'warn' : 'good')

// Circulars sent in the last few seconds: their counters count up in Sent.
const fresh = new Set<string>()
export function markFresh(id: string) {
  fresh.add(id)
  window.setTimeout(() => fresh.delete(id), 3600)
}
export const isFresh = (id: string) => fresh.has(id)

/** Counts up from 0 to `target` over `ms` when `animate` is set (eased), otherwise shows the target. */
export function useCountUp(target: number, animate: boolean, ms = 3000) {
  const [value, setValue] = useState(animate ? 0 : target)
  useEffect(() => {
    if (!animate) {
      setValue(target)
      return
    }
    let raf = 0
    let start: number | null = null
    const step = (t: number) => {
      if (start == null) start = t
      const p = Math.min(1, (t - start) / ms)
      setValue(Math.round(target * (1 - Math.pow(1 - p, 3))))
      if (p < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    // Background tabs pause animation frames; land on the final figure regardless.
    const done = window.setTimeout(() => setValue(target), ms + 150)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(done)
    }
  }, [target, animate, ms])
  return value
}

export function Figure({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-card bg-paper2 p-3">
      <dt className="text-xs font-semibold text-ink3">{label}</dt>
      <dd className={cn('mt-1 text-lg font-extrabold text-ink tabular-nums', tone)}>{value}</dd>
    </div>
  )
}
