import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ChevronLeft, ChevronRight, FileText, Fingerprint, PenLine, Plus, Upload } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatDayMonth, formatMonthYear, formatTime, parseISODate } from '@/lib/format'
import {
  getLeaveBalance,
  getStaff,
  getStaffAttendanceDays,
  getStaffAttendanceEntries,
  getStaffDocumentFiles,
  getStaffLeaveRequests,
  getStaffObservations,
  getStaffProfile,
  getTeacherTimetable,
  HISTORY_DAYS,
  isNewStaff,
  PERIOD_NORM,
  schoolSections,
  STAFF_DOCUMENT_TYPES,
  TODAY_ISO,
  type AttendanceStatus,
  type LeaveRequest,
  type Staff,
  type StaffDocumentFile,
} from '@/mock'
import { useLiveData } from '@/store'
import { actionErrorMessage, usePeopleActions } from '@/data/people/actions'
import { useDataSource } from '@/data/source'
import { useHrActions } from '@/data/hr/actions'
import { useCan } from '@/lib/permissions'
import { openFetchedLink } from '@/data/openLink'
import { newIdempotencyKey } from '@/lib/api'
import { LoadGate } from '@/data/LoadGate'
import { useAttendanceOfficeActions } from '@/data/attendance/office-actions'
import { useStaffYearLoader, yearStartOf } from '@/data/attendance/office-loaders'
import { attendanceToday } from '@/data/attendance/today'
import { AttachmentPreview, DataTable, EmptyState, SectionCard, SidePanel, StatTileLight, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { dateRange, daysText, leaveDays, REQUEST_STATUS } from '@/pages/staff/me/leave'
import { Field, useStaffName } from '../students/studentsUi'
import { staffUrl, TeachesChips, yearsOfService } from './staffUi'
import { AppAccessCard } from './AppAccessCard'

const day = (iso: string) => formatDate(parseISODate(iso))

// ── Overview ──────────────────────────────────────────────────────────────────
export function OverviewTab({ member, onOpenTab }: { member: Staff; onOpenTab: (tab: string) => void }) {
  useLiveData()
  const profile = getStaffProfile(member.id)
  const periods = getTeacherTimetable(member.id).length
  const pending = getStaffLeaveRequests(member.id).filter((r) => r.status === 'pending')
  const pendingDays = pending.reduce((d, r) => d + leaveDays(r), 0)
  const observations = getStaffObservations(member.id)
  const isNew = isNewStaff(member.id)
  const manager = profile?.reportingTo ? getStaff(profile.reportingTo) : undefined
  const classTeacherOf = schoolSections.filter((s) => s.classTeacherId === member.id).map((s) => `${s.className}-${s.sectionName}`)
  const years = yearsOfService(member.joiningDate)

  const rows: [string, ReactNode][] = [
    ['Joining date', `${formatDate(parseISODate(member.joiningDate), { year: true })}${years > 0 ? ` · ${years} ${years === 1 ? 'year' : 'years'} of service` : ' · joined this year'}`],
    ['Employment type', profile?.employmentType ?? '—'],
    ['Status', profile ? `${profile.status}${profile.lastDay ? ` · last day ${formatDate(parseISODate(profile.lastDay))}` : ''}` : '—'],
    [
      'Reporting to',
      manager ? (
        <Link to={staffUrl(manager.id)} className="rounded-sm font-semibold text-role hover:underline">
          {manager.name} · {manager.designation}
        </Link>
      ) : (
        'Managing committee'
      ),
    ],
    ['Qualification', profile?.qualification ?? '—'],
    ['Phone', profile?.phone ?? '—'],
    ['Email', profile?.email ?? '—'],
  ]

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTileLight module="hr" label="Attendance" value={isNew || member.attendanceDays === 0 ? '—' : `${member.attendancePct}%`} sub={isNew || member.attendanceDays === 0 ? 'No check-ins yet' : member.attendanceDays === undefined ? 'Last 60 school days' : 'This year'} onClick={() => onOpenTab('attendance')} />
        <StatTileLight
          module="aca"
          label="Periods a week"
          value={member.type === 'teaching' ? String(periods) : '—'}
          sub={member.type === 'teaching' ? `School norm ${PERIOD_NORM}` : 'Non-teaching'}
          onClick={() => onOpenTab('timetable')}
        />
        <StatTileLight
          module="hr"
          label="Pending leave"
          value={pending.length ? daysText(pendingDays) : 'None'}
          sub={pending.length ? `${pending.length} ${pending.length === 1 ? 'request' : 'requests'} to approve` : 'Nothing waiting'}
          onClick={() => onOpenTab('leave')}
        />
        <StatTileLight
          module="rep"
          label="Last appraisal"
          value={profile?.lastAppraisal ? `${formatDayMonth(parseISODate(profile.lastAppraisal))} ${profile.lastAppraisal.slice(0, 4)}` : '—'}
          sub={observations[0] ? `Latest observation: ${observations[0].rating}` : 'No observations yet'}
          onClick={() => onOpenTab('appraisal')}
        />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <SectionCard title="Employment">
          <dl className="divide-y divide-line">
            {rows.map(([k, v]) => (
              <div key={k} className="grid grid-cols-[160px_minmax(0,1fr)] gap-3 px-5 py-2.5 text-sm">
                <dt className="text-ink3">{k}</dt>
                <dd className="text-ink">{v}</dd>
              </div>
            ))}
          </dl>
        </SectionCard>
        <SectionCard title="Teaches">
          <div className="flex flex-col gap-3 p-5 text-sm">
            <TeachesChips staff={member} />
            {classTeacherOf.length > 0 && <p className="text-ink2">Class teacher of {classTeacherOf.join(', ')}</p>}
            {member.type !== 'teaching' && <p className="text-ink3">Non-teaching staff don't take classes.</p>}
          </div>
        </SectionCard>
      </div>
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <AppAccessCard member={member} />
      </div>
    </div>
  )
}

// ── Documents ─────────────────────────────────────────────────────────────────
function guessDocument(fileName: string) {
  if (/pan/i.test(fileName)) return 'PAN card'
  if (/aadha?ar/i.test(fileName)) return 'Aadhaar'
  if (/b\.?ed/i.test(fileName)) return 'B.Ed. certificate'
  if (/degree/i.test(fileName)) return 'Degree certificate'
  if (/police|verification/i.test(fileName)) return 'Police verification'
  if (/bank|cheque|passbook/i.test(fileName)) return 'Bank details'
  return fileName.replace(/\.[^.]+$/, '')
}

export function DocumentsTab({ member }: { member: Staff }) {
  useLiveData()
  const { addStaffDocumentFile: add, documentLink } = usePeopleActions()
  const source = useDataSource()
  const [preview, setPreview] = useState<StaffDocumentFile | null>(null)
  const [dragging, setDragging] = useState(false)
  const target = useRef<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const order = (n: string) => (STAFF_DOCUMENT_TYPES.indexOf(n) < 0 ? 99 : STAFF_DOCUMENT_TYPES.indexOf(n))
  const docs = [...getStaffDocumentFiles(member.id)].sort((a, b) => order(a.name) - order(b.name))

  async function upload(files: File[]) {
    if (!files.length) return
    const chosen = target.current
    target.current = null
    const names: string[] = []
    try {
      for (const f of files) {
        const name = chosen ?? guessDocument(f.name)
        await add({ staffId: member.id, name, fileName: f.name, uploadedOn: TODAY_ISO, masked: name === 'Aadhaar' ? 'XXXX XXXX ••••' : name === 'PAN card' ? 'XXXXX••••X' : undefined }, f)
        names.push(name)
      }
    } catch (error) {
      toast.error(names.length ? `${names.length} of ${files.length} documents uploaded` : 'Document not uploaded', { description: actionErrorMessage(error) })
      return
    }
    toast.success(files.length === 1 ? 'Document uploaded' : `${files.length} documents uploaded`, { description: names.join(', ') })
  }
  // An API session downloads the real file through a short-lived signed link; the mock has no files.
  const download =
    source === 'api' && preview
      ? () => openFetchedLink(() => documentLink('staff', member.id, preview.id), (error) => toast.error('Download failed', { description: actionErrorMessage(error) }))
      : undefined

  return (
    <div className="flex flex-col gap-4">
      <SectionCard title="Documents" aside={docs.length ? `${docs.filter((d) => d.uploadedOn).length} of ${docs.length} uploaded` : undefined}>
        {docs.length ? (
          <ul className="divide-y divide-line">
            {docs.map((d) => (
              <li key={d.id} className="flex items-center gap-4 px-5 py-3">
                <span className={cn('flex size-9 items-center justify-center rounded-control', d.uploadedOn ? 'bg-hr-tint text-hr' : 'bg-paper2 text-ink3')}>
                  <FileText className="size-4.5" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-ink">
                    {d.name}
                    {d.masked && <span className="ml-2 font-normal text-ink3 tabular-nums">{d.masked}</span>}
                  </span>
                  <span className="block truncate text-xs text-ink3">{d.uploadedOn ? `${d.fileName} · uploaded on ${day(d.uploadedOn)}` : 'Not uploaded yet'}</span>
                </span>
                {d.uploadedOn ? (
                  <Button size="sm" variant="outline" onClick={() => setPreview(d)}>
                    View
                  </Button>
                ) : (
                  <>
                    <StatusPill variant="warn" size="sm">
                      Missing
                    </StatusPill>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        target.current = d.name
                        inputRef.current?.click()
                      }}
                    >
                      <Upload />
                      Upload
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            compact
            module="hr"
            title="No documents yet"
            description="Upload PAN, Aadhaar, certificates and bank details below."
            action={{
              label: 'Upload documents',
              onClick: () => {
                target.current = null
                inputRef.current?.click()
              },
            }}
          />
        )}
      </SectionCard>

      <label
        aria-label="Upload documents"
        onDragOver={(e) => {
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e: DragEvent) => {
          e.preventDefault()
          setDragging(false)
          void upload([...e.dataTransfer.files])
        }}
        onClick={() => (target.current = null)}
        className={cn(
          'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-card border-2 border-dashed px-6 py-8 text-center transition-colors focus-within:ring-2 focus-within:ring-role',
          dragging ? 'border-role bg-role-tint' : 'border-line bg-paper hover:bg-paper2',
        )}
      >
        <Upload className="size-6 text-ink3" aria-hidden />
        <span className="text-sm font-semibold text-ink">Drop files here, or choose files</span>
        <span className="text-xs text-ink3">PDF, JPG or PNG. Numbers on PAN, Aadhaar and bank documents are shown masked.</span>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept=".pdf,.jpg,.jpeg,.png"
          className="sr-only"
          onChange={(e) => {
            void upload([...(e.target.files ?? [])])
            e.target.value = ''
          }}
        />
      </label>

      <AttachmentPreview
        open={preview !== null}
        onOpenChange={(o) => !o && setPreview(null)}
        fileName={preview?.fileName ?? ''}
        title={preview ? `${preview.name} · ${member.name}` : ''}
        subtitle={preview?.uploadedOn ? `Uploaded on ${day(preview.uploadedOn)}` : undefined}
        onDownload={download}
      />
    </div>
  )
}

// ── Attendance ────────────────────────────────────────────────────────────────
const DOT: Record<AttendanceStatus, { label: string; dot: string }> = {
  present: { label: 'Present', dot: 'bg-good' },
  late: { label: 'Late', dot: 'bg-warn' },
  halfday: { label: 'Half day', dot: 'bg-[linear-gradient(90deg,var(--color-good)_50%,transparent_50%)] ring-1 ring-good ring-inset' },
  leave: { label: 'On leave', dot: 'bg-stu' },
  absent: { label: 'Absent', dot: 'bg-bad' },
  holiday: { label: 'Holiday', dot: 'bg-ink3/40' },
}
const STATUS_OPTIONS: AttendanceStatus[] = ['present', 'late', 'halfday', 'leave', 'absent']
const FIRST_MONTH = HISTORY_DAYS[0].slice(0, 7)
const shiftMonth = (month: string, n: number) => {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(y, m - 1 + n, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
const shortTime = (t: string) => formatTime(t).replace(' AM', 'a').replace(' PM', 'p')

export function AttendanceTab({ member }: { member: Staff }) {
  // Prompt 14: the person's days this academic year from the API (a signed-in session).
  const loader = useStaffYearLoader(member.id)
  return (
    <LoadGate loader={loader}>
      <StaffAttendanceDays member={member} />
    </LoadGate>
  )
}

function StaffAttendanceDays({ member }: { member: Staff }) {
  useLiveData()
  const THIS_DAY = attendanceToday()
  const THIS_MONTH = THIS_DAY.slice(0, 7)
  const [month, setMonth] = useState(THIS_MONTH)
  const [entryOn, setEntryOn] = useState<string | null>(null)
  const profile = getStaffProfile(member.id)
  const records = getStaffAttendanceDays(member.id, month).filter((r) => r.status !== 'holiday')
  const byDate = new Map(records.map((r) => [r.date, r]))
  const entries = getStaffAttendanceEntries(member.id)
  const tally = (s: AttendanceStatus) => records.filter((r) => r.status === s).length
  const attended = tally('present') + tally('late') + tally('halfday') * 0.5
  const pctValue = records.length ? Math.round((attended / records.length) * 100) : 0

  const [y, m] = month.split('-').map(Number)
  const daysInMonth = new Date(y, m, 0).getDate()
  const offset = (new Date(y, m - 1, 1).getDay() + 6) % 7

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <section className="overflow-hidden rounded-card border border-line bg-paper">
        <header className="flex items-center gap-1 border-b border-line px-4 py-2.5">
          <Button variant="ghost" size="icon-sm" aria-label="Previous month" disabled={month <= FIRST_MONTH} onClick={() => setMonth(shiftMonth(month, -1))}>
            <ChevronLeft />
          </Button>
          <h2 className="min-w-40 text-center text-base font-bold text-ink" aria-live="polite">
            {formatMonthYear(month)}
          </h2>
          <Button variant="ghost" size="icon-sm" aria-label="Next month" disabled={month >= THIS_MONTH} onClick={() => setMonth(shiftMonth(month, 1))}>
            <ChevronRight />
          </Button>
          <span className="ml-auto flex items-center gap-1.5 text-xs text-ink3">
            <Fingerprint className="size-4" aria-hidden />
            Source: {profile?.attendanceSource ?? 'Biometric device'}
          </span>
        </header>
        <div className="p-4">
          <div className="grid grid-cols-7 gap-1.5" aria-label={`Check-ins, ${formatMonthYear(month)}`}>
            {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
              <div key={d} className="pb-1 text-center text-xs font-semibold text-ink3">
                {d}
              </div>
            ))}
            {Array.from({ length: offset }, (_, i) => (
              <div key={`b-${i}`} aria-hidden />
            ))}
            {Array.from({ length: daysInMonth }, (_, i) => {
              const iso = `${month}-${String(i + 1).padStart(2, '0')}`
              const rec = byDate.get(iso)
              const d = parseISODate(iso)
              const label = rec
                ? [day(iso), DOT[rec.status].label, rec.checkIn && `in ${formatTime(rec.checkIn)}`, rec.checkOut && `out ${formatTime(rec.checkOut)}`, rec.manual && 'manual entry'].filter(Boolean).join(' · ')
                : `${day(iso)}${iso > THIS_DAY ? ', upcoming' : d.getDay() === 0 ? ', Sunday' : ', no record'}`
              return (
                <div
                  key={iso}
                  title={label}
                  aria-label={label}
                  className={cn(
                    'relative flex h-16 flex-col items-center justify-center gap-1 rounded-control text-sm tabular-nums',
                    d.getDay() === 0 && 'bg-paper2/70',
                    rec ? 'font-semibold text-ink' : 'text-ink3/70',
                    rec?.status === 'late' && 'bg-warn/[0.08]',
                    iso === THIS_DAY && 'ring-2 ring-role ring-inset',
                  )}
                >
                  {i + 1}
                  <span aria-hidden className={cn('size-2 rounded-full', rec ? DOT[rec.status].dot : 'bg-transparent')} />
                  {rec?.checkIn && <span className="text-[10px] leading-none font-medium text-ink3">{shortTime(rec.checkIn)}</span>}
                  {rec?.manual && <PenLine aria-hidden className="absolute top-1 right-1 size-3 text-ink3" />}
                </div>
              )
            })}
          </div>
          <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-1.5 border-t border-line pt-3 text-xs text-ink2" aria-label="Legend">
            {(['present', 'late', 'leave', 'absent'] as AttendanceStatus[]).map((s) => (
              <li key={s} className="flex items-center gap-1.5">
                <span aria-hidden className={cn('size-2.5 rounded-full', DOT[s].dot)} />
                {DOT[s].label}
              </li>
            ))}
            <li className="flex items-center gap-1.5">
              <PenLine aria-hidden className="size-3 text-ink3" />
              Manual entry
            </li>
          </ul>
        </div>
      </section>

      <div className="flex flex-col gap-4">
        <section className="rounded-card border border-line bg-paper p-5">
          <p className="text-sm font-semibold text-ink2">{formatMonthYear(month)}</p>
          <p className="mt-1 text-3xl font-extrabold tracking-tight text-ink tabular-nums">{records.length ? `${pctValue}%` : '—'}</p>
          <p className="text-sm text-ink3">{records.length ? `${attended % 1 ? attended.toFixed(1) : attended} of ${records.length} working days` : 'No check-ins recorded this month'}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <StatusPill variant="good">Present {tally('present')}</StatusPill>
            <StatusPill variant="warn">Late {tally('late')}</StatusPill>
            <StatusPill>Leave {tally('leave')}</StatusPill>
            <StatusPill variant="bad">Absent {tally('absent')}</StatusPill>
          </div>
          <Button className="mt-4 w-full" variant="outline" onClick={() => setEntryOn(THIS_DAY)}>
            <Plus />
            Manual entry
          </Button>
        </section>
        <SectionCard title="Manual entries" aside={entries.length ? String(entries.length) : undefined}>
          {entries.length ? (
            <ul className="divide-y divide-line">
              {entries.map((e) => (
                <li key={e.date} className="px-5 py-3 text-sm">
                  <p className="font-semibold text-ink">
                    {day(e.date)}: {DOT[e.status].label}
                    {e.checkIn && ` · in ${formatTime(e.checkIn)}`}
                    {e.checkOut && ` · out ${formatTime(e.checkOut)}`}
                  </p>
                  <p className="text-xs text-ink3">
                    Entered by {e.by} at {formatTime(e.at)} · {e.reason}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              compact
              title="No manual entries"
              description="When the device misses a check-in, add it with Manual entry. The reason is kept."
              action={{ label: 'Manual entry', onClick: () => setEntryOn(THIS_DAY) }}
            />
          )}
        </SectionCard>
      </div>

      <ManualEntryPanel member={member} date={entryOn} onClose={() => setEntryOn(null)} />
    </div>
  )
}

/** Manual staff attendance entry (also used by the console's Attendance → Staff tab). */
export function ManualEntryPanel({ member, date, onClose }: { member: Staff; date: string | null; onClose: () => void }) {
  const { recordStaffAttendance } = useAttendanceOfficeActions()
  const source = useDataSource()
  const by = useStaffName()
  const today = attendanceToday()
  // The earliest day an entry may be for: the demo's history, or (signed in) the academic year.
  const firstDay = source === 'api' ? yearStartOf(today) : HISTORY_DAYS[0]
  const [on, setOn] = useState(today)
  const [saving, setSaving] = useState(false)
  const [key, setKey] = useState(newIdempotencyKey)
  const [status, setStatus] = useState<AttendanceStatus>('present')
  const [checkIn, setCheckIn] = useState('08:00')
  const [checkOut, setCheckOut] = useState('')
  const [reason, setReason] = useState('')
  const [submitted, setSubmitted] = useState(false)
  useEffect(() => {
    if (!date) return
    setOn(date)
    setStatus('present')
    setCheckIn('08:00')
    setCheckOut('')
    setReason('')
    setSubmitted(false)
    setKey(newIdempotencyKey())
  }, [date])

  const needsTimes = status === 'present' || status === 'late' || status === 'halfday'
  const current = getStaffAttendanceDays(member.id, on.slice(0, 7)).find((r) => r.date === on)
  const errors = {
    on: on < firstDay || on > today ? `Choose a day from ${day(firstDay)} to today.` : parseISODate(on).getDay() === 0 ? 'Sunday is not a working day.' : '',
    checkIn: needsTimes && !checkIn ? 'Enter the check-in time.' : '',
    checkOut: needsTimes && checkOut && checkOut <= checkIn ? 'Check-out must be after check-in.' : '',
    reason: reason.trim() ? '' : 'Give a reason. It stays on the record.',
  }

  async function save() {
    setSubmitted(true)
    if (Object.values(errors).some(Boolean) || saving) return
    setSaving(true)
    try {
      await recordStaffAttendance({ staffId: member.id, date: on, status, checkIn: needsTimes ? checkIn : undefined, checkOut: needsTimes && checkOut ? checkOut : undefined, reason: reason.trim(), by, key })
      onClose()
      toast.success('Attendance entry saved', { description: `${member.name} · ${day(on)} · ${DOT[status].label}` })
    } catch (error) {
      toast.error("Attendance entry wasn't saved", { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <SidePanel
      open={date !== null}
      onOpenChange={(o) => !o && onClose()}
      title="Manual attendance entry"
      description={member.name}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={saving} onClick={() => void save()}>
            Save entry
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field
          label="Date"
          htmlFor="sa-date"
          error={submitted ? errors.on : ''}
          hint={current ? `Device record: ${DOT[current.status].label}${current.checkIn ? `, in ${formatTime(current.checkIn)}` : ''}` : 'No device record for this day.'}
        >
          <Input id="sa-date" type="date" min={firstDay} max={today} value={on} onChange={(e) => e.target.value && setOn(e.target.value)} />
        </Field>
        <Field label="Status" htmlFor="sa-status">
          <Select value={status} onValueChange={(v) => setStatus(v as AttendanceStatus)}>
            <SelectTrigger id="sa-status" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STATUS_OPTIONS.map((s) => (
                <SelectItem key={s} value={s}>
                  {DOT[s].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {needsTimes && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Check-in" htmlFor="sa-in" error={submitted ? errors.checkIn : ''}>
              <Input id="sa-in" type="time" value={checkIn} onChange={(e) => setCheckIn(e.target.value)} />
            </Field>
            <Field label="Check-out (optional)" htmlFor="sa-out" error={submitted ? errors.checkOut : ''}>
              <Input id="sa-out" type="time" value={checkOut} onChange={(e) => setCheckOut(e.target.value)} />
            </Field>
          </div>
        )}
        <Field label="Reason" htmlFor="sa-reason" error={submitted ? errors.reason : ''}>
          <Textarea id="sa-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Device 2 was offline from 7:30 to 9:00" />
        </Field>
        <p className="rounded-control bg-paper2 px-3 py-2.5 text-sm text-ink2">The entry replaces the device record for that day and shows as a manual entry, with your name and the reason.</p>
      </div>
    </SidePanel>
  )
}

// ── Leave ─────────────────────────────────────────────────────────────────────
export function StaffLeaveTab({ member }: { member: Staff }) {
  useLiveData()
  const { setLeaveStatus } = useHrActions()
  // A real session: only the roles that decide leave see Approve / Reject (the API refuses the rest, and their own).
  const mayDecide = useCan('hr.leave.decide')
  const canDecide = useDataSource() !== 'api' || mayDecide
  const [deciding, setDeciding] = useState(false)
  const balance = getLeaveBalance(member.id).slice(0, 3)
  const requests = getStaffLeaveRequests(member.id)
  const pendingDays = (type: string) => requests.filter((r) => r.type === type && r.status === 'pending').reduce((d, r) => d + leaveDays(r), 0)

  async function decide(r: LeaveRequest, status: 'approved' | 'rejected') {
    setDeciding(true)
    try {
      await setLeaveStatus(r.id, status)
      toast.success(status === 'approved' ? 'Leave approved' : 'Leave rejected', { description: `${member.name} · ${r.type} · ${dateRange(r.from, r.to)}` })
    } catch (error) {
      toast.error(status === 'approved' ? 'Leave not approved' : 'Leave not rejected', { description: actionErrorMessage(error) })
    } finally {
      setDeciding(false)
    }
  }

  const columns: Column<LeaveRequest>[] = [
    { id: 'type', header: 'Type', width: '72px', accessor: (r) => r.type, sortable: true, cell: (r) => <span className="font-semibold">{r.type}</span> },
    { id: 'dates', header: 'Dates', accessor: (r) => r.from, sortable: true, cell: (r) => <span className="whitespace-nowrap">{dateRange(r.from, r.to)}</span> },
    { id: 'days', header: 'Days', cell: (r) => <span className="whitespace-nowrap text-ink2">{daysText(leaveDays(r))}</span> },
    { id: 'reason', header: 'Reason', cell: (r) => <span className="text-ink2">{r.reason}</span> },
    { id: 'applied', header: 'Applied on', accessor: (r) => r.appliedOn, sortable: true, cell: (r) => <span className="whitespace-nowrap text-ink2">{day(r.appliedOn)}</span> },
    {
      id: 'status',
      header: 'Status',
      align: 'right',
      cell: (r) =>
        r.status === 'pending' && canDecide ? (
          <span className="inline-flex gap-2">
            <Button size="sm" variant="outline" disabled={deciding} onClick={() => void decide(r, 'rejected')}>
              Reject
            </Button>
            <Button size="sm" disabled={deciding} onClick={() => void decide(r, 'approved')}>
              Approve
            </Button>
          </span>
        ) : (
          <StatusPill size="sm" variant={REQUEST_STATUS[r.status].variant}>
            {REQUEST_STATUS[r.status].label}
          </StatusPill>
        ),
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-3 gap-3">
        {balance.map((b) => {
          const pending = pendingDays(b.type)
          return (
            <StatTileLight
              key={b.type}
              module="hr"
              icon={false}
              label={`${b.name} (${b.type})`}
              value={b.known ? `${b.left}/${b.total}` : '—'}
              sub={pending ? `${daysText(pending)} waiting for approval` : 'Days left this year'}
            />
          )
        })}
      </div>
      <DataTable
        label={`Leave requests for ${member.name}`}
        data={requests}
        columns={columns}
        getRowId={(r) => r.id}
        pagination={false}
        controls={false}
        emptyState={<EmptyState compact module="hr" title="No leave requests" description="Requests the staff member makes from their Me page appear here for approval." />}
      />
      <p className="text-xs text-ink3">Approving here also clears the request from the principal's Waiting for you list.</p>
    </div>
  )
}
