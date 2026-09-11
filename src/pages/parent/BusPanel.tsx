import { useNavigate } from 'react-router-dom'
import { Phone } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatTime } from '@/lib/format'
import { getRoute, getStaff, type Student } from '@/mock'
import { useT } from '@/i18n'
import { EmptyState, SidePanel, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'

interface BusPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  student: Student
}

/** Route, stop, driver and a mock live status for the child's school bus. */
export function BusPanel({ open, onOpenChange, student }: BusPanelProps) {
  const t = useT('parentCore')
  const c = useT('common')
  const navigate = useNavigate()
  const route = student.routeId ? getRoute(student.routeId) : undefined
  const stopIndex = route?.stops.findIndex((s) => s.name === student.stopName) ?? -1
  const stop = route && stopIndex >= 0 ? route.stops[stopIndex] : undefined
  const previous = route && stopIndex > 0 ? route.stops[stopIndex - 1] : undefined
  const driver = route?.driverId ? getStaff(route.driverId) : undefined

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title={t('bus.title')}
      description={route ? `${route.name} · ${route.area}` : t('bus.noBusDesc', { name: student.firstName })}
      footer={
        route && (
          <>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              {c('close')}
            </Button>
            <Button onClick={() => toast.info(driver ? t('bus.calling', { name: driver.name }) : t('bus.callingDesk'), { description: t('bus.callNote') })}>
              <Phone />
              {driver ? t('bus.callDriver') : t('bus.callDesk')}
            </Button>
          </>
        )
      }
    >
      {!route || !stop ? (
        <EmptyState
          compact
          module="ops"
          title={t('bus.emptyTitle')}
          description={t('bus.emptyDescription')}
          action={{ label: t('bus.emptyAction'), onClick: () => navigate('/parent/inbox?tab=messages') }}
        />
      ) : (
        <div className="flex flex-col gap-6">
          <div className="rounded-card bg-ops-tint p-4 ring-1 ring-ops/20 ring-inset">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <StatusPill variant="good">{t('bus.arriving')}</StatusPill>
              <span className="text-xs text-ink3">{t('bus.live')}</span>
            </div>
            <p className="mt-3 text-sm font-semibold text-ink">
              {previous ? t('bus.left', { stop: previous.name, time: formatTime(previous.time) }) : t('bus.leavingDepot')}
            </p>
            <p className="text-sm text-ink2">{t('bus.expected', { stop: stop.name, time: formatTime(stop.time) })}</p>
          </div>

          <dl className="grid grid-cols-2 gap-x-4 gap-y-4 text-sm">
            <Detail label={t('bus.route')} value={`${route.name}, ${route.area}`} />
            <Detail label={t('bus.stop')} value={stop.name} />
            <Detail label={t('bus.pickupTime')} value={formatTime(stop.time)} />
            <Detail label={t('bus.busNumber')} value={route.vehicleNo} />
            <Detail label={t('bus.driver')} value={driver?.name ?? t('bus.deskHasDetails')} />
          </dl>

          <div>
            <h3 className="mb-3 text-xs font-bold tracking-wide text-ink3 uppercase">{t('bus.stops')}</h3>
            <ol className="relative ml-1.5 border-l-2 border-line">
              {route.stops.map((s, i) => {
                const mine = i === stopIndex
                const passed = i < stopIndex
                const state = mine ? t('bus.childStop', { name: student.firstName }) : passed ? t('bus.passed') : t('bus.upcoming')
                return (
                  <li key={s.name} title={`${s.name} · ${state} · ${formatTime(s.time)}`} className="relative flex items-center justify-between gap-3 pb-4 pl-5 last:pb-0">
                    <span
                      aria-hidden
                      className={cn('absolute top-1 -left-[7px] size-3 rounded-full ring-2 ring-paper', mine ? 'bg-ops' : passed ? 'bg-ops/40' : 'bg-line')}
                    />
                    <span className={cn('min-w-0 text-sm', mine ? 'font-bold text-ink' : 'text-ink2')}>
                      {s.name}
                      {mine && <span className="ml-2 text-xs font-semibold text-ops">{state}</span>}
                      {passed && <span className="ml-2 text-xs text-ink3">{state}</span>}
                      {!mine && !passed && <span className="sr-only"> · {state}</span>}
                    </span>
                    <span className="shrink-0 text-sm whitespace-nowrap text-ink3 tabular-nums">{formatTime(s.time)}</span>
                  </li>
                )
              })}
            </ol>
          </div>
        </div>
      )}
    </SidePanel>
  )
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-ink3">{label}</dt>
      <dd className="font-semibold break-words text-ink">{value}</dd>
    </div>
  )
}
