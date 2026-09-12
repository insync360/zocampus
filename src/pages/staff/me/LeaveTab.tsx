import { useState, type ReactNode } from 'react'
import { CalendarPlus } from 'lucide-react'
import { formatDate, parseISODate } from '@/lib/format'
import { useT } from '@/i18n'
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

/** Leave type names by code; the codes (CL, SL, EL) stay as they are in every language. */
const LEAVE_NAME = { CL: 'leaveType.CL', SL: 'leaveType.SL', EL: 'leaveType.EL' } as const satisfies Record<LeaveType, string>

/** Balance tiles, "Apply leave" and the requests table. New requests go to the principal (pending). */
export function LeaveTab({ staffId }: { staffId: string }) {
  const t = useT('me')
  const c = useT('common')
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
    { id: 'type', header: t('col.type'), width: '80px', sortable: true, accessor: (r) => r.type, cell: (r) => <span className="font-semibold text-ink">{r.type}</span> },
    { id: 'dates', header: t('leave.col.dates'), sortable: true, accessor: (r) => r.from, cell: (r) => <span className="whitespace-nowrap text-ink">{dateRange(r.from, r.to)}</span> },
    { id: 'days', header: t('leave.col.days'), width: '100px', cell: (r) => <span className="whitespace-nowrap text-ink2">{daysText(leaveDays(r))}</span> },
    {
      id: 'reason',
      header: c('reason'),
      cell: (r) => (
        <span className="block max-w-[320px] truncate text-ink2" title={r.reason}>
          {r.reason}
        </span>
      ),
    },
    {
      id: 'applied',
      header: t('leave.col.applied'),
      width: '140px',
      sortable: true,
      accessor: (r) => r.appliedOn,
      cell: (r) => <span className="whitespace-nowrap text-ink2">{formatDate(parseISODate(r.appliedOn))}</span>,
    },
    {
      id: 'status',
      header: t('col.status'),
      width: '130px',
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
      <div className="grid items-end gap-3 sm:grid-cols-[repeat(3,minmax(0,1fr))_auto]">
        {balance.map((b) => {
          const pending = pendingDays(b.type)
          return (
            <StatTileLight
              key={b.type}
              module="hr"
              icon={false}
              label={t('leave.tile', { name: t(LEAVE_NAME[b.type]), type: b.type })}
              value={`${b.left}/${b.total}`}
              sub={pending ? t('leave.waiting', { days: daysText(pending) }) : t('leave.daysLeft')}
            />
          )
        })}
        <Button onClick={openPanel}>
          <CalendarPlus />
          {t('leave.apply')}
        </Button>
      </div>

      <DataTable
        label={t('leave.tableLabel')}
        data={requests}
        columns={columns}
        getRowId={(r) => r.id}
        controls={false}
        toolbar={<p className="pt-2 text-sm text-ink3">{t('leave.toolbar', { count: requests.length })}</p>}
        emptyState={
          <EmptyState compact module="hr" title={t('leave.empty.title')} description={t('leave.empty.desc')} action={{ label: t('leave.apply'), onClick: openPanel }} />
        }
      />

      <StaffLeavePanel key={run} open={open} onOpenChange={setOpen} staffId={staffId} balance={balance} />
    </div>
  )
}

function StaffLeavePanel({ open, onOpenChange, staffId, balance }: { open: boolean; onOpenChange: (o: boolean) => void; staffId: string; balance: Balance }) {
  const t = useT('me')
  const c = useT('common')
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
  const dateError = !from || !end
    ? t('leave.err.dates')
    : from < TODAY_ISO
      ? t('leave.err.past')
      : end < from
        ? t('leave.err.order')
        : days === 0
          ? t('leave.err.working')
          : days > left
            ? t('leave.err.balance', { left, type })
            : undefined
  const reasonError = tried && !reason.trim() ? t('leave.err.reason') : undefined

  function submit() {
    setTried(true)
    if (dateError || !reason.trim()) return
    addLeaveRequest({ staffId, type, from, to: end, reason: reason.trim(), ...(halfDay ? { halfDay: true } : {}) })
    onOpenChange(false)
    toast.success(t('leave.toast'), { description: t('leave.toastDesc', { type, range: dateRange(from, end), days: daysText(days) }) })
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title={t('leave.apply')}
      description={t('leave.panelDesc')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {c('cancel')}
          </Button>
          <Button onClick={submit}>{t('leave.apply')}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Field label={t('leave.type')} htmlFor="leave-type">
          <Select value={type} onValueChange={(v) => setType(v as LeaveType)}>
            <SelectTrigger id="leave-type" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {balance.map((b) => (
                <SelectItem key={b.type} value={b.type}>
                  {t('leave.option', { name: t(LEAVE_NAME[b.type]), type: b.type, left: b.left })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>

        <div className="flex items-center justify-between gap-4 rounded-card border border-line p-4">
          <div>
            <Label htmlFor="leave-half" className="text-ink">
              {c('att.halfDay')}
            </Label>
            <p className="mt-1 text-xs text-ink3">{t('leave.halfNote')}</p>
          </div>
          <Switch id="leave-half" checked={halfDay} onCheckedChange={setHalfDay} />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label={t('leave.from')} htmlFor="leave-from">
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
          <Field label={t('leave.to')} htmlFor="leave-to">
            <Input id="leave-to" type="date" min={from || TODAY_ISO} value={end} disabled={halfDay} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
        {dateError ? (
          <p className="-mt-3 text-xs font-medium text-bad" id="leave-date-error">
            {dateError}
          </p>
        ) : (
          <p className="-mt-3 text-xs text-ink3">{t('leave.summary', { days: daysText(days), range: dateRange(from, end), left: left - days, type })}</p>
        )}

        <Field label={c('reason')} htmlFor="leave-reason" error={reasonError}>
          <Textarea
            id="leave-reason"
            rows={4}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={t('leave.placeholder')}
            aria-invalid={Boolean(reasonError)}
          />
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
