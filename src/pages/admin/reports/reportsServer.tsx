// The reports a signed-in session reads from the server (Prompt 27): below-threshold students and missing student
// data, built by the same functions that write their exports (server/src/dashboards/reports.ts), so a file's totals
// are the screen's. The dev switcher keeps the mock versions in reportsAttendance.tsx.
import { useNavigate } from 'react-router-dom'
import { ATTENDANCE_THRESHOLD, ATTENDANCE_THRESHOLDS, type ApiBelowThresholdRow, type ApiReportStudent, type ReportExportBody } from '@shared/dashboards'
import { formatDate, formatNumber, parseISODate } from '@/lib/format'
import { useCan } from '@/lib/permissions'
import { getRegisterSections, getSchoolRegisters } from '@/mock'
import { useLiveData } from '@/store'
import { DataTable, EmptyState, FilterBar, StatusPill, type Column, type FilterDef } from '@/components/app'
import { LoadGate } from '@/data/LoadGate'
import { officeSectionApiId, useOverviewLoader } from '@/data/attendance/office-loaders'
import { downloadReportExport, useBelowThresholdLoader, useDataGapsLoader } from '@/data/dashboards/loaders'
import { cachedBelowThreshold, cachedDataGaps } from '@/data/dashboards/read'
import { studentAppId } from '@/data/fees/counter-read'
import { ReportActions, ReportNote, useReportFilters } from './reportKit'

const NOT_SHOWN = (
  <EmptyState compact module="att" title="Not shown for your role" description="The school has switched this off for your role (Settings → Roles & permissions)." />
)

/** "10" from "10-A" (a class name may itself contain a hyphen; the section is what follows the last one). */
export const classNameOf = (label: string) => (label.includes('-') ? label.slice(0, label.lastIndexOf('-')) : label)

/** The school's class names, in the order its sections are listed (class order). */
export function schoolClassNames(): string[] {
  return [...new Set(getSchoolRegisters().map((r) => classNameOf(r.label)))]
}

/**
 * The download for a server-built report, or undefined when this role may not take reports out of School OS (the
 * button is then not shown; the server refuses it too).
 */
export function useReportExport(): ((body: ReportExportBody) => Promise<string>) | undefined {
  const canExport = useCan('reports.export')
  return canExport ? (body) => downloadReportExport(body) : undefined
}

const studentCell = (s: ApiReportStudent) => `${s.sectionLabel ?? 'No class'}${s.rollNo ? ` · Roll ${s.rollNo}` : ''}`

/** Students whose attendance this year is under a level: the students the dashboard's alert counts (at 75%). */
export function BelowThresholdServerReport() {
  useLiveData()
  const navigate = useNavigate()
  // The school's sections (the Class filter), without holding the report for them.
  useOverviewLoader()
  const exportReport = useReportExport()
  const sections = getRegisterSections()
  const FILTERS: FilterDef[] = [
    {
      type: 'select',
      id: 'threshold',
      label: 'Attendance',
      allLabel: `Below ${ATTENDANCE_THRESHOLD}%`,
      options: ATTENDANCE_THRESHOLDS.filter((t) => t !== ATTENDANCE_THRESHOLD).map((t) => ({ value: String(t), label: `Below ${t}%` })),
    },
    { type: 'select', id: 'section', label: 'Class', options: sections.map((s) => ({ value: s.id, label: s.label })) },
  ]
  const [values, setValues] = useReportFilters(['threshold', 'section'])
  const asked = Number(values.threshold ?? ATTENDANCE_THRESHOLD)
  const threshold = (ATTENDANCE_THRESHOLDS as readonly number[]).includes(asked) ? asked : ATTENDANCE_THRESHOLD
  const sectionId = typeof values.section === 'string' ? officeSectionApiId(values.section) : undefined
  const loader = useBelowThresholdLoader(threshold, sectionId)
  const report = cachedBelowThreshold(threshold, sectionId)
  const rows = report?.rows ?? []
  const avg = rows.length ? rows.reduce((s, r) => s + r.attendancePct, 0) / rows.length : 0

  const columns: Column<ApiBelowThresholdRow>[] = [
    {
      id: 'student',
      header: 'Student',
      accessor: (s) => s.name,
      sortable: true,
      hideable: false,
      cell: (s) => (
        <button type="button" onClick={() => navigate(`/admin/students/${studentAppId(s.id, s.admissionNo)}`)} className="cursor-pointer rounded-sm text-left font-semibold text-ink hover:underline">
          {s.name}
        </button>
      ),
    },
    { id: 'class', header: 'Class', accessor: (s) => `${s.sectionLabel ?? ''}-${String(s.rollNo ?? 0).padStart(3, '0')}`, sortable: true, cell: studentCell },
    {
      id: 'attendance',
      header: 'Attendance',
      align: 'right',
      accessor: (s) => s.attendancePct,
      sortable: true,
      cell: (s) => (
        <StatusPill variant={s.attendancePct < ATTENDANCE_THRESHOLD ? 'bad' : 'warn'} size="sm">
          {s.attendancePct}%
        </StatusPill>
      ),
    },
    { id: 'days', header: 'Register days', align: 'right', accessor: (s) => s.days, sortable: true, cell: (s) => <span className="tabular-nums">{s.days}</span> },
    // The phone is absent when the school hides guardian phones from this role.
    { id: 'phone', header: 'Parent phone', cell: (s) => <span className="tabular-nums">{s.guardianPhone ?? '—'}</span> },
  ]

  return (
    <LoadGate loader={loader}>
      <div className="flex flex-col gap-4">
        <DataTable
          label="Below-threshold students"
          data={rows}
          columns={columns}
          getRowId={(s) => s.id}
          defaultDensity="dense"
          toolbar={
            <FilterBar
              filters={FILTERS}
              values={values}
              onChange={setValues}
              actions={
                <ReportActions
                  reportId="below-threshold"
                  title="Below-threshold students"
                  rows={rows.length}
                  onExport={report && exportReport ? () => exportReport({ report: 'below-threshold', threshold, ...(sectionId ? { sectionId } : {}) }) : undefined}
                />
              }
            />
          }
          footerRow={{ student: `${rows.length} ${rows.length === 1 ? 'student' : 'students'}`, attendance: rows.length ? `avg ${Math.round(avg)}%` : '—' }}
          emptyState={
            report === null ? (
              NOT_SHOWN
            ) : report && report.studentsCounted === 0 ? (
              <EmptyState compact module="att" title="No registers yet" description="Attendance percentages appear once registers are marked on School OS." />
            ) : (
              <EmptyState
                compact
                module="att"
                title={`Nobody is below ${threshold}%`}
                description={report?.lowestPct != null ? `The lowest attendance this year is ${report.lowestPct}%.` : 'Clear the filters to see every class.'}
                action={values.section || values.threshold ? { label: 'Clear filters', onClick: () => setValues({}) } : undefined}
              />
            )
          }
        />
        {report && (
          <ReportNote>
            Covers the {formatNumber(report.studentsCounted)} students with a register day from {formatDate(parseISODate(report.from))} to {formatDate(parseISODate(report.today))}, in the daily view (the
            latest register of each day). Below {ATTENDANCE_THRESHOLD}% it is the same list as the dashboard alert.
            {report.truncated && ' Showing the lowest; export the report for the full list.'}
          </ReportNote>
        )}
      </div>
    </LoadGate>
  )
}

/** Students with a field UDISE+ or the board needs still blank (opened from Compliance → Fix). */
export function DataGapsServerReport() {
  useLiveData()
  const navigate = useNavigate()
  useOverviewLoader()
  const exportReport = useReportExport()
  const FILTERS: FilterDef[] = [{ type: 'select', id: 'class', label: 'Class', options: schoolClassNames().map((c) => ({ value: c, label: `Class ${c}` })) }]
  const [values, setValues] = useReportFilters(['class'])
  const className = typeof values.class === 'string' ? values.class : undefined
  const loader = useDataGapsLoader(className)
  const report = cachedDataGaps(className)
  const rows = report?.rows ?? []

  const columns: Column<ApiReportStudent>[] = [
    {
      id: 'student',
      header: 'Student',
      accessor: (s) => s.name,
      sortable: true,
      hideable: false,
      cell: (s) => (
        <button type="button" onClick={() => navigate(`/admin/students/${studentAppId(s.id, s.admissionNo)}`)} className="cursor-pointer rounded-sm text-left hover:underline">
          <span className="block font-semibold text-ink">{s.name}</span>
          <span className="block text-xs text-ink3">Open the profile to add it</span>
        </button>
      ),
    },
    { id: 'class', header: 'Class', accessor: (s) => `${s.sectionLabel ?? ''}-${String(s.rollNo ?? 0).padStart(3, '0')}`, sortable: true, cell: studentCell },
    { id: 'admission', header: 'Admission no.', accessor: (s) => s.admissionNo, cell: (s) => <span className="tabular-nums">{s.admissionNo}</span> },
    {
      id: 'parent',
      header: 'Parent',
      cell: (s) =>
        s.guardianName ? (
          <span>
            <span className="block text-ink">{s.guardianName}</span>
            {s.guardianPhone && <span className="block text-xs text-ink3 tabular-nums">{s.guardianPhone}</span>}
          </span>
        ) : (
          '—'
        ),
    },
  ]

  return (
    <LoadGate loader={loader}>
      <div className="flex flex-col gap-4">
        <DataTable
          label="Missing student data"
          data={rows}
          columns={columns}
          getRowId={(s) => s.id}
          defaultDensity="dense"
          pageSize={25}
          toolbar={
            <FilterBar
              filters={FILTERS}
              values={values}
              onChange={setValues}
              actions={
                <ReportActions
                  reportId="data-gaps"
                  title="Missing student data"
                  rows={rows.length}
                  onExport={report && exportReport ? () => exportReport({ report: 'data-gaps', ...(className ? { className } : {}) }) : undefined}
                />
              }
            />
          }
          footerRow={{ student: `${rows.length} ${rows.length === 1 ? 'student' : 'students'} without an APAAR ID` }}
          emptyState={
            report === null ? (
              NOT_SHOWN
            ) : (
              <EmptyState
                compact
                module="stu"
                title={report && report.students === 0 ? 'No students here yet' : 'Every student here has an APAAR ID'}
                description={report && report.students === 0 ? 'Students appear here once they are enrolled on School OS.' : 'Nothing is missing for UDISE+ or the board list in this view.'}
                action={className ? { label: 'Show every class', onClick: () => setValues({}) } : undefined}
              />
            )
          }
        />
        <ReportNote>
          Open a student and add the APAAR ID on their profile; the UDISE+ and board-list checks update with it.
          {report?.truncated && ' Showing the first students; export the report for the full list.'}
        </ReportNote>
      </div>
    </LoadGate>
  )
}
