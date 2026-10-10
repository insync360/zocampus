import { useNavigate } from 'react-router-dom'
import { downloadFeeExport, useDefaultersStatus, useFeeSummaryStatus, useOutstandingStatus } from '@/data/fees/reports'
import { useConcessionsLoader } from '@/data/fees/concessions'
import { useCan } from '@/lib/permissions'
import type { ExportBody } from '@shared/fee-reports'
import { addDaysISO } from '@shared/learning'
import { defaultersRefused, feeSummaryDay, outstandingRefused } from '@/data/fees/reports-read'
import { useDataSource } from '@/data/source'
import { formatDate, formatDayMonth, formatINR, formatINRShort, formatMonthYear, formatNumber, parseISODate } from '@/lib/format'
import {
  feeStructures,
  fullName,
  getCollectionSeries,
  getConcessionRegister,
  getFeeDefaulters,
  getFeeFiguresState,
  getOutstandingByClass,
  getSchoolFeeStats,
  getStaff,
  sectionLabel,
  sections,
  TODAY_ISO,
  type ConcessionRegisterRow,
  type FeeDefaulter,
} from '@/mock'
import { DataTable, EmptyState, FilterBar, MoneyText, StatusPill, type Column, type FilterDef } from '@/components/app'
import { FIN } from '../fees/chartColours'
import { BarPanel, LinePanel, ReportActions, ReportNote, useReportFilters } from './reportKit'

const SECTION_OPTIONS = sections.map((s) => ({ value: s.id, label: sectionLabel(s.id) }))
/** The year's last instalment (every class shares the term dates). */
const LAST_TERM = feeStructures[0].instalments[feeStructures[0].instalments.length - 1]

/**
 * The download for a fee report (Prompt 20's POST /v1/fees/exports: audited on the server), or undefined when this
 * role may not take fee reports out of School OS (the button is then not shown; the server refuses it too).
 */
function useFeeExport(): ((body: ExportBody) => Promise<string>) | undefined {
  const canExport = useCan('finance.export')
  return canExport ? (body) => downloadFeeExport(body) : undefined
}

/** Whole-school collections by day (30 days) or month: the dashboard's and Fees → Reports' figures. */
export function FeeCollectionReport() {
  const FILTERS: FilterDef[] = [{ type: 'select', id: 'period', label: 'Period', allLabel: 'Last 30 days, by day', options: [{ value: 'month', label: 'By month' }] }]
  const [values, setValues] = useReportFilters(['period'])
  const by = values.period === 'month' ? 'month' : 'day'
  // Prompt 20: the server's series in an API session.
  useFeeSummaryStatus()
  const fromApi = useDataSource() === 'api'
  const exportFee = useFeeExport()
  // The server's day in an API session only; figures that aren't known (loading, or hidden from this role) aren't printed.
  const day = fromApi ? (feeSummaryDay() ?? TODAY_ISO) : TODAY_ISO
  const feeState = getFeeFiguresState()
  const collectedKnown = feeState === 'ready' || feeState === 'no-dues'
  const series = getCollectionSeries(by)
  const fees = getSchoolFeeStats()
  const rows = [...series].reverse()
  const total = series.reduce((s, p) => s + p.amount, 0)
  const label = (p: (typeof series)[number]) =>
    by === 'day' ? formatDate(parseISODate(p.key)) : `${formatMonthYear(p.key)}${p.startsOn ? ` (from ${formatDayMonth(parseISODate(p.startsOn))})` : p.toDate ? ' (to date)' : ''}`

  const columns: Column<(typeof series)[number]>[] = [
    { id: 'period', header: by === 'day' ? 'Day' : 'Month', accessor: (p) => p.key, sortable: true, hideable: false, cell: (p) => label(p) },
    { id: 'amount', header: 'Collected', align: 'right', accessor: (p) => p.amount, sortable: true, cell: (p) => <MoneyText amount={p.amount} /> },
  ]

  return (
    <div className="flex flex-col gap-4">
      <LinePanel
        title="Collections"
        aside={by === 'day' ? 'Whole school · last 30 days' : 'Whole school · by month'}
        data={series.map((p) => ({ label: by === 'day' ? formatDayMonth(parseISODate(p.key)) : formatMonthYear(p.key).slice(0, 3), value: p.amount }))}
        color={FIN}
        name="Collected"
        format={formatINRShort}
      />
      <DataTable
        label="Fee collection"
        data={rows}
        columns={columns}
        getRowId={(p) => p.key}
        defaultDensity="dense"
        pageSize={by === 'day' ? 10 : 25}
        toolbar={<FilterBar filters={FILTERS} values={values} onChange={setValues} actions={
              <ReportActions
                reportId="fee-collection"
                title="Fee collection"
                rows={rows.length}
                // The days on screen: the last 30, or (by month) this academic year to date, which is the export's default.
                onExport={
                  exportFee && collectedKnown && series.length
                    ? () => exportFee(by === 'day' ? { kind: 'collections_by_day', from: addDaysISO(day, -29), to: day } : { kind: 'collections_by_day' })
                    : undefined
                }
              />
            }
          />
        }
        footerRow={{ period: 'Total', amount: <MoneyText amount={total} className="font-extrabold" /> }}
        emptyState={<EmptyState compact module="fin" title="No collections match these filters" description="Clear the filters to see the last 30 days." action={{ label: 'Clear filters', onClick: () => setValues({}) }} />}
      />
      <ReportNote>
        Whole school, the same series as the admin dashboard and Fees → Reports
        {collectedKnown && (
          <>
            {' '}
            ({formatMonthYear(day.slice(0, 7)).split(' ')[0]} to date is {formatINR(fees.collectedThisMonth)}; today {formatINR(fees.collectedToday)})
          </>
        )}
        .
      </ReportNote>
    </div>
  )
}

type OutstandingRow = ReturnType<typeof getOutstandingByClass>[number]

/** Still due per class (sample sections), the overdue part, and how many students owe anything. */
export function OutstandingReport() {
  const FILTERS: FilterDef[] = [{ type: 'toggle', id: 'overdue', label: 'Classes with overdue fees' }]
  const [values, setValues] = useReportFilters([])
  useOutstandingStatus()
  useFeeSummaryStatus()
  const fromApi = useDataSource() === 'api'
  const exportFee = useFeeExport()
  const duesShown = getFeeFiguresState() === 'ready'
  const refused = fromApi && outstandingRefused()
  const rows = getOutstandingByClass().filter((r) => !values.overdue || r.overdue > 0)
  const sum = (k: 'due' | 'overdue' | 'students') => rows.reduce((s, r) => s + r[k], 0)
  const fees = getSchoolFeeStats()

  const columns: Column<OutstandingRow>[] = [
    { id: 'class', header: 'Class', accessor: (r) => r.label ?? sectionLabel(r.sectionId), sortable: true, hideable: false },
    { id: 'students', header: 'Students with dues', align: 'right', accessor: (r) => r.students, sortable: true },
    { id: 'overdue', header: 'Overdue', align: 'right', accessor: (r) => r.overdue, sortable: true, cell: (r) => <MoneyText amount={r.overdue} tone={r.overdue ? 'default' : 'muted'} /> },
    { id: 'due', header: 'Outstanding', align: 'right', accessor: (r) => r.due, sortable: true, cell: (r) => <MoneyText amount={r.due} /> },
  ]

  return (
    <div className="flex flex-col gap-4">
      <BarPanel title="Outstanding by class" aside={fromApi ? 'Still due, including what is not due yet' : `Includes ${LAST_TERM.name}, due ${formatDayMonth(parseISODate(LAST_TERM.dueDate))}`} data={rows.map((r) => ({ label: r.label ?? sectionLabel(r.sectionId), value: r.due }))} color={FIN} name="Outstanding" format={formatINRShort} />
      <DataTable
        label="Outstanding by class"
        data={rows}
        columns={columns}
        getRowId={(r) => r.sectionId}
        pagination={false}
        controls={false}
        toolbar={<FilterBar filters={FILTERS} values={values} onChange={setValues} actions={<ReportActions reportId="outstanding-by-class" title="Outstanding by class" rows={rows.length} onExport={exportFee && !refused ? () => exportFee({ kind: 'outstanding' }) : undefined} />} />}
        footerRow={{ class: 'Total', students: sum('students'), overdue: <MoneyText amount={sum('overdue')} />, due: <MoneyText amount={sum('due')} className="font-extrabold" /> }}
        emptyState={
          refused ? (
            <EmptyState compact module="fin" title="Not shown for your role" description="The school has switched fee dues off for your role (Settings → Roles & permissions)." />
          ) : (
            <EmptyState compact module="fin" title="No classes match these filters" description="Clear the filters to see every class with dues." action={{ label: 'Clear filters', onClick: () => setValues({}) }} />
          )
        }
      />
      <ReportNote>
        {fromApi ? 'Every class, the same as Fees → Reports → Outstanding by class.' : 'Sample sections, the same as Fees → Reports → Outstanding by class.'}
        {duesShown && (
          <>
            {' '}
            The whole school's overdue fees are {formatINR(fees.outstanding)} across {formatNumber(fees.outstandingStudents)} students.
          </>
        )}
      </ReportNote>
    </div>
  )
}

/** Every concession on a fee account (Fees → Concessions → register). */
export function ConcessionReport() {
  const navigate = useNavigate()
  // Prompt 18's register from the API (and the students it names), without holding the report: the rows fill in.
  useConcessionsLoader()
  const fromApi = useDataSource() === 'api'
  const exportFee = useFeeExport()
  const all = getConcessionRegister()
  // A signed-in session offers the classes the register names; the mock its four sample sections.
  const sectionOptions = fromApi
    ? [...new Set(all.map((r) => r.student.sectionId))].map((id) => ({ value: id, label: sectionLabel(id) })).sort((a, b) => a.label.localeCompare(b.label, 'en', { numeric: true }))
    : SECTION_OPTIONS
  const FILTERS: FilterDef[] = [
    { type: 'select', id: 'name', label: 'Concession', options: [...new Set(all.map((r) => r.name))].map((n) => ({ value: n, label: n })) },
    { type: 'select', id: 'section', label: 'Class', options: sectionOptions },
  ]
  const [values, setValues] = useReportFilters(['name', 'section'])
  const rows = all.filter((r) => (!values.name || r.name === values.name) && (!values.section || r.student.sectionId === values.section))
  const total = rows.reduce((s, r) => s + r.amount, 0)

  const columns: Column<ConcessionRegisterRow>[] = [
    {
      id: 'student',
      header: 'Student',
      accessor: (r) => fullName(r.student),
      sortable: true,
      hideable: false,
      cell: (r) => (
        <button type="button" onClick={() => navigate(`/admin/students/${r.student.id}`)} className="cursor-pointer rounded-sm font-semibold text-ink hover:underline">
          {fullName(r.student)}
        </button>
      ),
    },
    { id: 'class', header: 'Class', accessor: (r) => sectionLabel(r.student.sectionId), sortable: true },
    { id: 'name', header: 'Concession', accessor: (r) => r.name, sortable: true },
    { id: 'amount', header: 'Amount', align: 'right', accessor: (r) => r.amount, sortable: true, cell: (r) => <span className="font-semibold text-fin tabular-nums">−{formatINR(r.amount)}</span> },
    { id: 'by', header: 'Approved by', accessor: (r) => getStaff(r.approvedBy)?.name ?? r.approvedBy },
    { id: 'on', header: 'Date', accessor: (r) => r.approvedOn, sortable: true, cell: (r) => formatDate(parseISODate(r.approvedOn)) },
  ]

  return (
    <DataTable
      label="Concession register"
      data={rows}
      columns={columns}
      getRowId={(r) => r.id}
      defaultDensity="dense"
      toolbar={<FilterBar filters={FILTERS} values={values} onChange={setValues} actions={<ReportActions reportId="concession-register" title="Concession register" rows={rows.length} // The whole register only: a filtered view has no matching file.
              onExport={exportFee && !values.name && !values.section ? () => exportFee({ kind: 'concessions' }) : undefined} />} />}
      footerRow={{ student: `${rows.length} concessions`, amount: <span className="text-fin tabular-nums">−{formatINR(total)}</span> }}
      emptyState={<EmptyState compact module="fin" title="No concessions match" description="Clear the filters to see the whole register." action={{ label: 'Clear filters', onClick: () => setValues({}) }} />}
    />
  )
}

/** Students with fees past the due date (Fees → Defaulters). */
export function DefaultersReport() {
  const navigate = useNavigate()
  useDefaultersStatus()
  const all = getFeeDefaulters()
  const classOf = (d: FeeDefaulter) => d.classLabel ?? sectionLabel(d.student.sectionId)
  // An API session lists the classes the server's list names; the mock its four sample sections.
  const fromApi = useDataSource() === 'api'
  const exportFee = useFeeExport()
  const refused = fromApi && defaultersRefused()
  const classOptions = fromApi
    ? [...new Set(all.map(classOf))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).map((c) => ({ value: c, label: c }))
    : SECTION_OPTIONS.map((o) => ({ value: o.label, label: o.label }))
  const FILTERS: FilterDef[] = [
    { type: 'select', id: 'section', label: 'Class', options: classOptions },
    { type: 'select', id: 'days', label: 'Overdue', allLabel: 'Any', options: [{ value: '30', label: '30+ days' }, { value: '60', label: '60+ days' }, { value: '90', label: '90+ days' }] },
  ]
  const [values, setValues] = useReportFilters(['section', 'days'])
  const rows = all.filter((d) => (!values.section || classOf(d) === values.section) && (!values.days || d.daysOverdue >= Number(values.days)))
  const sum = (k: 'overdue' | 'due') => rows.reduce((s, d) => s + d[k], 0)

  const columns: Column<FeeDefaulter>[] = [
    {
      id: 'student',
      header: 'Student',
      accessor: (d) => fullName(d.student),
      sortable: true,
      hideable: false,
      cell: (d) => (
        <button type="button" onClick={() => navigate(`/admin/students/${d.student.id}`)} className="cursor-pointer rounded-sm font-semibold text-ink hover:underline">
          {fullName(d.student)}
        </button>
      ),
    },
    { id: 'class', header: 'Class', accessor: (d) => d.classLabel ?? sectionLabel(d.student.sectionId), sortable: true },
    { id: 'phone', header: 'Parent phone', cell: (d) => <span className="tabular-nums">{d.guardian?.phone || '—'}</span> },
    { id: 'overdue', header: 'Overdue', align: 'right', accessor: (d) => d.overdue, sortable: true, cell: (d) => <MoneyText amount={d.overdue} /> },
    { id: 'due', header: 'Total due', align: 'right', accessor: (d) => d.due, sortable: true, cell: (d) => <MoneyText amount={d.due} tone="muted" /> },
    {
      id: 'days',
      header: 'Days overdue',
      align: 'right',
      accessor: (d) => d.daysOverdue,
      sortable: true,
      cell: (d) => (
        <StatusPill variant="bad" size="sm">
          {d.daysOverdue} days
        </StatusPill>
      ),
    },
    { id: 'reminder', header: 'Last reminder', accessor: (d) => d.lastReminder?.sentOn ?? '', cell: (d) => (d.lastReminder ? formatDate(parseISODate(d.lastReminder.sentOn)) : <span className="text-ink3">Never</span>) },
  ]

  return (
    <DataTable
      label="Defaulters"
      data={rows}
      columns={columns}
      getRowId={(d) => d.student.id}
      defaultDensity="dense"
      initialSort={{ id: 'days', dir: 'desc' }}
      toolbar={<FilterBar filters={FILTERS} values={values} onChange={setValues} actions={
            <ReportActions
              reportId="defaulters"
              title="Defaulters"
              rows={rows.length}
              // The list's filters go with it, so the file is the list on screen.
              onExport={
                exportFee && !refused
                  ? () => {
                      const sectionId = values.section ? all.find((d) => classOf(d) === values.section)?.apiSectionId : undefined
                      return exportFee({ kind: 'defaulters', ...(sectionId ? { sectionId } : {}), ...(values.days ? { minDays: Number(values.days) } : {}) })
                    }
                  : undefined
              }
            />
          }
        />
      }
      footerRow={{ student: `${rows.length} students`, overdue: <MoneyText amount={sum('overdue')} className="font-extrabold" />, due: <MoneyText amount={sum('due')} /> }}
      emptyState={
        refused ? (
          <EmptyState compact module="fin" title="Not shown for your role" description="The school has switched fee dues off for your role (Settings → Roles & permissions)." />
        ) : (
          <EmptyState compact module="fin" title="No defaulters match" description="Clear the filters to see every overdue account." action={{ label: 'Clear filters', onClick: () => setValues({}) }} />
        )
      }
    />
  )
}
