import { useState, type ReactNode } from 'react'
import { CalendarPlus } from 'lucide-react'
import { cancelLeaveProblem } from '@shared/hr'
import { formatDate, parseISODate } from '@/lib/format'
import { useT } from '@/i18n'
import { newIdempotencyKey } from '@/lib/api'
import { getLeaveBalance, getLeaveTypeOptions, getStaffLeaveRequests, hrToday, type LeaveRequest, type LeaveType } from '@/mock'
import { addDays } from '@/mock/data/util'
import { useHrActions } from '@/data/hr/actions'
import { ConfirmDialog, DataTable, EmptyState, SidePanel, StatTileLight, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { dateRange, daysText, hrErrorMessage, leaveDays, REQUEST_STATUS } from './leave'
import { useYearWriteBlock } from '@/data/years/mode'
import { YearLockHint } from '@/components/app'

type TypeOption = ReturnType<typeof getLeaveTypeOptions>[number]

/** Leave type names by code; the codes (CL, SL, EL, LOP) stay as they are in every language. */
const LEAVE_NAME = { CL: 'leaveType.CL', SL: 'leaveType.SL', EL: 'leaveType.EL', LOP: 'leaveType.LOP' } as const satisfies Record<LeaveType, string>

/**
 * The "Apply leave" flow: the panel (to render) and the function that opens it fresh. One flow for the Leave tab and the
 * non-teaching staff's Today, so both apply the same way.
 */
export function useApplyLeave(staffId: string) {
  const t = useT('me')
  const options = getLeaveTypeOptions(staffId)
  const requests = getStaffLeaveRequests(staffId)
  const today = hrToday()
  const [open, setOpen] = useState(false)
  const [run, setRun] = useState(0)
  const openPanel = () => {
    setRun((n) => n + 1)
    setOpen(true)
  }
  const pendingDays = (type: LeaveType) => requests.filter((r) => r.type === type && r.status === 'pending').reduce((d, r) => d + leaveDays(r), 0)
  /** A code the app names is written in the reader's language; a school's own type keeps the name the school gave it. */
  const typeName = (type: LeaveType, fallback: string) => (LEAVE_NAME[type] ? t(LEAVE_NAME[type]) : fallback)
  const panel = <StaffLeavePanel key={run} open={open} onOpenChange={setOpen} staffId={staffId} options={options} today={today} waiting={pendingDays} typeName={typeName} />
  return { openPanel, panel, pendingDays, typeName }
}

/** Balance tiles, "Apply leave" and the requests table. New requests go to the principal (pending). */
export function LeaveTab({ staffId }: { staffId: string }) {
  const yearLock = useYearWriteBlock()
  const t = useT('me')
  const c = useT('common')
  const { cancelLeaveRequest } = useHrActions()
  const balance = getLeaveBalance(staffId)
  const requests = getStaffLeaveRequests(staffId)
  const today = hrToday()
  const { openPanel, panel, pendingDays, typeName } = useApplyLeave(staffId)
  const [cancelling, setCancelling] = useState<LeaveRequest | null>(null)
  const [busy, setBusy] = useState(false)
  // The applicant withdraws a pending request, or an approved one that hasn't started (shared/hr.ts).
  const canCancel = (r: LeaveRequest) => cancelLeaveProblem({ status: r.status, from: r.from, staffId }, { staffId, mayDecide: false }, today) === null

  async function cancel(r: LeaveRequest) {
    setBusy(true)
    try {
      await cancelLeaveRequest(r.id)
      toast.success(t('leave.cancelled'), { description: `${r.type} · ${dateRange(r.from, r.to)}` })
    } catch (error) {
      toast.error(t('leave.cancelFailed'), { description: hrErrorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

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
    {
      id: 'actions',
      header: t('leave.col.actions'),
      width: '100px',
      align: 'right',
      hideable: false,
      cell: (r) =>
        canCancel(r) ? (
          <Button size="sm" variant="ghost" disabled={busy || yearLock.blocked} aria-label={t('leave.cancel.aria', { type: r.type, range: dateRange(r.from, r.to) })} onClick={() => setCancelling(r)}>
            {t('leave.cancel')}
          </Button>
        ) : null,
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <div className="grid items-end gap-3 sm:grid-cols-[repeat(3,minmax(0,1fr))_auto]">
        {balance.slice(0, 3).map((b) => {
          const pending = pendingDays(b.type)
          return (
            <StatTileLight
              key={b.type}
              module="hr"
              icon={false}
              label={t('leave.tile', { name: typeName(b.type, b.name), type: b.type })}
              value={b.known ? `${b.left}/${b.total}` : '—'}
              sub={pending ? t('leave.waiting', { days: daysText(pending) }) : t('leave.daysLeft')}
            />
          )
        })}
        <YearLockHint lock={yearLock} />
        <Button onClick={openPanel} disabled={yearLock.blocked}>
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

      {panel}
      <ConfirmDialog
        open={Boolean(cancelling)}
        onOpenChange={(o) => !o && setCancelling(null)}
        title={t('leave.cancel.title')}
        description={cancelling ? t('leave.cancel.desc', { type: cancelling.type, range: dateRange(cancelling.from, cancelling.to), days: daysText(leaveDays(cancelling)) }) : undefined}
        confirmLabel={t('leave.cancel.confirm')}
        cancelLabel={t('leave.cancel.keep')}
        tone="destructive"
        onConfirm={() => {
          if (cancelling) void cancel(cancelling)
        }}
      />
    </div>
  )
}

interface PanelProps {
  open: boolean
  onOpenChange: (o: boolean) => void
  staffId: string
  options: TypeOption[]
  today: string
  /** Days of a type already waiting for approval: they are held, so a new request can't take them too. */
  waiting: (type: LeaveType) => number
  typeName: (type: LeaveType, fallback: string) => string
}

function StaffLeavePanel({ open, onOpenChange, staffId, options, today, waiting, typeName }: PanelProps) {
  const panelLock = useYearWriteBlock()
  const t = useT('me')
  const c = useT('common')
  const { addLeaveRequest } = useHrActions()
  const tomorrow = addDays(today, 1)
  const [type, setType] = useState<LeaveType>(options[0]?.type ?? 'CL')
  const [from, setFrom] = useState(tomorrow)
  const [to, setTo] = useState(tomorrow)
  const [halfDay, setHalfDay] = useState(false)
  const [reason, setReason] = useState('')
  const [tried, setTried] = useState(false)
  const [saving, setSaving] = useState(false)
  // One key per opening of the form: a resend of the same request is made once.
  const [key] = useState(newIdempotencyKey)

  const end = halfDay ? from : to
  const days = from && end && end >= from ? leaveDays({ from, to: end, halfDay }) : 0
  const chosen = options.find((b) => b.type === type)
  // Leave without pay has no balance (null); every other type has what is left, less what is already asked for.
  const left = chosen?.left == null ? null : chosen.left - waiting(type)
  const dateError = !from || !end
    ? t('leave.err.dates')
    : from < today
      ? t('leave.err.past')
      : end < from
        ? t('leave.err.order')
        : days === 0
          ? t('leave.err.working')
          : left !== null && days > left
            ? t('leave.err.balance', { left: Math.max(0, left), type })
            : undefined
  const reasonError = tried && !reason.trim() ? t('leave.err.reason') : undefined

  async function submit() {
    setTried(true)
    if (dateError || !reason.trim() || saving) return
    setSaving(true)
    try {
      const created = await addLeaveRequest({ staffId, type, from, to: end, reason: reason.trim(), ...(halfDay ? { halfDay: true } : {}), key })
      onOpenChange(false)
      toast.success(t('leave.toast'), { description: t('leave.toastDesc', { type, range: dateRange(from, end), days: daysText(leaveDays(created)) }) })
    } catch (error) {
      // The server's refusal (an overlapping request, not enough balance) in its own words; the panel stays open.
      toast.error(t('leave.failed'), { description: hrErrorMessage(error) })
    } finally {
      setSaving(false)
    }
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
          <Button onClick={() => void submit()} disabled={saving || panelLock.blocked}>
            {t('leave.apply')}
          </Button>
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
              {options.map((b) => (
                <SelectItem key={b.type} value={b.type}>
                  {b.left === null
                    ? t('leave.optionUnpaid', { name: typeName(b.type, b.name), type: b.type })
                    : t('leave.option', { name: typeName(b.type, b.name), type: b.type, left: b.left })}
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
              min={today}
              value={from}
              onChange={(e) => {
                setFrom(e.target.value)
                if (to < e.target.value) setTo(e.target.value)
              }}
            />
          </Field>
          <Field label={t('leave.to')} htmlFor="leave-to">
            <Input id="leave-to" type="date" min={from || today} value={end} disabled={halfDay} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
        {dateError ? (
          <p className="-mt-3 text-xs font-medium text-bad" id="leave-date-error">
            {dateError}
          </p>
        ) : (
          <p className="-mt-3 text-xs text-ink3">
            {left === null
              ? t('leave.summaryUnpaid', { days: daysText(days), range: dateRange(from, end) })
              : t('leave.summary', { days: daysText(days), range: dateRange(from, end), left: left - days, type })}
          </p>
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
