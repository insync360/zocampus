import { useState } from 'react'
import { ChevronLeft, ChevronRight, CircleCheck } from 'lucide-react'
import { useT } from '@/i18n'
import { cn } from '@/lib/utils'
import { EVENT_STYLE, type EventTypeKey } from '@/lib/design'
import { formatDate, formatMonthYear, formatTime, parseISODate, weekdayName } from '@/lib/format'
import {
  getEventsOn,
  getHoliday,
  getPtmBooking,
  getPtmClassTeacher,
  getPtmSetups,
  getPtmSlots,
  sectionLabel,
  TODAY_ISO,
  type CalendarEvent,
  type Student,
} from '@/mock'
import { useThreadActions } from '@/data/threads/actions'
import { actionErrorMessage } from '@/data/people/actions'
import { EmptyState, SidePanel, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'

const FIRST_MONTH = '2026-06'
const LAST_MONTH = '2027-03'
/** Monday-first week, as weekday numbers (0 = Sunday) for weekdayName. */
const WEEK = [1, 2, 3, 4, 5, 6, 0]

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
  const t = useT('parentInbox')
  const c = useT('common')
  const validDate = initialDate && /^\d{4}-\d{2}-\d{2}$/.test(initialDate) ? initialDate : null
  const [month, setMonth] = useState((validDate ?? TODAY_ISO).slice(0, 7))
  const [selectedDate, setSelectedDate] = useState<string | null>(validDate)
  const [bookingOpen, setBookingOpen] = useState(false)
  const [bookingEventId, setBookingEventId] = useState<string | null>(null)

  const eventLabel = (k: EventTypeKey) => c(`event.${k}` as const)

  // Prompt 23: the class teacher from the PTMs themselves in an API session (the parent's people cache has no class teachers).
  const teacher = getPtmClassTeacher(child)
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
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
      <section className="overflow-hidden rounded-card border border-line bg-paper">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-2.5">
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="icon-sm" aria-label={t('calendar.prevMonth')} disabled={month <= FIRST_MONTH} onClick={() => setMonth(shiftMonth(month, -1))}>
              <ChevronLeft />
            </Button>
            <h3 className="min-w-40 text-center text-base font-bold text-ink" aria-live="polite">
              {formatMonthYear(month)}
            </h3>
            <Button variant="ghost" size="icon-sm" aria-label={t('calendar.nextMonth')} disabled={month >= LAST_MONTH} onClick={() => setMonth(shiftMonth(month, 1))}>
              <ChevronRight />
            </Button>
          </div>
          {month !== TODAY_ISO.slice(0, 7) && (
            <Button variant="outline" size="sm" onClick={() => setMonth(TODAY_ISO.slice(0, 7))}>
              {t('calendar.thisMonth')}
            </Button>
          )}
        </header>
        <div className="p-3">
          <div className="grid grid-cols-7 gap-1">
            {WEEK.map((d) => (
              <div key={d} className="pb-1 text-center text-xs font-semibold text-ink3">
                {weekdayName(d)}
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
                    'flex min-h-24 min-w-0 cursor-pointer flex-col gap-1 rounded-control p-1.5 text-left hover:bg-paper2',
                    d.getDay() === 0 && 'bg-paper2/60',
                    selected && 'bg-role-tint hover:bg-role-tint',
                    isToday && 'ring-2 ring-role ring-inset',
                  )}
                >
                  <span className={cn('text-xs font-bold tabular-nums', isToday ? 'text-role' : d.getDay() === 0 ? 'text-ink3' : 'text-ink2')}>{d.getDate()}</span>
                  {events.slice(0, 2).map((e) => {
                    const booked = e.type === 'ptm' ? bookingFor(e.id) : undefined
                    const label = booked ? t('calendar.ptmAt', { time: formatTime(booked.time) }) : e.title
                    return (
                      <span key={e.id} title={label} className={cn('truncate rounded-sm px-1.5 py-0.5 text-[11px] leading-tight font-semibold', EVENT_STYLE[e.type].chip)}>
                        {label}
                      </span>
                    )
                  })}
                  {events.length > 2 && <span className="px-1 text-[11px] text-ink3">{t('calendar.more', { count: events.length - 2 })}</span>}
                </button>
              )
            })}
          </div>
          <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 border-t border-line pt-3 text-xs text-ink2" aria-label={t('calendar.legend')}>
            {(Object.keys(EVENT_STYLE) as EventTypeKey[]).map((k) => (
              <li key={k} className="flex items-center gap-1.5">
                <span aria-hidden className={cn('size-2.5 rounded-sm', EVENT_STYLE[k].dot)} />
                {eventLabel(k)}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section aria-labelledby="agenda" className="overflow-hidden rounded-card border border-line bg-paper">
        <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-5 py-3.5">
          <h3 id="agenda" className="text-base font-bold text-ink">
            {t('calendar.agenda')}
          </h3>
          <span className="text-sm text-ink3">{formatMonthYear(month)}</span>
        </header>
        {selectedDate && eventsOn(selectedDate).length === 0 && (
          <p className="border-b border-line bg-paper2 px-5 py-2.5 text-sm text-ink2">{t('calendar.nothingOn', { date: formatDate(parseISODate(selectedDate)) })}</p>
        )}
        {agenda.length === 0 ? (
          <EmptyState
            compact
            title={t('calendar.empty.title', { month: formatMonthYear(month) })}
            description={t('calendar.empty.description')}
            action={month !== TODAY_ISO.slice(0, 7) ? { label: t('calendar.empty.action'), onClick: () => setMonth(TODAY_ISO.slice(0, 7)) } : undefined}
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
                    <span className="text-[10px] font-bold text-ink3 uppercase">{weekdayName(d.getDay())}</span>
                    <span className="text-lg leading-none font-extrabold text-ink tabular-nums">{d.getDate()}</span>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={cn('inline-block rounded-sm px-1.5 py-0.5 text-[11px] font-semibold', EVENT_STYLE[e.type].chip)}>{eventLabel(e.type)}</span>
                    <span className="mt-1 block text-sm font-semibold text-ink">{e.title}</span>
                    <span className="block text-xs text-ink3">
                      {e.endDate ? t('calendar.range', { from: formatDate(d), to: formatDate(parseISODate(e.endDate)) }) : formatDate(parseISODate(day))}
                    </span>
                    {isBookable(e.id) &&
                      (booked ? (
                        <StatusPill variant="good" size="sm" className="mt-2 h-auto max-w-full py-0.5 whitespace-normal">
                          {t('calendar.booked', { time: formatTime(booked.time), name: teacher?.name ?? '' })}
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
                            {t('calendar.bookSlot')}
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
  const t = useT('parentInbox')
  const c = useT('common')
  // Prompt 23: the API in a real session (the server refuses a taken slot), the store in a dev-switcher session.
  const { bookPtmSlot } = useThreadActions()
  const [picked, setPicked] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const booking = getPtmBooking(child.id, eventId)
  const slots = getPtmSlots(teacherId, child.id, eventId)

  async function book() {
    if (!picked || saving) return
    setSaving(true)
    try {
      if (await bookPtmSlot({ eventId, studentId: child.id, staffId: teacherId, time: picked })) {
        toast.success(t('ptm.bookedToast'), { description: t('ptm.bookedToastDesc', { time: formatTime(picked), name: teacherName, date: formatDate(parseISODate(date)) }) })
        setPicked(null)
        onOpenChange(false)
      } else {
        toast.error(t('ptm.takenToast'), { description: t('ptm.takenToastDesc') })
        setPicked(null)
      }
    } catch (error) {
      toast.error(t('ptm.bookFailed'), { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  const slotStatus = (status: 'free' | 'taken' | 'mine', chosen: boolean) =>
    status === 'mine' ? t('ptm.slot.mine') : status === 'taken' ? t('ptm.slot.taken') : chosen ? t('ptm.slot.selected') : t('ptm.slot.free')

  return (
    <SidePanel
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o)
        if (!o) setPicked(null)
      }}
      title={t('ptm.title')}
      description={t('ptm.description', { date: formatDate(parseISODate(date)), name: teacherName, class: sectionLabel(child.sectionId) })}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {booking ? c('close') : c('cancel')}
          </Button>
          {!booking && (
            <Button disabled={!picked || saving} onClick={() => void book()}>
              {picked ? t('ptm.bookAt', { time: formatTime(picked) }) : t('ptm.pick')}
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
              <p className="text-sm font-bold text-ink">{t('calendar.booked', { time: formatTime(booking.time), name: teacherName })}</p>
              <p className="text-xs text-ink3">{t('ptm.once')}</p>
            </div>
          </div>
        ) : (
          <p className="text-sm text-ink2">{t('ptm.intro', { minutes: slotMinutes, name: child.firstName })}</p>
        )}

        <div role="radiogroup" aria-label={t('ptm.slots')} className="grid grid-cols-3 gap-2">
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
                  'flex min-h-14 flex-col items-center justify-center rounded-control border px-1 py-1 text-center text-sm font-semibold transition-colors',
                  s.status === 'mine' && 'border-role bg-role-tint text-role',
                  s.status === 'taken' && 'cursor-not-allowed border-line bg-paper2 text-ink3 line-through',
                  s.status === 'free' && !disabled && (chosen ? 'cursor-pointer border-role bg-role-tint text-role ring-2 ring-role/30' : 'cursor-pointer border-line text-ink hover:bg-paper2'),
                  s.status === 'free' && disabled && 'cursor-not-allowed border-line text-ink3 opacity-60',
                )}
              >
                {formatTime(s.time)}
                <span className="text-[10px] font-medium no-underline">{slotStatus(s.status, chosen)}</span>
              </button>
            )
          })}
        </div>
      </div>
    </SidePanel>
  )
}
