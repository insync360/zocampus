// The enquiry panel's demo-only parts (the mock school, src/mock): WhatsApp templates, the documents checklist, the
// application and the assessment. A real school's lead (Phase 4) has none of these yet; its panel shows the Admitted
// line instead (RealAdmittedBlock). Split out of EnquiryPanel.tsx (lane W review M5).
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { MessageCircle } from 'lucide-react'
import type { StatusKey } from '@/lib/design'
import { formatDateTime } from '@/lib/format'
import { getStudent, sectionLabel, type Enquiry, type EnquiryStage } from '@/mock'
import { StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { BOARD_STAGES } from './meta'
import { Block } from './PanelBlock'
import { useAdmissions } from './source'

/** "Send visit reminder" / "Documents pending" (mocked WhatsApp). */
export function DemoTemplates({ e }: { e: Enquiry }) {
  const { addEnquiryNote } = useAdmissions()
  function send(label: string) {
    void addEnquiryNote(e.id, `${label} sent on WhatsApp.`)
    toast.success(`${label} sent`, { description: `WhatsApp to ${e.guardianName} · ${e.phone}` })
  }
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      <Button size="sm" variant="outline" onClick={() => send('Visit reminder')}>
        <MessageCircle />
        Send visit reminder
      </Button>
      <Button size="sm" variant="outline" onClick={() => send('Documents pending reminder')}>
        <MessageCircle />
        Documents pending
      </Button>
    </div>
  )
}

/** Documents, Application and Test / interaction for a demo enquiry. */
export function DemoApplicationBlocks({ e }: { e: Enquiry }) {
  const navigate = useNavigate()
  const { today, updateEnquiry, addEnquiryNote } = useAdmissions()
  const [slot, setSlot] = useState(e.testSlot ?? '')
  const [result, setResult] = useState(e.testResult ?? '')
  const stageIndex = BOARD_STAGES.indexOf(e.stage)
  const student = e.admittedStudentId ? getStudent(e.admittedStudentId) : undefined
  const received = e.documents.filter((d) => d.received).length
  const appNo = `APP-26-${e.id.replace(/\D/g, '').padStart(3, '0')}`
  const reached = (stage: EnquiryStage) => stageIndex >= BOARD_STAGES.indexOf(stage)
  const application: { variant: StatusKey; label: string; detail: string } =
    e.stage === 'admitted'
      ? { variant: 'good', label: 'Admitted', detail: student ? `Admission no. ${student.admissionNo} · ${sectionLabel(student.sectionId)}` : 'Admission confirmed' }
      : e.stage === 'lost'
        ? { variant: 'neutral', label: 'Closed', detail: e.lostReason ?? 'Enquiry closed' }
        : reached('offered')
          ? { variant: 'good', label: 'Offer sent', detail: `${appNo} · waiting for the family to confirm` }
          : reached('test')
            ? { variant: 'warn', label: 'Assessment', detail: `${appNo} · ${e.testSlot ? formatDateTime(e.testSlot, today) : 'slot not set yet'}` }
            : reached('applied')
              ? { variant: 'neutral', label: 'Submitted', detail: `${appNo} · ${received} of ${e.documents.length} documents in` }
              : { variant: 'neutral', label: 'Not applied yet', detail: 'The form is shared after the campus visit.' }

  function toggleDocument(index: number, isReceived: boolean) {
    void updateEnquiry(e.id, { documents: e.documents.map((d, i) => (i === index ? { ...d, received: isReceived } : d)) })
    toast.success(isReceived ? 'Document received' : 'Marked as pending', { description: e.documents[index].name })
  }

  function saveAssessment() {
    void updateEnquiry(e.id, { testSlot: slot || undefined, testResult: result.trim() || undefined })
    void addEnquiryNote(
      e.id,
      slot ? `Assessment set for ${formatDateTime(slot)}${result.trim() ? ` · result: ${result.trim()}` : ''}.` : 'Assessment details cleared.',
    )
    toast.success('Assessment saved', { description: slot ? formatDateTime(slot) : undefined })
  }

  return (
    <>
      <Block title="Documents" aside={`${received} of ${e.documents.length} received`}>
        <ul className="grid grid-cols-2 gap-x-4 gap-y-2">
          {e.documents.map((d, i) => (
            <li key={d.name}>
              <label className="flex cursor-pointer items-center gap-2 text-sm text-ink2">
                <Checkbox checked={d.received} onCheckedChange={(c) => toggleDocument(i, c === true)} />
                <span className={d.received ? 'text-ink' : ''}>{d.name}</span>
              </label>
            </li>
          ))}
        </ul>
      </Block>

      <Block title="Application">
        <div className="flex flex-wrap items-center gap-3">
          <StatusPill variant={application.variant}>{application.label}</StatusPill>
          <span className="text-sm text-ink2">{application.detail}</span>
          {student && (
            <Button size="sm" variant="outline" className="ml-auto" onClick={() => navigate(`/admin/students/${student.id}`)}>
              Open student profile
            </Button>
          )}
        </div>
      </Block>

      <Block title="Test / interaction">
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <Label htmlFor="test-slot" className="text-xs text-ink3">
              Slot
            </Label>
            <Input id="test-slot" type="datetime-local" value={slot} onChange={(ev) => setSlot(ev.target.value)} className="w-56 bg-paper" />
          </div>
          <div className="flex min-w-48 flex-1 flex-col gap-1">
            <Label htmlFor="test-result" className="text-xs text-ink3">
              Result
            </Label>
            <Input id="test-result" placeholder="e.g. Cleared" value={result} onChange={(ev) => setResult(ev.target.value.slice(0, 120))} className="bg-paper" />
          </div>
          <Button size="sm" variant="outline" onClick={saveAssessment}>
            Save assessment
          </Button>
        </div>
      </Block>
    </>
  )
}

/** A real lead in Admitted: the student is added in Students (no Admit form until v1.1; no mock student is read). */
export function RealAdmittedBlock() {
  const navigate = useNavigate()
  return (
    <Block title="Application">
      <div className="flex flex-wrap items-center gap-3">
        <StatusPill variant="good">Admitted</StatusPill>
        <span className="text-sm text-ink2">Add the student in Students</span>
        <Button size="sm" variant="outline" className="ml-auto" onClick={() => navigate('/admin/students?add=1')}>
          Add the student in Students
        </Button>
      </div>
    </Block>
  )
}
