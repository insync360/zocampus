import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft, ArrowRight, CalendarSync, CircleCheck, LoaderCircle } from 'lucide-react'
import type { ApiRolloverCommit, ApiRolloverStatus } from '@shared/rollover'
import { isRetryableWrite, newIdempotencyKey } from '@/lib/api'
import { formatDate, formatNumber, parseISODate } from '@/lib/format'
import { useCan } from '@/lib/permissions'
import { useSession } from '@/store'
import { LoadGate } from '@/data/LoadGate'
import { useDataSource } from '@/data/source'
import { actionErrorMessage } from '@/data/people/actions'
import { istDay } from '@/data/people/normalize'
import { useRolloverActions } from '@/data/rollover/actions'
import type { PrepareResult } from '@/data/rollover/api'
import { useRolloverPlan, useRolloverStatusLoader } from '@/data/rollover/loaders'
import { EmptyState, PageHeader, SectionCard, StatTileLight, StepIndicator, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { ChecksStep } from './ChecksStep'
import { PromotionsStep } from './PromotionsStep'
import { ReviewStep } from './ReviewStep'
import { SummaryTiles } from './rolloverUi'

const STEPS = ['Make next year ready', 'Checks', 'Promotions', 'Review and commit']

/** Where "back" goes: the admin came from Settings → Data, the principal from People. */
function useBack(): { to: string; label: string } | undefined {
  const role = useSession((s) => s.currentRole)
  if (role === 'principal') return { to: '/staff/people', label: 'People' }
  return role === 'admin' || role === 'accountant' ? { to: '/admin/settings?section=data', label: 'Settings' } : undefined
}

/**
 * /admin/rollover (and /staff/rollover for the principal, read-only): the year rollover (Prompt 34, CORE-6). Four
 * steps over the API's dry run: make the next year ready, the checks, the promotions, then review and commit.
 * A dev-switcher session has no rollover: it says so rather than faking one. Console screen: English.
 */
export default function AdminRollover() {
  const fromApi = useDataSource() === 'api'
  const canView = useCan('rollover.view')
  const back = useBack()
  // Above the gate: committing empties every cache and reloads this page's own status, and the result must stay.
  const [result, setResult] = useState<ApiRolloverCommit | null>(null)

  if (!fromApi) {
    return (
      <>
        <PageHeader title="Year rollover" subtitle="Move the school to its next academic year" back={back} />
        <EmptyState
          icon={CalendarSync}
          title="The year rollover runs on a signed-in school"
          description="This is the demo's sample data, which has one year and nothing to roll over. Sign in to a school to make its next year ready, review the promotions and commit."
        />
      </>
    )
  }
  if (!canView) {
    return (
      <>
        <PageHeader title="Year rollover" back={back} />
        <EmptyState icon={CalendarSync} title="The year rollover is not shown for your role" description="The school's admin runs the rollover; the principal can read it. Ask the school office if you need to see it." />
      </>
    )
  }
  if (result) return <CommitResult result={result} onDone={() => setResult(null)} />
  return <Gate onCommitted={setResult} />
}

function Gate({ onCommitted }: { onCommitted: (result: ApiRolloverCommit) => void }) {
  const { loader, status } = useRolloverStatusLoader()
  const back = useBack()
  return (
    <LoadGate loader={loader}>
      {status ? (
        <Wizard status={status} onCommitted={onCommitted} />
      ) : (
        <>
          <PageHeader title="Year rollover" back={back} />
          <EmptyState icon={CalendarSync} title="The year rollover is not shown for your role" description="The school's permissions don't let this role see the rollover. Ask the school's admin." />
        </>
      )}
    </LoadGate>
  )
}

function Wizard({ status, onCommitted }: { status: ApiRolloverStatus; onCommitted: (result: ApiRolloverCommit) => void }) {
  const back = useBack()
  const canManage = useCan('rollover.manage')
  const canCommit = useCan('rollover.commit')
  const prepared = Boolean(status.toYear?.id)
  // Just rolled over: the page opens on what happened, with a quiet way to start on the next one.
  const [startNext, setStartNext] = useState(false)
  const [step, setStep] = useState(prepared ? 1 : 0)
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set())
  const planView = useRolloverPlan(prepared)
  const plan = planView.plan

  const { fromYear, toYear } = status
  if (!fromYear || !toYear) {
    return (
      <>
        <PageHeader title="Year rollover" back={back} />
        <EmptyState icon={CalendarSync} title="This school has no academic year yet" description="Finish the school's setup first: the rollover moves a school from its current year to the next one." />
      </>
    )
  }

  if (status.status === 'none' && status.last && !startNext && !prepared) {
    const last = status.last
    return (
      <>
        <PageHeader title="Year rollover" subtitle={`${fromYear.label} is the current year`} back={back} />
        <SectionCard title={`Rolled over from ${last.fromYear} to ${last.toYear}`} aside={`${formatDate(parseISODate(istDay(last.committedAt)), { year: true })}${last.committedByName ? ` · by ${last.committedByName}` : ''}`}>
          <div className="p-5">
            <SummaryTiles summary={last.summary} />
            <p className="mt-4 text-sm text-ink2">
              {last.fromYear} is archived and read-only. To look at it, choose it in the year select in the top bar.
            </p>
          </div>
        </SectionCard>
        {canManage && (
          <p className="mt-4 text-sm text-ink3">
            The next rollover, to {toYear.label}, opens {status.opensOn ? `on ${formatDate(parseISODate(status.opensOn), { year: true })}` : 'at the end of the year'}.{' '}
            <button type="button" className="cursor-pointer rounded-sm font-semibold text-role underline-offset-2 hover:underline" onClick={() => setStartNext(true)}>
              Start preparing {toYear.label}
            </button>
          </p>
        )}
      </>
    )
  }

  const needsPlan = step > 0
  const tick = (key: string, on: boolean) =>
    setTicked((current) => {
      const next = new Set(current)
      if (on) next.add(key)
      else next.delete(key)
      return next
    })

  return (
    <>
      <PageHeader
        title="Year rollover"
        subtitle={`${fromYear.label} → ${toYear.label}${canManage ? '' : ' · read-only for your role'}`}
        back={back}
      />

      <nav aria-label="Rollover steps" className="mb-6 rounded-card border border-line bg-paper px-5 py-4">
        <StepIndicator steps={STEPS} current={step} />
        <div className="mt-3 flex flex-wrap gap-2">
          {STEPS.map((label, i) => (
            <Button key={label} size="sm" variant={i === step ? 'default' : 'outline'} aria-current={i === step ? 'step' : undefined} disabled={i > 0 && !prepared} onClick={() => setStep(i)}>
              {i + 1}. {label}
            </Button>
          ))}
        </div>
      </nav>

      {step === 0 && <PrepareStep status={status} canManage={canManage} onNext={() => setStep(1)} />}

      {needsPlan &&
        (plan ? (
          <>
            {step === 1 && (
              <ChecksStep status={status} plan={plan} onRefresh={() => void planView.reload()} refreshing={planView.refreshing} canManage={canManage} ticked={ticked} onTick={tick} />
            )}
            {step === 2 && <PromotionsStep plan={plan} canManage={canManage} />}
            {step === 3 && (
              <ReviewStep
                plan={plan}
                ticked={ticked}
                canCommit={canCommit}
                onCommitted={onCommitted}
                onPlanChanged={() => {
                  // The plan moved: what was ticked was read against the old one.
                  setTicked(new Set())
                  setStep(1)
                }}
                onOpenChecks={() => setStep(1)}
              />
            )}
          </>
        ) : planView.loading ? (
          <p role="status" className="flex items-center gap-2 rounded-card border border-line bg-paper px-5 py-6 text-sm text-ink2">
            <LoaderCircle className="size-4 animate-spin text-role" aria-hidden />
            Working out the plan for every student…
          </p>
        ) : planView.failed ? (
          <EmptyState icon={CalendarSync} title="The plan could not be loaded" description="Check the connection and try again. Nothing has been changed." action={{ label: 'Try again', onClick: () => void planView.reload() }} />
        ) : (
          <EmptyState
            icon={CalendarSync}
            title={`${toYear.label} has not been made ready yet`}
            description="The plan is worked out once the next year exists. Go back to the first step."
            action={{ label: 'Make next year ready', onClick: () => setStep(0) }}
          />
        ))}

      <div className="mt-6 flex flex-wrap justify-between gap-2">
        <Button variant="outline" disabled={step === 0} onClick={() => setStep((s) => Math.max(0, s - 1))}>
          <ArrowLeft />
          Back
        </Button>
        {step < STEPS.length - 1 && (
          <Button variant="outline" disabled={!prepared} onClick={() => setStep((s) => Math.min(STEPS.length - 1, s + 1))}>
            Next: {STEPS[step + 1]}
            <ArrowRight />
          </Button>
        )}
      </div>
    </>
  )
}

/** Step 1: make the next year ready. Safe to run again: it adds only what is missing. */
function PrepareStep({ status, canManage, onNext }: { status: ApiRolloverStatus; canManage: boolean; onNext: () => void }) {
  const { prepare } = useRolloverActions()
  const [copyTimetable, setCopyTimetable] = useState(true)
  const [saving, setSaving] = useState(false)
  const [added, setAdded] = useState<PrepareResult | null>(null)
  const key = useRef(newIdempotencyKey())
  const to = status.toYear!.label
  const from = status.fromYear!.label
  const prepared = Boolean(status.toYear?.id)
  const counts = status.prepared

  async function run() {
    if (saving) return
    setSaving(true)
    try {
      const result = await prepare(copyTimetable, { idempotencyKey: key.current })
      key.current = newIdempotencyKey()
      setAdded(result)
      toast.success(prepared ? 'Missing pieces added' : `${to} made ready`, { description: `${to} is in the year select as "not started".` })
    } catch (error) {
      if (!isRetryableWrite(error)) key.current = newIdempotencyKey()
      toast.error(`${to} not made ready`, { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  const addedLines: string[] = added
    ? [
        added.yearCreated ? `The academic year ${added.toYear}` : '',
        added.sectionsAdded ? `${formatNumber(added.sectionsAdded)} ${added.sectionsAdded === 1 ? 'section' : 'sections'}` : '',
        added.timetableLessonsAdded ? `${formatNumber(added.timetableLessonsAdded)} timetable ${added.timetableLessonsAdded === 1 ? 'lesson' : 'lessons'}` : '',
        added.subjectTeachersAdded ? `${formatNumber(added.subjectTeachersAdded)} subject ${added.subjectTeachersAdded === 1 ? 'teacher' : 'teachers'}` : '',
        added.routeFeesAdded ? `${formatNumber(added.routeFeesAdded)} bus route ${added.routeFeesAdded === 1 ? 'fee' : 'fees'}` : '',
        added.oneTimeHeadsAdded ? `${formatNumber(added.oneTimeHeadsAdded)} one-time fee ${added.oneTimeHeadsAdded === 1 ? 'head' : 'heads'}` : '',
        added.concessionRulesAdded ? `${formatNumber(added.concessionRulesAdded)} concession ${added.concessionRulesAdded === 1 ? 'rule' : 'rules'}` : '',
        added.lateFeeRuleAdded ? 'The late-fee rule' : '',
      ].filter(Boolean)
    : []

  return (
    <div className="flex flex-col gap-6">
      <SectionCard title={`Make ${to} ready`} aside={prepared ? 'Already made ready' : 'Not started yet'}>
        <div className="flex flex-col gap-4 p-5">
          <p className="text-sm text-ink2">
            This creates {to} beside {from}, without touching {from} and without moving anyone. It copies this year's sections (the same classes and section letters), bus route fees,
            one-time fee heads, concession rules and the late-fee rule. Nothing changes for parents, teachers or students until the rollover is committed in the last step.
          </p>
          <p className="text-sm text-ink2">
            Once it is ready, {to} appears in the year select in the top bar as "not started". Choose it there to set next year's fee structure in Fees → Structure, or to change its
            sections and timetable, before you commit.
          </p>
          {canManage ? (
            <>
              <label className="flex cursor-pointer items-center gap-2.5 text-sm font-semibold text-ink">
                <Checkbox checked={copyTimetable} onCheckedChange={(v) => setCopyTimetable(v === true)} disabled={saving} />
                Copy this year's timetable and subject teachers
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <Button onClick={run} disabled={saving}>
                  {saving ? <LoaderCircle className="animate-spin" /> : null}
                  {saving ? 'Working…' : prepared ? 'Add what is missing' : `Make ${to} ready`}
                </Button>
                {prepared && <span className="text-sm text-ink3">Safe to run again: it adds only what is missing, and never overwrites what you changed in {to}.</span>}
              </div>
            </>
          ) : (
            <p className="rounded-control bg-paper2 px-3 py-2.5 text-sm text-ink2">The school's admin makes the next year ready. You can read the plan once it is.</p>
          )}
        </div>
      </SectionCard>

      {added && (
        <SectionCard title="What was added just now">
          {addedLines.length ? (
            <ul className="divide-y divide-line">
              {addedLines.map((line) => (
                <li key={line} className="flex items-center gap-3 px-5 py-2.5 text-sm text-ink">
                  <CircleCheck className="size-4 shrink-0 text-good" aria-hidden />
                  {line}
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-5 py-4 text-sm text-ink2">Nothing was missing: {to} already had everything this step adds.</p>
          )}
        </SectionCard>
      )}

      {prepared && counts && (
        <div>
          <h3 className="mb-3 text-sm font-bold text-ink">{to} so far</h3>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTileLight module="stu" label="Sections" value={formatNumber(counts.sections)} sub={`in ${to}`} icon={false} />
            <StatTileLight module="aca" label="Timetable lessons" value={formatNumber(counts.timetableLessons)} sub="a week" icon={false} />
            <StatTileLight module="fin" label="Fee structures" value={formatNumber(counts.feeStructures)} sub="classes with one" icon={false} />
            <StatTileLight module="ops" label="Bus route fees" value={formatNumber(counts.routeFees)} sub="routes priced" icon={false} />
          </div>
        </div>
      )}

      {prepared && (
        <div>
          <Button onClick={onNext}>
            Next: Checks
            <ArrowRight />
          </Button>
        </div>
      )}
    </div>
  )
}

/** After the commit: what happened, said plainly, and the way on. */
function CommitResult({ result, onDone }: { result: ApiRolloverCommit; onDone: () => void }) {
  const navigate = useNavigate()
  const role = useSession((s) => s.currentRole)
  return (
    <>
      <PageHeader title={result.committed ? `${result.toYear} is now the current year` : 'This school had already been rolled over'} subtitle={`Year rollover · ${result.fromYear} → ${result.toYear}`} />
      <SectionCard
        title={result.committed ? 'The rollover is committed' : 'Nothing was changed'}
        aside={result.committed ? undefined : `${result.toYear} was already the current year`}
      >
        <div className="p-5">
          {!result.committed && (
            <p className="mb-4 text-sm text-ink2">
              Someone had already committed this rollover (another tab, or another person in the office), so this attempt wrote nothing. These are the figures of the rollover that
              was committed.
            </p>
          )}
          <SummaryTiles summary={result.summary} />
          <p className="mt-4 flex items-start gap-2 text-sm text-ink2">
            <CircleCheck className="mt-0.5 size-4 shrink-0 text-good" aria-hidden />
            {result.fromYear} is archived and read-only. It can still be read: choose it in the year select in the top bar. Fee structures, the timetable and sections of {result.toYear}{' '}
            are the ones you set up; holidays, exams, homework and syllabus plans start empty.
          </p>
        </div>
      </SectionCard>
      <div className="mt-6 flex flex-wrap gap-2">
        {role !== 'principal' && (
          <Button onClick={() => navigate('/admin/students')}>
            Open students
            <ArrowRight />
          </Button>
        )}
        <Button variant="outline" onClick={onDone}>
          Back to the year rollover
        </Button>
      </div>
    </>
  )
}
