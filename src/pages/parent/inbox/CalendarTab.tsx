import { useState } from 'react'
import { ChevronLeft, ChevronRight, CircleCheck } from 'lucide-react'
import { cn } from '@/lib/utils'
import { EVENT_STYLE } from '@/lib/design'
import { formatDate, formatMonthYear, formatTime, parseISODate } from '@/lib/format'
import {
  getEventsOn,
  getHoliday,
  getPtmBooking,
  getPtmSetups,
  getPtmSlots,
  getSection,
  getStaff,
  sectionLabel,
  TODAY_ISO,
  type CalendarEvent,
  type Student,
} from '@/mock'
import { useDataStore } from '@/store'
import { EmptyState, SidePanel, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'

const FIRST_MONTH = '2026-06'
const LAST_MONTH = '2027-03'
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
function shiftMonth(month: string, n: number) {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(y, m - 1 + n, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

/** Calendar events plus named past holidays (e.g. 15 Aug) that aren't calendar events. */
function eventsOn(day: string): CalendarEvent[] {
  const events = getEventsOn(day)
  const holiday = getHoliday(day)
  if (holiday && !events.some((e) => e.type === 'holiday')) events.push({ id: `hol-${day}`, title: holiday, date: day, type: 'holiday' })
  return events
}

/** Month grid with type-coloured events, an agenda on the right, and PTM slot booking (one booking per child and PTM). */
export function CalendarTab({ child, initialDate }: { child: Student; initialDate?: string | null }) {
  const validDate = initialDate && /^\d{4}-\d{2}-\d{2}$/.test(initialDate) ? initialDate : null
  const [month, setMonth] = useState((validDate ?? TODAY_ISO).slice(0, 7))
  const [selectedDate, setSelectedDate] = useState<string | null>(validDate)
  const [bookingOpen, setBookingOpen] = useState(false)
  const [bookingEventId, setBookingEventId] = useState<string | null>(null)

  const teacher = getStaff(getSection(child.sectionId)?.classTeacherId ?? '')
  // PTMs this family can book: the 12 Sep PTM and any set up in Communication → PTM for the child's section and class teacher.
  const ptms = teacher ? getPtmSetups().filter((p) => p.sectionIds.includes(child.sectionId) && p.teacherIds.includes(teacher.id)) : []
  const isBookable = (eventId: string) => ptms.some((p) => p.eventId === eventId)
  const bookingFor = (eventId: string) => (isBookable(eventId) ? getPtmBooking(child.id, eventId) : undefined)
  const bookingPtm = ptms.find((p) => p.eventId === bookingEventId)

  const [y, m] = month.split('-').map(Number)
  const daysInMonth = new Date(y, m, 0).getDate()
  const offset = (new Date(y, m - 1, 1).getDay() + 6) % 7
  const days = Array.from({ length: daysInMonth }, (_, i) => iso(y, m, i + 1))

  // Agenda: each event once, on its first day in this month.
  const seen = new Set<string>()
  const agenda = days.flatMap((day) => eventsOn(day).filter((e) => !seen.has(e.id) && seen.add(e.id)).map((e) => ({ e, day })))

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_340px] items-start gap-6">
      <section className="overflow-hidden rounded-card border border-line bg-paper">
        <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5">
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="icon-sm" aria-label="Previous month" disabled={month <= FIRST_MONTH} onClick={() => setMonth(shiftMonth(month, -1))}>
              <ChevronLeft />
            </Button>
            <h3 className="min-w-40 text-center text-base font-bold text-ink" aria-live="polite">
              {formatMonthYear(month)}
            </h3>
            <Button variant="ghost" size="icon-sm" aria-label="Next month" disabled={month >= LAST_MONTH} onClick={() => setMonth(shiftMonth(month, 1))}>
              <ChevronRight />
            </Button>
          </div>
          {month !== TODAY_ISO.slice(0, 7) && (
            <Button variant="outline" size="sm" onClick={() => setMonth(TODAY_ISO.slice(0, 7))}>
              This month
            </Button>
          )}
        </header>
        <div className="p-3">
          <div className="grid grid-cols-7 gap-1">
            {WEEK.map((d) => (
              <div key={d} className="pb-1 text-center text-xs font-semibold text-ink3">
                {d}
              </div>
            ))}
            {Array.from({ length: offset }, (_, i) => (
              <div key={`blank-${i}`} aria-hidden />
            ))}
            {days.map((day) => {
              const events = eventsOn(day)
              const d = parseISODate(day)
              const isToday = day === TODAY_ISO
              const selected = day === selectedDate
              return (
                <button
                  key={day}
                  type="button"
                  onClick={() => setSelectedDate(selected ? null : day)}
                  aria-pressed={selected}
                  aria-label={`${formatDate(d)}${events.length ? `: ${events.map((e) => e.title).join(', ')}` : ''}`}
                  className={cn(
                    'flex min-h-24 cursor-pointer flex-col gap-1 rounded-control p-1.5 text-left hover:bg-paper2',
                    d.getDay() === 0 && 'bg-paper2/60',
                    selected && 'bg-role-tint hover:bg-role-tint',
                    isToday && 'ring-2 ring-role ring-inset',
                  )}
                >
                  <span className={cn('text-xs font-bold tabular-nums', isToday ? 'text-role' : d.getDay() === 0 ? 'text-ink3' : 'text-ink2')}>{d.getDate()}</span>
                  {events.slice(0, 2).map((e) => {
                    const booked = e.type === 'ptm' ? bookingFor(e.id) : undefined
                    return (
                      <span key={e.id} className={cn('truncate rounded-sm px-1.5 py-0.5 text-[11px] leading-tight font-semibold', EVENT_STYLE[e.type].chip)}>
                        {booked ? `PTM · ${formatTime(booked.time)}` : e.title}
                      </span>
                    )
                  })}
                  {events.length > 2 && <span className="px-1 text-[11px] text-ink3">+{events.length - 2} more</span>}
                </button>
              )
            })}
          </div>
          <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 border-t border-line pt-3 text-xs text-ink2" aria-label="Legend">
            {(Object.keys(EVENT_STYLE) as (keyof typeof EVENT_STYLE)[]).map((k) => (
              <li key={k} className="flex items-center gap-1.5">
                <span aria-hidden className={cn('size-2.5 rounded-sm', EVENT_STYLE[k].dot)} />
                {EVENT_STYLE[k].label}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section aria-labelledby="agenda" className="overflow-hidden rounded-card border border-line bg-paper">
        <header className="flex items-baseline justify-between gap-2 border-b border-line px-5 py-3.5">
          <h3 id="agenda" className="text-base font-bold text-ink">
            Agenda
          </h3>
          <span className="text-sm text-ink3">{formatMonthYear(month)}</span>
        </header>
        {selectedDate && eventsOn(selectedDate).length === 0 && (
          <p className="border-b border-line bg-paper2 px-5 py-2.5 text-sm text-ink2">Nothing scheduled on {formatDate(parseISODate(selectedDate))}.</p>
        )}
        {agenda.length === 0 ? (
          <EmptyState
            compact
            title={`No events in ${formatMonthYear(month)}`}
            description="School events, exams and holidays appear here."
            action={month !== TODAY_ISO.slice(0, 7) ? { label: 'Go to this month', onClick: () => setMonth(TODAY_ISO.slice(0, 7)) } : undefined}
          />
        ) : (
          <ul className="divide-y divide-line">
            {agenda.map(({ e, day }) => {
              const d = parseISODate(e.date)
              const highlighted = selectedDate != null && e.date <= selectedDate && selectedDate <= (e.endDate ?? e.date)
              const booked = bookingFor(e.id)
              return (
                <li key={e.id} className={cn('flex gap-3 px-5 py-3.5', highlighted && 'bg-role-tint')}>
                  <span className="flex w-11 shrink-0 flex-col items-center rounded-control bg-paper2 py-1">
                    <span className="text-[10px] font-bold text-ink3 uppercase">{formatDate(d).slice(0, 3)}</span>
                    <span className="text-lg leading-none font-extrabold text-ink tabular-nums">{d.getDate()}</span>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={cn('inline-block rounded-sm px-1.5 py-0.5 text-[11px] font-semibold', EVENT_STYLE[e.type].chip)}>{EVENT_STYLE[e.type].label}</span>
                    <span className="mt-1 block text-sm font-semibold text-ink">{e.title}</span>
                    <span className="block text-xs text-ink3">
                      {e.endDate ? `${formatDate(d)} to ${formatDate(parseISODate(e.endDate))}` : formatDate(parseISODate(day))}
                    </span>
                    {isBookable(e.id) &&
                      (booked ? (
                        <StatusPill variant="good" size="sm" className="mt-2">
                          Booked: {formatTime(booked.time)} with {teacher?.name}
                        </StatusPill>
                      ) : (
                        e.date >= TODAY_ISO && (
                          <Button
                            size="sm"
                            className="mt-2"
                            onClick={() => {
                              setBookingEventId(e.id)
                              setBookingOpen(true)
                            }}
                          >
                            Book a slot
                          </Button>
                        )
                      ))}
                  </span>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {teacher && bookingPtm && (
        <PtmBookingPanel
          key={bookingPtm.eventId}
          open={bookingOpen}
          onOpenChange={setBookingOpen}
          child={child}
          teacherId={teacher.id}
          teacherName={teacher.name}
          eventId={bookingPtm.eventId}
          date={bookingPtm.date}
          slotMinutes={bookingPtm.slotMinutes}
        />
      )}
    </div>
  )
}

interface PtmBookingPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  child: Student
  teacherId: string
  teacherName: string
  /** The PTM's calendar event. */
  eventId: string
  date: string
  slotMinutes: number
}

/** Slots with the class teacher on one PTM day. One booking per child and PTM; taken slots are disabled. */
function PtmBookingPanel({ open, onOpenChange, child, teacherId, teacherName, eventId, date, slotMinutes }: PtmBookingPanelProps) {
  const bookPtmSlot = useDataStore((s) => s.bookPtmSlot)
  const [picked, setPicked] = useState<string | null>(null)
  const booking = getPtmBooking(child.id, eventId)
  const slots = getPtmSlots(teacherId, child.id, eventId)

  function book() {
    if (!picked) return
    if (bookPtmSlot({ eventId, studentId: child.id, staffId: teacherId, time: picked })) {
      toast.success('Slot booked', { description: `${formatTime(picked)} with ${teacherName} · ${formatDate(parseISODate(date))}` })
      setPicked(null)
      onOpenChange(false)
    } else {
      toast.error('That slot is no longer free', { description: 'Pick another time.' })
    }
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o)
        if (!o) setPicked(null)
      }}
      title="Book a PTM slot"
      description={`${formatDate(parseISODate(date))} · ${teacherName}, class teacher of ${sectionLabel(child.sectionId)}`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {booking ? 'Close' : 'Cancel'}
          </Button>
          {!booking && (
            <Button disabled={!picked} onClick={book}>
              {picked ? `Book ${formatTime(picked)}` : 'Pick a slot'}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {booking ? (
          <div className="flex items-start gap-3 rounded-card bg-paper2 p-4">
            <CircleCheck className="mt-0.5 size-5 shrink-0 text-good" aria-hidden />
            <div>
              <p className="text-sm font-bold text-ink">
                Booked: {formatTime(booking.time)} with {teacherName}
              </p>
              <p className="text-xs text-ink3">A slot can be booked once per PTM. To change it, message the class teacher.</p>
            </div>
          </div>
        ) : (
          <p className="text-sm text-ink2">
            Each meeting is {slotMinutes} minutes. Pick a free slot for {child.firstName}.
          </p>
        )}

        <div role="radiogroup" aria-label="PTM slots" className="grid grid-cols-3 gap-2">
          {slots.map((s) => {
            const disabled = Boolean(booking) || s.status !== 'free'
            const chosen = picked === s.time
            return (
              <button
                key={s.time}
                type="button"
                role="radio"
                aria-checked={chosen || s.status === 'mine'}
                disabled={disabled}
                onClick={() => setPicked(s.time)}
                className={cn(
                  'flex h-14 flex-col items-center justify-center rounded-control border text-sm font-semibold transition-colors',
                  s.status === 'mine' && 'border-role bg-role-tint text-role',
                  s.status === 'taken' && 'cursor-not-allowed border-line bg-paper2 text-ink3 line-through',
                  s.status === 'free' && !disabled && (chosen ? 'cursor-pointer border-role bg-role-tint text-role ring-2 ring-role/30' : 'cursor-pointer border-line text-ink hover:bg-paper2'),
                  s.status === 'free' && disabled && 'cursor-not-allowed border-line text-ink3 opacity-60',
                )}
              >
                {formatTime(s.time)}
                <span className="text-[10px] font-medium no-underline">{s.status === 'mine' ? 'Your slot' : s.status === 'taken' ? 'Taken' : chosen ? 'Selected' : 'Free'}</span>
              </button>
            )
          })}
        </div>
      </div>
    </SidePanel>
  )
}
