import { Fragment, useState } from 'react'
import { useSyllabusPlansLoader } from '@/data/learning/loaders'
import { useExamsLoader } from '@/data/exams/loaders'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { BookOpen, CalendarCheck, LogOut, MapPin, NotebookPen } from 'lucide-react'
import { cn } from '@/lib/utils'
import { EVENT_STYLE, type StatusKey } from '@/lib/design'
import { formatDate, formatDateLong, formatDayMonth, formatTime, parseISODate } from '@/lib/format'
import { useT, type Key } from '@/i18n'
import {
  getBellSchedule,
  getCurrentPeriod,
  getLunchBreak,
  getScopedSectionIds,
  getTeacherClassSubjects,
  getPendingMarkExams,
  getPeriodRegister,
  getStaff,
  getStaffToday,
  getStudentsBySection,
  getSubject,
  getSubstitutions,
  getSyllabusProgress,
  getTeacherPlans,
  getTodayPeriods,
  getUpcomingEvents,
  getWaitingMessages,
  getStudent,
  sectionLabel,
  sections,
  subjectShort,
  learningToday,
  isStaleSyllabus,
  getUpcomingApprovedLeave,
  type TimetableSlot,
} from '@/mock'
import { useLiveData, useSession } from '@/store'
import { attendanceToday, schoolNowTime } from '@/data/attendance/today'
import { useDataSource } from '@/data/source'
import { useTeacherStudentsLoader } from '@/data/people/loaders'
import { useAttendanceOfficeActions } from '@/data/attendance/office-actions'
import { useThreadsLoader } from '@/data/threads/loaders'
import { useMyLeaveStatus } from '@/data/hr/loaders'
import { WaitingMessagesPanel } from './WaitingMessagesPanel'
import { actionErrorMessage } from '@/data/people/actions'
import { AlertRow, ConfirmDialog, EmptyState, SectionCard, StatTileLight, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'

const greetingKey = (time: string): Key<'teacher'> =>
  time < '12:00' ? 'today.greeting.morning' : time < '17:00' ? 'today.greeting.afternoon' : 'today.greeting.evening'
const daysSince = (iso: string) => Math.round((parseISODate(learningToday()).getTime() - parseISODate(iso).getTime()) / 86_400_000)

const markUrl = (p: TimetableSlot) => `/staff/attendance/mark/${p.sectionId}?period=${p.period}`
const classUrl = (sectionId: string, subjectId: string, tab: 'syllabus' | 'homework', compose = false) =>
  `/staff/class?section=${sectionId}&subject=${subjectId}&tab=${tab}${compose ? '&compose=1' : ''}`

interface Reminder {
  id: string
  status: StatusKey
  title: string
  meta: string
  onClick: () => void
}

/** /staff for teachers: the day, generated from the timetable. Left 25% · centre 50% · right 25%. */
export default function TeacherToday() {
  useLiveData()
  const navigate = useNavigate()
  const t = useT('teacher')
  const c = useT('common')
  const user = useSession((s) => s.currentUser)
  const { checkIn, checkOut } = useAttendanceOfficeActions()
  const [checking, setChecking] = useState(false)
  // Checking out asks first: the server takes one check-out a day and refuses a second check-in (teacher feedback).
  const [confirmOut, setConfirmOut] = useState(false)
  // Prompt 24: her syllabus plans (the syllabus tile and the stale-progress reminder), without holding up the page.
  useSyllabusPlansLoader()
  // Prompt 25: her exams and papers (the pending-marks tile), ungated.
  useExamsLoader()
  // Prompt 23: the teacher's threads from the API (the waiting messages), without holding up the page. A message's
  // notification opens the panel (?messages=open).
  useThreadsLoader()
  // Prompt 27: her own class's students (the Students tile), without holding up the page.
  useTeacherStudentsLoader()
  const fromApi = useDataSource() === 'api'
  // The school's clock and bell schedule: the real time and the school's own periods in a signed-in session at a real
  // school; the demo's fixed 1:10 PM and fixture otherwise.
  const NOW_TIME = schoolNowTime()
  const bellSchedule = getBellSchedule()
  const lunchBreak = getLunchBreak()
  // Prompt 28: her own leave (the "leave approved" reminder), without holding up the page.
  useMyLeaveStatus()
  const [params, setParams] = useSearchParams()
  const messagesOpen = params.get('messages') === 'open'
  const setMessagesOpen = (open: boolean) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (open) next.set('messages', 'open')
        else next.delete('messages')
        return next
      },
      { replace: !open },
    )
  if (!user) return null

  const teacherId = user.id
  // Prompt 14: check-in and out go to the API in a signed-in session (the server's clock sets the time).
  async function check(way: 'in' | 'out') {
    if (checking) return
    setChecking(true)
    try {
      if (way === 'in') {
        await checkIn(teacherId)
        toast.success(t('today.checkedIn'), { description: t('today.checkedInToast', { time: formatTime(getStaffToday(teacherId)?.checkIn ?? NOW_TIME) }) })
      } else {
        await checkOut(teacherId)
        toast.success(t('today.checkedOut'), { description: t('today.checkedOutToast', { time: formatTime(getStaffToday(teacherId)?.checkOut ?? NOW_TIME) }) })
      }
    } catch (error) {
      toast.error(t(way === 'in' ? 'today.checkInFailed' : 'today.checkOutFailed'), { description: actionErrorMessage(error) })
    } finally {
      setChecking(false)
    }
  }
  const teacher = getStaff(teacherId)
  const firstName = user.name.split(' ')[0]
  // Today's date for registers: the demo's fixed day, or the server's date for a real school (Prompt 13).
  const today = parseISODate(attendanceToday())
  const periods = getTodayPeriods(teacherId, today)
  const now = getCurrentPeriod()
  const record = getStaffToday(teacherId)

  // ── Quick stats ──
  // A signed-in session: the classes she teaches are the timetable's, and her students are her own class's (the
  // sections the API scopes her to, as /staff/students lists them). The dev switcher keeps the mock's staff record.
  const ownSections = fromApi ? (getScopedSectionIds() ?? []) : (teacher?.sectionIds ?? [])
  const classes = fromApi ? [...new Set(getTeacherClassSubjects(teacherId).map((cs) => cs.sectionId))] : (teacher?.sectionIds ?? [])
  const studentCount = ownSections.reduce((n, sec) => n + getStudentsBySection(sec).length, 0)
  const ownSection = fromApi ? (ownSections[0] ? { id: ownSections[0] } : undefined) : sections.find((s) => s.classTeacherId === teacherId)
  const plans = getTeacherPlans(teacherId)
  const mainPlan = plans.find((p) => p.sectionId === ownSection?.id) ?? plans[0]
  const progress = mainPlan ? getSyllabusProgress(mainPlan) : undefined
  const behind = progress ? progress.expectedPct - progress.actualPct : 0
  const pending = getPendingMarkExams(teacherId)
  const pendingExams = [...new Set(pending.map((p) => p.exam.id))]

  // ── Reminders (all computed from the store) ──
  const reminders: Reminder[] = []
  for (const p of periods) {
    if (p.startTime <= NOW_TIME && !getPeriodRegister(p.sectionId, p.period)) {
      reminders.push({
        id: `att-${p.id}`,
        status: 'bad',
        title: t('today.rem.attNotMarked', { section: sectionLabel(p.sectionId) }),
        meta: `${c('periodN', { n: p.period })} · ${subjectShort(p.subjectId)} · ${formatTime(p.startTime)}`,
        onClick: () => navigate(markUrl(p)),
      })
    }
  }
  for (const plan of plans) {
    const days = plan.lastUpdated ? daysSince(plan.lastUpdated) : 99
    // The same "not updated this week" rule as the dashboard and the principal (Prompt 24).
    if (isStaleSyllabus(plan)) {
      reminders.push({
        id: `syl-${plan.id}`,
        status: 'warn',
        title: t('today.rem.syllabusStale', { days, class: `${sectionLabel(plan.sectionId)} ${subjectShort(plan.subjectId)}` }),
        meta: t('today.rem.syllabusMeta'),
        onClick: () => navigate(classUrl(plan.sectionId, plan.subjectId, 'syllabus')),
      })
    }
  }
  const waiting = getWaitingMessages(teacherId)
  if (waiting.length) {
    reminders.push({
      id: 'messages',
      status: 'neutral',
      title: t('today.rem.messages', { count: waiting.length }),
      meta: waiting
        .map((th) => {
          const s = getStudent(th.studentId)
          return `${s?.firstName ?? th.studentFirstName ?? ''} (${s ? sectionLabel(s.sectionId) : (th.classLabel ?? '')})`
        })
        .join(', '),
      onClick: () => setMessagesOpen(true),
    })
  }
  for (const leave of getUpcomingApprovedLeave(teacherId)) {
    reminders.push({
      id: `leave-${leave.id}`,
      status: 'good',
      title: t('today.rem.leaveApproved', { date: formatDayMonth(parseISODate(leave.from)) }),
      meta: `${leave.type} · ${leave.reason}`,
      onClick: () => navigate('/staff/me'),
    })
  }

  const upcoming = getUpcomingEvents(7)
  const teaching = periods.length
  const nextUpcoming = periods.find((p) => p.startTime > NOW_TIME)

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)]">
      {/* ── Left (25%) ── */}
      <div className="flex min-w-0 flex-col gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-ink">{t(greetingKey(NOW_TIME), { name: firstName })}</h1>
          <p className="text-sm text-ink3">{formatDateLong(today, { year: false })}</p>
        </div>

        <section aria-label={t('today.checkIn')} className="rounded-card border border-line bg-paper p-4">
          {!record?.checkIn ? (
            <>
              <p className="text-sm font-semibold text-ink">{t('today.notCheckedIn')}</p>
              <p className="text-xs text-ink3">{t('today.checkInHint')}</p>
              <Button className="mt-3 w-full" disabled={checking} onClick={() => void check('in')}>
                <MapPin />
                {t('today.checkIn')}
              </Button>
            </>
          ) : !record.checkOut ? (
            <>
              <p className="flex items-center gap-2 text-sm font-semibold text-ink">
                <MapPin className="size-4 shrink-0 text-role" aria-hidden />
                {t('today.checkedInAt', { time: formatTime(record.checkIn) })}
              </p>
              <p className="pl-6 text-xs text-ink3">{t('today.insideSchool')}</p>
              <Button variant="outline" className="mt-3 w-full" disabled={checking} onClick={() => setConfirmOut(true)}>
                <LogOut />
                {t('today.checkOut')}
              </Button>
            </>
          ) : (
            <>
              <p className="flex items-center gap-2 text-sm font-semibold text-ink">
                <MapPin className="size-4 shrink-0 text-ink3" aria-hidden />
                {t('today.checkedOutAt', { time: formatTime(record.checkOut) })}
              </p>
              <p className="pl-6 text-xs text-ink3">{t('today.checkedInSummary', { time: formatTime(record.checkIn) })}</p>
            </>
          )}
        </section>

        <div className="grid grid-cols-2 gap-3">
          <StatTileLight compact module="aca" label={t('myClasses')} value={String(classes.length)} sub={classes.map(sectionLabel).join(', ')} icon={false} onClick={() => navigate('/staff/class')} />
          <StatTileLight
            compact
            module="stu"
            label={t('today.tile.students')}
            value={fromApi && getScopedSectionIds() === null ? '—' : String(studentCount)}
            sub={t('today.tile.across', { count: ownSections.length })}
            icon={false}
            onClick={() => navigate('/staff/students')}
          />
          <StatTileLight
            compact
            module="aca"
            label={c('syllabus')}
            value={progress ? `${progress.actualPct}%` : '—'}
            sub={
              progress &&
              (behind > 0 ? (
                <StatusPill variant="bad" size="sm">
                  {t('gap.behind', { n: behind })}
                </StatusPill>
              ) : (
                <StatusPill variant="good" size="sm">
                  {t('gap.onTrack')}
                </StatusPill>
              ))
            }
            icon={false}
            onClick={() => mainPlan && navigate(classUrl(mainPlan.sectionId, mainPlan.subjectId, 'syllabus'))}
          />
          <StatTileLight
            compact
            module="aca"
            label={t('today.tile.pendingMarks')}
            // The tile keeps values on one line; a longer Hindi or Kannada plural may wrap inside this narrow column.
            value={<span className="whitespace-normal">{t('today.tile.exams', { count: pendingExams.length })}</span>}
            sub={pending[0] ? `${pending[0].exam.name.split(' ')[0]} · ${pending[0].sectionIds.map(sectionLabel).join(', ')}` : t('today.tile.allEntered')}
            icon={false}
            onClick={() => navigate('/staff/class/marks')}
          />
        </div>
      </div>

      {/* ── Centre (50%): today's periods ── */}
      <SectionCard
        title={t('today.periods')}
        aside={`${t('today.periods.classes', { count: teaching })} · ${t('today.periods.free', { count: bellSchedule.length - teaching })}`}
        action={<span className="text-xs font-medium whitespace-nowrap text-ink3">{t('today.periods.now', { time: formatTime(NOW_TIME) })}</span>}
      >
        {periods.length === 0 ? (
          <EmptyState compact module="aca" title={t('today.periods.emptyTitle')} description={t('today.periods.emptyDesc')} />
        ) : (
          <ol className="flex flex-col gap-2 p-4" aria-label={t('today.periods.aria')}>
            {bellSchedule.map((bell) => {
              const slot = periods.find((p) => p.period === bell.period)
              const state = bell.endTime <= NOW_TIME ? 'past' : bell.startTime <= NOW_TIME ? 'now' : 'next'
              const register = slot ? getPeriodRegister(slot.sectionId, slot.period) : undefined
              // A period covered for an absent colleague (Timetable → Substitutions) carries a "Sub for …" tag.
              const sub = slot?.id.startsWith('sub-') ? getSubstitutions(attendanceToday()).find((s) => s.sectionId === slot.sectionId && s.period === slot.period) : undefined
              return (
                <Fragment key={bell.period}>
                  <li className="grid grid-cols-[76px_minmax(0,1fr)] gap-3" aria-current={state === 'now' ? 'time' : undefined}>
                    <div className={cn('pt-2 text-right', state === 'past' && 'opacity-60')}>
                      <p className="text-sm font-bold text-ink tabular-nums">{formatTime(bell.startTime)}</p>
                      <p className="text-xs text-ink3 tabular-nums">{formatTime(bell.endTime)}</p>
                    </div>
                    {slot ? (
                      <article
                        className={cn(
                          'rounded-card border border-line bg-paper p-4',
                          state === 'now' && 'border-l-4 border-l-role shadow-sm',
                          state === 'past' && 'bg-paper2/40',
                        )}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className={cn('min-w-0', state === 'past' && 'opacity-60')}>
                            <p className="flex flex-wrap items-center gap-2 text-xs font-semibold text-ink3">
                              {c('periodN', { n: bell.period })}
                              {sub && (
                                <StatusPill size="sm" variant="neutral">
                                  {t('today.subFor', { name: getStaff(sub.absentTeacherId)?.name ?? t('today.aColleague') })}
                                </StatusPill>
                              )}
                            </p>
                            <h3 className="text-base font-bold text-ink">
                              {sectionLabel(slot.sectionId)} · {getSubject(slot.subjectId)?.name}
                            </h3>
                            <p className="text-sm text-ink3">{slot.room}</p>
                          </div>
                          {state === 'now' ? (
                            <span className="shrink-0 rounded-full bg-role px-2.5 py-0.5 text-xs font-bold whitespace-nowrap text-white">{c('now')}</span>
                          ) : state === 'past' ? (
                            <span className="shrink-0 text-xs font-medium whitespace-nowrap text-ink3">{t('today.done')}</span>
                          ) : (
                            slot.id === nextUpcoming?.id && <span className="shrink-0 text-xs font-semibold whitespace-nowrap text-role">{t('today.upNext')}</span>
                          )}
                        </div>
                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          {register ? (
                            <button
                              type="button"
                              onClick={() => navigate(markUrl(slot))}
                              aria-label={t('today.attMarkedAria', { present: register.present, total: register.total })}
                              className="cursor-pointer rounded-full"
                            >
                              <StatusPill variant="good">{t('today.attMarked', { present: register.present, total: register.total })}</StatusPill>
                            </button>
                          ) : (
                            <Button size="sm" variant={state === 'next' ? 'outline' : 'default'} onClick={() => navigate(markUrl(slot))}>
                              <CalendarCheck />
                              {t('today.markAttendance')}
                            </Button>
                          )}
                          <Button size="sm" variant="outline" onClick={() => navigate(classUrl(slot.sectionId, slot.subjectId, 'syllabus'))}>
                            <BookOpen />
                            {t('today.updateSyllabus')}
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => navigate(classUrl(slot.sectionId, slot.subjectId, 'homework', true))}>
                            <NotebookPen />
                            {t('postHomework')}
                          </Button>
                        </div>
                      </article>
                    ) : (
                      <div
                        className={cn(
                          'flex items-center justify-between gap-2 rounded-control border border-dashed border-line px-4 py-2.5 text-sm text-ink3',
                          state === 'now' && 'border-solid border-role bg-role-tint text-ink2',
                          state === 'past' && 'opacity-60',
                        )}
                      >
                        <span className="min-w-0">{t('today.freePeriod', { n: bell.period })}</span>
                        {state === 'now' && <span className="shrink-0 rounded-full bg-role px-2.5 py-0.5 text-xs font-bold whitespace-nowrap text-white">{c('now')}</span>}
                      </div>
                    )}
                  </li>
                  {lunchBreak && bell.period === lunchBreak.afterPeriod && (
                    <li className="grid grid-cols-[76px_minmax(0,1fr)] gap-3" aria-current={now === 'lunch' ? 'time' : undefined}>
                      <p className={cn('pt-1.5 text-right text-xs text-ink3 tabular-nums', lunchBreak.endTime <= NOW_TIME && 'opacity-60')}>{formatTime(lunchBreak.startTime)}</p>
                      <div className="flex items-center justify-between gap-2 rounded-control bg-paper2 px-4 py-2 text-xs font-semibold tracking-wide text-ink3 uppercase">
                        <span className="min-w-0">{t('today.lunchBreak')}</span>
                        {now === 'lunch' && <span className="shrink-0 rounded-full bg-role px-2.5 py-0.5 text-xs font-bold whitespace-nowrap text-white normal-case">{c('now')}</span>}
                      </div>
                    </li>
                  )}
                </Fragment>
              )
            })}
          </ol>
        )}
      </SectionCard>

      {/* ── Right (25%) ── */}
      <div className="flex min-w-0 flex-col gap-4">
        <SectionCard title={t('today.reminders')} aside={reminders.length ? String(reminders.length) : undefined}>
          {reminders.length ? (
            <div className="divide-y divide-line p-1.5">
              {reminders.map((r) => (
                <AlertRow key={r.id} wrap status={r.status} title={r.title} meta={r.meta} onClick={r.onClick} />
              ))}
            </div>
          ) : (
            <EmptyState compact title={t('today.reminders.emptyTitle')} description={t('today.reminders.emptyDesc')} />
          )}
        </SectionCard>

        <SectionCard title={t('today.week')}>
          {upcoming.length ? (
            <ul className="divide-y divide-line">
              {upcoming.map((e) => {
                const kind = c(`event.${e.type}`)
                return (
                  <li key={e.id} className="flex items-start gap-2.5 px-5 py-3">
                    <span aria-hidden title={kind} className={cn('mt-1.5 size-2 shrink-0 rounded-full', EVENT_STYLE[e.type].dot)} />
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-ink">
                        <span className="sr-only">{kind}: </span>
                        {e.title}
                      </span>
                      <span className="block text-xs text-ink3">{formatDate(parseISODate(e.date))}</span>
                    </span>
                  </li>
                )
              })}
            </ul>
          ) : (
            <EmptyState compact title={t('today.week.emptyTitle')} description={t('today.week.emptyDesc')} />
          )}
        </SectionCard>
      </div>
      <WaitingMessagesPanel staffId={teacherId} open={messagesOpen} onOpenChange={setMessagesOpen} />
      <ConfirmDialog
        open={confirmOut}
        onOpenChange={setConfirmOut}
        title={t('today.checkOutConfirmTitle')}
        description={record?.checkIn ? t('today.checkOutConfirmDesc', { time: formatTime(record.checkIn) }) : t('today.checkOutConfirmDescNoTime')}
        confirmLabel={t('today.checkOut')}
        cancelLabel={t('today.checkOutStay')}
        onConfirm={() => void check('out')}
      />
    </div>
  )
}
