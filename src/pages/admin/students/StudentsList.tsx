import { useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Award, Download, FileSpreadsheet, History, MessageSquare, UserPlus } from 'lucide-react'
import { formatDate, formatNumber, parseISODate, resultCount } from '@/lib/format'
import { fullName, getAllStudents, getGuardian, getSection, getLastRemarkDates, getNewStudentIds, getStudentsBelow75, routes, schoolSections, STUDENTS_BELOW_75, TODAY_ISO, type Guardian, type Student } from '@/mock'
import { useLiveData } from '@/store'
import { usePeopleCache } from '@/store/peopleCache'
import { apiIdOf } from '@/data/people/read'
import { useBoarderIds } from '@/pages/admin/hostel/HostelBedLine'
import { LoadGate } from '@/data/LoadGate'
import { useStudentsListLoader } from '@/data/people/loaders'
import { useSchoolDashboardStatus, useStudentFiguresStatus } from '@/data/dashboards/loaders'
import { useDataSource } from '@/data/source'
import { feeStatusKnown } from '@/lib/figures'
import { Avatar, DataTable, EmptyState, FilterBar, PageHeader, StatusDot, StatusPill, toast, type Column, type FilterDef, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { AddStudentPanel } from './AddStudentPanel'
import { BulkCertificatesDialog } from './CertificateDialogs'
import { FormerStudentsPanel } from './FormerStudentsPanel'
import { ImportDialog } from './ImportDialog'
import { MessagePanel } from './MessagePanel'
import { attendanceVariant, FEE_STATUS, profileUrl } from './studentsUi'
import { useCan } from '@/lib/permissions'
import { useYearWriteBlock } from '@/data/years/mode'

interface Row {
  student: Student
  guardian?: Guardian
  className: string
  sectionName: string
  label: string
  hasAttendance: boolean
  lastRemark?: string
  isNew: boolean
}

const exportName = (suffix: string) => `students-${suffix}-${TODAY_ISO}.xlsx`

/** /admin/students: every student on ZoCampus, with filters, bulk actions, Add student and Import. */
export default function StudentsList() {
  const loader = useStudentsListLoader()
  return (
    <LoadGate loader={loader}>
      <StudentsListScreen />
    </LoadGate>
  )
}

function StudentsListScreen() {
  const yearLock = useYearWriteBlock('setup')
  const data = useLiveData()
  // Prompt 27: each student's attendance this year and fee status from the API (they fill in when they arrive), and the
  // school's count for the below-75% note.
  useStudentFiguresStatus()
  useSchoolDashboardStatus()
  const fromApi = useDataSource() === 'api'
  const canEdit = useCan('students.edit')
  const canMessage = useCan('communication.circulars.manage')
  // The people cache (an API session), which getAllStudents reads; the mock store otherwise.
  const people = usePeopleCache()
  // Hostel (Task 9): the students in a bed now, when this school and role read Hostel.
  const boarderIds = useBoarderIds()
  const allStudents = getAllStudents()
  const newStudentIds = getNewStudentIds()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  // ?filter=below75 (dashboard alert) starts with the attendance toggle on.
  const [filters, setFilters] = useState<FilterValues>(() => (params.get('filter') === 'below75' ? { below75: true } : {}))
  const [importOpen, setImportOpen] = useState(false)
  // Prompt 34: students who have left aren't in this list; the panel is the way to their profiles.
  const [formerOpen, setFormerOpen] = useState(false)
  const [messageTo, setMessageTo] = useState<Student[] | null>(null)
  const [certificatesFor, setCertificatesFor] = useState<Student[] | null>(null)

  // ?add=1 (dashboard Quick actions) opens Add student.
  const addOpen = canEdit && params.get('add') === '1'
  const setAddOpen = (open: boolean) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (open) next.set('add', '1')
        else next.delete('add')
        return next
      },
      { replace: true },
    )

  const withRecords = useMemo(() => new Set(data.attendance.map((r) => r.studentId)), [data.attendance])
  const lastRemarks = getLastRemarkDates()

  const rows: Row[] = useMemo(() => {
    const isNew = new Set(newStudentIds)
    const ordered = [...newStudentIds.map((id) => allStudents.find((s) => s.id === id)).filter((s): s is Student => Boolean(s)), ...allStudents.filter((s) => !isNew.has(s.id))]
    return ordered.map((s) => {
      const section = schoolSections.find((x) => x.id === s.sectionId) ?? getSection(s.sectionId)
      return {
        student: s,
        guardian: getGuardian(s.guardianIds[0]),
        className: section?.className ?? '',
        sectionName: section?.sectionName ?? '',
        label: section ? `${section.className}-${section.sectionName}` : s.sectionId,
        // An API session: a figure exists once the student has a register day this year.
        hasAttendance: s.attendanceDays !== undefined ? s.attendanceDays > 0 : withRecords.has(s.id),
        lastRemark: lastRemarks.get(s.id),
        isNew: isNew.has(s.id),
      }
    })
    // lastRemarks and guardians change with the store, which data covers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, people, withRecords])

  const classes = [...new Set(rows.map((r) => r.className))].sort((a, b) => Number(b) - Number(a))
  const sectionLetters = [...new Set(rows.filter((r) => !filters.class || r.className === filters.class).map((r) => r.sectionName))].sort()

  const filterDefs: FilterDef[] = [
    { type: 'search', id: 'q', label: 'Search', placeholder: 'Name, admission no or guardian' },
    { type: 'select', id: 'class', label: 'Class', options: classes.map((c) => ({ value: c, label: `Class ${c}` })) },
    { type: 'select', id: 'section', label: 'Section', options: sectionLetters.map((l) => ({ value: l, label: l })) },
    { type: 'select', id: 'fee', label: 'Fees', options: (['paid', 'due', 'overdue'] as const).map((f) => ({ value: f, label: FEE_STATUS[f].label })) },
    { type: 'toggle', id: 'below75', label: 'Attendance below 75%' },
    { type: 'select', id: 'route', label: 'Transport', options: [...routes.map((r) => ({ value: r.id, label: `${r.name} · ${r.area}` })), { value: 'none', label: 'No transport' }] },
    ...(boarderIds ? [{ type: 'toggle', id: 'boarders', label: 'Boarders' } as const] : []),
  ]

  function changeFilters(next: FilterValues) {
    // A section only makes sense within the chosen class.
    if (next.class !== filters.class && next.section && !rows.some((r) => r.className === next.class && r.sectionName === next.section)) next = { ...next, section: undefined }
    setFilters(next)
  }

  // The same below-75% list as the dashboard alert, principal People, Reports and Ask AI.
  const below75 = new Set(getStudentsBelow75().map((s) => s.id))
  const rawQuery = typeof filters.q === 'string' ? filters.q.trim() : ''
  const q = rawQuery.toLowerCase()
  const qDigits = q.replace(/\D/g, '')
  const matches = (r: Row) =>
    [fullName(r.student), r.student.admissionNo, r.guardian?.name ?? ''].some((v) => v.toLowerCase().includes(q)) ||
    (qDigits.length >= 3 && (r.guardian?.phone.replace(/\D/g, '') ?? '').includes(qDigits))
  const filtered = rows.filter(
    (r) =>
      (!filters.class || r.className === filters.class) &&
      (!filters.section || r.sectionName === filters.section) &&
      (!filters.fee || (feeStatusKnown(r.student) && r.student.feeStatus === filters.fee)) &&
      (!filters.below75 || below75.has(r.student.id)) &&
      (!filters.route || (filters.route === 'none' ? !r.student.routeId : r.student.routeId === filters.route)) &&
      (!filters.boarders || !boarderIds || boarderIds.has(apiIdOf(r.student.id) ?? r.student.id)) &&
      (!q || matches(r)),
  )

  const columns: Column<Row>[] = [
    {
      id: 'name',
      header: 'Student',
      accessor: (r) => fullName(r.student),
      sortable: true,
      hideable: false,
      cell: (r) => (
        <span className="flex items-center gap-2.5">
          <Avatar name={fullName(r.student)} size="sm" />
          <span className="font-semibold text-ink">{fullName(r.student)}</span>
          {r.isNew && (
            <StatusPill variant="good" size="sm">
              New
            </StatusPill>
          )}
        </span>
      ),
    },
    { id: 'admissionNo', header: 'Admission no', accessor: (r) => r.student.admissionNo, sortable: true, cell: (r) => <span className="text-ink2 tabular-nums">{r.student.admissionNo}</span> },
    { id: 'class', header: 'Class', accessor: (r) => r.label, sortable: true, width: '80px' },
    { id: 'roll', header: 'Roll', accessor: (r) => r.student.rollNo, sortable: true, align: 'right', width: '64px' },
    {
      id: 'guardian',
      header: 'Primary guardian',
      accessor: (r) => r.guardian?.name,
      sortable: true,
      cell: (r) =>
        r.guardian ? (
          <span className="block leading-tight">
            <span className="block text-ink">{r.guardian.name}</span>
            <span className="block text-xs text-ink3 tabular-nums">{r.guardian.phone}</span>
          </span>
        ) : (
          <span className="text-ink3">—</span>
        ),
    },
    {
      id: 'attendance',
      header: 'Attendance',
      align: 'right',
      accessor: (r) => (r.hasAttendance ? r.student.attendancePct : null),
      sortable: true,
      cell: (r) =>
        r.hasAttendance ? (
          <span className="inline-flex items-center gap-1.5 tabular-nums">
            <StatusDot variant={attendanceVariant(r.student.attendancePct)} />
            {r.student.attendancePct}%
          </span>
        ) : (
          <span className="text-ink3" title="No registers on ZoCampus yet">
            —
          </span>
        ),
    },
    {
      id: 'fee',
      header: 'Fees',
      accessor: (r) => (feeStatusKnown(r.student) ? FEE_STATUS[r.student.feeStatus].order : null),
      sortable: true,
      cell: (r) =>
        feeStatusKnown(r.student) ? (
          <StatusPill variant={FEE_STATUS[r.student.feeStatus].variant} size="sm">
            {FEE_STATUS[r.student.feeStatus].label}
          </StatusPill>
        ) : (
          <span className="text-ink3" title="No fee account this year, or not shown for your role">
            —
          </span>
        ),
    },
    {
      id: 'remark',
      header: 'Last remark',
      accessor: (r) => r.lastRemark,
      sortable: true,
      cell: (r) => (r.lastRemark ? <span className="text-ink2">{formatDate(parseISODate(r.lastRemark))}</span> : <span className="text-ink3">—</span>),
    },
  ]

  const active = Object.values(filters).some((v) => v !== undefined && v !== '' && v !== false)

  return (
    <>
      <PageHeader
        title="Students"
        subtitle={`${formatNumber(allStudents.length)} students in ${new Set(allStudents.map((s) => s.sectionId)).size} sections on ZoCampus`}
        module="stu"
        actions={
          <>
            {fromApi && (
              <Button variant="outline" onClick={() => setFormerOpen(true)}>
                <History />
                Former students
              </Button>
            )}
            <Button variant="outline" onClick={() => toast.success(`Exported ${formatNumber(filtered.length)} students`, { description: exportName(active ? 'filtered' : 'all') })}>
              <Download />
              Export
            </Button>
            {canEdit && (
              <>
                <Button variant="outline" disabled={yearLock.blocked} title={yearLock.reason || undefined} onClick={() => setImportOpen(true)}>
                  <FileSpreadsheet />
                  Import from Excel
                </Button>
                <Button disabled={yearLock.blocked} title={yearLock.reason || undefined} onClick={() => setAddOpen(true)}>
                  <UserPlus />
                  Add student
                </Button>
              </>
            )}
          </>
        }
      />

      {filters.below75 && (
        <p className="mb-3 rounded-control bg-paper2 px-4 py-2.5 text-sm text-ink2">
          {fromApi ? (
            <>
              {below75.size} {below75.size === 1 ? 'student is' : 'students are'} below 75% attendance this year (of those with a register day): the same students the dashboard's alert counts.
            </>
          ) : (
            <>
              {below75.size} {below75.size === 1 ? 'student' : 'students'} in the sample sections {below75.size === 1 ? 'is' : 'are'} below 75% attendance. The dashboard's{' '}
              {STUDENTS_BELOW_75} counts the whole school, including sections whose registers are still on paper.
            </>
          )}
        </p>
      )}
      <DataTable
        label="Students"
        data={filtered}
        columns={columns}
        getRowId={(r) => r.student.id}
        onRowClick={(r) => navigate(profileUrl(r.student.id))}
        selectable
        pageSize={25}
        bulkActions={[
          ...(canMessage ? [{ label: (sel: Row[]) => `Send message (${sel.length})`, icon: MessageSquare, onClick: (sel: Row[]) => setMessageTo(sel.map((r) => r.student)) }] : []),
          // The mock's bonafide, study and conduct certificates have no API: not offered to a signed-in school.
          ...(fromApi ? [] : [{ label: 'Generate certificates', icon: Award, variant: 'outline' as const, onClick: (sel: Row[]) => setCertificatesFor(sel.map((r) => r.student)) }]),
          {
            label: 'Export selected',
            icon: Download,
            variant: 'outline',
            onClick: (sel) => toast.success(`Exported ${sel.length} ${sel.length === 1 ? 'student' : 'students'}`, { description: exportName('selected') }),
          },
        ]}
        toolbar={<FilterBar filters={filterDefs} values={filters} onChange={changeFilters} summary={resultCount(filtered.length, rows.length, 'student', 'students')} />}
        emptyState={
          <EmptyState
            compact
            module="stu"
            title={rawQuery ? `No students match "${rawQuery}"` : 'No students match these filters'}
            description={
              filters.below75
                ? 'Nobody else in these filters is below 75% attendance.'
                : 'Clear the filters or search for a different name, admission number or guardian.'
            }
            action={{ label: 'Clear filters', onClick: () => setFilters({}) }}
          />
        }
      />

      <AddStudentPanel
        open={addOpen}
        onOpenChange={setAddOpen}
        onAdded={() => {
          setFilters({})
        }}
      />
      <ImportDialog open={importOpen} onOpenChange={setImportOpen} />
      {fromApi && <FormerStudentsPanel open={formerOpen} onOpenChange={setFormerOpen} />}
      <MessagePanel open={messageTo !== null} onOpenChange={(o) => !o && setMessageTo(null)} students={messageTo ?? []} />
      <BulkCertificatesDialog open={certificatesFor !== null} onOpenChange={(o) => !o && setCertificatesFor(null)} students={certificatesFor ?? []} />
    </>
  )
}
