import { useEffect, useState } from 'react'
import { attendanceToday, onRealClock, schoolNowTime } from '@/data/attendance/today'
import { yearStartOf } from '@/data/attendance/office-loaders'
import { useSectionHomeworkLoader } from '@/data/learning/loaders'
import { Link } from 'react-router-dom'
import { Pencil, Plus } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatINR, formatMonthYear, formatTime, parseISODate } from '@/lib/format'
import { cbseGrade, gradeVariant } from '@/lib/grades'
import {
  fullName,
  getAttendanceAudit,
  getDailyAttendance,
  getExamResult,
  getExamsForSection,
  getFeeAccount,
  getGuardiansOf,
  getHomework,
  isHomeworkDone,
  getLatestExamPct,
  getStaff,
  getStudent,
  getStudentLeaves,
  getStudentTimeline,
  getSubject,
  guardianHasApp,
  HISTORY_DAYS,
  sectionLabel,
  type AttendanceStatus,
  type Guardian,
  type Student,
} from '@/mock'
import { useDataStore, useLiveData } from '@/store'
import { actionErrorMessage, usePeopleActions } from '@/data/people/actions'
import { Avatar, DataTable, EmptyState, SectionCard, SidePanel, StatTileLight, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { AttendanceCalendar, DAY_META, kindOf, leaveCovering } from '@/pages/parent/AttendanceCalendar'
import { ATTENDANCE_OPTIONS, attendanceLabel, attendanceVariant, Field, profileUrl, useStaffName } from './studentsUi'

// The school's day and clock (Prompt 27): the real date for a real school, the demo's fixed day otherwise.
const thisMonth = () => attendanceToday().slice(0, 7)
const LANGUAGE_LABEL: Record<Guardian['language'], string> = { en: 'English', hi: 'Hindi', kn: 'Kannada', te: 'Telugu' }

// ── Overview ──────────────────────────────────────────────────────────────────
export function OverviewTab({ student, onOpenTab }: { student: Student; onOpenTab: (tab: string) => void }) {
  useLiveData()
  // Prompt 24: the section's homework with the parents' Done ticks from the API (not a gate).
  useSectionHomeworkLoader(student.sectionId)
  const month = getDailyAttendance(student.id, thisMonth())
  const exam = getLatestExamPct(student.id)
  const account = getFeeAccount(student.id)
  const nextDue = account?.instalments.find((i) => i.status !== 'paid')
  const remarks = getStudentTimeline(student.id)
  const homework = getHomework(student.sectionId).slice(0, 5)
  const done = homework.filter((h) => isHomeworkDone(student.id, h.id)).length

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTileLight
          module="att"
          label="Attendance"
          value={student.attendanceDays !== 0 && (month.length || student.attendancePct) ? `${student.attendancePct}%` : '—'}
          sub={month.length ? 'This year, including today' : 'No registers yet'}
          onClick={() => onOpenTab('attendance')}
        />
        <StatTileLight module="aca" label="Latest exam" value={exam ? `${Math.round(exam.pct)}%` : '—'} sub={exam ? `${exam.exam.name} · ${cbseGrade(exam.pct)}` : 'No published results'} onClick={() => onOpenTab('academics')} />
        <StatTileLight
          module="fin"
          label="Fees due"
          value={account ? formatINR(account.due) : '—'}
          sub={nextDue ? `${nextDue.name} · due ${formatDate(parseISODate(nextDue.dueDate))}` : account ? 'All paid' : 'No fee account'}
          onClick={() => onOpenTab('fees')}
        />
        <StatTileLight module="stu" label="Remarks & incidents" value={String(remarks.length)} sub={remarks[0] ? `Latest ${formatDate(parseISODate(remarks[0].date))}` : 'None yet'} onClick={() => onOpenTab('remarks')} />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <SectionCard title="This month" aside={formatMonthYear(thisMonth())} action={<TabLink onClick={() => onOpenTab('attendance')}>Open attendance</TabLink>}>
          <MiniMonth student={student} />
        </SectionCard>
        <SectionCard title="Latest homework" aside={homework.length ? `${done} of ${homework.length} marked done by parents` : undefined}>
          {homework.length ? (
            <ul className="divide-y divide-line">
              {homework.map((h) => {
                const isDone = isHomeworkDone(student.id, h.id)
                return (
                  <li key={h.id} className="flex items-center gap-3 px-5 py-3">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-ink">{h.title}</span>
                      <span className="block text-xs text-ink3">
                        {getSubject(h.subjectId)?.name} · due {formatDate(parseISODate(h.dueDate))}
                      </span>
                    </span>
                    <StatusPill variant={isDone ? 'good' : h.dueDate < attendanceToday() ? 'warn' : 'neutral'} size="sm">
                      {isDone ? 'Done' : h.dueDate < attendanceToday() ? 'Not marked done' : 'Open'}
                    </StatusPill>
                  </li>
                )
              })}
            </ul>
          ) : (
            <EmptyState compact module="aca" title="No homework posted" description="Homework the class teachers post appears here." />
          )}
        </SectionCard>
      </div>
    </div>
  )
}

function TabLink({ onClick, children }: { onClick: () => void; children: string }) {
  return (
    <button type="button" onClick={onClick} className="shrink-0 cursor-pointer rounded-sm text-sm font-semibold text-role hover:underline">
      {children}
    </button>
  )
}

/** A small month grid of daily attendance dots. */
function MiniMonth({ student }: { student: Student }) {
  const records = getDailyAttendance(student.id, thisMonth())
  const byDate = new Map(records.map((r) => [r.date, r]))
  const leaves = getStudentLeaves(student.id)
  const [y, m] = thisMonth().split('-').map(Number)
  const offset = (new Date(y, m - 1, 1).getDay() + 6) % 7
  const days = new Date(y, m, 0).getDate()
  const cells = [...Array<null>(offset).fill(null), ...Array.from({ length: days }, (_, i) => `${thisMonth()}-${String(i + 1).padStart(2, '0')}`)]
  const counts = records.reduce<Record<string, number>>((acc, r) => ({ ...acc, [kindOf(r, leaveCovering(leaves, r.date))]: (acc[kindOf(r, leaveCovering(leaves, r.date))] ?? 0) + 1 }), {})

  if (!records.length) return <EmptyState compact module="att" title="No registers this month" description="Attendance appears once the class teacher marks the register." />
  return (
    <div className="p-4">
      <div className="grid grid-cols-7 gap-1 text-center" aria-label={`Attendance, ${formatMonthYear(thisMonth())}`}>
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
          <span key={i} className="pb-1 text-[11px] font-semibold text-ink3">
            {d}
          </span>
        ))}
        {cells.map((iso, i) => {
          if (!iso) return <span key={`b${i}`} aria-hidden />
          const rec = byDate.get(iso)
          const kind = rec ? kindOf(rec, leaveCovering(leaves, iso)) : undefined
          const label = `${formatDate(parseISODate(iso))}: ${kind ? DAY_META[kind].label : iso > attendanceToday() ? 'upcoming' : 'no register'}`
          return (
            <span
              key={iso}
              title={label}
              className={cn('flex h-10 flex-col items-center justify-center gap-1 rounded-control text-xs tabular-nums', kind ? 'font-semibold text-ink' : 'text-ink3/70', iso === attendanceToday() && 'ring-2 ring-role ring-inset')}
            >
              <span aria-hidden>{Number(iso.slice(8))}</span>
              <span aria-hidden className={cn('size-2 rounded-full', kind ? DAY_META[kind].dot : 'bg-transparent')} />
              <span className="sr-only">{label}</span>
            </span>
          )
        })}
      </div>
      <p className="mt-3 border-t border-line pt-3 text-xs text-ink2">
        {Object.entries(counts)
          .map(([k, n]) => `${n} ${DAY_META[k as keyof typeof DAY_META].label.toLowerCase()}`)
          .join(' · ')}{' '}
        of {records.length} school days
      </p>
    </div>
  )
}

// ── Guardians & siblings ──────────────────────────────────────────────────────
export function GuardiansTab({ student }: { student: Student }) {
  useLiveData()
  const guardians = getGuardiansOf(student.id)
  const siblings = student.siblingIds.map(getStudent).filter((s): s is Student => Boolean(s))
  const [editing, setEditing] = useState<Guardian | null>(null)

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-4">
        {guardians.map((g) => (
          <section key={g.id} aria-label={g.name} className="rounded-card border border-line bg-paper p-5">
            <div className="flex items-start gap-3">
              <Avatar name={g.name} size="lg" />
              <div className="min-w-0 flex-1">
                <p className="text-base font-bold text-ink">{g.name}</p>
                <p className="text-sm text-ink3 capitalize">{g.relation}</p>
              </div>
              <Button variant="outline" size="sm" onClick={() => setEditing(g)}>
                <Pencil />
                Edit
              </Button>
            </div>
            <dl className="mt-4 grid grid-cols-[120px_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
              <dt className="text-ink3">Phone</dt>
              <dd className="text-ink tabular-nums">{g.phone}</dd>
              <dt className="text-ink3">Email</dt>
              <dd className="truncate text-ink">{g.email ?? '—'}</dd>
              <dt className="text-ink3">WhatsApp</dt>
              <dd className="text-ink">{g.hasWhatsApp ? 'Yes' : 'No'}</dd>
              <dt className="text-ink3">Language</dt>
              <dd className="text-ink">{LANGUAGE_LABEL[g.language]}</dd>
              <dt className="text-ink3">Parent app</dt>
              <dd>
                <StatusPill variant={guardianHasApp(g.id) ? 'good' : 'neutral'} size="sm">
                  {guardianHasApp(g.id) ? 'App installed' : 'App not installed'}
                </StatusPill>
              </dd>
            </dl>
          </section>
        ))}
      </div>

      <SectionCard title="Siblings at this school" aside={siblings.length ? String(siblings.length) : undefined}>
        {siblings.length ? (
          <ul className="grid grid-cols-2 gap-3 p-4">
            {siblings.map((s) => (
              <li key={s.id}>
                <Link to={profileUrl(s.id)} className="flex items-center gap-3 rounded-control border border-line px-4 py-3 hover:bg-paper2">
                  <Avatar name={fullName(s)} />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-ink">{fullName(s)}</span>
                    <span className="block text-xs text-ink3">
                      {sectionLabel(s.sectionId)} · Roll {s.rollNo} · {s.admissionNo}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState compact module="stu" title="No siblings at this school" description="Brothers and sisters appear here when they share a guardian." />
        )}
      </SectionCard>

      <GuardianEditPanel guardian={editing} onClose={() => setEditing(null)} />
    </div>
  )
}

function GuardianEditPanel({ guardian, onClose }: { guardian: Guardian | null; onClose: () => void }) {
  const { updateGuardian } = usePeopleActions()
  const [saving, setSaving] = useState(false)
  const [form, setForm] = useState<Guardian | null>(guardian)
  const [submitted, setSubmitted] = useState(false)
  useEffect(() => {
    setForm(guardian)
    setSubmitted(false)
  }, [guardian])
  if (!form) return <SidePanel open={false} onOpenChange={onClose} title="Edit guardian">{null}</SidePanel>

  const set = <K extends keyof Guardian>(k: K, v: Guardian[K]) => setForm((f) => (f ? { ...f, [k]: v } : f))
  const digits = form.phone.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '')
  const errors = {
    name: form.name.trim() ? '' : "Enter the guardian's name.",
    // A role without guardian_phones sees no number: it may leave it blank (it stays as it is).
    phone: digits.length === 10 || (!guardian?.phone && !form.phone) ? '' : 'Enter a 10-digit mobile number.',
    email: !form.email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email) ? '' : 'Enter a valid email or leave it blank.',
  }
  async function save() {
    setSubmitted(true)
    if (!form || Object.values(errors).some(Boolean) || saving) return
    setSaving(true)
    try {
      await updateGuardian(form.id, { name: form.name.trim(), relation: form.relation, phone: digits ? `+91 ${digits.slice(0, 5)} ${digits.slice(5)}` : form.phone, email: form.email?.trim() || undefined, language: form.language, hasWhatsApp: form.hasWhatsApp })
    } catch (error) {
      toast.error('Guardian details not saved', { description: actionErrorMessage(error) })
      return
    } finally {
      setSaving(false)
    }
    onClose()
    toast.success('Guardian details saved', { description: form.name.trim() })
  }

  return (
    <SidePanel
      open={Boolean(guardian)}
      onOpenChange={(o) => !o && onClose()}
      title="Edit guardian"
      description={guardian?.name}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={saving}>
            Save changes
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Full name" htmlFor="gd-name" error={submitted ? errors.name : ''}>
          <Input id="gd-name" value={form.name} onChange={(e) => set('name', e.target.value)} />
        </Field>
        <Field label="Relation" htmlFor="gd-relation">
          <Select value={form.relation} onValueChange={(v) => set('relation', v as Guardian['relation'])}>
            <SelectTrigger id="gd-relation" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="father">Father</SelectItem>
              <SelectItem value="mother">Mother</SelectItem>
              <SelectItem value="guardian">Guardian</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field label="Mobile" htmlFor="gd-phone" error={submitted ? errors.phone : ''}>
          <Input id="gd-phone" inputMode="tel" value={form.phone} onChange={(e) => set('phone', e.target.value)} />
        </Field>
        <Field label="Email (optional)" htmlFor="gd-email" error={submitted ? errors.email : ''}>
          <Input id="gd-email" type="email" value={form.email ?? ''} onChange={(e) => set('email', e.target.value)} />
        </Field>
        <Field label="App language" htmlFor="gd-lang">
          <Select value={form.language} onValueChange={(v) => set('language', v as Guardian['language'])}>
            <SelectTrigger id="gd-lang" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(LANGUAGE_LABEL).map(([v, l]) => (
                <SelectItem key={v} value={v}>
                  {l}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Label className="flex cursor-pointer items-center gap-3 font-normal text-ink">
          <Switch checked={form.hasWhatsApp} onCheckedChange={(v) => set('hasWhatsApp', v)} />
          Uses WhatsApp on this number
        </Label>
      </div>
    </SidePanel>
  )
}

// ── Attendance ────────────────────────────────────────────────────────────────
const MIN_MONTH = HISTORY_DAYS[0].slice(0, 7)

export function AttendanceTab({ student }: { student: Student }) {
  useLiveData()
  const [month, setMonth] = useState(thisMonth())
  const [correctOn, setCorrectOn] = useState<string | null>(null)
  const records = [...getDailyAttendance(student.id, month)].reverse()
  const leaves = getStudentLeaves(student.id)
  const audit = getAttendanceAudit(student.id)

  // New admissions and imported records have no registers on ZoCampus yet.
  if (getDailyAttendance(student.id, '').length === 0) {
    return (
      <EmptyState
        module="att"
        title="No attendance yet"
        description={`${student.firstName} has no registers on ZoCampus yet. Attendance appears here once the class teacher marks the register.`}
      />
    )
  }

  const columns: Column<(typeof records)[number]>[] = [
    { id: 'date', header: 'Date', accessor: (r) => r.date, sortable: true, cell: (r) => <span className="font-semibold">{formatDate(parseISODate(r.date))}</span> },
    {
      id: 'status',
      header: 'Status',
      cell: (r) => {
        const k = kindOf(r, leaveCovering(leaves, r.date))
        return (
          <StatusPill variant={DAY_META[k].pill} size="sm">
            {DAY_META[k].label}
          </StatusPill>
        )
      },
    },
    { id: 'register', header: 'Register', cell: (r) => <span className="text-ink2">{r.period ? `Period ${r.period}` : 'Morning'}</span> },
    {
      id: 'marked',
      header: 'Marked',
      cell: (r) => (
        <span className="text-ink2">
          {r.markedAt ? formatTime(r.markedAt) : '—'}
          {r.markedBy && <span className="text-ink3"> · {getStaff(r.markedBy)?.name}</span>}
        </span>
      ),
    },
    {
      id: 'note',
      header: 'Correction',
      cell: (r) => {
        const note = audit.find((a) => a.date === r.date)
        return note ? <span className="text-xs text-ink2">Corrected from {attendanceLabel(note.from).toLowerCase()}</span> : null
      },
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <AttendanceCalendar
          studentId={student.id}
          firstName={student.firstName}
          month={month}
                    // A real school's calendar goes back to the start of its year; the demo's to its seeded history.
          minMonth={onRealClock() ? yearStartOf(attendanceToday()).slice(0, 7) : MIN_MONTH}
          maxMonth={thisMonth()}
          onMonthChange={setMonth}
          onAddReason={(iso) => setCorrectOn(iso)}
        />
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between gap-3 rounded-card border border-line bg-paper px-5 py-4">
            <div>
              <p className="text-sm text-ink3">Attendance this year</p>
              <p className="text-3xl font-extrabold text-ink tabular-nums">{student.attendanceDays !== 0 && (records.length || student.attendancePct) ? `${student.attendancePct}%` : '—'}</p>
            </div>
            {student.attendanceDays !== 0 && <StatusPill variant={attendanceVariant(student.attendancePct)}>{student.attendancePct >= 90 ? 'Good' : student.attendancePct >= 75 ? 'Watch' : 'Below 75%'}</StatusPill>}
            <Button onClick={() => setCorrectOn(attendanceToday())}>
              <Plus />
              Add correction
            </Button>
          </div>
          <SectionCard title="Corrections" aside={audit.length ? String(audit.length) : undefined}>
            {audit.length ? (
              <ul className="divide-y divide-line">
                {audit.map((a) => (
                  <li key={a.id} className="px-5 py-3 text-sm">
                    <p className="font-semibold text-ink">
                      {formatDate(parseISODate(a.date))}: {attendanceLabel(a.from)} → {attendanceLabel(a.to)}
                    </p>
                    <p className="text-xs text-ink3">
                      Corrected by {a.by} at {formatTime(a.at)} · {a.reason}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState compact title="No corrections" description="Fix a wrongly marked day with Add correction. Every change is recorded here." />
            )}
          </SectionCard>
        </div>
      </div>

      <DataTable
        label={`Attendance, ${formatMonthYear(month)}`}
        data={records}
        columns={columns}
        getRowId={(r) => r.date}
        pagination={false}
        controls={false}
        defaultDensity="dense"
        maxHeight="420px"
        emptyState={<EmptyState compact module="att" title="No registers this month" description="Choose another month in the calendar." />}
      />

      <CorrectionPanel student={student} date={correctOn} onClose={() => setCorrectOn(null)} />
    </div>
  )
}

function CorrectionPanel({ student, date, onClose }: { student: Student; date: string | null; onClose: () => void }) {
  const correct = useDataStore((s) => s.correctStudentAttendance)
  const by = useStaffName()
  const [day, setDay] = useState(date ?? attendanceToday())
  const [status, setStatus] = useState<AttendanceStatus | ''>('')
  const [reason, setReason] = useState('')
  const [submitted, setSubmitted] = useState(false)
  useEffect(() => {
    if (!date) return
    setDay(date)
    setStatus('')
    setReason('')
    setSubmitted(false)
  }, [date])

  const current = getDailyAttendance(student.id, day.slice(0, 7)).find((r) => r.date === day)
  const errors = {
    day: current ? '' : 'There is no register on this day. Choose a school day with a register.',
    status: !status ? 'Choose the new status.' : current && status === current.status ? 'That is already the status.' : '',
    reason: reason.trim() ? '' : 'Give a reason. It goes into the audit note.',
  }
  function save() {
    setSubmitted(true)
    if (!current || !status || Object.values(errors).some(Boolean)) return
    correct({ studentId: student.id, date: day, status, reason: reason.trim(), by })
    onClose()
    toast.success('Correction saved', { description: `${formatDate(parseISODate(day))}: ${attendanceLabel(current.status)} → ${attendanceLabel(status)}` })
  }

  return (
    <SidePanel
      open={date !== null}
      onOpenChange={(o) => !o && onClose()}
      title="Add correction"
      description={`${fullName(student)} · ${sectionLabel(student.sectionId)}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save}>Save correction</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Date" htmlFor="corr-date" error={submitted ? errors.day : ''} hint={current ? `Now: ${attendanceLabel(current.status)}${current.markedAt ? `, marked ${formatTime(current.markedAt)}` : ''}` : undefined}>
          <Input id="corr-date" type="date" min={onRealClock() ? yearStartOf(attendanceToday()) : HISTORY_DAYS[0]} max={attendanceToday()} value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
        </Field>
        <Field label="New status" htmlFor="corr-status" error={submitted ? errors.status : ''}>
          <Select value={status} onValueChange={(v) => setStatus(v as AttendanceStatus)}>
            <SelectTrigger id="corr-status" className="w-full">
              <SelectValue placeholder="Choose" />
            </SelectTrigger>
            <SelectContent>
              {ATTENDANCE_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Reason" htmlFor="corr-reason" error={submitted ? errors.reason : ''}>
          <Textarea id="corr-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Arrived at 9:20 with a note from the parent" />
        </Field>
        <p className="rounded-control bg-paper2 px-3 py-2.5 text-sm text-ink2">
          Saved as “Corrected by {by} at {formatTime(schoolNowTime())}” in the attendance record.
        </p>
      </div>
    </SidePanel>
  )
}

// ── Academics ─────────────────────────────────────────────────────────────────
export function AcademicsTab({ student }: { student: Student }) {
  useLiveData()
  const exams = getExamsForSection(student.sectionId)
  if (!exams.length) return <EmptyState module="aca" title="No exams yet" description="Exams set up for this class appear here with marks and grades." />
  const results = exams.map((e) => ({ exam: e, result: getExamResult(e.id, student.id) }))
  const subjectIds = [...new Set(exams.flatMap((e) => e.subjects.map((s) => s.subjectId)))]
  type Row = { subjectId: string }
  const rows: Row[] = subjectIds.map((subjectId) => ({ subjectId }))

  const columns: Column<Row>[] = [
    { id: 'subject', header: 'Subject', accessor: (r) => getSubject(r.subjectId)?.name, sortable: true, cell: (r) => <span className="font-semibold">{getSubject(r.subjectId)?.name}</span> },
    ...results.map(({ exam, result }) => ({
      id: exam.id,
      header: exam.name,
      align: 'right' as const,
      cell: (r: Row) => {
        const row = result?.rows.find((x) => x.subjectId === r.subjectId)
        if (!row) return <span className="text-ink3">—</span>
        if (row.absent) return <StatusPill size="sm">Absent</StatusPill>
        if (row.marks == null) return <span className="text-xs text-ink3">Not entered</span>
        const g = cbseGrade((row.marks / row.maxMarks) * 100)
        return (
          <span className="inline-flex items-center gap-2 tabular-nums">
            <span>
              <span className="font-semibold text-ink">{row.marks}</span>
              <span className="text-ink3">/{row.maxMarks}</span>
            </span>
            <StatusPill variant={gradeVariant(g)} size="sm">
              {g}
            </StatusPill>
          </span>
        )
      },
    })),
  ]

  const footerRow = Object.fromEntries([
    ['subject', 'Total'],
    ...results.map(({ exam, result }) => [
      exam.id,
      result?.pct != null ? (
        <span className="inline-flex items-center gap-2 tabular-nums">
          {Math.round(result.pct * 10) / 10}%
          <StatusPill variant={gradeVariant(cbseGrade(result.pct))} size="sm">
            {cbseGrade(result.pct)}
          </StatusPill>
          {result.rank && <span className="text-xs font-medium text-ink3">Rank {result.rank}</span>}
        </span>
      ) : (
        <span className="text-xs font-medium text-ink3">No marks yet</span>
      ),
    ]),
  ])

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {exams.map((e) => (
          <StatusPill key={e.id} variant={e.status === 'published' ? 'good' : 'neutral'} size="sm">
            {e.name}: {e.status === 'published' ? 'published' : e.status === 'marks_entry' ? 'marks entry' : e.status}
          </StatusPill>
        ))}
      </div>
      <DataTable
        label="Marks by exam"
        data={rows}
        columns={columns}
        getRowId={(r) => r.subjectId}
        pagination={false}
        controls={false}
        footerRow={footerRow}
        emptyState={<EmptyState compact module="aca" title="No subjects on these exams yet" description="Subjects appear once the exam cell adds papers to the exam." />}
      />
    </div>
  )
}
