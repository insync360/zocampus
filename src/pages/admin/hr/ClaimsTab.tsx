import { useState } from 'react'
import { Check, FileText, X } from 'lucide-react'
import { formatDate, formatINR, formatMonthYear, parseISODate } from '@/lib/format'
import { getAllClaims, getPayrollRun, getStaff, TODAY_ISO, type ReimbursementClaim } from '@/mock'
import { useDataStore, useSession } from '@/store'
import { AttachmentPreview, DataTable, Dialog, EmptyState, FilterBar, MoneyText, StatTileLight, StatusPill, toast, type Column, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { CLAIM_STATUS, OPEN_MONTH } from './meta'

const day = (iso: string) => formatDate(parseISODate(iso))

/** Reimbursement claims from every staff member: approve or reject, then pay in the September payroll or separately. */
export function ClaimsTab() {
  const updateClaim = useDataStore((s) => s.updateClaim)
  const user = useSession((s) => s.currentUser)
  const [filters, setFilters] = useState<FilterValues>({})
  const [receipt, setReceipt] = useState<{ claim?: ReimbursementClaim; open: boolean }>({ open: false })
  const [rejecting, setRejecting] = useState<ReimbursementClaim | null>(null)
  const [reason, setReason] = useState('')

  const all = getAllClaims()
  const rows = all.filter((c) => (!filters.status || c.status === filters.status) && (!filters.type || c.type === filters.type))
  const payrollLocked = getPayrollRun(OPEN_MONTH)?.status === 'processed'
  const monthName = formatMonthYear(OPEN_MONTH).split(' ')[0]
  const sumOf = (list: ReimbursementClaim[]) => list.reduce((s, c) => s + c.amount, 0)
  const waiting = all.filter((c) => c.status === 'submitted')
  const toPay = all.filter((c) => c.status === 'approved')
  const paidThisMonth = all.filter((c) => c.status === 'paid' && (c.paidOn ?? c.submittedOn).startsWith(TODAY_ISO.slice(0, 7)))
  const who = (c: ReimbursementClaim) => getStaff(c.staffId)?.name ?? c.staffId

  const columns: Column<ReimbursementClaim>[] = [
    {
      id: 'staff',
      header: 'Staff',
      accessor: (c) => who(c),
      sortable: true,
      hideable: false,
      cell: (c) => (
        <span>
          <span className="block font-semibold text-ink">{who(c)}</span>
          <span className="block text-xs text-ink3">
            {c.id} · {getStaff(c.staffId)?.designation}
          </span>
        </span>
      ),
    },
    {
      id: 'type',
      header: 'Claim',
      accessor: (c) => c.type,
      cell: (c) => (
        <span className="block max-w-72">
          <span className="block font-medium text-ink">{c.type}</span>
          <span className="block text-xs text-ink3">{c.description}</span>
        </span>
      ),
    },
    { id: 'amount', header: 'Amount', align: 'right', accessor: (c) => c.amount, sortable: true, cell: (c) => <MoneyText amount={c.amount} /> },
    {
      id: 'receipt',
      header: 'Receipt',
      cell: (c) =>
        c.receiptName ? (
          <button
            type="button"
            onClick={() => setReceipt({ claim: c, open: true })}
            aria-label={`View receipt ${c.receiptName}`}
            className="flex cursor-pointer items-center gap-2 rounded-control border border-line bg-paper2 px-2 py-1 text-xs text-ink2 hover:bg-line/40"
          >
            <span className="flex size-7 items-center justify-center rounded bg-paper ring-1 ring-line" aria-hidden>
              <FileText className="size-4 text-ink3" />
            </span>
            <span className="max-w-28 truncate">{c.receiptName}</span>
          </button>
        ) : (
          <span className="text-xs text-ink3">No receipt</span>
        ),
    },
    { id: 'date', header: 'Date', accessor: (c) => c.date, sortable: true, cell: (c) => <span className="whitespace-nowrap">{day(c.date)}</span> },
    {
      id: 'status',
      header: 'Status',
      accessor: (c) => CLAIM_STATUS[c.status].label,
      sortable: true,
      cell: (c) => (
        <span className="flex flex-col items-start gap-0.5">
          <StatusPill variant={CLAIM_STATUS[c.status].variant} size="sm">
            {CLAIM_STATUS[c.status].label}
          </StatusPill>
          <span className="text-xs text-ink3">
            {c.status === 'approved' && c.payout === 'payroll' && `In ${formatMonthYear(c.payrollMonth ?? OPEN_MONTH)} payroll`}
            {c.status === 'paid' && (c.payout === 'separate' ? `Paid separately${c.paidOn ? ` · ${day(c.paidOn)}` : ''}` : c.payout === 'payroll' ? 'Paid with salary' : '')}
            {c.status === 'rejected' && c.note}
          </span>
        </span>
      ),
    },
    {
      id: 'actions',
      header: '',
      align: 'right',
      hideable: false,
      cell: (c) =>
        c.status === 'submitted' ? (
          <span className="inline-flex gap-1.5">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setReason('')
                setRejecting(c)
              }}
            >
              <X />
              Reject
            </Button>
            <Button
              size="sm"
              onClick={() => {
                updateClaim(c.id, { status: 'approved', decidedBy: user?.id })
                toast.success('Claim approved', { description: `${who(c)} · ${formatINR(c.amount)} · choose how to pay it` })
              }}
            >
              <Check />
              Approve
            </Button>
          </span>
        ) : c.status === 'approved' && !c.payout ? (
          <span className="inline-flex gap-1.5">
            <Button
              size="sm"
              variant="outline"
              disabled={payrollLocked}
              title={payrollLocked ? `${monthName} payroll is locked` : undefined}
              onClick={() => {
                updateClaim(c.id, { payout: 'payroll', payrollMonth: OPEN_MONTH })
                toast.success(`Claim set to pay in ${monthName} payroll`, { description: `${who(c)} · ${formatINR(c.amount)} as a reimbursement` })
              }}
            >
              Pay in {monthName} payroll
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                updateClaim(c.id, { status: 'paid', payout: 'separate', paidOn: TODAY_ISO })
                toast.success('Claim paid', { description: `${who(c)} · ${formatINR(c.amount)} paid separately` })
              }}
            >
              Pay separately
            </Button>
          </span>
        ) : null,
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
        <StatTileLight module="hr" label="Waiting for approval" value={waiting.length} sub={formatINR(sumOf(waiting))} />
        <StatTileLight module="hr" label="Approved, to pay" value={toPay.length} sub={formatINR(sumOf(toPay))} />
        <StatTileLight module="hr" label="Paid this month" value={paidThisMonth.length} sub={formatINR(sumOf(paidThisMonth))} />
      </div>
      <DataTable
        label="Reimbursement claims"
        data={rows}
        columns={columns}
        getRowId={(c) => c.id}
        pagination={false}
        toolbar={
          <FilterBar
            filters={[
              { type: 'select', id: 'status', label: 'Status', options: Object.entries(CLAIM_STATUS).map(([value, s]) => ({ value, label: s.label })) },
              { type: 'select', id: 'type', label: 'Type', options: [{ value: 'Travel', label: 'Travel' }, { value: 'Other', label: 'Other' }] },
            ]}
            values={filters}
            onChange={setFilters}
          />
        }
        emptyState={
          <EmptyState compact module="hr" title="No claims match" description="Clear the filters to see every claim." action={{ label: 'Clear filters', onClick: () => setFilters({}) }} />
        }
      />

      <AttachmentPreview
        open={receipt.open}
        onOpenChange={(o) => setReceipt((r) => ({ ...r, open: o }))}
        fileName={receipt.claim?.receiptName ?? ''}
        title={receipt.claim ? `${receipt.claim.type} claim · ${formatINR(receipt.claim.amount)}` : ''}
        subtitle={receipt.claim ? `${who(receipt.claim)} · ${day(receipt.claim.date)}` : undefined}
      />

      <Dialog
        open={Boolean(rejecting)}
        onOpenChange={(o) => !o && setRejecting(null)}
        size="sm"
        title={rejecting ? `Reject ${who(rejecting)}'s claim?` : 'Reject claim?'}
        description="The staff member sees the reason on their Claims tab."
        footer={
          <>
            <Button variant="outline" onClick={() => setRejecting(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (!rejecting) return
                updateClaim(rejecting.id, { status: 'rejected', note: reason.trim() || 'Not covered by the reimbursement policy', decidedBy: user?.id })
                toast.info('Claim rejected', { description: `${who(rejecting)} · ${formatINR(rejecting.amount)}` })
                setRejecting(null)
              }}
            >
              Reject claim
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="reject-reason" className="text-ink2">
            Reason
          </Label>
          <Input id="reject-reason" value={reason} onChange={(e) => setReason(e.target.value.slice(0, 120))} placeholder="e.g. Covered by the department budget" />
        </div>
      </Dialog>
    </div>
  )
}
