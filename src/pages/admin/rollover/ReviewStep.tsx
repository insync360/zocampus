import { useEffect, useRef, useState } from 'react'
import { Archive, LoaderCircle, OctagonAlert } from 'lucide-react'
import { confirmationPhrase, type ApiRolloverCommit, type ApiRolloverPlan } from '@shared/rollover'
import { isRetryableWrite, newIdempotencyKey } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { actionErrorMessage } from '@/data/people/actions'
import { moneyOfPaise } from '@/data/lifecycle/read'
import { useRolloverActions } from '@/data/rollover/actions'
import { commitBlockedBy, commitRefusal, daysOfHalfDays, type CommitRefusal } from '@/data/rollover/read'
import { Dialog, SectionCard, StatTileLight, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { acknowledgedCodes, carried, Fact, HIDDEN_MONEY_NOTE } from './rolloverUi'

interface ReviewStepProps {
  plan: ApiRolloverPlan
  /** The warnings ticked as read (ackKey). */
  ticked: ReadonlySet<string>
  canCommit: boolean
  /** The commit went through (or the school was found already rolled over). */
  onCommitted: (result: ApiRolloverCommit) => void
  /** The plan moved under the review: back to the checks, to read it again. */
  onPlanChanged: () => void
  onOpenChecks: () => void
}

const NOT_CARRIED = [
  'Approved concessions: each is for one year. Students who still qualify are approved again in the new year.',
  'The holiday list and the school calendar: the new year starts with none. Add them in HR → Holidays and Communication → Calendar.',
  'Exams, marks and report cards: they stay with the old year, where they can still be read and printed.',
  'Homework and syllabus plans: the new year starts empty. Teachers and the academic office plan it afresh.',
  'Attendance registers: the new year starts with no registers.',
]

/** Step 4 of the rollover: everything the commit will do, then the commit itself behind a typed confirmation. */
export function ReviewStep({ plan, ticked, canCommit, onCommitted, onPlanChanged, onOpenChecks }: ReviewStepProps) {
  const [confirmOpen, setConfirmOpen] = useState(false)
  const { totals, fees, leave } = plan
  const acknowledged = acknowledgedCodes(plan, ticked)
  const blockedBy = commitBlockedBy(plan, new Set(acknowledged))
  const moneyHidden = totals.duesPaise === undefined && totals.creditPaise === undefined
  const cell = 'px-5 py-2.5'

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
        <StatTileLight module="stu" label="Students" value={formatNumber(totals.students)} sub={`with a class in ${plan.fromYear}`} icon={false} />
        <StatTileLight module="stu" label="Promoted" value={formatNumber(totals.promote)} sub="to the next class" icon={false} />
        <StatTileLight module="stu" label="Detained" value={formatNumber(totals.detain)} sub="in the same class" icon={false} />
        <StatTileLight module="stu" label="Graduating" value={formatNumber(totals.graduate)} sub="from the last class" icon={false} />
        <StatTileLight module="stu" label="Leaving" value={formatNumber(totals.leave)} sub="at the end of the year" icon={false} />
      </div>
      {totals.placed > 0 && (
        <p className="-mt-3 text-sm text-ink2">
          {formatNumber(totals.placed)} more {totals.placed === 1 ? 'student already has' : 'students already have'} a class in {plan.toYear} and {totals.placed === 1 ? 'keeps' : 'keep'} it.
        </p>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <SectionCard title="Fees" aside={`opened in ${plan.toYear}`}>
          <dl className="px-5 py-3 text-sm">
            <Fact label="Fee accounts to open">{formatNumber(fees.accounts)}</Fact>
            <Fact label="of which balance only (students who are leaving)">{formatNumber(fees.carryOnlyAccounts)}</Fact>
            <Fact label="Dues carried forward">{carried(totals.duesPaise)}</Fact>
            <Fact label="Credit carried forward">{carried(totals.creditPaise)}</Fact>
            <Fact label="Bus riders whose route continues">{formatNumber(fees.riders)}</Fact>
          </dl>
          {moneyHidden && <p className="px-5 pb-3 text-xs text-ink3">Amounts carried forward: {HIDDEN_MONEY_NOTE.toLowerCase()}.</p>}
          <p className="px-5 pb-3 text-xs text-ink3">
            Each balance becomes an opening entry on the student's {plan.toYear} account. Nothing in a {plan.fromYear} ledger is changed.
          </p>
          <div className="overflow-x-auto border-t border-line">
            <table className="w-full text-sm">
              <caption className="sr-only">Fee structures by class in {plan.toYear}</caption>
              <thead>
                <tr className="border-b border-line text-xs font-semibold text-ink3">
                  <th scope="col" className={`${cell} text-left`}>
                    Class
                  </th>
                  <th scope="col" className={`${cell} text-right`}>
                    Accounts
                  </th>
                  <th scope="col" className={`${cell} text-left`}>
                    Fee structure
                  </th>
                  <th scope="col" className={`${cell} text-right`}>
                    Annual fee
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {fees.classes.map((c) => (
                  <tr key={c.className}>
                    <td className={`${cell} font-semibold text-ink`}>Class {c.className}</td>
                    <td className={`${cell} text-right tabular-nums`}>{formatNumber(c.accounts)}</td>
                    <td className={cell}>
                      <StatusPill variant={c.hasStructure ? 'good' : 'bad'} size="sm">
                        {c.hasStructure ? 'Ready' : 'Missing'}
                      </StatusPill>
                    </td>
                    <td className={`${cell} text-right tabular-nums`}>{c.annualPaise === null ? '—' : moneyOfPaise(c.annualPaise)}</td>
                  </tr>
                ))}
                {!fees.classes.length && (
                  <tr>
                    <td colSpan={4} className={`${cell} text-ink3`}>
                      No fee accounts will be opened.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </SectionCard>

        <div className="flex flex-col gap-6">
          <SectionCard title="Staff leave carried forward" aside={`${formatNumber(leave.staff)} staff`}>
            {leave.types.length ? (
              <table className="w-full text-sm">
                <caption className="sr-only">Leave carried forward by type</caption>
                <thead>
                  <tr className="border-b border-line text-xs font-semibold text-ink3">
                    <th scope="col" className={`${cell} text-left`}>
                      Leave type
                    </th>
                    <th scope="col" className={`${cell} text-right`}>
                      Staff
                    </th>
                    <th scope="col" className={`${cell} text-right`}>
                      Days
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {leave.types.map((t) => (
                    <tr key={t.typeCode}>
                      <td className={`${cell} font-semibold text-ink`}>{t.typeCode}</td>
                      <td className={`${cell} text-right tabular-nums`}>{formatNumber(t.staff)}</td>
                      <td className={`${cell} text-right tabular-nums`}>{daysOfHalfDays(t.halfDays)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="px-5 py-4 text-sm text-ink2">No leave balance carries forward (each leave type's own cap decides).</p>
            )}
          </SectionCard>

          <SectionCard title="What does not carry forward">
            <ul className="list-disc space-y-1.5 py-4 pr-5 pl-9 text-sm text-ink2">
              {NOT_CARRIED.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </SectionCard>
        </div>
      </div>

      <section className="flex flex-wrap items-center gap-4 rounded-card border border-line bg-paper p-5" aria-label="Commit">
        <Archive className="size-6 shrink-0 text-ink2" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-ink">
            Committing makes {plan.toYear} the current year. {plan.fromYear} becomes archived and read-only.
          </p>
          <p className="text-sm text-ink2">
            It happens in one step, for the whole school, and can't be undone from here. {plan.fromYear} stays readable from the year select in the top bar.
          </p>
          {canCommit && blockedBy && (
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm font-semibold text-ink">
              <OctagonAlert className="size-4 shrink-0 text-bad" aria-hidden />
              {blockedBy}
              <button type="button" className="cursor-pointer rounded-sm font-semibold text-role underline-offset-2 hover:underline" onClick={onOpenChecks}>
                Open the checks
              </button>
            </p>
          )}
          {!canCommit && <p className="mt-1 text-sm text-ink2">Only the school's admin can commit the rollover.</p>}
        </div>
        {canCommit && (
          <Button onClick={() => setConfirmOpen(true)} disabled={Boolean(blockedBy)}>
            Commit rollover
          </Button>
        )}
      </section>

      <CommitDialog open={confirmOpen} onOpenChange={setConfirmOpen} plan={plan} acknowledged={acknowledged} onCommitted={onCommitted} onPlanChanged={onPlanChanged} />
    </div>
  )
}

interface CommitDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  plan: ApiRolloverPlan
  acknowledged: string[]
  onCommitted: (result: ApiRolloverCommit) => void
  onPlanChanged: () => void
}

/**
 * The commit's confirmation: the numbers again, and the new year's label typed exactly. One Idempotency-Key per
 * attempt of the dialog: a "Try again" after a lost answer sends the same key, so the rollover can't run twice; any
 * final refusal gets a new key for the next attempt.
 */
function CommitDialog({ open, onOpenChange, plan, acknowledged, onCommitted, onPlanChanged }: CommitDialogProps) {
  const { commit } = useRolloverActions()
  const key = useRef(newIdempotencyKey())
  const [typed, setTyped] = useState('')
  const [saving, setSaving] = useState(false)
  const [refusal, setRefusal] = useState<CommitRefusal | null>(null)
  const [lost, setLost] = useState(false)
  useEffect(() => {
    if (!open) return
    key.current = newIdempotencyKey()
    setTyped('')
    setRefusal(null)
    setLost(false)
  }, [open])

  const phrase = confirmationPhrase(plan.toYear)
  const matches = typed.trim() === phrase
  const { totals } = plan

  async function submit() {
    if (saving || !matches) return
    setSaving(true)
    setRefusal(null)
    setLost(false)
    try {
      const result = await commit({ planHash: plan.planHash, confirm: typed.trim(), acknowledged }, { idempotencyKey: key.current })
      onOpenChange(false)
      onCommitted(result)
    } catch (error) {
      if (isRetryableWrite(error)) {
        // No answer: the commit may be running. The same key goes out again, so it can't run twice.
        setLost(true)
        return
      }
      key.current = newIdempotencyKey()
      const said = commitRefusal(error)
      if (said?.kind === 'plan_changed') {
        onOpenChange(false)
        toast.error('Rollover not committed', { description: "The school's records or the checks changed since you loaded the plan. It has been loaded again: read the checks and review it, then commit." })
        onPlanChanged()
      } else if (said) {
        setRefusal(said)
      } else {
        toast.error('Rollover not committed', { description: actionErrorMessage(error) })
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      // The commit can take several seconds: the dialog stays until it answers.
      onOpenChange={(next) => (saving ? undefined : onOpenChange(next))}
      title={`Commit the rollover to ${plan.toYear}`}
      description={`${plan.fromYear} will be archived and read-only. This can't be undone from here.`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={saving || !matches || refusal?.kind === 'blocked'}>
            {saving ? 'Committing…' : lost ? 'Try again' : 'Commit rollover'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <dl className="rounded-control bg-paper2 px-4 py-3 text-sm">
          <Fact label="Students moved">{formatNumber(totals.students)}</Fact>
          <Fact label="Promoted · detained">
            {formatNumber(totals.promote)} · {formatNumber(totals.detain)}
          </Fact>
          <Fact label="Graduating · leaving">
            {formatNumber(totals.graduate)} · {formatNumber(totals.leave)}
          </Fact>
          <Fact label="Fee accounts opened">{formatNumber(plan.fees.accounts)}</Fact>
          <Fact label="Dues · credit carried">
            {carried(totals.duesPaise)} · {carried(totals.creditPaise)}
          </Fact>
          <Fact label="Warnings read">{formatNumber(acknowledged.length)}</Fact>
        </dl>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="commit-confirm" className="text-ink2">
            Type <span className="font-bold text-ink tabular-nums">{phrase}</span> to confirm
          </Label>
          <Input
            id="commit-confirm"
            autoComplete="off"
            inputMode="text"
            placeholder={phrase}
            value={typed}
            disabled={saving}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void submit()
            }}
            aria-invalid={refusal?.kind === 'confirmation'}
          />
          {refusal?.kind === 'confirmation' && <p className="text-xs font-medium text-bad">{refusal.message}</p>}
        </div>

        {saving && (
          <p role="status" aria-live="polite" className="flex items-start gap-2 text-sm text-ink2">
            <LoaderCircle className="mt-0.5 size-4 shrink-0 animate-spin text-role" aria-hidden />
            Moving {formatNumber(totals.students)} students and their balances to {plan.toYear}. This can take several seconds for a big school: keep this page open.
          </p>
        )}

        {lost && !saving && (
          <p role="alert" className="flex items-start gap-2 rounded-control border border-line bg-paper2 px-3 py-2.5 text-sm text-ink">
            <OctagonAlert className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
            No answer came back from the server. The rollover may still be running or may have finished. Press Try again: it is sent as the same request, so it can't run twice.
          </p>
        )}

        {refusal?.kind === 'blocked' && (
          <div role="alert" className="rounded-control border border-line bg-paper2 px-3 py-2.5 text-sm text-ink">
            <p className="flex items-start gap-2 font-semibold">
              <OctagonAlert className="mt-0.5 size-4 shrink-0 text-bad" aria-hidden />
              {refusal.message}
            </p>
            <ul className="mt-1.5 list-disc space-y-1 pl-9 text-ink2">
              {refusal.blockers.map((b) => (
                <li key={b.code}>
                  <span className="font-semibold text-ink">{b.title}</span>: {b.detail}
                </li>
              ))}
              {refusal.unacknowledged.map((code) => (
                <li key={code}>Not ticked as read: {refusal.warnings.find((w) => w.code === code)?.title ?? code}</li>
              ))}
            </ul>
            <p className="mt-1.5 text-ink2">The checks have been loaded again. Close this, put them right in Checks, then commit.</p>
          </div>
        )}
      </div>
    </Dialog>
  )
}
