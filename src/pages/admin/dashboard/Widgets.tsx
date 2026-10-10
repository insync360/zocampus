import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { cn } from '@/lib/utils'
import { formatDateTime, formatNumber, pct } from '@/lib/format'
import type { Announcement, FunnelStage } from '@/mock'

/** Right-hand link in a SectionCard header, e.g. "Open registers". */
export function HeaderLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="shrink-0 rounded-sm text-sm font-semibold text-role hover:underline">
      {children}
    </Link>
  )
}

/** Lets a DataTable (no toolbar, no pagination) sit flush inside a SectionCard: drops its own border and rounding. */
export const FLUSH_TABLE = '[&>div]:rounded-none [&>div]:border-0'

/** A list row that is a button when it can be opened, otherwise plain. */
function RowShell({ onClick, className, children }: { onClick?: () => void; className?: string; children: ReactNode }) {
  return onClick ? (
    <button type="button" onClick={onClick} className={cn('w-full cursor-pointer text-left hover:bg-paper2', className)}>
      {children}
    </button>
  ) : (
    <div className={className}>{children}</div>
  )
}

/** Latest circulars with delivery and read counts. */
export function RecentCirculars({ items, today, onOpen }: { items: Announcement[]; /** The school's day ("Today, 5:30 PM"). */ today: string; onOpen?: (a: Announcement) => void }) {
  return (
    <ul className="divide-y divide-line">
      {items.map((a) => (
        <li key={a.id}>
          <RowShell onClick={onOpen && (() => onOpen(a))} className="flex items-center gap-4 px-5 py-3">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-ink">{a.title}</span>
              <span className="block truncate text-xs text-ink3">
                {a.audience} · {formatDateTime(a.sentAt, today)}
              </span>
            </span>
            <span className="w-40 shrink-0 text-right text-xs text-ink3 tabular-nums">
              <span className="block">
                <span className="font-semibold text-ink">{formatNumber(a.delivered)}</span> delivered
              </span>
              <span className="block">
                <span className="font-semibold text-ink">{formatNumber(a.read)}</span> read
                {a.delivered > 0 && ` · ${pct(a.read / a.delivered, 0)}`}
              </span>
            </span>
          </RowShell>
        </li>
      ))}
    </ul>
  )
}

/** Horizontal funnel: bar length is the count; the right column is the share that moved on from the stage above. */
export function AdmissionsFunnel({ stages, onOpen }: { stages: FunnelStage[]; onOpen?: (s: FunnelStage) => void }) {
  const max = Math.max(1, ...stages.map((s) => s.count))
  const first = stages[0]
  const last = stages[stages.length - 1]
  return (
    <div className="p-4">
      <ol className="flex flex-col gap-0.5" aria-label="Admissions funnel">
        {stages.map((s, i) => {
          const prev = stages[i - 1]
          return (
            <li key={s.stage}>
              <RowShell
                onClick={onOpen && (() => onOpen(s))}
                className="grid grid-cols-[84px_minmax(0,1fr)_28px_44px] items-center gap-3 rounded-control px-2 py-1.5"
              >
                <span className="text-sm font-semibold text-ink2">{s.label}</span>
                <span aria-hidden className="h-5 rounded-[4px] bg-paper2">
                  <span className="block h-full rounded-[4px] bg-adm" style={{ width: `${(s.count / max) * 100}%` }} />
                </span>
                <span className="text-right text-sm font-bold text-ink tabular-nums">{s.count}</span>
                <span className="text-right text-xs text-ink3 tabular-nums">
                  {prev && prev.count > 0 ? pct(s.count / prev.count, 0) : ''}
                  {prev && <span className="sr-only"> of {prev.label}</span>}
                </span>
              </RowShell>
            </li>
          )
        })}
      </ol>
      {first && last && first.count > 0 && (
        <p className="mt-3 px-2 text-xs text-ink3">
          {first.count} new enquiries this week · {last.count} admitted ({pct(last.count / first.count, 0)}). Percentages show how many moved on from
          the stage above.
        </p>
      )}
    </div>
  )
}
