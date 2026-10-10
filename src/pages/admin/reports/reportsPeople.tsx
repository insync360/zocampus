import { useNavigate } from 'react-router-dom'
import { useSyllabusPlansLoader } from '@/data/learning/loaders'
import { useExamsLoader } from '@/data/exams/loaders'
import { useExamAnalysisLoader } from '@/data/exams/results-loaders'
import { formatDate, formatMonthYear, parseISODate } from '@/lib/format'
import {
  getAllExams,
  getExamAnalytics,
  canSeeSalaries,
  getPayrollRows,
  getPayrollRun,
  getPayrollRuns,
  getSchoolSyllabus,
  getStaff,
  getSubject,
  payrollTotals,
  schoolSections,
  sectionLabel,
  staff,
  type PayrollRow,
  type SyllabusGapRow,
} from '@/mock'
import { useLiveData, useSession } from '@/store'
import { usePayrollMonthStatus, usePayrollStatus, useSalarySetupStatus } from '@/data/payroll/loaders'
import { asCachedRow, payrollRunsLoaded } from '@/data/payroll/read'
import { DataTable, EmptyState, FilterBar, MoneyText, SectionCard, StatusPill, type Column, type FilterDef } from '@/components/app'
import { MODE_COLOUR } from '../fees/chartColours'
import { BarPanel, PairBarPanel, ReportActions, ReportNote, useReportFilters } from './reportKit'
import { useDataSource } from '@/data/source'
import { learningToday } from '@/mock'
import { classNameOf, useReportExport } from './reportsServer'
import { useCan } from '@/lib/permissions'

const ACA = 'var(--color-aca)'
const HR = 'var(--color-hr)'
const pct0 = (n: number) => `${Math.round(n)}%`
const CLASSES = Array.from({ length: 10 }, (_, i) => String(i + 1))
const classOf = (sectionId: string) => schoolSections.find((s) => s.id === sectionId)?.className ?? ''

/** The salary register for a payroll month: the same rows as HR → Payroll run. */
export function PayrollReport() {
  useLiveData()
  // Prompt 29: the runs and the chosen month's register from the API, for a role that may see pay.
  const fromApi = useDataSource() === 'api'
  const seesPay = canSeeSalaries(useSession((s) => s.currentRole))
  usePayrollStatus(seesPay)
  useSalarySetupStatus(seesPay)
  const runs = getPayrollRuns()
  const open = runs.find((r) => r.status === 'open') ?? runs[runs.length - 1]
  const [values, setValues] = useReportFilters(['month', 'dept'])
  const month = typeof values.month === 'string' ? values.month : open?.month
  const monthStatus = usePayrollMonthStatus(month, seesPay)
  if (fromApi && !seesPay) {
    return <EmptyState module="hr" title="Not shown for your role" description="Salary figures are limited to the roles the school lets see pay (Settings → Roles & permissions)." />
  }
  if (!open || !month) {
    return fromApi && !payrollRunsLoaded() ? <></> : <EmptyState module="hr" title="No payroll yet" description="The register fills in once a month's payroll is run in HR → Payroll run." />
  }
  const deptOf = (r: PayrollRow) => asCachedRow(r)?.department ?? getStaff(r.staffId)?.department
  const departments = fromApi ? [...new Set(getPayrollRows(month).map((r) => deptOf(r) ?? ''))].filter(Boolean).sort() : [...new Set(staff.map((s) => s.department))].sort()
  const FILTERS: FilterDef[] = [
    {
      type: 'select',
      id: 'month',
      label: 'Month',
      allLabel: formatMonthYear(open.month),
      options: runs.filter((r) => r.month !== open.month).map((r) => ({ value: r.month, label: formatMonthYear(r.month) })),
    },
    { type: 'select', id: 'dept', label: 'Department', options: departments.map((d) => ({ value: d, label: d })) },
  ]
  const run = getPayrollRun(month)
  const rows = getPayrollRows(month).filter((r) => !values.dept || deptOf(r) === values.dept)
  const t = payrollTotals(rows)
  const byDept = departments
    .map((d) => ({ label: d, value: rows.filter((r) => deptOf(r) === d).reduce((s, r) => s + r.net, 0) }))
    .filter((d) => d.value > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, 8)

  const columns: Column<PayrollRow>[] = [
    {
      id: 'staff',
      header: 'Staff',
      accessor: (r) => asCachedRow(r)?.staffName ?? getStaff(r.staffId)?.name,
      sortable: true,
      hideable: false,
      cell: (r) => (
        <span>
          <span className="block font-semibold text-ink">{asCachedRow(r)?.staffName ?? getStaff(r.staffId)?.name}</span>
          <span className="block text-xs text-ink3">{asCachedRow(r)?.employeeId ?? getStaff(r.staffId)?.employeeId}</span>
        </span>
      ),
    },
    { id: 'dept', header: 'Department', accessor: (r) => deptOf(r), sortable: true },
    { id: 'days', header: 'Days paid', align: 'right', accessor: (r) => r.daysPaid, sortable: true },
    { id: 'lop', header: 'LOP', align: 'right', accessor: (r) => r.lopDays, sortable: true },
    { id: 'gross', header: 'Gross', align: 'right', accessor: (r) => r.gross, sortable: true, cell: (r) => <MoneyText amount={r.gross} /> },
    { id: 'deductions', header: 'Deductions', align: 'right', accessor: (r) => r.pf + r.esi + r.pt + r.tds + r.other, cell: (r) => <MoneyText amount={r.pf + r.esi + r.pt + r.tds + r.other} tone="muted" /> },
    { id: 'net', header: 'Net pay', align: 'right', accessor: (r) => r.net, sortable: true, cell: (r) => <MoneyText amount={r.net} className="font-bold" /> },
  ]

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2 text-sm text-ink2">
        {run?.status === 'processed' ? <StatusPill variant="good">Processed</StatusPill> : <StatusPill variant="warn">Not locked yet</StatusPill>}
        <span>{formatMonthYear(month)} · the same rows as HR → Payroll run.</span>
        {monthStatus.failed && (
          <button type="button" className="cursor-pointer rounded-sm font-semibold text-role hover:underline" onClick={monthStatus.retry}>
            Couldn't load it. Try again
          </button>
        )}
      </div>
      <BarPanel title="Net pay by department" aside="Largest eight" data={byDept} color={HR} name="Net pay" format={(n) => `₹${Math.round(n / 1000)}k`} />
      <DataTable
        label="Payroll register"
        data={rows}
        columns={columns}
        getRowId={(r) => r.staffId}
        defaultDensity="dense"
        pageSize={10}
        toolbar={<FilterBar filters={FILTERS} values={values} onChange={setValues} actions={<ReportActions reportId="payroll-register" title="Payroll register" rows={rows.length} />} />}
        footerRow={{ staff: `${t.headcount} staff`, gross: <MoneyText amount={t.gross} />, deductions: <MoneyText amount={t.deductions} />, net: <MoneyText amount={t.net} className="font-extrabold" /> }}
        emptyState={<EmptyState compact module="hr" title="No staff match these filters" description="Clear the filters to see the whole register." action={{ label: 'Clear filters', onClick: () => setValues({}) }} />}
      />
    </div>
  )
}

/** Each tracked class-subject plan against where it should be today (the dashboard's "Syllabus behind"). */
export function SyllabusReport() {
  // Prompt 24: the plans from the API (not a gate).
  useSyllabusPlansLoader()
  const fromApi = useDataSource() === 'api'
  const exportReport = useReportExport()
  const canSeeAcademics = useCan('academics.view')
  const every = getSchoolSyllabus()
  // A signed-in session reads a plan's class from its section's label (the API's sections); the mock from its fixture.
  const planClass = (sectionId: string) => (fromApi ? classNameOf(sectionLabel(sectionId)) : classOf(sectionId))
  const classes = fromApi ? [...new Set(every.map((r) => planClass(r.sectionId)))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })) : CLASSES
  const FILTERS: FilterDef[] = [
    { type: 'select', id: 'class', label: 'Class', options: classes.map((c) => ({ value: c, label: `Class ${c}` })) },
    { type: 'toggle', id: 'behind', label: 'More than 10% behind' },
  ]
  const [values, setValues] = useReportFilters(['class'])
  const rows = every.filter((r) => (!values.class || planClass(r.sectionId) === values.class) && (!values.behind || r.gap > 10))
  const avg = (k: 'expectedPct' | 'actualPct') => (rows.length ? rows.reduce((s, r) => s + r[k], 0) / rows.length : 0)

  if (fromApi && !canSeeAcademics) {
    return <EmptyState module="aca" title="Not shown for your role" description="The school has switched Academics off for your role (Settings → Roles & permissions)." />
  }

  const columns: Column<SyllabusGapRow>[] = [
    { id: 'class', header: 'Class', accessor: (r) => sectionLabel(r.sectionId), sortable: true, hideable: false, cell: (r) => <span className="font-semibold text-ink">{sectionLabel(r.sectionId)}</span> },
    { id: 'subject', header: 'Subject', accessor: (r) => getSubject(r.subjectId)?.name ?? r.subjectId, sortable: true },
    { id: 'teacher', header: 'Teacher', accessor: (r) => getStaff(r.teacherId)?.name ?? r.teacherId, sortable: true },
    { id: 'expected', header: 'Expected', align: 'right', accessor: (r) => r.expectedPct, sortable: true, cell: (r) => `${r.expectedPct}%` },
    { id: 'actual', header: 'Actual', align: 'right', accessor: (r) => r.actualPct, sortable: true, cell: (r) => `${r.actualPct}%` },
    {
      id: 'gap',
      header: 'Gap',
      align: 'right',
      accessor: (r) => r.gap,
      sortable: true,
      cell: (r) => (
        <StatusPill variant={r.gap > 10 ? 'bad' : r.gap > 0 ? 'warn' : 'good'} size="sm">
          {r.gap > 0 ? `${r.gap}% behind` : 'On track'}
        </StatusPill>
      ),
    },
    { id: 'updated', header: 'Last updated', accessor: (r) => r.lastUpdated ?? '', sortable: true, cell: (r) => (r.lastUpdated ? formatDate(parseISODate(r.lastUpdated)) : '—') },
  ]

  return (
    <div className="flex flex-col gap-4">
      <PairBarPanel
        title="Expected against actual"
        aside="Largest gaps first"
        data={rows.slice(0, 8).map((r) => ({ label: `${sectionLabel(r.sectionId)} ${getSubject(r.subjectId)?.shortName ?? getSubject(r.subjectId)?.name ?? ''}`, a: r.expectedPct, b: r.actualPct }))}
        a={{ name: 'Expected', color: MODE_COLOUR.netbanking }}
        b={{ name: 'Actual', color: MODE_COLOUR.upi }}
        format={pct0}
        domainMax={100}
      />
      <DataTable
        label="Syllabus pacing"
        data={rows}
        columns={columns}
        getRowId={(r) => r.id}
        defaultDensity="dense"
        toolbar={<FilterBar filters={FILTERS} values={values} onChange={setValues} actions={
              <ReportActions
                reportId="syllabus-pacing"
                title="Syllabus pacing"
                rows={rows.length}
                onExport={
                  exportReport && canSeeAcademics
                    ? () => exportReport({ report: 'syllabus-pacing', ...(typeof values.class === 'string' ? { className: values.class } : {}), ...(values.behind ? { behind: true } : {}) })
                    : undefined
                }
              />
            }
          />
        }
        footerRow={{ class: `${rows.length} plans`, expected: `avg ${Math.round(avg('expectedPct'))}%`, actual: `avg ${Math.round(avg('actualPct'))}%` }}
        emptyState={<EmptyState compact module="aca" title="No plans match" description="Clear the filters to see every tracked plan." action={{ label: 'Clear filters', onClick: () => setValues({}) }} />}
      />
      <ReportNote>
        {fromApi
          ? `Every plan on School OS, with expected progress worked out for ${formatDate(parseISODate(learningToday()))}. The same figures as Academics and the dashboard's Syllabus tile.`
          : "The sample classes' plans are live (they change when teachers update progress); the others come from the dashboard's snapshot."}
      </ReportNote>
    </div>
  )
}

/** Class averages, toppers and subject averages for an exam (the console's exam analytics). */
export function ExamReport() {
  const navigate = useNavigate()
  // Prompt 26: the exams and the chosen one's analysis come from the API in a signed-in session (oldest first here).
  useExamsLoader()
  const exams = [...getAllExams()].reverse()
  const published = exams.filter((e) => e.status === 'published')
  const latest = published[published.length - 1] ?? exams[0]
  const FILTERS: FilterDef[] = [
    { type: 'select', id: 'exam', label: 'Exam', allLabel: latest?.name ?? 'Exam', options: exams.filter((e) => e.id !== latest?.id).map((e) => ({ value: e.id, label: `${e.name}${e.status === 'published' ? '' : ' (not published)'}` })) },
  ]
  const [values, setValues] = useReportFilters(['exam'])
  const examId = typeof values.exam === 'string' ? values.exam : latest?.id
  useExamAnalysisLoader(examId && exams.find((e) => e.id === examId)?.status === 'published' ? [examId] : [])
  const analytics = examId ? getExamAnalytics(examId) : undefined

  if (!analytics) return <EmptyState module="aca" title="No exams yet" description="Exam analysis appears once an exam has marks." action={{ label: 'Go to Exams', onClick: () => navigate('/admin/exams') }} />

  const rows = analytics.byClass
  const students = rows.reduce((s, r) => s + r.students, 0)
  const weighted = rows.reduce((s, r) => s + (r.avgPct ?? 0) * r.students, 0) / (rows.filter((r) => r.avgPct != null).reduce((s, r) => s + r.students, 0) || 1)
  const subjects = analytics.bySubject.filter((s) => s.avgPct != null).map((s) => ({ label: getSubject(s.subjectId)?.shortName ?? getSubject(s.subjectId)?.name ?? s.subjectId, value: s.avgPct ?? 0 }))

  const columns: Column<(typeof rows)[number]>[] = [
    { id: 'class', header: 'Class', accessor: (r) => sectionLabel(r.sectionId), sortable: true, hideable: false, cell: (r) => <span className="font-semibold text-ink">{sectionLabel(r.sectionId)}</span> },
    { id: 'students', header: 'Students', align: 'right', accessor: (r) => r.students },
    { id: 'avg', header: 'Class average', align: 'right', accessor: (r) => r.avgPct ?? -1, sortable: true, cell: (r) => (r.avgPct == null ? <span className="text-ink3">No marks yet</span> : pct0(r.avgPct)) },
    {
      id: 'top',
      header: 'Top of the class',
      cell: (r) =>
        r.top[0] ? (
          <button type="button" onClick={() => navigate(`/admin/students/${r.top[0].studentId}`)} className="cursor-pointer rounded-sm text-left hover:underline">
            {r.top[0].name} <span className="text-ink3">· {pct0(r.top[0].pct)}</span>
          </button>
        ) : (
          <span className="text-ink3">Waiting for every paper</span>
        ),
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <BarPanel title="Subject averages" aside={analytics.exam.name} data={subjects} color={ACA} name="Average" format={pct0} domainMax={100} />
        <SectionCard title="Subject averages" aside="Table view">
          <table className="w-full text-sm">
            <tbody>
              {subjects.map((s) => (
                <tr key={s.label} className="border-t border-line first:border-0">
                  <td className="px-5 py-1.5 text-ink2">{s.label}</td>
                  <td className="px-5 py-1.5 text-right font-semibold text-ink tabular-nums">{pct0(s.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </SectionCard>
      </div>
      <DataTable
        label="Exam analysis by class"
        data={rows}
        columns={columns}
        getRowId={(r) => r.sectionId}
        pagination={false}
        controls={false}
        toolbar={<FilterBar filters={FILTERS} values={values} onChange={setValues} actions={<ReportActions reportId="exam-analysis" title={`Exam analysis · ${analytics.exam.name}`} rows={rows.length} />} />}
        footerRow={{ class: 'All classes', students, avg: pct0(weighted) }}
        emptyState={<EmptyState compact module="aca" title="No classes match these filters" description="Clear the filters to see the latest published exam." action={{ label: 'Clear filters', onClick: () => setValues({}) }} />}
      />
    </div>
  )
}
