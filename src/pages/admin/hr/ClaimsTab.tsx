import { useState } from 'react'
import { Check, FileText, X } from 'lucide-react'
import { formatDate, formatMonthYear, parseISODate } from '@/lib/format'
import { getAllClaims, getPayrollRun, getStaff, hrToday, type ReimbursementClaim } from '@/mock'
import { useSession } from '@/store'
import { useHrActions } from '@/data/hr/actions'
import { formatClaimAmount as formatINR } from '@/data/hr/read'
import { openFetchedLink } from '@/data/openLink'
import { actionErrorMessage } from '@/data/people/actions'
import { useDataSource } from '@/data/source'
import { useCan } from '@/lib/permissions'
import { addMonths } from '@shared/payroll'
import { usePayrollStatus } from '@/data/payroll/loaders'
import { AttachmentPreview, DataTable, Dialog, EmptyState, FilterBar, StatTileLight, StatusPill, toast, type Column, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { CLAIM_STATUS, OPEN_MONTH } from './meta'
import { useYearWriteBlock } from '@/data/years/mode'

const day = (iso: string) => formatDate(parseISODate(iso))

/** Reimbursement claims from every staff member: approve or reject, then pay in the September payroll or separately. */
export function ClaimsTab() {
  const yearLock = useYearWriteBlock()
  const { decideClaim, payClaimInPayroll, payClaimSeparately, claimReceiptLink } = useHrActions()
  const user = useSession((s) => s.currentUser)
  const apiSession = useDataSource() === 'api'
  // A real session: the principal and the admin decide claims; the admin and the accountant pay them (the API refuses
  // the rest, and anyone deciding their own claim).
  const mayDecide = useCan('hr.claims.decide')
  const mayPay = useCan('hr.claims.pay')
  const canDecide = !apiSession || mayDecide
  const canPay = !apiSession || mayPay
  const today = hrToday()
  // Prompt 29: the payroll runs from the API (for a role that may see pay; otherwise the server's refusal says why).
  usePayrollStatus(apiSession && mayPay)
  const thisMonth = today.slice(0, 7)
  /**
   * The payroll month an approved claim is paid with: the open month. A real school: this month, or the next once
   * this month's payroll is locked (a locked month takes no more claims).
   */
  const payMonth = apiSession ? (getPayrollRun(thisMonth)?.status === 'processed' ? addMonths(thisMonth, 1) : thisMonth) : OPEN_MONTH
  const [busy, setBusy] = useState(false)
  /** Runs a write, then says so; a refusal shows the server's reason. */
  async function run(write: () => Promise<void>, done: () => void, failed: string) {
    setBusy(true)
    try {
      await write()
      done()
    } catch (error) {
      toast.error(failed, { description: actionErrorMessage(error) })
    } finally {
      setBusy(false)
    }
  }
  const [filters, setFilters] = useState<FilterValues>({})
  const [receipt, setReceipt] = useState<{ claim?: ReimbursementClaim; open: boolean }>({ open: false })
  const [rejecting, setRejecting] = useState<ReimbursementClaim | null>(null)
  const [reason, setReason] = useState('')
  const [reasonMissing, setReasonMissing] = useState(false)

  const all = getAllClaims()
  const rows = all.filter((c) => (!filters.status || c.status === filters.status) && (!filters.type || c.type === filters.type))
  // A real session reads the API's runs (getPayrollRun), never the mock's.
  const payrollLocked = getPayrollRun(payMonth)?.status === 'processed'
  const monthName = formatMonthYear(payMonth).split(' ')[0]
  // Summed in paise, so amounts with paise add up exactly.
  const sumOf = (list: ReimbursementClaim[]) => list.reduce((s, c) => s + Math.round(c.amount * 100), 0) / 100
  const waiting = all.filter((c) => c.status === 'submitted')
  const toPay = all.filter((c) => c.status === 'approved')
  const paidThisMonth = all.filter((c) => c.status === 'paid' && (c.paidOn ?? c.submittedOn).startsWith(today.slice(0, 7)))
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
    { id: 'amount', header: 'Amount', align: 'right', accessor: (c) => c.amount, sortable: true, cell: (c) => <span className="font-semibold whitespace-nowrap tabular-nums">{formatINR(c.amount)}</span> },
    {
      id: 'receipt',
      header: 'Receipt',
      cell: (c) =>
        c.receiptName ? (
          <button
            type="button"
            onClick={() =>
              // A real session opens the stored bill through a short-lived signed link; the mock previews the demo file.
              apiSession
                ? openFetchedLink(
                    () => claimReceiptLink(c.id),
                    (error) => toast.error('Receipt not opened', { description: actionErrorMessage(error) }),
                  )
                : setReceipt({ claim: c, open: true })
            }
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
            {c.status === 'approved' && c.payout === 'payroll' && `In ${formatMonthYear(c.payrollMonth ?? payMonth)} payroll`}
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
        c.status === 'submitted' && canDecide ? (
          <span className="inline-flex gap-1.5">
            <Button
              size="sm"
              variant="outline"
              disabled={busy || yearLock.blocked}
              onClick={() => {
                setReason('')
                setReasonMissing(false)
                setRejecting(c)
              }}
            >
              <X />
              Reject
            </Button>
            <Button
              size="sm"
              disabled={busy || yearLock.blocked}
              onClick={() =>
                void run(
                  () => decideClaim(c.id, 'approved', { by: user?.id }),
                  () => toast.success('Claim approved', { description: `${who(c)} · ${formatINR(c.amount)} · choose how to pay it` }),
                  'Claim not approved',
                )
              }
            >
              <Check />
              Approve
            </Button>
          </span>
        ) : c.status === 'approved' && c.payout === 'payroll' && apiSession && canPay ? (
          // Set for a payroll month and not paid yet: the office can still pay it separately instead (the server lets the
          // payout be chosen again until that month's payroll is locked with it; after that it refuses, and says so).
          <Button
            size="sm"
            variant="outline"
            disabled={busy || yearLock.blocked}
            onClick={() =>
              void run(
                () => payClaimSeparately(c.id),
                () => toast.success('Claim paid', { description: `${who(c)} · ${formatINR(c.amount)} paid separately` }),
                'Claim not paid',
              )
            }
          >
            Pay separately instead
          </Button>
        ) : c.status === 'approved' && !c.payout && canPay ? (
          <span className="inline-flex gap-1.5">
            <Button
              size="sm"
              variant="outline"
              disabled={payrollLocked || busy || yearLock.blocked}
              title={payrollLocked ? `${monthName} payroll is locked` : undefined}
              onClick={() =>
                void run(
                  () => payClaimInPayroll(c.id, payMonth),
                  () => toast.success(`Claim set to pay in ${monthName} payroll`, { description: `${who(c)} · ${formatINR(c.amount)} as a reimbursement` }),
                  'Claim not set for payroll',
                )
              }
            >
              Pay in {monthName} payroll
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || yearLock.blocked}
              onClick={() =>
                void run(
                  () => payClaimSeparately(c.id),
                  () => toast.success('Claim paid', { description: `${who(c)} · ${formatINR(c.amount)} paid separately` }),
                  'Claim not paid',
                )
              }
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
              disabled={busy || yearLock.blocked}
              onClick={() => {
                if (!rejecting) return
                // A real record carries exactly what was typed: the reason is required. The mock keeps its default.
                if (apiSession && !reason.trim()) {
                  setReasonMissing(true)
                  return
                }
                const claim = rejecting
                void run(
                  () => decideClaim(claim.id, 'rejected', { note: apiSession ? reason.trim() : reason.trim() || 'Not covered by the reimbursement policy', by: user?.id }),
                  () => {
                    toast.info('Claim rejected', { description: `${who(claim)} · ${formatINR(claim.amount)}` })
                    setRejecting(null)
                  },
                  'Claim not rejected',
                )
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
          <Input
            id="reject-reason"
            value={reason}
            onChange={(e) => {
              setReason(e.target.value.slice(0, 120))
              setReasonMissing(false)
            }}
            aria-invalid={reasonMissing}
            placeholder="e.g. Covered by the department budget"
          />
          {reasonMissing && <p className="text-xs font-medium text-bad">Say why the claim is rejected.</p>}
        </div>
      </Dialog>
    </div>
  )
}
