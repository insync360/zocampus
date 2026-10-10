import { useNavigate } from 'react-router-dom'
import { formatDate, formatNumber, formatTime, parseISODate, pct } from '@/lib/format'
import {
  ATTENDANCE_THRESHOLD,
  fullName,
  getGuardiansOf,
  getStudentsBelow75,
  getMissingApaarStudents,
  getSchoolRegisters,
  schoolSections,
  sectionLabel,
  STUDENTS_BELOW_75,
  TODAY_ISO,
  type SchoolRegisterRow,
  type Student,
} from '@/mock'
import { useDataStore } from '@/store'
import { DataTable, EmptyState, FilterBar, StatusPill, type Column, type FilterDef } from '@/components/app'
import { SERIES_BLUE } from '../fees/chartColours'
import { BarPanel, ReportActions, ReportNote, useReportFilters } from './reportKit'
import { useDataSource } from '@/data/source'
import { useCan } from '@/lib/permissions'
import { useOverviewLoader } from '@/data/attendance/office-loaders'
import { attendanceToday } from '@/data/attendance/today'
import { BelowThresholdServerReport, classNameOf, DataGapsServerReport, schoolClassNames, useReportExport } from './reportsServer'

const CLASSES = Array.from({ length: 10 }, (_, i) => String(i + 1))
const classOf = (sectionId: string) => schoolSections.find((s) => s.id === sectionId)?.className ?? ''
const pct0 = (n: number) => `${Math.round(n)}%`

/** Today's morning register for every section (the admin dashboard's attendance-by-class figures). */
export function AttendanceRegisterReport() {
  // Prompt 14's overview from the API (the console's Today), without holding the report: the rows fill in.
  useOverviewLoader()
  const fromApi = useDataSource() === 'api'
  // The registers need Attendance view: a role without it sees "Not shown for your role" and no export.
  const canSee = useCan('attendance.view')
  const exportReport = useReportExport()
  // A signed-in session lists the school's own classes and dates the report by the school's day.
  const classes = fromApi ? schoolClassNames() : CLASSES
  const day = fromApi ? attendanceToday() : TODAY_ISO
  const FILTERS: FilterDef[] = [
    { type: 'select', id: 'class', label: 'Class', options: classes.map((c) => ({ value: c, label: `Class ${c}` })) },
    { type: 'select', id: 'status', label: 'Register', options: [{ value: 'marked', label: 'Marked' }, { value: 'unmarked', label: 'Not marked' }] },
  ]
  const [values, setValues] = useReportFilters(['class', 'status'])
  const all = getSchoolRegisters()
  const rows = all.filter(
    (r) =>
      (!values.class || classNameOf(r.label) === values.class) &&
      (!values.status || (values.status === 'marked' ? r.present != null : r.present == null)),
  )
  const marked = rows.filter((r) => r.present != null)
  const present = marked.reduce((s, r) => s + (r.present ?? 0), 0)
  const markedTotal = marked.reduce((s, r) => s + r.total, 0)
  const strength = rows.reduce((s, r) => s + r.total, 0)
  const byClass = classes.map((c) => {
    const regs = all.filter((r) => classNameOf(r.label) === c && r.present != null)
    const t = regs.reduce((s, r) => s + r.total, 0)
    return { label: c, value: t ? (regs.reduce((s, r) => s + (r.present ?? 0), 0) / t) * 100 : 0 }
  })

  if (fromApi && !canSee) {
    return <EmptyState module="att" title="Not shown for your role" description="The school has switched Attendance off for your role (Settings → Roles & permissions)." />
  }

  const columns: Column<SchoolRegisterRow>[] = [
    { id: 'section', header: 'Section', accessor: (r) => r.label, sortable: true, hideable: false, cell: (r) => <span className="font-semibold text-ink">{r.label}</span> },
    { id: 'teacher', header: 'Class teacher', accessor: (r) => r.classTeacher, sortable: true },
    {
      id: 'present',
      header: 'Present',
      align: 'right',
      accessor: (r) => r.present ?? -1,
      sortable: true,
      cell: (r) =>
        r.present == null ? (
          <StatusPill variant="bad" size="sm">
            Not marked
          </StatusPill>
        ) : (
          <span className="tabular-nums">{r.present}</span>
        ),
    },
    { id: 'total', header: 'Strength', align: 'right', accessor: (r) => r.total, sortable: true },
    { id: 'rate', header: 'Attendance', align: 'right', accessor: (r) => (r.present == null ? -1 : r.present / r.total), sortable: true, cell: (r) => (r.present == null ? '—' : pct(r.present / r.total)) },
    { id: 'at', header: 'Marked at', accessor: (r) => r.markedAt ?? '', cell: (r) => (r.markedAt ? formatTime(r.markedAt) : '—') },
    { id: 'by', header: 'Marked by', accessor: (r) => r.markedBy ?? '', cell: (r) => r.markedBy ?? <span className="text-ink3">—</span> },
  ]

  return (
    <div className="flex flex-col gap-4">
      <BarPanel title="Attendance by class" aside={`Today, ${formatDate(parseISODate(day))} · marked registers`} data={byClass} color={SERIES_BLUE} name="Present" format={pct0} domainMax={100} />
      <DataTable
        label="Attendance register"
        data={rows}
        columns={columns}
        getRowId={(r) => r.sectionId}
        pagination={false}
        maxHeight="min(60vh, 560px)"
        defaultDensity="dense"
        toolbar={<FilterBar filters={FILTERS} values={values} onChange={setValues} actions={
              <ReportActions
                reportId="attendance-register"
                title="Attendance register"
                rows={rows.length}
                onExport={
                  exportReport && canSee
                    ? () =>
                        exportReport({
                          report: 'attendance-register',
                          ...(typeof values.class === 'string' ? { className: values.class } : {}),
                          ...(values.status === 'marked' || values.status === 'unmarked' ? { status: values.status } : {}),
                        })
                    : undefined
                }
              />
            }
          />
        }
        footerRow={{
          section: `${rows.length} sections`,
          present: <span className="tabular-nums">{formatNumber(present)}</span>,
          total: <span className="tabular-nums">{formatNumber(strength)}</span>,
          rate: markedTotal ? pct(present / markedTotal) : '—',
          at: `${rows.length - marked.length} not marked`,
        }}
        emptyState={
          fromApi && !canSee ? (
            <EmptyState compact module="att" title="Not shown for your role" description="The school has switched Attendance off for your role (Settings → Roles & permissions)." />
          ) : (
            <EmptyState compact module="att" title="No sections match" description="Clear the filters to see every section." action={{ label: 'Clear filters', onClick: () => setValues({}) }} />
          )
        }
      />
      <ReportNote>
        Attendance is present ÷ strength in the registers marked so far ({formatNumber(present)} of {formatNumber(markedTotal)}). Same figures as the admin dashboard.
      </ReportNote>
    </div>
  )
}

/** Students in the sample sections under an attendance level, with the whole-school count for 75%. */
export function BelowThresholdReport() {
  // Prompt 27: a signed-in session reads the server's report (the whole school, this year).
  return useDataSource() === 'api' ? <BelowThresholdServerReport /> : <BelowThresholdMockReport />
}

function BelowThresholdMockReport() {
  const navigate = useNavigate()
  const students = useDataStore((s) => s.students)
  const FILTERS: FilterDef[] = [
    {
      type: 'select',
      id: 'threshold',
      label: 'Attendance',
      allLabel: `Below ${ATTENDANCE_THRESHOLD}%`,
      options: [
        { value: '80', label: 'Below 80%' },
        { value: '85', label: 'Below 85%' },
        { value: '90', label: 'Below 90%' },
      ],
    },
    { type: 'select', id: 'section', label: 'Class', options: [...new Set(students.map((s) => s.sectionId))].map((id) => ({ value: id, label: sectionLabel(id) })) },
  ]
  const [values, setValues] = useReportFilters(['threshold', 'section'])
  const threshold = Number(values.threshold ?? ATTENDANCE_THRESHOLD)
  // At 75% it's the shared list the dashboard alert, principal People, the students console and Ask AI use.
  const base = threshold === ATTENDANCE_THRESHOLD ? getStudentsBelow75() : students.filter((s) => s.attendancePct < threshold).sort((a, b) => a.attendancePct - b.attendancePct)
  const rows = base.filter((s) => !values.section || s.sectionId === values.section)
  const lowest = students.reduce((m, s) => Math.min(m, s.attendancePct), 100)
  const avg = rows.length ? rows.reduce((s, r) => s + r.attendancePct, 0) / rows.length : 0

  const columns: Column<Student>[] = [
    {
      id: 'student',
      header: 'Student',
      accessor: (s) => fullName(s),
      sortable: true,
      hideable: false,
      cell: (s) => (
        <button type="button" onClick={() => navigate(`/admin/students/${s.id}`)} className="cursor-pointer rounded-sm text-left font-semibold text-ink hover:underline">
          {fullName(s)}
        </button>
      ),
    },
    { id: 'class', header: 'Class', accessor: (s) => `${sectionLabel(s.sectionId)}-${String(s.rollNo).padStart(2, '0')}`, sortable: true, cell: (s) => `${sectionLabel(s.sectionId)} · Roll ${s.rollNo}` },
    {
      id: 'attendance',
      header: 'Attendance',
      align: 'right',
      accessor: (s) => s.attendancePct,
      sortable: true,
      cell: (s) => (
        <StatusPill variant={s.attendancePct < 75 ? 'bad' : 'warn'} size="sm">
          {s.attendancePct}%
        </StatusPill>
      ),
    },
    { id: 'phone', header: 'Parent phone', cell: (s) => <span className="tabular-nums">{getGuardiansOf(s.id)[0]?.phone ?? '—'}</span> },
  ]

  return (
    <div className="flex flex-col gap-4">
      <DataTable
        label="Below-threshold students"
        data={rows}
        columns={columns}
        getRowId={(s) => s.id}
        defaultDensity="dense"
        toolbar={<FilterBar filters={FILTERS} values={values} onChange={setValues} actions={<ReportActions reportId="below-threshold" title="Below-threshold students" rows={rows.length} />} />}
        footerRow={{ student: `${rows.length} ${rows.length === 1 ? 'student' : 'students'}`, attendance: rows.length ? `avg ${Math.round(avg)}%` : '—' }}
        emptyState={
          <EmptyState
            compact
            module="att"
            title={`Nobody in the sample sections is below ${threshold}%`}
            description={`The lowest attendance there is ${lowest}%. Raise the threshold to see who is closest.`}
            action={{ label: 'Show below 90%', onClick: () => setValues({ ...values, threshold: '90' }) }}
          />
        }
      />
      <ReportNote>
        Covers the {formatNumber(students.length)} students in the sample sections (attendance includes today). Below 75% it is the same list as the dashboard alert:{' '}
        {getStudentsBelow75().length} of the {STUDENTS_BELOW_75} students below 75% across the whole school.
      </ReportNote>
    </div>
  )
}

/** Students with a field UDISE+ or the board needs still blank (opened from Compliance → Fix). */
export function DataGapsReport() {
  // Prompt 27: a signed-in session reads the server's report (the school's own students).
  return useDataSource() === 'api' ? <DataGapsServerReport /> : <DataGapsMockReport />
}

function DataGapsMockReport() {
  const navigate = useNavigate()
  const FILTERS: FilterDef[] = [{ type: 'select', id: 'class', label: 'Class', options: CLASSES.map((c) => ({ value: c, label: `Class ${c}` })) }]
  const [values, setValues] = useReportFilters(['class'])
  const className = typeof values.class === 'string' ? values.class : undefined
  const rows = getMissingApaarStudents(className)

  const columns: Column<Student>[] = [
    {
      id: 'student',
      header: 'Student',
      accessor: (s) => fullName(s),
      sortable: true,
      hideable: false,
      cell: (s) => (
        <button type="button" onClick={() => navigate(`/admin/students/${s.id}`)} className="cursor-pointer rounded-sm text-left hover:underline">
          <span className="block font-semibold text-ink">{fullName(s)}</span>
          <span className="block text-xs text-ink3">Open the profile to add it</span>
        </button>
      ),
    },
    { id: 'class', header: 'Class', accessor: (s) => `${classOf(s.sectionId).padStart(2, '0')}-${s.rollNo}`, sortable: true, cell: (s) => `${sectionLabel(s.sectionId)} · Roll ${s.rollNo}` },
    { id: 'admission', header: 'Admission no.', accessor: (s) => s.admissionNo, cell: (s) => <span className="tabular-nums">{s.admissionNo}</span> },
    {
      id: 'parent',
      header: 'Parent',
      cell: (s) => {
        const g = getGuardiansOf(s.id)[0]
        return g ? (
          <span>
            <span className="block text-ink">{g.name}</span>
            <span className="block text-xs text-ink3 tabular-nums">{g.phone}</span>
          </span>
        ) : (
          '—'
        )
      },
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <DataTable
        label="Missing student data"
        data={rows}
        columns={columns}
        getRowId={(s) => s.id}
        defaultDensity="dense"
        pageSize={25}
        toolbar={<FilterBar filters={FILTERS} values={values} onChange={setValues} actions={<ReportActions reportId="data-gaps" title="Missing student data" rows={rows.length} />} />}
        footerRow={{ student: `${rows.length} ${rows.length === 1 ? 'student' : 'students'} without an APAAR ID` }}
        emptyState={
          <EmptyState
            compact
            module="stu"
            title="Every student here has an APAAR ID"
            description="Nothing is missing for UDISE+ or the board list in this view."
            action={className ? { label: 'Show every class', onClick: () => setValues({}) } : undefined}
          />
        }
      />
      <ReportNote>Open a student and add the APAAR ID on their profile; the UDISE+ and board-list checks update straight away.</ReportNote>
    </div>
  )
}
