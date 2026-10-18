import { Fragment, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Copy, Plus, Printer, Wand2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDayMonth, formatTime } from '@/lib/format'
import {
  getCurrentPeriod,
  getHoliday,
  getSectionSubjects,
  getSectionTimetable,
  getSubjectTeacher,
  getSubstitution,
  getTeacherLoad,
  getTeachersAway,
  getTeachersForSubject,
  getTimetable,
  getTimetableClash,
  getTimetableSections,
  PERIOD_NORM,
  sectionLabel,
  subjectShort,
  TODAY_ISO,
  type BellPeriod,
} from '@/mock'
import { useLiveData } from '@/store'
import { useTimetableActions } from '@/data/timetable/actions'
import { actionErrorMessage } from '@/data/people/actions'
import { Dialog, EmptyState, SectionCard, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DAY_NAMES, dateInWeek, gridShape, isoOf, makeSlot, planAutoFill, planCopy, planSwap, shortName, teacherName, weekStart } from './plan'
import { useYearWriteBlock } from '@/data/years/mode'

const WEEKS = [0, 1, 2, 3]
const weekLabel = (o: number) =>
  `${o === 0 ? 'This week' : o === 1 ? 'Next week' : `In ${o} weeks`} · ${formatDayMonth(weekStart(o))}–${formatDayMonth(dateInWeek(weekStart(o), 6))}`

interface ClassTimetableTabProps {
  sectionId: string
  onSection: (id: string) => void
  onOpenTeacher: (id: string) => void
  onOpenSettings: (sectionId: string) => void
}

/** A section's week (days × periods). Click a cell to set its subject and teacher; clashes are blocked unless swapped. */
export function ClassTimetableTab({ sectionId, onSection, onOpenTeacher, onOpenSettings }: ClassTimetableTabProps) {
  const yearLock = useYearWriteBlock('setup')
  useLiveData()
  const navigate = useNavigate()
  const { updateTimetable } = useTimetableActions()
  const SECTIONS = getTimetableSections()
  const [saving, setSaving] = useState(false)
  const [week, setWeek] = useState(0)
  const [openCell, setOpenCell] = useState<string | null>(null)
  const [copyOpen, setCopyOpen] = useState(false)
  const [target, setTarget] = useState('')

  const label = sectionLabel(sectionId)
  const { days, bells, lunchAfter, lunch } = gridShape()
  const slots = getSectionTimetable(sectionId)
  const at = (day: number, period: number) => slots.find((t) => t.day === day && t.period === period)
  const monday = weekStart(week)
  const now = week === 0 ? getCurrentPeriod() : undefined
  const cols = days.map((day) => {
    const date = dateInWeek(monday, day)
    const iso = isoOf(date)
    return { day, date, iso, holiday: getHoliday(iso), isToday: iso === TODAY_ISO, away: new Set(getTeachersAway(iso).map((a) => a.teacher.id)) }
  })
  const inGrid = slots.filter((t) => days.includes(t.day) && bells.some((b) => b.period === t.period)).length
  const gaps = days.length * bells.length - inGrid
  const withTimetable = new Set(getTimetable().map((t) => t.sectionId))

  const subjects = getSectionSubjects(sectionId)
  const mapped = subjects.filter((s) => getSubjectTeacher(sectionId, s.subjectId))
  const teacherIds = [...new Set([...slots.map((t) => t.teacherId), ...mapped.map((s) => getSubjectTeacher(sectionId, s.subjectId)!)])]
  const rail = teacherIds
    .map((id) => ({
      id,
      name: teacherName(id),
      load: getTeacherLoad(id),
      here: slots.filter((t) => t.teacherId === id).length,
      subjects: [...new Set(slots.filter((t) => t.teacherId === id).map((t) => subjectShort(t.subjectId)))].join(', ') || 'No periods here yet',
    }))
    .sort((a, b) => b.load - a.load || a.name.localeCompare(b.name))
  const scale = Math.max(PERIOD_NORM + 4, ...rail.map((r) => r.load))

  async function autoFill() {
    const plan = planAutoFill(sectionId)
    if (!plan.filled.length) {
      toast.info(gaps ? 'No periods could be filled' : 'No gaps to fill', {
        description: gaps ? (plan.unmapped.length ? `Choose teachers for ${label}'s subjects in Settings first.` : 'Every subject teacher is busy in the empty periods.') : `${label}'s week is full.`,
      })
      return
    }
    setSaving(true)
    try {
      await updateTimetable(plan.filled)
    } catch (error) {
      toast.error('Gaps not filled', { description: actionErrorMessage(error) })
      return
    } finally {
      setSaving(false)
    }
    const where = plan.filled
      .slice(0, 3)
      .map((t) => `${DAY_NAMES[t.day]} P${t.period} ${subjectShort(t.subjectId)} (${shortName(t.teacherId)})`)
      .join(', ')
    toast.success('Gaps filled', {
      description: `${label} · ${where}${plan.filled.length > 3 ? ` +${plan.filled.length - 3} more` : ''} · no clashes${
        plan.left.length
          ? ` · ${plan.left.length} left empty (${plan.unmapped.length ? `${plan.unmapped.length} ${plan.unmapped.length === 1 ? 'subject has' : 'subjects have'} no teacher yet` : 'no free subject teacher'})`
          : ''
      }`,
    })
  }

  const copyPreview = target ? planCopy(sectionId, target) : undefined
  async function copy() {
    if (!copyPreview) return
    setSaving(true)
    try {
      await updateTimetable(copyPreview.cells, copyPreview.clear)
    } catch (error) {
      toast.error('Timetable not copied', { description: actionErrorMessage(error) })
      return
    } finally {
      setSaving(false)
    }
    toast.success('Timetable copied', {
      description: `${label} → ${sectionLabel(target)} · ${copyPreview.cells.length} periods${copyPreview.left.length ? `, ${copyPreview.left.length} left empty` : ''}`,
    })
    setCopyOpen(false)
    onSection(target)
    setTarget('')
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={sectionId} onValueChange={onSection}>
          <SelectTrigger aria-label="Section" className="w-52 bg-paper">
            <span className="text-ink3">Section:</span>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SECTIONS.map((s) => (
              <SelectItem key={s.id} value={s.id}>
                {s.className}-{s.sectionName}
                {withTimetable.has(s.id) ? '' : ' · not set up'}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={String(week)} onValueChange={(v) => setWeek(Number(v))}>
          <SelectTrigger aria-label="Week" className="w-64 bg-paper">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {WEEKS.map((o) => (
              <SelectItem key={o} value={String(o)}>
                {weekLabel(o)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-sm text-ink3 tabular-nums">
          {inGrid} of {days.length * bells.length} periods set{gaps ? ` · ${gaps} empty` : ''}
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button variant="outline" onClick={autoFill} disabled={saving || yearLock.blocked}>
            <Wand2 />
            Auto-fill gaps
          </Button>
          <Button variant="outline" onClick={() => setCopyOpen(true)} disabled={!slots.length || yearLock.blocked}>
            <Copy />
            Copy to section
          </Button>
          <Button variant="outline" onClick={() => navigate(`/print/timetable/${sectionId}`)}>
            <Printer />
            Print
          </Button>
        </div>
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_280px]">
        {slots.length === 0 ? (
          <EmptyState
            module="aca"
            title={`${label}'s timetable isn't on School OS yet`}
            description={`${label} has a subject teacher for ${mapped.length} of ${subjects.length} subjects${mapped.length ? ` (${mapped.map((s) => `${subjectShort(s.subjectId)}: ${teacherName(getSubjectTeacher(sectionId, s.subjectId))}`).join(', ')})` : ''}. Choose the rest in Settings, then Auto-fill gaps builds the week around the other sections with no clashes.`}
            action={{ label: 'Set subject teachers', onClick: () => onOpenSettings(sectionId) }}
          />
        ) : (
          <div className="overflow-x-auto rounded-card border border-line bg-paper">
            <table className="w-full min-w-[820px] table-fixed border-separate border-spacing-0 text-sm" aria-label={`${label} timetable, ${weekLabel(week)}`}>
              <colgroup>
                <col className="w-20" />
                {cols.map((c) => (
                  <col key={c.day} />
                ))}
              </colgroup>
              <thead>
                <tr className="bg-paper2">
                  <th scope="col" className="h-12 px-3 text-left text-xs font-semibold text-ink3 shadow-[inset_0_-1px_0_var(--color-line)]">
                    Period
                  </th>
                  {cols.map((c) => (
                    <th key={c.day} scope="col" className={cn('px-2 text-left shadow-[inset_0_-1px_0_var(--color-line)]', c.isToday && 'bg-role-tint')}>
                      <span className={cn('block text-sm font-bold', c.isToday ? 'text-role' : 'text-ink')}>{DAY_NAMES[c.day]}</span>
                      <span className="block truncate text-xs font-medium text-ink3">
                        {formatDayMonth(c.date)}
                        {c.isToday ? ' · Today' : c.holiday ? ` · ${c.holiday}` : ''}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {bells.map((b) => (
                  <Fragment key={b.period}>
                    <tr>
                      <th scope="row" className="border-b border-line px-3 py-2 text-left align-top">
                        <span className="block text-sm font-bold text-ink">P{b.period}</span>
                        <span className="block text-xs font-medium text-ink3 tabular-nums">{formatTime(b.startTime)}</span>
                      </th>
                      {cols.map((c) => {
                        const slot = at(c.day, b.period)
                        const key = `${c.day}|${b.period}`
                        const sub = slot ? getSubstitution(c.iso, sectionId, b.period) : undefined
                        const uncovered = Boolean(slot && !sub && c.away.has(slot.teacherId) && c.iso >= TODAY_ISO)
                        const isNow = c.isToday && now === b.period
                        return (
                          <td key={c.day} className={cn('border-b border-line p-1 align-top', c.isToday && 'bg-role-tint/40', c.holiday && 'bg-paper2')}>
                            <Popover open={openCell === key} onOpenChange={(o) => setOpenCell(o ? key : null)}>
                              <PopoverTrigger asChild>
                                <button
                                  type="button"
                                  data-cell={key}
                                  aria-label={`${DAY_NAMES[c.day]} period ${b.period}: ${slot ? `${subjectShort(slot.subjectId)}, ${teacherName(slot.teacherId)}${sub ? `, substitute ${teacherName(sub.substituteId)}` : ''}` : 'empty'}. Edit`}
                                  className={cn(
                                    'flex min-h-[4.25rem] w-full cursor-pointer flex-col items-start gap-0.5 rounded-control px-2 py-1.5 text-left',
                                    slot ? 'bg-aca-tint hover:ring-1 hover:ring-aca/40' : 'border border-dashed border-line text-ink3 hover:border-aca/50 hover:text-aca',
                                    isNow && 'ring-2 ring-role',
                                    c.holiday && 'opacity-60',
                                  )}
                                >
                                  {slot ? (
                                    <>
                                      <span className="flex w-full items-start justify-between gap-1">
                                        <span className="truncate text-xs font-bold text-aca">{subjectShort(slot.subjectId)}</span>
                                        {isNow && <span className="rounded-full bg-role px-1.5 text-[10px] leading-4 font-bold text-white">Now</span>}
                                      </span>
                                      <span className={cn('block w-full truncate text-xs', sub || uncovered ? 'text-ink3 line-through' : 'text-ink2')}>{shortName(slot.teacherId)}</span>
                                      {sub ? (
                                        <StatusPill variant="warn" size="sm">
                                          Sub: {teacherName(sub.substituteId)}
                                        </StatusPill>
                                      ) : uncovered ? (
                                        <StatusPill variant="bad" size="sm">
                                          No cover
                                        </StatusPill>
                                      ) : (
                                        <span className="block w-full truncate text-[11px] text-ink3">{slot.room}</span>
                                      )}
                                    </>
                                  ) : (
                                    <span className="flex items-center gap-1 text-xs font-semibold">
                                      <Plus className="size-3.5" aria-hidden />
                                      Add
                                    </span>
                                  )}
                                </button>
                              </PopoverTrigger>
                              <PopoverContent side="right" align="start" collisionPadding={16} className="w-[360px] rounded-card border-line bg-paper p-0 text-ink shadow-lg">
                                {openCell === key && <CellEditor sectionId={sectionId} day={c.day} bell={b} date={c.date} onDone={() => setOpenCell(null)} />}
                              </PopoverContent>
                            </Popover>
                          </td>
                        )
                      })}
                    </tr>
                    {b.period === lunchAfter && (
                      <tr>
                        <th scope="row" className="border-b border-line bg-paper2 px-3 py-1.5 text-left text-xs font-bold text-ink2">
                          Lunch
                        </th>
                        <td colSpan={cols.length} className="border-b border-line bg-paper2 px-3 py-1.5 text-xs font-semibold tracking-wide text-ink3 uppercase">
                          Lunch · {formatTime(lunch.startTime)}–{formatTime(lunch.endTime)}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <SectionCard title="Workload" aside={`Norm ${PERIOD_NORM}/week`}>
          {rail.length ? (
            <ul className="flex flex-col divide-y divide-line">
              {rail.map((r) => (
                <li key={r.id}>
                  <button type="button" onClick={() => onOpenTeacher(r.id)} className="flex w-full cursor-pointer flex-col gap-1.5 px-4 py-2.5 text-left hover:bg-paper2" aria-label={`${r.name}: ${r.load} periods a week. Open their timetable`}>
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-semibold text-ink">{r.name}</span>
                      <span className="text-sm font-bold text-ink tabular-nums">{r.load}</span>
                    </span>
                    <span aria-hidden className="relative block h-2 rounded-full bg-paper2 ring-1 ring-line ring-inset">
                      <span className="absolute inset-y-0 left-0 rounded-full bg-aca" style={{ width: `${(r.load / scale) * 100}%` }} />
                      <span className="absolute top-1/2 h-3 w-[2px] -translate-y-1/2 rounded-full bg-ink" style={{ left: `${(PERIOD_NORM / scale) * 100}%` }} />
                    </span>
                    <span className="flex items-center justify-between gap-2 text-xs text-ink3">
                      <span className="truncate">
                        {r.subjects}
                        {r.here ? ` · ${r.here} here` : ''}
                      </span>
                      {r.load > PERIOD_NORM && (
                        <StatusPill variant="warn" size="sm">
                          Over by {r.load - PERIOD_NORM}
                        </StatusPill>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 py-3 text-sm text-ink3">No teachers yet. Choose subject teachers in Settings.</p>
          )}
        </SectionCard>
      </div>

      <p className="text-xs text-ink3">
        The week repeats every week. Substitutes show on the dates they cover ("Sub: …"); "No cover" means the teacher is away that day and nobody is assigned yet.
      </p>

      <Dialog
        open={copyOpen}
        onOpenChange={(o) => {
          setCopyOpen(o)
          if (!o) setTarget('')
        }}
        title={`Copy ${label}'s timetable`}
        description="The target section gets the same subjects in the same periods, taught by its own subject teachers."
        footer={
          <>
            <Button variant="outline" onClick={() => setCopyOpen(false)}>
              Cancel
            </Button>
            <Button disabled={!copyPreview || saving || yearLock.blocked} onClick={copy}>
              Copy timetable
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="copy-target">Copy to</Label>
            <Select value={target} onValueChange={setTarget}>
              <SelectTrigger id="copy-target" className="bg-paper">
                <SelectValue placeholder="Choose a section" />
              </SelectTrigger>
              <SelectContent>
                {SECTIONS.filter((s) => s.id !== sectionId).map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.className}-{s.sectionName}
                    {withTimetable.has(s.id) ? ' · has a timetable' : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {copyPreview && (
            <p className="rounded-control bg-paper2 px-3 py-2 text-sm text-ink2">
              {copyPreview.cells.length} periods will be copied.{' '}
              {copyPreview.left.length
                ? `${copyPreview.left.length} stay empty because ${sectionLabel(target)}'s subject teacher is busy then or not chosen yet.`
                : 'No gaps.'}
              {copyPreview.clear.length ? ` ${sectionLabel(target)}'s current ${copyPreview.clear.length} periods are replaced.` : ''}
            </p>
          )}
        </div>
      </Dialog>
    </div>
  )
}

interface CellEditorProps {
  sectionId: string
  day: number
  bell: BellPeriod
  date: Date
  onDone: () => void
}

/** The cell popover: subject, then teacher (from the subject teachers; changeable). A clash blocks Save unless swapped. */
function CellEditor({ sectionId, day, bell, date, onDone }: CellEditorProps) {
  const cellLock = useYearWriteBlock('setup')
  const { updateTimetable } = useTimetableActions()
  const [saving, setSaving] = useState(false)
  const period = bell.period
  const slot = getSectionTimetable(sectionId).find((t) => t.day === day && t.period === period)
  const subjects = getSectionSubjects(sectionId)
  const defaultTeacher = (subjectId: string) => getSubjectTeacher(sectionId, subjectId) ?? getTeachersForSubject(subjectId)[0]?.id ?? ''
  const [subjectId, setSubjectId] = useState(slot?.subjectId ?? subjects[0]?.subjectId ?? '')
  const [teacherId, setTeacherId] = useState(slot?.teacherId ?? defaultTeacher(subjectId))
  const teachers = getTeachersForSubject(subjectId)
  const mapped = getSubjectTeacher(sectionId, subjectId)
  const clash = teacherId ? getTimetableClash(teacherId, day, period, sectionId) : undefined
  const swap = clash ? planSwap({ sectionId, day, period }, subjectId, teacherId) : undefined
  const unchanged = slot?.subjectId === subjectId && slot?.teacherId === teacherId
  const sub = getSubstitution(isoOf(date), sectionId, period)
  const where = `${sectionLabel(sectionId)} · ${DAY_NAMES[day]} · Period ${period}`

  // Each write waits for the API (which refuses a clash too); on failure the popover stays open with the reason.
  async function write(cells: Parameters<typeof updateTimetable>[0], clearCells: Parameters<typeof updateTimetable>[1], failed: string) {
    setSaving(true)
    try {
      await updateTimetable(cells, clearCells)
      return true
    } catch (error) {
      toast.error(failed, { description: actionErrorMessage(error) })
      return false
    } finally {
      setSaving(false)
    }
  }
  async function save() {
    if (!(await write([makeSlot(sectionId, day, period, subjectId, teacherId)], [], 'Period not saved'))) return
    toast.success('Period saved', { description: `${where} · ${subjectShort(subjectId)} with ${teacherName(teacherId)}` })
    onDone()
  }
  async function doSwap() {
    if (!swap) return
    if (!(await write(swap.cells, swap.clear, 'Periods not swapped'))) return
    toast.success('Periods swapped', { description: swap.summary })
    onDone()
  }
  async function clear() {
    if (!(await write([], [{ sectionId, day, period }], 'Period not cleared'))) return
    toast.success('Period cleared', { description: `${where} is empty` })
    onDone()
  }

  return (
    <div className="flex flex-col">
      <div className="border-b border-line px-4 py-3">
        <p className="text-sm font-bold text-ink">{where}</p>
        <p className="text-xs text-ink3">
          {formatTime(bell.startTime)}–{formatTime(bell.endTime)} · every {DAY_NAMES[day]}
          {sub ? ` · ${formatDayMonth(date)}: Sub ${teacherName(sub.substituteId)}` : ''}
        </p>
      </div>
      <div className="flex flex-col gap-3 px-4 py-3">
        <fieldset>
          <legend className="mb-1.5 text-xs font-semibold text-ink2">Subject</legend>
          <div className="grid grid-cols-3 gap-1.5">
            {subjects.map((s) => (
              <button
                key={s.subjectId}
                type="button"
                aria-pressed={s.subjectId === subjectId}
                onClick={() => {
                  setSubjectId(s.subjectId)
                  setTeacherId(defaultTeacher(s.subjectId))
                }}
                className={cn(
                  'h-8 cursor-pointer truncate rounded-control border px-2 text-xs font-semibold',
                  s.subjectId === subjectId ? 'border-aca bg-aca-tint text-aca' : 'border-line bg-paper text-ink2 hover:bg-paper2',
                )}
              >
                {subjectShort(s.subjectId)}
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="mb-1.5 text-xs font-semibold text-ink2">Teacher</legend>
          {teachers.length ? (
            <ul role="radiogroup" aria-label="Teacher" className="flex max-h-44 flex-col gap-1 overflow-y-auto">
              {teachers.map((t) => {
                const busy = getTimetableClash(t.id, day, period, sectionId)
                const on = t.id === teacherId
                return (
                  <li key={t.id}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => setTeacherId(t.id)}
                      className={cn('flex w-full cursor-pointer items-center justify-between gap-2 rounded-control border px-2.5 py-1.5 text-left', on ? 'border-role bg-role-tint' : 'border-line hover:bg-paper2')}
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-semibold text-ink">{t.name}</span>
                        <span className="block text-xs text-ink3">
                          {getTeacherLoad(t.id)} periods/week{t.id === mapped ? ' · subject teacher' : ''}
                        </span>
                      </span>
                      {busy ? <span className="shrink-0 text-xs font-semibold text-bad">Busy · {sectionLabel(busy.sectionId)}</span> : <span className="shrink-0 text-xs font-semibold text-good">Free</span>}
                    </button>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="text-xs text-ink3">Nobody on the staff takes {subjectShort(subjectId)} yet. Add a teacher in Staff.</p>
          )}
        </fieldset>
        {clash && (
          <div role="alert" className="flex flex-col gap-2 rounded-control bg-bad/[0.06] p-3 ring-1 ring-bad/30 ring-inset">
            <p className="text-sm font-bold text-bad">Clash: teaching {sectionLabel(clash.sectionId)}</p>
            <p className="text-xs text-ink2">
              {teacherName(teacherId)} has {sectionLabel(clash.sectionId)} {subjectShort(clash.subjectId)} in this period. Pick a free teacher, or swap: {swap?.summary}
            </p>
            <Button size="sm" variant="outline" className="self-start bg-paper" onClick={doSwap} disabled={saving || cellLock.blocked}>
              Swap
            </Button>
          </div>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-line px-4 py-3">
        {slot ? (
          <Button size="sm" variant="ghost" onClick={clear} disabled={saving || cellLock.blocked}>
            Clear period
          </Button>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={onDone}>
            Cancel
          </Button>
          <Button size="sm" disabled={!teacherId || Boolean(clash) || unchanged || saving || cellLock.blocked} onClick={save}>
            Save period
          </Button>
        </div>
      </div>
    </div>
  )
}
