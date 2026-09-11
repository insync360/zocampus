import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Check, DoorOpen, LogOut, Plus, X } from 'lucide-react'
import type { StatusKey } from '@/lib/design'
import { formatTime } from '@/lib/format'
import { classTeacherOf, fullName, getEarlyExits, getPickupPersons, getStudent, NOW_TIME, sectionLabel, type EarlyExitPass } from '@/mock'
import { useDataStore, useSession } from '@/store'
import { DataTable, EmptyState, SidePanel, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { StudentPicker } from '../transport/StudentPicker'

const STATUS: Record<EarlyExitPass['status'], { variant: StatusKey; label: string }> = {
  requested: { variant: 'warn', label: 'Waiting for class teacher' },
  approved: { variant: 'good', label: 'Pass issued' },
  exited: { variant: 'neutral', label: 'Left school' },
  rejected: { variant: 'bad', label: 'Rejected' },
}

/** Early-exit passes: request → the class teacher approves → a pass with a pickup time → marked as left at the gate. */
export function EarlyExitTab() {
  const navigate = useNavigate()
  const user = useSession((s) => s.currentUser)
  const setEarlyExitStatus = useDataStore((s) => s.setEarlyExitStatus)
  const [requesting, setRequesting] = useState(false)
  const passes = getEarlyExits()

  const teacherName = (p: EarlyExitPass) => classTeacherOf(p.studentId)?.name ?? 'the class teacher'

  const columns: Column<EarlyExitPass>[] = [
    {
      id: 'student',
      header: 'Student',
      accessor: (p) => p.studentId,
      hideable: false,
      cell: (p) => {
        const s = getStudent(p.studentId)
        return s ? (
          <button type="button" onClick={() => navigate(`/admin/students/${s.id}`)} className="cursor-pointer rounded-sm text-left hover:underline">
            <span className="block font-semibold text-ink">{fullName(s)}</span>
            <span className="block text-xs text-ink3">{sectionLabel(s.sectionId)}</span>
          </button>
        ) : (
          p.studentId
        )
      },
    },
    {
      id: 'pickup',
      header: 'Collected by',
      cell: (p) => {
        const person = getPickupPersons(p.studentId).find((x) => x.id === p.pickupPersonId)
        return (
          <span>
            <span className="block text-ink">{p.pickupName}</span>
            <span className="block text-xs text-ink3">{person?.relation ?? ''}</span>
          </span>
        )
      },
    },
    { id: 'reason', header: 'Reason', cell: (p) => <span className="text-ink2">{p.reason}</span> },
    { id: 'time', header: 'Pickup', accessor: (p) => p.pickupTime, sortable: true, cell: (p) => <span className="whitespace-nowrap tabular-nums">{formatTime(p.pickupTime)}</span> },
    {
      id: 'requested',
      header: 'Requested',
      accessor: (p) => p.requestedAt,
      cell: (p) => (
        <span className="text-xs text-ink2">
          {formatTime(p.requestedAt)} · {p.requestedBy}
        </span>
      ),
    },
    {
      id: 'status',
      header: 'Status',
      accessor: (p) => STATUS[p.status].label,
      cell: (p) => (
        <span className="flex flex-col items-start gap-0.5">
          <StatusPill variant={STATUS[p.status].variant} size="sm">
            {STATUS[p.status].label}
          </StatusPill>
          <span className="text-xs text-ink3">
            {p.status === 'requested' && `${teacherName(p)} to approve`}
            {p.status === 'approved' && `${p.passNo} · approved ${p.approvedAt ? formatTime(p.approvedAt) : ''}`}
            {p.status === 'exited' && `${p.passNo} · left ${p.exitedAt ? formatTime(p.exitedAt) : ''}`}
          </span>
        </span>
      ),
    },
    {
      id: 'actions',
      header: '',
      align: 'right',
      hideable: false,
      cell: (p) =>
        p.status === 'requested' ? (
          <span className="inline-flex gap-1.5">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setEarlyExitStatus(p.id, 'rejected', classTeacherOf(p.studentId)?.id ?? user?.id ?? '')
                toast.info('Early exit rejected', { description: `${fullName(getStudent(p.studentId)!)} stays in school` })
              }}
            >
              <X />
              Reject
            </Button>
            <Button
              size="sm"
              title={`Record ${teacherName(p)}'s approval`}
              onClick={() => {
                const pass = setEarlyExitStatus(p.id, 'approved', classTeacherOf(p.studentId)?.id ?? user?.id ?? '')
                toast.success('Pass approved', { description: `${pass?.passNo} · ${p.pickupName} at ${formatTime(p.pickupTime)} · approved by ${teacherName(p)}` })
              }}
            >
              <Check />
              Approve
            </Button>
          </span>
        ) : p.status === 'approved' ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setEarlyExitStatus(p.id, 'exited', user?.id ?? '')
              toast.success('Marked as left school', { description: `${fullName(getStudent(p.studentId)!)} with ${p.pickupName} at ${formatTime(NOW_TIME)}` })
            }}
          >
            <LogOut />
            Mark left
          </Button>
        ) : null,
    },
  ]

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-ink3">The class teacher approves each request; the guard checks the pass and the pickup person before the child leaves.</p>
        <Button onClick={() => setRequesting(true)}>
          <Plus />
          New early exit
        </Button>
      </div>
      <DataTable
        label="Early-exit passes"
        data={passes}
        columns={columns}
        getRowId={(p) => p.id}
        pagination={false}
        controls={false}
        emptyState={<EmptyState compact module="ops" title="No early exits today" description="Record a request when a parent asks to take a child home early." action={{ label: 'New early exit', onClick: () => setRequesting(true) }} />}
      />
      <RequestPanel open={requesting} onOpenChange={setRequesting} />
    </div>
  )
}

function RequestPanel({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const requestEarlyExit = useDataStore((s) => s.requestEarlyExit)
  const [studentId, setStudentId] = useState<string | undefined>()
  const [personId, setPersonId] = useState('')
  const [reason, setReason] = useState('')
  const [time, setTime] = useState('14:00')
  const [touched, setTouched] = useState(false)
  const people = studentId ? getPickupPersons(studentId) : []

  useEffect(() => {
    if (!open) return
    setStudentId(undefined)
    setPersonId('')
    setReason('')
    setTime('14:00')
    setTouched(false)
  }, [open])

  useEffect(() => setPersonId(people[0]?.id ?? ''), [studentId]) // eslint-disable-line react-hooks/exhaustive-deps

  const errors = {
    student: !studentId ? 'Choose the student.' : '',
    person: !personId ? 'Choose who collects them.' : '',
    reason: !reason.trim() ? 'Give a reason.' : '',
    time: !time || time < NOW_TIME ? `Pick a time after ${formatTime(NOW_TIME)}.` : '',
  }

  function save() {
    setTouched(true)
    if (Object.values(errors).some(Boolean) || !studentId) return
    const person = people.find((p) => p.id === personId)!
    requestEarlyExit({ studentId, pickupPersonId: person.id, pickupName: person.name, reason: reason.trim(), pickupTime: time, requestedBy: 'Front office' })
    toast.success('Early-exit request sent', { description: `Waiting for ${classTeacherOf(studentId)?.name ?? 'the class teacher'} to approve` })
    onOpenChange(false)
  }

  const error = (text: string) => touched && text && <p className="text-xs font-medium text-bad">{text}</p>

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="New early exit"
      description="Only people on the student's pickup list can collect them."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save}>
            <DoorOpen />
            Send for approval
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ex-student" className="text-ink2">
            Student
          </Label>
          <StudentPicker id="ex-student" value={studentId} onChange={setStudentId} />
          {error(errors.student)}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ex-person" className="text-ink2">
            Collected by
          </Label>
          <Select value={personId} onValueChange={setPersonId} disabled={!people.length}>
            <SelectTrigger id="ex-person" className="w-full bg-paper">
              <SelectValue placeholder="Choose a pickup person" />
            </SelectTrigger>
            <SelectContent>
              {people.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name} · {p.relation}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {error(errors.person)}
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_9rem] gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="ex-reason" className="text-ink2">
              Reason
            </Label>
            <Input id="ex-reason" value={reason} onChange={(e) => setReason(e.target.value.slice(0, 80))} placeholder="e.g. Doctor's appointment" />
            {error(errors.reason)}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="ex-time" className="text-ink2">
              Pickup time
            </Label>
            <Input id="ex-time" type="time" min={NOW_TIME} value={time} onChange={(e) => setTime(e.target.value)} />
            {error(errors.time)}
          </div>
        </div>
      </div>
    </SidePanel>
  )
}
