import { useState, type ReactNode } from 'react'
import { FileImage, Paperclip, ReceiptIndianRupee, X } from 'lucide-react'
import type { StatusKey } from '@/lib/design'
import { formatDate, formatINR, parseISODate } from '@/lib/format'
import { DEMO_RECEIPT_FILE, getClaims, TODAY_ISO, type ClaimStatus, type ClaimType, type ReimbursementClaim } from '@/mock'
import { useDataStore } from '@/store'
import { DataTable, EmptyState, MoneyText, SidePanel, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'

const CLAIM_STATUS: Record<ClaimStatus, { label: string; variant: StatusKey }> = {
  submitted: { label: 'Submitted', variant: 'neutral' },
  approved: { label: 'Approved', variant: 'good' },
  paid: { label: 'Paid', variant: 'good' },
  rejected: { label: 'Rejected', variant: 'bad' },
}

/** Past claims with their status, and "Submit reimbursement". */
export function ClaimsTab({ staffId }: { staffId: string }) {
  const claims = getClaims(staffId)
  const [open, setOpen] = useState(false)
  const [run, setRun] = useState(0)
  const openPanel = () => {
    setRun((n) => n + 1)
    setOpen(true)
  }

  const columns: Column<ReimbursementClaim>[] = [
    { id: 'id', header: 'Claim', width: '110px', sortable: true, accessor: (c) => c.id, hideable: false, cell: (c) => <span className="font-semibold text-ink tabular-nums">{c.id}</span> },
    { id: 'type', header: 'Type', width: '90px', sortable: true, accessor: (c) => c.type },
    {
      id: 'description',
      header: 'Description',
      cell: (c) => (
        <span className="block max-w-[340px]">
          <span className="block truncate text-ink2" title={c.description}>
            {c.description}
          </span>
          {c.note && <span className="block truncate text-xs text-ink3">{c.note}</span>}
        </span>
      ),
    },
    { id: 'date', header: 'Expense date', width: '130px', sortable: true, accessor: (c) => c.date, cell: (c) => <span className="whitespace-nowrap text-ink2">{formatDate(parseISODate(c.date))}</span> },
    { id: 'amount', header: 'Amount', width: '110px', align: 'right', sortable: true, accessor: (c) => c.amount, cell: (c) => <MoneyText amount={c.amount} /> },
    {
      id: 'receipt',
      header: 'Receipt',
      width: '190px',
      cell: (c) =>
        c.receiptName ? (
          <span className="inline-flex max-w-[170px] items-center gap-1.5 text-ink2">
            <Paperclip className="size-3.5 shrink-0 text-ink3" aria-hidden />
            <span className="truncate">{c.receiptName}</span>
          </span>
        ) : (
          <span className="text-ink3">—</span>
        ),
    },
    {
      id: 'status',
      header: 'Status',
      width: '120px',
      sortable: true,
      accessor: (c) => c.status,
      cell: (c) => (
        <StatusPill size="sm" variant={CLAIM_STATUS[c.status].variant}>
          {CLAIM_STATUS[c.status].label}
        </StatusPill>
      ),
    },
  ]

  return (
    <div className="flex flex-col gap-3">
      <DataTable
        label="My reimbursement claims"
        data={claims}
        columns={columns}
        getRowId={(c) => c.id}
        controls={false}
        toolbar={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-ink3">{claims.length} claims · the accounts office reviews them and pays with your salary</p>
            <Button onClick={openPanel}>
              <ReceiptIndianRupee />
              Submit reimbursement
            </Button>
          </div>
        }
        emptyState={<EmptyState compact module="fin" title="No claims yet" description="Claim travel or other school expenses with a receipt." action={{ label: 'Submit reimbursement', onClick: openPanel }} />}
      />
      <ClaimPanel key={run} open={open} onOpenChange={setOpen} staffId={staffId} />
    </div>
  )
}

function ClaimPanel({ open, onOpenChange, staffId }: { open: boolean; onOpenChange: (o: boolean) => void; staffId: string }) {
  const submitClaim = useDataStore((s) => s.submitClaim)
  const [type, setType] = useState<ClaimType>('Travel')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(TODAY_ISO)
  const [description, setDescription] = useState('')
  const [receipt, setReceipt] = useState<string | null>(null)
  const [tried, setTried] = useState(false)

  const value = Number(amount)
  const amountError = tried && (!amount.trim() || !Number.isFinite(value) || value <= 0) ? 'Enter the amount in rupees.' : undefined
  const dateError = !date ? 'Pick the date of the expense.' : date > TODAY_ISO ? "The expense date can't be in the future." : undefined
  const descriptionError = tried && !description.trim() ? 'Say what the expense was for.' : undefined

  function submit() {
    setTried(true)
    if (!amount.trim() || !Number.isFinite(value) || value <= 0 || dateError || !description.trim()) return
    const claim = submitClaim({ staffId, type, amount: Math.round(value), date, description: description.trim(), ...(receipt ? { receiptName: receipt } : {}) })
    onOpenChange(false)
    toast.success('Reimbursement submitted', { description: `${claim.id} · ${formatINR(claim.amount)} · the accounts office reviews it` })
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Submit reimbursement"
      description="Attach the receipt so the accounts office can approve it quickly."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit}>Submit reimbursement</Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Field label="Type" htmlFor="claim-type">
          <Select value={type} onValueChange={(v) => setType(v as ClaimType)}>
            <SelectTrigger id="claim-type" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="Travel">Travel</SelectItem>
              <SelectItem value="Other">Other</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Amount (₹)" htmlFor="claim-amount" error={amountError}>
            <Input id="claim-amount" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} placeholder="e.g. 640" aria-invalid={Boolean(amountError)} />
          </Field>
          <Field label="Expense date" htmlFor="claim-date" error={dateError}>
            <Input id="claim-date" type="date" max={TODAY_ISO} value={date} onChange={(e) => setDate(e.target.value)} aria-invalid={Boolean(dateError)} />
          </Field>
        </div>
        <Field label="What was it for?" htmlFor="claim-description" error={descriptionError}>
          <Textarea
            id="claim-description"
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="e.g. Auto fare to the district science fair"
            aria-invalid={Boolean(descriptionError)}
          />
        </Field>
        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium text-ink">
            Receipt <span className="font-normal text-ink3">· Optional</span>
          </p>
          {receipt ? (
            <div className="flex max-w-sm items-center gap-3 rounded-card border border-line bg-paper2/60 p-2.5">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-fin-tint text-fin">
                <FileImage className="size-4" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-ink">{receipt}</span>
                <span className="block text-xs text-ink3">Image · attached</span>
              </span>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${receipt}`} onClick={() => setReceipt(null)}>
                <X />
              </Button>
            </div>
          ) : (
            <Button type="button" variant="outline" className="self-start" onClick={() => setReceipt(DEMO_RECEIPT_FILE)}>
              <Paperclip />
              Attach receipt
            </Button>
          )}
        </div>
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
