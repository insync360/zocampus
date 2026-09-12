import { useEffect, useState } from 'react'
import { Pause, Play, RotateCcw } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { StatusKey } from '@/lib/design'
import { formatTime } from '@/lib/format'
import { getRoute, VEHICLES } from '@/mock'
import { SectionCard, StatusPill } from '@/components/app'
import { Button } from '@/components/ui/button'

// A replay of this morning's run: the clock moves one minute every 5 seconds. (The app's clock is 1:10 PM, when the buses are parked.)
const START = 7 * 60
const END = 8 * 60 + 20
/** Route 2 was held up at Silk Board this morning (as in the alert log). */
const DELAY: Record<string, number> = { 'rt-2': 12 }
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3))
const clock = (m: number) => formatTime(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`)

interface BusState {
  label: string
  variant: StatusKey
  /** 0 at the depot, 1 at school */
  progress: number
}

function busState(routeId: string, minute: number): BusState {
  const route = getRoute(routeId)!
  const delay = DELAY[routeId] ?? 0
  const times = route.stops.map((s) => toMin(s.time) + delay)
  const leave = times[0] - 15
  const school = times[times.length - 1] + 12
  const progress = Math.min(1, Math.max(0, (minute - leave) / (school - leave)))
  const late = delay ? ` · ${delay} min late` : ''
  if (minute < leave) return { label: `At the depot · leaves ${clock(leave)}`, variant: 'neutral', progress: 0 }
  const next = times.findIndex((t) => t >= minute)
  if (next >= 0) return { label: `On route · next stop ${route.stops[next].name} ${clock(times[next])}${late}`, variant: delay ? 'warn' : 'good', progress }
  if (minute < school) return { label: `Heading to school · arrives ${clock(school)}${late}`, variant: delay ? 'warn' : 'good', progress }
  return { label: `At school since ${clock(school)}`, variant: 'neutral', progress: 1 }
}

/** Map placeholder with each route as a line into school, plus the bus list; both tick every 5 seconds. */
export function LiveTab() {
  const [minute, setMinute] = useState(7 * 60 + 25)
  const [playing, setPlaying] = useState(true)
  const buses = VEHICLES.filter((v) => v.routeId)

  useEffect(() => {
    if (!playing) return
    const timer = setInterval(() => setMinute((m) => (m >= END ? START : m + 1)), 5000)
    return () => clearInterval(timer)
  }, [playing])

  const cx = 300
  const cy = 170
  const ends = buses.map((_, i) => {
    const angle = (Math.PI * 2 * i) / buses.length - Math.PI / 2
    return { x: cx + Math.cos(angle) * 250, y: cy + Math.sin(angle) * 140 }
  })

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <SectionCard
        title="Live map"
        aside={`Replay of this morning · ${clock(minute)}`}
        action={
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="icon-sm" aria-label={playing ? 'Pause' : 'Play'} onClick={() => setPlaying((p) => !p)}>
              {playing ? <Pause /> : <Play />}
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label="Restart the replay" onClick={() => setMinute(START)}>
              <RotateCcw />
            </Button>
          </div>
        }
      >
        <div className="p-4">
          <svg viewBox="0 0 600 340" role="img" aria-label={`Map placeholder: ${buses.length} routes into school; the bus list has each bus's status`} className="w-full rounded-control bg-paper2">
            {Array.from({ length: 11 }, (_, i) => (
              <line key={`v${i}`} x1={i * 60} y1={0} x2={i * 60} y2={340} stroke="var(--color-line)" strokeWidth={1} />
            ))}
            {Array.from({ length: 6 }, (_, i) => (
              <line key={`h${i}`} x1={0} y1={i * 68} x2={600} y2={i * 68} stroke="var(--color-line)" strokeWidth={1} />
            ))}
            {buses.map((b, i) => {
              const end = ends[i]
              const route = getRoute(b.routeId!)!
              const s = busState(b.routeId!, minute)
              const bx = end.x + (cx - end.x) * s.progress
              const by = end.y + (cy - end.y) * s.progress
              return (
                <g key={b.id}>
                  <line x1={end.x} y1={end.y} x2={cx} y2={cy} stroke="var(--color-ops)" strokeOpacity={0.35} strokeWidth={3} strokeLinecap="round" />
                  {route.stops.map((stop, j) => {
                    const f = (j + 1) / (route.stops.length + 1)
                    return <circle key={stop.name} cx={end.x + (cx - end.x) * f} cy={end.y + (cy - end.y) * f} r={3.5} fill="var(--color-paper)" stroke="var(--color-ops)" strokeWidth={1.5} />
                  })}
                  <text x={end.x} y={end.y + (end.y < cy ? -8 : 16)} textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--color-ink2)">
                    {route.name} · {route.area}
                  </text>
                  <circle cx={bx} cy={by} r={8} fill={s.variant === 'warn' ? 'var(--color-warn)' : 'var(--color-ops)'} stroke="var(--color-paper)" strokeWidth={2} />
                </g>
              )
            })}
            <rect x={cx - 34} y={cy - 14} width={68} height={28} rx={8} fill="var(--color-ink)" />
            <text x={cx} y={cy + 4} textAnchor="middle" fontSize={11} fontWeight={700} fill="var(--color-paper)">
              School
            </text>
          </svg>
          <p className="mt-2 text-xs text-ink3">Map placeholder. Bus positions move along each route as the replay runs.</p>
        </div>
      </SectionCard>

      <SectionCard title="Buses" aside="Updates every 5 seconds">
        <ul className="divide-y divide-line" aria-live="polite">
          {buses.map((b) => {
            const route = getRoute(b.routeId!)!
            const s = busState(b.routeId!, minute)
            return (
              <li key={b.id} className="flex items-start gap-3 px-5 py-3">
                <span className={cn('mt-1.5 size-2.5 shrink-0 rounded-full', s.variant === 'warn' ? 'bg-warn' : s.variant === 'good' ? 'bg-ops' : 'bg-ink3/50')} aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-ink">
                    {route.name} · {route.area} <span className="font-normal text-ink3">· {b.number}</span>
                  </p>
                  <p className="text-sm text-ink2" data-testid={`bus-status-${route.id}`}>
                    {s.label}
                  </p>
                </div>
                <StatusPill variant={s.variant} size="sm">
                  {s.progress >= 1 ? 'At school' : s.progress === 0 ? 'Parked' : s.variant === 'warn' ? 'Delayed' : 'On route'}
                </StatusPill>
              </li>
            )
          })}
        </ul>
      </SectionCard>
    </div>
  )
}
