import { Fragment } from 'react'
import { useNavigate } from 'react-router-dom'
import { BookOpen, CalendarCheck, LogOut, MapPin, NotebookPen } from 'lucide-react'
import { cn } from '@/lib/utils'
import { EVENT_STYLE, type StatusKey } from '@/lib/design'
import { formatDate, formatDateLong, formatDayMonth, formatTime, parseISODate } from '@/lib/format'
import {
  bellSchedule,
  getCurrentPeriod,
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
  lunchBreak,
  NOW_TIME,
  sectionLabel,
  sections,
  subjectShort,
  TODAY,
  TODAY_ISO,
  type TimetableSlot,
} from '@/mock'
import { useDataStore, useLiveData, useSession } from '@/store'
import { AlertRow, EmptyState, SectionCard, StatTileLight, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'

const greeting = (time: string) => (time < '12:00' ? 'Good morning' : time < '17:00' ? 'Good afternoon' : 'Good evening')
const daysSince = (iso: string) => Math.round((parseISODate(TODAY_ISO).getTime() - parseISODate(iso).getTime()) / 86_400_000)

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
  const data = useLiveData()
  const navigate = useNavigate()
  const user = useSession((s) => s.currentUser)
  if (!user) return null

  const teacherId = user.id
  const teacher = getStaff(teacherId)
  const firstName = user.name.split(' ')[0]
  const periods = getTodayPeriods(teacherId, TODAY)
  const now = getCurrentPeriod()
  const record = getStaffToday(teacherId)

  // ── Quick stats ──
  const classes = teacher?.sectionIds ?? []
  const studentCount = classes.reduce((n, sec) => n + getStudentsBySection(sec).length, 0)
  const ownSection = sections.find((s) => s.classTeacherId === teacherId)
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
        title: `${sectionLabel(p.sectionId)} attendance not marked`,
        meta: `Period ${p.period} · ${subjectShort(p.subjectId)} · ${formatTime(p.startTime)}`,
        onClick: () => navigate(markUrl(p)),
      })
    }
  }
  for (const plan of plans) {
    const days = plan.lastUpdated ? daysSince(plan.lastUpdated) : 99
    if (days >= 5) {
      reminders.push({
        id: `syl-${plan.id}`,
        status: 'warn',
        title: `Syllabus not updated for ${days} days · ${sectionLabel(plan.sectionId)} ${subjectShort(plan.subjectId)}`,
        meta: 'Update chapter progress',
        onClick: () => navigate(classUrl(plan.sectionId, plan.subjectId, 'syllabus')),
      })
    }
  }
  const waiting = getWaitingMessages(teacherId)
  if (waiting.length) {
    reminders.push({
      id: 'messages',
      status: 'neutral',
      title: `${waiting.length} parent ${waiting.length === 1 ? 'message' : 'messages'} waiting`,
      meta: waiting.map((t) => `${getStudent(t.studentId)?.firstName} (${sectionLabel(getStudent(t.studentId)?.sectionId ?? '')})`).join(', '),
      onClick: () => navigate('/staff/students'),
    })
  }
  for (const leave of data.leaveRequests.filter((l) => l.staffId === teacherId && l.status === 'approved' && l.from >= TODAY_ISO)) {
    reminders.push({
      id: `leave-${leave.id}`,
      status: 'good',
      title: `Leave request approved: ${formatDayMonth(parseISODate(leave.from))}`,
      meta: `${leave.type} · ${leave.reason}`,
      onClick: () => navigate('/staff/me'),
    })
  }

  const upcoming = getUpcomingEvents(7)
  const teaching = periods.length
  const nextUpcoming = periods.find((p) => p.startTime > NOW_TIME)

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)] items-start gap-6">
      {/* ── Left (25%) ── */}
      <div className="flex min-w-0 flex-col gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-ink">
            {greeting(NOW_TIME)}, {firstName}
          </h1>
          <p className="text-sm text-ink3">{formatDateLong(TODAY, { year: false })}</p>
        </div>

        <section aria-label="Check in" className="rounded-card border border-line bg-paper p-4">
          {!record?.checkIn ? (
            <>
              <p className="text-sm font-semibold text-ink">You haven't checked in yet</p>
              <p className="text-xs text-ink3">Check in when you reach school.</p>
              <Button
                className="mt-3 w-full"
                onClick={() => {
                  useDataStore.getState().checkIn(teacherId)
                  toast.success('Checked in', { description: `${formatTime(NOW_TIME)} · Inside school` })
                }}
              >
                <MapPin />
                Check in
              </Button>
            </>
          ) : !record.checkOut ? (
            <>
              <p className="flex items-center gap-2 text-sm font-semibold text-ink">
                <MapPin className="size-4 text-role" aria-hidden />
                Checked in {formatTime(record.checkIn)}
              </p>
              <p className="pl-6 text-xs text-ink3">Inside school</p>
              <Button
                variant="outline"
                className="mt-3 w-full"
                onClick={() => {
                  useDataStore.getState().checkOut(teacherId)
                  toast.success('Checked out', { description: `${formatTime(NOW_TIME)} · See you tomorrow` })
                }}
              >
                <LogOut />
                Check out
              </Button>
            </>
          ) : (
            <>
              <p className="flex items-center gap-2 text-sm font-semibold text-ink">
                <MapPin className="size-4 text-ink3" aria-hidden />
                Checked out {formatTime(record.checkOut)}
              </p>
              <p className="pl-6 text-xs text-ink3">Checked in {formatTime(record.checkIn)} · Inside school</p>
            </>
          )}
        </section>

        <div className="grid grid-cols-2 gap-3">
          <StatTileLight compact module="aca" label="My classes" value={String(classes.length)} sub={classes.map(sectionLabel).join(', ')} icon={false} onClick={() => navigate('/staff/class')} />
          <StatTileLight compact module="stu" label="Students" value={String(studentCount)} sub={`Across ${classes.length} classes`} icon={false} onClick={() => navigate('/staff/students')} />
          <StatTileLight
            compact
            module="aca"
            label="Syllabus"
            value={progress ? `${progress.actualPct}%` : '—'}
            sub={
              progress &&
              (behind > 0 ? (
                <StatusPill variant="bad" size="sm">
                  {behind}% behind
                </StatusPill>
              ) : (
                <StatusPill variant="good" size="sm">
                  On track
                </StatusPill>
              ))
            }
            icon={false}
            onClick={() => mainPlan && navigate(classUrl(mainPlan.sectionId, mainPlan.subjectId, 'syllabus'))}
          />
          <StatTileLight
            compact
            module="aca"
            label="Pending marks"
            value={`${pendingExams.length} ${pendingExams.length === 1 ? 'exam' : 'exams'}`}
            sub={pending[0] ? `${pending[0].exam.name.split(' ')[0]} · ${pending[0].sectionIds.map(sectionLabel).join(', ')}` : 'All entered'}
            icon={false}
            onClick={() => navigate('/staff/class/marks')}
          />
        </div>
      </div>

      {/* ── Centre (50%): today's periods ── */}
      <SectionCard
        title="Today's periods"
        aside={`${teaching} ${teaching === 1 ? 'class' : 'classes'} · ${bellSchedule.length - teaching} free`}
        action={<span className="text-xs font-medium text-ink3">Now {formatTime(NOW_TIME)}</span>}
      >
        {periods.length === 0 ? (
          <EmptyState compact module="aca" title="No classes today" description="Your timetable has no periods today. Use the time for syllabus updates and marks." />
        ) : (
          <ol className="flex flex-col gap-2 p-4" aria-label="Periods">
            {bellSchedule.map((bell) => {
              const slot = periods.find((p) => p.period === bell.period)
              const state = bell.endTime <= NOW_TIME ? 'past' : bell.startTime <= NOW_TIME ? 'now' : 'next'
              const register = slot ? getPeriodRegister(slot.sectionId, slot.period) : undefined
              // A period covered for an absent colleague (Timetable → Substitutions) carries a "Sub for …" tag.
              const sub = slot?.id.startsWith('sub-') ? getSubstitutions(TODAY_ISO).find((s) => s.sectionId === slot.sectionId && s.period === slot.period) : undefined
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
                              Period {bell.period}
                              {sub && (
                                <StatusPill size="sm" variant="neutral">
                                  Sub for {getStaff(sub.absentTeacherId)?.name ?? 'a colleague'}
                                </StatusPill>
                              )}
                            </p>
                            <h3 className="text-base font-bold text-ink">
                              {sectionLabel(slot.sectionId)} · {getSubject(slot.subjectId)?.name}
                            </h3>
                            <p className="text-sm text-ink3">{slot.room}</p>
                          </div>
                          {state === 'now' ? (
                            <span className="rounded-full bg-role px-2.5 py-0.5 text-xs font-bold text-white">Now</span>
                          ) : state === 'past' ? (
                            <span className="text-xs font-medium text-ink3">Done</span>
                          ) : (
                            slot.id === nextUpcoming?.id && <span className="text-xs font-semibold text-role">Up next</span>
                          )}
                        </div>
                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          {register ? (
                            <button
                              type="button"
                              onClick={() => navigate(markUrl(slot))}
                              aria-label={`Attendance marked, ${register.present} of ${register.total} present. Open the register`}
                              className="cursor-pointer rounded-full"
                            >
                              <StatusPill variant="good">
                                Attendance marked · {register.present}/{register.total}
                              </StatusPill>
                            </button>
                          ) : (
                            <Button size="sm" variant={state === 'next' ? 'outline' : 'default'} onClick={() => navigate(markUrl(slot))}>
                              <CalendarCheck />
                              Mark attendance
                            </Button>
                          )}
                          <Button size="sm" variant="outline" onClick={() => navigate(classUrl(slot.sectionId, slot.subjectId, 'syllabus'))}>
                            <BookOpen />
                            Update syllabus
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => navigate(classUrl(slot.sectionId, slot.subjectId, 'homework', true))}>
                            <NotebookPen />
                            Post homework
                          </Button>
                        </div>
                      </article>
                    ) : (
                      <div
                        className={cn(
                          'flex items-center justify-between rounded-control border border-dashed border-line px-4 py-2.5 text-sm text-ink3',
                          state === 'now' && 'border-solid border-role bg-role-tint text-ink2',
                          state === 'past' && 'opacity-60',
                        )}
                      >
                        <span>Free period · P{bell.period}</span>
                        {state === 'now' && <span className="rounded-full bg-role px-2.5 py-0.5 text-xs font-bold text-white">Now</span>}
                      </div>
                    )}
                  </li>
                  {bell.period === lunchBreak.afterPeriod && (
                    <li className="grid grid-cols-[76px_minmax(0,1fr)] gap-3" aria-current={now === 'lunch' ? 'time' : undefined}>
                      <p className={cn('pt-1.5 text-right text-xs text-ink3 tabular-nums', lunchBreak.endTime <= NOW_TIME && 'opacity-60')}>{formatTime(lunchBreak.startTime)}</p>
                      <div className="flex items-center justify-between rounded-control bg-paper2 px-4 py-2 text-xs font-semibold tracking-wide text-ink3 uppercase">
                        <span>Lunch break</span>
                        {now === 'lunch' && <span className="rounded-full bg-role px-2.5 py-0.5 text-xs font-bold text-white normal-case">Now</span>}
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
        <SectionCard title="Reminders" aside={reminders.length ? String(reminders.length) : undefined}>
          {reminders.length ? (
            <div className="divide-y divide-line p-1.5">
              {reminders.map((r) => (
                <AlertRow key={r.id} wrap status={r.status} title={r.title} meta={r.meta} onClick={r.onClick} />
              ))}
            </div>
          ) : (
            <EmptyState compact title="You're all caught up" description="Reminders for attendance, syllabus and messages appear here." />
          )}
        </SectionCard>

        <SectionCard title="This week">
          {upcoming.length ? (
            <ul className="divide-y divide-line">
              {upcoming.map((e) => (
                <li key={e.id} className="flex items-start gap-2.5 px-5 py-3">
                  <span aria-hidden title={EVENT_STYLE[e.type].label} className={cn('mt-1.5 size-2 shrink-0 rounded-full', EVENT_STYLE[e.type].dot)} />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-ink">
                      <span className="sr-only">{EVENT_STYLE[e.type].label}: </span>
                      {e.title}
                    </span>
                    <span className="block text-xs text-ink3">{formatDate(parseISODate(e.date))}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState compact title="Nothing this week" description="School events and exams appear here." />
          )}
        </SectionCard>
      </div>
    </div>
  )
}
