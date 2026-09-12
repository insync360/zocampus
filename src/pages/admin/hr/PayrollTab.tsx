import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { FileDown, FileSpreadsheet, FileText, Lock } from 'lucide-react'
import { formatDate, formatINR, formatMonthYear, parseISODate } from '@/lib/format'
import { daysInMonth, getPayrollRows, getPayrollRun, getStaff, getWorkingDays, payrollTotals, STAFF_BANK, type PayrollRow } from '@/mock'
import { useDataStore, useSession } from '@/store'
import { BestOnLarger, DataTable, Dialog, MoneyText, SidePanel, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { OPEN_MONTH } from './meta'

const money = (n: number) => (n ? <MoneyText amount={n} className="font-medium" /> : <span className="text-ink3">—</span>)

/**
 * Payroll run: month selector (July and August processed, September to run), the salary register with exceptions,
 * Preview → "Approve and lock", "Generate payslips", the bank transfer sheet and the Tally export. Processed months are read-only.
 */
export function PayrollTab() {
  const navigate = useNavigate()
  const user = useSession((s) => s.currentUser)
  const runs = useDataStore((s) => s.payrollRuns)
  const lockPayroll = useDataStore((s) => s.lockPayroll)
  const markPayslipsGenerated = useDataStore((s) => s.markPayslipsGenerated)
  const [month, setMonth] = useState(OPEN_MONTH)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [progress, setProgress] = useState(0)
  const [slipOf, setSlipOf] = useState<{ row?: PayrollRow; open: boolean }>({ open: false })

  const run = getPayrollRun(month)
  const processed = run?.status === 'processed'
  const rows = getPayrollRows(month)
  const totals = payrollTotals(rows)
  const withExceptions = rows.filter((r) => r.exceptions.length)
  const label = formatMonthYear(month)
  const withBank = rows.filter((r) => STAFF_BANK[r.staffId])

  // "Generate payslips": a short progress bar, then the payslips are ready.
  useEffect(() => {
    if (!generating) return
    const timer = setInterval(() => setProgress((p) => Math.min(100, p + 20)), 250)
    return () => clearInterval(timer)
  }, [generating])
  useEffect(() => {
    if (!generating || progress < 100) return
    markPayslipsGenerated(month)
    setGenerating(false)
    toast.success('Payslips generated', { description: `${rows.length} payslips · ${label} · staff can see them on their Me page` })
  }, [generating, progress, markPayslipsGenerated, month, rows.length, label])

  function approveAndLock() {
    lockPayroll(month, rows, user?.id ?? '')
    setPreviewOpen(false)
    toast.success(`${label} payroll locked`, { description: `${rows.length} staff · net ${formatINR(totals.net)}` })
  }

  const columns: Column<PayrollRow>[] = [
    {
      id: 'staff',
      header: 'Staff',
      accessor: (r) => getStaff(r.staffId)?.name,
      sortable: true,
      hideable: false,
      cell: (r) => {
        const s = getStaff(r.staffId)
        return (
          <span className="block min-w-44">
            <span className="block font-semibold text-ink">{s?.name}</span>
            <span className="block text-xs text-ink3">
              {s?.employeeId} · {s?.designation}
            </span>
          </span>
        )
      },
    },
    { id: 'days', header: 'Days paid', align: 'right', accessor: (r) => r.daysPaid, sortable: true, cell: (r) => <span className="tabular-nums">{r.daysPaid}</span> },
    {
      id: 'lop',
      header: 'LOP',
      align: 'right',
      accessor: (r) => r.lopDays,
      sortable: true,
      cell: (r) => (r.lopDays ? <span className="font-semibold text-ink tabular-nums">{r.lopDays}</span> : <span className="text-ink3">0</span>),
    },
    { id: 'basic', header: 'Basic', align: 'right', accessor: (r) => r.basic, sortable: true, cell: (r) => money(r.basic) },
    { id: 'allowances', header: 'Allowances', align: 'right', accessor: (r) => r.allowances, cell: (r) => money(r.allowances) },
    { id: 'reimb', header: 'Reimbursements', align: 'right', accessor: (r) => r.reimbursements, cell: (r) => money(r.reimbursements) },
    { id: 'gross', header: 'Gross', align: 'right', accessor: (r) => r.gross, sortable: true, cell: (r) => <MoneyText amount={r.gross} /> },
    { id: 'pf', header: 'PF', align: 'right', accessor: (r) => r.pf, cell: (r) => money(r.pf) },
    { id: 'esi', header: 'ESI', align: 'right', accessor: (r) => r.esi, cell: (r) => money(r.esi) },
    { id: 'pt', header: 'PT', align: 'right', accessor: (r) => r.pt, cell: (r) => money(r.pt) },
    { id: 'tds', header: 'TDS', align: 'right', accessor: (r) => r.tds, cell: (r) => money(r.tds) },
    { id: 'other', header: 'Other', align: 'right', accessor: (r) => r.other, cell: (r) => money(r.other) },
    { id: 'net', header: 'Net pay', align: 'right', accessor: (r) => r.net, sortable: true, hideable: false, cell: (r) => <MoneyText amount={r.net} className="font-bold" /> },
    {
      id: 'flags',
      header: 'Exceptions',
      accessor: (r) => r.exceptions.length,
      sortable: true,
      cell: (r) =>
        r.exceptions.length ? (
          <span className="flex flex-col items-start gap-1">
            {r.exceptions.map((x) => (
              <StatusPill key={x} variant="warn" size="sm">
                {x}
              </StatusPill>
            ))}
          </span>
        ) : (
          <span className="text-ink3">—</span>
        ),
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <BestOnLarger className="mb-0" what="A payroll run shows eleven money columns per person." />
      <div className="flex flex-wrap items-center gap-3">
        <Select value={month} onValueChange={setMonth}>
          <SelectTrigger aria-label="Payroll month" className="w-64 bg-paper font-semibold">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {runs.map((r) => (
              <SelectItem key={r.month} value={r.month}>
                {formatMonthYear(r.month)} · {r.status === 'processed' ? 'processed' : 'to run'}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {processed ? <StatusPill variant="good">Processed</StatusPill> : <StatusPill variant="warn">Not run yet</StatusPill>}
        <span className="text-sm text-ink3">
          {getWorkingDays(month)} working days · {daysInMonth(month)} paid days
          {processed && run?.lockedOn && ` · locked ${formatDate(parseISODate(run.lockedOn))} by ${getStaff(run.lockedBy ?? '')?.name ?? 'the office'}`}
          {processed && run?.paidOn && ` · paid on ${formatDate(parseISODate(run.paidOn))}`}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {processed ? (
            <>
              {!run?.payslipsOn && (
                <Button
                  onClick={() => {
                    setProgress(0)
                    setGenerating(true)
                  }}
                >
                  <FileText />
                  Generate payslips
                </Button>
              )}
              <Button
                variant="outline"
                onClick={() =>
                  toast.success('Bank transfer sheet downloaded', {
                    description: `${withBank.length} transfers · ${formatINR(withBank.reduce((s, r) => s + r.net, 0))}${rows.length > withBank.length ? ` · ${rows.length - withBank.length} without bank details, pay by cheque` : ''}`,
                  })
                }
              >
                <FileSpreadsheet />
                Bank transfer sheet (Excel)
              </Button>
              <Button variant="outline" onClick={() => toast.success('Exported to Tally', { description: `Salary journal · ${label}` })}>
                <FileDown />
                Export to Tally
              </Button>
            </>
          ) : (
            <Button onClick={() => setPreviewOpen(true)}>Preview</Button>
          )}
        </div>
      </div>

      {generating && (
        <div className="rounded-card border border-line bg-paper px-4 py-3" role="status" aria-live="polite">
          <p className="text-sm font-semibold text-ink">Generating payslips… {progress}%</p>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-hr-tint ring-1 ring-hr/15 ring-inset">
            <div className="h-full rounded-full bg-hr transition-[width]" style={{ width: `${progress}%` }} />
          </div>
        </div>
      )}
      {processed && run?.payslipsOn && (
        <p className="text-sm text-ink2">
          Payslips generated {formatDate(parseISODate(run.payslipsOn))}. {processed ? 'This month is locked and read-only.' : ''}
        </p>
      )}
      {!processed && withExceptions.length > 0 && (
        <p className="text-sm text-ink2">
          <span className="font-semibold text-ink">{withExceptions.length} exceptions</span> to review before locking. LOP comes from staff attendance and leave
          that isn't approved; holidays don't count.
        </p>
      )}

      <DataTable
        label={`Payroll for ${label}`}
        data={rows}
        columns={columns}
        getRowId={(r) => r.staffId}
        onRowClick={(r) => setSlipOf({ row: r, open: true })}
        defaultDensity="dense"
        pagination={false}
        maxHeight="min(64vh, 640px)"
        footerRow={{
          staff: `${totals.headcount} staff`,
          basic: <MoneyText amount={totals.basic} />,
          allowances: <MoneyText amount={totals.allowances} />,
          reimb: <MoneyText amount={totals.reimbursements} />,
          gross: <MoneyText amount={totals.gross} />,
          pf: <MoneyText amount={totals.pf} />,
          esi: <MoneyText amount={totals.esi} />,
          pt: <MoneyText amount={totals.pt} />,
          tds: <MoneyText amount={totals.tds} />,
          other: <MoneyText amount={totals.other} />,
          net: <MoneyText amount={totals.net} className="font-extrabold" />,
        }}
      />
      <p className="text-xs text-ink3">Net pay = basic + allowances + reimbursements − PF − ESI − PT − TDS − other deductions. Click a row to see the payslip.</p>

      <Dialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        title={`${label} payroll`}
        description="Check the totals, then approve and lock the run. Locked months are read-only."
        footer={
          <>
            <Button variant="outline" onClick={() => setPreviewOpen(false)}>
              Cancel
            </Button>
            <Button onClick={approveAndLock}>
              <Lock />
              Approve and lock
            </Button>
          </>
        }
      >
        <dl className="grid grid-cols-2 gap-3">
          {(
            [
              ['Gross pay', formatINR(totals.gross)],
              ['Deductions', formatINR(totals.deductions)],
              ['Net pay', formatINR(totals.net)],
              ['Headcount', `${totals.headcount} staff`],
            ] as const
          ).map(([k, v]) => (
            <div key={k} className="rounded-card bg-paper2 px-4 py-3">
              <dt className="text-xs font-semibold text-ink3">{k}</dt>
              <dd className="text-xl font-extrabold text-ink tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
        {withExceptions.length > 0 && (
          <div className="mt-4">
            <p className="text-sm font-semibold text-ink">{withExceptions.length} exceptions</p>
            <ul className="mt-1 flex flex-col gap-1 text-sm text-ink2">
              {withExceptions.map((r) => (
                <li key={r.staffId}>
                  {getStaff(r.staffId)?.name}: {r.exceptions.join(', ')}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Dialog>

      <SidePanel
        open={slipOf.open}
        onOpenChange={(o) => setSlipOf((s) => ({ ...s, open: o }))}
        title={slipOf.row ? `${getStaff(slipOf.row.staffId)?.name} · ${label}` : 'Payslip'}
        description={slipOf.row ? `${slipOf.row.daysPaid} of ${daysInMonth(month)} days paid${slipOf.row.lopDays ? ` · ${slipOf.row.lopDays} LOP` : ''}` : undefined}
        footer={
          slipOf.row && (
            <>
              <Button variant="outline" onClick={() => navigate(`/admin/staff/${slipOf.row?.staffId}`)}>
                Staff profile
              </Button>
              <Button onClick={() => toast.success('Payslip downloaded', { description: `${getStaff(slipOf.row?.staffId ?? '')?.name} · ${label}` })}>
                <FileDown />
                Download payslip
              </Button>
            </>
          )
        }
      >
        {slipOf.row && <PayslipLines row={slipOf.row} />}
      </SidePanel>
    </div>
  )
}

function PayslipLines({ row }: { row: PayrollRow }) {
  const deductions = row.pf + row.esi + row.pt + row.tds + row.other
  const line = (label: string, amount: number) => (
    <div key={label} className="flex items-center justify-between px-4 py-2.5 text-sm">
      <dt className="text-ink2">{label}</dt>
      <dd className="font-medium text-ink tabular-nums">{formatINR(amount)}</dd>
    </div>
  )
  return (
    <div className="flex flex-col gap-5">
      <section>
        <h3 className="text-xs font-bold tracking-wide text-ink3 uppercase">Earnings</h3>
        <dl className="mt-2 divide-y divide-line rounded-card border border-line">
          {line('Basic', row.basic)}
          {line('Allowances (HRA, DA, transport)', row.allowances)}
          {row.reimbursements > 0 && line('Reimbursements', row.reimbursements)}
          <div className="flex items-center justify-between bg-paper2 px-4 py-2.5 text-sm font-bold text-ink">
            <dt>Gross</dt>
            <dd className="tabular-nums">{formatINR(row.gross)}</dd>
          </div>
        </dl>
      </section>
      <section>
        <h3 className="text-xs font-bold tracking-wide text-ink3 uppercase">Deductions</h3>
        <dl className="mt-2 divide-y divide-line rounded-card border border-line">
          {line('Provident fund', row.pf)}
          {row.esi > 0 && line('ESI', row.esi)}
          {line('Professional tax', row.pt)}
          {row.tds > 0 && line('TDS', row.tds)}
          {row.other > 0 && line('Other deductions', row.other)}
          <div className="flex items-center justify-between bg-paper2 px-4 py-2.5 text-sm font-bold text-ink">
            <dt>Total deductions</dt>
            <dd className="tabular-nums">{formatINR(deductions)}</dd>
          </div>
        </dl>
      </section>
      <div className="rounded-card bg-hr-tint p-4 ring-1 ring-hr/20 ring-inset">
        <p className="text-xs font-semibold text-ink2">Net pay</p>
        <p className="text-3xl font-extrabold text-ink tabular-nums" data-testid="hr-payslip-net">
          {formatINR(row.net)}
        </p>
        <p className="mt-1 text-xs text-ink3">
          Gross {formatINR(row.gross)} − deductions {formatINR(deductions)} = {formatINR(row.gross - deductions)}
        </p>
      </div>
    </div>
  )
}
