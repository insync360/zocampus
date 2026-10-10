import { useMemo, useState } from 'react'
import {
  creditForLine,
  INVOICE_PAYMENT_MODE_LABEL,
  INVOICE_PAYMENT_MODES,
  isBillingDay,
  MIN_CREDIT_REASON,
  parseBillingRupees,
  sumLines,
  type InvoicePaymentMode,
  type InvoicePaymentView,
  type InvoiceView,
} from '@shared/billing'
import { formatPaise } from '@shared/usage'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { billingApi } from '@/lib/platformApi'
import { Dialog, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { Field } from '@/pages/admin/settings/shared'
import { CGST_LABEL, IGST_LABEL, money, SGST_LABEL } from './billingUi'

interface DialogProps {
  view: InvoiceView
  onClose: () => void
  onDone: (view: InvoiceView) => void
}

const rupees = (paise: number) => (paise / 100).toFixed(2)
/** Today in India, YYYY-MM-DD. */
const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

/** A payment the owner saw arrive, recorded by hand: date, mode and reference. Part payments are fine. */
export function RecordPaymentDialog({ view, onClose, onDone }: DialogProps) {
  const { summary } = view
  const outstanding = summary.balance.outstandingPaise
  const [amount, setAmount] = useState(rupees(outstanding))
  const [paidOn, setPaidOn] = useState(todayIST())
  const [mode, setMode] = useState<InvoicePaymentMode>('bank_transfer')
  const [reference, setReference] = useState('')
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<Record<string, string | undefined>>({})
  const [busy, setBusy] = useState(false)
  // One key for this form: pressing Record again after a dropped connection can't record the payment twice.
  const [key] = useState(newIdempotencyKey)

  async function save() {
    const found: Record<string, string> = {}
    const paise = parseBillingRupees(amount)
    if (paise === null || paise < 1) found.amount = 'Enter the amount received in rupees (paise allowed).'
    else if (paise > outstanding) found.amount = `Only ${formatPaise(outstanding)} is outstanding on this invoice.`
    if (!isBillingDay(paidOn)) found.paidOn = 'Choose the date the money arrived.'
    else if (paidOn > todayIST()) found.paidOn = 'A payment can’t be dated in the future.'
    else if (paidOn < view.paymentsFrom) found.paidOn = 'A payment can’t be dated before the invoice.'
    if (!reference.trim()) found.reference = 'Enter the bank reference (UTR), UPI id, cheque or receipt number.'
    setErrors(found)
    if (Object.keys(found).length || paise === null) return
    setBusy(true)
    try {
      const next = await billingApi.recordPayment(summary.id, { amountPaise: paise, paidOn, mode, reference: reference.trim(), note: note.trim() || undefined }, key)
      toast.success('Payment recorded', { description: `${formatPaise(paise)} against ${summary.invoiceNo}` })
      onDone(next)
    } catch (e) {
      const first = e instanceof ApiError && Array.isArray(e.details) ? (e.details as { path?: string; message?: string }[])[0] : undefined
      const field = ({ amountPaise: 'amount', paidOn: 'paidOn', reference: 'reference' } as Record<string, string>)[first?.path ?? '']
      if (field) setErrors({ [field]: first?.message })
      else toast.error('Payment not recorded', { description: e instanceof ApiError ? e.message : 'Try again.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Record a payment against ${summary.invoiceNo}`}
      description={`${view.school.name} · ${formatPaise(outstanding)} outstanding. Record what you saw arrive in the bank: nothing here checks the bank.`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy} onClick={() => void save()}>
            Record payment
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="pay-amount" label="Amount received (₹)" error={errors.amount} hint="Less than the outstanding amount records a part payment.">
          <Input id="pay-amount" inputMode="decimal" value={amount} autoFocus onChange={(e) => (setAmount(e.target.value.replace(/[^\d.,]/g, '')), setErrors((x) => ({ ...x, amount: undefined })))} aria-invalid={Boolean(errors.amount)} />
        </Field>
        <Field id="pay-date" label="Date received" error={errors.paidOn}>
          <Input id="pay-date" type="date" value={paidOn} min={view.paymentsFrom} max={todayIST()} onChange={(e) => (setPaidOn(e.target.value), setErrors((x) => ({ ...x, paidOn: undefined })))} aria-invalid={Boolean(errors.paidOn)} />
        </Field>
        <Field id="pay-mode" label="How it was paid">
          <Select value={mode} onValueChange={(v) => setMode(v as InvoicePaymentMode)}>
            <SelectTrigger id="pay-mode">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {INVOICE_PAYMENT_MODES.map((m) => (
                <SelectItem key={m} value={m}>
                  {INVOICE_PAYMENT_MODE_LABEL[m]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field id="pay-reference" label="Reference" error={errors.reference} hint="UTR, UPI transaction id, cheque or receipt number.">
          <Input id="pay-reference" value={reference} maxLength={60} onChange={(e) => (setReference(e.target.value), setErrors((x) => ({ ...x, reference: undefined })))} aria-invalid={Boolean(errors.reference)} />
        </Field>
        <Field id="pay-note" label="Note (optional)" className="sm:col-span-2">
          <Input id="pay-note" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  )
}

/** A payment recorded by mistake: reversed with a reason. The record stays and stops counting. */
export function ReversePaymentDialog({ view, payment, onClose, onDone }: DialogProps & { payment: InvoicePaymentView }) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  async function reverse() {
    if (reason.trim().length < MIN_CREDIT_REASON) {
      setError('Give the reason: it is kept on the record.')
      return
    }
    setBusy(true)
    try {
      const next = await billingApi.reversePayment(payment.id, reason.trim())
      toast.success('Payment reversed', { description: `${formatPaise(payment.amountPaise)} · ${payment.reference}` })
      onDone(next)
    } catch (e) {
      toast.error('Payment not reversed', { description: e instanceof ApiError ? e.message : 'Try again.' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Reverse this payment?"
      description={`${formatPaise(payment.amountPaise)} · ${payment.reference} · against ${view.summary.invoiceNo}. The record is kept and shown as reversed; the amount is outstanding again.`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={busy} onClick={() => void reverse()}>
            Reverse payment
          </Button>
        </>
      }
    >
      <Field id="reverse-reason" label="Reason" error={error}>
        <Textarea id="reverse-reason" value={reason} maxLength={500} autoFocus rows={3} onChange={(e) => (setReason(e.target.value), setError(undefined))} aria-invalid={Boolean(error)} />
      </Field>
    </Dialog>
  )
}

/**
 * A credit note: the only correction of an issued invoice. Credit everything that is left, or part of chosen lines;
 * the tax follows each line's own rate and the preview shows exactly what will be credited.
 */
export function CreditNoteDialog({ view, onClose, onDone }: DialogProps) {
  const { summary, document } = view
  const regime = document.regime!
  const lines = useMemo(
    () =>
      document.lines.map((l) => {
        const credited = view.creditedByLine[l.id!] ?? { taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, totalPaise: 0 }
        return { ...l, credited, leftPaise: l.taxablePaise - credited.taxablePaise }
      }),
    [document.lines, view.creditedByLine],
  )
  const [full, setFull] = useState(true)
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const [reason, setReason] = useState('')
  const [errors, setErrors] = useState<Record<string, string | undefined>>({})
  const [busy, setBusy] = useState(false)
  const [key] = useState(newIdempotencyKey)

  // What the credit note will say, by the same rule the server and the database use.
  const preview = useMemo(() => {
    const chosen = lines
      .map((l) => ({ line: l, paise: full ? l.leftPaise : (amounts[l.id!]?.trim() ? parseBillingRupees(amounts[l.id!]!) : 0) }))
      .filter((c) => c.paise !== 0)
    const bad = chosen.find((c) => c.paise === null || c.paise < 1 || c.paise > c.line.leftPaise)
    if (bad || !chosen.length) return { lines: [], totals: null, bad: bad?.line.id ?? null }
    const credits = chosen.map((c) => ({ lineId: c.line.id!, amounts: creditForLine(c.line, c.paise!, regime) }))
    return { lines: credits, totals: sumLines(credits.map((c) => c.amounts)), bad: null }
  }, [lines, full, amounts, regime])

  async function save() {
    const found: Record<string, string> = {}
    if (reason.trim().length < MIN_CREDIT_REASON) found.reason = 'Give the reason: it prints on the credit note.'
    if (preview.bad) found[preview.bad] = 'Enter an amount in rupees, no more than is left on the line.'
    else if (!preview.totals) found.lines = 'Enter the amount to credit on at least one line.'
    setErrors(found)
    if (Object.keys(found).length || !preview.totals) return
    setBusy(true)
    try {
      const next = await billingApi.creditNote(
        summary.id,
        { reason: reason.trim(), ...(full ? {} : { lines: preview.lines.map((c) => ({ lineId: c.lineId, taxablePaise: c.amounts.taxablePaise })) }) },
        key,
      )
      toast.success('Credit note issued', { description: `${next.creditNotes.at(-1)?.creditNoteNo ?? ''} · ${formatPaise(preview.totals.totalPaise)} against ${summary.invoiceNo}` })
      onDone(next)
    } catch (e) {
      toast.error('Credit note not issued', { description: e instanceof ApiError ? e.message : 'Try again.' })
    } finally {
      setBusy(false)
    }
  }

  const tax = (t: { cgstPaise: number; sgstPaise: number; igstPaise: number }) => t.cgstPaise + t.sgstPaise + t.igstPaise
  return (
    <Dialog
      open
      size="lg"
      onOpenChange={(o) => !o && onClose()}
      title={`Credit note against ${summary.invoiceNo}`}
      description="An issued invoice never changes: a credit note takes part or all of it back. It gets its own number and can’t be changed either."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy} onClick={() => void save()}>
            Issue credit note
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <label className="flex cursor-pointer items-start gap-2 font-medium text-ink">
          <Checkbox checked={full} onCheckedChange={(v) => (setFull(v === true), setErrors({}))} className="mt-0.5" />
          <span>
            Credit everything that is left on the invoice
            <span className="block text-xs font-normal text-ink3">
              Untick to credit part of chosen lines. A month can be invoiced again only once its invoice is credited in full: to re-bill a subscription,
              credit the whole invoice, not just its subscription line.
            </span>
          </span>
        </label>
        <div className="overflow-x-auto rounded-card ring-1 ring-line">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="text-left text-xs font-semibold text-ink3">
                <th className="px-3 py-2">Line</th>
                <th className="px-3 py-2 text-right">Left to credit (before GST)</th>
                <th className="px-3 py-2 text-right">Credit now (₹, before GST)</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.id} className="border-t border-line align-top">
                  <td className="px-3 py-2 text-ink">
                    {l.lineNo}. {l.description}
                  </td>
                  <td className="px-3 py-2 text-right">{money(l.leftPaise)}</td>
                  <td className="px-3 py-2 text-right">
                    {full ? (
                      money(l.leftPaise)
                    ) : (
                      <>
                        <Input
                          aria-label={`Credit on line ${l.lineNo}`}
                          className="ml-auto w-36 text-right"
                          inputMode="decimal"
                          disabled={l.leftPaise === 0}
                          value={amounts[l.id!] ?? ''}
                          placeholder="0.00"
                          onChange={(e) => (setAmounts((a) => ({ ...a, [l.id!]: e.target.value.replace(/[^\d.,]/g, '') })), setErrors({}))}
                          aria-invalid={Boolean(errors[l.id!])}
                        />
                        {errors[l.id!] && <p className="mt-1 text-xs font-medium text-bad">{errors[l.id!]}</p>}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {errors.lines && <p className="text-xs font-medium text-bad">{errors.lines}</p>}
        <div className="rounded-card bg-paper2 p-3" data-testid="credit-preview">
          {preview.totals ? (
            <p className="text-ink2">
              <strong className="font-semibold text-ink">This credit note: {formatPaise(preview.totals.totalPaise)}.</strong> Taxable value{' '}
              {formatPaise(preview.totals.taxablePaise)} +{' '}
              {regime === 'intra_state'
                ? `${CGST_LABEL} ${formatPaise(preview.totals.cgstPaise)} + ${SGST_LABEL} ${formatPaise(preview.totals.sgstPaise)}`
                : `${IGST_LABEL} ${formatPaise(preview.totals.igstPaise)}`}{' '}
              (GST {formatPaise(tax(preview.totals))}).
            </p>
          ) : (
            <p className="text-ink3">Enter an amount to see what will be credited, with its GST.</p>
          )}
        </div>
        <Field id="credit-reason" label="Reason (prints on the credit note)" error={errors.reason}>
          <Textarea id="credit-reason" value={reason} maxLength={500} rows={3} onChange={(e) => (setReason(e.target.value), setErrors((x) => ({ ...x, reason: undefined })))} aria-invalid={Boolean(errors.reason)} />
        </Field>
      </div>
    </Dialog>
  )
}

/** The owner's own decision, offered only once the invoice allows it. Nothing suspends a school by itself. */
export function SuspendSchoolDialog({ view, onClose, onDone }: DialogProps) {
  const { summary } = view
  const [typed, setTyped] = useState('')
  const [contacted, setContacted] = useState(false)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const needsContact = view.suspendNeedsContactConfirmed
  async function suspend() {
    if (needsContact && !contacted) {
      setError('Tick the box above once you have contacted the school yourself.')
      return
    }
    if (typed.trim() !== summary.invoiceNo) {
      setError(`Type ${summary.invoiceNo} to confirm.`)
      return
    }
    setBusy(true)
    try {
      const next = await billingApi.suspendSchool(summary.id, typed.trim(), contacted)
      toast.success('School suspended', { description: `${view.school.name} is read-only until it is resumed from its school page.` })
      onDone(next)
    } catch (e) {
      toast.error('School not suspended', { description: e instanceof ApiError ? e.message : 'Try again.' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Suspend ${view.school.name}?`}
      description={`${formatPaise(summary.balance.outstandingPaise)} is outstanding on ${summary.invoiceNo}, and the grace period has ended.`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={busy} onClick={() => void suspend()}>
            Suspend school
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-sm text-ink2">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Everyone at the school can still sign in and read, but nothing can be saved, until you resume it from Schools.</li>
          <li>The move and its reason (this invoice) are written to the platform audit.</li>
          <li>The school still owes the invoice, and a payment can still be recorded.</li>
        </ul>
        {needsContact && (
          <label className="flex cursor-pointer items-start gap-2 rounded-card bg-paper2 p-3 font-medium text-ink">
            <Checkbox checked={contacted} onCheckedChange={(v) => (setContacted(v === true), setError(undefined))} className="mt-0.5" />
            <span>
              I have contacted the school about this invoice myself
              <span className="block text-xs font-normal text-ink3">
                No reminder since the due date reached the school by email (it was only logged: no email provider was configured). Your confirmation is written to the
                audit with the suspension.
              </span>
            </span>
          </label>
        )}
        <Field id="suspend-confirm" label={`Type ${summary.invoiceNo} to confirm`} error={error}>
          <Input id="suspend-confirm" value={typed} maxLength={20} autoFocus onChange={(e) => (setTyped(e.target.value), setError(undefined))} aria-invalid={Boolean(error)} />
        </Field>
      </div>
    </Dialog>
  )
}
