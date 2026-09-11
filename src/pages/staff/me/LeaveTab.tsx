import { useState, type ReactNode } from 'react'
import { CalendarPlus } from 'lucide-react'
import { formatDate, parseISODate } from '@/lib/format'
import { getLeaveBalance, getStaffLeaveRequests, TODAY_ISO, TOMORROW_ISO, type LeaveRequest, type LeaveType } from '@/mock'
import { useDataStore } from '@/store'
import { DataTable, EmptyState, SidePanel, StatTileLight, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { dateRange, daysText, leaveDays, REQUEST_STATUS } from './leave'

type Balance = ReturnType<typeof getLeaveBalance>

/** Balance tiles, "Apply leave" and the requests table. New requests go to the principal (pending). */
export function LeaveTab({ staffId }: { staffId: string }) {
  const balance = getLeaveBalance(staffId)
  const requests = getStaffLeaveRequests(staffId)
  const [open, setOpen] = useState(false)
  const [run, setRun] = useState(0)
  const openPanel = () => {
    setRun((n) => n + 1)
    setOpen(true)
  }
  const pendingDays = (type: LeaveType) => requests.filter((r) => r.type === type && r.status === 'pending').reduce((d, r) => d + leaveDays(r), 0)

  const columns: Column<LeaveRequest>[] = [
    { id: 'type', header: 'Type', width: '80px', sortable: true, accessor: (r) => r.type, cell: (r) => <span className="font-semibold text-ink">{r.type}</span> },
    { id: 'dates', header: 'Dates', sortable: true, accessor: (r) => r.from, cell: (r) => <span className="whitespace-nowrap text-ink">{dateRange(r.from, r.to)}</span> },
    { id: 'days', header: 'Days', width: '100px', cell: (r) => <span className="whitespace-nowrap text-ink2">{daysText(leaveDays(r))}</span> },
    {
      id: 'reason',
      header: 'Reason',
      cell: (r) => (
        <span className="block max-w-[320px] truncate text-ink2" title={r.reason}>
          {r.reason}
        </span>
      ),
    },
    {
      id: 'applied',
      header: 'Applied on',
      width: '130px',
      sortable: true,
      accessor: (r) => r.appliedOn,
      cell: (r) => <span className="whitespace-nowrap text-ink2">{formatDate(parseISODate(r.appliedOn))}</span>,
    },
    {
      id: 'status',
      header: 'Status',
      width: '120px',
      sortable: true,
      accessor: (r) => r.status,
      cell: (r) => (
        <StatusPill size="sm" variant={REQUEST_STATUS[r.status].variant}>
          {REQUEST_STATUS[r.status].label}
        </StatusPill>
      ),
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-[repeat(3,minmax(0,1fr))_auto] items-end gap-3">
        {balance.map((b) => {
          const pending = pendingDays(b.type)
          return (
            <StatTileLight
              key={b.type}
              module="hr"
              icon={false}
              label={`${b.name} (${b.type})`}
              value={`${b.left}/${b.total}`}
              sub={pending ? `${daysText(pending)} waiting for approval` : 'Days left this year'}
            />
          )
        })}
        <Button onClick={openPanel}>
          <CalendarPlus />
          Apply leave
        </Button>
      </div>

      <DataTable
        label="My leave requests"
        data={requests}
        columns={columns}
        getRowId={(r) => r.id}
        controls={false}
        toolbar={<p className="pt-2 text-sm text-ink3">{requests.length} requests · newest first · the principal approves leave</p>}
        emptyState={<EmptyState compact module="hr" title="No leave requests yet" description="Apply for leave and it goes to the principal for approval." action={{ label: 'Apply leave', onClick: openPanel }} />}
      />

      <StaffLeavePanel key={run} open={open} onOpenChange={setOpen} staffId={staffId} balance={balance} />
    </div>
  )
}

function StaffLeavePanel({ open, onOpenChange, staffId, balance }: { open: boolean; onOpenChange: (o: boolean) => void; staffId: string; balance: Balance }) {
  const addLeaveRequest = useDataStore((s) => s.addLeaveRequest)
  const [type, setType] = useState<LeaveType>('CL')
  const [from, setFrom] = useState(TOMORROW_ISO)
  const [to, setTo] = useState(TOMORROW_ISO)
  const [halfDay, setHalfDay] = useState(false)
  const [reason, setReason] = useState('')
  const [tried, setTried] = useState(false)

  const end = halfDay ? from : to
  const days = from && end ? leaveDays({ from, to: end, halfDay }) : 0
  const left = balance.find((b) => b.type === type)?.left ?? 0
  const dateError = !from || !end ? 'Pick the dates.' : from < TODAY_ISO ? "Leave can't start in the past." : end < from ? 'The end date is before the start date.' : days === 0 ? 'Pick at least one working day.' : days > left ? `Only ${left} ${type} days left.` : undefined
  const reasonError = tried && !reason.trim() ? 'Add a reason for the principal.' : undefined

  function submit() {
    setTried(true)
    if (dateError || !reason.trim()) return
    addLeaveRequest({ staffId, type, from, to: end, reason: reason.trim(), ...(halfDay ? { halfDay: true } : {}) })
    onOpenChange(false)
    toast.success('Leave applied', { description: `${type} · ${dateRange(from, end)} · ${daysText(days)} · sent to the principal for approval` })
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Apply leave"
      description="The principal approves it. You'll see the status here."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit}>Apply leave</Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Field label="Leave type" htmlFor="leave-type">
          <Select value={type} onValueChange={(v) => setType(v as LeaveType)}>
            <SelectTrigger id="leave-type" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {balance.map((b) => (
                <SelectItem key={b.type} value={b.type}>
                  {b.name} ({b.type}) · {b.left} left
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>

        <div className="flex items-center justify-between gap-4 rounded-card border border-line p-4">
          <div>
            <Label htmlFor="leave-half" className="text-ink">
              Half day
            </Label>
            <p className="mt-1 text-xs text-ink3">Counts as 0.5 day. The leave is on the start date only.</p>
          </div>
          <Switch id="leave-half" checked={halfDay} onCheckedChange={setHalfDay} />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label="From" htmlFor="leave-from">
            <Input
              id="leave-from"
              type="date"
              min={TODAY_ISO}
              value={from}
              onChange={(e) => {
                setFrom(e.target.value)
                if (to < e.target.value) setTo(e.target.value)
              }}
            />
          </Field>
          <Field label="To" htmlFor="leave-to">
            <Input id="leave-to" type="date" min={from || TODAY_ISO} value={end} disabled={halfDay} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
        {dateError ? (
          <p className="-mt-3 text-xs font-medium text-bad" id="leave-date-error">
            {dateError}
          </p>
        ) : (
          <p className="-mt-3 text-xs text-ink3">
            {daysText(days)} · {dateRange(from, end)} · {left - days} {type} left after this
          </p>
        )}

        <Field label="Reason" htmlFor="leave-reason" error={reasonError}>
          <Textarea id="leave-reason" rows={4} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Family function in Mysuru" aria-invalid={Boolean(reasonError)} />
        </Field>
      </div>
    </SidePanel>
  )
}

function Field({ label, htmlFor, error, children }: { label: string; htmlFor: string; error?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={htmlFor} className="text-ink">
        {label}
      </Label>
      {children}
      {error && <p className="text-xs font-medium text-bad">{error}</p>}
    </div>
  )
}
