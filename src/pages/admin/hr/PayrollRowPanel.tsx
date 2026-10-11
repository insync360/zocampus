import { useEffect, useState } from 'react'
import { BANK_ACCOUNT_NUMBER, BLOCKING_EXCEPTIONS, IFSC, maskAccount, PAYROLL_EXCEPTION_LABEL, type LopDay, type PayLine } from '@shared/payroll'
import { formatDate, parseISODate } from '@/lib/format'
import { useLiveData } from '@/store'
import { StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { actionErrorMessage } from '@/data/people/actions'
import { usePayrollActions } from '@/data/payroll/actions'
import { bankLoaded, cachedBank, formatPay } from '@/data/payroll/read'
import type { CachedPayrollRow } from '@/store/payrollCache'

const rupees = (paise: number) => formatPay(paise / 100)

const LOP_SOURCE: Record<LopDay['source'], string> = {
  unpaid_leave: 'Leave without pay',
  absent: 'Absent',
  unapproved_leave: 'Leave not approved',
  half_day: 'Half day',
}

function Lines({ title, lines, totalLabel, total }: { title: string; lines: PayLine[]; totalLabel: string; total: number }) {
  return (
    <section>
      <h3 className="text-xs font-bold tracking-wide text-ink3 uppercase">{title}</h3>
      <dl className="mt-2 divide-y divide-line rounded-card border border-line">
        {lines.map((l, i) => (
          <div key={`${l.code}-${i}`} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
            <dt className="min-w-0 text-ink2">{l.label}</dt>
            <dd className="shrink-0 font-medium text-ink tabular-nums">{rupees(l.amountPaise)}</dd>
          </div>
        ))}
        <div className="flex items-center justify-between bg-paper2 px-4 py-2.5 text-sm font-bold text-ink">
          <dt>{totalLabel}</dt>
          <dd className="tabular-nums">{formatPay(total)}</dd>
        </div>
      </dl>
    </section>
  )
}

/**
 * A register row in a real session (Prompt 29): the payslip's own lines as the server worked them out, the days of
 * loss of pay with their dates, what the reviewer should look at, and (for the office that runs payroll) the salary
 * bank account, masked.
 */
export function ApiPayslipPanel({ row, canManage }: { row: CachedPayrollRow; canManage: boolean }) {
  // The payslip's own total, in whole paise (adding rupee floats could drift by a paisa).
  const deductions = row.deductionLines.reduce((sum, l) => sum + l.amountPaise, 0) / 100
  return (
    <div className="flex flex-col gap-5">
      {row.exceptionDetails.length > 0 && (
        <section aria-label="Exceptions">
          <h3 className="text-xs font-bold tracking-wide text-ink3 uppercase">To review</h3>
          <ul className="mt-2 flex flex-col gap-2">
            {row.exceptionDetails.map((x, i) => (
              <li key={`${x.code}-${i}`} className="flex flex-col items-start gap-1 text-sm text-ink2">
                {/* What stops the lock is said in words as well as red. */}
                <StatusPill variant={BLOCKING_EXCEPTIONS.includes(x.code) ? 'bad' : 'warn'} size="sm">
                  {PAYROLL_EXCEPTION_LABEL[x.code] ?? x.code}
                  {BLOCKING_EXCEPTIONS.includes(x.code) ? ' · blocks the lock' : ''}
                </StatusPill>
                <span>{x.detail}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {row.lopDates.length > 0 && (
        <section aria-label="Loss of pay">
          <h3 className="text-xs font-bold tracking-wide text-ink3 uppercase">Loss of pay · {row.lopDays} {row.lopDays === 1 ? 'day' : 'days'}</h3>
          <ul className="mt-2 divide-y divide-line rounded-card border border-line text-sm">
            {row.lopDates.map((d) => (
              <li key={`${d.date}-${d.source}`} className="flex items-center justify-between gap-3 px-4 py-2">
                <span className="text-ink2">{formatDate(parseISODate(d.date))}</span>
                <span className="text-ink">
                  {LOP_SOURCE[d.source]}
                  {d.halfDays === 1 ? ' · half day' : ''}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <Lines title="Earnings" lines={row.earningLines} totalLabel="Gross" total={row.gross} />
      <Lines title="Deductions" lines={row.deductionLines} totalLabel="Total deductions" total={deductions} />
      <div className="rounded-card bg-hr-tint p-4 ring-1 ring-hr/20 ring-inset">
        <p className="text-xs font-semibold text-ink2">Net pay</p>
        <p className="text-3xl font-extrabold text-ink tabular-nums" data-testid="hr-payslip-net">
          {formatPay(row.net)}
        </p>
        <p className="mt-1 text-xs text-ink3">
          Gross {formatPay(row.gross)} − deductions {formatPay(deductions)} = {formatPay(row.net)}
        </p>
      </div>
      {canManage && <BankBlock key={row.staffId} staffId={row.staffId} name={row.staffName} />}
    </div>
  )
}

/** The person's salary account: masked, with "Show number" (the server records who looked) and an edit form. */
function BankBlock({ staffId, name }: { staffId: string; name: string }) {
  useLiveData()
  const { saveBankAccount, revealBankAccount } = usePayrollActions()
  const account = cachedBank(staffId)
  const [editing, setEditing] = useState(false)
  // The full number lives here only, until this panel closes or another row opens.
  const [shown, setShown] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [tried, setTried] = useState(false)
  const [form, setForm] = useState({ holderName: '', bankName: '', ifsc: '', accountNumber: '' })
  // A number on screen goes when the panel closes or another row opens (this block unmounts), and after a minute.
  useEffect(() => {
    if (!shown) return
    const timer = window.setTimeout(() => setShown(null), 60_000)
    return () => window.clearTimeout(timer)
  }, [shown])
  const blank = { holderName: '', bankName: '', ifsc: '', accountNumber: '' }
  /** Leaves the form: nothing typed (an account number least of all) stays in memory. */
  function cancelEdit() {
    setEditing(false)
    setTried(false)
    setForm(blank)
  }

  if (!bankLoaded()) return null

  const errors = {
    holderName: form.holderName.trim() ? '' : "Enter the account holder's name.",
    bankName: form.bankName.trim() ? '' : 'Enter the bank.',
    ifsc: IFSC.test(form.ifsc) ? '' : 'An IFSC code looks like HDFC0001234.',
    accountNumber: BANK_ACCOUNT_NUMBER.test(form.accountNumber) ? '' : 'An account number is 9 to 18 digits.',
  }

  function startEdit() {
    // The number is never prefilled: changing an account means typing its number again.
    setForm({ holderName: account?.holderName ?? name, bankName: account?.bankName ?? '', ifsc: account?.ifsc ?? '', accountNumber: '' })
    setTried(false)
    setEditing(true)
  }

  async function save() {
    setTried(true)
    if (Object.values(errors).some(Boolean) || busy) return
    setBusy(true)
    try {
      await saveBankAccount(staffId, { holderName: form.holderName.trim(), bankName: form.bankName.trim(), ifsc: form.ifsc, accountNumber: form.accountNumber })
      setEditing(false)
      setShown(null)
      setForm({ holderName: '', bankName: '', ifsc: '', accountNumber: '' })
      toast.success('Bank account saved', { description: `${name} · it is used from the next calculation` })
    } catch (error) {
      toast.error('Bank account not saved', { description: actionErrorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  async function show() {
    if (busy) return
    setBusy(true)
    try {
      setShown(await revealBankAccount(staffId))
    } catch (error) {
      toast.error("Couldn't show the number", { description: actionErrorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  const field = (id: keyof typeof form, label: string, props: React.ComponentProps<typeof Input> = {}) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`bank-${id}`} className="text-ink2">
        {label}
      </Label>
      <Input
        id={`bank-${id}`}
        value={form[id]}
        onChange={(e) => setForm((f) => ({ ...f, [id]: id === 'ifsc' ? e.target.value.toUpperCase().slice(0, 11) : id === 'accountNumber' ? e.target.value.replace(/\D/g, '').slice(0, 18) : e.target.value.slice(0, 120) }))}
        aria-invalid={(tried && Boolean(errors[id])) || undefined}
        autoComplete="off"
        {...props}
      />
      {tried && errors[id] && <p className="text-xs font-medium text-bad">{errors[id]}</p>}
    </div>
  )

  return (
    <section aria-label="Bank account" className="rounded-card border border-line">
      <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
        <h3 className="text-xs font-bold tracking-wide text-ink3 uppercase">Bank account</h3>
        {!editing && (
          <Button variant="ghost" size="sm" onClick={startEdit}>
            {account ? 'Change' : 'Add bank account'}
          </Button>
        )}
      </header>
      {editing ? (
        <div className="flex flex-col gap-3 px-4 py-3">
          {field('holderName', 'Account holder')}
          {field('bankName', 'Bank')}
          {field('ifsc', 'IFSC code', { placeholder: 'HDFC0001234' })}
          {field('accountNumber', 'Account number', { inputMode: 'numeric' })}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={cancelEdit}>
              Cancel
            </Button>
            <Button disabled={busy} onClick={() => void save()}>
              Save bank account
            </Button>
          </div>
        </div>
      ) : account ? (
        <dl className="px-4 py-3 text-sm">
          <div className="flex justify-between gap-3 py-1">
            <dt className="text-ink3">Holder</dt>
            <dd className="text-ink">{account.holderName}</dd>
          </div>
          <div className="flex justify-between gap-3 py-1">
            <dt className="text-ink3">Bank</dt>
            <dd className="text-ink">
              {account.bankName} · {account.ifsc}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3 py-1">
            <dt className="text-ink3">Account</dt>
            <dd className="flex items-center gap-2 text-ink tabular-nums">
              {shown ?? maskAccount(account.accountLast4)}
              {shown ? (
                <Button variant="ghost" size="sm" onClick={() => setShown(null)}>
                  Hide
                </Button>
              ) : (
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => void show()}>
                  Show number
                </Button>
              )}
            </dd>
          </div>
          <p className="pt-1 text-xs text-ink3">Showing the number is recorded in the audit log.</p>
        </dl>
      ) : (
        <p className="px-4 py-3 text-sm text-ink2">No bank account on file: this person is left out of the bank transfer sheet.</p>
      )}
    </section>
  )
}
