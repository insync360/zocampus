import { useState } from 'react'
import { addMonths, monthLabel, PAY_MAX_PAISE } from '@shared/payroll'
import type { ApiTdsRow } from '@shared/statutory'
import { useLiveData } from '@/store'
import { usePayrollCache } from '@/store/payrollCache'
import { actionErrorMessage } from '@/data/people/actions'
import { cachedOpenMonth, cachedPayrollRuns, formatPay } from '@/data/payroll/read'
import { useStatutoryActions, useTdsMonth } from '@/data/statutory/hooks'
import { DataTable, Dialog, EmptyState, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

const rupees = (paise: number) => formatPay(paise / 100)

/**
 * TDS by hand (Prompt 30): what each person's payslip takes in the month payroll is being worked on. An amount
 * entered for the month replaces the standing monthly amount on the person's salary structure; nothing is worked out.
 */
export function StatutoryTds() {
  useLiveData()
  // The month the office is working on: the open run's, else the next to run; else the month after the latest run.
  const latest = cachedPayrollRuns().filter((r) => r.apiId).at(-1)
  const current = usePayrollCache((s) => s.currentMonth)
  const open = cachedOpenMonth()
  const month = latest?.status === 'processed' && open === latest.month ? addMonths(latest.month, 1) : (open ?? current ?? undefined)
  const query = useTdsMonth(month)
  const [editing, setEditing] = useState<ApiTdsRow | null>(null)
  const data = query.data
  if (!month) return null

  const columns: Column<ApiTdsRow>[] = [
    {
      id: 'staff',
      header: 'Staff',
      accessor: (r) => r.staff.name,
      sortable: true,
      hideable: false,
      cell: (r) => (
        <span>
          <span className="block font-semibold text-ink">{r.staff.name}</span>
          <span className="block text-xs text-ink3">{r.staff.employeeId}</span>
        </span>
      ),
    },
    { id: 'standing', header: 'Standing amount', accessor: (r) => r.standingPaise, align: 'right', sortable: true, cell: (r) => <span className="tabular-nums">{rupees(r.standingPaise)}</span> },
    {
      id: 'entered',
      header: `Entered for ${monthLabel(month)}`,
      accessor: (r) => r.enteredPaise ?? -1,
      align: 'right',
      sortable: true,
      cell: (r) =>
        r.enteredPaise === null ? (
          <span className="text-ink3">None</span>
        ) : (
          <span className="inline-flex items-center gap-2">
            <StatusPill variant="neutral" size="sm">
              Entered
            </StatusPill>
            <span className="tabular-nums">{rupees(r.enteredPaise)}</span>
          </span>
        ),
    },
    { id: 'amount', header: 'Payslip takes', accessor: (r) => r.amountPaise, align: 'right', sortable: true, cell: (r) => <span className="font-semibold tabular-nums">{rupees(r.amountPaise)}</span> },
    {
      id: 'actions',
      header: '',
      align: 'right',
      hideable: false,
      cell: (r) =>
        data?.editable ? (
          <Button size="sm" variant="ghost" onClick={() => setEditing(r)}>
            Enter TDS
          </Button>
        ) : null,
    },
  ]

  return (
    <section aria-labelledby="tds-title" className="flex flex-col gap-2">
      <h2 id="tds-title" className="text-base font-bold text-ink">
        TDS for {monthLabel(month)}
      </h2>
      <p className="text-sm text-ink3">
        TDS is entered by hand: School OS does not work tax out. An amount entered for the month replaces the standing amount on the person's salary structure for that month only.
        {data && !data.editable && ` ${monthLabel(month)} is locked: nothing in it changes.`}
      </p>
      <DataTable
        label="TDS by month"
        data={data?.rows ?? []}
        columns={columns}
        getRowId={(r) => r.staff.id}
        defaultDensity="dense"
        pageSize={10}
        emptyState={<EmptyState compact module="hr" title={query.isPending ? 'Loading…' : 'Nobody has a salary structure'} description="Assign salary structures first: TDS is entered per person." />}
      />
      {editing && <TdsDialog key={editing.staff.id} row={editing} month={month} onClose={() => setEditing(null)} />}
    </section>
  )
}

function TdsDialog({ row, month, onClose }: { row: ApiTdsRow; month: string; onClose: () => void }) {
  const { saveTds } = useStatutoryActions()
  const [amount, setAmount] = useState(row.enteredPaise === null ? '' : String(row.enteredPaise / 100))
  const [busy, setBusy] = useState(false)
  const paise = amount === '' ? null : Math.round(Number(amount) * 100)
  const valid = paise !== null && Number.isSafeInteger(paise) && paise >= 0 && paise <= PAY_MAX_PAISE

  async function save(value: number | null) {
    if (busy) return
    setBusy(true)
    try {
      await saveTds(row.staff.id, { month, amountPaise: value })
      toast.success(value === null ? 'TDS entry removed' : 'TDS entered', {
        description: `${row.staff.name} · ${monthLabel(month)} · ${rupees(value ?? row.standingPaise)}${value === null ? ' (standing amount)' : ''}`,
      })
      onClose()
    } catch (e) {
      toast.error('TDS not saved', { description: actionErrorMessage(e) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`TDS for ${monthLabel(month)}`}
      description={`${row.staff.name} · standing amount ${rupees(row.standingPaise)} a month`}
      footer={
        <>
          {row.enteredPaise !== null && (
            <Button variant="outline" disabled={busy} onClick={() => void save(null)}>
              Use the standing amount
            </Button>
          )}
          <Button disabled={busy || !valid} onClick={() => void save(paise)}>
            Enter TDS
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="tds-amount" className="text-ink2">
          TDS this month (₹)
        </Label>
        <Input id="tds-amount" inputMode="decimal" value={amount} autoComplete="off" onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, '').slice(0, 12))} />
        <p className="text-xs text-ink3">Enter 0 for no TDS this month. If payroll for the month is already calculated, calculate it again before locking.</p>
      </div>
    </Dialog>
  )
}
