import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Download, Printer } from 'lucide-react'
import { amountInWords, formatDate, formatMonthYear, parseISODate } from '@/lib/format'
import { formatPay } from '@/data/payroll/read'
import { useT } from '@/i18n'
import { getPayslipsFor, type LineItem, type PayslipView } from '@/mock'
import { DataTable, EmptyState, MoneyText, SidePanel, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { useLiveData } from '@/store'
import { useDataSource } from '@/data/source'
import { rememberedSchool } from '@/lib/api'
import type { CachedPayslip } from '@/store/payrollCache'

/** Payslips by month; a row opens the breakdown with Print and Download. */
export function PayslipsTab({ staffId }: { staffId: string }) {
  const t = useT('me')
  const c = useT('common')
  const navigate = useNavigate()
  useLiveData()
  // Prompt 29: a real session lists the person's own published payslips from the API (never the mock's).
  const fromApi = useDataSource() === 'api'
  const slips = getPayslipsFor(staffId)
  const [openId, setOpenId] = useState<string | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)
  const selected = slips.find((p) => p.id === openId)

  const columns: Column<PayslipView>[] = [
    {
      id: 'month',
      header: t('pay.col.month'),
      sortable: true,
      accessor: (p) => p.month,
      hideable: false,
      cell: (p) => <span className="font-semibold text-ink">{formatMonthYear(p.month)}</span>,
    },
    { id: 'gross', header: t('pay.col.gross'), align: 'right', sortable: true, accessor: (p) => p.gross, cell: (p) => (Number.isInteger(p.gross) ? <MoneyText amount={p.gross} tone="muted" /> : <span className="text-ink3 tabular-nums">{formatPay(p.gross)}</span>) },
    {
      id: 'deductions',
      header: t('pay.col.deductions'),
      align: 'right',
      sortable: true,
      accessor: (p) => p.totalDeductions,
      cell: (p) => (Number.isInteger(p.totalDeductions) ? <MoneyText amount={p.totalDeductions} tone="muted" /> : <span className="text-ink3 tabular-nums">{formatPay(p.totalDeductions)}</span>),
    },
    { id: 'net', header: t('pay.col.net'), align: 'right', sortable: true, accessor: (p) => p.net, cell: (p) => (Number.isInteger(p.net) ? <MoneyText amount={p.net} /> : <span className="font-semibold text-ink tabular-nums">{formatPay(p.net)}</span>) },
    { id: 'paid', header: t('pay.col.paid'), width: '160px', cell: (p) => <span className="whitespace-nowrap text-ink2">{formatDate(parseISODate(p.paidOn))}</span> },
    {
      id: 'status',
      header: t('col.status'),
      width: '130px',
      cell: () => (
        <StatusPill size="sm" variant="good">
          {t('pay.paid')}
        </StatusPill>
      ),
    },
  ]

  // The PDF keeps an English file name in every language.
  const fileName = (month: string) => `Payslip-${formatMonthYear(month, 'en').replace(' ', '-')}.pdf` // i18n-ignore

  return (
    <>
      <DataTable
        label={t('pay.tableLabel')}
        data={slips}
        columns={columns}
        getRowId={(p) => p.id}
        onRowClick={(p) => {
          setOpenId(p.id)
          setPanelOpen(true)
        }}
        pagination={false}
        controls={false}
        toolbar={<p className="pt-2 text-sm text-ink3">{t('pay.toolbar')}</p>}
        emptyState={<EmptyState compact module="hr" title={t('pay.empty.title')} description={t('pay.empty.desc')} />}
      />
      {selected && (
        <SidePanel
          open={panelOpen}
          onOpenChange={setPanelOpen}
          title={t('pay.title', { month: formatMonthYear(selected.month) })}
          description={t('pay.paidOn', { date: formatDate(parseISODate(selected.paidOn), { year: true }) })}
          footer={
            <>
              <Button variant="outline" onClick={() => navigate(`/print/payslip/${selected.id}`)}>
                <Printer />
                {c('print')}
              </Button>
              <Button
                onClick={() => {
                  // The mock only says so; a real payslip opens ready to print or save as a PDF (a new tab, so this
                  // page stays). Locally the school rides on ?school= (a new tab starts without this tab's memory).
                  const school = rememberedSchool()
                  if (fromApi) window.open(`/print/payslip/${selected.id}?print=1${school ? `&school=${school}` : ''}`, '_blank', 'noopener')
                  else toast.success(t('pay.downloaded'), { description: fileName(selected.month) })
                }}
              >
                <Download />
                {t('pay.download')}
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
  const t = useT('me')
  // A real payslip says how many of the month's days were paid when any were lost.
  const days = 'lopDates' in slip ? (slip as CachedPayslip) : undefined
  return (
    <div className="flex flex-col gap-5" data-testid="payslip-breakdown">
      {days && days.lopDays > 0 && (
        <p className="rounded-card bg-paper2 px-4 py-2.5 text-sm text-ink2" data-testid="payslip-lop">
          {t('pay.daysPaid', { paid: days.daysPaid, total: days.monthDays })} · {t('pay.lop', { days: days.lopDays })}
        </p>
      )}
      <Lines title={t('pay.earnings')} items={slip.earnings} totalLabel={t('pay.col.gross')} total={slip.gross} testId="gross" />
      <Lines title={t('pay.col.deductions')} items={slip.deductions} totalLabel={t('pay.totalDeductions')} total={slip.totalDeductions} testId="deductions" />
      <div className="rounded-card bg-fin-tint p-4 ring-1 ring-fin/20 ring-inset">
        <p className="text-xs font-semibold text-ink2">{t('pay.col.net')}</p>
        <p className="text-3xl font-extrabold text-fin tabular-nums" data-testid="payslip-net">
          {formatPay(slip.net)}
        </p>
        {/* Amount in words stays English in every language, as printed on Indian payslips (src/lib/format.ts). */}
        <p className="mt-1 text-xs text-ink3">{amountInWords(slip.net)}</p>
      </div>
      <p className="text-xs text-ink3">
        {t('pay.equation', { gross: formatPay(slip.gross), deductions: formatPay(slip.totalDeductions), net: formatPay(slip.net) })}
      </p>
    </div>
  )
}

function Lines({ title, items, totalLabel, total, testId }: { title: string; items: LineItem[]; totalLabel: string; total: number; testId: string }) {
  return (
    <section>
      <h3 className="text-xs font-bold tracking-wide text-ink3 uppercase">{title}</h3>
      <dl className="mt-2 divide-y divide-line rounded-card border border-line" data-testid={`payslip-${testId}-lines`}>
        {items.map((i, n) => (
          <div key={`${i.name}-${n}`} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
            <dt className="min-w-0 text-ink2">{i.name}</dt>
            <dd className="shrink-0 font-medium text-ink tabular-nums">{formatPay(i.amount)}</dd>
          </div>
        ))}
        <div className="flex items-center justify-between gap-3 bg-paper2 px-4 py-2.5 text-sm">
          <dt className="min-w-0 font-bold text-ink">{totalLabel}</dt>
          <dd className="shrink-0 font-bold text-ink tabular-nums" data-testid={`payslip-${testId}`}>
            {formatPay(total)}
          </dd>
        </div>
      </dl>
    </section>
  )
}
