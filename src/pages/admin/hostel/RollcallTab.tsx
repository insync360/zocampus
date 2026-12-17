import { useEffect, useState } from 'react'
import { ClipboardCheck, Clock } from 'lucide-react'
import type { ApiRollcallBuildingSummary, ApiRollcallSummary } from '@shared/hostel-rollcall'
import { LoadGate } from '@/data/LoadGate'
import { fromQuery } from '@/data/loader'
import { useRollcallNight } from '@/data/hostel/rollcall-hooks'
import { hostelNow, istDateTime, nightBefore, rollcallStatus, timeLabel, tonight } from '@/data/hostel/rollcall-view'
import { formatDate, parseISODate } from '@/lib/format'
import { EmptyState, StatusPill } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RollcallByForm } from './RollcallByForm'
import { RollcallRegisterPanel } from './RollcallRegisterPanel'

interface Props {
  /** hostel.rollcall.correct (the admin): corrects a register and sets the "expected by" time. */
  canCorrect: boolean
  onDesign: () => void
}

/**
 * The night roll call (Task 12): each building taken or not by the school's "roll call expected by" time, its counts
 * and absentees, for tonight or any past night. A building opens its register; the admin corrects it there, with a
 * reason. The warden takes the roll call in the app.
 */
export function RollcallTab({ canCorrect, onDesign }: Props) {
  // Tonight moves on at 06:00: checked every minute and when the window comes back into focus. A night the user picked
  // stays; following tonight (nothing picked) moves on with it.
  const [today, setToday] = useState(() => tonight())
  const [picked, setPicked] = useState<string | null>(null)
  useEffect(() => {
    const tick = () => setToday(tonight())
    const id = window.setInterval(tick, 60_000)
    window.addEventListener('focus', tick)
    return () => {
      window.clearInterval(id)
      window.removeEventListener('focus', tick)
    }
  }, [])
  const night = picked ?? today
  const setNight = (n: string) => setPicked(n === today ? null : n)
  const query = useRollcallNight(night)
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1.5">
            <Label htmlFor="rc-night" className="text-ink2">
              Night of
            </Label>
            <Input
              id="rc-night"
              type="date"
              className="w-44"
              value={night}
              max={today}
              onChange={(e) => e.target.value && e.target.value <= today && setNight(e.target.value)}
            />
          </div>
          <Button variant="outline" onClick={() => setNight(nightBefore(night))}>
            Previous night
          </Button>
          {night !== today && (
            <Button variant="outline" onClick={() => setNight(today)}>
              Tonight
            </Button>
          )}
        </div>
        {query.data && <RollcallBy rollcallBy={query.data.rollcallBy} canEdit={canCorrect} />}
      </div>
      <LoadGate loader={fromQuery(query)}>
        {query.data && <NightView summary={query.data} canCorrect={canCorrect} isTonight={night === today} onDesign={onDesign} />}
      </LoadGate>
    </div>
  )
}

function RollcallBy({ rollcallBy, canEdit }: { rollcallBy: string; canEdit: boolean }) {
  const [editing, setEditing] = useState(false)
  if (editing) return <RollcallByForm rollcallBy={rollcallBy} onDone={() => setEditing(false)} />
  return (
    <div className="flex items-center gap-3 text-sm text-ink2">
      <Clock className="size-4 text-ink3" aria-hidden />
      <span>
        Roll call expected by <span className="font-semibold text-ink">{timeLabel(rollcallBy)}</span>
      </span>
      {canEdit && (
        <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
          Change time
        </Button>
      )}
    </div>
  )
}

function NightView({
  summary,
  canCorrect,
  isTonight,
  onDesign,
}: {
  summary: ApiRollcallSummary
  canCorrect: boolean
  isTonight: boolean
  onDesign: () => void
}) {
  const [open, setOpen] = useState<string | null>(null)
  const now = hostelNow()
  const { buildings, night, rollcallBy } = summary
  if (buildings.length === 0) {
    return (
      <EmptyState
        module="hos"
        icon={ClipboardCheck}
        title="No buildings yet"
        description={canCorrect ? 'Add a building with its rooms, then list its wardens. They take the roll call in the app.' : 'The admin sets up the buildings. Their roll calls show here.'}
        action={canCorrect ? { label: 'Design the layout', onClick: onDesign } : undefined}
      />
    )
  }
  const taken = buildings.filter((b) => b.status === 'submitted').length
  const absent = buildings.reduce((n, b) => n + b.counts.absent, 0)
  return (
    <>
      <p className="text-sm text-ink2">
        {isTonight ? 'Tonight' : formatDate(parseISODate(night), { year: true })}: {taken} of {buildings.length}{' '}
        {buildings.length === 1 ? 'building' : 'buildings'} taken · {absent} absent
      </p>
      <div className="grid gap-4 lg:grid-cols-2">
        {buildings.map((b) => (
          <BuildingCard key={b.buildingId} building={b} pill={rollcallStatus(b.status, night, rollcallBy, now)} onOpen={() => setOpen(b.buildingId)} />
        ))}
      </div>
      <RollcallRegisterPanel buildingId={open} night={night} canCorrect={canCorrect} onClose={() => setOpen(null)} />
    </>
  )
}

function BuildingCard({
  building: b,
  pill,
  onOpen,
}: {
  building: ApiRollcallBuildingSummary
  pill: ReturnType<typeof rollcallStatus>
  onOpen: () => void
}) {
  const c = b.counts
  return (
    <section aria-label={b.buildingName} className="rounded-card bg-paper p-5 ring-1 ring-line">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-base font-bold text-ink">{b.buildingName}</h3>
          <p className="text-sm text-ink3">
            {b.submittedAt ? `Sent ${istDateTime(b.submittedAt)}` : `${c.boarders} ${c.boarders === 1 ? 'boarder' : 'boarders'}`}
          </p>
        </div>
        <StatusPill variant={pill.variant}>{pill.label}</StatusPill>
      </div>
      <dl className="mt-4 grid grid-cols-5 gap-2 text-center">
        {(
          [
            ['Present', c.present],
            ['Absent', c.absent],
            ['On leave', c.onLeave],
            ['Away', c.away],
            ['Not marked', c.unmarked],
          ] as const
        ).map(([label, n]) => (
          <div key={label} className="rounded-control bg-paper2 px-1 py-2">
            <dt className="text-[11px] text-ink3">{label}</dt>
            <dd className={`text-lg font-extrabold tabular-nums ${label === 'Absent' && n > 0 ? 'text-bad' : 'text-ink'}`}>{n}</dd>
          </div>
        ))}
      </dl>
      {b.absentees.length > 0 && (
        <div className="mt-4">
          <h4 className="text-sm font-semibold text-ink">Absent</h4>
          <ul className="mt-1 space-y-1 text-sm text-ink2">
            {b.absentees.map((a) => (
              <li key={a.studentId}>
                {a.name} <span className="text-ink3">· room {a.roomNumber}, bed {a.bedLabel}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="mt-4 flex justify-end">
        <Button variant="outline" onClick={onOpen}>
          Open register
        </Button>
      </div>
    </section>
  )
}
