import { useNavigate } from 'react-router-dom'
import { formatDate, formatINR, formatTime, parseISODate, pct } from '@/lib/format'
import {
  admissionsThisWeek,
  fullName,
  getAdmissionFunnel,
  getGuardiansOf,
  getLibraryBook,
  getLoanBorrower,
  getOverdueLoans,
  getRouteRiders,
  getSeasonTotals,
  loanFine,
  loanOverdueDays,
  routes,
  sectionLabel,
  type LibraryLoan,
  type Student,
} from '@/mock'
import { DataTable, EmptyState, FilterBar, MoneyText, StatusPill, type Column, type FilterDef } from '@/components/app'
import { BarPanel, ReportActions, ReportNote, useReportFilters } from './reportKit'

const ADM = 'var(--color-adm)'
const OPS = 'var(--color-ops)'
const STAGE: Record<string, string> = { new: 'New', contacted: 'Contacted', visit: 'Visit scheduled', applied: 'Applied', test: 'Test / interaction', offered: 'Offered', admitted: 'Admitted' }

/** How far enquiries got: the season (Admissions → Analytics) or those received this week (the dashboard's funnel). */
export function FunnelReport() {
  const FILTERS: FilterDef[] = [{ type: 'select', id: 'period', label: 'Enquiries', allLabel: 'This season', options: [{ value: 'week', label: 'Received this week' }] }]
  const [values, setValues] = useReportFilters(['period'])
  const raw = values.period === 'week' ? admissionsThisWeek.map((s) => ({ stage: s.stage, count: s.count })) : getAdmissionFunnel()
  const first = raw[0]?.count ?? 0
  const rows = raw.map((s, i) => ({ ...s, ofAll: first ? s.count / first : 0, fromPrev: i === 0 ? null : raw[i - 1].count ? s.count / raw[i - 1].count : 0 }))
  const season = getSeasonTotals()

  const columns: Column<(typeof rows)[number]>[] = [
    { id: 'stage', header: 'Stage', accessor: (r) => r.stage, hideable: false, cell: (r) => <span className="font-semibold text-ink">{STAGE[r.stage] ?? r.stage}</span> },
    { id: 'count', header: 'Enquiries', align: 'right', accessor: (r) => r.count },
    { id: 'ofAll', header: 'Of all', align: 'right', accessor: (r) => r.ofAll, cell: (r) => pct(r.ofAll, 0) },
    { id: 'fromPrev', header: 'From previous stage', align: 'right', cell: (r) => (r.fromPrev == null ? '—' : pct(r.fromPrev, 0)) },
  ]

  return (
    <div className="flex flex-col gap-4">
      <BarPanel title="Admissions funnel" aside={values.period === 'week' ? 'Received this week' : 'This season'} data={rows.map((r) => ({ label: STAGE[r.stage] ?? r.stage, value: r.count }))} color={ADM} name="Enquiries" format={(n) => String(Math.round(n))} />
      <DataTable
        label="Admissions funnel"
        data={rows}
        columns={columns}
        getRowId={(r) => r.stage}
        pagination={false}
        controls={false}
        toolbar={<FilterBar filters={FILTERS} values={values} onChange={setValues} actions={<ReportActions reportId="admissions-funnel" title="Admissions funnel" rows={rows.length} />} />}
        footerRow={{ stage: 'Conversion', count: rows[rows.length - 1]?.count ?? 0, ofAll: first ? pct((rows[rows.length - 1]?.count ?? 0) / first, 0) : '—' }}
        emptyState={<EmptyState compact module="adm" title="No enquiries match these filters" description="Clear the filters to see the whole season." action={{ label: 'Clear filters', onClick: () => setValues({}) }} />}
      />
      <ReportNote>
        Season so far: {season.total} enquiries, {season.admitted} admitted, {season.lost} lost, {season.open} open (Admissions → Analytics). "Received this week" is the dashboard's funnel.
      </ReportNote>
    </div>
  )
}

interface RosterRow {
  student: Student
  routeName: string
  area: string
  stop: string
  pickup: string
}

/** Who rides each bus, by stop and pickup time (Transport → Routes). */
export function TransportRosterReport() {
  const navigate = useNavigate()
  const FILTERS: FilterDef[] = [{ type: 'select', id: 'route', label: 'Route', options: routes.map((r) => ({ value: r.id, label: `${r.name} · ${r.area}` })) }]
  const [values, setValues] = useReportFilters(['route'])
  const all: RosterRow[] = routes.flatMap((r) =>
    getRouteRiders(r.id).map((s) => ({ student: s, routeName: r.name, area: r.area, stop: s.stopName ?? '', pickup: r.stops.find((x) => x.name === s.stopName)?.time ?? '' })),
  )
  const rows = all.filter((r) => !values.route || routes.find((x) => x.id === values.route)?.name === r.routeName)

  const columns: Column<RosterRow>[] = [
    { id: 'route', header: 'Route', accessor: (r) => r.routeName, sortable: true, hideable: false, cell: (r) => `${r.routeName} · ${r.area}` },
    { id: 'stop', header: 'Stop', accessor: (r) => r.stop, sortable: true },
    { id: 'pickup', header: 'Pickup', accessor: (r) => r.pickup, sortable: true, cell: (r) => (r.pickup ? formatTime(r.pickup) : '—') },
    {
      id: 'student',
      header: 'Student',
      accessor: (r) => fullName(r.student),
      sortable: true,
      cell: (r) => (
        <button type="button" onClick={() => navigate(`/admin/students/${r.student.id}`)} className="cursor-pointer rounded-sm font-semibold text-ink hover:underline">
          {fullName(r.student)}
        </button>
      ),
    },
    { id: 'class', header: 'Class', accessor: (r) => sectionLabel(r.student.sectionId), sortable: true },
    { id: 'phone', header: 'Parent phone', cell: (r) => <span className="tabular-nums">{getGuardiansOf(r.student.id)[0]?.phone ?? '—'}</span> },
  ]

  return (
    <div className="flex flex-col gap-4">
      <BarPanel title="Riders by route" aside="Sample sections" data={routes.map((r) => ({ label: r.name.replace('Route ', 'R'), value: all.filter((x) => x.routeName === r.name).length }))} color={OPS} name="Riders" format={(n) => String(Math.round(n))} />
      <DataTable
        label="Transport roster"
        data={rows}
        columns={columns}
        getRowId={(r) => r.student.id}
        defaultDensity="dense"
        pageSize={25}
        toolbar={<FilterBar filters={FILTERS} values={values} onChange={setValues} actions={<ReportActions reportId="transport-roster" title="Transport roster" rows={rows.length} />} />}
        footerRow={{ route: `${rows.length} riders` }}
        emptyState={<EmptyState compact module="ops" title="No riders on this route" description="Assign students from Transport → Routes, or clear the filters to see every route." action={{ label: 'Clear filters', onClick: () => setValues({}) }} />}
      />
    </div>
  )
}

/** Books past their due date and the fine so far (Library → Overdue). */
export function LibraryOverdueReport() {
  const navigate = useNavigate()
  const FILTERS: FilterDef[] = [
    { type: 'select', id: 'kind', label: 'Borrower', options: [{ value: 'student', label: 'Students' }, { value: 'staff', label: 'Staff' }] },
    { type: 'select', id: 'days', label: 'Late', allLabel: 'Any', options: [{ value: '7', label: '7+ days' }, { value: '14', label: '14+ days' }] },
  ]
  const [values, setValues] = useReportFilters(['kind', 'days'])
  const rows = getOverdueLoans().filter((l) => (!values.kind || l.borrowerKind === values.kind) && (!values.days || loanOverdueDays(l) >= Number(values.days)))
  const total = rows.reduce((s, l) => s + loanFine(l), 0)

  const columns: Column<LibraryLoan>[] = [
    {
      id: 'borrower',
      header: 'Borrower',
      accessor: (l) => getLoanBorrower(l).name,
      sortable: true,
      hideable: false,
      cell: (l) => {
        const b = getLoanBorrower(l)
        return (
          <button type="button" onClick={() => navigate(b.to)} className="cursor-pointer rounded-sm text-left hover:underline">
            <span className="block font-semibold text-ink">{b.name}</span>
            <span className="block text-xs text-ink3">{b.detail}</span>
          </button>
        )
      },
    },
    { id: 'book', header: 'Book', accessor: (l) => getLibraryBook(l.bookId)?.title, sortable: true },
    { id: 'due', header: 'Due', accessor: (l) => l.dueDate, sortable: true, cell: (l) => formatDate(parseISODate(l.dueDate)) },
    {
      id: 'days',
      header: 'Days late',
      align: 'right',
      accessor: (l) => loanOverdueDays(l),
      sortable: true,
      cell: (l) => (
        <StatusPill variant="bad" size="sm">
          {loanOverdueDays(l)} days
        </StatusPill>
      ),
    },
    { id: 'fine', header: 'Fine', align: 'right', accessor: (l) => loanFine(l), sortable: true, cell: (l) => <MoneyText amount={loanFine(l)} /> },
  ]

  return (
    <DataTable
      label="Library overdue"
      data={rows}
      columns={columns}
      getRowId={(l) => l.id}
      defaultDensity="dense"
      initialSort={{ id: 'days', dir: 'desc' }}
      toolbar={<FilterBar filters={FILTERS} values={values} onChange={setValues} actions={<ReportActions reportId="library-overdue" title="Library overdue" rows={rows.length} />} />}
      footerRow={{ borrower: `${rows.length} books`, fine: <span className="font-extrabold tabular-nums">{formatINR(total)}</span> }}
      emptyState={<EmptyState compact module="ops" title="Nothing overdue" description="Every book on loan is inside its due date." />}
    />
  )
}
