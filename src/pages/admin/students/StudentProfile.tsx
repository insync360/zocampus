import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, Award, MessageSquare, Pencil, Printer, Undo2, UserMinus } from 'lucide-react'
import { fullName, getStudent, getStudentTimeline, isNewStudent, routes, sectionLabel, TODAY_ISO, type Gender, type Student } from '@/mock'
import { useLiveData } from '@/store'
import { LoadGate } from '@/data/LoadGate'
import { useStudentProfileLoader } from '@/data/people/loaders'
import { combineLoaders } from '@/data/loader'
import { useChildAttendanceLoader } from '@/data/attendance/office-loaders'
import { useStudentResultsLoader } from '@/data/exams/results-loaders'
import { actionErrorMessage, usePeopleActions } from '@/data/people/actions'
import { useDataSource } from '@/data/source'
import { useCan } from '@/lib/permissions'
import { useStudentLifecycle } from '@/data/lifecycle/loaders'
import { feesToday } from '@/data/fees/counter-read'
import { certificateForLeaving, currentEnrolment, STATUS_LABEL, STATUS_VARIANT } from '@/data/lifecycle/read'
import { HostelBedLine } from '@/pages/admin/hostel/HostelBedLine'
import { Avatar, EmptyState, PageHeader, SidePanel, StatusPill, Tabs, TabsContent, TabsList, TabsTrigger, toast, useTabParam } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { MessagePanel } from './MessagePanel'
import { LifecycleCertificatesTab, LifecycleHistory } from './LifecycleHistory'
import { certificatePrintUrl, IssueCertificateDialog, ReinstatePanel, WithdrawPanel } from './LifecyclePanels'
import { AcademicsTab, AttendanceTab, GuardiansTab, OverviewTab } from './ProfileTabsA'
import { CertificatesTab, DocumentsTab, FeesTab, HealthTab, RemarksTab } from './ProfileTabsB'
import { Field, FEE_STATUS } from './studentsUi'
import { useYearWriteBlock } from '@/data/years/mode'

const TABS = [
  ['overview', 'Overview'],
  ['guardians', 'Guardians & siblings'],
  ['attendance', 'Attendance'],
  ['academics', 'Academics'],
  ['fees', 'Fees'],
  ['health', 'Health'],
  ['documents', 'Documents'],
  ['remarks', 'Remarks & incidents'],
  ['certificates', 'Certificates'],
] as const

const apaar = (id: string) => (id ? id.replace(/(\d{4})(?=\d)/g, '$1 ') : 'Not generated yet')

/** /admin/students/:id: the student's file, in tabs (?tab=). */
export default function StudentProfile() {
  const { id = '' } = useParams()
  const profile = useStudentProfileLoader(id)
  // Prompt 14: the student's days and leave requests from the API, once the profile has placed the student.
  const loader = combineLoaders(profile, useChildAttendanceLoader(id, profile.status === 'success'))
  // Prompt 26: the student's published results (not a gate: the Academics tab fills in when they arrive).
  useStudentResultsLoader(id, profile.status === 'success')
  return (
    <LoadGate loader={loader}>
      <StudentProfileScreen id={id} />
    </LoadGate>
  )
}

function StudentProfileScreen({ id }: { id: string }) {
  const editLock = useYearWriteBlock('setup')
  useLiveData()
  const navigate = useNavigate()
  const [tab, setTab] = useTabParam('overview')
  const [messageOpen, setMessageOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const student = getStudent(id)
  // Prompt 34 (API sessions): the student's status, history and transfer certificate. Not a gate: the pill, the
  // actions and the History section fill in when the history arrives. A dev-switcher session has none of it.
  const fromApi = useDataSource() === 'api'
  const lifecycle = useStudentLifecycle(id, Boolean(student))
  // A year that has not started takes only its setup (the API refuses a withdrawal, a reinstatement and a
  // certificate there): those actions aren't offered while it is in view. Printing an issued certificate still is.
  const lifecycleLock = useYearWriteBlock()
  const canEdit = useCan('students.edit')
  const canManage = useCan('students.lifecycle.manage') && !lifecycleLock.blocked
  const canIssue = useCan('students.certificates.issue') && !lifecycleLock.blocked
  const canViewCertificates = useCan('students.certificates.view')
  const [withdrawOpen, setWithdrawOpen] = useState(false)
  const [reinstateOpen, setReinstateOpen] = useState(false)
  const [issueOpen, setIssueOpen] = useState(false)

  if (!student) {
    return (
      <>
        <PageHeader title="Student not found" back={{ to: '/admin/students', label: 'Students' }} />
        <EmptyState
          module="stu"
          title="This student isn't on ZoCampus"
          description="The link may be wrong, or the record was removed. Find the student in the list."
          action={{ label: 'Back to students', onClick: () => navigate('/admin/students') }}
        />
      </>
    )
  }

  const fee = FEE_STATUS[student.feeStatus]
  // The history's status once it has answered (it is the freshest), else the one the student's record carries.
  const status = fromApi ? (lifecycle.data?.status ?? student.status) : undefined
  const left = status === 'withdrawn' || status === 'graduated'
  const certificate = fromApi && canViewCertificates ? certificateForLeaving(lifecycle.data) : null
  const facts: [string, string][] = [
    // A student who has left has no class this year.
    ['Class', student.sectionId ? sectionLabel(student.sectionId) : '—'],
    ['Roll', student.rollNo > 0 || !fromApi ? String(student.rollNo) : '—'],
    ['Admission no', student.admissionNo],
    ['House', student.house],
    ['APAAR ID', apaar(student.apaarId)],
  ]

  return (
    <>
      <Link to="/admin/students" className="mb-3 inline-flex items-center gap-1 rounded-sm text-sm font-medium text-ink3 hover:text-ink">
        <ArrowLeft className="size-4" aria-hidden />
        Students
      </Link>

      <section aria-label="Student" className="mb-6 flex flex-wrap items-center gap-5 rounded-card bg-stu-tint px-6 py-5 ring-1 ring-stu/20 ring-inset">
        <Avatar name={fullName(student)} size="xl" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-ink">{fullName(student)}</h1>
            {isNewStudent(student.id) && <StatusPill variant="good">New</StatusPill>}
            {status && <StatusPill variant={STATUS_VARIANT[status]}>{STATUS_LABEL[status]}</StatusPill>}
            {student.feeKnown !== false && <StatusPill variant={fee.variant}>Fees {fee.label.toLowerCase()}</StatusPill>}
          </div>
          <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm">
            {facts.map(([k, v]) => (
              <div key={k} className="flex gap-1.5">
                <dt className="text-ink3">{k}</dt>
                <dd className="font-semibold text-ink tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
          {fromApi && <HostelBedLine studentId={student.id} />}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" className="bg-paper" onClick={() => setMessageOpen(true)}>
            <MessageSquare />
            Message parent
          </Button>
          {!fromApi && (
            <Button variant="outline" className="bg-paper" onClick={() => setTab('certificates')}>
              <Award />
              Generate certificate
            </Button>
          )}
          {fromApi && status === 'active' && canManage && (
            <Button variant="outline" className="bg-paper" onClick={() => setWithdrawOpen(true)}>
              <UserMinus />
              Withdraw student
            </Button>
          )}
          {fromApi && left && certificate && (
            <Button variant="outline" className="bg-paper" onClick={() => navigate(certificatePrintUrl(certificate.id))}>
              <Printer />
              Print transfer certificate ({certificate.certificateNo})
            </Button>
          )}
          {fromApi && left && !certificate && canIssue && lifecycle.data && (
            <Button variant="outline" className="bg-paper" onClick={() => setIssueOpen(true)}>
              <Award />
              Issue transfer certificate
            </Button>
          )}
          {fromApi && left && canManage && (
            <Button variant="outline" className="bg-paper" onClick={() => setReinstateOpen(true)}>
              <Undo2 />
              Reinstate student
            </Button>
          )}
          <Button disabled={editLock.blocked || !canEdit} title={editLock.reason || (canEdit ? undefined : 'Your role can view students, not change them')} onClick={() => setEditOpen(true)}>
            <Pencil />
            Edit
          </Button>
        </div>
      </section>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="overflow-x-auto">
          {TABS.map(([value, label]) => (
            <TabsTrigger key={value} value={value} count={value === 'remarks' ? getStudentTimeline(student.id).length : undefined}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="overview">
          <OverviewTab student={student} onOpenTab={setTab} />
          {fromApi && <LifecycleHistory view={lifecycle} />}
        </TabsContent>
        <TabsContent value="guardians">
          <GuardiansTab student={student} />
        </TabsContent>
        <TabsContent value="attendance">
          <AttendanceTab student={student} />
        </TabsContent>
        <TabsContent value="academics">
          <AcademicsTab student={student} />
        </TabsContent>
        <TabsContent value="fees">
          <FeesTab student={student} />
        </TabsContent>
        <TabsContent value="health">
          <HealthTab student={student} />
        </TabsContent>
        <TabsContent value="documents">
          <DocumentsTab student={student} />
        </TabsContent>
        <TabsContent value="remarks">
          <RemarksTab student={student} />
        </TabsContent>
        <TabsContent value="certificates">
          {fromApi ? (
            <LifecycleCertificatesTab
              view={lifecycle}
              status={status ?? 'active'}
              canView={canViewCertificates}
              canIssue={canIssue}
              canManage={canManage}
              onIssue={() => setIssueOpen(true)}
              onWithdraw={() => setWithdrawOpen(true)}
            />
          ) : (
            <CertificatesTab student={student} />
          )}
        </TabsContent>
      </Tabs>

      <MessagePanel open={messageOpen} onOpenChange={setMessageOpen} students={[student]} />
      <EditStudentPanel open={editOpen} onOpenChange={setEditOpen} student={student} />
      {fromApi && (
        <>
          <WithdrawPanel open={withdrawOpen} onOpenChange={setWithdrawOpen} student={student} enrolledOn={currentEnrolment(lifecycle.data, feesToday())?.startsOn ?? null} canIssue={canIssue} />
          <ReinstatePanel open={reinstateOpen} onOpenChange={setReinstateOpen} student={student} />
          <IssueCertificateDialog open={issueOpen} onOpenChange={setIssueOpen} student={student} />
        </>
      )}
    </>
  )
}

const HOUSES = ['Ganga', 'Yamuna', 'Kaveri', 'Godavari']

function EditStudentPanel({ open, onOpenChange, student }: { open: boolean; onOpenChange: (open: boolean) => void; student: Student }) {
  const { updateStudent } = usePeopleActions()
  const [saving, setSaving] = useState(false)
  const [form, setForm] = useState(student)
  const [submitted, setSubmitted] = useState(false)
  useEffect(() => {
    if (open) {
      setForm(student)
      setSubmitted(false)
    }
    // Reset when the panel opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const set = <K extends keyof Student>(key: K, value: Student[K]) => setForm((f) => ({ ...f, [key]: value }))
  const route = routes.find((r) => r.id === form.routeId)
  const errors = {
    firstName: form.firstName.trim() ? '' : 'Enter the first name.',
    lastName: form.lastName.trim() ? '' : 'Enter the last name.',
    // A student who has left has no class, and so no roll number, this year.
    rollNo: form.rollNo > 0 || !student.sectionId ? '' : 'Enter a roll number.',
    apaarId: !form.apaarId || form.apaarId.replace(/\D/g, '').length === 12 ? '' : 'APAAR ID has 12 digits.',
    stopName: form.routeId && !form.stopName ? 'Choose the pickup stop.' : '',
  }
  const e = (k: keyof typeof errors) => (submitted ? errors[k] : '')

  async function save() {
    setSubmitted(true)
    if (Object.values(errors).some(Boolean) || saving) return
    setSaving(true)
    try {
      await updateStudent(student.id, {
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        dob: form.dob,
        gender: form.gender,
        house: form.house,
        rollNo: form.rollNo,
        apaarId: form.apaarId.replace(/\D/g, ''),
        routeId: form.routeId,
        stopName: form.routeId ? form.stopName : undefined,
      })
    } catch (error) {
      toast.error('Student details not saved', { description: actionErrorMessage(error) })
      return
    } finally {
      setSaving(false)
    }
    onOpenChange(false)
    toast.success('Student details saved', { description: `${form.firstName.trim()} ${form.lastName.trim()}` })
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Edit student"
      description={`${fullName(student)} · ${student.admissionNo}`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save} disabled={saving}>
            Save changes
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-4">
        <Field label="First name" htmlFor="edit-first" error={e('firstName')}>
          <Input id="edit-first" value={form.firstName} onChange={(ev) => set('firstName', ev.target.value)} />
        </Field>
        <Field label="Last name" htmlFor="edit-last" error={e('lastName')}>
          <Input id="edit-last" value={form.lastName} onChange={(ev) => set('lastName', ev.target.value)} />
        </Field>
        <Field label="Date of birth" htmlFor="edit-dob">
          <Input id="edit-dob" type="date" max={TODAY_ISO} value={form.dob} onChange={(ev) => ev.target.value && set('dob', ev.target.value)} />
        </Field>
        <Field label="Gender" htmlFor="edit-gender">
          <Select value={form.gender} onValueChange={(v) => set('gender', v as Gender)}>
            <SelectTrigger id="edit-gender" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="M">Boy</SelectItem>
              <SelectItem value="F">Girl</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field label="House" htmlFor="edit-house">
          <Select value={form.house} onValueChange={(v) => set('house', v)}>
            <SelectTrigger id="edit-house" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {HOUSES.map((h) => (
                <SelectItem key={h} value={h}>
                  {h}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Roll number" htmlFor="edit-roll" error={e('rollNo')}>
          <Input id="edit-roll" inputMode="numeric" value={form.rollNo || ''} onChange={(ev) => set('rollNo', Number(ev.target.value.replace(/\D/g, '')) || 0)} />
        </Field>
        <Field label="APAAR ID" htmlFor="edit-apaar" error={e('apaarId')} className="col-span-2">
          <Input id="edit-apaar" inputMode="numeric" value={form.apaarId} onChange={(ev) => set('apaarId', ev.target.value)} />
        </Field>
        <Field label="Transport" htmlFor="edit-route">
          <Select value={form.routeId ?? 'none'} onValueChange={(v) => setForm((f) => ({ ...f, routeId: v === 'none' ? undefined : v, stopName: undefined }))}>
            <SelectTrigger id="edit-route" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">No school transport</SelectItem>
              {routes.map((r) => (
                <SelectItem key={r.id} value={r.id}>
                  {r.name} · {r.area}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {route && (
          <Field label="Pickup stop" htmlFor="edit-stop" error={e('stopName')}>
            <Select value={form.stopName ?? ''} onValueChange={(v) => set('stopName', v)}>
              <SelectTrigger id="edit-stop" className="w-full">
                <SelectValue placeholder="Choose a stop" />
              </SelectTrigger>
              <SelectContent>
                {route.stops.map((s) => (
                  <SelectItem key={s.name} value={s.name}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
        <p className="col-span-2 rounded-control bg-paper2 px-3 py-2.5 text-sm text-ink2">Changing the route doesn't change this year's transport fee. Adjust it in Fees.</p>
      </div>
    </SidePanel>
  )
}
