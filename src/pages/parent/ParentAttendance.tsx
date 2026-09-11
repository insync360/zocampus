import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Plus } from 'lucide-react'
import type { StatusKey } from '@/lib/design'
import { formatDate, formatMonthYear, parseISODate } from '@/lib/format'
import {
  attendancePctOf,
  fullName,
  getAttendance,
  getChildrenOf,
  getStudentLeaves,
  sectionLabel,
  TODAY_ISO,
} from '@/mock'
import { useLiveData, useSession } from '@/store'
import { EmptyState, PageHeader, SectionCard, StatTileLight, StatusPill } from '@/components/app'
import { Button } from '@/components/ui/button'
import { ApplyLeavePanel } from '@/components/parent/ApplyLeavePanel'
import { AttendanceCalendar, DAY_META, kindOf, LEAVE_STATUS, leaveCovering, type DayKind } from './AttendanceCalendar'

/** The academic year starts in April; the calendar can't go past the current month. */
const FIRST_MONTH = '2026-04'
const CURRENT_MONTH = TODAY_ISO.slice(0, 7)

function band(pct: number): { variant: StatusKey; label: string } {
  if (pct >= 90) return { variant: 'good', label: 'On track' }
  if (pct >= 75) return { variant: 'warn', label: 'Needs attention' }
  return { variant: 'bad', label: 'Below 75%' }
}

const range = (from: string, to: string) =>
  from === to ? formatDate(parseISODate(from)) : `${formatDate(parseISODate(from))} to ${formatDate(parseISODate(to))}`

/** /parent/attendance: month calendar (60%) and summary (40%) for the selected child. */
export default function ParentAttendance() {
  useLiveData()
  const navigate = useNavigate()
  const user = useSession((s) => s.currentUser)
  const selectedId = useSession((s) => s.selectedChildId)
  const [params, setParams] = useSearchParams()
  const [leave, setLeave] = useState({ open: false, from: TODAY_ISO, to: TODAY_ISO })

  const children = user ? getChildrenOf(user.id) : []
  const child = children.find((c) => c.id === selectedId) ?? children[0]
  if (!child) {
    return (
      <EmptyState
        title="No children linked yet"
        description="Ask the school office to link your child to this account."
        action={{ label: 'Switch role', onClick: () => navigate('/switch') }}
      />
    )
  }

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
  const monthRecords = getAttendance(child.id, month).filter((r) => !r.period && r.status !== 'holiday')
  const kinds = monthRecords.map((r) => kindOf(r, leaveCovering(leaves, r.date)))
  const count = (k: DayKind) => kinds.filter((x) => x === k).length
  const working = monthRecords.length
  const present = count('present')
  const halfDays = count('halfday')
  const absent = count('absent')
  const onLeave = count('leave')
  const late = count('late')
  const monthPct = working ? attendancePctOf(monthRecords) : null
  const monthName = formatMonthYear(month).split(' ')[0]

  // ── Term view ──
  const allRecords = getAttendance(child.id, '').filter((r) => !r.period)
  const termPct = attendancePctOf(allRecords)
  const recentAbsences = allRecords
    .filter((r) => r.status === 'absent' || r.status === 'leave' || r.status === 'halfday')
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 5)
  const requests = [...leaves].sort((a, b) => b.appliedOn.localeCompare(a.appliedOn))

  return (
    <>
      <PageHeader title="Attendance" subtitle={`${fullName(child)} · Class ${sectionLabel(child.sectionId)} · Roll ${child.rollNo}`} />

      <div className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] items-start gap-6">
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

          <SectionCard title="Leave requests" aside={requests.length ? String(requests.length) : undefined}>
            {requests.length ? (
              <ul className="divide-y divide-line">
                {requests.map((l) => (
                  <li key={l.id} className="flex items-center justify-between gap-3 px-5 py-3.5">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-ink">{range(l.from, l.to)}</p>
                      <p className="truncate text-xs text-ink3">
                        {l.reason}
                        {l.note ? ` · ${l.note}` : ''} · Requested {formatDate(parseISODate(l.appliedOn))}
                      </p>
                    </div>
                    <StatusPill variant={LEAVE_STATUS[l.status].pill} size="sm">
                      {LEAVE_STATUS[l.status].label}
                    </StatusPill>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState
                compact
                title="No leave requests yet"
                description={`Apply leave when ${child.firstName} will miss school.`}
                action={{ label: 'Apply leave', onClick: () => openLeave() }}
              />
            )}
          </SectionCard>
        </div>

        {/* ── Right (40%): summary ── */}
        <div className="flex min-w-0 flex-col gap-4">
          <div className="grid grid-cols-2 gap-3">
            <StatTileLight compact module="att" label="Working days" value={String(working)} sub={`In ${monthName}`} icon={false} />
            <StatTileLight compact module="att" label="Present" value={String(present)} sub={halfDays ? `+ ${halfDays} half ${halfDays === 1 ? 'day' : 'days'}` : 'Full days'} icon={false} />
            <StatTileLight compact module="att" label="Absent" value={String(absent + onLeave)} sub={onLeave ? `${onLeave} on approved leave` : 'Days missed'} icon={false} />
            <StatTileLight compact module="att" label="Late" value={String(late)} sub="After the bell" icon={false} />
          </div>

          <section className="rounded-card border border-line bg-paper p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-ink2">{formatMonthYear(month)}</p>
                <p className="mt-1 text-5xl leading-none font-extrabold tracking-tight text-ink tabular-nums">{monthPct == null ? '—' : `${monthPct}%`}</p>
                <p className="mt-2 text-sm text-ink3">
                  {termPct}% this term · board exams need 75%
                </p>
              </div>
              {monthPct == null ? <StatusPill>No records</StatusPill> : <StatusPill variant={band(monthPct).variant}>{band(monthPct).label}</StatusPill>}
            </div>
          </section>

          <Button size="lg" className="w-full" onClick={() => openLeave()}>
            <Plus />
            Apply leave
          </Button>

          <SectionCard title="Recent absences">
            {recentAbsences.length ? (
              <ul className="divide-y divide-line">
                {recentAbsences.map((r) => {
                  const lv = leaveCovering(leaves, r.date)
                  const meta = DAY_META[kindOf(r, lv)]
                  return (
                    <li key={r.id}>
                      <button
                        type="button"
                        onClick={() => setMonth(r.date.slice(0, 7))}
                        className="flex w-full cursor-pointer items-center justify-between gap-3 px-5 py-3 text-left hover:bg-paper2"
                      >
                        <span className="min-w-0">
                          <span className="block text-sm font-semibold text-ink">{formatDate(parseISODate(r.date))}</span>
                          <span className="block truncate text-xs text-ink3">
                            {lv ? `${lv.reason}${lv.status === 'pending' ? ' · waiting for class teacher' : ''}` : 'No reason recorded'}
                          </span>
                        </span>
                        <StatusPill variant={meta.pill} size="sm">
                          {meta.label}
                        </StatusPill>
                      </button>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <EmptyState
                compact
                title="No absences this term"
                description={`${child.firstName} hasn't missed a day. Apply leave if a day off is coming up.`}
                action={{ label: 'Apply leave', onClick: () => openLeave() }}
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
