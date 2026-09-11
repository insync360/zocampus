import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowRight, CalendarCheck, ChevronDown, Megaphone, Sparkles } from 'lucide-react'
import { formatDateLong, formatINRShort, formatNumber, pct } from '@/lib/format'
import { ASK_AI_SUGGESTIONS, getAttentionAlerts, getPrincipalQueue, getSchoolFeeStats, NOW_TIME, schoolStats, TODAY, type AttentionKind } from '@/mock'
import { useLiveData, useSession } from '@/store'
import { AlertRow, EmptyState, PageHeader, SectionCard, StatTile } from '@/components/app'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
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

const greeting = (time: string) => (time < '12:00' ? 'Good morning' : time < '17:00' ? 'Good afternoon' : 'Good evening')

/** /staff for the principal: school-wide tiles, the alerts, what's waiting for approval, and an Ask AI entry. */
export default function PrincipalToday() {
  useLiveData()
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
    const t = window.setTimeout(() => {
      focusWaitingAfterMenu.current = false
      waitingRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      waitingRef.current?.focus({ preventScroll: true })
    }, 250)
    return () => window.clearTimeout(t)
  }, [menuOpen])

  const firstName = user?.name.split(' ')[0] ?? ''
  const { studentAttendance, students, staffAttendance, academicProgress } = schoolStats
  const fees = getSchoolFeeStats()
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
        title={`${greeting(NOW_TIME)}, ${firstName}`}
        subtitle={formatDateLong(TODAY)}
        actions={
          <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger asChild>
              <Button>
                Quick actions
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-52"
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
                Send circular
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => (focusWaitingAfterMenu.current = true)}>
                <CalendarCheck />
                Approve leave
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => navigate('/staff/ask')}>
                <Sparkles className="text-brand" />
                Ask AI
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />

      <section aria-label="Today at a glance" className="grid grid-cols-4 gap-4">
        <StatTile module="att" label="Student attendance" value={pct(studentAttendance)} sub={`${formatNumber(students)} students`} onClick={() => navigate('/staff/people?tab=students')} />
        <StatTile
          module="hr"
          label="Staff attendance"
          value={pct(staffAttendance.rate)}
          sub={`${staffAttendance.present} of ${staffAttendance.total} present`}
          onClick={() => navigate('/staff/people?tab=staff')}
        />
        <StatTile module="fin" label="Collected today" value={formatINRShort(fees.collectedToday)} sub={`${formatINRShort(fees.outstanding)} outstanding`} onClick={() => navigate('/staff/money')} />
        <StatTile module="aca" label="Syllabus" value={pct(academicProgress.actual)} sub={`expected ${pct(academicProgress.expected)}`} onClick={() => navigate('/staff/academics')} />
      </section>

      <div className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] items-start gap-6">
        <SectionCard title="Needs your attention" aside={alerts.length ? String(alerts.length) : undefined}>
          {alerts.length ? (
            <div className="divide-y divide-line p-1.5">
              {alerts.map((a) => (
                <AlertRow key={a.kind} wrap status={a.status} title={a.title} meta={a.meta} onClick={() => navigate(ALERT_ROUTE[a.kind])} />
              ))}
            </div>
          ) : (
            <EmptyState
              compact
              title="Nothing needs your attention"
              description="Alerts for syllabus, attendance, fees and registers appear here."
              action={{ label: 'Open academics', onClick: () => navigate('/staff/academics') }}
            />
          )}
        </SectionCard>

        <div ref={waitingRef} tabIndex={-1} id="waiting-for-you" className="scroll-mt-4 rounded-card outline-none focus-visible:ring-2 focus-visible:ring-role">
          <SectionCard title="Waiting for you" aside={queue.length ? String(queue.length) : undefined}>
            {queue.length ? (
              <ul className="flex flex-col gap-3 p-4" aria-label="Waiting for your approval">
                {queue.map((item) => (
                  <WaitingCard key={item.id} item={item} principalId={user?.id ?? ''} />
                ))}
              </ul>
            ) : (
              <EmptyState
                compact
                title="Nothing waiting"
                description="Leave requests, claims and marks sent for approval appear here."
                action={{ label: 'See staff', onClick: () => navigate('/staff/people?tab=staff') }}
              />
            )}
          </SectionCard>
        </div>
      </div>

      <AskAiBox onAsk={ask} />

      <SendCircularPanel key={circularRun} open={circularOpen} onOpenChange={setCircularOpen} sentBy={user?.name ?? 'Principal'} />
    </div>
  )
}

/** A wide input with the AI gradient border. Enter (or Ask) opens Ask AI with the question; the chips ask a suggested one. */
function AskAiBox({ onAsk }: { onAsk: (question: string) => void }) {
  const [question, setQuestion] = useState('')
  return (
    <section aria-label="Ask AI" className="flex flex-col gap-3">
      <div className="rounded-card bg-ai p-[2px]">
        <div className="flex items-center gap-3 rounded-[10px] bg-paper px-4">
          <Sparkles className="size-5 shrink-0 text-brand" aria-hidden />
          <input
            aria-label="Ask anything about the school"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                onAsk(question)
              }
            }}
            placeholder="Ask anything about the school…"
            className="h-14 min-w-0 flex-1 bg-transparent text-base text-ink placeholder:text-ink3 focus-visible:outline-none"
          />
          <Button variant="ghost" size="sm" disabled={!question.trim()} onClick={() => onAsk(question)}>
            Ask
            <ArrowRight />
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-ink3">Try</span>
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
