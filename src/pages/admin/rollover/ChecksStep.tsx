import { useRef, useState } from 'react'
import { CircleCheck, Copy, OctagonAlert, RefreshCw, TriangleAlert } from 'lucide-react'
import type { ApiRolloverPlan, ApiRolloverStatus } from '@shared/rollover'
import { formatDate, parseISODate } from '@/lib/format'
import { isRetryableWrite, newIdempotencyKey } from '@/lib/api'
import { actionErrorMessage } from '@/data/people/actions'
import { useRolloverActions } from '@/data/rollover/actions'
import { EmptyState, SectionCard, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { ackKey, CheckItems } from './rolloverUi'

interface ChecksStepProps {
  status: ApiRolloverStatus
  plan: ApiRolloverPlan
  /** Reads the plan again. */
  onRefresh: () => void
  refreshing: boolean
  /** May this person put things right (copy fee structures). */
  canManage: boolean
  /** The warnings ticked as read (ackKey). */
  ticked: ReadonlySet<string>
  onTick: (key: string, on: boolean) => void
}

/**
 * Step 2 of the rollover: what stands in the way (blockers: the commit is refused until each is put right) and what
 * the old year will be archived with as it stands (warnings: each is ticked as read before the commit).
 */
export function ChecksStep({ status, plan, onRefresh, refreshing, canManage, ticked, onTick }: ChecksStepProps) {
  const { copyFeeStructures } = useRolloverActions()
  const [copying, setCopying] = useState(false)
  const copyKey = useRef(newIdempotencyKey())
  const { blockers, warnings } = plan.preflight

  async function copy() {
    if (copying) return
    setCopying(true)
    try {
      const copied = await copyFeeStructures({ idempotencyKey: copyKey.current })
      copyKey.current = newIdempotencyKey()
      if (copied.length) toast.success('Fee structures copied', { description: `${plan.toYear}: ${copied.map((c) => `Class ${c}`).join(', ')}` })
      else toast.info('Nothing to copy', { description: `Every class that has a fee structure this year already has one in ${plan.toYear}.` })
    } catch (error) {
      if (!isRetryableWrite(error)) copyKey.current = newIdempotencyKey()
      toast.error('Fee structures not copied', { description: actionErrorMessage(error) })
    } finally {
      setCopying(false)
    }
  }

  const refresh = (
    <Button size="sm" variant="outline" onClick={onRefresh} disabled={refreshing}>
      <RefreshCw className={refreshing ? 'animate-spin' : undefined} />
      {refreshing ? 'Checking…' : 'Check again'}
    </Button>
  )

  return (
    <div className="flex flex-col gap-6">
      <SectionCard title="Must be put right first" aside={blockers.length ? `${blockers.length} in the way` : 'Nothing in the way'} action={refresh}>
        {blockers.length ? (
          <ul className="divide-y divide-line">
            {blockers.map((b) => (
              <li key={b.code} className="flex flex-wrap items-start gap-3 px-5 py-4">
                <OctagonAlert className="mt-0.5 size-5 shrink-0 text-bad" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-bold text-ink">
                    {b.title}
                    <StatusPill variant="bad" size="sm">
                      Blocks the rollover
                    </StatusPill>
                  </p>
                  <p className="mt-0.5 text-sm text-ink2">{b.detail}</p>
                  {b.code === 'too_early' && status.opensOn && (
                    <p className="mt-1 text-sm font-semibold text-ink">
                      The rollover opens on {formatDate(parseISODate(status.opensOn), { year: true })}. Today is {formatDate(parseISODate(status.today), { year: true })}.
                    </p>
                  )}
                  <CheckItems items={b.items} />
                </div>
                {b.code === 'no_fee_structure' && canManage && (
                  <Button variant="outline" onClick={copy} disabled={copying}>
                    <Copy />
                    {copying ? 'Copying…' : 'Copy this year’s fee structures'}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <div className="flex items-center gap-3 px-5 py-4">
            <CircleCheck className="size-5 shrink-0 text-good" aria-hidden />
            <p className="text-sm text-ink2">Nothing stands in the way of the rollover.</p>
          </div>
        )}
      </SectionCard>

      <SectionCard title="Read before you commit" aside={warnings.length ? `${warnings.filter((w) => ticked.has(ackKey(w))).length} of ${warnings.length} read` : undefined}>
        {warnings.length ? (
          <ul className="divide-y divide-line">
            {warnings.map((w) => {
              const key = ackKey(w)
              return (
                <li key={w.code} className="flex flex-wrap items-start gap-3 px-5 py-4">
                  <TriangleAlert className="mt-0.5 size-5 shrink-0 text-warn" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-bold text-ink">
                      {w.title}
                      <StatusPill variant="warn" size="sm">
                        Warning
                      </StatusPill>
                    </p>
                    <p className="mt-0.5 text-sm text-ink2">{w.detail}</p>
                    <CheckItems items={w.items} />
                  </div>
                  <label className="flex shrink-0 cursor-pointer items-center gap-2.5 text-sm font-semibold text-ink">
                    <Checkbox checked={ticked.has(key)} onCheckedChange={(v) => onTick(key, v === true)} disabled={!canManage} />
                    I have read this
                  </label>
                </li>
              )
            })}
          </ul>
        ) : (
          <EmptyState compact module="rep" title="No warnings" description={`Nothing is left unfinished in ${plan.fromYear} that the rollover would archive as it stands.`} />
        )}
      </SectionCard>
    </div>
  )
}
