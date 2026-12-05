import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Plus } from 'lucide-react'
import type { StatusKey } from '@/lib/design'
import { formatDate, formatMonthYear, monthName, parseISODate } from '@/lib/format'
import {
  attendancePctOf,
  fullName,
  getChildrenOf,
  getDailyAttendance,
  getStudentLeaves,
  sectionLabel,
} from '@/mock'
import { LoadGate } from '@/data/LoadGate'
import { attendanceBand } from '@shared/attendance-office'
import { useChildAttendanceLoader, yearStartOf } from '@/data/attendance/office-loaders'
import { useSelectedChildId } from '@/data/attendance/selected-child'
import { attendanceToday } from '@/data/attendance/today'
import { useLiveData, useSession } from '@/store'
import { useT, type Key } from '@/i18n'
import { EmptyState, PageHeader, SectionCard, StatTileLight, StatusPill } from '@/components/app'
import { Button } from '@/components/ui/button'
import { ApplyLeavePanel, useLeaveReasonLabel } from '@/components/parent/ApplyLeavePanel'
import {
  AttendanceCalendar,
  DAY_META,
  kindOf,
  LEAVE_STATUS,
  leaveCovering,
  useDayLabel,
  useLeaveStatusLabel,
  type DayKind,
} from './AttendanceCalendar'


const BAND_KEY: Record<'good' | 'warn' | 'bad', Key<'parentCore'>> = {
  good: 'att.band.good',
  warn: 'att.band.warn',
  bad: 'att.band.bad',
}

function band(pct: number): { variant: StatusKey; key: Key<'parentCore'> } {
  const variant = attendanceBand(pct)
  return { variant, key: BAND_KEY[variant] }
}

/** /parent/attendance: month calendar (60%) and summary (40%) for the selected child. */
export default function ParentAttendancePage() {
  // Prompt 14: the child's days this academic year and their leave requests from the API.
  const loader = useChildAttendanceLoader(useSelectedChildId())
  return (
    <LoadGate loader={loader}>
      <ParentAttendance />
    </LoadGate>
  )
}

function ParentAttendance() {
  useLiveData()
  const TODAY_ISO = attendanceToday()
  // The academic year starts in April; the calendar can't go past the current month.
  const FIRST_MONTH = yearStartOf(TODAY_ISO).slice(0, 7)
  const CURRENT_MONTH = TODAY_ISO.slice(0, 7)
  const t = useT('parentCore')
  const c = useT('common')
  const dayLabel = useDayLabel()
  const leaveStatusLabel = useLeaveStatusLabel()
  const reasonLabel = useLeaveReasonLabel()
  const navigate = useNavigate()
  const user = useSession((s) => s.currentUser)
  const selectedId = useSession((s) => s.selectedChildId)
  const [params, setParams] = useSearchParams()
  const [leave, setLeave] = useState({ open: false, from: TODAY_ISO, to: TODAY_ISO })

  const children = user ? getChildrenOf(user.id) : []
  const child = children.find((ch) => ch.id === selectedId) ?? children[0]
  if (!child) {
    return (
      <EmptyState
        title={t('noChild.title')}
        description={t('noChild.description')}
        action={{ label: t('noChild.switchRole'), onClick: () => navigate('/switch') }}
      />
    )
  }

  const range = (from: string, to: string) =>
    from === to ? formatDate(parseISODate(from)) : t('range', { from: formatDate(parseISODate(from)), to: formatDate(parseISODate(to)) })

  const requested = params.get('month')
  const month = requested && /^\d{4}-\d{2}$/.test(requested) && requested >= FIRST_MONTH && requested <= CURRENT_MONTH ? requested : CURRENT_MONTH
  const setMonth = (m: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (m === CURRENT_MONTH) next.delete('month')
        else next.set('month', m)
        return next
      },
      { replace: true },
    )
  const openLeave = (from = TODAY_ISO, to = from) => setLeave({ open: true, from, to })

  // ── Month summary ──
  const leaves = getStudentLeaves(child.id)
  const monthRecords = getDailyAttendance(child.id, month).filter((r) => r.status !== 'holiday')
  const kinds = monthRecords.map((r) => kindOf(r, leaveCovering(leaves, r.date)))
  const count = (k: DayKind) => kinds.filter((x) => x === k).length
  const working = monthRecords.length
  const present = count('present')
  const halfDays = count('halfday')
  const absent = count('absent')
  const onLeave = count('leave')
  const late = count('late')
  const monthPct = working ? attendancePctOf(monthRecords) : null
  const monthLabel = monthName(Number(month.slice(5, 7)) - 1, 'long')

  // ── Term view ──
  const allRecords = getDailyAttendance(child.id, '')
  const termPct = attendancePctOf(allRecords)
  const recentAbsences = allRecords
    .filter((r) => r.status === 'absent' || r.status === 'leave' || r.status === 'halfday')
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 5)
  const requests = [...leaves].sort((a, b) => b.appliedOn.localeCompare(a.appliedOn))

  return (
    <>
      <PageHeader
        title={c('attendance')}
        subtitle={`${fullName(child)} · ${t('classRoll', { section: sectionLabel(child.sectionId), roll: child.rollNo })}`}
      />

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {/* ── Left (60%): calendar and leave requests ── */}
        <div className="flex min-w-0 flex-col gap-4">
          <AttendanceCalendar
            studentId={child.id}
            firstName={child.firstName}
            month={month}
            minMonth={FIRST_MONTH}
            maxMonth={CURRENT_MONTH}
            onMonthChange={setMonth}
            onAddReason={(iso) => openLeave(iso)}
          />

          <SectionCard title={t('att.leaveRequests')} aside={requests.length ? String(requests.length) : undefined}>
            {requests.length ? (
              <ul className="divide-y divide-line">
                {requests.map((l) => {
                  const detail = `${reasonLabel(l.reason)}${l.note ? ` · ${l.note}` : ''} · ${t('att.requested', { date: formatDate(parseISODate(l.appliedOn)) })}`
                  return (
                    <li key={l.id} className="flex items-center justify-between gap-3 px-5 py-3.5">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-ink">{range(l.from, l.to)}</p>
                        <p className="truncate text-xs text-ink3" title={detail}>
                          {detail}
                        </p>
                      </div>
                      <StatusPill variant={LEAVE_STATUS[l.status].pill} size="sm">
                        {leaveStatusLabel(l.status)}
                      </StatusPill>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <EmptyState
                compact
                title={t('att.noRequestsTitle')}
                description={t('att.noRequestsDesc', { name: child.firstName })}
                action={{ label: t('applyLeave'), onClick: () => openLeave() }}
              />
            )}
          </SectionCard>
        </div>

        {/* ── Right (40%): summary ── */}
        <div className="flex min-w-0 flex-col gap-4">
          <div className="grid grid-cols-2 gap-3">
            <StatTileLight compact module="att" label={t('att.workingDays')} value={String(working)} sub={t('att.inMonth', { month: monthLabel })} icon={false} />
            <StatTileLight
              compact
              module="att"
              label={c('att.present')}
              value={String(present)}
              sub={halfDays ? t('att.plusHalfDays', { count: halfDays }) : t('att.fullDays')}
              icon={false}
            />
            <StatTileLight
              compact
              module="att"
              label={c('att.absent')}
              value={String(absent + onLeave)}
              sub={onLeave ? t('att.onApprovedLeave', { count: onLeave }) : t('att.daysMissed')}
              icon={false}
            />
            <StatTileLight compact module="att" label={c('att.late')} value={String(late)} sub={t('att.afterBell')} icon={false} />
          </div>

          <section className="rounded-card border border-line bg-paper p-5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-ink2">{formatMonthYear(month)}</p>
                <p className="mt-1 text-5xl leading-none font-extrabold tracking-tight text-ink tabular-nums">{monthPct == null ? '—' : `${monthPct}%`}</p>
                <p className="mt-2 text-sm text-ink3">{t('att.termLine', { pct: termPct })}</p>
              </div>
              {monthPct == null ? (
                <StatusPill>{t('att.noRecords')}</StatusPill>
              ) : (
                <StatusPill variant={band(monthPct).variant}>{t(band(monthPct).key)}</StatusPill>
              )}
            </div>
          </section>

          <Button size="lg" className="w-full" onClick={() => openLeave()}>
            <Plus />
            {t('applyLeave')}
          </Button>

          <SectionCard title={t('att.recentAbsences')}>
            {recentAbsences.length ? (
              <ul className="divide-y divide-line">
                {recentAbsences.map((r) => {
                  const lv = leaveCovering(leaves, r.date)
                  const kind = kindOf(r, lv)
                  const why = lv ? `${reasonLabel(lv.reason)}${lv.status === 'pending' ? ` · ${t('att.waitingSuffix')}` : ''}` : t('att.noReason')
                  return (
                    <li key={r.id}>
                      <button
                        type="button"
                        onClick={() => setMonth(r.date.slice(0, 7))}
                        className="flex w-full cursor-pointer items-center justify-between gap-3 px-5 py-3 text-left hover:bg-paper2"
                      >
                        <span className="min-w-0">
                          <span className="block text-sm font-semibold text-ink">{formatDate(parseISODate(r.date))}</span>
                          <span className="block truncate text-xs text-ink3" title={why}>
                            {why}
                          </span>
                        </span>
                        <StatusPill variant={DAY_META[kind].pill} size="sm">
                          {dayLabel(kind)}
                        </StatusPill>
                      </button>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <EmptyState
                compact
                title={t('att.noAbsencesTitle')}
                description={t('att.noAbsencesDesc', { name: child.firstName })}
                action={{ label: t('applyLeave'), onClick: () => openLeave() }}
              />
            )}
          </SectionCard>
        </div>
      </div>

      <ApplyLeavePanel
        open={leave.open}
        onOpenChange={(open) => setLeave((s) => ({ ...s, open }))}
        student={child}
        defaultFrom={leave.from}
        defaultTo={leave.to}
      />
    </>
  )
}
