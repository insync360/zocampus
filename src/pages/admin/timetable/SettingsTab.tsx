import { Fragment, useState } from 'react'
import { cn } from '@/lib/utils'
import { formatTime } from '@/lib/format'
import {
  bellSchedule,
  getSectionSubjects,
  getSectionTimetable,
  getSubjectTeacher,
  getTeachersForSubject,
  getTimetable,
  getTimetableSections,
  getTimetableSettings,
  sectionLabel,
  subjectShort,
  type TimetableSettings,
  type Weekday,
} from '@/mock'
import { defaultTimetableSettings } from '@/mock/data/timetableConsole'
import { useLiveData } from '@/store'
import { useTimetableActions } from '@/data/timetable/actions'
import { actionErrorMessage } from '@/data/people/actions'
import { DataTable, EmptyState, FilterBar, SectionCard, StatusPill, toast, type Column, type FilterDef, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DAY_NAMES, teacherName } from './plan'

const WEEKDAYS: Weekday[] = [1, 2, 3, 4, 5, 6]
const clone = (s: TimetableSettings): TimetableSettings => ({ ...s, bells: s.bells.map((b) => ({ ...b })), lunch: { ...s.lunch }, workingDays: [...s.workingDays] })
function addMinutes(hhmm: string, minutes: number) {
  const [h, m] = hhmm.split(':').map(Number)
  const t = Math.min(h * 60 + m + minutes, 23 * 60 + 59)
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
}
const minutesBetween = (a: string, b: string) => {
  const [ah, am] = a.split(':').map(Number)
  const [bh, bm] = b.split(':').map(Number)
  return bh * 60 + bm - (ah * 60 + am)
}

/** Periods, timings and working days, and who teaches each subject in each section. */
export function SettingsTab({ focusSectionId }: { focusSectionId?: string }) {
  useLiveData()
  const { saveTimetableSettings: saveSettings } = useTimetableActions()
  const [saving, setSaving] = useState(false)
  const saved = getTimetableSettings()
  const [draft, setDraft] = useState<TimetableSettings>(() => clone(saved))
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)

  function setPeriods(n: number) {
    setDraft((d) => {
      const bells = d.bells.slice(0, n)
      while (bells.length < n) {
        const last = bells[bells.length - 1]
        const start = last ? (last.period === d.lunchAfter ? d.lunch.endTime : last.endTime) : '08:30'
        bells.push({ period: bells.length + 1, startTime: start, endTime: addMinutes(start, 45) })
      }
      return { ...d, periodsPerDay: n, bells, lunchAfter: Math.min(d.lunchAfter, n - 1) }
    })
  }
  const setBell = (i: number, field: 'startTime' | 'endTime', value: string) =>
    setDraft((d) => ({ ...d, bells: d.bells.map((b, j) => (j === i ? { ...b, [field]: value } : b)) }))
  const toggleDay = (day: Weekday) =>
    setDraft((d) => ({ ...d, workingDays: d.workingDays.includes(day) ? d.workingDays.filter((x) => x !== day) : [...d.workingDays, day].sort((a, b) => a - b) }))

  const errors: string[] = []
  draft.bells.forEach((b, i) => {
    if (b.endTime <= b.startTime) errors.push(`Period ${b.period} ends before it starts.`)
    const prev = draft.bells[i - 1]
    if (prev) {
      const afterLunch = prev.period === draft.lunchAfter
      const prevEnd = afterLunch ? draft.lunch.endTime : prev.endTime
      if (b.startTime < prevEnd) errors.push(`Period ${b.period} starts before ${afterLunch ? 'lunch' : `period ${prev.period}`} ends.`)
    }
  })
  const beforeLunch = draft.bells.find((b) => b.period === draft.lunchAfter)
  if (draft.lunch.endTime <= draft.lunch.startTime) errors.push('Lunch ends before it starts.')
  else if (beforeLunch && draft.lunch.startTime < beforeLunch.endTime) errors.push(`Lunch starts before period ${beforeLunch.period} ends.`)
  if (!draft.workingDays.length) errors.push('Choose at least one working day.')
  const outside = getTimetable().filter((t) => !draft.workingDays.includes(t.day) || t.period > draft.periodsPerDay).length

  async function save() {
    setSaving(true)
    try {
      await saveSettings(clone(draft))
    } catch (error) {
      toast.error('Settings not saved', { description: actionErrorMessage(error) })
      return
    } finally {
      setSaving(false)
    }
    toast.success('Settings saved', {
      description: `${draft.periodsPerDay} periods · ${formatTime(draft.bells[0].startTime)}–${formatTime(draft.bells[draft.bells.length - 1].endTime)} · ${draft.workingDays.map((d) => DAY_NAMES[d]).join(', ')}`,
    })
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <SectionCard title="School day">
          <div className="flex flex-col gap-4 p-5">
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="tt-periods">Periods per day</Label>
                <Select value={String(draft.periodsPerDay)} onValueChange={(v) => setPeriods(Number(v))}>
                  <SelectTrigger id="tt-periods" className="bg-paper">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {[5, 6, 7, 8, 9, 10].map((n) => (
                      <SelectItem key={n} value={String(n)}>
                        {n} periods
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="tt-lunch-after">Lunch after</Label>
                <Select value={String(draft.lunchAfter)} onValueChange={(v) => setDraft((d) => ({ ...d, lunchAfter: Number(v) }))}>
                  <SelectTrigger id="tt-lunch-after" className="bg-paper">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {draft.bells.slice(0, -1).map((b) => (
                      <SelectItem key={b.period} value={String(b.period)}>
                        Period {b.period}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="tt-lunch-start">Lunch starts</Label>
                <Input id="tt-lunch-start" type="time" value={draft.lunch.startTime} onChange={(e) => setDraft((d) => ({ ...d, lunch: { ...d.lunch, startTime: e.target.value } }))} className="bg-paper" />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="tt-lunch-end">Lunch ends</Label>
                <Input id="tt-lunch-end" type="time" value={draft.lunch.endTime} onChange={(e) => setDraft((d) => ({ ...d, lunch: { ...d.lunch, endTime: e.target.value } }))} className="bg-paper" />
              </div>
            </div>
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-sm font-semibold text-ink">Working days</legend>
              <div className="flex flex-wrap gap-1.5">
                {WEEKDAYS.map((d) => {
                  const on = draft.workingDays.includes(d)
                  return (
                    <button
                      key={d}
                      type="button"
                      aria-pressed={on}
                      onClick={() => toggleDay(d)}
                      className={cn('h-9 w-14 cursor-pointer rounded-control border text-sm font-semibold', on ? 'border-role bg-role-tint text-role' : 'border-line bg-paper text-ink3 hover:bg-paper2')}
                    >
                      {DAY_NAMES[d]}
                    </button>
                  )
                })}
              </div>
              <p className="text-xs text-ink3">Sunday is always a holiday. School holidays come from the calendar.</p>
            </fieldset>
          </div>
        </SectionCard>

        <SectionCard title="Period timings" aside={`${draft.periodsPerDay} periods · ${formatTime(draft.bells[0].startTime)}–${formatTime(draft.bells[draft.bells.length - 1].endTime)}`}>
          <p className="border-b border-line bg-paper2 px-4 py-2.5 text-xs text-ink2">
            Builder only: these timings shape this grid. Teacher Today, the parent timetable and the registers keep the school bell schedule (
            {bellSchedule.length} periods, {formatTime(bellSchedule[0].startTime)}–{formatTime(bellSchedule[bellSchedule.length - 1].endTime)}).
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm" aria-label="Period timings">
              <thead>
                <tr className="bg-paper2 text-xs text-ink2">
                  <th scope="col" className="h-9 px-4 text-left font-bold">
                    Period
                  </th>
                  <th scope="col" className="px-2 text-left font-bold">
                    Starts
                  </th>
                  <th scope="col" className="px-2 text-left font-bold">
                    Ends
                  </th>
                  <th scope="col" className="px-4 text-right font-bold">
                    Length
                  </th>
                </tr>
              </thead>
              <tbody>
                {draft.bells.map((b, i) => (
                  <Fragment key={b.period}>
                    <tr className="border-b border-line">
                      <th scope="row" className="px-4 py-1.5 text-left font-bold text-ink">
                        P{b.period}
                      </th>
                      <td className="px-2 py-1.5">
                        <Input type="time" aria-label={`Period ${b.period} starts`} value={b.startTime} onChange={(e) => setBell(i, 'startTime', e.target.value)} className="h-9 w-32 bg-paper" />
                      </td>
                      <td className="px-2 py-1.5">
                        <Input type="time" aria-label={`Period ${b.period} ends`} value={b.endTime} onChange={(e) => setBell(i, 'endTime', e.target.value)} className="h-9 w-32 bg-paper" />
                      </td>
                      <td className="px-4 py-1.5 text-right text-ink2 tabular-nums">{Math.max(0, minutesBetween(b.startTime, b.endTime))} min</td>
                    </tr>
                    {b.period === draft.lunchAfter && (
                      <tr className="border-b border-line bg-paper2">
                        <th scope="row" className="px-4 py-1.5 text-left text-xs font-bold text-ink2">
                          Lunch
                        </th>
                        <td colSpan={2} className="px-2 py-1.5 text-xs text-ink3 tabular-nums">
                          {formatTime(draft.lunch.startTime)}–{formatTime(draft.lunch.endTime)}
                        </td>
                        <td className="px-4 py-1.5 text-right text-xs text-ink3 tabular-nums">{Math.max(0, minutesBetween(draft.lunch.startTime, draft.lunch.endTime))} min</td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-col gap-3 border-t border-line px-4 py-3">
            {errors.length > 0 && (
              <ul role="alert" className="flex flex-col gap-1 text-sm text-bad">
                {errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            )}
            {outside > 0 && (
              <p className="flex items-center gap-2 text-sm text-ink2">
                <StatusPill variant="warn" size="sm">
                  {outside} lessons
                </StatusPill>
                fall outside these days and periods. They stay in the timetable but won't show in the grid.
              </p>
            )}
            <div className="flex items-center justify-end gap-2">
              <Button variant="outline" onClick={() => setDraft(clone(defaultTimetableSettings))}>
                Reset to default
              </Button>
              <Button disabled={!dirty || errors.length > 0 || saving} onClick={save}>
                Save settings
              </Button>
            </div>
          </div>
        </SectionCard>
      </div>

      <SubjectTeachers focusSectionId={focusSectionId} />
    </div>
  )
}

interface MappingRow {
  id: string
  sectionId: string
  subjectId: string
  perWeek: number
}

/** Section × subject → teacher. Only teachers who take that subject are offered. */
function SubjectTeachers({ focusSectionId }: { focusSectionId?: string }) {
  useLiveData()
  const { setSubjectTeacher } = useTimetableActions()
  const SECTIONS = getTimetableSections()
  const focus = SECTIONS.find((s) => s.id === focusSectionId)
  const [filters, setFilters] = useState<FilterValues>(() => (focus && !focus.sample ? { section: focus.id } : {}))

  const rows: MappingRow[] = SECTIONS.flatMap((s) => getSectionSubjects(s.id).map((x) => ({ id: `${s.id}|${x.subjectId}`, sectionId: s.id, ...x })))
  const q = typeof filters.q === 'string' ? filters.q.trim().toLowerCase() : ''
  const filtered = rows.filter((r) => {
    const teacher = getSubjectTeacher(r.sectionId, r.subjectId)
    return (
      (!filters.section || r.sectionId === filters.section) &&
      (!filters.missing || !teacher) &&
      (!q || subjectShort(r.subjectId).toLowerCase().includes(q) || teacherName(teacher).toLowerCase().includes(q))
    )
  })
  const missing = rows.filter((r) => !getSubjectTeacher(r.sectionId, r.subjectId)).length
  const defs: FilterDef[] = [
    { type: 'search', id: 'q', label: 'Search', placeholder: 'Subject or teacher' },
    { type: 'select', id: 'section', label: 'Section', allLabel: 'All sections', options: SECTIONS.map((s) => ({ value: s.id, label: sectionLabel(s.id) })) },
    { type: 'toggle', id: 'missing', label: `Missing a teacher (${missing})` },
  ]

  const columns: Column<MappingRow>[] = [
    { id: 'section', header: 'Section', accessor: (r) => sectionLabel(r.sectionId), width: '90px', cell: (r) => <span className="font-semibold text-ink">{sectionLabel(r.sectionId)}</span> },
    { id: 'subject', header: 'Subject', accessor: (r) => subjectShort(r.subjectId), cell: (r) => subjectShort(r.subjectId) },
    { id: 'perWeek', header: 'Periods/week', accessor: (r) => r.perWeek, align: 'right', width: '120px' },
    {
      id: 'teacher',
      header: 'Teacher',
      width: '260px',
      cell: (r) => {
        const teacherId = getSubjectTeacher(r.sectionId, r.subjectId)
        const options = getTeachersForSubject(r.subjectId)
        return (
          <Select
            value={teacherId ?? ''}
            onValueChange={async (v) => {
              try {
                await setSubjectTeacher(r.sectionId, r.subjectId, v)
                toast.success('Subject teacher updated', { description: `${sectionLabel(r.sectionId)} ${subjectShort(r.subjectId)} · ${teacherName(v)}` })
              } catch (error) {
                toast.error('Subject teacher not updated', { description: actionErrorMessage(error) })
              }
            }}
          >
            <SelectTrigger aria-label={`${sectionLabel(r.sectionId)} ${subjectShort(r.subjectId)} teacher`} className={cn('h-9 w-full bg-paper', !teacherId && 'text-ink3')}>
              <SelectValue placeholder="Choose teacher" />
            </SelectTrigger>
            <SelectContent>
              {options.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )
      },
    },
    {
      id: 'grid',
      header: 'In the timetable',
      cell: (r) => {
        const inGrid = getSectionTimetable(r.sectionId).filter((t) => t.subjectId === r.subjectId)
        if (!inGrid.length) return <span className="text-ink3">Not placed yet</span>
        const mapped = getSubjectTeacher(r.sectionId, r.subjectId)
        const others = [...new Set(inGrid.filter((t) => t.teacherId !== mapped).map((t) => t.teacherId))]
        return (
          <span className="text-ink2">
            {inGrid.length} {inGrid.length === 1 ? 'period' : 'periods'}
            {others.length ? <span className="text-ink3"> · {others.map(teacherName).join(', ')} in the grid</span> : ''}
          </span>
        )
      },
    },
  ]

  return (
    <SectionCard title="Subject teachers" aside="New periods and Auto-fill use these. Existing periods keep their teacher until you change them in the grid.">
      <div className="p-4">
        <DataTable
          label="Subject teachers"
          data={filtered}
          columns={columns}
          getRowId={(r) => r.id}
          pageSize={20}
          toolbar={<FilterBar filters={defs} values={filters} onChange={setFilters} />}
          emptyState={
            <EmptyState
              compact
              module="aca"
              title={q ? `No subjects match "${String(filters.q).trim()}"` : 'No subjects match these filters'}
              description="Clear the filters to see every section and subject."
              action={{ label: 'Clear filters', onClick: () => setFilters({}) }}
            />
          }
        />
      </div>
    </SectionCard>
  )
}
