import { useState } from 'react'
import { BellRing, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatTime, parseISODate } from '@/lib/format'
import {
  getFreeTeachers,
  getHoliday,
  getSubstitution,
  getSubstitutions,
  getTeachersAway,
  getTimetableTeachers,
  schoolSections,
  sectionLabel,
  subjectShort,
  getStaffLeaveForCover,
  getTimetableToday,
  type TimetableSlot,
} from '@/mock'
import { useDataStore, useLiveData, useSession } from '@/store'
import type { NotifyResult } from '@shared/timetable'
import { useTimetableActions } from '@/data/timetable/actions'
import { useSubstitutionDayLoader } from '@/data/timetable/loaders'
import { actionErrorMessage } from '@/data/people/actions'
import { Avatar, EmptyState, SectionCard, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { isoOf, teacherName } from './plan'
import { useYearWriteBlock } from '@/data/years/mode'
import { YearLockHint } from '@/components/app'

const dayLabel = (iso: string) => (iso === getTimetableToday() ? 'Today' : formatDate(parseISODate(iso)))

/** School days from `from` to `to` (inclusive), skipping Sundays. */
function schoolDays(from: string, to: string) {
  const out: string[] = []
  for (let d = parseISODate(from); isoOf(d) <= to; d.setDate(d.getDate() + 1)) if (d.getDay() !== 0) out.push(isoOf(d))
  return out
}

/** Cover for teachers who are away: who's away and their periods · free teachers for a period · the day's substitutions. */
export function SubstitutionsTab({ onOpenClass }: { onOpenClass: (sectionId: string) => void }) {
  const yearLock = useYearWriteBlock()
  // The demo's fixed day, or a real school's real date.
  const today = getTimetableToday()
  useLiveData()
  const userName = useSession((s) => s.currentUser?.name ?? 'Office')
  const { assignSubstitute, removeSubstitute, notifySubstitutes } = useTimetableActions()
  const [busy, setBusy] = useState(false)
  const recordStaffAttendance = useDataStore((s) => s.recordStaffAttendance)
  const [date, setDate] = useState(today)
  const [picked, setPicked] = useState<{ date: string; sectionId: string; period: number } | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [absentPick, setAbsentPick] = useState('')

  const closed = parseISODate(date).getDay() === 0 ? 'Sunday' : getHoliday(date)
  const away = getTeachersAway(date)
  const subs = getSubstitutions(date)
  const periods = away.flatMap((a) => a.periods.map((p) => ({ p, absentId: a.teacher.id })))
  const covered = periods.filter(({ p }) => getSubstitution(date, p.sectionId, p.period)).length
  const current =
    (picked?.date === date && periods.find(({ p }) => p.sectionId === picked.sectionId && p.period === picked.period)) ||
    periods.find(({ p }) => !getSubstitution(date, p.sectionId, p.period)) ||
    periods[0]
  const currentSub = current ? getSubstitution(date, current.p.sectionId, current.p.period) : undefined
  // In an API session the date's substitutions and the free teachers come from the API (which ranks them).
  const { freeLoading } = useSubstitutionDayLoader(date, current ? { period: current.p.period, subjectId: current.p.subjectId } : undefined)
  const free = current ? getFreeTeachers(date, current.p.period, current.p.subjectId) : []
  const shownFree = showAll ? free : free.slice(0, 8)
  const unsent = subs.filter((s) => !s.notified)

  // Upcoming days with approved staff leave, for quick picking.
  const leaveDays = [
    ...new Set(
      getStaffLeaveForCover()
        .filter((l) => l.status === 'approved' && l.to >= today)
        .flatMap((l) => schoolDays(l.from < today ? today : l.from, l.to)),
    ),
  ]
    .sort()
    .slice(0, 6)
  const awayIds = new Set(away.map((a) => a.teacher.id))

  function pick(p: TimetableSlot) {
    setPicked({ date, sectionId: p.sectionId, period: p.period })
    setShowAll(false)
  }

  /** Runs a write; on failure says why and returns false. One at a time. */
  async function run(write: () => Promise<unknown>, failed: string) {
    setBusy(true)
    try {
      await write()
      return true
    } catch (error) {
      toast.error(failed, { description: actionErrorMessage(error) })
      return false
    } finally {
      setBusy(false)
    }
  }

  async function assign(substituteId: string) {
    if (!current) return
    const ok = await run(
      () => assignSubstitute({ date, sectionId: current.p.sectionId, period: current.p.period, subjectId: current.p.subjectId, absentTeacherId: current.absentId, substituteId }),
      'Substitute not assigned',
    )
    if (!ok) return
    toast.success('Substitute assigned', {
      description: `${teacherName(substituteId)} · ${sectionLabel(current.p.sectionId)} ${subjectShort(current.p.subjectId)} · Period ${current.p.period} · ${dayLabel(date)}`,
    })
    // Move on to the next period that still needs cover.
    const nextOpen = periods.find(({ p }) => !(p.sectionId === current.p.sectionId && p.period === current.p.period) && !getSubstitution(date, p.sectionId, p.period))
    if (nextOpen) setPicked({ date, sectionId: nextOpen.p.sectionId, period: nextOpen.p.period })
  }

  function markAbsent() {
    const t = getTimetableTeachers().find((x) => x.id === absentPick)
    if (!t) return
    recordStaffAttendance({ staffId: t.id, date: today, status: 'absent', reason: 'Called in sick · marked from Substitutions', by: userName })
    const n = getTeachersAway(today).find((a) => a.teacher.id === t.id)?.periods.length ?? 0
    toast.success('Marked absent', { description: `${t.name} · ${n} ${n === 1 ? 'period' : 'periods'} today need cover` })
    setAbsentPick('')
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor="sub-date" className="text-ink3">
          Date
        </Label>
        <Input id="sub-date" type="date" min={today} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className="w-44 bg-paper" />
        {[today, ...leaveDays.filter((d) => d !== today)].map((d) => (
          <button
            key={d}
            type="button"
            aria-pressed={d === date}
            onClick={() => setDate(d)}
            className={cn(
              'h-8 cursor-pointer rounded-full border px-3 text-xs font-semibold',
              d === date ? 'border-role bg-role-tint text-role' : 'border-line bg-paper text-ink2 hover:bg-paper2',
            )}
          >
            {dayLabel(d)}
            {d !== today && ` · ${getTeachersAway(d).map((a) => a.teacher.name.split(' ')[0]).join(', ') || 'leave'}`}
          </button>
        ))}
        {!closed && (
          <span className="ml-auto text-sm text-ink2 tabular-nums">
            {away.length} away · {covered} of {periods.length} periods covered
          </span>
        )}
      </div>

      {closed ? (
        <EmptyState module="aca" title={`School is closed on ${dayLabel(date)}`} description={`${closed}: no periods to cover.`} action={{ label: 'Back to today', onClick: () => setDate(today) }} />
      ) : (
        <div className="grid items-start gap-4 md:grid-cols-2 lg:grid-cols-3">
          <SectionCard title="Away" aside={dayLabel(date)}>
            {away.length ? (
              <ul className="flex flex-col divide-y divide-line">
                {away.map((a) => {
                  const paperSection = schoolSections.find((s) => s.classTeacherId === a.teacher.id && !s.sample)
                  return (
                    <li key={a.teacher.id} className="flex flex-col gap-2 px-4 py-3">
                      <div className="flex items-start justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-2.5">
                          <Avatar name={a.teacher.name} size="sm" />
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-semibold text-ink">{a.teacher.name}</span>
                            <span className="block truncate text-xs text-ink3">{a.note}</span>
                          </span>
                        </span>
                        <StatusPill variant={a.kind === 'absent' ? 'bad' : 'neutral'} size="sm">
                          {a.kind === 'absent' ? 'Absent' : 'Leave'}
                        </StatusPill>
                      </div>
                      {a.periods.length ? (
                        <ul className="flex flex-col gap-1">
                          {a.periods.map((p) => {
                            const sub = getSubstitution(date, p.sectionId, p.period)
                            const on = current?.p.sectionId === p.sectionId && current.p.period === p.period
                            return (
                              <li key={p.id}>
                                <button
                                  type="button"
                                  aria-pressed={on}
                                  onClick={() => pick(p)}
                                  className={cn(
                                    'flex w-full cursor-pointer items-center justify-between gap-2 rounded-control border px-2.5 py-1.5 text-left',
                                    on ? 'border-role bg-role-tint' : 'border-line hover:bg-paper2',
                                  )}
                                >
                                  <span className="min-w-0">
                                    <span className="block text-sm font-semibold text-ink">
                                      P{p.period} · {sectionLabel(p.sectionId)} {subjectShort(p.subjectId)}
                                    </span>
                                    <span className="block text-xs text-ink3 tabular-nums">
                                      {formatTime(p.startTime)}–{formatTime(p.endTime)}
                                    </span>
                                  </span>
                                  {sub ? (
                                    <StatusPill variant="good" size="sm">
                                      Sub: {teacherName(sub.substituteId).split(' ')[0]}
                                    </StatusPill>
                                  ) : (
                                    <StatusPill variant="bad" size="sm">
                                      Needs cover
                                    </StatusPill>
                                  )}
                                </button>
                              </li>
                            )
                          })}
                        </ul>
                      ) : (
                        <p className="text-xs text-ink3">
                          No periods on the timetable this day
                          {paperSection ? ` (${sectionLabel(paperSection.id)}, their class, is still on the paper timetable)` : ''}.
                        </p>
                      )}
                    </li>
                  )
                })}
              </ul>
            ) : (
              <div className="p-4">
                <EmptyState compact module="aca" title="Nobody is away" description="No approved leave or absences on this day. Approved leave from HR shows here on its dates." />
              </div>
            )}
            {date === today && (
              <div className="flex flex-col gap-2 border-t border-line px-4 py-3">
                <Label htmlFor="absent-pick" className="text-xs text-ink3">
                  A teacher called in sick?
                </Label>
                <div className="flex gap-2">
                  <Select value={absentPick} onValueChange={setAbsentPick}>
                    <SelectTrigger id="absent-pick" className="min-w-0 flex-1 bg-paper">
                      <SelectValue placeholder="Choose teacher" />
                    </SelectTrigger>
                    <SelectContent>
                      {getTimetableTeachers()
                        .filter((t) => !awayIds.has(t.id))
                        .map((t) => (
                          <SelectItem key={t.id} value={t.id}>
                            {t.name}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                  <Button variant="outline" disabled={!absentPick || yearLock.blocked} onClick={markAbsent}>
                    Mark absent
                  </Button>
                </div>
              </div>
            )}
          </SectionCard>

          <SectionCard
            title={current ? `Free in period ${current.p.period}` : 'Free teachers'}
            aside={current ? `${sectionLabel(current.p.sectionId)} ${subjectShort(current.p.subjectId)} · for ${teacherName(current.absentId).split(' ')[0]}` : undefined}
          >
            {!current ? (
              <p className="px-4 py-3 text-sm text-ink3">Choose a period on the left to see who is free then.</p>
            ) : (
              <>
                {currentSub && (
                  <div className="flex items-center justify-between gap-2 border-b border-line bg-good/[0.05] px-4 py-2.5">
                    <span className="text-sm text-ink">
                      Covered by <span className="font-semibold">{teacherName(currentSub.substituteId)}</span>
                      <span className="text-ink3"> · {formatTime(currentSub.assignedAt)}</span>
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy || yearLock.blocked}
                      onClick={async () => {
                        if (!(await run(() => removeSubstitute(currentSub.id), 'Substitute not removed'))) return
                        toast.success('Substitute removed', { description: `${sectionLabel(currentSub.sectionId)} · Period ${currentSub.period} needs cover again` })
                      }}
                    >
                      Remove
                    </Button>
                  </div>
                )}
                {freeLoading ? (
                  <p className="px-4 py-3 text-sm text-ink3">Finding free teachers…</p>
                ) : free.length ? (
                  <ul className="flex flex-col divide-y divide-line">
                    {shownFree.map((f) => (
                      <li key={f.teacher.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                        <span className="flex min-w-0 items-center gap-2.5">
                          <Avatar name={f.teacher.name} size="sm" />
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-semibold text-ink">{f.teacher.name}</span>
                            <span className="block truncate text-xs text-ink3">
                              {f.teacher.designation} · {f.load} periods/week
                            </span>
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-2">
                          {f.sameSubject && (
                            <StatusPill variant="good" size="sm">
                              Same subject
                            </StatusPill>
                          )}
                          <Button size="sm" variant="outline" disabled={busy || yearLock.blocked} onClick={() => assign(f.teacher.id)} aria-label={`Assign ${f.teacher.name}`}>
                            Assign
                          </Button>
                        </span>
                      </li>
                    ))}
                    {free.length > shownFree.length && (
                      <li className="px-4 py-2">
                        <Button size="sm" variant="ghost" onClick={() => setShowAll(true)}>
                          Show all {free.length}
                        </Button>
                      </li>
                    )}
                  </ul>
                ) : (
                  <p className="px-4 py-3 text-sm text-ink3">Every teacher is busy in period {current.p.period}. Combine the class with another section or ask the class teacher.</p>
                )}
              </>
            )}
          </SectionCard>

          <SectionCard title="Substitutions" aside={`${subs.length} · ${dayLabel(date)}`}>
            {subs.length ? (
              <ul className="flex flex-col divide-y divide-line">
                {subs.map((s) => (
                  <li key={s.id} className="flex items-start justify-between gap-2 px-4 py-2.5">
                    <button type="button" onClick={() => onOpenClass(s.sectionId)} className="min-w-0 cursor-pointer text-left" aria-label={`Open ${sectionLabel(s.sectionId)}'s timetable`}>
                      <span className="block text-sm font-semibold text-ink">
                        P{s.period} · {sectionLabel(s.sectionId)} {subjectShort(s.subjectId)}
                      </span>
                      <span className="block text-xs text-ink2">
                        Sub: {teacherName(s.substituteId)} <span className="text-ink3">for {teacherName(s.absentTeacherId)}</span>
                      </span>
                    </button>
                    <span className="flex shrink-0 items-center gap-1">
                      <StatusPill variant={s.notified ? 'good' : 'neutral'} size="sm">
                        {s.notified ? 'Notified' : 'Not sent'}
                      </StatusPill>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-7"
                        disabled={busy || yearLock.blocked}
                        aria-label={`Remove ${teacherName(s.substituteId)} from period ${s.period}`}
                        onClick={async () => {
                          if (!(await run(() => removeSubstitute(s.id), 'Substitute not removed'))) return
                          toast.success('Substitute removed', { description: `${sectionLabel(s.sectionId)} · Period ${s.period} needs cover again` })
                        }}
                      >
                        <X />
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-4 py-3 text-sm text-ink3">No substitutes yet. Assign a free teacher to each period that needs cover.</p>
            )}
            <div className="flex items-center justify-between gap-2 border-t border-line px-4 py-3">
              <span className="text-xs text-ink3">{unsent.length ? `${unsent.length} not sent yet` : subs.length ? 'Everyone has been told' : ''}</span>
              <YearLockHint lock={yearLock} />
              <Button
                disabled={!unsent.length || busy || yearLock.blocked}
                onClick={async () => {
                  let sent: NotifyResult | null = null
                  if (!(await run(async () => (sent = await notifySubstitutes(date)), 'Teachers not notified'))) return
                  // In an API session the server's count: substitutes with no phone or email stay "Not sent".
                  const result = sent as NotifyResult | null
                  const people = result ? result.substitutes : new Set(unsent.map((s) => s.substituteId)).size
                  const periods = result ? result.periods : unsent.length
                  if (!periods) {
                    toast.error('Teachers not notified', { description: 'None of these substitutes has a phone or email on School OS.' })
                    return
                  }
                  toast.success('Teachers notified', { description: `${people} ${people === 1 ? 'substitute' : 'substitutes'} · ${periods} ${periods === 1 ? 'period' : 'periods'} · ${result ? 'WhatsApp or email' : 'app and WhatsApp'}` })
                }}
              >
                <BellRing />
                Notify teachers
              </Button>
            </div>
          </SectionCard>
        </div>
      )}
    </div>
  )
}
