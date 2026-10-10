import { useState } from 'react'
import { Download } from 'lucide-react'
import { formatDate, formatDayMonth, formatINR, formatMonthYear, parseISODate } from '@/lib/format'
import { ESI_WAGE_LIMIT, FORM16, getStaff, getStatutory, payrollOpenMonth, PT_MONTHLY, type Form16Record } from '@/mock'
import { useLiveData } from '@/store'
import { useIsRealSchool } from '@/lib/schoolStatus'
import { usePayrollMonthStatus } from '@/data/payroll/loaders'
import { DataTable, EmptyState, FilterBar, StatusPill, toast, type Column, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { FORM16_STATUS } from './meta'

/** Statutory: this month's EPF, ESI, Professional Tax and TDS (from the payroll run), with challan data, and Form 16. */
/** Financial years with Form 16 records, newest first ("2025-26", "2024-25"). */
const FORM16_YEARS = [...new Set(FORM16.map((f) => f.fy))].sort().reverse()
/** Challans for the open month fall due in the following month: "15 Oct". */
const dueNextMonth = (openMonth: string, day: number) => {
  const [y, m] = openMonth.split('-').map(Number)
  return `Due by ${formatDayMonth(new Date(y, m, day))}`
}

export function StatutoryTab() {
  useLiveData()
  const [filters, setFilters] = useState<FilterValues>({ fy: FORM16_YEARS[0] })
  // The statutory side of payroll is Prompt 30's. Until then the figures here are read off the payroll month's
  // register (the demo school's from the API in a signed-in session), and a real school is told it isn't there yet:
  // it never sees the demo's Form 16 list or a made-up challan.
  const realSchool = useIsRealSchool()
  const OPEN_MONTH = payrollOpenMonth()
  usePayrollMonthStatus(OPEN_MONTH, !realSchool)
  const st = getStatutory(OPEN_MONTH)
  const month = formatMonthYear(OPEN_MONTH)
  const rows = FORM16.filter((f) => (!filters.fy || f.fy === filters.fy) && (!filters.status || f.status === filters.status))

  const cards = [
    {
      id: 'epf',
      name: 'EPF',
      amount: st.epfEmployee + st.epfEmployer,
      detail: `Employee ${formatINR(st.epfEmployee)} + employer ${formatINR(st.epfEmployer)} · ${st.epfMembers} members`,
      due: dueNextMonth(OPEN_MONTH, 15),
      file: 'ECR file',
    },
    {
      id: 'esi',
      name: 'ESI',
      amount: st.esi,
      detail: st.esiMembers
        ? `${st.esiMembers} staff earn ${formatINR(ESI_WAGE_LIMIT)} a month or less`
        : `Nobody earns ${formatINR(ESI_WAGE_LIMIT)} a month or less, so no ESI is due`,
      due: dueNextMonth(OPEN_MONTH, 15),
      file: 'ESI contribution file',
    },
    { id: 'pt', name: 'Professional Tax', amount: st.pt, detail: `${st.ptMembers} staff · Karnataka, ${formatINR(PT_MONTHLY)} a month`, due: dueNextMonth(OPEN_MONTH, 20), file: 'PT return data' },
    { id: 'tds', name: 'TDS', amount: st.tds, detail: `${st.tdsMembers} staff · section 192 (salaries)`, due: dueNextMonth(OPEN_MONTH, 7), file: 'Challan 281 data' },
  ]

  const columns: Column<Form16Record>[] = [
    { id: 'fy', header: 'Financial year', accessor: (f) => f.fy, sortable: true },
    {
      id: 'staff',
      header: 'Staff',
      accessor: (f) => getStaff(f.staffId)?.name,
      sortable: true,
      hideable: false,
      cell: (f) => (
        <span>
          <span className="block font-semibold text-ink">{getStaff(f.staffId)?.name}</span>
          <span className="block text-xs text-ink3">{getStaff(f.staffId)?.employeeId}</span>
        </span>
      ),
    },
    {
      id: 'status',
      header: 'Status',
      accessor: (f) => FORM16_STATUS[f.status].label,
      sortable: true,
      cell: (f) => (
        <StatusPill variant={FORM16_STATUS[f.status].variant} size="sm">
          {FORM16_STATUS[f.status].label}
        </StatusPill>
      ),
    },
    { id: 'detail', header: 'Detail', cell: (f) => <span className="text-ink2">{f.issuedOn ? `Issued ${formatDate(parseISODate(f.issuedOn), { year: true })}` : f.note}</span> },
    {
      id: 'actions',
      header: '',
      align: 'right',
      hideable: false,
      cell: (f) =>
        f.status === 'issued' ? (
          <Button size="sm" variant="ghost" onClick={() => toast.success('Form 16 downloaded', { description: `${getStaff(f.staffId)?.name} · FY ${f.fy}` })}>
            <Download />
            Download
          </Button>
        ) : null,
    },
  ]

  if (realSchool) {
    return <EmptyState module="hr" title="Not available yet" description="EPF, ESI, professional tax and TDS figures, their files and Form 16 arrive with the statutory side of payroll." />
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <p className="mb-3 text-sm text-ink3">Totals for {month}, from the payroll run.</p>
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {cards.map((c) => (
            <section key={c.id} aria-labelledby={`stat-${c.id}`} className="flex flex-col rounded-card border border-line bg-paper p-4">
              <div className="flex items-baseline justify-between gap-2">
                <h3 id={`stat-${c.id}`} className="text-sm font-bold text-ink">
                  {c.name}
                </h3>
                <span className="text-xs text-ink3">{c.due}</span>
              </div>
              <p className="mt-2 text-2xl font-extrabold text-hr tabular-nums">{formatINR(c.amount)}</p>
              <p className="mt-1 flex-1 text-xs text-ink3">{c.detail}</p>
              <Button
                variant="outline"
                size="sm"
                className="mt-3 self-start"
                onClick={() => toast.success(`${c.name} challan data downloaded`, { description: `${c.file} · ${month} · ${formatINR(c.amount)}` })}
              >
                <Download />
                Download challan data
              </Button>
            </section>
          ))}
        </div>
      </div>

      <section aria-labelledby="form16-title" className="flex flex-col gap-2">
        <h2 id="form16-title" className="text-base font-bold text-ink">
          Form 16
        </h2>
        <DataTable
          label="Form 16"
          data={rows}
          columns={columns}
          getRowId={(f) => `${f.fy}-${f.staffId}`}
          defaultDensity="dense"
          toolbar={
            <FilterBar
              filters={[
                { type: 'select', id: 'fy', label: 'Year', options: FORM16_YEARS.map((fy) => ({ value: fy, label: fy })) },
                { type: 'select', id: 'status', label: 'Status', options: Object.entries(FORM16_STATUS).map(([value, s]) => ({ value, label: s.label })) },
              ]}
              values={filters}
              onChange={setFilters}
            />
          }
          emptyState={<EmptyState compact module="hr" title="No forms match" description="Clear the filters to see every form." action={{ label: 'Clear filters', onClick: () => setFilters({}) }} />}
        />
      </section>
    </div>
  )
}
