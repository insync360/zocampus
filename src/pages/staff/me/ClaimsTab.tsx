import { useRef, useState, type ReactNode } from 'react'
import { FileImage, Paperclip, ReceiptIndianRupee, X } from 'lucide-react'
import type { StatusKey } from '@/lib/design'
import { formatDate, parseISODate } from '@/lib/format'
import { addDaysIso, CLAIM_EXPENSE_PAST_DAYS } from '@shared/hr'
import { useT } from '@/i18n'
import { newIdempotencyKey } from '@/lib/api'
import { DEMO_RECEIPT_FILE, getClaims, hrToday, type ClaimStatus, type ClaimType, type ReimbursementClaim } from '@/mock'
import { claimFileProblem, useHrActions } from '@/data/hr/actions'
import { hrErrorMessage } from './leave'
import { formatClaimAmount } from '@/data/hr/read'
import { openFetchedLink } from '@/data/openLink'
import { actionErrorMessage } from '@/data/people/actions'
import { useDataSource } from '@/data/source'
import { DataTable, EmptyState, SidePanel, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'

const CLAIM_VARIANT: Record<ClaimStatus, StatusKey> = { submitted: 'neutral', approved: 'good', paid: 'good', rejected: 'bad' }
const CLAIM_TYPE = { Travel: 'claim.type.Travel', Other: 'claim.type.Other' } as const satisfies Record<ClaimType, string>

/** Past claims with their status, and "Submit reimbursement". */
export function ClaimsTab({ staffId }: { staffId: string }) {
  const t = useT('me')
  const tc = useT('common')
  const claims = getClaims(staffId)
  const { claimReceiptLink } = useHrActions()
  const apiSession = useDataSource() === 'api'
  const [open, setOpen] = useState(false)
  const [run, setRun] = useState(0)
  const openPanel = () => {
    setRun((n) => n + 1)
    setOpen(true)
  }
  const statusLabel = (s: ClaimStatus) =>
    s === 'submitted' ? t('claim.status.submitted') : s === 'approved' ? tc('status.approved') : s === 'paid' ? t('claim.status.paid') : tc('status.rejected')

  const columns: Column<ReimbursementClaim>[] = [
    { id: 'id', header: t('claims.col.claim'), width: '110px', sortable: true, accessor: (c) => c.id, hideable: false, cell: (c) => <span className="font-semibold text-ink tabular-nums">{c.id}</span> },
    { id: 'type', header: t('col.type'), width: '100px', sortable: true, accessor: (c) => c.type, cell: (c) => <span className="text-ink2">{t(CLAIM_TYPE[c.type])}</span> },
    {
      id: 'description',
      header: t('claims.col.description'),
      cell: (c) => (
        <span className="block max-w-[340px]">
          <span className="block truncate text-ink2" title={c.description}>
            {c.description}
          </span>
          {c.note && (
            <span className="block truncate text-xs text-ink3" title={c.note}>
              {c.note}
            </span>
          )}
        </span>
      ),
    },
    {
      id: 'date',
      header: t('claims.col.date'),
      width: '140px',
      sortable: true,
      accessor: (c) => c.date,
      cell: (c) => <span className="whitespace-nowrap text-ink2">{formatDate(parseISODate(c.date))}</span>,
    },
    {
      id: 'amount',
      header: tc('amount'),
      width: '110px',
      align: 'right',
      sortable: true,
      accessor: (c) => c.amount,
      cell: (c) => <span className="font-semibold whitespace-nowrap tabular-nums text-ink">{formatClaimAmount(c.amount)}</span>,
    },
    {
      id: 'receipt',
      header: t('claims.col.receipt'),
      width: '190px',
      cell: (c) =>
        c.receiptName && apiSession ? (
          // A real session opens the stored bill through a short-lived signed link.
          <button
            type="button"
            aria-label={t('claims.openReceipt', { file: c.receiptName })}
            className="inline-flex max-w-[170px] cursor-pointer items-center gap-1.5 rounded-sm text-ink2 underline-offset-2 hover:underline"
            onClick={() => openFetchedLink(() => claimReceiptLink(c.id), (error) => toast.error(t('claims.receiptFailed'), { description: actionErrorMessage(error) }))}
          >
            <Paperclip className="size-3.5 shrink-0 text-ink3" aria-hidden />
            <span className="truncate" title={c.receiptName}>
              {c.receiptName}
            </span>
          </button>
        ) : c.receiptName ? (
          <span className="inline-flex max-w-[170px] items-center gap-1.5 text-ink2">
            <Paperclip className="size-3.5 shrink-0 text-ink3" aria-hidden />
            <span className="truncate" title={c.receiptName}>
              {c.receiptName}
            </span>
          </span>
        ) : (
          <span className="text-ink3">—</span>
        ),
    },
    {
      id: 'status',
      header: t('col.status'),
      width: '130px',
      sortable: true,
      accessor: (c) => c.status,
      cell: (c) => (
        <StatusPill size="sm" variant={CLAIM_VARIANT[c.status]}>
          {statusLabel(c.status)}
        </StatusPill>
      ),
    },
  ]

  return (
    <div className="flex flex-col gap-3">
      <DataTable
        label={t('claims.tableLabel')}
        data={claims}
        columns={columns}
        getRowId={(c) => c.id}
        controls={false}
        toolbar={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-ink3">{t('claims.toolbar', { count: claims.length })}</p>
            <Button onClick={openPanel}>
              <ReceiptIndianRupee />
              {t('claims.submit')}
            </Button>
          </div>
        }
        emptyState={
          <EmptyState compact module="fin" title={t('claims.empty.title')} description={t('claims.empty.desc')} action={{ label: t('claims.submit'), onClick: openPanel }} />
        }
      />
      <ClaimPanel key={run} open={open} onOpenChange={setOpen} staffId={staffId} />
    </div>
  )
}

function ClaimPanel({ open, onOpenChange, staffId }: { open: boolean; onOpenChange: (o: boolean) => void; staffId: string }) {
  const t = useT('me')
  const tc = useT('common')
  const { submitClaim } = useHrActions()
  const apiSession = useDataSource() === 'api'
  const today = hrToday()
  const picker = useRef<HTMLInputElement>(null)
  const [type, setType] = useState<ClaimType>('Travel')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(today)
  const [description, setDescription] = useState('')
  const [receipt, setReceipt] = useState<string | null>(null)
  /** The bill itself, in a real session (the mock keeps only the demo file's name). */
  const [file, setFile] = useState<File | null>(null)
  const [fileError, setFileError] = useState<string>()
  const [tried, setTried] = useState(false)
  const [saving, setSaving] = useState(false)
  // One key per opening of the form: a resend of the same claim is made once.
  const [key] = useState(newIdempotencyKey)

  const value = Number(amount)
  const amountError = tried && (!amount.trim() || !Number.isFinite(value) || value <= 0) ? t('claims.err.amount') : undefined
  const dateError = !date ? t('claims.err.date') : date > today ? t('claims.err.future') : undefined
  const descriptionError = tried && !description.trim() ? t('claims.err.description') : undefined

  function pick(chosen: File | undefined) {
    if (!chosen) return
    const problem = claimFileProblem(chosen)
    setFileError(problem === 'type' ? t('claims.err.fileType') : problem === 'size' ? t('claims.err.fileSize') : undefined)
    if (problem) return
    setFile(chosen)
    setReceipt(chosen.name)
  }

  async function submit() {
    setTried(true)
    if (!amount.trim() || !Number.isFinite(value) || value <= 0 || dateError || !description.trim() || saving) return
    setSaving(true)
    try {
      const claim = await submitClaim({
        staffId,
        type,
        // A real session keeps the paise as typed; the mock works in whole rupees.
        amount: apiSession ? Math.round(value * 100) / 100 : Math.round(value),
        date,
        description: description.trim(),
        ...(receipt ? { receiptName: receipt } : {}),
        ...(file ? { file } : {}),
        key,
      })
      onOpenChange(false)
      toast.success(t('claims.toast'), { description: t('claims.toastDesc', { id: claim.id, amount: formatClaimAmount(claim.amount) }) })
    } catch (error) {
      toast.error(t('claims.failed'), { description: hrErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title={t('claims.submit')}
      description={t('claims.panelDesc')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('cancel')}
          </Button>
          <Button onClick={() => void submit()} disabled={saving}>
            {t('claims.submit')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Field label={t('col.type')} htmlFor="claim-type">
          <Select value={type} onValueChange={(v) => setType(v as ClaimType)}>
            <SelectTrigger id="claim-type" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="Travel">{t('claim.type.Travel')}</SelectItem>
              <SelectItem value="Other">{t('claim.type.Other')}</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('claims.amount')} htmlFor="claim-amount" error={amountError}>
            <Input
              id="claim-amount"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))}
              placeholder={t('claims.amountPlaceholder')}
              aria-invalid={Boolean(amountError)}
            />
          </Field>
          <Field label={t('claims.col.date')} htmlFor="claim-date" error={dateError}>
            <Input id="claim-date" type="date" min={addDaysIso(today, -CLAIM_EXPENSE_PAST_DAYS)} max={today} value={date} onChange={(e) => setDate(e.target.value)} aria-invalid={Boolean(dateError)} />
          </Field>
        </div>
        <Field label={t('claims.for')} htmlFor="claim-description" error={descriptionError}>
          <Textarea
            id="claim-description"
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t('claims.forPlaceholder')}
            aria-invalid={Boolean(descriptionError)}
          />
        </Field>
        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium text-ink">
            {t('claims.receipt')} <span className="font-normal text-ink3">· {t('claims.optional')}</span>
          </p>
          {receipt ? (
            <div className="flex max-w-sm items-center gap-3 rounded-card border border-line bg-paper2/60 p-2.5">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-fin-tint text-fin">
                <FileImage className="size-4" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-ink" title={receipt}>
                  {receipt}
                </span>
                <span className="block text-xs text-ink3">{apiSession ? t('claims.attachedFile') : t('claims.attached')}</span>
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t('claims.remove', { file: receipt })}
                onClick={() => {
                  setReceipt(null)
                  setFile(null)
                }}
              >
                <X />
              </Button>
            </div>
          ) : apiSession ? (
            <>
              <input
                ref={picker}
                type="file"
                accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png"
                className="sr-only"
                tabIndex={-1}
                aria-hidden
                onChange={(e) => {
                  pick(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
              <Button type="button" variant="outline" className="self-start" onClick={() => picker.current?.click()}>
                <Paperclip />
                {t('claims.attach')}
              </Button>
              <p className="text-xs text-ink3">{t('claims.fileHint')}</p>
            </>
          ) : (
            <Button type="button" variant="outline" className="self-start" onClick={() => setReceipt(DEMO_RECEIPT_FILE)}>
              <Paperclip />
              {t('claims.attach')}
            </Button>
          )}
          {fileError && <p className="text-xs font-medium text-bad">{fileError}</p>}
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
