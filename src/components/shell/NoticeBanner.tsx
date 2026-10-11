import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ExternalLink, TriangleAlert, Wrench, X } from 'lucide-react'
import { noticeShowsBanner, type PublicNotice } from '@shared/support'
import { useT, type TFunction } from '@/i18n'
import { formatDate, formatTime } from '@/lib/format'
import { noticeKeys, noticesApi, statusPageUrl } from '@/lib/noticesApi'
import { cn } from '@/lib/utils'
import { useSession } from '@/store'
import { Dialog } from '@/components/app/Dialog'

/**
 * Prompt 33 (BILL-6): incidents and planned maintenance the platform owner posted for this school (or for every
 * school), from the server (GET /api/v1/notices), for every signed-in person and in a support view. Shown while the
 * shared rule says so on the server's clock: an open incident, maintenance in progress, or maintenance starting
 * within 48 hours. A notice's title and updates are data and stay as written; the frame is translated for parents
 * and staff (English in the console). An incident or a maintenance in progress can't be hidden; a planned one can,
 * for this browser session.
 */
const REFRESH_MS = 5 * 60_000
const VISIBLE = 2
const DISMISSED_KEY = 'schoolos.noticesDismissed'

function readDismissed(): string[] {
  try {
    const raw = sessionStorage.getItem(DISMISSED_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}

function writeDismissed(ids: string[]): void {
  try {
    sessionStorage.setItem(DISMISSED_KEY, JSON.stringify(ids.slice(-50)))
  } catch {
    // Private windows and blocked storage: the notice just comes back on the next page load.
  }
}

const canDismiss = (n: PublicNotice) => n.kind === 'maintenance' && n.status === 'scheduled'

function noticeText(n: PublicNotice, t: TFunction<'shell'>): string {
  if (n.kind === 'incident') return t('banner.incident', { title: n.title })
  const end = n.endsAt ? formatTime(new Date(n.endsAt)) : ''
  if (n.status === 'in_progress') return t('banner.maintenance.inProgress', { title: n.title, end })
  const start = new Date(n.startsAt)
  return t('banner.maintenance.scheduled', {
    title: n.title,
    day: formatDate(start, { lang: t.lang }),
    start: formatTime(start),
    end,
  })
}

function NoticeLine({ notice, onDismiss }: { notice: PublicNotice; onDismiss?: () => void }) {
  const t = useT('shell')
  const incident = notice.kind === 'incident'
  const Icon = incident ? TriangleAlert : Wrench
  const latest = incident ? notice.updates[0]?.body : undefined
  return (
    <div className="flex items-start gap-3" data-notice-kind={notice.kind} data-notice-status={notice.status}>
      <Icon className={cn('mt-0.5 size-4 shrink-0', incident ? 'text-bad' : 'text-warn')} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-bold text-ink">{noticeText(notice, t)}</p>
        {latest && <p className="text-xs text-ink2">{latest}</p>}
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={t('banner.dismiss')}
          title={t('banner.dismiss')}
          className="-m-2 shrink-0 rounded-control p-2 text-ink3 hover:text-ink"
        >
          <X className="size-4" aria-hidden />
        </button>
      )}
    </div>
  )
}

export function NoticeBanner() {
  const t = useT('shell')
  const server = useSession((s) => s.source === 'server')
  const skew = useSession((s) => s.serverSkewMs ?? 0)
  const [dismissed, setDismissed] = useState<string[]>(readDismissed)
  const [showAll, setShowAll] = useState(false)
  const query = useQuery({
    queryKey: noticeKeys.school,
    queryFn: () => noticesApi.school(),
    enabled: server,
    refetchInterval: REFRESH_MS,
    refetchOnWindowFocus: true,
    retry: false,
  })
  if (!server || !query.data) return null
  // The server already applied the rule; applying it again on its clock drops a window that ended since the fetch.
  const now = new Date(Date.now() + skew)
  const notices = query.data.notices.filter((n) => noticeShowsBanner(n, now) && !(canDismiss(n) && dismissed.includes(n.id)))
  if (!notices.length) return null
  // What can't wait comes first.
  const ordered = [...notices].sort((a, b) => Number(canDismiss(a)) - Number(canDismiss(b)))
  const more = ordered.length - VISIBLE
  const dismiss = (id: string) => {
    const next = [...dismissed, id]
    setDismissed(next)
    writeDismissed(next)
  }
  const statusLink = (
    <a
      href={statusPageUrl()}
      target="_blank"
      rel="noreferrer"
      className="inline-flex shrink-0 items-center gap-1 text-sm font-semibold text-role underline-offset-2 hover:underline"
    >
      {t('banner.statusPage')}
      <ExternalLink className="size-3.5" aria-hidden />
    </a>
  )
  return (
    <div role="status" className="border-b border-line bg-paper px-4 py-2.5 lg:px-7" data-testid="notice-banner">
      <div className="mx-auto flex w-full max-w-[1440px] flex-wrap items-start gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-2">
          {ordered.slice(0, VISIBLE).map((n) => (
            <NoticeLine key={n.id} notice={n} onDismiss={canDismiss(n) ? () => dismiss(n.id) : undefined} />
          ))}
        </div>
        <div className="flex shrink-0 items-center gap-4">
          {more > 0 && (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="text-sm font-semibold text-role underline-offset-2 hover:underline"
            >
              {t('banner.more', { count: more })}
            </button>
          )}
          {statusLink}
        </div>
      </div>
      <Dialog open={showAll} onOpenChange={setShowAll} title={t('banner.allTitle')}>
        <div className="flex flex-col gap-4">
          {ordered.map((n) => (
            <NoticeLine key={n.id} notice={n} />
          ))}
        </div>
      </Dialog>
    </div>
  )
}
