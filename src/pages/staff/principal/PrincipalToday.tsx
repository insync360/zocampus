import { useEffect, useRef, useState } from 'react'
import { useFeeSummaryStatus } from '@/data/fees/reports'
import { useSyllabusPlansLoader } from '@/data/learning/loaders'
import { useExamsLoader } from '@/data/exams/loaders'
import { LoadGate } from '@/data/LoadGate'
import { useOverviewLoader } from '@/data/attendance/office-loaders'
import { combineLoaders } from '@/data/loader'
import { useSchoolDashboardLoader } from '@/data/dashboards/loaders'
import { schoolNowTime, schoolTodayDate } from '@/data/attendance/today'

import { useHrOfficeStatus } from '@/data/hr/loaders'
import { useNavigate } from 'react-router-dom'
import { ArrowRight, CalendarCheck, ChevronDown, Megaphone, Sparkles } from 'lucide-react'
import { formatDateLong, formatINRShort, formatNumber, pct } from '@/lib/format'
import { ASK_AI_SUGGESTIONS, getAttentionAlerts, getFeeFiguresState, getPrincipalQueue, getSchoolFeeStats, getSchoolFigures, type AttentionKind } from '@/mock'
import { useLiveData, useSession } from '@/store'
import { useT, type Key } from '@/i18n'
import { AlertRow, EmptyState, PageHeader, SectionCard, StatTile } from '@/components/app'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { alertText } from './labels'
import { SendCircularPanel } from './SendCircularPanel'
import { WaitingCard } from './WaitingCard'

/** Where each "Needs your attention" alert lands for the principal, with its filter. The admin dashboard maps the same kinds to console routes. */
const ALERT_ROUTE: Record<AttentionKind, string> = {
  'syllabus-behind': '/staff/academics?filter=behind',
  'low-attendance': '/staff/people?tab=students&filter=below75',
  'stale-progress': '/staff/academics?filter=stale',
  'fees-pending': '/staff/money',
  'unmarked-registers': '/staff/people?tab=staff',
}

const greetingKey = (time: string): Key<'principal'> =>
  time < '12:00' ? 'today.greeting.morning' : time < '17:00' ? 'today.greeting.afternoon' : 'today.greeting.evening'

/** /staff for the principal: school-wide tiles, the alerts, what's waiting for approval, and an Ask AI entry. */
export default function PrincipalTodayPage() {
  // Prompt 14: today's registers and head counts from the API, so the principal and the console agree.
  // Prompt 27: the tiles and the alerts are the server's (the same answer the admin dashboard shows).
  const loader = combineLoaders(useOverviewLoader(), useSchoolDashboardLoader())
  return (
    <LoadGate loader={loader}>
      <PrincipalToday />
    </LoadGate>
  )
}

function PrincipalToday() {
  useLiveData()
  // Prompt 24: the syllabus plans behind the behind / stale alerts, without holding up the page.
  useSyllabusPlansLoader()
  // Prompt 28: staff leave requests, balances and claims waiting for the principal, without holding up the page.
  const hr = useHrOfficeStatus()
  // Prompt 26: the exams and their papers, for the marks waiting for approval and the results ready to publish.
  useExamsLoader()
  const t = useT('principal')
  const tc = useT('common')
  const navigate = useNavigate()
  const user = useSession((s) => s.currentUser)
  const waitingRef = useRef<HTMLDivElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  // Set by "Approve leave"; handled once the menu has fully closed (after the menu hands focus back to its button).
  const focusWaitingAfterMenu = useRef(false)
  const [circularOpen, setCircularOpen] = useState(false)
  const [circularRun, setCircularRun] = useState(0)

  useEffect(() => {
    if (menuOpen || !focusWaitingAfterMenu.current) return
    const timer = window.setTimeout(() => {
      focusWaitingAfterMenu.current = false
      waitingRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      waitingRef.current?.focus({ preventScroll: true })
    }, 250)
    return () => window.clearTimeout(timer)
  }, [menuOpen])

  const firstName = user?.name.split(' ')[0] ?? ''
  const figures = getSchoolFigures()
  
  // Ask AI over real data is a v1.1 module: the box shows only where the module is on (the demo school).
  const askAiOn = useSession((s) => s.activeModules.ai !== false)
  const notShown = t('fees.notShown')
  const attendance = figures.attendance
  const staff = figures.staff
  const syllabus = figures.syllabus
  // Prompt 20: the fee tile and the fees alert are the server's figures (without holding the page for them).
  useFeeSummaryStatus()
  const fees = getSchoolFeeStats()
  // "—" until the figures are known, and where this role may not see them: never ₹0 for "unknown".
  const feeState = getFeeFiguresState()
  const alerts = getAttentionAlerts()
  const queue = getPrincipalQueue()
  const ask = (q: string) => {
    const text = q.trim()
    if (text) navigate(`/staff/ask?q=${encodeURIComponent(text)}`)
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        className="pb-0"
        title={t(greetingKey(schoolNowTime()), { name: firstName })}
        subtitle={formatDateLong(schoolTodayDate())}
        actions={
          <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger asChild>
              <Button>
                {t('today.quickActions')}
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-56"
              onCloseAutoFocus={(e) => {
                // "Approve leave" moves focus to the Waiting for you block instead of back to the button.
                if (focusWaitingAfterMenu.current) e.preventDefault()
              }}
            >
              <DropdownMenuItem
                onSelect={() => {
                  setCircularRun((n) => n + 1)
                  setCircularOpen(true)
                }}
              >
                <Megaphone />
                {t('today.sendCircular')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => (focusWaitingAfterMenu.current = true)}>
                <CalendarCheck />
                {t('today.approveLeave')}
              </DropdownMenuItem>
              {askAiOn && (
                <DropdownMenuItem onSelect={() => navigate('/staff/ask')}>
                  <Sparkles className="text-brand" />
                  {t('today.askAi')}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />

      <section aria-label={t('today.glance')} className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile
          module="att"
          label={t('today.tile.studentAttendance')}
          value={attendance.state === 'ready' && attendance.value.rate !== null ? pct(attendance.value.rate) : '—'}
          sub={
            attendance.state === 'hidden'
              ? notShown
              : attendance.state === 'ready' && attendance.value.rate === null
                ? t('today.tile.noRegisters')
                : figures.students.state === 'ready'
                  ? tc('students', { count: formatNumber(figures.students.value.count) })
                  : ''
          }
          onClick={() => navigate('/staff/people?tab=students')}
        />
        <StatTile
          module="hr"
          label={t('today.tile.staffAttendance')}
          value={staff.state === 'ready' && staff.value.rate !== null ? pct(staff.value.rate) : '—'}
          sub={
            staff.state === 'hidden'
              ? notShown
              : staff.state === 'ready'
                ? staff.value.rate === null
                  ? t('today.tile.noStaff')
                  : t('today.tile.staffSub', { present: staff.value.present, total: staff.value.total })
                : ''
          }
          onClick={() => navigate('/staff/people?tab=staff')}
        />
        <StatTile
          module="fin"
          label={t('today.tile.collectedToday')}
          value={feeState === 'ready' || feeState === 'no-dues' ? formatINRShort(fees.collectedToday) : '—'}
          sub={feeState === 'ready' ? t('today.tile.outstandingSub', { amount: formatINRShort(fees.outstanding) }) : feeState === 'loading' ? '' : t('fees.notShown')}
          onClick={() => navigate('/staff/money')}
        />
        <StatTile
          module="aca"
          label={tc('syllabus')}
          value={syllabus.state === 'ready' && syllabus.value.actualPct !== null ? `${syllabus.value.actualPct}%` : '—'}
          sub={
            syllabus.state === 'hidden'
              ? notShown
              : syllabus.state === 'ready'
                ? syllabus.value.expectedPct === null
                  ? t('today.tile.noPlans')
                  : t('today.tile.expectedSub', { pct: `${syllabus.value.expectedPct}%` })
                : ''
          }
          onClick={() => navigate('/staff/academics')}
        />
      </section>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <SectionCard title={t('today.attention.title')} aside={alerts.length ? String(alerts.length) : undefined}>
          {alerts.length ? (
            <div className="divide-y divide-line p-1.5">
              {alerts.map((a) => {
                const text = alertText(a, t)
                return <AlertRow key={a.kind} wrap status={a.status} title={text.title} meta={text.meta} onClick={() => navigate(ALERT_ROUTE[a.kind])} />
              })}
            </div>
          ) : (
            <EmptyState
              compact
              title={t('today.attention.emptyTitle')}
              description={t('today.attention.emptyDesc')}
              action={{ label: t('today.attention.emptyAction'), onClick: () => navigate('/staff/academics') }}
            />
          )}
        </SectionCard>

        <div ref={waitingRef} tabIndex={-1} id="waiting-for-you" className="scroll-mt-4 rounded-card outline-none focus-visible:ring-2 focus-visible:ring-role">
          <SectionCard title={t('today.waiting.title')} aside={queue.length ? String(queue.length) : undefined}>
            {queue.length ? (
              <ul className="flex flex-col gap-3 p-4" aria-label={t('today.waiting.listLabel')}>
                {queue.map((item) => (
                  <WaitingCard key={item.id} item={item} principalId={user?.id ?? ''} />
                ))}
              </ul>
            ) : hr.failed ? (
              // The leave requests and claims couldn't be read: say so, rather than "Nothing waiting".
              <EmptyState
                compact
                title={t('today.waiting.failedTitle')}
                description={t('today.waiting.failedDesc')}
                action={{ label: tc('retry'), onClick: hr.retry }}
              />
            ) : (
              <EmptyState
                compact
                title={t('today.waiting.emptyTitle')}
                description={t('today.waiting.emptyDesc')}
                action={{ label: t('today.waiting.emptyAction'), onClick: () => navigate('/staff/people?tab=staff') }}
              />
            )}
          </SectionCard>
        </div>
      </div>

      {askAiOn && <AskAiBox onAsk={ask} />}

      <SendCircularPanel key={circularRun} open={circularOpen} onOpenChange={setCircularOpen} sentBy={user?.name ?? 'Principal'} />
    </div>
  )
}

/**
 * A wide input with the AI gradient border. Enter (or Ask) opens Ask AI with the question; the chips ask a suggested one.
 * The suggestions are the keyword questions the mocked Copilot matches, so they stay in English.
 */
function AskAiBox({ onAsk }: { onAsk: (question: string) => void }) {
  const t = useT('principal')
  const [question, setQuestion] = useState('')
  return (
    <section aria-label={t('today.askAi')} className="flex flex-col gap-3">
      <div className="rounded-card bg-ai p-[2px]">
        <div className="flex items-center gap-3 rounded-[10px] bg-paper px-4">
          <Sparkles className="size-5 shrink-0 text-brand" aria-hidden />
          <input
            aria-label={t('today.ask.inputLabel')}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                onAsk(question)
              }
            }}
            placeholder={t('today.ask.placeholder')}
            className="h-14 min-w-0 flex-1 bg-transparent text-base text-ink placeholder:text-ink3 focus-visible:outline-none"
          />
          <Button variant="ghost" size="sm" disabled={!question.trim()} onClick={() => onAsk(question)}>
            {t('today.ask.button')}
            <ArrowRight />
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-ink3">{t('today.ask.try')}</span>
        {ASK_AI_SUGGESTIONS.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => onAsk(s)}
            className="cursor-pointer rounded-full border border-line bg-paper px-3 py-1.5 text-sm text-ink2 hover:border-brand/40 hover:text-ink"
          >
            {s}
          </button>
        ))}
      </div>
    </section>
  )
}
