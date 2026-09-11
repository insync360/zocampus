import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ChevronRight, CircleCheck, IndianRupee, MessageSquare } from 'lucide-react'
import { cn } from '@/lib/utils'
import { EVENT_STYLE, MODULES, STATUS, type ModuleKey, type StatusKey } from '@/lib/design'
import {
  formatDate,
  formatDateLong,
  formatDateTime,
  formatDayMonth,
  formatINR,
  formatRelativeDay,
  formatTime,
  parseISODate,
} from '@/lib/format'
import { cbseGrade } from '@/lib/grades'
import {
  fullName,
  getChildrenOf,
  getEventsOn,
  getFeeAccount,
  getHomework,
  getInboxFor,
  getLatestExamMarks,
  getReportsFor,
  getRoute,
  getSection,
  getStaff,
  getStudentLeaves,
  getSubject,
  getTodayAttendance,
  sectionLabel,
  subjectShort,
  TODAY,
  TODAY_ISO,
  type AttendanceStatus,
} from '@/mock'
import { useDataStore, useLiveData, useSession } from '@/store'
import { Avatar, EmptyState, PageHeader, StatTileLight, StatusDot, StatusPill } from '@/components/app'
import { Button } from '@/components/ui/button'
import { ApplyLeavePanel } from '@/components/parent/ApplyLeavePanel'
import { BusPanel } from './BusPanel'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const ATTENDANCE_TEXT: Record<AttendanceStatus, [string, StatusKey]> = {
  present: ['Marked present', 'good'],
  absent: ['Marked absent', 'bad'],
  late: ['Marked late', 'warn'],
  halfday: ['Marked half day', 'warn'],
  leave: ['On leave today', 'neutral'],
  holiday: ['School holiday', 'neutral'],
}

const isoOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const shiftDays = (n: number) => {
  const d = new Date(TODAY)
  d.setDate(d.getDate() + n)
  return d
}

interface FeedItem {
  id: string
  module: ModuleKey
  title: string
  subtitle: string
  time: string
  to: string
  status?: StatusKey
  action?: { label: string; onClick: () => void }
  badge?: ReactNode
  onOpen?: () => void
}

/** /parent: the selected child's day. Everything follows the child switcher in the sidebar. */
export default function ParentHome() {
  useLiveData()
  const navigate = useNavigate()
  const user = useSession((s) => s.currentUser)
  const selectedId = useSession((s) => s.selectedChildId)
  const markAnnouncementRead = useDataStore((s) => s.markAnnouncementRead)
  const [busOpen, setBusOpen] = useState(false)
  const [leaveOpen, setLeaveOpen] = useState(false)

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

  const section = getSection(child.sectionId)
  const classTeacher = section ? getStaff(section.classTeacherId) : undefined
  const account = getFeeAccount(child.id)
  const due = account?.due ?? 0
  const nextDue = account?.instalments.find((i) => i.status !== 'paid')
  const overdue = account?.instalments.some((i) => i.status === 'overdue') ?? false
  const route = child.routeId ? getRoute(child.routeId) : undefined
  const stop = route?.stops.find((s) => s.name === child.stopName)
  const marks = getLatestExamMarks(child.id)

  // ── Today feed ────────────────────────────────────────────────────────────
  const yesterdayISO = isoOf(shiftDays(-1))
  const weekAgoISO = isoOf(shiftDays(-7))
  const feed: FeedItem[] = []

  const attendance = getTodayAttendance(child.id)
  if (attendance) {
    const [text, status] = ATTENDANCE_TEXT[attendance.status]
    const leaveApplied = getStudentLeaves(child.id).some((l) => l.status !== 'rejected' && l.from <= TODAY_ISO && TODAY_ISO <= l.to)
    feed.push({
      id: 'attendance',
      module: 'att',
      title: `${text}${attendance.markedAt ? `, ${formatTime(attendance.markedAt)}` : ''}`,
      subtitle: attendance.period
        ? `Period ${attendance.period} register${attendance.markedBy ? ` · ${getStaff(attendance.markedBy)?.name}` : ''}`
        : `Morning register${classTeacher ? ` · ${classTeacher.name}` : ''}`,
      time: 'Today',
      to: '/parent/attendance',
      status,
      action: attendance.status === 'absent' && !leaveApplied ? { label: 'Apply leave', onClick: () => setLeaveOpen(true) } : undefined,
      badge: attendance.status === 'absent' && leaveApplied ? <StatusPill size="sm">Leave applied</StatusPill> : undefined,
    })
  }

  const homework = getHomework(child.sectionId)[0]
  if (homework && homework.postedAt.slice(0, 10) >= yesterdayISO) {
    const when = formatRelativeDay(homework.dueDate, TODAY_ISO)
    feed.push({
      id: `hw-${homework.id}`,
      module: 'aca',
      title: `${subjectShort(homework.subjectId)}: ${homework.title}, ${homework.dueDate < TODAY_ISO ? `was due ${when}` : `due ${when}`}`,
      subtitle: `Posted by ${getStaff(homework.teacherId)?.name ?? 'the teacher'}${homework.attachmentName ? ' · 1 attachment' : ''}`,
      time: formatDateTime(homework.postedAt, TODAY_ISO),
      to: '/parent/learning',
    })
  }

  const notice = getInboxFor(child.id)[0]
  if (notice && notice.sentAt.slice(0, 10) >= yesterdayISO) {
    feed.push({
      id: `notice-${notice.id}`,
      module: 'com',
      title: notice.title,
      subtitle: `From ${notice.sentBy}${notice.unread ? ' · Unread' : ''}`,
      time: formatDateTime(notice.sentAt, TODAY_ISO),
      to: '/parent/inbox',
      onOpen: () => markAnnouncementRead(notice.id),
    })
  }

  const report = getReportsFor(child.id)[0]
  if (report && report.publishedOn >= weekAgoISO) {
    feed.push({
      id: `report-${report.id}`,
      module: 'stu',
      title: `${report.title} is ready`,
      subtitle: 'Marks, attendance and teacher remarks',
      time: formatDate(parseISODate(report.publishedOn)),
      to: '/parent/learning?tab=reports',
    })
  }

  function openItem(item: FeedItem) {
    item.onOpen?.()
    navigate(item.to)
  }

  // ── Latest marks totals ───────────────────────────────────────────────────
  const scored = marks?.rows.filter((r) => r.marks != null) ?? []
  const total = scored.reduce((s, r) => s + (r.marks ?? 0), 0)
  const totalMax = scored.reduce((s, r) => s + r.maxMarks, 0)

  return (
    <>
      <PageHeader title={`${child.firstName}'s day`} subtitle={formatDateLong(TODAY)} />

      <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-start gap-6">
        {/* ── Left column (40%) ── */}
        <div className="flex min-w-0 flex-col gap-4">
          <section aria-label={`${child.firstName}'s details`} className="rounded-card bg-role-tint p-5 ring-1 ring-role/15 ring-inset">
            <div className="flex items-center gap-4">
              <Avatar name={fullName(child)} size="xl" className="ring-2 ring-paper" />
              <div className="min-w-0">
                <h2 className="truncate text-xl font-bold text-ink">{fullName(child)}</h2>
                <p className="text-sm text-ink2">
                  Class {sectionLabel(child.sectionId)} · Roll {child.rollNo}
                </p>
                <p className="text-sm text-ink2">{child.house} house</p>
              </div>
            </div>
            {classTeacher && (
              <div className="mt-4 flex items-center justify-between gap-3 rounded-control bg-paper/80 px-3 py-2">
                <span className="min-w-0 truncate text-sm">
                  <span className="text-ink3">Class teacher </span>
                  <span className="font-semibold text-ink">{classTeacher.name}</span>
                </span>
                <Link
                  to={`/parent/inbox?tab=messages&to=${classTeacher.id}`}
                  className="inline-flex shrink-0 items-center gap-1 rounded-sm text-sm font-semibold text-role hover:underline"
                >
                  <MessageSquare className="size-4" aria-hidden />
                  Message
                </Link>
              </div>
            )}
          </section>

          <div className="grid grid-cols-3 gap-3">
            <StatTileLight compact module="att" label="Attendance" value={`${child.attendancePct}%`} sub="This term" onClick={() => navigate('/parent/attendance')} />
            <StatTileLight
              compact
              module="fin"
              label="Fees due"
              value={due > 0 ? formatINR(due) : 'Paid'}
              sub={nextDue ? `${overdue ? 'Overdue' : 'By'} ${formatDayMonth(parseISODate(nextDue.dueDate))}` : 'All clear'}
              onClick={() => navigate('/parent/fees')}
            />
            <StatTileLight
              compact
              module="ops"
              label="Bus"
              value={stop ? formatTime(stop.time) : 'None'}
              sub={route ? `${route.name} pickup` : 'Not on a bus'}
              onClick={() => setBusOpen(true)}
            />
          </div>

          {due > 0 && nextDue ? (
            <Button size="lg" className="w-full bg-fin text-white hover:bg-fin/90" onClick={() => navigate('/parent/fees')}>
              <IndianRupee />
              {overdue ? `Pay ${formatINR(due)} now, overdue` : `Pay ${formatINR(due)} by ${formatDayMonth(parseISODate(nextDue.dueDate))}`}
            </Button>
          ) : (
            <Button size="lg" disabled className="w-full bg-paper2 text-ink2 ring-1 ring-line ring-inset disabled:opacity-100">
              <CircleCheck className="text-good" />
              All fees paid
            </Button>
          )}

          <ThisWeek onPick={(iso) => navigate(`/parent/inbox?tab=calendar&date=${iso}`)} />
        </div>

        {/* ── Right column (60%) ── */}
        <div className="flex min-w-0 flex-col gap-4">
          <Card title="Today" aside={formatDate(TODAY)}>
            {feed.length ? (
              <div className="divide-y divide-line">
                {feed.map((item) => (
                  <FeedRow key={item.id} item={item} onOpen={() => openItem(item)} />
                ))}
              </div>
            ) : (
              <EmptyState
                compact
                title="Nothing new yet today"
                description="You'll see attendance, homework and circulars here."
                action={{ label: 'Open inbox', onClick: () => navigate('/parent/inbox') }}
              />
            )}
          </Card>

          <Card
            title="Latest marks"
            aside={marks?.exam.name}
            action={
              <Link to="/parent/learning?tab=marks" className="rounded-sm text-sm font-semibold text-role hover:underline">
                See all
              </Link>
            }
          >
            {marks ? (
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-ink3">
                    <th scope="col" className="px-5 py-2 font-semibold">Subject</th>
                    <th scope="col" className="px-3 py-2 text-right font-semibold">Marks</th>
                    <th scope="col" className="px-5 py-2 text-right font-semibold">Grade</th>
                  </tr>
                </thead>
                <tbody>
                  {marks.rows.map((r) => (
                    <tr key={r.subjectId} className="border-t border-line">
                      <td className="h-row-dense px-5 text-ink">{getSubject(r.subjectId)?.name}</td>
                      <td className="px-3 text-right tabular-nums">
                        {r.absent ? (
                          <StatusPill size="sm">Absent</StatusPill>
                        ) : r.marks == null ? (
                          <span className="text-ink3">Not entered</span>
                        ) : (
                          <>
                            <span className="font-semibold text-ink">{r.marks}</span>
                            <span className="text-ink3">/{r.maxMarks}</span>
                          </>
                        )}
                      </td>
                      <td className="px-5 text-right font-bold text-ink">{r.marks != null ? cbseGrade((r.marks / r.maxMarks) * 100) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
                {totalMax > 0 && (
                  <tfoot>
                    <tr className="border-t border-line bg-paper2">
                      <th scope="row" className="h-row-dense px-5 text-left font-bold text-ink">Total</th>
                      <td className="px-3 text-right tabular-nums">
                        <span className="font-bold text-ink">{total}</span>
                        <span className="text-ink3">/{totalMax}</span>
                        <span className="ml-2 text-ink3">{Math.round((total / totalMax) * 100)}%</span>
                      </td>
                      <td className="px-5 text-right font-bold text-ink">{cbseGrade((total / totalMax) * 100)}</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            ) : (
              <EmptyState
                compact
                module="aca"
                title="No results published yet"
                description="Marks appear here as soon as the school publishes them."
                action={{ label: 'Open Learning', onClick: () => navigate('/parent/learning') }}
              />
            )}
          </Card>
        </div>
      </div>

      <BusPanel open={busOpen} onOpenChange={setBusOpen} student={child} />
      <ApplyLeavePanel open={leaveOpen} onOpenChange={setLeaveOpen} student={child} defaultFrom={TODAY_ISO} defaultTo={TODAY_ISO} />
    </>
  )
}

function Card({ title, aside, action, children }: { title: string; aside?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-card border border-line bg-paper">
      <header className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
        <div className="flex items-baseline gap-2">
          <h2 className="text-base font-bold text-ink">{title}</h2>
          {aside && <span className="text-sm text-ink3">{aside}</span>}
        </div>
        {action}
      </header>
      {children}
    </section>
  )
}

function FeedRow({ item, onOpen }: { item: FeedItem; onOpen: () => void }) {
  const m = MODULES[item.module]
  const Icon = m.icon

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onOpen()
    }
  }

  return (
    <div role="button" tabIndex={0} onClick={onOpen} onKeyDown={onKeyDown} className="group flex cursor-pointer items-center gap-3 px-5 py-3.5 hover:bg-paper2">
      <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-control text-white', m.bg)}>
        <Icon className="size-[18px]" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex items-start gap-2 text-sm font-semibold text-ink">
          {item.status && (
            <>
              <StatusDot variant={item.status} className="mt-1.5 size-2" />
              <span className="sr-only">{STATUS[item.status].label}:</span>
            </>
          )}
          <span className="line-clamp-2">{item.title}</span>
        </p>
        <p className="truncate text-xs text-ink3">{item.subtitle}</p>
      </div>
      {item.action && (
        <Button
          size="sm"
          variant="outline"
          onClick={(e) => {
            e.stopPropagation()
            item.action?.onClick()
          }}
        >
          {item.action.label}
        </Button>
      )}
      {item.badge}
      <span className="shrink-0 text-xs whitespace-nowrap text-ink3">{item.time}</span>
      <ChevronRight className="size-4 shrink-0 text-ink3 transition-transform group-hover:translate-x-0.5" aria-hidden />
    </div>
  )
}

/** Today plus the next six days, with a dot per event. */
function ThisWeek({ onPick }: { onPick: (iso: string) => void }) {
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = shiftDays(i)
    const iso = isoOf(d)
    return { d, iso, events: getEventsOn(iso) }
  })
  // List each event once, on its first day inside the strip.
  const seen = new Set<string>()
  const listed = days.flatMap(({ iso, events }) =>
    events.filter((e) => !seen.has(e.id) && seen.add(e.id)).map((e) => ({ iso, e })),
  )

  return (
    <section aria-labelledby="this-week" className="rounded-card border border-line bg-paper p-4">
      <div className="flex items-center justify-between">
        <h2 id="this-week" className="text-base font-bold text-ink">
          This week
        </h2>
        <button type="button" onClick={() => onPick(TODAY_ISO)} className="cursor-pointer rounded-sm text-sm font-semibold text-role hover:underline">
          Calendar
        </button>
      </div>
      <div className="mt-3 grid grid-cols-7 gap-1">
        {days.map(({ d, iso, events }) => {
          const isToday = iso === TODAY_ISO
          return (
            <button
              key={iso}
              type="button"
              onClick={() => onPick(iso)}
              aria-label={`${formatDate(d)}: ${events.length ? events.map((e) => `${e.title} (${EVENT_STYLE[e.type].label})`).join(', ') : 'nothing scheduled'}`}
              title={events.map((e) => `${e.title} (${EVENT_STYLE[e.type].label})`).join(', ') || undefined}
              className={cn(
                'flex cursor-pointer flex-col items-center gap-1 rounded-control py-2 hover:bg-paper2',
                isToday && 'bg-role-tint ring-1 ring-role/30 ring-inset hover:bg-role-tint',
              )}
            >
              <span className={cn('text-[11px] font-semibold', isToday ? 'text-role' : 'text-ink3')}>{WEEKDAYS[d.getDay()]}</span>
              <span className={cn('text-base font-bold tabular-nums', isToday ? 'text-role' : d.getDay() === 0 ? 'text-ink3' : 'text-ink')}>{d.getDate()}</span>
              <span className="flex h-1.5 gap-0.5" aria-hidden>
                {events.slice(0, 3).map((e) => (
                  <span key={e.id} className={cn('size-1.5 rounded-full', EVENT_STYLE[e.type].dot)} />
                ))}
              </span>
            </button>
          )
        })}
      </div>
      {listed.length > 0 && (
        <ul className="mt-3 space-y-1.5 border-t border-line pt-3">
          {listed.map(({ iso, e }) => (
            <li key={e.id}>
              <button type="button" onClick={() => onPick(iso)} className="flex w-full cursor-pointer items-center gap-2 rounded-sm text-left text-sm hover:text-ink">
                <span aria-hidden title={EVENT_STYLE[e.type].label} className={cn('size-2 shrink-0 rounded-full', EVENT_STYLE[e.type].dot)} />
                <span className="w-24 shrink-0 text-ink3">{formatDate(parseISODate(e.date))}</span>
                <span className="truncate text-ink2">
                  <span className="sr-only">{EVENT_STYLE[e.type].label}: </span>
                  {e.title}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
