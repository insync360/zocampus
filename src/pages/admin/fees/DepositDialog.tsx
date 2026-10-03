import { useState, type FormEvent } from 'react'
import { Landmark } from 'lucide-react'
import { formatINR } from '@/lib/format'
import { newIdempotencyKey } from '@/lib/api'
import { actionErrorMessage } from '@/data/people/actions'
import { useCounterActions } from '@/data/fees/counter-actions'
import { feesToday } from '@/data/fees/counter-read'
import { COUNTER_LIMITS } from '@shared/fee-counter'
import { Dialog, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

interface DepositDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  closingId: string
  slipNo: string
  /** The closed day (a deposit can't be dated before it). */
  closedOn: string
  /** Still to deposit, in rupees. */
  left: number
}

/** Matches a bank deposit to a day's closing (API sessions, Prompt 17): the day it went in, the amount, the bank's slip. */
export function DepositDialog({ open, onOpenChange, ...rest }: DepositDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Record bank deposit" description={`Against deposit slip ${rest.slipNo}`}>
      {/* A fresh form (and idempotency key) each time it opens. */}
      {open && <DepositForm {...rest} onDone={() => onOpenChange(false)} />}
    </Dialog>
  )
}

function DepositForm({ closingId, closedOn, left, onDone }: Omit<DepositDialogProps, 'open' | 'onOpenChange' | 'slipNo'> & { onDone: () => void }) {
  const { recordDeposit } = useCounterActions()
  const today = feesToday()
  const [key] = useState(newIdempotencyKey)
  const [depositedOn, setDepositedOn] = useState(today)
  const [amountText, setAmountText] = useState(String(left))
  const [reference, setReference] = useState('')
  const [touched, setTouched] = useState(false)
  const [saving, setSaving] = useState(false)
  const amount = Number(amountText || 0)
  const errors = {
    amount: !amount ? 'Enter the amount deposited.' : amount > left ? `Only ${formatINR(left)} is still to deposit.` : '',
    date: !depositedOn || depositedOn < closedOn || depositedOn > today ? 'Pick a day from the closing to today.' : '',
    reference: !reference.trim() ? 'Enter the bank’s slip or challan number.' : '',
  }
  const valid = !errors.amount && !errors.date && !errors.reference

  async function submit(e: FormEvent) {
    e.preventDefault()
    setTouched(true)
    if (!valid || saving) return
    setSaving(true)
    try {
      await recordDeposit(closingId, { depositedOn, amount, reference }, key)
      toast.success('Bank deposit recorded', { description: `${formatINR(amount)} · ${reference.trim()}` })
      onDone()
    } catch (error) {
      toast.error('Could not record the deposit', { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="deposit-on" className="text-ink2">
            Deposited on
          </Label>
          <Input
            id="deposit-on"
            type="date"
            min={closedOn}
            max={today}
            value={depositedOn}
            onChange={(e) => setDepositedOn(e.target.value)}
            aria-invalid={Boolean(touched && errors.date)}
          />
          {touched && errors.date && <p className="text-xs font-medium text-bad">{errors.date}</p>}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="deposit-amount" className="text-ink2">
            Amount (₹)
          </Label>
          <Input
            id="deposit-amount"
            inputMode="numeric"
            autoComplete="off"
            value={amountText}
            onChange={(e) => setAmountText(e.target.value.replace(/\D/g, '').slice(0, 9))}
            aria-invalid={Boolean(touched && errors.amount)}
          />
          {touched && errors.amount && <p className="text-xs font-medium text-bad">{errors.amount}</p>}
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="deposit-ref" className="text-ink2">
          Bank slip or challan number
        </Label>
        <Input
          id="deposit-ref"
          autoComplete="off"
          value={reference}
          onChange={(e) => setReference(e.target.value.slice(0, COUNTER_LIMITS.depositReference))}
          aria-invalid={Boolean(touched && errors.reference)}
        />
        {touched && errors.reference && <p className="text-xs font-medium text-bad">{errors.reference}</p>}
      </div>
      <Button type="submit" className="w-full" disabled={saving}>
        <Landmark />
        Record bank deposit
      </Button>
    </form>
  )
}
