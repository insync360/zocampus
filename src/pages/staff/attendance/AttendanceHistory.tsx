import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatMonthYear, formatTime, parseISODate, weekdayName } from '@/lib/format'
import { useT, type TFunction } from '@/i18n'
import {
  getLeaveBalance,
  getPeriodSlot,
  getRegisterSummaries,
  getStaff,
  getStaffAttendanceDays,
  getStaffToday,
  HISTORY_DAYS,
  school,
  sectionLabel,
  subjectShort,
  type AttendanceStatus,
  type RegisterSummary,
} from '@/mock'
import { useLiveData, useSession } from '@/store'
import { useMyLeaveStatus } from '@/data/hr/loaders'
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
import { LoadGate } from '@/data/LoadGate'
import { useAttendanceHistoryLoader } from '@/data/attendance/loaders'
import { useMyStaffDaysLoader, yearStartOf } from '@/data/attendance/office-loaders'
import { isApiSource } from '@/data/source'
import { combineLoaders } from '@/data/loader'
import { attendanceToday, historyFrom } from '@/data/attendance/today'

const TABS = ['classes', 'mine'] as const
type Tab = (typeof TABS)[number]

/** /staff/attendance: the teacher's class registers and own check-ins. Other staff roles keep the placeholder. */
export default function AttendanceHistory() {
  const role = useSession((s) => s.currentRole)
  return role === 'teacher' ? <LoadedTeacherAttendance /> : <PlaceholderPage />
}

/** Prompt 13: in an API session the last 30 school days of registers load first. */
function LoadedTeacherAttendance() {
  const userId = useSession((s) => s.currentUser?.id)
  // Prompt 14: My attendance (her check-ins this year) from the API too.
  const loader = combineLoaders(useAttendanceHistoryLoader(), useMyStaffDaysLoader(userId))
  return (
    <LoadGate loader={loader}>
      <TeacherAttendance />
    </LoadGate>
  )
}

function TeacherAttendance() {
  useLiveData()
  const t = useT('teacher')
  const c = useT('common')
  const user = useSession((s) => s.currentUser)
  const [rawTab, setTab] = useTabParam<Tab>('classes')
  const tab: Tab = TABS.includes(rawTab) ? rawTab : 'classes'
  const teacher = getStaff(user?.id ?? '')
  if (!teacher) return null

  return (
    <>
      <PageHeader title={c('attendance')} subtitle={`${teacher.name} · ${teacher.sectionIds.map(sectionLabel).join(', ')}`} module="att" />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="classes">{t('myClasses')}</TabsTrigger>
          <TabsTrigger value="mine">{t('history.myAttendance')}</TabsTrigger>
        </TabsList>
        <TabsContent value="classes">
          <ClassRegisters sectionIds={teacher.sectionIds} />
        </TabsContent>
        <TabsContent value="mine">
          <MyAttendance staffId={teacher.id} />
        </TabsContent>
      </Tabs>
    </>
  )
}

/** Days left of one type, or "—" until the balance is known (an API session's load). */
const leaveLeft = (balance: ReturnType<typeof getLeaveBalance>, type: string) => {
  const b = balance.find((x) => x.type === type)
  return b?.known ? b.left : '—'
}

// ── My classes ────────────────────────────────────────────────────────────────
const registerUrl = (r: RegisterSummary) => `/staff/attendance/mark/${r.sectionId}?date=${r.date}${r.period ? `&period=${r.period}` : ''}`

function registerLabel(r: RegisterSummary, t: TFunction<'teacher'>, c: TFunction<'common'>) {
  if (!r.period) return t('dailyRegister')
  const slot = getPeriodSlot(r.sectionId, r.date, r.period)
  return `${c('periodN', { n: r.period })}${slot ? ` · ${subjectShort(slot.subjectId)}` : ''}`
}

function ClassRegisters({ sectionIds }: { sectionIds: string[] }) {
  const navigate = useNavigate()
  const t = useT('teacher')
  const c = useT('common')
  const [filters, setFilters] = useState<FilterValues>({})
  const fromDate = historyFrom()
  const rows = getRegisterSummaries(sectionIds, fromDate).filter(
    (r) => (!filters.class || r.sectionId === filters.class) && (!filters.absences || r.absent > 0),
  )

  const columns: Column<RegisterSummary>[] = [
    {
      id: 'date',
      header: c('date'),
      sortable: true,
      accessor: (r) => `${r.date}${String(r.period ?? 0).padStart(2, '0')}`,
      cell: (r) => (
        <span className="whitespace-nowrap">
          {formatDate(parseISODate(r.date))}
          {r.date === attendanceToday() && <span className="ml-1.5 text-xs font-semibold text-role">{c('today')}</span>}
        </span>
      ),
    },
    { id: 'class', header: c('class'), accessor: (r) => sectionLabel(r.sectionId), sortable: true, cell: (r) => <span className="font-semibold">{sectionLabel(r.sectionId)}</span> },
    { id: 'register', header: t('history.register'), accessor: (r) => registerLabel(r, t, c) },
    {
      id: 'attendance',
      header: c('attendance'),
      accessor: (r) => r.present / r.total,
      sortable: true,
      cell: (r) => (
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-semibold whitespace-nowrap text-ink tabular-nums">
            {r.present}/{r.total}
          </span>
          <span className="whitespace-nowrap text-ink3">· {t('nAbsent', { count: r.absent })}</span>
          {r.absent === 0 && (
            <StatusPill variant="good" size="sm">
              {t('history.allPresent')}
            </StatusPill>
          )}
        </span>
      ),
    },
    { id: 'late', header: c('att.late'), align: 'right', accessor: (r) => r.late, sortable: true },
    {
      id: 'marked',
      header: t('history.marked'),
      align: 'right',
      accessor: (r) => r.markedAt ?? null,
      cell: (r) => <span className="whitespace-nowrap text-ink3">{r.markedAt ? formatTime(r.markedAt) : '—'}</span>,
    },
  ]

  return (
    <DataTable
      label={t('history.tableLabel')}
      data={rows}
      columns={columns}
      getRowId={(r) => `${r.date}|${r.sectionId}|${r.period ?? 0}`}
      onRowClick={(r) => navigate(registerUrl(r))}
      toolbar={
        <FilterBar
          filters={[
            { type: 'select', id: 'class', label: c('class'), options: sectionIds.map((s) => ({ value: s, label: sectionLabel(s) })) },
            { type: 'toggle', id: 'absences', label: t('history.withAbsences') },
          ]}
          values={filters}
          onChange={setFilters}
        />
      }
      emptyState={
        <EmptyState
          compact
          module="att"
          title={t('history.emptyTitle')}
          description={t('history.emptyDesc')}
          action={{ label: c('clearFilters'), onClick: () => setFilters({}) }}
        />
      }
    />
  )
}

// ── My attendance ─────────────────────────────────────────────────────────────
const DOT: Record<AttendanceStatus, string> = {
  present: 'bg-good',
  late: 'bg-warn',
  leave: 'bg-stu',
  absent: 'bg-bad',
  halfday: 'bg-[linear-gradient(90deg,var(--color-good)_50%,transparent_50%)] ring-1 ring-good ring-inset',
  holiday: 'bg-ink3/40',
}
/** Monday first (0 = Sunday, as Date.getDay). */
const WEEK = [1, 2, 3, 4, 5, 6, 0]

function shiftMonth(month: string, n: number) {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(y, m - 1 + n, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function MyAttendance({ staffId }: { staffId: string }) {
  // Prompt 28: her own leave balances from the API's ledger (a real session), without holding the page.
  useMyLeaveStatus()
  const leaveBalance = getLeaveBalance(staffId)
  const t = useT('teacher')
  const c = useT('common')
  // The demo's history, or (signed in) this academic year, up to this month.
  const CURRENT_MONTH = attendanceToday().slice(0, 7)
  const FIRST_MONTH = (isApiSource() ? yearStartOf(attendanceToday()) : HISTORY_DAYS[0]).slice(0, 7)
  const [month, setMonth] = useState(CURRENT_MONTH)
  const today = getStaffToday(staffId)
  // The biometric history, today's live check-in, and any manual entry the office made (Staff console → Attendance).
  const records = getStaffAttendanceDays(staffId)
  const monthRecords = records.filter((r) => r.date.startsWith(month) && r.status !== 'holiday')
  const byDate = new Map(monthRecords.map((r) => [r.date, r]))
  const attended = monthRecords.filter((r) => r.status === 'present' || r.status === 'late').length + monthRecords.filter((r) => r.status === 'halfday').length * 0.5
  const pct = monthRecords.length ? Math.round((attended / monthRecords.length) * 100) : 0
  const tally = (s: AttendanceStatus) => monthRecords.filter((r) => r.status === s).length
  const dotLabel = (s: AttendanceStatus) => (s === 'leave' ? t('history.onLeave') : c(s === 'halfday' ? 'att.halfDay' : `att.${s}`))

  const [y, m] = month.split('-').map(Number)
  const days = new Date(y, m, 0).getDate()
  const offset = (new Date(y, m - 1, 1).getDay() + 6) % 7

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <section className="overflow-hidden rounded-card border border-line bg-paper">
        <header className="flex items-center gap-1 border-b border-line px-4 py-2.5">
          <Button variant="ghost" size="icon-sm" aria-label={t('history.prevMonth')} disabled={month <= FIRST_MONTH} onClick={() => setMonth(shiftMonth(month, -1))}>
            <ChevronLeft />
          </Button>
          <h3 className="min-w-40 text-center text-base font-bold text-ink" aria-live="polite">
            {formatMonthYear(month)}
          </h3>
          <Button variant="ghost" size="icon-sm" aria-label={t('history.nextMonth')} disabled={month >= CURRENT_MONTH} onClick={() => setMonth(shiftMonth(month, 1))}>
            <ChevronRight />
          </Button>
        </header>
        <div className="p-4">
          <div className="grid grid-cols-7 gap-1.5">
            {WEEK.map((d) => (
              <div key={d} className="pb-1 text-center text-xs font-semibold text-ink3">
                {weekdayName(d)}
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
                    dotLabel(rec.status),
                    rec.checkIn && t('history.in', { time: formatTime(rec.checkIn) }),
                    rec.checkOut && t('history.out', { time: formatTime(rec.checkOut) }),
                    rec.manual && t('history.manual'),
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : t(iso > attendanceToday() ? 'history.upcoming' : d.getDay() === 0 ? 'history.sunday' : 'history.noRecord', { date: formatDate(d) })
              return (
                <div
                  key={iso}
                  title={label}
                  aria-label={label}
                  className={cn(
                    'flex h-14 flex-col items-center justify-center gap-1.5 rounded-control text-sm tabular-nums',
                    d.getDay() === 0 && 'bg-paper2/70',
                    rec ? 'font-semibold text-ink' : 'text-ink3/70',
                    iso === attendanceToday() && 'ring-2 ring-role ring-inset',
                  )}
                >
                  {i + 1}
                  <span aria-hidden className={cn('size-2.5 rounded-full', rec ? DOT[rec.status] : 'bg-transparent')} />
                </div>
              )
            })}
          </div>
          <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-1.5 border-t border-line pt-3 text-xs text-ink2" aria-label={t('legend')}>
            {(['present', 'late', 'leave', 'absent'] as AttendanceStatus[]).map((s) => (
              <li key={s} className="flex items-center gap-1.5">
                <span aria-hidden className={cn('size-2.5 rounded-full', DOT[s])} />
                {dotLabel(s)}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <div className="flex min-w-0 flex-col gap-4">
        <section className="rounded-card border border-line bg-paper p-5">
          <p className="text-sm font-semibold text-ink2">{formatMonthYear(month)}</p>
          <p className="mt-1 text-3xl font-extrabold tracking-tight text-ink">
            {t('history.summary', { attended: attended % 1 ? attended.toFixed(1) : attended, total: monthRecords.length, pct })}
          </p>
          <p className="mt-1 text-sm text-ink3">{t('history.summaryHint')}</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <StatusPill variant="good">
              {c('att.present')} {tally('present')}
            </StatusPill>
            <StatusPill variant="warn">
              {c('att.late')} {tally('late')}
            </StatusPill>
            <StatusPill>
              {c('att.leave')} {tally('leave')}
            </StatusPill>
            <StatusPill variant="bad">
              {c('att.absent')} {tally('absent')}
            </StatusPill>
          </div>
        </section>
        <SectionCard title={t('history.leaveBalance')} aside={school.academicYear}>
          <dl className="grid grid-cols-3 divide-x divide-line">
            {(['CL', 'SL', 'EL'] as const).map((k) => (
              <div key={k} className="px-5 py-4 text-center">
                <dt className="text-xs font-semibold text-ink3">{t(`history.leave.${k}`)}</dt>
                <dd className="text-2xl font-extrabold text-ink tabular-nums">{leaveLeft(leaveBalance, k)}</dd>
              </div>
            ))}
          </dl>
        </SectionCard>
        {today?.checkIn && (
          <p className="text-sm text-ink3">
            {today.checkOut
              ? t('history.todayInOut', { in: formatTime(today.checkIn), out: formatTime(today.checkOut) })
              : t('history.todayIn', { in: formatTime(today.checkIn) })}
          </p>
        )}
      </div>
    </div>
  )
}
