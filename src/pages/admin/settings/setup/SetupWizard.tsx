import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Check, CircleAlert, CircleCheck, LayoutDashboard, PartyPopper, Printer, Rocket, TriangleAlert, UserPlus } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDateTime, formatNumber } from '@/lib/format'
import { getAllStaff, getSetupChecklist, schoolSections, schoolStats, TODAY_ISO, type ComplianceCheck } from '@/mock'
import { useDataStore, useLiveData, useSession } from '@/store'
import { useServerSetup } from '@/lib/setupApi'
import { useSchoolStatus } from '@/lib/schoolStatus'
import { AttachmentPreview, ConfirmDialog, EmptyState, PageHeader, Skeleton, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { SETUP_STEP_LABELS, StepBody } from './steps'
import { HandoverSignOff } from './HandoverSignOff'

const TOTAL = SETUP_STEP_LABELS.length

const CHECK_ICON: Record<ComplianceCheck['status'], { icon: typeof CircleCheck; color: string; label: string }> = {
  complete: { icon: CircleCheck, color: 'text-good', label: 'Done' },
  attention: { icon: TriangleAlert, color: 'text-warn', label: 'Check' },
  missing: { icon: CircleAlert, color: 'text-bad', label: 'Missing' },
}

/**
 * /admin/setup: seven steps, the go-live checklist, then the success page. ?step=1…7 | checklist | done.
 * It opens at the real state. Signed in (Prompt 8), that is the school's progress on the API, saved step by step, so
 * a reload or another device opens at the same step; going live is the School OS team's move (the lifecycle), so the
 * last view says what happens next. The dev switcher keeps the store's setupStepsDone (5 of 7 at first).
 */
export default function SetupWizard() {
  useLiveData()
  const [params, setParams] = useSearchParams()
  const serverSetup = useServerSetup()
  const server = serverSetup.status === 'ready' ? serverSetup : undefined
  const storeDone = useDataStore((s) => s.setupStepsDone)
  const storeWentLiveOn = useDataStore((s) => s.setupDraft.wentLiveOn)
  const done = server ? server.progress.done : storeDone
  const wentLiveOn = serverSetup.status === 'off' ? storeWentLiveOn : undefined
  // Prompt 11: a signed-in school in Handover signs off here (the last view), whatever its setup progress. It stays
  // shown after the sign-off, so the admin sees the school go live.
  const status = useSchoolStatus()
  const [handover, setHandover] = useState(false)
  useEffect(() => {
    if (status?.lifecycleState === 'handover') setHandover(true)
  }, [status?.lifecycleState])
  const lastOpen = done >= TOTAL || (serverSetup.status !== 'off' && handover)

  if (serverSetup.status === 'loading' || serverSetup.status === 'error') {
    return (
      <>
        <PageHeader title="Setup wizard" subtitle="The school's setup, step by step" />
        {serverSetup.status === 'loading' ? (
          <Skeleton className="h-96 w-full" />
        ) : (
          <EmptyState icon={CircleAlert} title="Could not load the setup" description={serverSetup.message} action={{ label: 'Try again', onClick: serverSetup.retry }} />
        )}
      </>
    )
  }

  const fallback = wentLiveOn ? 'done' : lastOpen ? 'checklist' : String(done + 1)
  const raw = params.get('step') ?? fallback
  const n = Number(raw)
  const view =
    raw === 'done' ? (wentLiveOn ? 'done' : fallback) : raw === 'checklist' ? (lastOpen ? 'checklist' : fallback) : Number.isInteger(n) && n >= 1 && n <= TOTAL ? String(Math.min(n, done + 1)) : fallback
  const go = (v: string) => setParams({ step: v })
  const step = Number(view)

  return (
    <>
      <PageHeader
        title="Setup wizard"
        subtitle={wentLiveOn ? 'Setup complete: the school is live' : `Setup ${done} of ${TOTAL} complete${Number.isInteger(step) && step > 0 ? ` · step ${step}: ${SETUP_STEP_LABELS[step - 1]}` : server ? ' · every step saved' : ' · go-live checklist'}`}
      />
      <div className="mb-5 h-1.5 overflow-hidden rounded-full bg-paper2 ring-1 ring-line ring-inset" role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={TOTAL} aria-valuenow={done}>
        <div className="h-full rounded-full bg-role transition-[width]" style={{ width: `${(done / TOTAL) * 100}%` }} />
      </div>
      <Stepper done={done} live={Boolean(wentLiveOn)} lastOpen={lastOpen} lastLabel={server && handover ? 'Handover' : 'Go-live checklist'} view={view} onGo={go} />
      <div className="mt-5">
        {view === 'done' ? (
          <LiveScreen onReview={() => go('1')} />
        ) : view === 'checklist' ? (
          server ? (
            handover ? (
              <HandoverSignOff />
            ) : (
              <SetupComplete onBack={() => go(String(TOTAL))} />
            )
          ) : (
            <Checklist onBack={() => go(String(TOTAL))} onLive={() => go('done')} />
          )
        ) : (
          <StepBody key={step} step={step} server={server} onNext={() => go(step < TOTAL ? String(step + 1) : 'checklist')} onBack={step > 1 ? () => go(String(step - 1)) : undefined} />
        )}
      </div>
    </>
  )
}

function Stepper({ done, live, lastOpen, lastLabel, view, onGo }: { done: number; live: boolean; lastOpen: boolean; lastLabel: string; view: string; onGo: (v: string) => void }) {
  const items = [...SETUP_STEP_LABELS, lastLabel]
  return (
    <ol className="flex flex-wrap items-center gap-y-2" aria-label="Setup steps">
      {items.map((label, i) => {
        const n = i + 1
        const isLive = n > TOTAL
        const complete = isLive ? live : n <= done
        const current = isLive ? view === 'checklist' || view === 'done' : view === String(n)
        const reachable = isLive ? lastOpen : n <= done + 1
        return (
          <li key={label} className="flex items-center" data-step={n}>
            <button
              type="button"
              disabled={!reachable}
              aria-current={current ? 'step' : undefined}
              onClick={() => onGo(isLive ? (live ? 'done' : 'checklist') : String(n))}
              className={cn(
                'flex items-center gap-2 rounded-control px-2 py-1.5 text-left text-xs font-semibold transition-colors',
                current ? 'bg-role-tint text-ink' : 'text-ink2 hover:bg-paper2',
                reachable ? 'cursor-pointer' : 'cursor-not-allowed text-ink3',
              )}
            >
              <span
                className={cn(
                  'flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold',
                  complete ? 'bg-role text-white' : current ? 'text-role ring-2 ring-role ring-inset' : 'bg-paper2 text-ink3',
                )}
              >
                {complete ? <Check className="size-3.5" aria-hidden /> : isLive ? <Rocket className="size-3.5" aria-hidden /> : n}
              </span>
              <span className="whitespace-nowrap">
                {label}
                <span className="sr-only">{complete ? ' (done)' : ''}</span>
              </span>
            </button>
            {i < items.length - 1 && <span className={cn('mx-1 h-px w-4', n <= done ? 'bg-role' : 'bg-line')} aria-hidden />}
          </li>
        )
      })}
    </ol>
  )
}

function Checklist({ onBack, onLive }: { onBack: () => void; onLive: () => void }) {
  const navigate = useNavigate()
  const activeModules = useSession((s) => s.activeModules)
  const goLive = useDataStore((s) => s.goLive)
  const name = useDataStore((s) => s.schoolProfile.name)
  const items = getSetupChecklist(activeModules)
  const missing = items.filter((i) => i.status === 'missing').length
  const attention = items.filter((i) => i.status === 'attention').length

  return (
    <section className="rounded-card border border-line bg-paper p-5" aria-labelledby="golive-title">
      <h2 id="golive-title" className="text-lg font-bold text-ink">
        Go-live checklist
      </h2>
      <p className="mt-0.5 text-sm text-ink2">
        {items.length - missing - attention} ready{attention ? ` · ${attention} to check` : ''}
        {missing ? ` · ${missing} missing` : ''}. Items to check don't stop you going live.
      </p>
      <ul className="mt-4 flex flex-col divide-y divide-line" aria-label="Checklist">
        {items.map((c) => {
          const s = CHECK_ICON[c.status]
          return (
            <li key={c.id} data-check={c.id} className="flex items-start gap-3 py-3">
              <s.icon className={cn('mt-0.5 size-5 shrink-0', s.color)} aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-ink">
                  {c.label} <span className="sr-only">({s.label})</span>
                </p>
                <p className="text-sm text-ink2">{c.detail}</p>
              </div>
              {c.fix && (
                <Button size="sm" variant="outline" onClick={() => navigate(c.fix!.to)}>
                  {c.fix.label}
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      <div className="mt-4 flex items-center justify-end gap-2 border-t border-line pt-4">
        {missing > 0 && <p className="mr-auto text-sm text-bad">Fix the {missing === 1 ? 'missing item' : `${missing} missing items`} to go live.</p>}
        <Button variant="outline" onClick={onBack}>
          Back
        </Button>
        <Button
          disabled={missing > 0}
          onClick={() => {
            goLive()
            toast.success(`${name} is live`, { description: `Setup ${TOTAL} of ${TOTAL} complete.` })
            onLive()
          }}
        >
          <Rocket />
          Go live
        </Button>
      </div>
    </section>
  )
}

/** Signed in: all seven steps are saved. Going live is the School OS team's move (UAT, handover, then live). */
function SetupComplete({ onBack }: { onBack: () => void }) {
  const navigate = useNavigate()
  return (
    <section className="rounded-card border border-line bg-paper p-5" aria-labelledby="setup-complete-title">
      <h2 id="setup-complete-title" className="flex items-center gap-2 text-lg font-bold text-ink">
        <CircleCheck className="size-5 text-good" aria-hidden />
        Setup saved
      </h2>
      <p className="mt-1 text-sm text-ink2">
        All {TOTAL} steps are done. Next, the School OS team takes the school through testing (UAT) and handover with you, then it goes live. You can review any step until then.
      </p>
      <div className="mt-4 flex items-center justify-end gap-2 border-t border-line pt-4">
        <Button variant="outline" onClick={onBack}>
          Back
        </Button>
        <Button onClick={() => navigate('/admin')}>
          <LayoutDashboard />
          Open dashboard
        </Button>
      </div>
    </section>
  )
}

function LiveScreen({ onReview }: { onReview: () => void }) {
  const navigate = useNavigate()
  const name = useDataStore((s) => s.schoolProfile.name)
  const year = useDataStore((s) => s.schoolProfile.academicYear)
  const wentLiveOn = useDataStore((s) => s.setupDraft.wentLiveOn)
  const logAudit = useDataStore((s) => s.logAudit)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [printOpen, setPrintOpen] = useState(false)
  const students = formatNumber(schoolStats.students)

  return (
    <section className="rounded-panel border border-line bg-paper px-6 py-10 text-center" aria-labelledby="live-title">
      <span className="mx-auto flex size-14 items-center justify-center rounded-full bg-good/10" aria-hidden>
        <PartyPopper className="size-7 text-good" />
      </span>
      <h2 id="live-title" className="mt-4 text-2xl font-extrabold text-ink">
        {name} is live
      </h2>
      <p className="mt-1 text-sm text-ink2">
        {wentLiveOn ? `Went live ${formatDateTime(wentLiveOn, TODAY_ISO)}` : 'Live'} · {students} students in {schoolSections.length} sections · {getAllStaff().length} staff
      </p>
      <div className="mt-6 flex flex-wrap justify-center gap-3">
        <Button variant="outline" onClick={() => setInviteOpen(true)}>
          <UserPlus />
          Invite parents
        </Button>
        <Button variant="outline" onClick={() => setPrintOpen(true)}>
          <Printer />
          Print class lists
        </Button>
        <Button onClick={() => navigate('/admin')}>
          <LayoutDashboard />
          Open dashboard
        </Button>
      </div>
      <Button variant="link" className="mt-4" onClick={onReview}>
        Review the setup steps
      </Button>

      <ConfirmDialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        title="Invite parents to the app?"
        description={`Parents of ${students} students get an SMS and WhatsApp link to download School OS and sign in with their phone number.`}
        confirmLabel="Send invitations"
        onConfirm={() => {
          logAudit({ area: 'Users', action: 'Parents invited', entity: 'All parents', after: `${students} students` })
          toast.success('Invitations sent', { description: `Parents of ${students} students` })
          setInviteOpen(false)
        }}
      />
      <AttachmentPreview open={printOpen} onOpenChange={setPrintOpen} fileName={`class-lists-${year}.pdf`} title="Class lists" subtitle={`${schoolSections.length} sections · ${students} students`} />
    </section>
  )
}
