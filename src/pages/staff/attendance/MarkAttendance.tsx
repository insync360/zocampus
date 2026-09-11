import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { CheckCheck, Keyboard, Pencil, Search, StickyNote } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatDateLong, formatTime, parseISODate } from '@/lib/format'
import {
  fullName,
  getApprovedLeave,
  getCorrections,
  getPeriodRegister,
  getPeriodSlot,
  getRegisterRecords,
  getSection,
  getStaff,
  getStudentsBySection,
  NOW_TIME,
  sectionLabel,
  subjectShort,
  TODAY_ISO,
  type AttendanceStatus,
  type Student,
} from '@/mock'
import { useDataStore, useLiveData, useSession } from '@/store'
import { Avatar, DataTable, Dialog, EmptyState, PageHeader, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export type MarkStatus = Exclude<AttendanceStatus, 'holiday'>

/** Shared with the console's register panel (/admin/attendance), so both mark the same way. */
export const STATUSES: { key: MarkStatus; short: string; label: string; hotkey: string; active: string; tint: string }[] = [
  { key: 'present', short: 'P', label: 'Present', hotkey: 'p', active: 'bg-good text-white', tint: 'bg-good/[0.05]' },
  { key: 'absent', short: 'A', label: 'Absent', hotkey: 'a', active: 'bg-bad text-white', tint: 'bg-bad/[0.08]' },
  { key: 'late', short: 'L', label: 'Late', hotkey: 'l', active: 'bg-warn text-white', tint: 'bg-warn/[0.08]' },
  { key: 'halfday', short: 'HD', label: 'Half day', hotkey: 'h', active: 'bg-warn/75 text-white', tint: 'bg-warn/[0.05]' },
  { key: 'leave', short: 'LV', label: 'Approved leave', hotkey: 'v', active: 'bg-stu text-white', tint: 'bg-stu/[0.06]' },
]
export const META = Object.fromEntries(STATUSES.map((s) => [s.key, s])) as Record<MarkStatus, (typeof STATUSES)[number]>
export const HOTKEYS = Object.fromEntries(STATUSES.map((s) => [s.hotkey, s.key])) as Record<string, MarkStatus>
const REASONS = ['Marked wrongly', 'Student arrived late', 'Other']
const asMark = (s: AttendanceStatus): MarkStatus => (s === 'holiday' ? 'present' : s)

/** /staff/attendance/mark/:sectionId?period=n[&date=YYYY-MM-DD] */
export default function MarkAttendance() {
  useLiveData()
  const { sectionId = '' } = useParams()
  const [params] = useSearchParams()
  const user = useSession((s) => s.currentUser)
  const period = Number(params.get('period')) || undefined
  const dateParam = params.get('date')
  const date = dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? dateParam : TODAY_ISO
  // A different register gets fresh local state.
  return <MarkRegister key={`${sectionId}|${date}|${period ?? 'day'}`} sectionId={sectionId} date={date} period={period} userId={user?.id ?? ''} />
}

function MarkRegister({ sectionId, date, period, userId }: { sectionId: string; date: string; period?: number; userId: string }) {
  const navigate = useNavigate()
  const saveAttendance = useDataStore((s) => s.saveAttendance)
  const recordCorrection = useDataStore((s) => s.recordAttendanceCorrection)
  const tableRef = useRef<HTMLDivElement>(null)

  const section = getSection(sectionId)
  const roster = getStudentsBySection(sectionId)
  const existing = getRegisterRecords(sectionId, date, period)
  const submitted = existing.size > 0
  const register = getPeriodRegister(sectionId, period, date)
  const corrections = getCorrections(sectionId, date, period)
  // The live timetable (with the day's substitute), so timetable edits reach the header.
  const slot = period ? getPeriodSlot(sectionId, date, period) : undefined
  const markerId = register?.markedBy ?? slot?.teacherId ?? section?.classTeacherId
  const isToday = date === TODAY_ISO

  // A new period register starts from the morning register, as the console's does: students absent or on leave this
  // morning start that way, so submitting it unchanged doesn't hide their absence from parents (who see the latest register).
  const morning = period && !submitted ? getRegisterRecords(sectionId, date) : undefined
  const absentThisMorning = (id: string) => morning?.get(id)?.status === 'absent'
  const startFor = (s: Student): MarkStatus => {
    const rec = existing.get(s.id)
    if (rec) return asMark(rec.status)
    if (getApprovedLeave(s.id, date)) return 'leave'
    const am = morning?.get(s.id)?.status
    return am === 'absent' || am === 'leave' ? am : 'present'
  }
  const initial = () => Object.fromEntries(roster.map((s) => [s.id, startFor(s)])) as Record<string, MarkStatus>
  const carried = roster.filter((s) => absentThisMorning(s.id)).length

  const [statuses, setStatuses] = useState<Record<string, MarkStatus>>(initial)
  const [editing, setEditing] = useState(false)
  const [reasonOpen, setReasonOpen] = useState(false)
  const [reason, setReason] = useState<string | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [query, setQuery] = useState('')
  const editable = !submitted || editing

  const q = query.trim().toLowerCase()
  const rows = roster.filter((s) => !q || fullName(s).toLowerCase().includes(q) || String(s.rollNo).startsWith(q))
  const count = (k: MarkStatus) => roster.filter((s) => statuses[s.id] === k).length
  const absentees = roster.filter((s) => statuses[s.id] === 'absent')

  function focusRow(i: number) {
    if (!rows.length) return
    const idx = Math.max(0, Math.min(rows.length - 1, i))
    const row = tableRef.current?.querySelector<HTMLElement>(`tr[data-row-index="${idx}"]`)
    // Scroll ourselves so the row's scroll margin keeps it clear of the sticky footer.
    row?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest' })
  }

  // Ready for keyboard marking as soon as the register opens (or editing starts).
  useEffect(() => {
    if (editable) focusRow(0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editable])

  function setStatus(id: string, status: MarkStatus) {
    if (editable) setStatuses((prev) => ({ ...prev, [id]: status }))
  }

  function onRowKeyDown(e: KeyboardEvent<HTMLTableRowElement>, row: Student, index: number) {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key === 'ArrowDown' || e.key === 'Enter') {
      e.preventDefault()
      focusRow(index + 1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      focusRow(index - 1)
    } else {
      const status = HOTKEYS[e.key.toLowerCase()]
      if (status && editable) {
        e.preventDefault()
        setStatus(row.id, status)
      }
    }
  }

  function markAllPresent() {
    setStatuses((prev) => Object.fromEntries(roster.map((s) => [s.id, prev[s.id] === 'leave' ? 'leave' : 'present'])) as Record<string, MarkStatus>)
    toast.info('Everyone marked present', { description: 'Students on approved leave stay on leave.' })
  }

  function confirmSubmit() {
    saveAttendance(roster.map((s) => ({ studentId: s.id, date, status: statuses[s.id], period, markedAt: NOW_TIME, markedBy: userId })))
    setConfirmOpen(false)
    const n = absentees.length
    toast.success('Attendance marked', {
      description: n ? `Parents of ${n} absent ${n === 1 ? 'student' : 'students'} notified` : `All ${roster.length} students accounted for`,
    })
    navigate('/staff')
  }

  function saveCorrections() {
    const changed = roster.filter((s) => {
      const rec = existing.get(s.id)
      return rec && asMark(rec.status) !== statuses[s.id]
    })
    if (!changed.length) {
      toast.info('No changes to save')
      setEditing(false)
      setReason(null)
      return
    }
    saveAttendance(
      changed.map((s) => ({ studentId: s.id, date, status: statuses[s.id], period, markedAt: existing.get(s.id)?.markedAt, markedBy: existing.get(s.id)?.markedBy })),
    )
    recordCorrection({ sectionId, date, period, by: userId, reason: reason ?? 'Other', changes: changed.length })
    toast.success('Changes saved', { description: `${changed.length} ${changed.length === 1 ? 'change' : 'changes'} · ${reason}` })
    setEditing(false)
    setReason(null)
  }

  function cancelEdit() {
    setStatuses(initial())
    setEditing(false)
    setReason(null)
  }

  if (!section || roster.length === 0) {
    return (
      <EmptyState
        module="att"
        title="Class not found"
        description="Open attendance from your Today page or the Attendance history."
        action={{ label: 'Back to Today', onClick: () => navigate('/staff') }}
      />
    )
  }

  const title = `${sectionLabel(sectionId)}${slot ? ` · ${subjectShort(slot.subjectId)}` : ''} · ${period ? `Period ${period}` : 'Daily register'}`
  const subtitle = [
    formatDateLong(parseISODate(date)),
    slot && `${formatTime(slot.startTime)}–${formatTime(slot.endTime)}`,
    submitted && `Submitted by ${getStaff(markerId ?? '')?.name ?? 'the teacher'}${register?.markedAt ? ` at ${formatTime(register.markedAt)}` : ''}`,
  ]
    .filter(Boolean)
    .join(' · ')

  const columns: Column<Student>[] = [
    { id: 'roll', header: 'Roll', width: '72px', align: 'right', hideable: false, cell: (s) => <span className="font-semibold text-ink2 tabular-nums">{s.rollNo}</span> },
    {
      id: 'student',
      header: 'Student',
      hideable: false,
      cell: (s) => {
        const leave = getApprovedLeave(s.id, date)
        return (
          <span className="flex items-center gap-2.5">
            <Avatar name={fullName(s)} size="sm" />
            <span className="font-semibold text-ink">{fullName(s)}</span>
            {absentThisMorning(s.id) && <span className="text-xs text-ink3">Absent in morning register</span>}
            {leave && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex text-stu" aria-label={`Approved leave: ${leave.reason}`}>
                    <StickyNote className="size-4" aria-hidden />
                  </span>
                </TooltipTrigger>
                <TooltipContent>
                  Approved leave: {leave.reason}
                  {leave.note ? ` · ${leave.note}` : ''}
                </TooltipContent>
              </Tooltip>
            )}
          </span>
        )
      },
    },
    {
      id: 'status',
      header: 'Status',
      width: '250px',
      hideable: false,
      cell: (s) => <StatusControl name={fullName(s)} value={statuses[s.id]} disabled={!editable} onChange={(v) => setStatus(s.id, v)} />,
    },
  ]

  return (
    <>
      <PageHeader
        back={isToday && period ? { to: '/staff', label: 'Today' } : { to: '/staff/attendance', label: 'Attendance' }}
        module="att"
        title={title}
        subtitle={subtitle}
        actions={
          <div className="flex flex-wrap items-center gap-2" aria-live="polite">
            <StatusPill variant="good">Present {count('present')}</StatusPill>
            <StatusPill variant="bad">Absent {count('absent')}</StatusPill>
            <StatusPill variant="warn">Late {count('late')}</StatusPill>
            {count('halfday') > 0 && <StatusPill variant="warn">Half day {count('halfday')}</StatusPill>}
            {count('leave') > 0 && <StatusPill>Leave {count('leave')}</StatusPill>}
            {submitted && !editing && isToday && (
              <Button variant="outline" onClick={() => setReasonOpen(true)}>
                <Pencil />
                Edit
              </Button>
            )}
          </div>
        }
      />

      {corrections.length > 0 && (
        <ul className="-mt-3 mb-4 space-y-1">
          {corrections.map((c) => (
            <li key={c.id} className="flex items-center gap-2 text-sm text-ink2">
              <Pencil className="size-3.5 text-ink3" aria-hidden />
              Corrected by {getStaff(c.by)?.name ?? 'staff'} at {formatTime(c.at)} · {c.reason} · {c.changes} {c.changes === 1 ? 'change' : 'changes'}
            </li>
          ))}
        </ul>
      )}

      {submitted && (
        <p className={cn('mb-4 rounded-control px-4 py-2.5 text-sm', editing ? 'bg-role-tint text-ink' : 'bg-paper2 text-ink2')}>
          {editing
            ? `Editing this register · reason: ${reason}. Change the statuses, then save.`
            : isToday
              ? 'This register is submitted and read-only. Use Edit to correct it.'
              : 'Past registers are read-only.'}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-64 max-w-full">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink3" aria-hidden />
          <Input aria-label="Search by name or roll" placeholder="Search name or roll" value={query} onChange={(e) => setQuery(e.target.value)} className="bg-paper pl-9" />
        </div>
        {editable && (
          <Button variant="outline" onClick={markAllPresent}>
            <CheckCheck />
            Mark all present
          </Button>
        )}
        <ul className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink2" aria-label="Legend">
          {STATUSES.map((s) => (
            <li key={s.key} className="flex items-center gap-1.5">
              <span aria-hidden className={cn('inline-flex h-5 min-w-7 items-center justify-center rounded px-1 text-[10px] font-bold', s.active)}>
                {s.short}
              </span>
              {s.label}
            </li>
          ))}
        </ul>
      </div>
      {editable && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-ink3">
          <Keyboard className="size-3.5" aria-hidden />
          Keyboard: ↑ ↓ move between students · P A L H V set the status · Enter goes to the next student
        </p>
      )}
      {carried > 0 && (
        <p className="mt-1 text-xs text-ink3">
          {carried} {carried === 1 ? 'student was' : 'students were'} absent in the morning register and {carried === 1 ? 'starts' : 'start'} as absent. Mark P if they have arrived.
        </p>
      )}

      <div ref={tableRef} className="mt-3">
        <DataTable
          label={`Attendance for ${title}`}
          data={rows}
          columns={columns}
          getRowId={(s) => s.id}
          pagination={false}
          controls={false}
          maxHeight="none"
          rowClassName={(s) => cn(META[statuses[s.id]].tint, 'scroll-mt-2 scroll-mb-24')}
          onRowKeyDown={onRowKeyDown}
          emptyState={<EmptyState compact title={q ? `No students match "${query.trim()}"` : 'No student matches'} description="Search by first name, last name or roll number." action={{ label: 'Clear search', onClick: () => setQuery('') }} />}
        />
      </div>

      <div className="sticky bottom-0 z-10 -mx-7 -mb-7 mt-6 border-t border-line bg-paper/95 px-7 py-3 backdrop-blur">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-ink2">
            {roster.length} students · {count('absent')} absent · {count('late')} late
            {count('leave') ? ` · ${count('leave')} on leave` : ''}
          </p>
          {!submitted ? (
            <Button size="lg" onClick={() => setConfirmOpen(true)}>
              Submit attendance ({roster.length})
            </Button>
          ) : editing ? (
            <div className="flex gap-2">
              <Button variant="outline" onClick={cancelEdit}>
                Cancel
              </Button>
              <Button size="lg" onClick={saveCorrections}>
                Save changes
              </Button>
            </div>
          ) : (
            <Button variant="outline" onClick={() => navigate(isToday ? '/staff' : '/staff/attendance')}>
              {isToday ? 'Back to Today' : 'Back to history'}
            </Button>
          )}
        </div>
      </div>

      <Dialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`Submit attendance for ${sectionLabel(sectionId)}?`}
        description={`${period ? `Period ${period} · ` : ''}${formatDate(parseISODate(date))} · ${roster.length} students`}
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>
              Back
            </Button>
            <Button onClick={confirmSubmit}>Submit</Button>
          </>
        }
      >
        {absentees.length ? (
          <div>
            <p className="mb-2 text-sm font-semibold text-ink">
              Absent ({absentees.length}) · their parents will be notified
            </p>
            <ul className="divide-y divide-line rounded-card border border-line">
              {absentees.map((s) => (
                <li key={s.id} className="flex items-center gap-3 px-3 py-2">
                  <Avatar name={fullName(s)} size="sm" />
                  <span className="flex-1 text-sm font-semibold text-ink">{fullName(s)}</span>
                  <span className="text-xs text-ink3">Roll {s.rollNo}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="text-sm text-ink2">Nobody is absent.</p>
        )}
        {(count('late') > 0 || count('halfday') > 0 || count('leave') > 0) && (
          <p className="mt-3 text-sm text-ink3">
            Also: {count('late')} late · {count('halfday')} half day · {count('leave')} on approved leave
          </p>
        )}
      </Dialog>

      <Dialog
        open={reasonOpen}
        onOpenChange={setReasonOpen}
        size="sm"
        title="Why are you editing this register?"
        description="The reason is recorded with your name and the time."
        footer={
          <>
            <Button variant="outline" onClick={() => setReasonOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!reason}
              onClick={() => {
                setReasonOpen(false)
                setEditing(true)
              }}
            >
              Start editing
            </Button>
          </>
        }
      >
        <div role="radiogroup" aria-label="Reason" className="grid gap-2">
          {REASONS.map((r) => (
            <button
              key={r}
              type="button"
              role="radio"
              aria-checked={reason === r}
              onClick={() => setReason(r)}
              className={cn(
                'flex h-control cursor-pointer items-center gap-3 rounded-control border px-3 text-left text-sm font-semibold',
                reason === r ? 'border-role bg-role-tint text-role' : 'border-line text-ink2 hover:bg-paper2',
              )}
            >
              <span aria-hidden className={cn('flex size-4 items-center justify-center rounded-full border-2', reason === r ? 'border-role' : 'border-ink3/40')}>
                {reason === r && <span className="size-2 rounded-full bg-role" />}
              </span>
              {r}
            </button>
          ))}
        </div>
      </Dialog>
    </>
  )
}

/** P / A / L / HD / LV. Buttons skip the tab order: keyboard users use the row shortcuts. */
export function StatusControl({ name, value, disabled, onChange }: { name: string; value: MarkStatus; disabled: boolean; onChange: (v: MarkStatus) => void }) {
  return (
    <div role="radiogroup" aria-label={`Attendance for ${name}`} className="inline-flex rounded-control border border-line bg-paper p-0.5">
      {STATUSES.map((s) => {
        const on = value === s.key
        return (
          <button
            key={s.key}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={s.label}
            title={`${s.label} (${s.hotkey.toUpperCase()})`}
            tabIndex={-1}
            disabled={disabled && !on}
            onClick={(e) => {
              e.stopPropagation()
              onChange(s.key)
            }}
            className={cn(
              'h-7 min-w-9 rounded-[6px] px-2 text-xs font-bold transition-colors',
              on ? s.active : 'text-ink3 hover:bg-paper2',
              disabled ? 'cursor-default disabled:hover:bg-transparent' : 'cursor-pointer',
            )}
          >
            {s.short}
          </button>
        )
      })}
    </div>
  )
}
