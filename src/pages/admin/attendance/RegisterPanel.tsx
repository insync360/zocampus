import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Link } from 'react-router-dom'
import { CheckCheck, Keyboard, Pencil, StickyNote } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDateLong, formatTime, parseISODate } from '@/lib/format'
import {
  fullName,
  getApprovedLeave,
  getCorrections,
  getPeriodRegister,
  getRegisterRecords,
  getStaff,
  getStudentsBySection,
  schoolSections,
  sectionLabel,
  subjectShort,
  getSectionTimetable,
  TODAY,
  TODAY_ISO,
  NOW_TIME,
  type AttendanceStatus,
  type Student,
} from '@/mock'
import { useDataStore, useLiveData, useSession } from '@/store'
import { Avatar, DataTable, EmptyState, SidePanel, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { HOTKEYS, META, StatusControl, STATUSES, type MarkStatus } from '@/pages/staff/attendance/MarkAttendance'
import { Field, useStaffName } from '../students/studentsUi'

const REASONS = ['Marked wrongly', 'Student arrived late', 'Other']
const asMark = (s: AttendanceStatus): MarkStatus => (s === 'holiday' ? 'present' : s)

interface RegisterPanelProps {
  open: boolean
  sectionId: string
  /** undefined = the morning register */
  period?: number
  onClose: () => void
}

/**
 * The console's marking panel. Sections with students on School OS get the teachers' marking table (same statuses and
 * keyboard); sections still on paper get a head count. Everything is saved for today.
 */
export function RegisterPanel({ open, sectionId, period, onClose }: RegisterPanelProps) {
  useLiveData()
  const section = schoolSections.find((s) => s.id === sectionId)
  const roster = getStudentsBySection(sectionId)
  if (!open) return <SidePanel open={false} onOpenChange={() => onClose()} title="Register">{null}</SidePanel>
  if (!section) {
    return (
      <SidePanel open onOpenChange={(o) => !o && onClose()} title="Section not found">
        <EmptyState compact module="att" title="This section doesn't exist" description="Open a register from the Today tab." action={{ label: 'Close', onClick: onClose }} />
      </SidePanel>
    )
  }
  return roster.length ? (
    <RosterRegister key={`${sectionId}|${period ?? 'day'}`} sectionId={sectionId} period={period} roster={roster} onClose={onClose} />
  ) : (
    <HeadcountForm key={sectionId} sectionId={sectionId} onClose={onClose} />
  )
}

function RosterRegister({ sectionId, period, roster, onClose }: { sectionId: string; period?: number; roster: Student[]; onClose: () => void }) {
  const saveAttendance = useDataStore((s) => s.saveAttendance)
  const recordCorrection = useDataStore((s) => s.recordAttendanceCorrection)
  const logAudit = useDataStore((s) => s.logAttendanceAudit)
  const userId = useSession((s) => s.currentUser?.id ?? '')
  const staffName = useStaffName()
  const tableRef = useRef<HTMLDivElement>(null)

  const date = TODAY_ISO
  const existing = getRegisterRecords(sectionId, date, period)
  const submitted = existing.size > 0
  const register = getPeriodRegister(sectionId, period, date)
  const corrections = getCorrections(sectionId, date, period)
  const slot = period ? getSectionTimetable(sectionId).find((t) => t.day === TODAY.getDay() && t.period === period) : undefined
  const section = schoolSections.find((s) => s.id === sectionId)

  // A period register starts from the morning register: students absent or on leave this morning stay so.
  const morning = period ? getRegisterRecords(sectionId, date) : undefined
  const startFor = (s: Student): MarkStatus => {
    const rec = existing.get(s.id)
    if (rec) return asMark(rec.status)
    if (getApprovedLeave(s.id, date)) return 'leave'
    const am = morning?.get(s.id)?.status
    return am === 'absent' || am === 'leave' ? am : 'present'
  }
  const initial = () => Object.fromEntries(roster.map((s) => [s.id, startFor(s)])) as Record<string, MarkStatus>
  const [statuses, setStatuses] = useState<Record<string, MarkStatus>>(initial)
  const [editing, setEditing] = useState(false)
  const [reason, setReason] = useState<string | null>(null)
  const [askReason, setAskReason] = useState(false)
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
    row?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest' })
  }
  useEffect(() => {
    if (editable) focusRow(0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editable])

  const setStatus = (id: string, status: MarkStatus) => editable && setStatuses((prev) => ({ ...prev, [id]: status }))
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

  function submit() {
    saveAttendance(roster.map((s) => ({ studentId: s.id, date, status: statuses[s.id], period, markedAt: NOW_TIME, markedBy: userId })))
    const n = absentees.length
    toast.success('Attendance marked', { description: `${title} · ${n ? `Parents of ${n} absent ${n === 1 ? 'student' : 'students'} will be notified` : `All ${roster.length} students accounted for`}` })
    onClose()
  }

  function saveChanges() {
    const changed = roster.filter((s) => existing.get(s.id) && asMark(existing.get(s.id)!.status) !== statuses[s.id])
    if (!changed.length) {
      toast.info('No changes to save')
      setEditing(false)
      return
    }
    const why = reason ?? 'Other'
    saveAttendance(changed.map((s) => ({ studentId: s.id, date, status: statuses[s.id], period, markedAt: existing.get(s.id)?.markedAt, markedBy: existing.get(s.id)?.markedBy })))
    recordCorrection({ sectionId, date, period, by: userId, reason: why, changes: changed.length })
    logAudit(changed.map((s) => ({ studentId: s.id, date, from: existing.get(s.id)!.status, to: statuses[s.id], reason: why, by: staffName, period })))
    toast.success('Changes saved', { description: `${title} · ${changed.length} ${changed.length === 1 ? 'change' : 'changes'} · ${why}` })
    onClose()
  }

  const teacher = getStaff(register?.markedBy ?? slot?.teacherId ?? section?.classTeacherId ?? '')
  const title = `${sectionLabel(sectionId)} · ${period ? `Period ${period}${slot ? ` · ${subjectShort(slot.subjectId)}` : ''}` : 'Morning register'}`

  const columns: Column<Student>[] = [
    { id: 'roll', header: 'Roll', width: '56px', align: 'right', cell: (s) => <span className="font-semibold text-ink2 tabular-nums">{s.rollNo}</span> },
    {
      id: 'student',
      header: 'Student',
      cell: (s) => {
        const leave = getApprovedLeave(s.id, date)
        return (
          <span className="flex items-center gap-2">
            <Avatar name={fullName(s)} size="sm" />
            <span className="font-semibold text-ink">{fullName(s)}</span>
            {leave && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex text-stu" aria-label={`Approved leave: ${leave.reason}`}>
                    <StickyNote className="size-4" aria-hidden />
                  </span>
                </TooltipTrigger>
                <TooltipContent>Approved leave: {leave.reason}</TooltipContent>
              </Tooltip>
            )}
          </span>
        )
      },
    },
    { id: 'status', header: 'Status', width: '240px', cell: (s) => <StatusControl name={fullName(s)} value={statuses[s.id]} disabled={!editable} onChange={(v) => setStatus(s.id, v)} /> },
  ]

  return (
    <SidePanel
      open
      onOpenChange={(o) => !o && onClose()}
      size="wide"
      title={title}
      description={[
        formatDateLong(parseISODate(date)),
        slot && `${formatTime(slot.startTime)}–${formatTime(slot.endTime)}`,
        submitted ? `Submitted by ${getStaff(register?.markedBy ?? '')?.name ?? teacher?.name ?? 'the class teacher'}${register?.markedAt ? ` at ${formatTime(register.markedAt)}` : ''}` : teacher && `${slot ? 'Taught' : 'Class teacher'}: ${teacher.name}`,
      ]
        .filter(Boolean)
        .join(' · ')}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-ink2" aria-live="polite">
            {roster.length} students · {count('absent')} absent · {count('late')} late{count('leave') ? ` · ${count('leave')} on leave` : ''}
          </p>
          {!submitted ? (
            <Button onClick={submit}>Submit attendance ({roster.length})</Button>
          ) : editing ? (
            <span className="flex gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  setStatuses(initial())
                  setEditing(false)
                  setReason(null)
                }}
              >
                Cancel
              </Button>
              <Button onClick={saveChanges}>Save changes</Button>
            </span>
          ) : (
            <Button variant="outline" onClick={() => setAskReason(true)}>
              <Pencil />
              Edit
            </Button>
          )}
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        {corrections.map((c) => (
          <p key={c.id} className="flex items-center gap-2 text-sm text-ink2">
            <Pencil className="size-3.5 text-ink3" aria-hidden />
            Corrected by {getStaff(c.by)?.name ?? 'staff'} at {formatTime(c.at)} · {c.reason} · {c.changes} {c.changes === 1 ? 'change' : 'changes'}
          </p>
        ))}
        {submitted && !editing && !askReason && <p className="rounded-control bg-paper2 px-3 py-2 text-sm text-ink2">This register is submitted. Use Edit to correct it; the reason is recorded.</p>}
        {askReason && !editing && (
          <div className="rounded-card border border-line p-3">
            <p className="mb-2 text-sm font-semibold text-ink">Why are you editing this register?</p>
            <div role="radiogroup" aria-label="Reason" className="flex flex-wrap gap-2">
              {REASONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  role="radio"
                  aria-checked={reason === r}
                  onClick={() => setReason(r)}
                  className={cn('h-9 cursor-pointer rounded-control border px-3 text-sm font-semibold', reason === r ? 'border-role bg-role-tint text-role' : 'border-line text-ink2 hover:bg-paper2')}
                >
                  {r}
                </button>
              ))}
              <Button
                size="sm"
                className="ml-auto"
                disabled={!reason}
                onClick={() => {
                  setAskReason(false)
                  setEditing(true)
                }}
              >
                Start editing
              </Button>
            </div>
          </div>
        )}
        {editing && <p className="rounded-control bg-role-tint px-3 py-2 text-sm text-ink">Editing · reason: {reason}. Change the statuses, then save.</p>}

        <div className="flex flex-wrap items-center gap-2">
          <Input aria-label="Search by name or roll" placeholder="Search name or roll" value={query} onChange={(e) => setQuery(e.target.value)} className="w-56 bg-paper" />
          {editable && (
            <Button
              variant="outline"
              onClick={() => {
                setStatuses((prev) => Object.fromEntries(roster.map((s) => [s.id, prev[s.id] === 'leave' ? 'leave' : 'present'])) as Record<string, MarkStatus>)
                toast.info('Everyone marked present', { description: 'Students on approved leave stay on leave.' })
              }}
            >
              <CheckCheck />
              Mark all present
            </Button>
          )}
          <span className="ml-auto flex flex-wrap gap-1.5">
            <StatusPill variant="good" size="sm">
              P {count('present')}
            </StatusPill>
            <StatusPill variant="bad" size="sm">
              A {count('absent')}
            </StatusPill>
            <StatusPill variant="warn" size="sm">
              L {count('late')}
            </StatusPill>
          </span>
        </div>
        {editable && (
          <p className="flex items-center gap-1.5 text-xs text-ink3">
            <Keyboard className="size-3.5" aria-hidden />
            ↑ ↓ move · {STATUSES.map((s) => s.hotkey.toUpperCase()).join(' ')} set the status · Enter goes to the next student
          </p>
        )}
        <div ref={tableRef}>
          <DataTable
            label={`Attendance for ${title}`}
            data={rows}
            columns={columns}
            getRowId={(s) => s.id}
            pagination={false}
            controls={false}
            defaultDensity="dense"
            maxHeight="none"
            rowClassName={(s) => META[statuses[s.id]].tint}
            onRowKeyDown={onRowKeyDown}
            emptyState={<EmptyState compact title={q ? `No students match "${query.trim()}"` : 'No student matches'} description="Search by name or roll number." action={{ label: 'Clear search', onClick: () => setQuery('') }} />}
          />
        </div>
      </div>
    </SidePanel>
  )
}

/** Sections whose students aren't on School OS yet: record today's head count from the paper register. */
function HeadcountForm({ sectionId, onClose }: { sectionId: string; onClose: () => void }) {
  const record = useDataStore((s) => s.recordSectionHeadcount)
  const headcounts = useDataStore((s) => s.sectionHeadcounts)
  const userId = useSession((s) => s.currentUser?.id ?? '')
  const section = schoolSections.find((s) => s.id === sectionId)!
  const existing = headcounts.find((h) => h.sectionId === sectionId && h.date === TODAY_ISO)
  const [present, setPresent] = useState(existing ? String(existing.present) : '')
  const [submitted, setSubmitted] = useState(false)
  const n = Number(present)
  const error = present === '' || !Number.isInteger(n) ? 'Enter how many students are present.' : n < 0 || n > section.strength ? `Enter a number from 0 to ${section.strength}.` : ''
  const label = `${section.className}-${section.sectionName}`

  function save() {
    setSubmitted(true)
    if (error) return
    record({ sectionId, date: TODAY_ISO, present: n, total: section.strength, markedBy: userId })
    toast.success('Head count saved', { description: `${label} · ${n} of ${section.strength} present` })
    onClose()
  }

  return (
    <SidePanel
      open
      onOpenChange={(o) => !o && onClose()}
      title={`${label} · Morning register`}
      description={`${formatDateLong(TODAY)} · Class teacher: ${section.classTeacher}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save}>Save head count</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="rounded-control bg-paper2 px-3 py-2.5 text-sm text-ink2">
          {label}'s students aren't on School OS yet, so there's no class list to mark. Enter today's head count from the paper register. The dashboard and the
          school total update straight away.
        </p>
        <Field label={`Present (of ${section.strength})`} htmlFor="hc-present" error={submitted ? error : ''} hint={n >= 0 && n <= section.strength && present !== '' ? `${section.strength - n} absent` : undefined}>
          <Input id="hc-present" inputMode="numeric" value={present} onChange={(e) => setPresent(e.target.value.replace(/\D/g, ''))} autoFocus />
        </Field>
        <p className="text-sm text-ink3">
          To mark by name, add the class list first with{' '}
          <Link to="/admin/students" className="rounded-sm font-semibold text-role hover:underline">
            Import from Excel
          </Link>{' '}
          in Students.
        </p>
      </div>
    </SidePanel>
  )
}
