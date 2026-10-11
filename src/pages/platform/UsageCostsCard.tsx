import { useEffect, useState } from 'react'
import {
  formatPaise,
  INFRA_COST_LABEL,
  parseRupeesInput,
  type InfraCostCategory,
  type InfraCostLine,
  type UsageReport,
} from '@shared/usage'
import { formatMonthYear, formatNumber } from '@/lib/format'
import { ApiError } from '@/lib/api'
import { platformApi } from '@/lib/platformApi'
import { SectionCard, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Field } from '@/pages/admin/settings/shared'
import { formatInstant } from './platformUi'

const HINT: Record<InfraCostCategory, string> = {
  aws: 'The month’s AWS invoice total, before GST credits. Typed in from the bill: nothing here calls AWS.',
  other: 'Domain, email and tools: everything else that is shared by all schools.',
}

/** Where a line's amount comes from, in words. */
function sourceText(line: InfraCostLine, month: string): string {
  if (line.source === 'none') return 'Not entered yet: counted as ₹0.'
  const by = line.updatedBy ? ` by ${line.updatedBy}` : ''
  const when = line.updatedAt ? ` on ${formatInstant(line.updatedAt)}` : ''
  if (line.source === 'carried') {
    return `Carried forward from ${formatMonthYear(line.enteredFor ?? month, 'en')} (nothing was entered for ${formatMonthYear(month, 'en')}): an estimate until this month’s amount is entered.`
  }
  return `Entered for ${formatMonthYear(month, 'en')}${by}${when}.`
}

const rupees = (paise: number) => (paise / 100).toFixed(2).replace(/\.00$/, '')

/**
 * The month's shared running costs (Prompt 31; BILL-2): the owner types them in, support reads them, and the rule
 * that shares them across schools is written out. A closed month is read-only.
 */
export function UsageCostsCard({ report, canEdit, onSaved }: { report: UsageReport; canEdit: boolean; onSaved: (r: UsageReport) => void }) {
  const editable = canEdit && report.status === 'open'
  const monthLabel = formatMonthYear(report.month, 'en')
  return (
    <SectionCard title="Shared running costs" aside={`${monthLabel} · ${formatPaise(report.infraTotalPaise)} in all`}>
      <div className="grid gap-6 p-4 lg:grid-cols-2">
        {report.costs.map((line) => (
          <CostLine key={`${report.month}:${line.category}`} line={line} month={report.month} editable={editable} onSaved={onSaved} />
        ))}
      </div>
      <div className="border-t border-line p-4 text-sm text-ink2" data-testid="usage-rule">
        <p>
          <strong className="font-semibold text-ink">How it is shared.</strong>{' '}
          {report.allocationBasis === 'students'
            ? `The month’s total, ${formatPaise(report.infraTotalPaise)}, is split across the schools below in proportion to their active students (${formatNumber(report.totals.students)} in all), to the paisa, so the shares add up to the total exactly. A school with no students carries none of it.`
            : report.allocationBasis === 'equal'
              ? `No school below has students recorded, so the month’s total, ${formatPaise(report.infraTotalPaise)}, is split equally between them.`
              : `There is no school with usage this month, so the total, ${formatPaise(report.infraTotalPaise)}, is not shared with anyone.`}
        </p>
        <p className="mt-2">
          <strong className="font-semibold text-ink">Margin</strong> = revenue − messaging cost − infrastructure share. Once a school’s month is
          invoiced, its revenue is what the invoices charged before GST, after credit notes (an annual prepay is spread over its 12 months by the
          day). Until then it is an estimate: the full monthly price, not prorated, plus billed messaging, for a school being billed. Each row says
          which it shows. The demo school, training sandboxes and schools whose billing has not started earn nothing; their costs are still shown
          and counted in the platform total.
        </p>
        {!canEdit && <p className="mt-2">Only a platform owner enters costs and closes a month.</p>}
      </div>
    </SectionCard>
  )
}

function CostLine({ line, month, editable, onSaved }: { line: InfraCostLine; month: string; editable: boolean; onSaved: (r: UsageReport) => void }) {
  const initial = line.source === 'none' ? '' : rupees(line.amountPaise)
  const initialNote = line.source === 'entered' ? (line.note ?? '') : ''
  const [amount, setAmount] = useState(initial)
  const [note, setNote] = useState(initialNote)
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    setAmount(initial)
    setNote(initialNote)
    setError(undefined)
  }, [initial, initialNote])
  const label = INFRA_COST_LABEL[line.category]
  const id = `cost-${line.category}`
  // A carried amount is not this month's own entry yet, so saving it as it stands is a real change.
  const dirty = amount !== initial || note !== initialNote || (line.source === 'carried' && amount !== '')

  async function save() {
    const paise = parseRupeesInput(amount)
    if (paise === null) {
      setError('Enter an amount in rupees, up to ₹1,00,00,000 (paise allowed).')
      return
    }
    setSaving(true)
    try {
      onSaved(await platformApi.setInfraCost({ month, category: line.category, amountPaise: paise, note: note.trim() || undefined }))
      toast.success('Cost saved', { description: `${label} · ${formatMonthYear(month, 'en')} · ${formatPaise(paise)}` })
    } catch (e) {
      toast.error('Cost not saved', { description: e instanceof ApiError ? e.message : 'Try again.' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-3" data-testid={id}>
      <Field id={id} label={`${label} (₹)`} error={error} hint={HINT[line.category]}>
        {editable ? (
          <Input
            id={id}
            inputMode="decimal"
            value={amount}
            placeholder="0"
            onChange={(e) => (setAmount(e.target.value.replace(/[^\d.,]/g, '')), setError(undefined))}
            aria-invalid={Boolean(error)}
          />
        ) : (
          <p id={id} className="text-lg font-bold text-ink tabular-nums">
            {formatPaise(line.amountPaise)}
          </p>
        )}
      </Field>
      {editable && (
        <Field id={`${id}-note`} label="Note (optional)">
          <Input id={`${id}-note`} value={note} maxLength={300} placeholder="Invoice number, what it covers" onChange={(e) => setNote(e.target.value)} />
        </Field>
      )}
      {!editable && line.source === 'entered' && line.note && <p className="text-sm text-ink2">Note: {line.note}</p>}
      <p className="text-xs text-ink3">{sourceText(line, month)}</p>
      {editable && (
        <Button size="sm" disabled={!dirty || saving} onClick={() => void save()}>
          Save cost
        </Button>
      )}
    </div>
  )
}
