import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Download, Printer } from 'lucide-react'
import { amountInWords, formatDate, formatINR, formatMonthYear, parseISODate } from '@/lib/format'
import { getPayslipsFor, type LineItem, type PayslipView } from '@/mock'
import { DataTable, EmptyState, MoneyText, SidePanel, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'

/** Payslips by month; a row opens the breakdown with Print and Download. */
export function PayslipsTab({ staffId }: { staffId: string }) {
  const navigate = useNavigate()
  const slips = getPayslipsFor(staffId)
  const [openId, setOpenId] = useState<string | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)
  const selected = slips.find((p) => p.id === openId)

  const columns: Column<PayslipView>[] = [
    { id: 'month', header: 'Month', sortable: true, accessor: (p) => p.month, hideable: false, cell: (p) => <span className="font-semibold text-ink">{formatMonthYear(p.month)}</span> },
    { id: 'gross', header: 'Gross', align: 'right', sortable: true, accessor: (p) => p.gross, cell: (p) => <MoneyText amount={p.gross} tone="muted" /> },
    { id: 'deductions', header: 'Deductions', align: 'right', sortable: true, accessor: (p) => p.totalDeductions, cell: (p) => <MoneyText amount={p.totalDeductions} tone="muted" /> },
    { id: 'net', header: 'Net pay', align: 'right', sortable: true, accessor: (p) => p.net, cell: (p) => <MoneyText amount={p.net} /> },
    { id: 'paid', header: 'Paid on', width: '150px', cell: (p) => <span className="whitespace-nowrap text-ink2">{formatDate(parseISODate(p.paidOn))}</span> },
    {
      id: 'status',
      header: 'Status',
      width: '100px',
      cell: () => (
        <StatusPill size="sm" variant="good">
          Paid
        </StatusPill>
      ),
    },
  ]

  return (
    <>
      <DataTable
        label="My payslips"
        data={slips}
        columns={columns}
        getRowId={(p) => p.id}
        onRowClick={(p) => {
          setOpenId(p.id)
          setPanelOpen(true)
        }}
        pagination={false}
        controls={false}
        toolbar={<p className="pt-2 text-sm text-ink3">Click a month to see the breakdown, print it or download it.</p>}
        emptyState={<EmptyState compact module="hr" title="No payslips yet" description="Your payslip appears here after the first salary run." />}
      />
      {selected && (
        <SidePanel
          open={panelOpen}
          onOpenChange={setPanelOpen}
          title={`Payslip · ${formatMonthYear(selected.month)}`}
          description={`Paid on ${formatDate(parseISODate(selected.paidOn), { year: true })}`}
          footer={
            <>
              <Button variant="outline" onClick={() => navigate(`/print/payslip/${selected.id}`)}>
                <Printer />
                Print
              </Button>
              <Button onClick={() => toast.success('Payslip downloaded', { description: `Payslip-${formatMonthYear(selected.month).replace(' ', '-')}.pdf` })}>
                <Download />
                Download payslip
              </Button>
            </>
          }
        >
          <PayslipBreakdown slip={selected} />
        </SidePanel>
      )}
    </>
  )
}

function PayslipBreakdown({ slip }: { slip: PayslipView }) {
  return (
    <div className="flex flex-col gap-5" data-testid="payslip-breakdown">
      <Lines title="Earnings" items={slip.earnings} totalLabel="Gross" total={slip.gross} testId="gross" />
      <Lines title="Deductions" items={slip.deductions} totalLabel="Total deductions" total={slip.totalDeductions} testId="deductions" />
      <div className="rounded-card bg-fin-tint p-4 ring-1 ring-fin/20 ring-inset">
        <p className="text-xs font-semibold text-ink2">Net pay</p>
        <p className="text-3xl font-extrabold text-fin tabular-nums" data-testid="payslip-net">
          {formatINR(slip.net)}
        </p>
        <p className="mt-1 text-xs text-ink3">{amountInWords(slip.net)}</p>
      </div>
      <p className="text-xs text-ink3">
        Gross {formatINR(slip.gross)} − deductions {formatINR(slip.totalDeductions)} = net pay {formatINR(slip.gross - slip.totalDeductions)}
      </p>
    </div>
  )
}

function Lines({ title, items, totalLabel, total, testId }: { title: string; items: LineItem[]; totalLabel: string; total: number; testId: string }) {
  return (
    <section>
      <h3 className="text-xs font-bold tracking-wide text-ink3 uppercase">{title}</h3>
      <dl className="mt-2 divide-y divide-line rounded-card border border-line" data-testid={`payslip-${testId}-lines`}>
        {items.map((i) => (
          <div key={i.name} className="flex items-center justify-between px-4 py-2.5 text-sm">
            <dt className="text-ink2">{i.name}</dt>
            <dd className="font-medium text-ink tabular-nums">{formatINR(i.amount)}</dd>
          </div>
        ))}
        <div className="flex items-center justify-between bg-paper2 px-4 py-2.5 text-sm">
          <dt className="font-bold text-ink">{totalLabel}</dt>
          <dd className="font-bold text-ink tabular-nums" data-testid={`payslip-${testId}`}>
            {formatINR(total)}
          </dd>
        </div>
      </dl>
    </section>
  )
}
