import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ChevronRight, CircleCheck, IndianRupee, MessageSquare } from 'lucide-react'
import { cn } from '@/lib/utils'
import { EVENT_STYLE, MODULES, type ModuleKey, type StatusKey } from '@/lib/design'
import {
  formatDate,
  formatDateLong,
  formatDateTime,
  formatDayMonth,
  formatINR,
  formatRelativeDay,
  formatTime,
  parseISODate,
  weekdayName,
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
  getStudent,
  getStudentLeaves,
  getSubject,
  getTodayAttendance,
  sectionLabel,
  subjectShort,
  type AttendanceStatus,
} from '@/mock'
import { useLiveData, useSession } from '@/store'
import { useT, type Key } from '@/i18n'
import { Avatar, EmptyState, PageHeader, StatTileLight, StatusDot, StatusPill } from '@/components/app'
import { Button } from '@/components/ui/button'
import { ApplyLeavePanel } from '@/components/parent/ApplyLeavePanel'
import { LoadGate } from '@/data/LoadGate'
import { useChildHomeworkLoader } from '@/data/learning/loaders'
import { useStudentResultsLoader } from '@/data/exams/results-loaders'
import { combineLoaders } from '@/data/loader'
import { useCalendarLoader, useInboxLoader } from '@/data/comms/loaders'
import { useCommsActions } from '@/data/comms/actions'
import { useChildAttendanceLoader } from '@/data/attendance/office-loaders'
import { useChildFeeAccountLoader } from '@/data/fees/counter-loaders'
import { useSelectedChildId } from '@/data/attendance/selected-child'
import { attendanceToday, schoolTodayDate } from '@/data/attendance/today'
import { BusPanel } from './BusPanel'
import { HostelLine } from './HostelLine'

const ATTENDANCE_TEXT: Record<AttendanceStatus, [Key<'parentCore'>, StatusKey]> = {
  present: ['home.att.present', 'good'],
  absent: ['home.att.absent', 'bad'],
  late: ['home.att.late', 'warn'],
  halfday: ['home.att.halfday', 'warn'],
  leave: ['home.att.leave', 'neutral'],
  holiday: ['home.att.holiday', 'neutral'],
}

const isoOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const shiftDays = (n: number) => {
  // From the school's day: the real date for a real school, the demo's fixed day otherwise.
  const d = schoolTodayDate()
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
export default function ParentHomePage() {
  // Prompt 14: the child's attendance (today's tile and the term's percentage) and leave from the API. Prompt 17: the
  // child's fee account (the fees tile and the pay button) from the ledger. Prompt 22: the latest circular and the
  // week strip's events. Prompt 24: the latest homework.
  const childId = useSelectedChildId()
  // Prompt 26: the child's latest published marks (not a gate: the tile fills in when they arrive).
  useStudentResultsLoader(childId)
  const loader = combineLoaders(
    useChildAttendanceLoader(childId),
    useChildFeeAccountLoader(childId),
    useInboxLoader(),
    useCalendarLoader(),
    useChildHomeworkLoader(childId, childId ? getStudent(childId)?.sectionId : undefined),
  )
  return (
    <LoadGate loader={loader}>
      <ParentHome />
    </LoadGate>
  )
}

function ParentHome() {
  useLiveData()
  const t = useT('parentCore')
  const c = useT('common')
  const navigate = useNavigate()
  const user = useSession((s) => s.currentUser)
  const selectedId = useSession((s) => s.selectedChildId)
  // Transport lives in the Operations module: with it switched off in Settings, the bus tile and panel go too.
  const busOn = useSession((s) => s.activeModules.ops)
  const { markAnnouncementRead } = useCommsActions()
  const [busOpen, setBusOpen] = useState(false)
  const [leaveOpen, setLeaveOpen] = useState(false)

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

  const section = getSection(child.sectionId)
  const classTeacher = section ? getStaff(section.classTeacherId) : undefined
  const account = getFeeAccount(child.id)
  const due = account?.due ?? 0
  // No fee account on ZoCampus for this child (yet): there is no figure to show, and nothing to say is paid.
  const noAccount = !account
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
    const [textKey, status] = ATTENDANCE_TEXT[attendance.status]
    const day = attendanceToday()
    const leaveApplied = getStudentLeaves(child.id).some((l) => l.status !== 'rejected' && l.from <= day && day <= l.to)
    feed.push({
      id: 'attendance',
      module: 'att',
      title: `${t(textKey)}${attendance.markedAt ? `, ${formatTime(attendance.markedAt)}` : ''}`,
      subtitle: attendance.period
        ? `${t('home.feed.periodRegister', { n: attendance.period })}${attendance.markedBy ? ` · ${getStaff(attendance.markedBy)?.name}` : ''}`
        : `${t('home.feed.morningRegister')}${classTeacher ? ` · ${classTeacher.name}` : ''}`,
      time: c('today'),
      to: '/parent/attendance',
      status,
      action: attendance.status === 'absent' && !leaveApplied ? { label: t('applyLeave'), onClick: () => setLeaveOpen(true) } : undefined,
      badge: attendance.status === 'absent' && leaveApplied ? <StatusPill size="sm">{t('home.feed.leaveApplied')}</StatusPill> : undefined,
    })
  }

  const homework = getHomework(child.sectionId)[0]
  if (homework && homework.postedAt.slice(0, 10) >= yesterdayISO) {
    const hw = { subject: subjectShort(homework.subjectId), title: homework.title, when: formatRelativeDay(homework.dueDate, attendanceToday()) }
    feed.push({
      id: `hw-${homework.id}`,
      module: 'aca',
      title: homework.dueDate < attendanceToday() ? t('home.feed.hwWasDue', hw) : t('home.feed.hwDue', hw),
      subtitle: `${t('home.feed.postedBy', { name: getStaff(homework.teacherId)?.name ?? t('home.feed.theTeacher') })}${homework.attachmentName ? ` · ${t('home.feed.oneAttachment')}` : ''}`,
      time: formatDateTime(homework.postedAt, attendanceToday()),
      to: '/parent/learning',
    })
  }

  const notice = getInboxFor(child.id)[0]
  if (notice && notice.sentAt.slice(0, 10) >= yesterdayISO) {
    feed.push({
      id: `notice-${notice.id}`,
      module: 'com',
      title: notice.title,
      subtitle: `${t('home.feed.from', { name: notice.sentBy })}${notice.unread ? ` · ${t('home.feed.unread')}` : ''}`,
      time: formatDateTime(notice.sentAt, attendanceToday()),
      to: '/parent/inbox',
      onOpen: () => void markAnnouncementRead(notice.id).catch(() => undefined),
    })
  }

  const report = getReportsFor(child.id)[0]
  if (report && report.publishedOn >= weekAgoISO) {
    feed.push({
      id: `report-${report.id}`,
      module: 'stu',
      title: t('home.feed.reportReady', { title: report.title }),
      subtitle: t('home.feed.reportSub'),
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
      <PageHeader title={t('home.title', { name: child.firstName })} subtitle={formatDateLong(schoolTodayDate())} />

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        {/* ── Left column (40%) ── */}
        <div className="flex min-w-0 flex-col gap-4">
          <section aria-label={t('home.details', { name: child.firstName })} className="rounded-card bg-role-tint p-5 ring-1 ring-role/15 ring-inset">
            <div className="flex items-center gap-4">
              <Avatar name={fullName(child)} size="xl" className="ring-2 ring-paper" />
              <div className="min-w-0">
                <h2 className="truncate text-xl font-bold text-ink" title={fullName(child)}>
                  {fullName(child)}
                </h2>
                <p className="text-sm text-ink2">{t('classRoll', { section: sectionLabel(child.sectionId), roll: child.rollNo })}</p>
                <p className="text-sm text-ink2">{t('home.house', { house: child.house })}</p>
                <HostelLine studentId={child.id} />
              </div>
            </div>
            {classTeacher && (
              <div className="mt-4 flex items-center justify-between gap-3 rounded-control bg-paper/80 px-3 py-2">
                <span className="min-w-0 truncate text-sm" title={`${t('home.classTeacher')} ${classTeacher.name}`}>
                  <span className="text-ink3">{t('home.classTeacher')} </span>
                  <span className="font-semibold text-ink">{classTeacher.name}</span>
                </span>
                <Link
                  to={`/parent/inbox?tab=messages&to=${classTeacher.id}`}
                  className="inline-flex shrink-0 items-center gap-1 rounded-sm text-sm font-semibold text-role hover:underline"
                >
                  <MessageSquare className="size-4" aria-hidden />
                  {t('home.message')}
                </Link>
              </div>
            )}
          </section>

          <div className={`grid gap-3 ${busOn ? 'grid-cols-3' : 'grid-cols-2'}`}>
            <StatTileLight
              compact
              module="att"
              label={c('attendance')}
              value={child.attendanceDays === 0 ? '—' : `${child.attendancePct}%`}
              sub={t('home.tile.thisTerm')}
              onClick={() => navigate('/parent/attendance')}
            />
            <StatTileLight
              compact
              module="fin"
              label={t('home.tile.feesDue')}
              value={noAccount ? '—' : due > 0 ? formatINR(due) : t('home.tile.paid')}
              sub={
                noAccount
                  ? t('home.tile.noFeeAccount')
                  : nextDue
                  ? t(overdue ? 'home.tile.overdueOn' : 'home.tile.by', { date: formatDayMonth(parseISODate(nextDue.dueDate)) })
                  : t('home.tile.allClear')
              }
              onClick={() => navigate('/parent/fees')}
            />
            {busOn && (
              <StatTileLight
                compact
                module="ops"
                label={t('home.tile.bus')}
                value={stop ? formatTime(stop.time) : t('home.tile.none')}
                sub={route ? t('home.tile.pickup', { route: route.name }) : t('home.tile.noBus')}
                onClick={() => setBusOpen(true)}
              />
            )}
          </div>

          {due > 0 && nextDue ? (
            <Button size="lg" className="w-full bg-fin text-white hover:bg-fin/90" onClick={() => navigate('/parent/fees')}>
              <IndianRupee />
              {overdue
                ? t('home.payOverdue', { amount: formatINR(due) })
                : t('home.payBy', { amount: formatINR(due), date: formatDayMonth(parseISODate(nextDue.dueDate)) })}
            </Button>
          ) : noAccount ? null : (
            <Button size="lg" disabled className="w-full bg-paper2 text-ink2 ring-1 ring-line ring-inset disabled:opacity-100">
              <CircleCheck className="text-good" />
              {t('allFeesPaid')}
            </Button>
          )}

          <ThisWeek onPick={(iso) => navigate(`/parent/inbox?tab=calendar&date=${iso}`)} />
        </div>

        {/* ── Right column (60%) ── */}
        <div className="flex min-w-0 flex-col gap-4">
          <Card title={c('today')} aside={formatDate(schoolTodayDate())}>
            {feed.length ? (
              <div className="divide-y divide-line">
                {feed.map((item) => (
                  <FeedRow key={item.id} item={item} onOpen={() => openItem(item)} />
                ))}
              </div>
            ) : (
              <EmptyState
                compact
                title={t('home.empty.title')}
                description={t('home.empty.description')}
                action={{ label: t('home.empty.action'), onClick: () => navigate('/parent/inbox') }}
              />
            )}
          </Card>

          <Card
            title={t('home.marks.title')}
            aside={marks?.exam.name}
            action={
              <Link to="/parent/learning?tab=marks" className="shrink-0 rounded-sm text-sm font-semibold whitespace-nowrap text-role hover:underline">
                {c('seeAll')}
              </Link>
            }
          >
            {marks ? (
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-ink3">
                    <th scope="col" className="px-5 py-2 font-semibold">
                      {c('subject')}
                    </th>
                    <th scope="col" className="px-3 py-2 text-right font-semibold">
                      {c('marks')}
                    </th>
                    <th scope="col" className="px-5 py-2 text-right font-semibold">
                      {c('grade')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {marks.rows.map((r) => (
                    <tr key={r.subjectId} className="border-t border-line">
                      <td className="h-row-dense px-5 text-ink">{getSubject(r.subjectId)?.name}</td>
                      <td className="px-3 text-right tabular-nums">
                        {r.absent ? (
                          <StatusPill size="sm">{c('att.absent')}</StatusPill>
                        ) : r.marks == null ? (
                          <span className="text-ink3">{t('home.marks.notEntered')}</span>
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
                      <th scope="row" className="h-row-dense px-5 text-left font-bold text-ink">
                        {c('total')}
                      </th>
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
                title={t('home.marks.emptyTitle')}
                description={t('home.marks.emptyDescription')}
                action={{ label: t('home.marks.emptyAction'), onClick: () => navigate('/parent/learning') }}
              />
            )}
          </Card>
        </div>
      </div>

      {busOn && <BusPanel open={busOpen} onOpenChange={setBusOpen} student={child} />}
      <ApplyLeavePanel open={leaveOpen} onOpenChange={setLeaveOpen} student={child} defaultFrom={attendanceToday()} defaultTo={attendanceToday()} />
    </>
  )
}

function Card({ title, aside, action, children }: { title: string; aside?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-card border border-line bg-paper">
      <header className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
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
  const t = useT('parentCore')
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
              <span className="sr-only">{t(`srStatus.${item.status}` as const)}:</span>
            </>
          )}
          <span className="line-clamp-2" title={item.title}>
            {item.title}
          </span>
        </p>
        <p className="truncate text-xs text-ink3" title={item.subtitle}>
          {item.subtitle}
        </p>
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
  const t = useT('parentCore')
  const c = useT('common')
  const kindOf = (type: keyof typeof EVENT_STYLE) => c(`event.${type}` as const)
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
      <div className="flex items-center justify-between gap-3">
        <h2 id="this-week" className="text-base font-bold text-ink">
          {t('home.week.title')}
        </h2>
        <button type="button" onClick={() => onPick(attendanceToday())} className="cursor-pointer rounded-sm text-sm font-semibold text-role hover:underline">
          {t('home.week.calendar')}
        </button>
      </div>
      <div className="mt-3 grid grid-cols-7 gap-1">
        {days.map(({ d, iso, events }) => {
          const isToday = iso === attendanceToday()
          const summary = events.map((e) => `${e.title} (${kindOf(e.type)})`).join(', ')
          return (
            <button
              key={iso}
              type="button"
              onClick={() => onPick(iso)}
              aria-label={`${formatDate(d)}: ${summary || t('home.week.nothing')}`}
              title={summary || undefined}
              className={cn(
                'flex min-w-0 cursor-pointer flex-col items-center gap-1 rounded-control py-2 hover:bg-paper2',
                isToday && 'bg-role-tint ring-1 ring-role/30 ring-inset hover:bg-role-tint',
              )}
            >
              <span className={cn('max-w-full truncate text-[11px] font-semibold', isToday ? 'text-role' : 'text-ink3')}>{weekdayName(d.getDay())}</span>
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
                <span aria-hidden title={kindOf(e.type)} className={cn('size-2 shrink-0 rounded-full', EVENT_STYLE[e.type].dot)} />
                <span className="min-w-24 shrink-0 whitespace-nowrap text-ink3">{formatDate(parseISODate(e.date))}</span>
                <span className="min-w-0 truncate text-ink2" title={e.title}>
                  <span className="sr-only">{kindOf(e.type)}: </span>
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
