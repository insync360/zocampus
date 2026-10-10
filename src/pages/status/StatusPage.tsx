import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, CloudOff, Hourglass, RefreshCw } from 'lucide-react'
import type { PublicNotice, PublicStatus } from '@shared/support'
import { publicStatus, StatusUnavailable } from '@/lib/noticesApi'
import { cn } from '@/lib/utils'
import { Skeleton, useRoleAccent } from '@/components/app'
import { Button } from '@/components/ui/button'
import { formatIst, IMPACT_LABEL, NoticeStatusPill, noticeWhen, OVERALL } from './statusUi'

// /status (Prompt 33, BILL-6): the public status page. No sign-in and no school: it shows only what the platform
// owner posted for every school (GET /api/status), and calls nothing else. People open it when something is wrong,
// so it stands on its own: if the status can't be loaded it says so plainly instead of failing.

const REFRESH_MS = 60_000

function Notice({ notice }: { notice: PublicNotice }) {
  return (
    <article className="rounded-card border border-line bg-paper p-4" data-notice-kind={notice.kind}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="min-w-0 text-base font-bold text-ink">{notice.title}</h3>
        <NoticeStatusPill status={notice.status} />
      </div>
      <p className="mt-1 text-sm text-ink2">
        {notice.kind === 'maintenance' ? 'Planned maintenance' : 'Incident'}
        {notice.impact ? ` · ${IMPACT_LABEL[notice.impact]}` : ''} · {noticeWhen(notice)}
      </p>
      {notice.updates.length > 0 && (
        <ol className="mt-3 flex flex-col gap-3 border-t border-line pt-3">
          {notice.updates.map((u, i) => (
            <li key={`${u.at}-${i}`} className="text-sm">
              <p className="text-ink">{u.body}</p>
              <p className="mt-0.5 text-xs text-ink3">{formatIst(u.at)}</p>
            </li>
          ))}
        </ol>
      )}
    </article>
  )
}

function Section({ title, empty, notices }: { title: string; empty: string; notices: PublicNotice[] }) {
  return (
    <section className="mt-8">
      <h2 className="text-sm font-bold tracking-wide text-ink2 uppercase">{title}</h2>
      {notices.length ? (
        <div className="mt-3 flex flex-col gap-3">
          {notices.map((n) => (
            <Notice key={n.id} notice={n} />
          ))}
        </div>
      ) : (
        <p className="mt-3 rounded-card border border-line bg-paper p-4 text-sm text-ink2">{empty}</p>
      )}
    </section>
  )
}

export default function StatusPage() {
  useRoleAccent('principal')
  const [status, setStatus] = useState<PublicStatus | null>(null)
  const [problem, setProblem] = useState<StatusUnavailable | null>(null)
  const [loading, setLoading] = useState(true)
  const [historyOpen, setHistoryOpen] = useState(false)
  const live = useRef(true)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const next = await publicStatus()
      if (!live.current) return
      setStatus(next)
      setProblem(null)
    } catch (e) {
      if (live.current) setProblem(e instanceof StatusUnavailable ? e : new StatusUnavailable('down'))
    } finally {
      if (live.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    live.current = true
    document.title = 'School OS status'
    void load()
    const timer = setInterval(() => void load(), REFRESH_MS)
    return () => {
      live.current = false
      clearInterval(timer)
    }
  }, [load])

  const overall = status ? OVERALL[status.overall] : null
  const Icon = overall?.icon

  return (
    <div className="min-h-screen bg-paper2">
      <header className="border-b border-line bg-paper">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-3 px-4 py-4">
          <p className="text-lg font-extrabold text-ink">
            School OS <span className="font-semibold text-ink3">status</span>
          </p>
          <a href="/" className="text-sm font-semibold text-brand underline-offset-2 hover:underline">
            Open School OS
          </a>
        </div>
      </header>
      <main className="mx-auto w-full max-w-3xl px-4 py-8" data-testid="status-page">
        {problem && (
          <div role="alert" className="mb-6 flex items-start gap-3 rounded-card border border-line bg-paper p-4">
            {problem.reason === 'busy' ? (
              <Hourglass className="mt-0.5 size-5 shrink-0 text-warn" aria-hidden />
            ) : (
              <CloudOff className="mt-0.5 size-5 shrink-0 text-bad" aria-hidden />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-ink">
                {problem.reason === 'busy' ? 'Too many refreshes just now' : 'We can’t load the status right now'}
              </p>
              <p className="mt-0.5 text-sm text-ink2">
                {problem.reason === 'busy'
                  ? `Please wait ${problem.retryAfterSeconds ? `about ${problem.retryAfterSeconds} seconds` : 'a minute'} and refresh. This page also refreshes by itself every minute.`
                  : 'School OS may be having a problem, or your connection may be down. This page keeps trying every minute. If your school can’t work, call your School OS contact.'}
              </p>
              {status && <p className="mt-1 text-xs text-ink3">Showing what was last loaded, at {formatIst(status.updatedAt)}.</p>}
            </div>
          </div>
        )}

        {!status && loading && <Skeleton className="h-40 w-full" />}

        {status && overall && Icon && (
          <>
            <div className="rounded-panel border border-line bg-paper p-6" data-overall={status.overall}>
              <div className="flex flex-wrap items-center gap-3">
                <Icon className={cn('size-8 shrink-0', overall.tone)} aria-hidden />
                <h1 className="min-w-0 flex-1 text-2xl font-extrabold text-ink">{overall.label}</h1>
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-ink2" aria-live="polite">
                  Updated {formatIst(status.updatedAt)}
                </p>
                <Button variant="outline" size="sm" disabled={loading} onClick={() => void load()}>
                  <RefreshCw className={cn(loading && 'animate-spin')} />
                  Refresh
                </Button>
              </div>
            </div>

            <Section title="Current" empty="No incidents reported. Nothing is under maintenance." notices={status.current} />
            <Section title="Upcoming maintenance" empty="No maintenance is planned." notices={status.upcoming} />

            <section className="mt-8">
              <button
                type="button"
                className="flex w-full items-center justify-between gap-3 rounded-control py-1 text-left"
                aria-expanded={historyOpen}
                aria-controls="status-history"
                onClick={() => setHistoryOpen((o) => !o)}
              >
                <h2 className="text-sm font-bold tracking-wide text-ink2 uppercase">
                  Past 30 days <span className="font-semibold text-ink3 normal-case">({status.history.length})</span>
                </h2>
                <ChevronDown className={cn('size-4 shrink-0 text-ink3 transition-transform', historyOpen && 'rotate-180')} aria-hidden />
              </button>
              <div id="status-history" hidden={!historyOpen}>
                {status.history.length ? (
                  <div className="mt-3 flex flex-col gap-3">
                    {status.history.map((n) => (
                      <Notice key={n.id} notice={n} />
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 rounded-card border border-line bg-paper p-4 text-sm text-ink2">
                    No incidents or maintenance in the past 30 days.
                  </p>
                )}
              </div>
            </section>
          </>
        )}

        {!status && !loading && !problem && <p className="text-sm text-ink2">No status to show yet.</p>}
        {!status && problem && (
          <Button variant="outline" disabled={loading} onClick={() => void load()}>
            <RefreshCw className={cn(loading && 'animate-spin')} />
            Try again
          </Button>
        )}
        <p className="mt-10 text-xs text-ink3">All times are India Standard Time (IST).</p>
      </main>
    </div>
  )
}
