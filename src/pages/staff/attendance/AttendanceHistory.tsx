import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatMonthYear, formatTime, parseISODate } from '@/lib/format'
import {
  getPeriodSlot,
  getRegisterSummaries,
  getStaff,
  getStaffAttendanceDays,
  getStaffToday,
  HISTORY_DAYS,
  school,
  sectionLabel,
  subjectShort,
  TODAY_ISO,
  type AttendanceStatus,
  type RegisterSummary,
} from '@/mock'
import { useLiveData, useSession } from '@/store'
import {
  DataTable,
  EmptyState,
  FilterBar,
  PageHeader,
  SectionCard,
  StatusPill,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useTabParam,
  type Column,
  type FilterValues,
} from '@/components/app'
import { Button } from '@/components/ui/button'
import PlaceholderPage from '@/pages/PlaceholderPage'

const TABS = ['classes', 'mine'] as const
type Tab = (typeof TABS)[number]

/** /staff/attendance: the teacher's class registers and own check-ins. Other staff roles keep the placeholder. */
export default function AttendanceHistory() {
  const role = useSession((s) => s.currentRole)
  return role === 'teacher' ? <TeacherAttendance /> : <PlaceholderPage />
}

function TeacherAttendance() {
  useLiveData()
  const user = useSession((s) => s.currentUser)
  const [rawTab, setTab] = useTabParam<Tab>('classes')
  const tab: Tab = TABS.includes(rawTab) ? rawTab : 'classes'
  const teacher = getStaff(user?.id ?? '')
  if (!teacher) return null

  return (
    <>
      <PageHeader title="Attendance" subtitle={`${teacher.name} · ${teacher.sectionIds.map(sectionLabel).join(', ')}`} module="att" />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="classes">My classes</TabsTrigger>
          <TabsTrigger value="mine">My attendance</TabsTrigger>
        </TabsList>
        <TabsContent value="classes">
          <ClassRegisters sectionIds={teacher.sectionIds} />
        </TabsContent>
        <TabsContent value="mine">
          <MyAttendance staffId={teacher.id} leaveBalance={teacher.leaveBalance} />
        </TabsContent>
      </Tabs>
    </>
  )
}

// ── My classes ────────────────────────────────────────────────────────────────
const registerUrl = (r: RegisterSummary) => `/staff/attendance/mark/${r.sectionId}?date=${r.date}${r.period ? `&period=${r.period}` : ''}`

function registerLabel(r: RegisterSummary) {
  if (!r.period) return 'Daily register'
  const slot = getPeriodSlot(r.sectionId, r.date, r.period)
  return `Period ${r.period}${slot ? ` · ${subjectShort(slot.subjectId)}` : ''}`
}

function ClassRegisters({ sectionIds }: { sectionIds: string[] }) {
  const navigate = useNavigate()
  const [filters, setFilters] = useState<FilterValues>({})
  const fromDate = HISTORY_DAYS[Math.max(0, HISTORY_DAYS.length - 30)]
  const rows = getRegisterSummaries(sectionIds, fromDate).filter(
    (r) => (!filters.class || r.sectionId === filters.class) && (!filters.absences || r.absent > 0),
  )

  const columns: Column<RegisterSummary>[] = [
    {
      id: 'date',
      header: 'Date',
      sortable: true,
      accessor: (r) => `${r.date}${String(r.period ?? 0).padStart(2, '0')}`,
      cell: (r) => (
        <span className="whitespace-nowrap">
          {formatDate(parseISODate(r.date))}
          {r.date === TODAY_ISO && <span className="ml-1.5 text-xs font-semibold text-role">Today</span>}
        </span>
      ),
    },
    { id: 'class', header: 'Class', accessor: (r) => sectionLabel(r.sectionId), sortable: true, cell: (r) => <span className="font-semibold">{sectionLabel(r.sectionId)}</span> },
    { id: 'register', header: 'Register', accessor: registerLabel },
    {
      id: 'attendance',
      header: 'Attendance',
      accessor: (r) => r.present / r.total,
      sortable: true,
      cell: (r) => (
        <span className="flex items-center gap-2 whitespace-nowrap">
          <span className="font-semibold text-ink tabular-nums">
            {r.present}/{r.total}
          </span>
          <span className="text-ink3">· {r.absent} absent</span>
          {r.absent === 0 && (
            <StatusPill variant="good" size="sm">
              All present
            </StatusPill>
          )}
        </span>
      ),
    },
    { id: 'late', header: 'Late', align: 'right', accessor: (r) => r.late, sortable: true },
    { id: 'marked', header: 'Marked', align: 'right', accessor: (r) => r.markedAt ?? null, cell: (r) => <span className="text-ink3">{r.markedAt ? formatTime(r.markedAt) : '—'}</span> },
  ]

  return (
    <DataTable
      label="Class registers"
      data={rows}
      columns={columns}
      getRowId={(r) => `${r.date}|${r.sectionId}|${r.period ?? 0}`}
      onRowClick={(r) => navigate(registerUrl(r))}
      toolbar={
        <FilterBar
          filters={[
            { type: 'select', id: 'class', label: 'Class', options: sectionIds.map((s) => ({ value: s, label: sectionLabel(s) })) },
            { type: 'toggle', id: 'absences', label: 'With absences' },
          ]}
          values={filters}
          onChange={setFilters}
        />
      }
      emptyState={<EmptyState compact module="att" title="No registers match" description="Clear the filters to see every register." action={{ label: 'Clear filters', onClick: () => setFilters({}) }} />}
    />
  )
}

// ── My attendance ─────────────────────────────────────────────────────────────
const DOT: Record<AttendanceStatus, { label: string; dot: string }> = {
  present: { label: 'Present', dot: 'bg-good' },
  late: { label: 'Late', dot: 'bg-warn' },
  leave: { label: 'On leave', dot: 'bg-stu' },
  absent: { label: 'Absent', dot: 'bg-bad' },
  halfday: { label: 'Half day', dot: 'bg-[linear-gradient(90deg,var(--color-good)_50%,transparent_50%)] ring-1 ring-good ring-inset' },
  holiday: { label: 'Holiday', dot: 'bg-ink3/40' },
}
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const FIRST_MONTH = HISTORY_DAYS[0].slice(0, 7)
const CURRENT_MONTH = TODAY_ISO.slice(0, 7)

function shiftMonth(month: string, n: number) {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(y, m - 1 + n, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function MyAttendance({ staffId, leaveBalance }: { staffId: string; leaveBalance: { CL: number; SL: number; EL: number } }) {
  const [month, setMonth] = useState(CURRENT_MONTH)
  const today = getStaffToday(staffId)
  // The biometric history, today's live check-in, and any manual entry the office made (Staff console → Attendance).
  const records = getStaffAttendanceDays(staffId)
  const monthRecords = records.filter((r) => r.date.startsWith(month) && r.status !== 'holiday')
  const byDate = new Map(monthRecords.map((r) => [r.date, r]))
  const attended = monthRecords.filter((r) => r.status === 'present' || r.status === 'late').length + monthRecords.filter((r) => r.status === 'halfday').length * 0.5
  const pct = monthRecords.length ? Math.round((attended / monthRecords.length) * 100) : 0
  const tally = (s: AttendanceStatus) => monthRecords.filter((r) => r.status === s).length

  const [y, m] = month.split('-').map(Number)
  const days = new Date(y, m, 0).getDate()
  const offset = (new Date(y, m - 1, 1).getDay() + 6) % 7

  return (
    <div className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] items-start gap-6">
      <section className="overflow-hidden rounded-card border border-line bg-paper">
        <header className="flex items-center gap-1 border-b border-line px-4 py-2.5">
          <Button variant="ghost" size="icon-sm" aria-label="Previous month" disabled={month <= FIRST_MONTH} onClick={() => setMonth(shiftMonth(month, -1))}>
            <ChevronLeft />
          </Button>
          <h3 className="min-w-40 text-center text-base font-bold text-ink" aria-live="polite">
            {formatMonthYear(month)}
          </h3>
          <Button variant="ghost" size="icon-sm" aria-label="Next month" disabled={month >= CURRENT_MONTH} onClick={() => setMonth(shiftMonth(month, 1))}>
            <ChevronRight />
          </Button>
        </header>
        <div className="p-4">
          <div className="grid grid-cols-7 gap-1.5">
            {WEEK.map((d) => (
              <div key={d} className="pb-1 text-center text-xs font-semibold text-ink3">
                {d}
              </div>
            ))}
            {Array.from({ length: offset }, (_, i) => (
              <div key={`b-${i}`} aria-hidden />
            ))}
            {Array.from({ length: days }, (_, i) => {
              const iso = `${month}-${String(i + 1).padStart(2, '0')}`
              const rec = byDate.get(iso)
              const d = parseISODate(iso)
              const label = rec
                ? [
                    formatDate(d),
                    DOT[rec.status].label,
                    rec.checkIn && `in ${formatTime(rec.checkIn)}`,
                    rec.checkOut && `out ${formatTime(rec.checkOut)}`,
                    rec.manual && 'entered by the office',
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : `${formatDate(d)}${iso > TODAY_ISO ? ', upcoming' : d.getDay() === 0 ? ', Sunday' : ', no record'}`
              return (
                <div
                  key={iso}
                  title={label}
                  aria-label={label}
                  className={cn(
                    'flex h-14 flex-col items-center justify-center gap-1.5 rounded-control text-sm tabular-nums',
                    d.getDay() === 0 && 'bg-paper2/70',
                    rec ? 'font-semibold text-ink' : 'text-ink3/70',
                    iso === TODAY_ISO && 'ring-2 ring-role ring-inset',
                  )}
                >
                  {i + 1}
                  <span aria-hidden className={cn('size-2.5 rounded-full', rec ? DOT[rec.status].dot : 'bg-transparent')} />
                </div>
              )
            })}
          </div>
          <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-1.5 border-t border-line pt-3 text-xs text-ink2" aria-label="Legend">
            {(['present', 'late', 'leave', 'absent'] as AttendanceStatus[]).map((s) => (
              <li key={s} className="flex items-center gap-1.5">
                <span aria-hidden className={cn('size-2.5 rounded-full', DOT[s].dot)} />
                {DOT[s].label}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <div className="flex flex-col gap-4">
        <section className="rounded-card border border-line bg-paper p-5">
          <p className="text-sm font-semibold text-ink2">{formatMonthYear(month)}</p>
          <p className="mt-1 text-3xl font-extrabold tracking-tight text-ink">
            {attended % 1 ? attended.toFixed(1) : attended} of {monthRecords.length} days · {pct}%
          </p>
          <p className="mt-1 text-sm text-ink3">Days present (including late) out of working days recorded.</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <StatusPill variant="good">Present {tally('present')}</StatusPill>
            <StatusPill variant="warn">Late {tally('late')}</StatusPill>
            <StatusPill>Leave {tally('leave')}</StatusPill>
            <StatusPill variant="bad">Absent {tally('absent')}</StatusPill>
          </div>
        </section>
        <SectionCard title="Leave balance" aside={school.academicYear}>
          <dl className="grid grid-cols-3 divide-x divide-line">
            {(['CL', 'SL', 'EL'] as const).map((k) => (
              <div key={k} className="px-5 py-4 text-center">
                <dt className="text-xs font-semibold text-ink3">{k === 'CL' ? 'Casual' : k === 'SL' ? 'Sick' : 'Earned'}</dt>
                <dd className="text-2xl font-extrabold text-ink tabular-nums">{leaveBalance[k]}</dd>
              </div>
            ))}
          </dl>
        </SectionCard>
        {today?.checkIn && (
          <p className="text-sm text-ink3">
            Today: checked in {formatTime(today.checkIn)}
            {today.checkOut ? `, checked out ${formatTime(today.checkOut)}` : ''} · inside school
          </p>
        )}
      </div>
    </div>
  )
}
