import { useEffect, useState, type ReactNode } from 'react'
import { formatDate, parseISODate } from '@/lib/format'
import { getSection, getStaff, type Student } from '@/mock'
import { useSession } from '@/store'
import { newIdempotencyKey } from '@/lib/api'
import { actionErrorMessage } from '@/data/people/actions'
import { useAttendanceOfficeActions } from '@/data/attendance/office-actions'
import { attendanceToday } from '@/data/attendance/today'
import { useT, type Key } from '@/i18n'
import { SidePanel, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'

/** The stored value stays English (teachers and the console read it); the label follows the language. */
const REASONS: { value: string; key: Key<'parentCore'> }[] = [
  { value: 'Sick', key: 'leave.reason.sick' },
  { value: 'Family function', key: 'leave.reason.family' },
  { value: 'Travel', key: 'leave.reason.travel' },
  { value: 'Other', key: 'leave.reason.other' },
]

/** A leave reason in the active language: the four reasons parents choose from; anything else prints as stored. */
export function useLeaveReasonLabel() {
  const t = useT('parentCore')
  return (reason: string) => {
    const known = REASONS.find((r) => r.value === reason)
    return known ? t(known.key) : reason
  }
}

/** School days (Mon–Sat) from `from` to `to`, inclusive. */
function schoolDays(from: string, to: string): number {
  if (to < from) return 0
  let n = 0
  for (const d = parseISODate(from); d <= parseISODate(to); d.setDate(d.getDate() + 1)) if (d.getDay() !== 0) n += 1
  return n
}

interface ApplyLeavePanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  student: Student
  defaultFrom?: string
  defaultTo?: string
}

/** A parent applies leave for a child. Used on Parent Home (absent today) and the Attendance page. */
export function ApplyLeavePanel({ open, onOpenChange, student, defaultFrom = attendanceToday(), defaultTo }: ApplyLeavePanelProps) {
  const t = useT('parentCore')
  const c = useT('common')
  const { applyStudentLeave } = useAttendanceOfficeActions()
  const [saving, setSaving] = useState(false)
  // One key per opening of the panel: a resend of the same request is made once.
  const [key, setKey] = useState(newIdempotencyKey)
  const user = useSession((s) => s.currentUser)
  const [from, setFrom] = useState(defaultFrom)
  const [to, setTo] = useState(defaultTo ?? defaultFrom)
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [submitted, setSubmitted] = useState(false)

  // Start fresh each time the panel opens.
  useEffect(() => {
    if (!open) return
    setFrom(defaultFrom)
    setTo(defaultTo ?? defaultFrom)
    setReason('')
    setNote('')
    setSubmitted(false)
    setKey(newIdempotencyKey())
  }, [open, defaultFrom, defaultTo])

  const teacher = getStaff(getSection(student.sectionId)?.classTeacherId ?? '')
  const errors = {
    reason: reason ? '' : t('leave.errReason'),
    to: to >= from ? '' : t('leave.errTo'),
  }
  const days = schoolDays(from, to)

  async function submit() {
    setSubmitted(true)
    if (errors.reason || errors.to || saving) return
    setSaving(true)
    try {
      await applyStudentLeave({ studentId: student.id, from, to, reason, note: note.trim() || undefined, appliedBy: user?.id ?? '', key })
      onOpenChange(false)
      toast.success(t('leave.toast'), { description: t('leave.toastWaiting', { name: teacher?.name ?? t('leave.theClassTeacher') }) })
    } catch (error) {
      toast.error(t('leave.failed'), { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title={t('applyLeave')}
      description={t('leave.for', { name: `${student.firstName} ${student.lastName}` })}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {c('cancel')}
          </Button>
          <Button disabled={saving} onClick={() => void submit()}>
            {t('leave.submit')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('leave.firstDay')} htmlFor="leave-from">
            <Input id="leave-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label={t('leave.lastDay')} htmlFor="leave-to" error={submitted ? errors.to : ''}>
            <Input id="leave-to" type="date" value={to} min={from} aria-invalid={Boolean(submitted && errors.to)} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
        {days > 0 && (
          <p className="-mt-2 text-sm text-ink3">
            {to !== from
              ? t('leave.daysRange', { count: days, from: formatDate(parseISODate(from)), to: formatDate(parseISODate(to)) })
              : t('leave.days', { count: days, from: formatDate(parseISODate(from)) })}
          </p>
        )}

        <Field label={c('reason')} htmlFor="leave-reason" error={submitted ? errors.reason : ''}>
          <Select value={reason} onValueChange={setReason}>
            <SelectTrigger id="leave-reason" className="w-full" aria-invalid={Boolean(submitted && errors.reason)}>
              <SelectValue placeholder={t('leave.choose')} />
            </SelectTrigger>
            <SelectContent>
              {REASONS.map((r) => (
                <SelectItem key={r.value} value={r.value}>
                  {t(r.key)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>

        <Field label={t('leave.noteLabel')} htmlFor="leave-note">
          <Textarea id="leave-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('leave.notePlaceholder')} />
        </Field>

        <p className="rounded-control bg-paper2 px-3 py-2.5 text-sm text-ink2">
          {teacher ? t('leave.infoNamed', { name: teacher.name }) : t('leave.info')}
        </p>
      </div>
    </SidePanel>
  )
}

function Field({ label, htmlFor, error, children }: { label: string; htmlFor: string; error?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={htmlFor} className="text-ink2">
        {label}
      </Label>
      {children}
      {error && <p className="text-xs font-medium text-bad">{error}</p>}
    </div>
  )
}
