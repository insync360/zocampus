import { useState } from 'react'
import { Download } from 'lucide-react'
import { formatDate, formatINR, formatMonthYear, parseISODate } from '@/lib/format'
import { FORM16, getStaff, getStatutory, type Form16Record } from '@/mock'
import { DataTable, EmptyState, FilterBar, StatusPill, toast, type Column, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { FORM16_STATUS, OPEN_MONTH } from './meta'

/** Statutory: this month's EPF, ESI, Professional Tax and TDS (from the payroll run), with challan data, and Form 16. */
export function StatutoryTab() {
  const [filters, setFilters] = useState<FilterValues>({ fy: '2025-26' })
  const st = getStatutory(OPEN_MONTH)
  const month = formatMonthYear(OPEN_MONTH)
  const rows = FORM16.filter((f) => (!filters.fy || f.fy === filters.fy) && (!filters.status || f.status === filters.status))

  const cards = [
    {
      id: 'epf',
      name: 'EPF',
      amount: st.epfEmployee + st.epfEmployer,
      detail: `Employee ${formatINR(st.epfEmployee)} + employer ${formatINR(st.epfEmployer)} · ${st.epfMembers} members`,
      due: 'Due by 15 Oct',
      file: 'ECR file',
    },
    {
      id: 'esi',
      name: 'ESI',
      amount: st.esi,
      detail: st.esiMembers ? `${st.esiMembers} staff earn ₹21,000 a month or less` : 'Nobody earns ₹21,000 a month or less, so no ESI is due',
      due: 'Due by 15 Oct',
      file: 'ESI contribution file',
    },
    { id: 'pt', name: 'Professional Tax', amount: st.pt, detail: `${st.ptMembers} staff · Karnataka, ₹200 a month`, due: 'Due by 20 Oct', file: 'PT return data' },
    { id: 'tds', name: 'TDS', amount: st.tds, detail: `${st.tdsMembers} staff · section 192 (salaries)`, due: 'Due by 7 Oct', file: 'Challan 281 data' },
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

  return (
    <div className="flex flex-col gap-6">
      <div>
        <p className="mb-3 text-sm text-ink3">Totals for {month}, from the payroll run.</p>
        <div className="grid grid-cols-4 gap-4">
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
                { type: 'select', id: 'fy', label: 'Year', options: [{ value: '2025-26', label: '2025-26' }, { value: '2024-25', label: '2024-25' }] },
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
