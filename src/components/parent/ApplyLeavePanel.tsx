import { useEffect, useState, type ReactNode } from 'react'
import { formatDate, parseISODate } from '@/lib/format'
import { getSection, getStaff, TODAY_ISO, type Student } from '@/mock'
import { useDataStore, useSession } from '@/store'
import { SidePanel, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'

const REASONS = ['Sick', 'Family function', 'Travel', 'Other']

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
export function ApplyLeavePanel({ open, onOpenChange, student, defaultFrom = TODAY_ISO, defaultTo }: ApplyLeavePanelProps) {
  const applyStudentLeave = useDataStore((s) => s.applyStudentLeave)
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
  }, [open, defaultFrom, defaultTo])

  const teacher = getStaff(getSection(student.sectionId)?.classTeacherId ?? '')
  const errors = {
    reason: reason ? '' : 'Choose a reason.',
    to: to >= from ? '' : 'The last day must be on or after the first day.',
  }
  const days = schoolDays(from, to)

  function submit() {
    setSubmitted(true)
    if (errors.reason || errors.to) return
    applyStudentLeave({ studentId: student.id, from, to, reason, note: note.trim() || undefined, appliedBy: user?.id ?? '' })
    onOpenChange(false)
    toast.success('Leave requested', { description: `Waiting for ${teacher?.name ?? 'the class teacher'} to approve.` })
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Apply leave"
      description={`For ${student.firstName} ${student.lastName}`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit}>Submit request</Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="grid grid-cols-2 gap-3">
          <Field label="First day" htmlFor="leave-from">
            <Input id="leave-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="Last day" htmlFor="leave-to" error={submitted ? errors.to : ''}>
            <Input id="leave-to" type="date" value={to} min={from} aria-invalid={Boolean(submitted && errors.to)} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
        {days > 0 && (
          <p className="-mt-2 text-sm text-ink3">
            {days} school {days === 1 ? 'day' : 'days'}: {formatDate(parseISODate(from))}
            {to !== from && ` to ${formatDate(parseISODate(to))}`}
          </p>
        )}

        <Field label="Reason" htmlFor="leave-reason" error={submitted ? errors.reason : ''}>
          <Select value={reason} onValueChange={setReason}>
            <SelectTrigger id="leave-reason" className="w-full" aria-invalid={Boolean(submitted && errors.reason)}>
              <SelectValue placeholder="Choose a reason" />
            </SelectTrigger>
            <SelectContent>
              {REASONS.map((r) => (
                <SelectItem key={r} value={r}>
                  {r}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>

        <Field label="Note for the class teacher (optional)" htmlFor="leave-note">
          <Textarea id="leave-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything the teacher should know" />
        </Field>

        <p className="rounded-control bg-paper2 px-3 py-2.5 text-sm text-ink2">
          {teacher ? `${teacher.name}, the class teacher,` : 'The class teacher'} sees this request straight away. You'll get a message when it's approved.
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
