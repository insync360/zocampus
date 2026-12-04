import { useNavigate } from 'react-router-dom'
import { CalendarPlus, ChevronRight } from 'lucide-react'
import { formatDate, formatDateLong, formatMonthYear, parseISODate } from '@/lib/format'
import { useT, type Key } from '@/i18n'
import { getInbox, getLeaveBalance, getPayslipsFor, getStaffAttendanceDays, getStaffLeaveRequests, getUpcomingEvents } from '@/mock'
import { useLiveData, useSession } from '@/store'
import { attendanceToday, schoolNowTime } from '@/data/attendance/today'
import { staffMonthSummary } from '@/data/attendance/staff-month'
import { useDataSource } from '@/data/source'
import { formatPay } from '@/data/payroll/read'
import { useYearWriteBlock } from '@/data/years/mode'
import { useVisibleNav } from '@/components/shell/useVisibleNav'
import { SectionCard, YearLockHint } from '@/components/app'
import { Button } from '@/components/ui/button'
import { CheckInCard } from './CheckInCard'
import { useApplyLeave } from './me/LeaveTab'

const greetingKey = (time: string): Key<'teacher'> =>
  time < '12:00' ? 'today.greeting.morning' : time < '17:00' ? 'today.greeting.afternoon' : 'today.greeting.evening'

/** How far ahead "Coming holidays" looks. */
const HOLIDAY_DAYS = 60

/**
 * /staff for non-teaching staff (drivers, watchmen, helpers, ayahs, the nurse, cleaners, office assistants): check in,
 * this month's days, leave, the latest payslip, notices and holidays. Phone first: one column, big numbers, big buttons.
 * `payslipsReady` is false until the person's payslips have loaded (or when they couldn't be), so that card waits.
 */
export default function NonTeachingToday({ payslipsReady }: { payslipsReady: boolean }) {
  useLiveData()
  const navigate = useNavigate()
  const t = useT('me')
  const tt = useT('teacher')
  const c = useT('common')
  const user = useSession((s) => s.currentUser)
  const role = useSession((s) => s.currentRole)
  const fromApi = useDataSource() === 'api'
  const yearLock = useYearWriteBlock()
  const staffId = user?.id ?? ''
  const leave = useApplyLeave(staffId)
  // Links go only where the person's menu goes (Settings → Modules can take a menu away).
  const paths = useVisibleNav(role).flatMap((g) => g.items.map((i) => i.to))
  const canOpenMe = paths.includes('/staff/me')
  if (!user) return null

  const today = attendanceToday()
  const month = today.slice(0, 7)
  const summary = staffMonthSummary(getStaffAttendanceDays(staffId), month)
  const balance = getLeaveBalance(staffId).slice(0, 3)
  const waiting = getStaffLeaveRequests(staffId).filter((r) => r.status === 'pending').length
  const slip = payslipsReady ? getPayslipsFor(staffId)[0] : undefined
  // A signed-in session's inbox holds only what was sent to this person; the demo's lists every circular, so keep the
  // ones addressed to staff.
  const notices = (fromApi ? getInbox('staff') : getInbox('staff').filter((a) => /staff/i.test(a.audience))).slice(0, 3)
  const holidays = getUpcomingEvents(HOLIDAY_DAYS)
    .filter((e) => e.type === 'holiday')
    .slice(0, 3)

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-ink">{tt(greetingKey(schoolNowTime()), { name: user.name.split(' ')[0] })}</h1>
        <p className="text-base text-ink3">{formatDateLong(parseISODate(today), { year: false })}</p>
      </div>

      <CheckInCard staffId={staffId} large />

      <SectionCard title={t('home.month.title')} aside={formatMonthYear(month)}>
        {summary.days === 0 ? (
          <p className="px-5 py-4 text-sm text-ink3">{t('home.month.empty')}</p>
        ) : (
          <dl className="grid grid-cols-3 divide-x divide-line">
            <MonthFigure label={c('att.present')} value={summary.present} tone="text-good" />
            <MonthFigure label={c('att.late')} value={summary.late} tone="text-warn" />
            <MonthFigure label={c('att.leave')} value={summary.leave} tone="text-stu" />
          </dl>
        )}
      </SectionCard>

      <SectionCard
        title={t('home.leave.title')}
        action={
          canOpenMe ? (
            <Button variant="ghost" size="sm" onClick={() => navigate('/staff/me?tab=leave')}>
              {t('home.leave.see')}
              <ChevronRight />
            </Button>
          ) : undefined
        }
      >
        <div className="flex flex-col gap-3 p-4">
          {balance.length > 0 && (
            <dl className="grid grid-cols-3 gap-2">
              {balance.map((b) => (
                <div key={b.type} className="rounded-control bg-paper2 px-3 py-2 text-center">
                  <dt className="text-xs font-semibold text-ink3">{leave.typeName(b.type, b.name)}</dt>
                  <dd className="mt-0.5 text-2xl font-extrabold text-ink tabular-nums">{b.known ? b.left : '—'}</dd>
                </div>
              ))}
            </dl>
          )}
          <p className="text-sm text-ink3">{waiting > 0 ? t('home.leave.waiting', { count: waiting }) : t('leave.daysLeft')}</p>
          <YearLockHint lock={yearLock} />
          <Button className="h-12 w-full text-base" disabled={yearLock.blocked} onClick={leave.openPanel}>
            <CalendarPlus />
            {t('leave.apply')}
          </Button>
        </div>
      </SectionCard>

      {payslipsReady && (
        <SectionCard
          title={t('home.pay.title')}
          action={
            canOpenMe && slip ? (
              <Button variant="ghost" size="sm" onClick={() => navigate('/staff/me?tab=payslips')}>
                {t('home.pay.see')}
                <ChevronRight />
              </Button>
            ) : undefined
          }
        >
          {slip ? (
            <div className="flex flex-wrap items-end justify-between gap-3 px-5 py-4">
              <div>
                <p className="text-sm font-semibold text-ink2">{formatMonthYear(slip.month)}</p>
                <p className="text-xs text-ink3">{t('pay.paidOn', { date: formatDate(parseISODate(slip.paidOn)) })}</p>
              </div>
              <div className="text-right">
                <p className="text-xs font-semibold text-ink3">{t('pay.col.net')}</p>
                <p className="text-3xl font-extrabold tracking-tight text-ink tabular-nums">{formatPay(slip.net)}</p>
              </div>
            </div>
          ) : (
            <p className="px-5 py-4 text-sm text-ink3">{t('pay.empty.desc')}</p>
          )}
        </SectionCard>
      )}

      {notices.length > 0 && (
        <SectionCard title={t('home.notices.title')}>
          <ul className="divide-y divide-line">
            {notices.map((a) => (
              <li key={a.id} className="px-5 py-3">
                <p className="text-base font-semibold text-ink">{a.title}</p>
                <p className="line-clamp-2 text-sm text-ink2">{a.body}</p>
                <p className="mt-0.5 text-xs text-ink3">{formatDate(parseISODate(a.sentAt.slice(0, 10)))}</p>
              </li>
            ))}
          </ul>
        </SectionCard>
      )}

      {holidays.length > 0 && (
        <SectionCard title={t('home.holidays.title')}>
          <ul className="divide-y divide-line">
            {holidays.map((e) => (
              <li key={e.id} className="flex items-center justify-between gap-3 px-5 py-3">
                <span className="min-w-0 text-base font-semibold text-ink">{e.title}</span>
                <span className="shrink-0 text-sm text-ink3">
                  {formatDate(parseISODate(e.date))}
                  {e.endDate && e.endDate !== e.date ? ` – ${formatDate(parseISODate(e.endDate))}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </SectionCard>
      )}

      {leave.panel}
    </div>
  )
}

function MonthFigure({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="px-3 py-4 text-center">
      <dt className="text-sm font-semibold text-ink3">{label}</dt>
      <dd className={`mt-1 text-3xl font-extrabold tabular-nums ${tone}`}>{value % 1 ? value.toFixed(1) : value}</dd>
    </div>
  )
}
