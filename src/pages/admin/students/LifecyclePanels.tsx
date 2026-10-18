import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { TriangleAlert } from 'lucide-react'
import {
  DEFAULT_CONDUCT,
  WITHDRAWAL_REASON_LABEL,
  WITHDRAWAL_REASONS,
  withdrawalDateProblem,
  type WithdrawalReason,
} from '@shared/student-lifecycle'
import { isRetryableWrite, newIdempotencyKey } from '@/lib/api'
import { fullName, getScopedSectionIds, getSection, type Student } from '@/mock'
import { useLiveData } from '@/store'
import { actionErrorMessage } from '@/data/people/actions'
import { useSectionsStatus } from '@/data/people/loaders'
import { feesToday } from '@/data/fees/counter-read'
import { duesRefusal, useLifecycleActions, type CertificateInput } from '@/data/lifecycle/actions'
import { moneyOfPaise } from '@/data/lifecycle/read'
import { Dialog, SidePanel, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { Field } from './studentsUi'

// Prompt 34: the lifecycle forms of the admin student profile, for an API session (a dev-switcher session has no
// lifecycle and never opens them). Office forms: English.

export const certificatePrintUrl = (id: string, print = false) => `/print/certificate/${id}${print ? '?print=1' : ''}`

/**
 * One Idempotency-Key per opening of a form: sent again when no answer arrived (a retry does nothing twice), and
 * replaced after any final answer, because the next attempt is a different request (a ticked "issue anyway").
 */
function useFormKey(open: boolean) {
  const key = useRef(newIdempotencyKey())
  useEffect(() => {
    if (open) key.current = newIdempotencyKey()
  }, [open])
  return {
    current: () => key.current,
    settle: (error: unknown) => {
      if (!isRetryableWrite(error)) key.current = newIdempotencyKey()
    },
  }
}

/** Conduct and remarks, and the "fees are still due" case of a transfer certificate. */
function CertificateFields({
  idPrefix,
  value,
  onChange,
  duesPaise,
}: {
  idPrefix: string
  value: CertificateInput
  onChange: (value: CertificateInput) => void
  /** Set once the API has refused the certificate because fees are due. */
  duesPaise: number | null
}) {
  return (
    <>
      <Field label="Conduct" htmlFor={`${idPrefix}-conduct`} hint="Printed on the certificate.">
        <Input id={`${idPrefix}-conduct`} maxLength={60} value={value.conduct ?? ''} onChange={(e) => onChange({ ...value, conduct: e.target.value })} />
      </Field>
      <Field label="Remarks (optional)" htmlFor={`${idPrefix}-remarks`}>
        <Textarea id={`${idPrefix}-remarks`} rows={3} maxLength={300} value={value.remarks ?? ''} onChange={(e) => onChange({ ...value, remarks: e.target.value })} />
      </Field>
      {duesPaise !== null && (
        <div role="alert" className="flex flex-col gap-2.5 rounded-control border border-line bg-paper2 px-3 py-3">
          <p className="flex items-start gap-2 text-sm font-semibold text-ink">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
            <span>
              {duesPaise > 0 ? `${moneyOfPaise(duesPaise)} of fees is still due.` : 'Fees are still due.'} Nothing has been saved yet. Collect the fees first, or issue the
              certificate with the dues printed on it.
            </span>
          </p>
          <label className="flex cursor-pointer items-center gap-2.5 text-sm text-ink">
            <Checkbox checked={value.allowDues === true} onCheckedChange={(v) => onChange({ ...value, allowDues: v === true })} />
            {duesPaise > 0 ? `Issue even though ${moneyOfPaise(duesPaise)} is due` : 'Issue even though fees are due'}
          </label>
        </div>
      )}
    </>
  )
}

interface WithdrawProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  student: Student
  /** The first day of the student's place in their class (the last day can't be before it), when known. */
  enrolledOn: string | null
  /** May this person issue the transfer certificate in the same step. */
  canIssue: boolean
}

/** "Withdraw student": the last day, why, and optionally the transfer certificate in the same write. */
export function WithdrawPanel({ open, onOpenChange, student, enrolledOn, canIssue }: WithdrawProps) {
  const { withdrawStudent } = useLifecycleActions()
  const navigate = useNavigate()
  const key = useFormKey(open)
  const today = feesToday()
  const [lastDay, setLastDay] = useState(today)
  const [reason, setReason] = useState<WithdrawalReason>('transfer')
  const [note, setNote] = useState('')
  const [withCertificate, setWithCertificate] = useState(false)
  const [certificate, setCertificate] = useState<CertificateInput>({ conduct: DEFAULT_CONDUCT, remarks: '' })
  const [duesPaise, setDuesPaise] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (!open) return
    setLastDay(feesToday())
    setReason('transfer')
    setNote('')
    setWithCertificate(false)
    setCertificate({ conduct: DEFAULT_CONDUCT, remarks: '' })
    setDuesPaise(null)
  }, [open])

  const dateProblem = lastDay ? withdrawalDateProblem(lastDay, today, enrolledOn) : 'Choose the last day.'
  const blockedByDues = withCertificate && duesPaise !== null && !certificate.allowDues

  async function submit() {
    if (saving || dateProblem || blockedByDues) return
    setSaving(true)
    try {
      const result = await withdrawStudent(
        student.id,
        { effectiveOn: lastDay, reasonCode: reason, note, ...(withCertificate ? { certificate } : {}) },
        { idempotencyKey: key.current() },
      )
      onOpenChange(false)
      const issued = result.certificate
      toast.success('Student withdrawn', {
        description: issued ? `${fullName(student)} · transfer certificate ${issued.certificateNo}` : fullName(student),
        ...(issued ? { action: { label: 'Print', onClick: () => navigate(certificatePrintUrl(issued.id)) } } : {}),
      })
    } catch (error) {
      key.settle(error)
      const dues = duesRefusal(error)
      if (dues !== null) {
        // Nothing was written, the withdrawal neither: show the amount and let them choose.
        setDuesPaise(dues)
        setCertificate((c) => ({ ...c, allowDues: false }))
      } else {
        toast.error('Student not withdrawn', { description: actionErrorMessage(error) })
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Withdraw student"
      description={`${fullName(student)} · ${student.admissionNo}`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={submit} disabled={saving || Boolean(dateProblem) || blockedByDues}>
            {saving ? 'Withdrawing…' : 'Withdraw student'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="rounded-control bg-paper2 px-3 py-2.5 text-sm text-ink2">
          The student leaves their class from the day after the last day. Their records, fee account and history stay, and they can be reinstated later.
        </p>
        <Field label="Last day at school" htmlFor="wd-day" error={dateProblem ?? ''}>
          <Input id="wd-day" type="date" max={today} value={lastDay} onChange={(e) => setLastDay(e.target.value)} aria-invalid={Boolean(dateProblem)} />
        </Field>
        <Field label="Reason" htmlFor="wd-reason">
          <Select value={reason} onValueChange={(v) => setReason(v as WithdrawalReason)}>
            <SelectTrigger id="wd-reason" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {WITHDRAWAL_REASONS.map((r) => (
                <SelectItem key={r} value={r}>
                  {WITHDRAWAL_REASON_LABEL[r]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Note (optional)" htmlFor="wd-note" hint="For the office. Parents and teachers don't see it.">
          <Textarea id="wd-note" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {canIssue && (
          <label className="flex cursor-pointer items-center gap-2.5 text-sm font-semibold text-ink">
            <Checkbox
              checked={withCertificate}
              onCheckedChange={(v) => {
                setWithCertificate(v === true)
                if (v !== true) setDuesPaise(null)
              }}
            />
            Issue transfer certificate now
          </label>
        )}
        {canIssue && withCertificate && <CertificateFields idPrefix="wd" value={certificate} onChange={setCertificate} duesPaise={duesPaise} />}
      </div>
    </SidePanel>
  )
}

/** "Reinstate student": back into a section of the year being worked in. */
export function ReinstatePanel({ open, onOpenChange, student }: { open: boolean; onOpenChange: (open: boolean) => void; student: Student }) {
  useLiveData()
  const { reinstateStudent } = useLifecycleActions()
  const key = useFormKey(open)
  const sectionsStatus = useSectionsStatus(open)
  const [sectionId, setSectionId] = useState('')
  const [roll, setRoll] = useState('')
  const [note, setNote] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (!open) return
    setSectionId('')
    setRoll('')
    setNote('')
    setSubmitted(false)
  }, [open])

  const sections = (getScopedSectionIds() ?? [])
    .map((id) => getSection(id))
    .filter((s) => s !== undefined)
    .map((s) => ({ id: s.id, label: `${s.className}-${s.sectionName}` }))
    .sort((a, b) => a.label.localeCompare(b.label, 'en', { numeric: true }))
  const rollNo = roll ? Number(roll) : undefined
  const errors = {
    section: sectionId ? '' : 'Choose the section.',
    roll: rollNo === undefined || (rollNo >= 1 && rollNo <= 999) ? '' : 'A roll number is between 1 and 999.',
    note: note.trim().length >= 3 ? '' : 'Say why the student is coming back (at least 3 characters).',
  }
  const e = (k: keyof typeof errors) => (submitted ? errors[k] : '')

  async function submit() {
    setSubmitted(true)
    if (saving || Object.values(errors).some(Boolean)) return
    setSaving(true)
    try {
      await reinstateStudent(student.id, { sectionId, rollNo, note }, { idempotencyKey: key.current() })
      onOpenChange(false)
      toast.success('Student reinstated', { description: `${fullName(student)} · ${sections.find((s) => s.id === sectionId)?.label ?? ''}` })
    } catch (error) {
      key.settle(error)
      toast.error('Student not reinstated', { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Reinstate student"
      description={`${fullName(student)} · ${student.admissionNo}`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={saving}>
            {saving ? 'Reinstating…' : 'Reinstate student'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="rounded-control bg-paper2 px-3 py-2.5 text-sm text-ink2">The student rejoins from today, in the section you choose. Their earlier history and fee records stay as they are.</p>
        <Field
          label="Section"
          htmlFor="ri-section"
          error={e('section')}
          hint={sectionsStatus.loading ? 'Loading this year’s sections…' : sectionsStatus.failed ? 'The sections could not be loaded. Close and open this form to try again.' : undefined}
        >
          <Select value={sectionId} onValueChange={setSectionId} disabled={!sections.length}>
            <SelectTrigger id="ri-section" className="w-full" aria-invalid={Boolean(e('section'))}>
              <SelectValue placeholder={sections.length ? 'Choose a section' : 'No sections this year'} />
            </SelectTrigger>
            <SelectContent>
              {sections.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Roll number (optional)" htmlFor="ri-roll" error={e('roll')} hint="Left empty, the next free roll number in the section is used.">
          <Input id="ri-roll" inputMode="numeric" value={roll} onChange={(ev) => setRoll(ev.target.value.replace(/\D/g, '').slice(0, 3))} aria-invalid={Boolean(e('roll'))} />
        </Field>
        <Field label="Note" htmlFor="ri-note" error={e('note')} hint="For the office. Kept in the student's history.">
          <Textarea id="ri-note" rows={3} maxLength={500} value={note} onChange={(ev) => setNote(ev.target.value)} aria-invalid={Boolean(e('note'))} />
        </Field>
      </div>
    </SidePanel>
  )
}

/** "Issue transfer certificate" for a student who has left: conduct, remarks, and the dues case; then the print page. */
export function IssueCertificateDialog({ open, onOpenChange, student }: { open: boolean; onOpenChange: (open: boolean) => void; student: Student }) {
  const { issueTransferCertificate } = useLifecycleActions()
  const navigate = useNavigate()
  const key = useFormKey(open)
  const [certificate, setCertificate] = useState<CertificateInput>({ conduct: DEFAULT_CONDUCT, remarks: '' })
  const [duesPaise, setDuesPaise] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (!open) return
    setCertificate({ conduct: DEFAULT_CONDUCT, remarks: '' })
    setDuesPaise(null)
  }, [open])

  const blockedByDues = duesPaise !== null && !certificate.allowDues

  async function submit() {
    if (saving || blockedByDues) return
    setSaving(true)
    try {
      const issued = await issueTransferCertificate(student.id, certificate, { idempotencyKey: key.current() })
      onOpenChange(false)
      toast.success('Transfer certificate issued', { description: `${issued.certificateNo} · ${fullName(student)}` })
      navigate(certificatePrintUrl(issued.id))
    } catch (error) {
      key.settle(error)
      const dues = duesRefusal(error)
      if (dues !== null) {
        setDuesPaise(dues)
        setCertificate((c) => ({ ...c, allowDues: false }))
      } else {
        toast.error('Transfer certificate not issued', { description: actionErrorMessage(error) })
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Issue transfer certificate"
      description={`${fullName(student)} · ${student.admissionNo}. The certificate takes the next number in the school's series and is frozen as issued.`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={saving || blockedByDues}>
            {saving ? 'Issuing…' : 'Issue transfer certificate'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <CertificateFields idPrefix="tc" value={certificate} onChange={setCertificate} duesPaise={duesPaise} />
      </div>
    </Dialog>
  )
}
